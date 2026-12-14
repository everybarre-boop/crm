'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import { fetchAllRows, fmtNum, type MemberRecord } from '@/lib/members';
import { parseCsSheets, sheetExportUrl, sheetIdOf } from '@/lib/cs';
import {
  BRANCH_ORDER,
  PRIORITY_ORDER,
  buildRetentionList,
  instagramByPhone,
  summarize,
  type RetentionPerson,
  type SummaryRow,
} from '@/shared/retention.mjs';
import { btn, card, input, spinner } from '@/components/ui/styles';

/* ======================================================================
   이탈 위험 리스트(재등록 안내 대상) — 명세: 이탈 위험 리스트/재등록안내시트_자동화_명세.md
   계산 공식은 전부 shared/retention.mjs 에 있다(화면은 읽고 그리고 내려받기만 한다).

   · 자동 갱신: 저장된 결과가 없다. 이 화면을 열 때마다 members 전체로 다시 계산하므로
     "데이터 업로드"에서 회원 엑셀을 올린 뒤 이 화면을 열면(또는 새로고침) 바로 반영된다.
     members 는 upsert 만 되고 지워지지 않아 명세의 "누적 이력 저장소" 역할을 그대로 한다.
   · 인스타 아이디: 체험 퍼널 화면에 저장해 둔 CS 업무보고 시트(localStorage 'cs-sheet-url')가
     있으면 함께 읽는다. 없거나 실패해도 명단은 그대로 나온다(아이디 칸만 빈다).
   · 제외 회원(직원·대표 계정)은 코드에 넣지 않고 이 브라우저의 localStorage 에만 둔다.
   ====================================================================== */

const CS_KEY = 'cs-sheet-url';
const EXCL_KEY = 'retention-exclude';
const sel = 'rounded-[10px] border border-border bg-white px-3 py-[9px] text-sm text-text';

const SELECT_COLS = '이름,연락처,수강권명,수강권시작일,수강권종료일,전체횟수,잔여횟수,결제금액,결제일시';

