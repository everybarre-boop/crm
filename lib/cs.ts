import { phoneDigits, ymdNum, isTrial, toInt } from '../shared/crm-core.mjs';

/* ======================================================================
   CS 업무보고 시트(구글 시트) → 지점별·월별 체험 퍼널
   ---------------------------------------------------------------------
   시트 구조(실측 2026-12 · 2024-11 ~ 현재 탭 전부 같은 열 위치):
     탭 이름  "12월_송파" · "10월_강남점" · "9월 반포점" · "11월 반포점"  → 월 + 지점
     1행      제목("송파점 12월 상담 업무 보고")
     2행      헤더
     A No · B 상담일자 · C 회원명 · D 연락처 · E~H 채널(전화/문자/DM/카톡)
     I 상담 메모 · J 수강권 등록(O) · K 체험권등록(O) · L 총 결제 금액
     M 첫 문의(O)   ← ~2025-03 은 "체험권 문의"(O) 였다
     N 신규등록(O)  ← ~2025-03 은 "등록여부"
   ⚠️ 헤더 이름이 아니라 **열 위치**로 읽는다 — 탭마다 헤더 칸이 비어 있기도 하다
      (예: '2월 강남점' 은 '카톡상담' 칸이 빈 문자열).
   ⚠️ 탭에 연도가 없다. 같은 '12월_강남점' 이 해마다 새로 생기므로 연도는 그 탭의
      상담일자 최빈 연도로 정한다. 날짜 오타('2026 4월' 탭의 "2025.4.30.")가 실재한다.

   이 모듈은 순수 함수만 둔다(네트워크·supabase 없음) — node 로 그대로 검증할 수 있다.
   ====================================================================== */

export const COL = {
  date: 1,
  name: 2,
  phone: 3,
  memo: 8,
  regular: 9, // J 수강권 등록
  trial: 10, // K 체험권등록
  amount: 11,
  flagM: 12, // M 첫 문의 / (구) 체험권 문의
} as const;

export type CsRow = {
  tab: string;
  branch: string;
  ym: string; // 'YYYY-MM' — 탭 기준(행 날짜 오타와 무관)
  ymd: number | null; // 행 날짜(연도 오타는 탭 연도로 보정)
  name: string;
  phone: string; // 숫자만, 10자리 미만이면 ''
  memo: string;
  regular: boolean; // J — 수강권 등록
  trialReg: boolean; // K — 체험권 등록
  trialAsk: boolean; // 체험 관련 문의(메모 '체험' · K · 구 M '체험권 문의')
  person: string; // 탭 안에서 같은 사람을 묶는 키
};

export type TabInfo = { tab: string; branch: string; ym: string; rows: number };

export type ParsedCs = { rows: CsRow[]; tabs: TabInfo[]; skipped: string[] };

const isO = (v: unknown) => /^\s*o\s*$/i.test(String(v ?? ''));
const cell = (r: unknown[], i: number) => String(r[i] ?? '').trim();

/** 탭 이름 → { 월, 지점 }. '12월_송파' · '10월 강남점' · '11월 반포점' · '3월_더레드'. */
export function parseTabName(tab: string): { month: number; branch: string } | null {
  const m = String(tab).trim().match(/^(\d{1,2})월[\s_]*(.+?)$/);
  if (!m) return null;
  const month = Number(m[1]);
  if (month < 1 || month > 12) return null;
  const branch = m[2].trim().replace(/점$/, '').trim();
  if (!branch || /[_\s]/.test(branch)) return null; // '가을엉덩회_운영체크리스트' 같은 비보고 탭
  return { month, branch };
}

/* 같은 사람 키 — 연락처(숫자) > 인스타 @핸들 > 이름 > 행 번호.
   문의 단계는 연락처가 '-' 인 경우가 대부분이라, 메모 맨 앞의 인스타 아이디로 묶는다
   ("@huiieo 수강료…" · "juyoung_pilates 수강료 문의…" 둘 다 첫 토큰이 아이디). */
