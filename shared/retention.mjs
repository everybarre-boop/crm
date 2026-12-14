/* ============================================================================
   재등록 안내 대상(이탈 위험 리스트) 계산 — 순수 함수
   ----------------------------------------------------------------------------
   근거 문서: 이탈 위험 리스트/재등록안내시트_자동화_명세.md (2026-12-14)
   절 번호(4.x · 5.x)는 그 문서의 절이다. 상수·경계값을 바꿀 때는 문서도 같이 고칠 것.

   입력은 members 테이블 행(= 엑셀 헤더명 컬럼) 그대로다. members 는 업로드마다 upsert
   되어 **지워지지 않으므로** 명세 8.1-2 의 "누적 이력 저장소" 역할을 이미 한다
   (유효 회원만 내보낸 파일을 올려도 과거 이력이 남는다). 그래서 이 화면은 열 때마다
   members 전체로 다시 계산하고, 회원 데이터를 업로드하면 결과가 저절로 바뀐다.

   ⛔️ 이 파일에는 import 문이 없어야 한다(shared/ 규칙 · CLAUDE.md).
   타입은 shared/retention.d.mts 에 손으로 유지한다.
   ============================================================================ */

/* ---------------------------------------------------------------- 상수 */

export const BRANCH_ORDER = ['옥수', '판교', '반포', '강남', '광교', '송파'];
export const PRIORITY_ORDER = ['1순위', '2순위', '3순위', '출석 관리'];

// 4.3 지점 판정 — 위에서부터 순서대로
const BRANCH_KEYWORDS = [
  ['광교', '광교'],
  ['송파', '송파'],
  ['더레드', '송파'],
  ['판교', '판교'],
  ['청담', '강남'],
  ['강남', '강남'],
  ['옥수', '옥수'],
  ['반포', '반포'],
];

// 4.8 기본 재등록률 — [회차 그룹][소진율 구간]
// 회차: 1 · 2 · 3~4 · 5+ / 소진율: ≤0.5 · ≤0.8 · ≤0.99 · 그 위
export const BASE_RATE = [
  [0.0986, 0.2116, 0.2527, 0.6274],
  [0.1404, 0.4222, 0.3939, 0.7116],
  [0.24, 0.6061, 0.4179, 0.7782],
  [0.76, 0.9109, 0.7778, 0.8652],
];

// 4.8 시간 계수 — [습관][left>14 · 8~14 · ≤7 · 만료 후]
export const TIME_COEF = {
  none: [0.89, 0.75, 0.61, 0.33],
  early: [0.89, 0.76, 0.6, 0.34],
  mid: [0.89, 0.9, 0.78, 0.46],
  late: [0.89, 0.87, 0.8, 0.5],
};

/* 한국 공휴일(대체공휴일 포함) — 2순위 연락일 계산용.
   ⚠️ 해가 바뀌면 다음 해를 추가할 것. 빠지면 공휴일에 연락일이 잡힐 뿐 명단은 맞다. */
export const HOLIDAYS = [
  // 2026
  '2026-01-01', '2026-02-16', '2026-02-17', '2026-02-18', '2026-03-02',
  '2026-05-05', '2026-05-25', '2026-06-03', '2026-08-17', '2026-09-24',
  '2026-09-25', '2026-09-28', '2026-10-05', '2026-10-09', '2026-12-25',
  // 2027
  '2027-01-01', '2027-02-08', '2027-02-09', '2027-03-01', '2027-05-05',
  '2027-05-13', '2027-08-16', '2027-09-14', '2027-09-15', '2027-09-16',
  '2027-10-04', '2027-10-11', '2027-12-27',
];

/* ---------------------------------------------------------------- 날짜 (UTC 일 번호) */

const DAY = 86400000;

/** 'YYYY-MM-DD' · '2026. 7. 16.' 등 → UTC 기준 일 번호. 못 읽으면 null. */
export function dayNum(v) {
  const m = String(v ?? '').match(/(\d{4})\D+(\d{1,2})\D+(\d{1,2})/);
  if (!m) return null;
  return Math.round(Date.UTC(+m[1], +m[2] - 1, +m[3]) / DAY);
}

export function dayText(n) {
  return new Date(n * DAY).toISOString().slice(0, 10);
}

const WD = ['일', '월', '화', '수', '목', '금', '토'];
const dow = (n) => new Date(n * DAY).getUTCDay();
const md = (n) => {
  const d = new Date(n * DAY);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
};
const mdw = (n) => `${md(n)}(${WD[dow(n)]})`;