function todayKST(): string {
  return new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

const PRIORITY_STYLE: Record<string, string> = {
  '1순위': 'bg-[#fde8e8] text-[#b42318]',
  '2순위': 'bg-[#fff1e0] text-[#b54708]',
  '3순위': 'bg-[#fdf8d8] text-[#8a6d00]',
  '출석 관리': 'bg-[#e8f1fd] text-[#1d5fb8]',
};
const GRADE_STYLE: Record<string, string> = {
  낮음: 'text-[#b42318] font-semibold',
  보통: 'text-text',
  '출석 저조': 'text-[#1d5fb8] font-semibold',
};

const pct = (v: number | null) => (v == null ? '—' : `${(v * 100).toFixed(1)}%`);
const dotted = (ymd: string) => ymd.replaceAll('-', '.');

/* ---------------------------------------------------------------- 엑셀 */

function toDate(ymd: string): Date {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function downloadXlsx(list: RetentionPerson[], summary: SummaryRow[], today: string) {
  const wb = XLSX.utils.book_new();
  const T = dotted(today);

  // 연락 현황 (명세 6.3 — 구글 시트의 연락률 수식 대신 인원만 값으로 넣는다)
  const sAoa: (string | number | null)[][] = [
    [`연락 현황 집계 (${T} 회원 데이터 기준)`],
    ['각 지점 탭에서 연락한 회원은 "연락 완료" 칸에 O 를 적어 주세요. 연락 전에 스메에서 재등록 여부를 먼저 확인해 주세요.'],
    [],
    ['지점', '대상', '1순위', '2순위', '3순위', '출석 관리', '연락 없을 때 예상 재등록률 (1~3순위)'],
    ...summary.map((r) => [r.지점, r.대상, r['1순위'], r['2순위'], r['3순위'], r['출석 관리'], r.예상재등록률]),
    [],
    ['구분 기준'],
    ['1순위', '횟수를 거의 다 썼고(예상 소진율 80%↑ 또는 잔여 2회↓) 만료 14일 이내 — 이번 주 바로 재등록 안내'],
    ['2순위', '횟수를 거의 다 썼고 만료 15~31일 — 연락 시점 칸의 날짜에 재등록 안내'],
    ['3순위', '만료 31일 이내인데 횟수가 남음(예상 소진율 50~80%) — 문자·DM으로 이월 안내'],
    ['출석 관리', '만료가 한 달 넘게 남았는데 지금 페이스면 40% 넘게 남김 — 출석 독려(재등록 이야기 X)'],
    ['재등록 가능성', '같은 조건(수강권 구매 회차 × 소진율 × 남은 기간)이었던 과거 회원의 재등록률. 0.55 이상(높음)은 명단에서 뺐다'],
  ];
  const sWs = XLSX.utils.aoa_to_sheet(sAoa);
  for (let r = 4; r < 4 + summary.length; r++) {
    const c = sWs[XLSX.utils.encode_cell({ r, c: 6 })];
    if (c && typeof c.v === 'number') c.z = '0.0%';
  }
  sWs['!cols'] = [12, 8, 8, 8, 8, 10, 34].map((wch) => ({ wch }));
  XLSX.utils.book_append_sheet(wb, sWs, '연락 현황');

  // 지점 탭 (명세 6.2 — A~O 열)
  const HEAD = [
    '순위', '이름', '연락 완료', '연락일', '번호 뒤 4자리', '인스타 아이디', '만료일', '잔여 / 전체',
    '주당 출석', '수강권 구매 회차', '재등록 가능성', '연락 시점', '참고', '메모', '보낼 멘트',
  ];
  const branches = [...BRANCH_ORDER, ...new Set(list.map((p) => p.지점).filter((b) => !BRANCH_ORDER.includes(b)))];
  for (const b of branches) {
    const ps = list.filter((p) => p.지점 === b);
    if (!ps.length && !BRANCH_ORDER.includes(b)) continue;
    const aoa: unknown[][] = [
      ['※ 안내', '', `연락 전에 스메에서 재등록 여부를 먼저 확인해 주세요. (${T} 데이터 기준)`],
      HEAD,
      ...ps.map((p) => [
        p.순위, p.이름, '', '', p.번호4, p.인스타, toDate(p.만료일), p.잔여전체, p.perwk, p.회차표기,
        p.재등록가능성, p.연락시점, p.참고, '', p.멘트,
      ]),
    ];
    const ws = XLSX.utils.aoa_to_sheet(aoa, { cellDates: true });
    for (let r = 2; r < aoa.length; r++) {
      const g = ws[XLSX.utils.encode_cell({ r, c: 6 })];
      if (g) g.z = 'm/d';
      const i = ws[XLSX.utils.encode_cell({ r, c: 8 })];
      if (i) i.z = '0.0"회"';
    }
    ws['!merges'] = [
      { s: { r: 0, c: 0 }, e: { r: 0, c: 1 } },
      { s: { r: 0, c: 2 }, e: { r: 0, c: 13 } },
    ];
    ws['!cols'] = [9, 13, 8, 9, 10, 18, 7, 9, 8, 11, 11, 15, 36, 20, 70].map((wch) => ({ wch }));
    if (ps.length) ws['!autofilter'] = { ref: `A2:O${aoa.length}` };
    XLSX.utils.book_append_sheet(wb, ws, b);
  }

  XLSX.writeFile(wb, `재등록안내대상_${today.replaceAll('-', '')}.xlsx`);
}

/* ---------------------------------------------------------------- 화면 */

export default function Retention() {
  const [rows, setRows] = useState<MemberRecord[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadedAt, setLoadedAt] = useState<Date | null>(null);
  const [insta, setInsta] = useState<Map<string, string>>(new Map());
  const [instaNote, setInstaNote] = useState<string>('');

  const [today, setToday] = useState(todayKST);
  const [exclude, setExclude] = useState('');
  const [branch, setBranch] = useState<string>('');
  const [prio, setPrio] = useState<string>('');
  const [open, setOpen] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  const load = useCallback(async () => {
    setRows(null);
    setError(null);
    try {
      const m = await fetchAllRows(SELECT_COLS);
      setRows(m);
      setLoadedAt(new Date());
    } catch (e) {
      setError((e as Error).message || String(e));
    }
  }, []);

  const loadInsta = useCallback(async () => {
    const id = sheetIdOf(localStorage.getItem(CS_KEY) || '');
    if (!id) {
      setInstaNote('CS 업무보고 시트가 연결되지 않아 인스타 아이디는 비어 있습니다 (체험 퍼널 화면에서 시트 주소를 넣으면 함께 채워집니다).');
      return;
    }
    try {
      const res = await fetch(sheetExportUrl(id), { credentials: 'omit' });
      const ct = res.headers.get('content-type') || '';
      if (!res.ok || ct.includes('text/html')) throw new Error(`HTTP ${res.status}`);
      const wb = XLSX.read(await res.arrayBuffer(), { type: 'array' });
      const p = parseCsSheets(
        wb.SheetNames.map((name) => ({
          name,
          rows: XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1, raw: false, defval: '' }),
        })),
      );
      const map = instagramByPhone(p.rows);
      setInsta(map);
      setInstaNote(`인스타 아이디: CS 업무보고 시트에서 ${fmtNum(map.size)}명 매칭`);
    } catch (e) {
      setInstaNote(`CS 업무보고 시트를 읽지 못해 인스타 아이디는 비어 있습니다 (${(e as Error).message}).`);
    }
  }, []);

  useEffect(() => {
    setExclude(localStorage.getItem(EXCL_KEY) || '');
    load();
    loadInsta();
  }, [load, loadInsta]);

  const excludeList = useMemo(
    () => exclude.split(/[,\n]/).map((s) => s.trim()).filter(Boolean),
    [exclude],
  );

  const result = useMemo(() => {
    if (!rows) return null;
    try {
      return buildRetentionList(rows, { today, exclude: excludeList, insta });
    } catch (e) {
      return { list: [], warnings: [(e as Error).message], today };
    }
  }, [rows, today, excludeList, insta]);

  const summary = useMemo(() => (result ? summarize(result.list) : []), [result]);

  // 데이터 신선도 — 가장 최근 결제일. 업로드가 밀리면 그 사이 재등록이 안 보인다.
  const lastPay = useMemo(() => {
    if (!rows) return '';
    let best = '';
    for (const r of rows) {
      const m = String(r['결제일시'] ?? '').match(/(\d{4})\D+(\d{1,2})\D+(\d{1,2})/);
      if (!m) continue;
      const s = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
      if (s <= today && s > best) best = s;
    }
    return best;
  }, [rows, today]);

  const shown = useMemo(
    () => (result?.list ?? []).filter((p) => (!branch || p.지점 === branch) && (!prio || p.순위 === prio)),
    [result, branch, prio],
  );

  async function copy(p: RetentionPerson) {
    try {
      await navigator.clipboard.writeText(p.멘트);
      setCopied(p.mid);
      setTimeout(() => setCopied((c) => (c === p.mid ? null : c)), 1500);
    } catch {
      /* 클립보드 권한이 없으면 펼친 멘트를 직접 복사하면 된다 */
    }
  }

  const th = 'sticky top-0 border-b border-border bg-[#f7f8fa] px-3 py-[11px] text-left font-semibold';
  const td = 'border-b border-[#eef0f4] px-3 py-[9px]';

  return (
    <>
      <div className="mb-[22px] flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="m-0 mb-1 text-[22px]">이탈 위험 리스트</h2>
          <p className="m-0 text-[13px] text-muted">
            만료가 다가오는데 재등록 가능성이 낮거나 보통인 회원과, 출석이 뜸한 회원입니다. 회원 데이터를 업로드하면
            이 화면을 열 때 자동으로 다시 계산됩니다.
            {loadedAt && <> · {loadedAt.toLocaleTimeString('ko-KR')} 불러옴</>}
          </p>
        </div>
        <div className="flex gap-2">
          <button className={btn.ghostSm} onClick={() => load()} disabled={!rows && !error}>
            새로고침
          </button>
          <button
            className={btn.primary}
            disabled={!result || !result.list.length}
            onClick={() => result && downloadXlsx(result.list, summary, result.today)}
          >
            엑셀 다운로드{result ? ` (${fmtNum(result.list.length)}명)` : ''}
          </button>
        </div>
      </div>

      <div className="mb-[14px] flex flex-wrap items-end gap-x-[10px] gap-y-3 rounded-xl border border-border bg-[#f7f8fa] px-[14px] py-3">
        <label className="flex flex-col gap-1 text-[12px] text-muted">
          기준일
          <input type="date" className={sel} value={today} onChange={(e) => e.target.value && setToday(e.target.value)} />
        </label>
        <label className="flex flex-col gap-1 text-[12px] text-muted">
          지점
          <select className={sel} value={branch} onChange={(e) => setBranch(e.target.value)}>
            <option value="">전체</option>
            {BRANCH_ORDER.map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-[12px] text-muted">
          순위
          <select className={sel} value={prio} onChange={(e) => setPrio(e.target.value)}>
            <option value="">전체</option>
            {PRIORITY_ORDER.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </label>
        <label className="flex min-w-[240px] flex-1 flex-col gap-1 text-[12px] text-muted">
          제외 회원 (직원·대표 계정 · 이름 또는 번호, 쉼표로 구분 · 이 브라우저에만 저장)
          <input
            className={input}
            placeholder="예: 홍길동, 1234"
            value={exclude}
            onChange={(e) => {
              setExclude(e.target.value);
              localStorage.setItem(EXCL_KEY, e.target.value);
            }}
          />
        </label>
      </div>

      {error ? (
        <div className="p-10 text-center text-sm text-muted">불러오지 못했습니다: {error}</div>
      ) : !result ? (
        <div className="p-10 text-center text-sm text-muted">
          <span className={spinner} /> 회원 데이터를 읽고 계산하는 중…
        </div>
      ) : (
        <>
          <div className="mb-[14px] rounded-xl border border-[#f3d9a4] bg-[#fffaf0] px-[14px] py-[10px] text-[12.5px] leading-[1.6] text-[#7a5300]">
            {dotted(result.today)} 기준 · 회원 데이터의 가장 최근 결제일 <b>{lastPay ? dotted(lastPay) : '—'}</b>
            {lastPay && result.today > lastPay && (
              <> (기준일보다 {Math.round((Date.parse(result.today) - Date.parse(lastPay)) / 86400000)}일 전)</>
            )}
            . 업로드 뒤에 재등록한 회원이 남아 있을 수 있으니 연락 전에 스메에서 확인해 주세요.
            <br />
            ⚠️ 스메에서 <b>&lsquo;유효 회원만&rsquo;</b> 내보낸 파일만 올리면, 그 사이 횟수를 다 쓰거나 만료돼 파일에서 빠진
            회원은 예전 잔여횟수로 남아 명단에 잘못 들어갈 수 있습니다. 가능하면 <b>전체 이력</b>으로 내보내 올려 주세요.
            {instaNote && (
              <>
                <br />
                {instaNote}
              </>
            )}
          </div>

          <div className={`${card} !p-0 overflow-x-auto`}>
            <table className="w-full whitespace-nowrap border-collapse text-[13px]">
              <thead>
                <tr>
                  {['지점', '대상', '1순위', '2순위', '3순위', '출석 관리', '연락 없을 때 예상 재등록률'].map((h) => (
                    <th key={h} className={th}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {summary.map((r) => (
                  <tr
                    key={r.지점}
                    className={r.지점 === '합계' ? 'bg-[#fafbfc] font-semibold' : 'cursor-pointer hover:bg-[#fafbfc]'}
                    onClick={() => r.지점 !== '합계' && setBranch(r.지점 === branch ? '' : r.지점)}
                  >
                    <td className={td}>
                      {r.지점}
                      {r.지점 === branch && <span className="ml-1 text-primary">●</span>}
                    </td>
                    <td className={td}>{fmtNum(r.대상)}</td>
                    <td className={td}>{r['1순위']}</td>
                    <td className={td}>{r['2순위']}</td>
                    <td className={td}>{r['3순위']}</td>
                    <td className={td}>{r['출석 관리']}</td>
                    <td className={td}>{pct(r.예상재등록률)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {result.warnings.length > 0 && (
            <details className="mb-[14px] rounded-xl border border-border bg-white px-[14px] py-[10px] text-[12.5px]">
              <summary className="cursor-pointer font-semibold text-[#b54708]">
                점검 경고 {result.warnings.length}건
              </summary>
              <ul className="m-0 mt-2 pl-5 leading-[1.7] text-muted">
                {result.warnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            </details>
          )}

          <div className="overflow-x-auto rounded-xl border border-border">
            <table className="w-full whitespace-nowrap border-collapse text-[13px]">
              <thead>
                <tr>
                  {['지점', '순위', '이름', '번호', '인스타', '만료일', '잔여 / 전체', '주당 출석', '회차', '재등록 가능성', '연락 시점', '참고', '멘트'].map(
                    (h) => (
                      <th key={h} className={th}>
                        {h}
                      </th>
                    ),
                  )}
                </tr>
              </thead>
              <tbody>
                {!shown.length ? (
                  <tr>
                    <td colSpan={13}>
                      <div className="p-10 text-center text-sm text-muted">대상이 없습니다.</div>
                    </td>
                  </tr>
                ) : (
                  shown.flatMap((p) => {
                    const isOpen = open === p.mid;
                    const tr = (
                      <tr key={p.mid} className="hover:bg-[#fafbfc]">
                        <td className={td}>{p.지점}</td>
                        <td className={td}>
                          <span className={`rounded-[6px] px-[7px] py-[2px] text-[12px] font-semibold ${PRIORITY_STYLE[p.순위]}`}>
                            {p.순위}
                          </span>
                        </td>
                        <td className={`${td} font-semibold`}>{p.이름}</td>
                        <td className={td}>{p.번호4}</td>
                        <td className={td}>{p.인스타}</td>
                        <td className={td}>{p.만료표기}</td>
                        <td className={td}>{p.잔여전체}</td>
                        <td className={td}>{p.perwk.toFixed(1)}회</td>
                        <td className={td}>{p.회차표기}</td>
                        <td className={`${td} ${GRADE_STYLE[p.재등록가능성]}`}>
                          {p.재등록가능성}
                          {p.순위 !== '출석 관리' && <span className="ml-1 text-[11px] font-normal text-muted">{Math.round(p.prob * 100)}%</span>}
                        </td>
                        <td className={td}>{p.연락시점}</td>
                        <td className={`${td} max-w-[280px] truncate`} title={p.참고}>
                          {p.참고}
                        </td>
                        <td className={td}>
                          <button className={btn.ghostSm} onClick={() => setOpen(isOpen ? null : p.mid)}>
                            {isOpen ? '접기' : '보기'}
                          </button>
                        </td>
                      </tr>
                    );
                    if (!isOpen) return [tr];
                    return [
                      tr,
                      <tr key={p.mid + '-m'}>
                        <td colSpan={13} className="border-b border-[#eef0f4] bg-[#fafbfc] px-4 py-3">
                          <div className="flex items-start gap-3">
                            <pre className="m-0 flex-1 whitespace-pre-wrap font-[inherit] text-[13px] leading-[1.7]">{p.멘트}</pre>
                            <button className={btn.ghostSm} onClick={() => copy(p)}>
                              {copied === p.mid ? '복사됨' : '복사'}
                            </button>
                          </div>
                          <div className="mt-2 text-[12px] text-muted">
                            {p.수강권명} · {p.시작일} ~ {p.만료일} · 예상 소진율 {Math.round(p.proj * 100)}%
                          </div>
                        </td>
                      </tr>,
                    ];
                  })
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}