function personOf(phone: string, name: string, memo: string, tab: string, idx: number): string {
  if (phone) return 'p:' + phone;
  const first = memo.split(/\s+/)[0] ?? '';
  const handle = first.replace(/^@/, '').replace(/['’]+$/, '');
  if (/^[A-Za-z0-9._]{3,}$/.test(handle) && /[A-Za-z]/.test(handle)) return 'h:' + handle.toLowerCase();
  if (name && name !== '-') return 'n:' + name;
  return `r:${tab}#${idx}`;
}

export function parseCsSheets(sheets: Array<{ name: string; rows: unknown[][] }>): ParsedCs {
  const rows: CsRow[] = [];
  const tabs: TabInfo[] = [];
  const skipped: string[] = [];

  for (const sh of sheets) {
    const tn = parseTabName(sh.name);
    if (!tn) {
      skipped.push(sh.name);
      continue;
    }
    const header = (sh.rows[1] ?? []).map((v) => String(v ?? ''));
    const oldFormat = /체험권\s*문의/.test(header[COL.flagM] ?? '');

    // 탭 끝의 합계 수식 행은 날짜 없이 메모가 '0' 이다 — 상담 행이 아니다.
    const data = sh.rows
      .slice(2)
      .filter(
        (r) =>
          Array.isArray(r) &&
          (cell(r, COL.date) || (cell(r, COL.memo) && !/^[\d,.\s]+$/.test(cell(r, COL.memo)))),
      );

    // 연도 = 상담일자 중 탭 월과 같은 달인 날짜들의 최빈 연도
    const yearCount = new Map<number, number>();
    for (const r of data) {
      const n = ymdNum(cell(r, COL.date));
      if (n && Math.floor(n / 100) % 100 === tn.month) {
        const y = Math.floor(n / 10000);
        yearCount.set(y, (yearCount.get(y) ?? 0) + 1);
      }
    }
    const year = [...yearCount.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    if (!year) {
      skipped.push(sh.name + (data.length ? ' (연도 판별 불가)' : ' (빈 탭)'));
      continue;
    }
    const ym = `${year}-${String(tn.month).padStart(2, '0')}`;
    tabs.push({ tab: sh.name, branch: tn.branch, ym, rows: data.length });

    // 상담일자가 빈 행(같은 날 연달아 적은 상담)은 바로 위 행의 날짜를 이어받는다.
    let lastYmd: number | null = null;
    data.forEach((r, i) => {
      let ymd = ymdNum(cell(r, COL.date));
      if (!ymd) ymd = lastYmd;
      else {
        const y = Math.floor(ymd / 10000);
        const mo = Math.floor(ymd / 100) % 100;
        // 연도 오타 보정: 탭 월과 같은 달인데 연도가 다르면 탭 연도로. (12월 탭의 1월 날짜는 다음 해)
        if (mo === tn.month && y !== year) ymd = year * 10000 + (ymd % 10000);
        else if (Math.abs(y - year) > 1) ymd = year * 10000 + (ymd % 10000);
        lastYmd = ymd;
      }
      const rawPhone = phoneDigits(cell(r, COL.phone));
      const phone = rawPhone.length >= 10 ? rawPhone : '';
      const name = cell(r, COL.name);
      const memo = cell(r, COL.memo);
      const trialReg = isO(r[COL.trial]);
      rows.push({
        tab: sh.name,
        branch: tn.branch,
        ym,
        ymd,
        name: name === '-' ? '' : name,
        phone,
        memo,
        regular: isO(r[COL.regular]),
        trialReg,
        trialAsk: trialReg || memo.includes('체험') || (oldFormat && isO(r[COL.flagM])),
        person: personOf(phone, name, memo, sh.name, i),
      });
    });
  }
  return { rows, tabs, skipped };
}

/* ======================================================================
   퍼널 집계
   - 체험 문의 : 체험 관련 상담(메모에 '체험' · 체험권등록 O · 구 '체험권 문의' O)을
                 지점·월 안에서 **사람 단위**로 1건. ("체험 등록" 후 "체험 날짜 변경"이 와도 1건)
   - 체험 등록 : 체험권등록 O 를 지점·월 안에서 사람 단위로 1건.
   - 정규 전환 : 그 체험 등록자 중 체험일 이후 **정규 수강권**을 산 사람(코호트 = 체험 등록 월).
                 근거 ① 회원 DB(스튜디오메이트) — 같은 연락처, 수강권명에 '체험' 없음,
                        전체횟수 1회가 아님, 결제일시(없으면 수강권시작일) ≥ 체험일
                      ② CS 시트 — 같은 연락처의 '수강권 등록 O' 행(메모에 '1회' 없음), 날짜 ≥ 체험일
                 둘 중 하나라도 있으면 전환. 연락처 없는 체험 등록자는 판정 불가로 따로 센다.
   ====================================================================== */

export type MemberLite = Record<string, unknown>;

export type TrialPerson = {
  branch: string;
  ym: string;
  name: string;
  phone: string;
  trialYmd: number | null;
  memo: string;
  converted: null | { ymd: number | null; source: '회원DB' | 'CS시트'; ticket: string };
};

export type FunnelCell = {
  branch: string;
  ym: string;
  문의: number;
  체험등록: number;
  정규전환: number;
  판정불가: number; // 연락처 없는 체험 등록자
  trials: TrialPerson[];
};

type RegularHit = { ymd: number | null; source: '회원DB' | 'CS시트'; ticket: string };

export function buildRegularIndex(members: MemberLite[], csRows: CsRow[]): Map<string, RegularHit[]> {
  const idx = new Map<string, RegularHit[]>();
  const add = (phone: string, hit: RegularHit) => {
    if (!phone) return;
    const a = idx.get(phone);
    if (a) a.push(hit);
    else idx.set(phone, [hit]);
  };
  for (const m of members) {
    const phone = phoneDigits(m['연락처']);
    if (phone.length < 10) continue;
    const ticket = String(m['수강권명'] ?? '');
    if (!ticket || isTrial({ 수강권명: ticket })) continue;
    if (toInt(m['전체횟수']) === 1) continue; // 1회권은 정규 등록으로 보지 않는다
    const ymd = ymdNum(m['결제일시']) ?? ymdNum(m['수강권시작일']);
    add(phone, { ymd, source: '회원DB', ticket });
  }
  for (const r of csRows) {
    if (!r.regular || !r.phone || /1\s*회/.test(r.memo)) continue;
    add(r.phone, { ymd: r.ymd, source: 'CS시트', ticket: r.memo });
  }
  return idx;
}

export function buildFunnel(csRows: CsRow[], members: MemberLite[]): FunnelCell[] {
  const regular = buildRegularIndex(members, csRows);
  const cells = new Map<string, FunnelCell>();
  const ask = new Map<string, Set<string>>();
  const trialSeen = new Map<string, Set<string>>();

  const cellOf = (branch: string, ym: string) => {
    const k = ym + '|' + branch;
    let c = cells.get(k);
    if (!c) {
      c = { branch, ym, 문의: 0, 체험등록: 0, 정규전환: 0, 판정불가: 0, trials: [] };
      cells.set(k, c);
      ask.set(k, new Set());
      trialSeen.set(k, new Set());
    }
    return { c, k };
  };

  for (const r of csRows) {
    const { c, k } = cellOf(r.branch, r.ym);
    if (r.trialAsk) ask.get(k)!.add(r.person);
    if (!r.trialReg) continue;
    const seen = trialSeen.get(k)!;
    if (seen.has(r.person)) continue;
    seen.add(r.person);

    let converted: TrialPerson['converted'] = null;
    if (r.phone) {
      const from = r.ymd ?? 0;
      const hits = (regular.get(r.phone) ?? [])
        .filter((h) => h.ymd != null && h.ymd >= from)
        .sort((a, b) => (a.ymd ?? 0) - (b.ymd ?? 0) || (a.source === '회원DB' ? -1 : 1));
      if (hits.length) converted = hits[0];
    }
    c.trials.push({
      branch: r.branch,
      ym: r.ym,
      name: r.name,
      phone: r.phone,
      trialYmd: r.ymd,
      memo: r.memo,
      converted,
    });
  }

  for (const [k, c] of cells) {
    c.문의 = ask.get(k)!.size;
    c.체험등록 = c.trials.length;
    c.정규전환 = c.trials.filter((t) => t.converted).length;
    c.판정불가 = c.trials.filter((t) => !t.phone).length;
  }
  return [...cells.values()];
}

/** 시트 URL 또는 ID → 스프레드시트 ID */
export function sheetIdOf(input: string): string {
  const s = String(input ?? '').trim();
  const m = s.match(/\/spreadsheets\/d\/([A-Za-z0-9_-]{20,})/);
  if (m) return m[1];
  return /^[A-Za-z0-9_-]{20,}$/.test(s) ? s : '';
}

/** 통합문서 전체를 xlsx 로 받는 주소 — 탭 목록 + 셀 값을 요청 한 번에 받는다(CORS 허용 확인됨). */
export function sheetExportUrl(id: string): string {
  return `https://docs.google.com/spreadsheets/d/${id}/export?format=xlsx`;
}
