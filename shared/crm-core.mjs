/* ============================================================================
   에블바레 공용 순수 함수 — 앱(lib/)과 자동화(automation/)가 **같은 공식**을 쓰기 위한 모듈
   ----------------------------------------------------------------------------
   ⛔️ 이 파일에는 import 문이 하나도 없어야 한다. (의존성 0, 순수 함수만)
      · 앱 번들에 supabase/react 가 딸려 들어가지 않는다
      · automation(.mjs)이 lib/*.ts 를 거치지 않고 그대로 import 할 수 있다
        → CLAUDE.md 의 격리 규칙("automation 은 app/·components/·lib/ 를 import 하지 않는다")을
          문구 그대로 지키면서 공식을 공유한다
      · 검사: grep -n "^import\|require(" shared/*.mjs  → 결과가 비어야 한다

   왜 공유하나 — `makePersonResolver` 는 단순한 "이름+연락처"가 아니다. 연락처가 빈 행을
   보수적으로 처리하고 동명이인을 행 단위로 쪼갠다. 이 공식을 SQL 이나 자동화 쪽에 다시
   구현하면 "코드가 만드는 값 ↔ DB 가 만드는 값"이 어긋난다 — 이 저장소가 dedup_key 로
   두 번 겪은 사고다(CLAUDE.md 참고). 그래서 구현은 여기 한 곳에만 둔다.

   타입은 shared/crm-core.d.mts 에 손으로 유지한다(tsconfig 의 allowJs:false 유지).
   ============================================================================ */

export const KEY_SEP = String.fromCharCode(31); // Unit Separator

/* ----------------------------------------------------------------------
   지점 — 별도 컬럼이 아니라 수강권명 안에 들어있다. (예: "체험권(광교)")
   그래서 지점 필터는 수강권명 부분일치로 거른다: 서버는 .ilike, 클라이언트는
   matchesBranch(). dedup_key 는 이미 수강권명을 포함하므로 지점이 다르면
   자동으로 별개 행이 되고, 지점을 KEY_COLS 에 따로 넣을 필요가 없다.
   ---------------------------------------------------------------------- */
export const BRANCHES = ['청담', '옥수', '광교', '반포', '판교', '송파'];
export const BRANCH_SRC_COL = '수강권명';

export function matchesBranch(rec, branch) {
  if (!branch) return true;
  return String(rec[BRANCH_SRC_COL] ?? '').includes(branch);
}

/** 수강권명에서 지점을 추론한다. 못 찾으면 ''. (자동화의 지점 분류에 쓴다) */
export function branchOf(수강권명) {
  const s = String(수강권명 ?? '');
  return BRANCHES.find((b) => s.includes(b)) ?? '';
}

/* ----------------------------------------------------------------------
   수강권 종류 = 수강권명에서 지점 꼬리표를 뗀 이름.
   예) "바레 그룹 40회 (광교)" → "바레 그룹 40회"
       "(광교) instructor course" → "instructor course"
   ---------------------------------------------------------------------- */
export function ticketType(수강권명) {
  let s = String(수강권명 ?? '');
  for (const b of BRANCHES) {
    s = s.replace(new RegExp('[（(][^（()）]*' + b + '[^（()）]*[)）]', 'g'), ' ');
  }
  return s.replace(/\s+/g, ' ').trim() || '(없음)';
}

// 체험 등록건: 수강권명에 "체험"이 들어있으면 체험으로 본다.
export function isTrial(rec) {
  return String(rec[BRANCH_SRC_COL] ?? '').includes('체험');
}

/* ----------------------------------------------------------------------
   1인 식별 — 이름 + 연락처(숫자만). 스튜디오메이트 매칭·회원별 집계의 기준.
   '010-1234-5678' 이든 '01012345678' 이든 같은 사람으로 묶인다.
   ---------------------------------------------------------------------- */
export function phoneDigits(v) {
  return String(v ?? '').replace(/[^0-9]/g, '');
}