/* ---------------------------------------------------------------- 4.1 · 4.2 · 4.3 */

const num = (v) => {
  const s = String(v ?? '').replace(/[^0-9.-]/g, '');
  const n = Number(s);
  return s && Number.isFinite(n) ? n : 0;
};
const digits = (v) => String(v ?? '').replace(/[^0-9]/g, '');

/** 4.2 수강권 분류 → 'excl' | 'single' | 'trial' | 'coupon' | 'regular' | 'other' */
export function ticketCat(name) {
  const s = String(name ?? '').replace(/\s+/g, '').toLowerCase();
  if (s.includes('instructor') || s.includes('대관') || s === '음료' || s === '테스트' || s.includes('필라바레'))
    return 'excl';
  if (s.includes('체험후1회권') || (s.includes('1회권') && !s.includes('체험') && !s.includes('맛보기')))
    return 'single';
  if (s.includes('체험') || s.includes('맛보기')) return 'trial';
  if (s.includes('홈커밍') || s.includes('친구초대') || s.includes('1주년')) return 'coupon';
  if (/10회|20회|40회|언리|unlimited/.test(s)) return 'regular';
  return 'other';
}

export function ticketSize(name) {
  const s = String(name ?? '').replace(/\s+/g, '').toLowerCase();
  if (/언리|unlimited/.test(s)) return 'UL';
  const m = s.match(/(10|20|40)회/);
  return m ? m[1] : '';
}

/** 4.3 수강권명 → 지점. 키워드가 없으면 ''. */
export function retentionBranch(name) {
  const s = String(name ?? '');
  for (const [k, b] of BRANCH_KEYWORDS) if (s.includes(k)) return b;
  return '';
}

/* ---------------------------------------------------------------- 5.1 멘트용 이름 */

// 명세 5.1 + 2026-12-14 실데이터에서 추가 발견: '촬영x'(소문자) · '전액M' · 한글 뒤에 붙은 'M'('박예슬M')
export function cleanName(name) {
  return String(name ?? '')
    .replace(/\s*(촬영\s*[Xx]|전액미수금|미수금|MP|\d+기|전액)/g, '')
    .replace(/\s+[MP]$/, '')
    .replace(/([가-힣])[MP]$/, '$1')
    .trim();
}

/* ---------------------------------------------------------------- 4.13 인스타 아이디 */

const INSTA_RE = /^\s*@?([A-Za-z0-9_.]{3,30})'?(?:\s|$)/;

/** CS 로그 [{phone, memo}] → Map<전화번호 숫자, '@아이디'> */
export function instagramByPhone(csRows) {
  const seen = new Set();
  const counts = new Map(); // phone → Map<id, n>
  for (const r of csRows ?? []) {
    const phone = digits(r.phone);
    const memo = String(r.memo ?? '');
    if (phone.length < 9) continue;
    const k = phone + '\u001f' + memo;
    if (seen.has(k)) continue;
    seen.add(k);
    const m = memo.match(INSTA_RE);
    if (!m) continue;
    const id = m[1];
    if (!/[A-Za-z_]/.test(id)) continue; // 숫자·점만이면 버린다
    const c = counts.get(phone) ?? new Map();
    c.set(id, (c.get(id) ?? 0) + 1);
    counts.set(phone, c);
  }
  const out = new Map();
  for (const [phone, c] of counts) {
    let best = '';
    let bn = 0;
    for (const [id, n] of c) if (n > bn) [best, bn] = [id, n];
    out.set(phone, '@' + best);
  }
  return out;
}

/* ---------------------------------------------------------------- 4.11 2순위 연락일 */

export function secondContactDay(endN, T, holidays = HOLIDAYS) {
  const hol = new Set(holidays.map(dayNum));
  let d = endN - 17;
  if (d <= T) d = T + 1;
  for (let guard = 0; guard < 30; guard++) {
    const w = dow(d);
    if (w === 0 || w === 6) {
      const fri = d - (w === 6 ? 1 : 2);
      d = fri <= T || hol.has(fri) ? d + (w === 6 ? 2 : 1) : fri;
      continue;
    }
    if (hol.has(d)) {
      d = d - 1 <= T ? d + 1 : d - 1;
      continue;
    }
    break;
  }
  return d;
}

/* ---------------------------------------------------------------- 5.3 멘트 */

