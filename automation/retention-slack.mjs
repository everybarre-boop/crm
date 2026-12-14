// ============================================================================
// 재등록 안내(이탈 위험 리스트) — 지점 CS 채널용 슬랙 메시지 조립 (순수 함수)
// ----------------------------------------------------------------------------
// 멘트 문안은 여기서 만들지 않는다. shared/retention.mjs 의 buildMessage 가
// 「이탈 위험 리스트/CS멘트_명세.md」 6절 그대로 만든 p.멘트 를 옮겨 담기만 한다.
//
// 🔐 슬랙에 나가는 PII 는 이름 + 수강권 정보(만료일·잔여)까지. 번호 뒤 4자리·인스타
//    아이디는 넣지 않는다(2026-12-14 관리자 결정 · CLAUDE.md 슬랙 PII 규칙).
//    CS팀은 스메에서 이름으로 검색해 연락처를 확인한다.
// ============================================================================
import { slackEscape } from '../shared/crm-core.mjs';
import { PRIORITY_ORDER } from '../shared/retention.mjs';

const BLOCK_LIMIT = 45; // 메시지당 blocks 50개 한도 — 넘치면 스레드 답글로 잇는다
const SECTION_LIMIT = 2800; // section text 3000자 한도

export const PRIORITY_META = {
  '1순위': { emoji: '🔴', desc: '만료 14일 이내 · 이번 주 바로 재등록·이월 안내' },
  '2순위': { emoji: '🟠', desc: '만료 15~31일 · 연락 시점 날짜에 미리 알림' },
  '3순위': { emoji: '🟡', desc: '만료 31일 이내인데 횟수가 남음 · 이월 안내' },
  '출석 관리': { emoji: '🔵', desc: '출석이 뜸함 · 재등록 이야기 없이 이번 주 예약 1건이 목표' },
};

function weekday(ymd) {
  return ['일', '월', '화', '수', '목', '금', '토'][new Date(`${ymd}T00:00:00Z`).getUTCDay()] ?? '';
}
export function shortDate(ymd) {
  const [, m, d] = String(ymd).split('-');
  return `${Number(m)}/${Number(d)}(${weekday(ymd)})`;
}

/** 한 명 = section 하나: 머리줄(이름·만료·잔여·연락 시점·참고) + 복사용 코드 블록 멘트 */
function personText(p) {
  const head = [
    `*${slackEscape(p.이름)}*`,
    `만료 ${p.만료표기}`,
    `잔여 ${p.잔여전체}`,
    `${p.회차표기}`,
    `연락: ${slackEscape(p.연락시점)}`,
  ].join(' · ');
  const note = p.참고 ? `\n_${slackEscape(p.참고)}_` : '';
  const body = String(p.멘트 || '(멘트 없음 — 시트에서 확인 필요)');
  return `${head}${note}\n\`\`\`${slackEscape(body)}\`\`\``.slice(0, SECTION_LIMIT);
}

/**
 * 지점 하나의 메시지들. 반환값 messages[0] 이 본문, 나머지는 스레드 답글.
 * @param {{ branch:string, today:string, people:object[], staleNote?:string }} a
 */
export function buildRetentionMessages({ branch, today, people, staleNote = '' }) {
  const counts = PRIORITY_ORDER.map((k) => [k, people.filter((p) => p.순위 === k).length]);
  const summary = counts.filter(([, n]) => n).map(([k, n]) => `${k} ${n}`).join(' · ');

  const blocks = [
    {
      type: 'header',
      text: { type: 'plain_text', text: `📋 에블바레 ${branch} · 재등록 안내 대상 (${shortDate(today)})`, emoji: true },
    },
    {
      type: 'context',
      elements: [{ type: 'mrkdwn', text: people.length ? `총 ${people.length}명 · ${summary}` : '이번 주 대상 없음' }],
    },
  ];

  if (people.length) {
    blocks.push({
      type: 'section',
      text: {
        type: 'mrkdwn',
        text:
          '⚠️ *연락 전에 스메에서 재등록·휴회 여부를 먼저 확인해 주세요.* (회원 데이터 기준 시점 이후 바뀌었을 수 있어요)\n' +
          '멘트는 회색 상자를 그대로 복사해 문자·인스타 DM으로 보내면 됩니다. 보낸 뒤에는 시트의 "연락 완료"에 체크해 주세요.',
      },
    });
  }
  if (staleNote) {
    blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: `⏳ ${staleNote}` }] });
  }

  for (const [k, n] of counts) {
    if (!n) continue;
    const meta = PRIORITY_META[k];
    blocks.push({ type: 'divider' });
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: `${meta.emoji} *${k}* (${n}명) — ${meta.desc}` },
    });
    for (const p of people.filter((x) => x.순위 === k)) {
      blocks.push({ type: 'section', text: { type: 'mrkdwn', text: personText(p) } });
    }
  }

  blocks.push({
    type: 'context',
    elements: [
      {
        type: 'mrkdwn',
        text: `${new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 16).replace('T', ' ')} KST 자동 생성 · 이탈 위험 리스트(관리자 페이지)와 같은 계산`,
      },
    ],
  });

  const text = `에블바레 ${branch} 재등록 안내 대상 ${people.length}명 (${shortDate(today)})`;
  const messages = [];
  for (let i = 0; i < blocks.length; i += BLOCK_LIMIT) {
    const chunk = blocks.slice(i, i + BLOCK_LIMIT);
    messages.push({ text: i === 0 ? text : `${branch} 재등록 안내 이어서`, blocks: chunk });
  }
  return messages;
}

/** dry-run 프리뷰 — 콘솔용 */
export function printRetentionPreview(branch, messages) {
  console.log(`\n──────── 재등록 안내 프리뷰 · ${branch} ────────`);
  for (const [i, m] of messages.entries()) {
    if (i) console.log('   (스레드 답글)');
    for (const b of m.blocks) {
      if (b.type === 'header') console.log(b.text.text);
      else if (b.type === 'divider') console.log('─'.repeat(40));
      else if (b.type === 'context') console.log(b.elements.map((e) => e.text).join(' '));
      else if (b.type === 'section') console.log(b.text.text);
    }
  }
  console.log('────────────────────────────────────────\n');
}