/* ----------------------------------------------------------------------
   이름에 붙는 임시 표식 제거 — 사람 식별의 전처리.

   🔥 표식은 **운영 중에 붙었다 떼어진다** — 즉 같은 사람의 이름이 시점에 따라 달라진다.
      그대로 두면 personKey 가 갈려 한 사람이 둘로 세어진다:
        · 전 지점 합산 누적 사용횟수가 쪼개져 **마일스톤 회차가 틀린다**
        · 마지막 출석이 다른 사람 것으로 잡혀 **휴면(14일 미방문) 판정이 어긋난다**
        · 슬랙 멘트에 "손정미 미수금님, …" · "이유나 촬영X님, …" 으로 나간다

   실측 표식(2026-08-13 · 전 지점 엑셀 18,175행 · 고유 이름 5,555개 기준):
     · 미수금 계열   77명  "손정미 미수금" · "이지은 미수금P" · "조윤서미수금p" · "… 전액미수금"
                          결제 전 임시 발급 표식. 결제되면 지워진다.
     · 기수 계열    319명  "○○○ 15기" · "○○○ M1 13기" · "○○○ M2 2기"
                          강사 양성과정 기수. 과정 등록/수료 시점에 붙고 떼어진다.
     · 촬영 계열     25명  "○○○ 촬영X" · "○○○ 촬영x" · "○○○ 촬영 X"
                          촬영 동의 여부. 회원이 의사를 바꾸면 달라진다.

   ⚠️ 떼고 나서 이름이 비면 **원본을 그대로 둔다** — 과잉 정규화로 사람을 잃지 않기 위함.
      "체험1" · "체험2" 처럼 이름 전체가 표식인 자리 계정이 실재한다.
   ⚠️ '체험'은 **떼지 않는다.** 이름 전체가 "체험1/체험2/체험3"인 자리 계정이 있고,
      "○○○ 체험" 과 구분할 안전한 규칙이 없다. 잘못 떼면 서로 다른 자리 계정이 하나로 뭉친다.
   ⚠️ 낱글자 'D' · 'P' 표식(23명)도 **떼지 않는다.** 뜻이 확인되지 않았는데, 만약 같은
      연락처를 쓰는 다른 가족을 구분하는 표식이라면 떼는 순간 **두 사람이 한 명으로 뭉친다.**
      뜻이 확인되면 그때 추가할 것 — 조용히 틀리는 쪽으로 기울지 않는다.
   ⚠️ SQL 쪽 짝은 public.norm_person_name() 이다(sql/2026-08_name_normalize.sql).
      한쪽만 고치면 "코드가 만드는 값 ↔ DB 가 만드는 값"이 어긋난다 — 둘 다 고칠 것.
   ---------------------------------------------------------------------- */
const NAME_MARKERS = [
  // 미수금 / 전액미수금 / 미수금P — 앞뒤 공백 없이 붙는 표기도 있다("조윤서미수금p")
  /\s*(전액)?\s*미수금\s*[Pp]?/g,
  // 15기 · M1 13기 · M2 2기 — 숫자를 요구해서 이름의 '기'(예: '정기')를 건드리지 않는다
  /\s*(?:M\s*\d+\s*)?\d+\s*기(?=\s|$)/g,
  // 촬영X · 촬영x · 촬영 X — 한국어 이름에 '촬영'이 들어가는 경우는 없다
  /\s*촬영\s*[XxOo]?(?=\s|$)/g,
  // 강아지X · 강아지 O — 반려견 동반 표식. 촬영과 같은 꼴.
  /\s*강아지\s*[XxOo](?=\s|$)/g,
  /* 금액 표식 "신예나 1184000" · "황○○ 80000원" · "진○○ 344,000" · "K○○ 78000 미수"
     미수금 금액을 이름에 적어 둔 것(2026-11-04 · 고유 이름 18개). 4자리 이상이거나 천 단위
     쉼표가 있는 숫자만 뗀다 — "체험1" 같은 자리 계정과 "M1 13기"의 숫자는 건드리지 않는다.
     🔥 실사고: 청담 사이트 이름이 "신예나 1184000 미수금"이라 출석 460회가 '신예나 1184000'
        으로 따로 묶여, 회원별 집계에서 통째로 빠졌다(실제 600회+ → 164회 표시). */
  /\s*(?:\d{1,3}(?:,\d{3})+|\d{4,})\s*원?\s*(?:미수)?(?=\s|$)/g,
];

export function normPersonName(name) {
  const raw = String(name ?? '').trim();
  let cleaned = raw;
  for (const re of NAME_MARKERS) cleaned = cleaned.replace(re, ' ');
  cleaned = cleaned.replace(/\s+/g, ' ').trim();
  return cleaned || raw;
}

export function personKey(rec) {
  return normPersonName(rec['이름']) + KEY_SEP + phoneDigits(rec['연락처']);
}

