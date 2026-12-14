'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import { fetchAllRows, fmtNum, ymdText, type MemberRecord } from '@/lib/members';
import {
  buildFunnel,
  parseCsSheets,
  sheetExportUrl,
  sheetIdOf,
  type FunnelCell,
  type ParsedCs,
  type TrialPerson,
} from '@/lib/cs';
import { btn, card, input, spinner } from '@/components/ui/styles';

/* ======================================================================
   체험 퍼널 — CS 업무보고 구글 시트를 읽어 지점별·월별
   체험 문의 → 체험 등록 → 정규 등록(전환) 을 보여 준다. 집계 공식은 lib/cs.ts.

   🔐 시트 주소는 **코드에 넣지 않는다** — 브라우저 localStorage 에만 둔다.
      이 시트는 "링크가 있는 모든 사용자" 공개이고 상담 고객 실명·연락처가 들어 있다.
      주소를 정적 번들/git 에 넣으면 번들을 받은 누구나 그 링크로 PII 를 열 수 있다.
   시트 내용(PII)도 localStorage 에 캐시하지 않는다 — 열 때마다 새로 받는다.
   ====================================================================== */

const LS_KEY = 'cs-sheet-url';
const BRANCH_ORDER = ['강남', '더레드', '판교', '반포', '옥수', '송파', '광교'];
const sel = 'rounded-[10px] border border-border bg-white px-3 py-[9px] text-sm text-text';

const pct = (a: number, b: number) => (b ? `${((a / b) * 100).toFixed(1)}%` : '—');

type Sum = { 문의: number; 체험등록: number; 정규전환: number; 판정불가: number };
const zero = (): Sum => ({ 문의: 0, 체험등록: 0, 정규전환: 0, 판정불가: 0 });
function addTo(a: Sum, c: Sum) {
  a.문의 += c.문의;
  a.체험등록 += c.체험등록;
  a.정규전환 += c.정규전환;
  a.판정불가 += c.판정불가;
}

function branchSort(a: string, b: string) {
  const ia = BRANCH_ORDER.indexOf(a);
  const ib = BRANCH_ORDER.indexOf(b);
  return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
}