export function buildMessage(p) {
  const n = cleanName(p.이름);
  const h = `안녕하세요 ${n}님, 에블바레 CS팀입니다 🧚🏻‍♀️\n`;
  const d = (() => {
    const x = new Date(p.endN * DAY);
    return `${x.getUTCMonth() + 1}월 ${x.getUTCDate()}일`;
  })();
  const r = p.rem;
  const first = p.회차 === 1;
  const late = p.참고.includes('이번엔 늦음');
  const steady = p.perwk >= 0.8;
  switch (p.순위) {
    case '1순위':
      if (first)
        return (
          h +
          '첫 수강권을 거의 다 채우셨네요! 꾸준히 나와 주셔서 저희도 뿌듯합니다.\n' +
          `수강권이 ${d}에 끝나서 미리 안내드려요. 만료 전에 재등록하시면 남은 ${r}회는 새 수강권으로 이월됩니다.\n` +
          '수업하시면서 좋았던 점이나 불편했던 점도 편하게 말씀해 주세요 🤍'
        );
      return (
        h +
        `수강권이 ${d}에 끝나서 안내드려요. ` +
        (late ? '혹시 놓치실까 봐 미리 챙겨드려요.\n' : '') +
        `만료 전에 재등록하시면 남은 ${r}회는 새 수강권으로 이월됩니다.\n` +
        '원하시는 수강권 말씀해 주시면 바로 도와드릴게요 🤍'
      );
    case '2순위':
      return (
        h +
        (steady ? '요즘 꾸준히 나와 주셔서 감사해요!\n' : '') +
        `수강권이 ${d}까지라 미리 알려드려요. 만료 전에 재등록하시면 남은 횟수가 이월되고, 수업도 끊김 없이 이어서 들으실 수 있어요.\n` +
        '천천히 생각해 보시고 편하실 때 말씀해 주세요 🤍'
      );
    case '3순위':
      return (
        h +
        `수강권이 ${d}까지인데 아직 ${r}회가 남아 있어서 안내드려요.\n` +
        '만료 전에 재등록하시면 남은 횟수는 사라지지 않고 새 수강권으로 이월됩니다.\n' +
        '요즘 오시기 편한 요일이나 시간대 알려주시면 맞는 수업도 추천드릴게요 🤍'
      );
    case '출석 관리':
      if (first)
        return (
          h +
          '등록하시고 수업은 어떠셨는지 궁금해서 연락드렸어요.\n' +
          `처음이라 어떤 수업을 들어야 할지 고민되시면 편하게 물어봐 주세요. ${n}님께 맞는 수업과 시간대를 추천드릴게요.\n` +
          '이번 주에 한 번 뵐 수 있으면 좋겠습니다 🤍'
        );
      return (
        h +
        '요즘 수업에서 자주 못 뵌 것 같아 안부 겸 연락드렸어요.\n' +
        '혹시 시간대가 안 맞으시거나 예약이 어려우셨다면 말씀해 주세요. 맞는 수업을 같이 찾아드릴게요.\n' +
        '이번 주에 한 번 뵐 수 있으면 좋겠습니다 🤍'
      );
    default:
      return '';
  }
}

/* ---------------------------------------------------------------- 본 계산 */

const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const round2 = (x) => Math.round(x * 100 + 1e-9) / 100;

function grpIdx(n) {
  return n <= 1 ? 0 : n === 2 ? 1 : n <= 4 ? 2 : 3;
}
function projIdx(p) {
  return p <= 0.5 ? 0 : p <= 0.8 ? 1 : p <= 0.99 ? 2 : 3;
}
function timeIdx(left) {
  return left > 14 ? 0 : left >= 8 ? 1 : left >= 0 ? 2 : 3;
}

/**
 * members 행 → 재등록 안내 대상 명단.
 * @param rows   members 행 (이름·연락처·수강권명·수강권시작일·수강권종료일·전체횟수·잔여횟수·결제금액·결제일시)
 * @param opts   { today:'YYYY-MM-DD', exclude?: string[] (이름 또는 연락처), insta?: Map, holidays?: string[] }
 */