/* ----------------------------------------------------------------------
   동일인 판정 — 지점이 달라도 이름+연락처가 같으면 한 사람으로 합친다.
   (판교 이가원 · 반포 이가원 · 옥수 이가원 → 한 사람으로 묶여 사용횟수가 전 지점 합산)

   personKey() 만 쓰면 **연락처가 빈 행이 별개 인물로 쪼개진다**(실측 385행 · 112명).
   그래서 전체 행을 한 번 훑어 이름별 연락처 목록을 만들고:
     · 연락처가 있으면      → 이름+연락처
     · 연락처가 비었고 그 이름의 연락처가 **딱 하나뿐**이면 → 그 사람으로 붙인다
     · 그 이름에 연락처가 **하나도 없으면** → 이름으로 묶는다(다른 사람이라는 근거가 없다)
     · 그 이름에 연락처가 **여럿이면(동명이인)** → 판정 불가 → 행마다 따로 센다

   ⚠️ 마지막 규칙이 중요하다. 판정 불가 행을 전부 `이름+''` 하나로 보내면
      **서로 다른 사람이 한 명으로 뭉친다** — 연락처 없는 '김민정' 5행이 각 30회면
      가짜 1명이 150회가 되어 "100회 이상" 필터에 걸리고, 총회원은 5명이 1명이 된다.
      쪼개는 기준은 dedup_key → 없으면 행 객체별 일련번호(같은 조회 안에서만 유효).
      **집계용 조회에는 되도록 dedup_key 를 select 에 포함시킬 것.**

   🔥 연락처가 같으면 **이름이 달라도 한 사람**이다(2026-11-26 관리자 결정).
      개명·표식('손소영' → '손소영M' · 'P' · 'D' · '체험' · '8천원')·오타('박○해'/'박○혜')가
      전부 이 경우다. 실사고(손소영): 이름이 바뀌자 옛 이름 쪽이 따로 남아 **만료 회원**으로 보였다.
      예전엔 "등록건을 절반 이상 공유할 때만" 합쳤는데, 그래도 22개 연락처(44명)가 갈려 남았고
      대부분 오타·표식이었다.
      ⚠️ 대가: 한 번호를 **가족이 같이 쓰면 두 사람이 한 명으로 합쳐진다**(출석·결제 합산).
         실측 22쌍 중 완전히 다른 이름은 14쌍 — 이 판단을 감수하고 내린 결정이다.
      대표 이름 = 가장 최근 등록건(수강권시작일 → 결제일시)을 가진 이름(= 지금 이름).
      등록건이 없는 이름(예약·결제 행만)은 등록건이 있는 이름에 진다.
      ⚠️ SQL 뷰(crm_attendance_person 등)는 여전히 이름+연락처로 묶는다 — 화면·자동화가 이
         resolver 로 다시 풀어서(rekeyPerson) 합치므로 같은 결과가 된다.

   사용법: const keyOf = makePersonResolver(memberRows, salesRows); keyOf(rec)
   ---------------------------------------------------------------------- */
export function makePersonResolver(...rowSets) {
  const phonesByName = new Map();
  const latestByPhone = new Map(); // 연락처 → 이름 → 가장 최근 등록건 순위('' = 등록건 없음)
  for (const rows of rowSets) {
    if (!rows) continue;
    for (const r of rows) {
      const name = normPersonName(r['이름']);
      if (!name) continue;
      const ph = phoneDigits(r['연락처']);
      if (!ph) continue;
      let set = phonesByName.get(name);
      if (!set) phonesByName.set(name, (set = new Set()));
      set.add(ph);

      let byName = latestByPhone.get(ph);
      if (!byName) latestByPhone.set(ph, (byName = new Map()));
      const start = String(r['수강권시작일'] ?? '').trim();
      const rank = start ? start + KEY_SEP + String(r['결제일시'] ?? '').trim() : '';
      if (!byName.has(name) || rank > byName.get(name)) byName.set(name, rank);
    }
  }

  // 연락처마다 대표 이름 하나 — 같은 연락처면 이름이 달라도 한 사람이다(2026-11-26 결정).
  const repByPhone = new Map();
  // 이름이 하나뿐인 연락처도 등록한다 — 행에 없던 이름(예약·출석 기록의 옛 이름)도 그 사람으로 간다.
  for (const [ph, byName] of latestByPhone) {
    repByPhone.set(
      ph,
      [...byName.keys()].reduce((best, n) => {
        const d = byName.get(n).localeCompare(byName.get(best));
        return d > 0 || (d === 0 && n < best) ? n : best;
      }),
    );
  }
  const named = (name, ph) => (repByPhone.get(ph) ?? name) + KEY_SEP + ph;

  // 판정 불가 행에 줄 일련번호(dedup_key 가 없을 때만). 행 객체 기준이라 같은 행을
  // 여러 번 물어봐도 같은 키가 나온다.
  const fallbackIds = new WeakMap();
  let fallbackSeq = 0;
  return (rec) => {
    const name = normPersonName(rec['이름']);
    const ph = phoneDigits(rec['연락처']);
    if (ph) return named(name, ph);
    const set = phonesByName.get(name);
    if (set && set.size === 1) return named(name, [...set][0]); // 유일하니 그 사람으로
    if (!set) return name + KEY_SEP + ''; // 이 이름엔 연락처가 아예 없다 → 이름으로 묶는다
    // 동명이인 + 연락처 빈 행 — 누구인지 알 수 없으므로 다른 사람과 절대 합치지 않는다.
    const dk = String(rec['dedup_key'] ?? '');
    if (dk) return name + KEY_SEP + '?' + KEY_SEP + dk;
    let id = fallbackIds.get(rec);
    if (!id) fallbackIds.set(rec, (id = '#' + ++fallbackSeq));
    return name + KEY_SEP + '?' + KEY_SEP + id;
  };
}

