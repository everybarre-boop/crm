// ============================================================================
// 재등록 안내(이탈 위험 리스트) CS 멘트 → 지점별 cs알림 슬랙 채널 발송
// ----------------------------------------------------------------------------
// 매주 일요일 22:07 KST (.github/workflows/retention-cs.yml) · 수동 실행 가능.
//
//   members 전체 → shared/retention.mjs buildRetentionList (관리자 페이지 #retention 과 같은 계산)
//   → 지점별로 나눠 CS 멘트(「이탈 위험 리스트/CS멘트_명세.md」 6절)를 cs알림 채널에 보낸다.
//
// 재실행 안전: crm_slack_posts(대상일자=오늘, 지점, 종류='retention-cs')가 '상태=ok' 면
//   그 지점은 건너뛴다. 같은 날 다시 보내야 하면 FORCE=true.
//
// 환경변수:
//   ADMIN_EMAIL / ADMIN_PASSWORD           관리자 계정(RLS 안에서 members 를 읽는다)
//   SLACK_BOT_TOKEN                        xoxb-…  (비공개 채널이면 봇을 채널에 초대)
//   SLACK_CHANNEL_CS_{OKSU,PANGYO,BANPO,GANGNAM,GWANGGYO,SONGPA}   채널 ID(C…)
//   SLACK_CHANNEL_OPS                      (선택) 실패·경고 알림 — 건수만 보낸다
//   RETENTION_EXCLUDE                      (선택) 제외할 직원·대표 계정. 쉼표 구분 이름/번호
//   DRY_RUN                                기본 true — 콘솔 프리뷰만
//   MOCK_DATE                              (선택) 기준일 고정 YYYY-MM-DD
//   ONLY_BRANCHES                          (선택) 예: 옥수,판교
//
// 사용: DRY_RUN=false npm run retention:cs
// ============================================================================
import { dateKST } from '../shared/crm-core.mjs';
import { buildRetentionList, dayNum, dayText } from '../shared/retention.mjs';
import { CS_CHANNELS, env, parseBool, preflight } from './config.mjs';
import { fetchRetentionRows, getSlackPost, upsertSlackPost } from './db.mjs';
import { buildRetentionMessages, printRetentionPreview } from './retention-slack.mjs';
import { call, notifyOps } from './slack.mjs';

const KIND = 'retention-cs';
const STALE_DAYS = 7; // 가장 최근 결제가 이보다 오래면 "업로드가 밀렸다"고 본다
const OPS_TITLE = '에블바레 재등록 안내(CS 멘트)';