export default function CsFunnel() {
  const [url, setUrl] = useState('');
  const [parsed, setParsed] = useState<ParsedCs | null>(null);
  const [members, setMembers] = useState<MemberRecord[] | null>(null);
  const [memberErr, setMemberErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadedAt, setLoadedAt] = useState<Date | null>(null);

  const [year, setYear] = useState<string>('');
  const [branch, setBranch] = useState<string>(''); // '' = 전체
  const [openYm, setOpenYm] = useState<string | null>(null);

  const load = useCallback(async (raw: string) => {
    const id = sheetIdOf(raw);
    if (!id) {
      setError('구글 시트 주소(또는 ID)를 넣어 주세요.');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      // 정규 전환 판정용 회원 DB — 실패해도 CS 시트만으로 계속 간다(근거가 줄어들 뿐).
      const membersP = fetchAllRows('연락처,수강권명,전체횟수,수강권시작일,결제일시')
        .then((m) => {
          setMemberErr(null);
          return m;
        })
        .catch((e) => {
          setMemberErr((e as Error).message || String(e));
          return [] as MemberRecord[];
        });

      const res = await fetch(sheetExportUrl(id), { credentials: 'omit' });
      const ct = res.headers.get('content-type') || '';
      if (!res.ok || ct.includes('text/html')) {
        throw new Error(
          `시트를 받지 못했습니다(HTTP ${res.status}). 시트 공유가 "링크가 있는 모든 사용자 – 뷰어"인지 확인해 주세요.`,
        );
      }
      const wb = XLSX.read(await res.arrayBuffer(), { type: 'array' });
      const sheets = wb.SheetNames.map((name) => ({
        name,
        rows: XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1, raw: false, defval: '' }),
      }));
      const p = parseCsSheets(sheets);
      const m = await membersP;
      setParsed(p);
      setMembers(m);
      setLoadedAt(new Date());
      localStorage.setItem(LS_KEY, raw.trim());
    } catch (e) {
      setError((e as Error).message || String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const saved = localStorage.getItem(LS_KEY) || '';
    setUrl(saved);
    if (saved) load(saved);
  }, [load]);

  const cells = useMemo<FunnelCell[] | null>(
    () => (parsed && members ? buildFunnel(parsed.rows, members) : null),
    [parsed, members],
  );

  const years = useMemo(() => {
    const s = new Set((cells ?? []).map((c) => c.ym.slice(0, 4)));
    return [...s].sort().reverse();
  }, [cells]);

  useEffect(() => {
    if (years.length && !years.includes(year)) setYear(years[0]);
  }, [years, year]);

  const branches = useMemo(
    () => [...new Set((cells ?? []).filter((c) => c.ym.startsWith(year)).map((c) => c.branch))].sort(branchSort),
    [cells, year],
  );

  const months = useMemo(() => Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`), [year]);

  const byKey = useMemo(() => {
    const m = new Map<string, FunnelCell>();
    for (const c of cells ?? []) m.set(c.ym + '|' + c.branch, c);
    return m;
  }, [cells]);

  // 선택 지점(또는 전체)의 월별 합계 + 체험자 목록
  const monthRows = useMemo(() => {
    return months.map((ym) => {
      const s = zero();
      const trials: TrialPerson[] = [];
      let has = false;
      for (const b of branch ? [branch] : branches) {
        const c = byKey.get(ym + '|' + b);
        if (!c) continue;
        has = true;
        addTo(s, c);
        trials.push(...c.trials);
      }
      return { ym, has, ...s, trials };
    });
  }, [months, branch, branches, byKey]);

  const yearTotal = useMemo(() => {
    const s = zero();
    monthRows.forEach((r) => addTo(s, r));
    return s;
  }, [monthRows]);

  const openRow = monthRows.find((r) => r.ym === openYm) ?? null;

  return (
    <>
      <div className="mb-[22px]">
        <h2 className="m-0 mb-1 text-[22px]">체험 퍼널</h2>
        <p className="m-0 text-[13px] text-muted">
          CS 업무보고 구글 시트 → 지점별·월별 <strong>체험 문의 · 체험 등록 · 정규 등록</strong>.
        </p>
      </div>

      {/* 시트 연결 */}
      <div className={card}>
        <div className="mb-2 text-[13px] font-semibold">CS 시트 주소</div>
        <div className="flex flex-wrap gap-2">
          <input
            className={`${input} min-w-[280px] flex-1`}
            placeholder="https://docs.google.com/spreadsheets/d/…"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && load(url)}
          />
          <button className={btn.primary} disabled={loading} onClick={() => load(url)}>
            {loading ? <span className={spinner} /> : parsed ? '새로고침' : '불러오기'}
          </button>
        </div>
        <p className="m-0 mt-2 text-[12px] text-muted">
          주소는 이 브라우저에만 저장됩니다(코드·서버에 남지 않음). 시트를 열 때마다 최신 내용을 새로 받습니다.
          {loadedAt && parsed && (
            <>
              {' '}
              · {loadedAt.toLocaleTimeString('ko-KR')} 기준 · 보고 탭 {parsed.tabs.length}개 · 상담{' '}
              {fmtNum(parsed.rows.length)}행
              {members && ` · 회원 DB ${fmtNum(members.length)}행 대조`}
            </>
          )}
        </p>
        {parsed && parsed.skipped.length > 0 && (
          <p className="m-0 mt-1 text-[12px] text-muted">집계에서 뺀 탭: {parsed.skipped.join(', ')}</p>
        )}
        {memberErr && (
          <p className="m-0 mt-2 text-[12px] text-danger">
            회원 DB 를 못 읽어 정규 전환을 CS 시트의 &lsquo;수강권 등록&rsquo;만으로 판정했습니다: {memberErr}
          </p>
        )}
        {error && <p className="m-0 mt-2 text-[13px] text-danger">{error}</p>}
      </div>

      {cells && (
        <>
          <div className="mb-[18px] flex flex-wrap items-center gap-[10px] rounded-xl border border-border bg-[#f7f8fa] px-[14px] py-3">
            <select className={sel} value={year} onChange={(e) => setYear(e.target.value)}>
              {years.map((y) => (
                <option key={y} value={y}>
                  {y}년
                </option>
              ))}
            </select>
            <select className={sel} value={branch} onChange={(e) => setBranch(e.target.value)}>
              <option value="">전체 지점</option>
              {branches.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          </div>

          {/* 지점 × 월 매트릭스 */}
          <div className={card}>
            <div className="mb-1 text-[15px] font-bold">지점별 · 월별 ({year}년)</div>
            <p className="m-0 mb-3 text-[12px] text-muted">
              칸마다 <strong>체험 문의 / 체험 등록 / 정규 등록</strong>. 빈 칸은 그 달 보고 탭이 없는 지점.
            </p>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-[12.5px]">
                <thead>
                  <tr>
                    <th className="sticky left-0 border-b border-border bg-card px-2 py-2 text-left">지점</th>
                    {months.map((ym) => (
                      <th key={ym} className="border-b border-border px-2 py-2 text-right font-semibold">
                        {Number(ym.slice(5))}월
                      </th>
                    ))}
                    <th className="border-b border-border px-2 py-2 text-right">합계</th>
                  </tr>
                </thead>
                <tbody>
                  {branches.map((b) => {
                    const t = zero();
                    return (
                      <tr
                        key={b}
                        className={`cursor-pointer hover:bg-[#fafbfc] ${branch === b ? 'bg-[#f3f5ff]' : ''}`}
                        onClick={() => setBranch(branch === b ? '' : b)}
                      >
                        <td className="sticky left-0 border-b border-[#eef0f4] bg-card px-2 py-2 font-semibold">{b}</td>
                        {months.map((ym) => {
                          const c = byKey.get(ym + '|' + b);
                          if (c) addTo(t, c);
                          return (
                            <td key={ym} className="whitespace-nowrap border-b border-[#eef0f4] px-2 py-2 text-right tabular-nums">
                              {c ? (
                                <>
                                  <span className="text-muted">{c.문의}</span> / {c.체험등록} /{' '}
                                  <strong className="text-primary">{c.정규전환}</strong>
                                </>
                              ) : (
                                <span className="text-[#c5cad3]">·</span>
                              )}
                            </td>
                          );
                        })}
                        <td className="whitespace-nowrap border-b border-[#eef0f4] px-2 py-2 text-right font-semibold tabular-nums">
                          <span className="text-muted">{t.문의}</span> / {t.체험등록} /{' '}
                          <strong className="text-primary">{t.정규전환}</strong>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* 선택 지점의 월별 퍼널 */}
          <div className={card}>
            <div className="mb-1 text-[15px] font-bold">
              {branch || '전체 지점'} · 월별 퍼널 ({year}년)
            </div>
            <p className="m-0 mb-3 text-[12px] text-muted">
              정규 등록은 <strong>체험 등록 월 기준</strong>(그 달 체험자 중 이후 정규 수강권을 산 사람)이라 최근 달은
              아직 늘어날 수 있습니다. 행을 누르면 체험자 명단이 열립니다.
            </p>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-[13px]">
                <thead>
                  <tr className="text-muted">
                    {['월', '체험 문의', '체험 등록', '문의→체험', '정규 등록', '체험→정규', '판정 불가'].map((h, i) => (
                      <th
                        key={h}
                        className={`border-b border-border px-3 py-2 font-semibold ${i ? 'text-right' : 'text-left'}`}
                      >
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {monthRows
                    .filter((r) => r.has)
                    .map((r) => (
                      <tr
                        key={r.ym}
                        className={`cursor-pointer hover:bg-[#fafbfc] ${openYm === r.ym ? 'bg-[#f3f5ff]' : ''}`}
                        onClick={() => setOpenYm(openYm === r.ym ? null : r.ym)}
                      >
                        <td className="border-b border-[#eef0f4] px-3 py-[9px]">{Number(r.ym.slice(5))}월</td>
                        <td className="border-b border-[#eef0f4] px-3 py-[9px] text-right tabular-nums">{fmtNum(r.문의)}</td>
                        <td className="border-b border-[#eef0f4] px-3 py-[9px] text-right tabular-nums">{fmtNum(r.체험등록)}</td>
                        <td className="border-b border-[#eef0f4] px-3 py-[9px] text-right tabular-nums text-muted">
                          {pct(r.체험등록, r.문의)}
                        </td>
                        <td className="border-b border-[#eef0f4] px-3 py-[9px] text-right font-semibold tabular-nums text-primary">
                          {fmtNum(r.정규전환)}
                        </td>
                        <td className="border-b border-[#eef0f4] px-3 py-[9px] text-right tabular-nums">
                          {pct(r.정규전환, r.체험등록)}
                        </td>
                        <td className="border-b border-[#eef0f4] px-3 py-[9px] text-right tabular-nums text-muted">
                          {r.판정불가 || ''}
                        </td>
                      </tr>
                    ))}
                  <tr className="font-bold">
                    <td className="px-3 py-[10px]">합계</td>
                    <td className="px-3 py-[10px] text-right tabular-nums">{fmtNum(yearTotal.문의)}</td>
                    <td className="px-3 py-[10px] text-right tabular-nums">{fmtNum(yearTotal.체험등록)}</td>
                    <td className="px-3 py-[10px] text-right tabular-nums text-muted">
                      {pct(yearTotal.체험등록, yearTotal.문의)}
                    </td>
                    <td className="px-3 py-[10px] text-right tabular-nums text-primary">{fmtNum(yearTotal.정규전환)}</td>
                    <td className="px-3 py-[10px] text-right tabular-nums">{pct(yearTotal.정규전환, yearTotal.체험등록)}</td>
                    <td className="px-3 py-[10px] text-right tabular-nums text-muted">{yearTotal.판정불가 || ''}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p className="m-0 mt-3 text-[12px] leading-relaxed text-muted">
              · <strong>체험 문의</strong> = 메모에 &lsquo;체험&rsquo;이 있거나 체험권등록 O 인 상담(2025년 3월 이전 탭은
              &lsquo;체험권 문의&rsquo; O 포함). 같은 달·같은 지점에서 같은 사람(연락처 → 인스타 아이디 → 이름)은 1건.
              <br />· <strong>체험 등록</strong> = 체험권등록 O, 사람 단위 1건.
              <br />· <strong>정규 등록</strong> = 그 체험자의 연락처로 체험일 이후 정규 수강권이 확인된 경우 — 회원 DB(수강권명에
              &lsquo;체험&rsquo; 없음 · 1회권 제외, 지점 무관) 또는 CS 시트의 &lsquo;수강권 등록&rsquo; O(1회권 제외).
              <br />· <strong>판정 불가</strong> = 연락처 없이 기록된 체험자(정규 등록 여부를 확인할 수 없음).
            </p>
          </div>

          {openRow && (
            <div className={card}>
              <div className="mb-3 flex items-center justify-between">
                <div className="text-[15px] font-bold">
                  {branch || '전체 지점'} · {Number(openRow.ym.slice(5))}월 체험자 {openRow.trials.length}명
                </div>
                <button className={btn.ghostSm} onClick={() => setOpenYm(null)}>
                  닫기
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-[13px]">
                  <thead>
                    <tr className="text-muted">
                      {['지점', '체험일', '이름', '연락처', '정규 등록', '근거'].map((h) => (
                        <th key={h} className="border-b border-border px-3 py-2 text-left font-semibold">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {[...openRow.trials]
                      .sort((a, b) => Number(!!b.converted) - Number(!!a.converted) || (a.trialYmd ?? 0) - (b.trialYmd ?? 0))
                      .map((t, i) => (
                        <tr key={i}>
                          <td className="border-b border-[#eef0f4] px-3 py-[7px]">{t.branch}</td>
                          <td className="border-b border-[#eef0f4] px-3 py-[7px] tabular-nums">{ymdText(t.trialYmd)}</td>
                          <td className="border-b border-[#eef0f4] px-3 py-[7px]" title={t.memo}>
                            {t.name || <span className="text-muted">(이름 없음)</span>}
                          </td>
                          <td className="border-b border-[#eef0f4] px-3 py-[7px] tabular-nums">
                            {t.phone || <span className="text-muted">없음</span>}
                          </td>
                          <td className="border-b border-[#eef0f4] px-3 py-[7px]">
                            {t.converted ? (
                              <strong className="text-primary">{ymdText(t.converted.ymd)}</strong>
                            ) : (
                              <span className="text-muted">—</span>
                            )}
                          </td>
                          <td className="border-b border-[#eef0f4] px-3 py-[7px] text-[12px] text-muted">
                            {t.converted ? `${t.converted.source} · ${t.converted.ticket}` : ''}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </>
  );
}