/* ----------------------------------------------------------------------
   등록일 대체 — 예약사이트 내보내기에 `등록일` 컬럼이 없어(2026-07-21 이후) DB 전 행이
   빈 값이다. 기간별 집계가 통째로 0이 되므로, 없으면 `수강권시작일`을 쓴다.
   ---------------------------------------------------------------------- */
export function regDate(rec) {
  const v = String(rec['등록일'] ?? '').trim();
  return v || String(rec['수강권시작일'] ?? '').trim();
}

/* ======================================================================
   숫자 파싱 · 사용횟수
   "3", "3회", " 3 " 처럼 텍스트로 저장된 횟수에서 정수만 뽑는다.
   DB 의 used_count 생성 컬럼과 같은 규칙(숫자 외 문자 제거).
   ====================================================================== */
export function toInt(v) {
  if (v == null) return 0;
  const n = parseInt(String(v).replace(/[^0-9-]/g, ''), 10);
  return isNaN(n) ? 0 : n;
}

// 사용횟수 = 전체횟수 − 잔여횟수. ⚠️ 이건 "수강권 1건짜리" 값이다(사람 합계가 아님).
export function usedCount(rec) {
  return toInt(rec['전체횟수']) - toInt(rec['잔여횟수']);
}

/* ----------------------------------------------------------------------
   🔥 사람 단위 누적 사용횟수 — **행을 그냥 더하면 안 된다.**

   members 의 한 행은 "사람"도 "수강권"도 아니고 **(수강권 등록건 × 결제건 × 그때의 이름)**
   이다. 같은 수강권 한 장이 여러 행으로 남는 경로가 실재한다:
     ① 이름 표식   '구태희' / '구태희 미수금' — 표식이 붙었다 떼어지는 사이에 업로드하면
                    dedup_key 의 `이름`이 달라 **행이 둘** 생긴다(makePersonResolver 는
                    이 둘을 한 사람으로 합친다 → 합치는 순간 같은 수강권이 두 번 세어진다).
     ② 결제 분할   미수금 완납·추가 결제로 `결제일시/결제금액`이 다른 행이 또 생긴다.
                    KEY_COLS 에 결제 컬럼이 있어서(2026-08 개정) 이건 설계상 정상이다.
   ⚠️ 이 행들은 **같은 잔여횟수를 각자 들고 있다.** 그래서 `Σ (전체−잔여)` 를 하면
      한 번 나온 수업이 2~3번 세어진다.

   실측 사고(2026-08-14 반포): 구태희 — 체험권 2행(표식 중복) + 20회권 3행(표식·결제 중복).
     행 합계 1+1+1+3+3 = 9 → "내일이 10회차" 로 슬랙 발송. **실제 출석은 4회.**
     등록건 기준으로 접으면 체험 1 + 20회권 3 = 4 로 실제와 일치한다.
     같은 날 발송된 마일스톤 5건 중 3건이 이 오차였다(전 회원 583명이 부풀려져 있었다).

   그래서: **"수강권 등록건"(수강권명 + 수강권시작일) 하나에 대표 행 1개**만 남기고,
   대표 행끼리 더한다. 재등록(같은 수강권명 + 다른 시작일)은 별개 등록건이므로 그대로 더해진다.
   대표 행은 **사용횟수가 가장 큰 행** — 출석은 되돌아가지 않으므로 가장 최근 상태이고,
   apply_attendance v2 가 중복 행 중 1행만 갱신한다는 사실과도 맞는다(나머지는 옛 잔여를 든다).

   🔥 select 에 `수강권시작일`을 빼먹으면 **같은 수강권명의 재등록이 전부 1건으로 접힌다.**
      실사고(2026-11-04 회원별 집계): 권인정 — 언리미티드(옥수) 18회 재등록 등 37건이
      수강권명 9종 × 최대값 1개로 접혀 **114회**로 표시됐다(차감 합 474 · 실제 출석 ~420).
      에러 없이 틀린 숫자만 나오므로, 컬럼이 아예 없으면 조용히 접지 말고 던진다.
      (값이 NULL 인 건 정상 — 키가 존재하는지만 본다.)
   ---------------------------------------------------------------------- */
export function ticketKey(rec) {
  if (!('수강권시작일' in rec)) {
    throw new Error('ticketKey: 행에 수강권시작일 컬럼이 없습니다 — select 에 포함할 것');
  }
  return String(rec['수강권명'] ?? '').trim() + KEY_SEP + String(rec['수강권시작일'] ?? '').trim();
}