async function main() {
  for (const w of preflight([])) console.warn('[preflight]', w);
  const dryRun = env.DRY_RUN;
  const force = parseBool('FORCE', false);
  if (!dryRun && !env.SLACK_BOT_TOKEN) throw new Error('SLACK_BOT_TOKEN 이 없습니다.');

  const today = env.MOCK_DATE || dateKST(0);
  const exclude = (process.env.RETENTION_EXCLUDE || '').split(/[,\n]/).map((s) => s.trim()).filter(Boolean);

  const rows = await fetchRetentionRows();
  console.log(`[retention-cs] members ${rows.length}행 · 기준일 ${today} · 제외 ${exclude.length}명 · ${dryRun ? 'DRY-RUN' : '발송'}`);
  if (!rows.length) throw new Error('members 가 비어 있습니다 — 로그인/RLS 를 확인하세요.');

  const { list, warnings } = buildRetentionList(rows, { today, exclude });

  // 데이터 신선도 — 회원 엑셀 업로드가 밀리면 그 사이 재등록한 회원이 명단에 남는다.
  const T = dayNum(today);
  const lastPay = rows.reduce((m, r) => Math.max(m, dayNum(r['결제일시']) ?? -Infinity), -Infinity);
  const staleNote =
    Number.isFinite(lastPay) && T - lastPay > STALE_DAYS
      ? `회원 데이터가 ${dayText(lastPay)} 결제까지만 반영돼 있어요(${T - lastPay}일 전). 그 뒤 재등록한 회원이 섞여 있을 수 있으니 스메 확인을 꼭 해 주세요.`
      : '';

  const failed = [];
  const skippedNoChannel = [];
  const sent = [];
  const others = list.filter((p) => !CS_CHANNELS.some((c) => c.name === p.지점));

  for (const { name: branch, slack: channel } of CS_CHANNELS) {
    const people = list.filter((p) => p.지점 === branch);
    const messages = buildRetentionMessages({ branch, today, people, staleNote });

    if (dryRun) {
      printRetentionPreview(branch, messages);
      continue;
    }
    if (!channel) {
      skippedNoChannel.push(`${branch}(${people.length}명)`);
      continue;
    }

    try {
      const existing = await getSlackPost({ targetDate: today, branch, kind: KIND });
      if (existing?.상태 === 'ok' && !force) {
        console.log(`[retention-cs] ${branch}: 오늘 이미 발송됨 — 건너뜀 (FORCE=true 로 다시 보냄)`);
        continue;
      }
      const head = await call('chat.postMessage', {
        channel,
        ...messages[0],
        link_names: false,
        unfurl_links: false,
        unfurl_media: false,
      });
      for (const m of messages.slice(1)) {
        await call('chat.postMessage', { channel, thread_ts: head.ts, ...m, unfurl_links: false });
      }
      await upsertSlackPost(
        { 대상일자: today, 지점: branch, 종류: KIND, channel_id: channel, message_ts: head.ts, 건수: people.length, 상태: 'ok', 에러: null },
        { dryRun },
      );
      sent.push(`${branch} ${people.length}명`);
      console.log(`[retention-cs] ${branch}: ${people.length}명 발송 (메시지 ${messages.length}건)`);
    } catch (err) {
      failed.push(`${branch}: ${err.message}`);
      console.error(`[retention-cs] ${branch} 실패:`, err.message);
      await upsertSlackPost(
        { 대상일자: today, 지점: branch, 종류: KIND, channel_id: channel, 건수: people.length, 상태: 'failed', 에러: String(err.message).slice(0, 500) },
        { dryRun },
      ).catch(() => {});
    }
  }

  // 점검 — 경고 문구에는 실명이 섞여 있어 콘솔에만 찍고, 운영 채널에는 건수만 보낸다.
  for (const w of warnings) console.warn('[retention-cs 점검]', w);
  console.log(`[retention-cs] 명단 ${list.length}명 · 경고 ${warnings.length}건 · 발송 ${sent.join(', ') || '없음'}`);

  if (!dryRun) {
    const lines = [];
    if (failed.length) lines.push(`발송 실패 ${failed.length}개 지점: ${failed.map((f) => f.split(':')[0]).join(', ')}`);
    if (skippedNoChannel.length) lines.push(`채널 미설정으로 건너뜀: ${skippedNoChannel.join(', ')}`);
    if (others.length) lines.push(`CS 채널이 없는 지점(기타 등)으로 분류된 회원 ${others.length}명 — 관리자 페이지 확인`);
    if (warnings.length) lines.push(`자동 점검 경고 ${warnings.length}건 — 실행 로그 확인`);
    if (staleNote) lines.push(`회원 데이터가 ${T - lastPay}일 전 결제까지만 반영됨 — 회원 엑셀 업로드 필요`);
    if (lines.length) await notifyOps(lines.join('\n'), { level: failed.length ? 'error' : 'warn', title: OPS_TITLE });
  }

  if (failed.length) process.exit(1);
}

main().catch(async (err) => {
  console.error('[retention-cs] 중단:', err.message);
  if (!env.DRY_RUN) await notifyOps(`실행 중단: ${err.message}`, { title: OPS_TITLE });
  process.exit(1);
});