export function buildRetentionList(rows, opts) {
  const T = dayNum(opts.today);
  if (T === null) throw new Error('기준일이 올바르지 않습니다: ' + opts.today);
  const insta = opts.insta ?? new Map();
  const holidays = opts.holidays ?? HOLIDAYS;
  const excl = (opts.exclude ?? []).map((s) => String(s).trim()).filter(Boolean);
  const warnings = [];
  const otherNames = new Map();

  // 4.1 · 4.2 · 4.3 — 행 정제
  const clean = [];
  for (const r of rows) {
    const name = String(r['수강권명'] ?? '').trim();
    if (!name) continue;
    const phone = digits(r['연락처'] ?? r['전화번호']);
    const 이름 = String(r['이름'] ?? '').trim();
    const cat = ticketCat(name);
    if (cat === 'other') otherNames.set(name, (otherNames.get(name) ?? 0) + 1);
    clean.push({
      mid: phone.length >= 9 ? phone : '이름:' + 이름,
      phone,
      이름,
      name,
      cat,
      size: ticketSize(name),
      branch: retentionBranch(name),
      start: dayNum(r['수강권시작일']),
      end: dayNum(r['수강권종료일']),
      pay: dayNum(r['결제일시']),
      amt: num(r['결제금액']),
      tot: num(r['전체횟수']),
      rem: num(r['잔여횟수']),
    });
  }
  for (const [n, c] of otherNames) warnings.push(`분류 안 된 수강권명: "${n}" (${c}행) — 규칙(4.2) 확인 필요`);

  // 4.4 수강권 단위로 묶기 — (mid, 수강권명, 시작일, 종료일)
  const tk = new Map();
  for (const c of clean) {
    if (c.start === null || c.end === null) continue;
    const k = [c.mid, c.name, c.start, c.end].join('\u001f');
    const t = tk.get(k);
    if (!t) {
      tk.set(k, { ...c });
      continue;
    }
    t.amt += c.amt;
    if (c.pay !== null && (t.pay === null || c.pay < t.pay)) t.pay = c.pay;
    t.tot = Math.max(t.tot, c.tot);
    t.rem = Math.min(t.rem, c.rem);
  }
  const byMid = new Map();
  for (const t of tk.values()) {
    const a = byMid.get(t.mid) ?? [];
    a.push(t);
    byMid.set(t.mid, a);
  }

  const out = [];
  for (const [mid, ts] of byMid) {
    // 지점 키워드가 없는 정규권('Mix 수강권 20회' 등)은 그 회원의 다른 수강권 지점으로 보완
    const known = ts.filter((t) => t.branch).sort((a, b) => b.start - a.start);
    for (const t of ts) if (!t.branch && known.length) t.branch = known[0].branch;

    // 4.5 회차 · 재등록 습관 (전 지점 합산)
    const reg = ts
      .filter((t) => t.cat === 'regular' && t.amt > 0)
      .sort((a, b) => (a.pay ?? a.start) - (b.pay ?? b.start) || a.start - b.start);
    const 회차 = reg.length || 1;
    const gaps = [];
    for (let i = 0; i + 1 < reg.length; i++) {
      const np = reg[i + 1].pay;
      if (np === null) continue;
      const g = np - reg[i].end;
      if (g <= 60) gaps.push(g);
    }
    let h = 'none';
    if (gaps.length) {
      const m = median(gaps);
      h = m <= -14 ? 'early' : m <= -7 ? 'mid' : 'late';
    }

    // 4.6 현재 회원 + 제외
    const cur = ts.filter((t) => t.cat === 'regular' && t.start <= T && T <= t.end);
    if (!cur.length) continue;
    if (ts.some((t) => t.cat === 'regular' && t.start > T)) continue; // 다음 수강권 이미 구매
    if (ts.some((t) => t.cat === 'single' && t.end >= T)) continue; // 유효한 1회권
    cur.sort((a, b) => b.amt - a.amt || b.tot - a.tot);
    const rep = cur[0];
    if (rep.size === 'UL') continue;
    if (excl.some((e) => e === rep.이름 || cleanName(rep.이름) === e || (digits(e).length >= 4 && rep.phone.endsWith(digits(e)))))
      continue;
    const tot = cur.reduce((s, t) => s + t.tot, 0);
    const rem = cur.reduce((s, t) => s + t.rem, 0);
    const start = Math.min(...cur.map((t) => t.start));
    const end = Math.max(...cur.map((t) => t.end));

    // 4.7 출석 지표
    const used = Math.max(tot - rem, 0);
    const el = Math.max(T - start, 1);
    const left = end - T;
    const perwk = (used / el) * 7;
    const proj = tot === 0 ? 1 : Math.min(1, (used + (used / el) * left) / tot);

    // 4.8 재등록 가능성
    const prob = round2(BASE_RATE[grpIdx(회차)][projIdx(proj)] * TIME_COEF[h][timeIdx(left)]);
    const grade = prob < 0.3 ? '낮음' : prob < 0.55 ? '보통' : '높음';

    // 4.9 · 4.10 순위
    let 순위 = '';
    if (left <= 31) {
      if (grade === '높음') continue;
      const steady = proj >= 0.8 || rem <= 2;
      if (steady && left <= 14) 순위 = '1순위';
      else if (steady) 순위 = '2순위';
      else if (proj >= 0.5) 순위 = '3순위';
      else continue; // 4순위 제외
    } else if (el >= 21 && tot > 0 && proj < 0.6 && left <= 365 && el <= 365) {
      순위 = '출석 관리';
    } else continue;

    // 4.11 연락 시점
    let 연락시점;
    let 연락일 = null;
    if (순위 === '1순위') 연락시점 = '이번 주 바로';
    else if (순위 === '2순위') {
      연락일 = secondContactDay(end, T, holidays);
      연락시점 = mdw(연락일);
    } else if (순위 === '3순위') 연락시점 = left <= 14 ? '이번 주' : '다음 주까지';
    else 연락시점 = '이번 주 출석 독려';

    // 4.12 참고
    const notes = [];
    if (회차 === 1) notes.push('첫 수강권');
    if (순위 === '출석 관리') {
      notes.push(`지금 페이스면 만료 때 ${Math.round(tot * (1 - proj))}회 남음`);
    } else {
      if (h === 'early' && left <= 14) notes.push('평소엔 만료 2주 전에 재등록, 이번엔 늦음');
      if (h === 'mid' && left <= 7) notes.push('평소엔 만료 1~2주 전에 재등록, 이번엔 늦음');
      if (h === 'late') notes.push('평소에도 만료 직전·직후에 재등록');
    }

    const p = {
      mid,
      지점: rep.branch || '기타',
      순위,
      이름: rep.이름,
      번호4: rep.phone.slice(-4),
      인스타: insta.get(rep.phone) ?? '',
      수강권명: rep.name,
      시작일: dayText(start),
      만료일: dayText(end),
      endN: end,
      만료표기: md(end),
      rem,
      tot,
      잔여전체: `${rem} / ${tot}`,
      perwk: Math.round(perwk * 10) / 10,
      회차,
      회차표기: `${회차}회차`,
      습관: h,
      proj: Math.round(proj * 1000) / 1000,
      prob,
      재등록가능성: 순위 === '출석 관리' ? '출석 저조' : grade,
      연락시점,
      연락일: 연락일 === null ? '' : dayText(연락일),
      남은일수: left,
      참고: notes.join(', '),
      멘트: '',
    };
    p.멘트 = buildMessage(p);
    out.push(p);
  }

  // 4.14 정렬
  const bi = (b) => (BRANCH_ORDER.indexOf(b) + 1 || 99);
  out.sort(
    (a, b) =>
      bi(a.지점) - bi(b.지점) ||
      PRIORITY_ORDER.indexOf(a.순위) - PRIORITY_ORDER.indexOf(b.순위) ||
      a.endN - b.endN ||
      a.이름.localeCompare(b.이름, 'ko'),
  );

  // 8.1-8 자동 점검
  for (const p of out) {
    if (p.남은일수 < 0) warnings.push(`만료된 회원이 명단에 있음: ${p.지점} ${p.이름}`);
    if (p.순위 === '2순위') {
      const d = dayNum(p.연락일);
      const w = dow(d);
      if (w === 0 || w === 6 || d <= T) warnings.push(`2순위 연락일 이상: ${p.지점} ${p.이름} ${p.연락시점}`);
    }
    const n = cleanName(p.이름);
    if (!/^[가-힣]{2,5}$/.test(n)) warnings.push(`멘트 이름 확인 필요: "${p.이름}" → "${n}"`);
    if (p.지점 === '기타') warnings.push(`지점을 알 수 없음: ${p.이름} (${p.수강권명})`);
  }

  return { list: out, warnings, today: dayText(T) };
}

/** 연락 현황 집계 — 지점별 인원 + 1~3순위 평균 재등록 가능성(연락 없을 때 예상 재등록률) */
export function summarize(list) {
  const branches = [...BRANCH_ORDER, ...new Set(list.map((p) => p.지점).filter((b) => !BRANCH_ORDER.includes(b)))];
  const row = (ps, 지점) => {
    const c = Object.fromEntries(PRIORITY_ORDER.map((k) => [k, ps.filter((p) => p.순위 === k).length]));
    const r = ps.filter((p) => p.순위 !== '출석 관리');
    return {
      지점,
      대상: ps.length,
      ...c,
      예상재등록률: r.length ? Math.round((r.reduce((s, p) => s + p.prob, 0) / r.length) * 1000) / 1000 : null,
    };
  };
  const rows = branches.map((b) => row(list.filter((p) => p.지점 === b), b)).filter((r) => BRANCH_ORDER.includes(r.지점) || r.대상);
  rows.push(row(list, '합계'));
  return rows;
}