/** 수강권 등록건별 대표 행 1개만 남긴다. (사용횟수 최대 → 같으면 최신 등록건) */
export function dedupeTicketRows(rows) {
  const best = new Map();
  for (const r of rows || []) {
    const k = ticketKey(r);
    const prev = best.get(k);
    if (!prev) {
      best.set(k, r);
      continue;
    }
    const a = usedCount(r);
    const b = usedCount(prev);
    if (a > b || (a === b && pickTicketRow([prev, r]) === r)) best.set(k, r);
  }
  return [...best.values()];
}

/* 사람 단위 사용횟수 감사(監査) — 값 하나와 "그 값을 믿어도 되는지"를 같이 낸다.
   마일스톤처럼 **사실을 단언하는 멘트**는 결손이 하나라도 있으면 보내지 않는다.
     누적       등록건별 대표 행의 사용횟수 합 (음수는 0으로 바닥 — 아래 참고)
     등록건수   서로 다른 (수강권명, 수강권시작일) 수
     행수       원본 행 수 (행수 > 등록건수 면 중복 행이 있었다는 뜻)
     결손       전체횟수가 빈 등록건 수 — "몇 회짜리인지"를 모르면 사용횟수도 모른다
                (실측 152행. toInt('')=0 이라 그냥 두면 사용횟수가 **음수**로 나온다)
     시작일결손 수강권시작일을 못 읽은 등록건 수 — 등록건을 구분할 수 없다
     최초시작일 yyyymmdd 정수. 예약 스냅샷이 이 사람의 전 이력을 덮는지 판단하는 근거 */
export function usageAudit(rows) {
  const list = rows || [];
  const tickets = dedupeTicketRows(list);
  let 누적 = 0;
  let 결손 = 0;
  let 시작일결손 = 0;
  let 최초시작일 = null;
  for (const t of tickets) {
    if (String(t['전체횟수'] ?? '').trim() === '') 결손++;
    else 누적 += Math.max(0, usedCount(t));
    const d = ymdNum(t['수강권시작일']);
    if (d === null) 시작일결손++;
    else if (최초시작일 === null || d < 최초시작일) 최초시작일 = d;
  }
  return { 누적, 등록건수: tickets.length, 행수: list.length, 결손, 시작일결손, 최초시작일 };
}

/** 사람 단위 누적 사용횟수. 화면·집계는 이걸 쓴다(행 단위 Σ usedCount 금지). */
export function personUsedCount(rows) {
  return usageAudit(rows).누적;
}

/* ----------------------------------------------------------------------
   텍스트 날짜 파싱. 다양한 표기를 관대하게 처리한다:
   "2026-07-16", "2026. 7. 16.(목)", "2026/7/16 14:30" 모두 인식.
   ⚠️ ymdNum 의 정규식은 sql/2026-08_apply_attendance_v2.sql 의
      public.ymd_num() 과 **같은 공식**이다. 한쪽만 바꾸지 말 것.
   ---------------------------------------------------------------------- */
export function ymKey(dateStr) {
  const m = String(dateStr ?? '').match(/(\d{4})\D+(\d{1,2})/);
  if (!m) return '';
  return `${m[1]}-${m[2].padStart(2, '0')}`;
}

export function ymdNum(dateStr) {
  const m = String(dateStr ?? '').match(/(\d{4})\D+(\d{1,2})\D+(\d{1,2})/);
  if (!m) return null;
  return Number(m[1]) * 10000 + Number(m[2]) * 100 + Number(m[3]);
}

/** yyyymmdd 정수 → 'YYYY-MM-DD'. 못 만들면 ''. */
export function ymdText(n) {
  if (n == null || isNaN(Number(n))) return '';
  const v = Number(n);
  const y = Math.floor(v / 10000);
  const mo = Math.floor((v % 10000) / 100);
  const d = v % 100;
  if (!y || !mo || !d) return '';
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/* ----------------------------------------------------------------------
   KST 기준 날짜 — GitHub Actions 는 UTC 라 반드시 보정해야 한다.
   한국은 서머타임이 없으므로 UTC+9 고정으로 안전하다.
   dateKST(0) = 오늘, dateKST(-1) = 어제, dateKST(1) = 내일
   ---------------------------------------------------------------------- */
export function dateKST(offsetDays = 0, base = new Date()) {
  const kst = new Date(base.getTime() + (9 * 60 + offsetDays * 24 * 60) * 60 * 1000);
  return kst.toISOString().slice(0, 10);
}

/* ----------------------------------------------------------------------
   예약(schedule) 실행의 기준 시각 — "어느 날 밤의 실행인가"
   ----------------------------------------------------------------------
   cron 은 KST 21~23시에 걸려 있지만 GitHub 디스패치가 몇 시간씩 늦는다(실측 최대
   13.7시간: 21:07 예정 → 다음날 10:49 시작). 지금 시각으로 "오늘"을 잡으면 자정을
   넘긴 실행이 D+1 이 아니라 D+2 를 보내고, **D+1 은 영영 빠진다**.
   🔥 2026-12-03: 23:59:58 에 시작한 실행이 npm ci 후 자정을 넘겨 12-05 를 대상으로
      잡았고, 12-04 금요일 멘트가 통째로 빠질 뻔했다.
   그래서 KST cutoffHour(기본 15시) 이전에 시작한 예약 실행은 **전날 밤 실행**으로 본다.
   수동 실행은 건드리지 않는다(target_date 로 직접 지정하는 경로가 있다).
   ---------------------------------------------------------------------- */
export function scheduledRunBase(now = new Date(), cutoffHourKST = 15) {
  const kstHour = new Date(now.getTime() + 9 * 3600 * 1000).getUTCHours();
  return kstHour < cutoffHourKST ? new Date(now.getTime() - 24 * 3600 * 1000) : now;
}

/** 실행 기준 시각. 예약 실행(GITHUB_EVENT_NAME=schedule)만 scheduledRunBase 로 당긴다. */
export function runBase(now = new Date(), eventName = process.env.GITHUB_EVENT_NAME) {
  return eventName === 'schedule' ? scheduledRunBase(now) : now;
}

/** 'YYYY-MM-DD' + n일 → 'YYYY-MM-DD'. (UTC 로 계산해 타임존 영향 없음) */
export function addDays(ymd, n) {
  const v = ymdNum(ymd);
  if (v === null) return '';
  const d = new Date(Date.UTC(Math.floor(v / 10000), Math.floor((v % 10000) / 100) - 1, v % 100));
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** a → b 까지의 일수(b - a). 둘 중 하나라도 날짜가 아니면 null. */
export function daysBetween(a, b) {
  const na = ymdNum(a);
  const nb = ymdNum(b);
  if (na === null || nb === null) return null;
  const utc = (n) =>
    Date.UTC(Math.floor(n / 10000), Math.floor((n % 10000) / 100) - 1, n % 100);
  return Math.round((utc(nb) - utc(na)) / 86400000);
}

/* ----------------------------------------------------------------------
   "지금 사용 가능한 수강권" 판정 = 잔여횟수 > 0 이고, 수강권종료일이 있으면 아직 안 지남.
   (현재 회원 = 이런 수강권을 하나라도 가진 사람.)
   today 는 Date 또는 'YYYY-MM-DD' 둘 다 받는다(자동화는 KST 문자열을 넘긴다).
   ---------------------------------------------------------------------- */
export function isUsableTicket(rec, today = new Date()) {
  if (toInt(rec['잔여횟수']) <= 0) return false;
  const end = ymdNum(rec['수강권종료일']);
  if (end !== null) {
    const todayNum =
      today instanceof Date
        ? today.getFullYear() * 10000 + (today.getMonth() + 1) * 100 + today.getDate()
        : ymdNum(today);
    if (todayNum !== null && end < todayNum) return false;
  }
  return true;
}

/* ----------------------------------------------------------------------
   같은 사람의 같은 수강권명이 여러 행일 때(재등록) 대표 1행 고르기.
   = "지금 쓰고 있는 최신 등록건". 정렬: 수강권시작일 desc → 결제일시 desc → dedup_key
   ⚠️ sql/2026-08_apply_attendance_v2.sql 의 _match_attendance 가 members 를 고르는
      순서와 같은 규칙이다(그쪽은 수강권시작일 정확일치를 한 단계 더 앞에 둔다).
   ---------------------------------------------------------------------- */
export function pickTicketRow(rows) {
  if (!rows || !rows.length) return null;
  let best = null;
  let bestRank = null;
  for (const r of rows) {
    const rank = [ymdNum(r['수강권시작일']) ?? -1, ymdNum(r['결제일시']) ?? -1];
    if (
      bestRank === null ||
      rank[0] > bestRank[0] ||
      (rank[0] === bestRank[0] && rank[1] > bestRank[1])
    ) {
      best = r;
      bestRank = rank;
    }
  }
  return best;
}

/* ======================================================================
   포맷 · 문자열
   ====================================================================== */
export function fmtNum(n) {
  if (n == null || n === '' || isNaN(Number(n))) return n == null ? '' : String(n);
  return Number(n).toLocaleString('ko-KR');
}

/* ----------------------------------------------------------------------
   멘트 템플릿 치환. `{{이름}}` `{{ 마일스톤 }}` 형태.
   ⚠️ vars 에 **없는** 키는 일부러 `{{키}}` 그대로 남긴다 — 편집 화면 미리보기에서
      오타(`{{잔여회수}}`)가 눈에 보이게 하기 위함이다. 값이 빈 문자열인 것과 구분된다.
   ---------------------------------------------------------------------- */
export function renderTemplate(tpl, vars) {
  const v = vars || {};
  return String(tpl ?? '').replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (whole, key) =>
    Object.prototype.hasOwnProperty.call(v, key) ? String(v[key] ?? '') : whole,
  );
}

/** 슬랙 mrkdwn 이스케이프. 회원 이름에 특수문자가 있어도 파싱이 깨지지 않게. (& 를 먼저) */
export function slackEscape(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/* ----------------------------------------------------------------------
   출석 횟수 — **차감된 횟수가 아니라 실제 출석 기록**
   ----------------------------------------------------------------------
   🔥 `전체횟수 − 잔여횟수`(= usageAudit/personUsedCount)는 "수강권에서 차감된 횟수"다.
      결석·노쇼도 차감되고, 횟수 조정과 만료 소멸은 되짚을 수조차 없다. 그래서 그 값으로
      "N번째 수업이에요"를 말하면 검증 가능한 회원의 34% 가 어긋난다(양방향).
      → 회차·마일스톤·휴면은 이 함수를 쓴다. usedCount 계열은 **남은 횟수·만료 판단**에만 쓴다.
      배경: docs/NEXT-attendance-count.md

   근거는 스튜디오메이트 회원 페이지가 직접 센 `출석(N)`(crm_attendance)이다.
   ⚠️ 그 값은 **사이트별**이다(지점=사이트). 청담+송파를 다니는 회원은 양쪽에 각각 있으므로
      사이트별 행을 **더해서** 사람 값을 낸다. 한쪽만 보면 절반이 된다.

   기준일 이후 보정 —
     그날 읽은 행(기준일 == today)은 그 값이 곧 현재값이라 더할 게 없다.
     읽기에 실패해 옛 행만 남았으면, **그 사이트의 지점들**에서 기준일 이후에 생긴
     reservations 출석 행을 더해 메운다. 사이트를 구분해 더하지 않으면, 한 사이트만
     오래된 회원에게 다른 사이트의 출석까지 얹혀 이중 계수가 된다.

   🔥 저장된 person_key 를 그대로 믿지 말 것 — **이름+연락처에서 keyOf 로 다시 만든다.**
      · reservations.person_key 는 DB 생성 컬럼인데 이름을 **정규화하지 않는다**
        ("신예나 미수금⋮…"). 그대로 조인하면 표식 붙은 회원의 기준일 이후 출석이 빠진다.
      · crm_attendance.person_key 는 **쓸 때의** normPersonName 으로 만들어졌다. 정규화 규칙이
        늘면(2026-11 금액 표식) 옛 행은 옛 키로 남아 같은 사람이 둘로 갈린다.
      · 연락처 없이 잡힌 사이트('권인정⋮')도 keyOf(resolver) 를 거치면 그 이름의 유일한
        연락처로 붙는다.

   ⛔️ 근거가 없으면 숫자를 지어내지 말 것. rows 가 없으면 null 을 돌려주고, 호출부는
      회차 멘트를 **보내지 않는다**(교차검증이 막으려는 바로 그 사고다).

   @param rows          crm_attendance 행 [{ person_key, site, 기준일, 출석수 }]
   @param reservations  reservations 행 [{ person_key|이름·연락처, 지점, 예약일자, 예약상태 }]
   @param siteOfBranch  (지점) => site slug. 지점→사이트 매핑(config.mjs 의 SITES).
   @param keyOf         행 → person_key. 안 주면 personKey() 를 쓴다.
   @param today         'YYYY-MM-DD' (KST)
   @param expectedSites ticketSitesByPerson() 결과(사람 → 수강권이 있는 사이트). 주면 그중
                        **출석 행이 아예 없는 사이트**를 `누락사이트` 로 돌려주고 확실=false 로 한다.
   @returns (person_key) => { 출석, 확실, 사이트수, 사이트별, 기준일, 누락사이트 } | null
            사이트별 = [{ site, 출석 }] (출석 많은 순) — 합이 출석과 같다.
   ---------------------------------------------------------------------- */

/* 🔥 사람 → 수강권이 있는 사이트 집합.
   실사고(2026-11-26 임동우): 출석 수는 **내일 예약이 잡힌 사이트**에서만 읽혀 왔다. 최근엔
   청담·송파만 다니고 예전엔 옥수·광교를 다닌 회원은 옥수·광교 출석이 한 번도 읽히지 않아
   합계에서 통째로 빠졌다(264회로 표시 · 옥수 40회권 등 6장분 누락). 같은 처지가 125명이었다.
   "기록된 사이트를 오늘 다 읽었다" 는 확실의 근거가 못 된다 — **기록이 없는 사이트**를 알아야 한다.
   수강권명에서 지점을 못 뽑는 행('4/14체험권')은 사이트를 모르므로 세지 않는다. */
export function ticketSitesByPerson(memberRows, siteOfBranch, keyOf = personKey) {
  const out = new Map();
  for (const m of memberRows || []) {
    const site = siteOfBranch(branchOf(m.수강권명)) || '';
    if (!site) continue;
    const k = keyOf(m);
    if (!k) continue;
    if (!out.has(k)) out.set(k, new Set());
    out.get(k).add(site);
  }
  return out;
}

/** 저장된 person_key(이름⋮숫자연락처)를 현재 정규화 규칙·resolver 로 다시 만든다. */
export function rekeyPerson(storedKey, keyOf = personKey) {
  const s = String(storedKey ?? '');
  if (!s) return '';
  const i = s.indexOf(KEY_SEP);
  const 이름 = i < 0 ? s : s.slice(0, i);
  const 연락처 = i < 0 ? '' : s.slice(i + 1);
  return keyOf({ 이름, 연락처 });
}

export function makeAttendanceCounter({
  rows = [],
  reservations = [],
  siteOfBranch = () => '',
  keyOf = personKey,
  today = '',
  expectedSites = null,
} = {}) {
  // person → site → { 기준일, 출석수 }   (같은 사이트가 두 번 오면 최신 기준일이 이긴다)
  const byPerson = new Map();
  for (const r of rows) {
    const k = rekeyPerson(r.person_key, keyOf);
    if (!k) continue;
    if (!byPerson.has(k)) byPerson.set(k, new Map());
    const bySite = byPerson.get(k);
    const site = String(r.site ?? '');
    const prev = bySite.get(site);
    const 기준일 = String(r.기준일 ?? '').slice(0, 10);
    if (!prev || 기준일 > prev.기준일) bySite.set(site, { 기준일, 출석수: toInt(r.출석수) });
  }
  if (!byPerson.size) return () => null;

  /* 기준일 이후 출석 행 — person + site 로 나눠 담는다.
     같은 사람이 두 사이트를 다니면 각 사이트의 기준일이 다를 수 있으므로 반드시 나눠야 한다. */
  const 출석행 = new Map(); // `${person}\u0000${site}` → ['YYYY-MM-DD', ...]
  for (const v of reservations) {
    if (String(v.예약상태 ?? '') !== '출석') continue;
    const k = v.이름 != null ? keyOf(v) : rekeyPerson(v.person_key, keyOf);
    if (!k) continue;
    const site = siteOfBranch(v.지점) || '';
    if (!site) continue; // 사이트를 모르면 더하지 않는다 — 지어내는 것보다 낫다
    const kk = `${k}\u0000${site}`;
    if (!출석행.has(kk)) 출석행.set(kk, []);
    출석행.get(kk).push(String(v.예약일자 ?? '').slice(0, 10));
  }

  return (person) => {
    const bySite = byPerson.get(person);
    if (!bySite || !bySite.size) return null;
    let 출석 = 0;
    let 가장오래된 = '';
    const 사이트별 = []; // [{ site, 출석 }] — 합계가 어느 사이트에서 왔는지(멘트의 지점별 내역)
    for (const [site, v] of bySite) {
      let n = v.출석수;
      if (!가장오래된 || v.기준일 < 가장오래된) 가장오래된 = v.기준일;
      if (!(today && v.기준일 >= today)) {
        // 오늘 읽은 값 = 현재값이라 더할 게 없다. 옛 값이면 그 사이트의 기준일 이후 출석을 더한다.
        const dates = 출석행.get(`${person}\u0000${site}`) || [];
        for (const d of dates) if (d > v.기준일) n++;
      }
      출석 += n;
      사이트별.push({ site, 출석: n });
    }
    사이트별.sort((a, b) => b.출석 - a.출석 || a.site.localeCompare(b.site));
    // 수강권은 있는데 출석 행이 아예 없는 사이트 — 그 사이트 출석이 합계에서 통째로 빠져 있다
    const 누락사이트 = [...(expectedSites?.get(person) || [])].filter((s) => !bySite.has(s)).sort();
    return {
      출석,
      /* 확실 = 수강권이 있는 전 사이트를 오늘 읽었다. 하나라도 옛 값이면 보정으로 메운 것이고,
         하나라도 빠졌으면 모자란 값이라, 회차처럼 **사실 단언**을 하는 자리에서는 이 플래그를 봐야 한다. */
      확실:
        Boolean(today) &&
        !누락사이트.length &&
        [...bySite.values()].every((v) => v.기준일 >= today),
      사이트수: bySite.size,
      사이트별,
      기준일: 가장오래된,
      누락사이트,
    };
  };
}
