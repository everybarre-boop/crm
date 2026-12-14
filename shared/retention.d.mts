/* shared/retention.mjs 의 타입 선언 (손으로 유지). export 를 추가하면 여기도 추가할 것. */

export type Priority = '1순위' | '2순위' | '3순위' | '출석 관리';

export type RetentionPerson = {
  mid: string;
  지점: string;
  순위: Priority;
  이름: string;
  번호4: string;
  인스타: string;
  수강권명: string;
  시작일: string;
  만료일: string;
  endN: number;
  만료표기: string;
  rem: number;
  tot: number;
  잔여전체: string;
  perwk: number;
  회차: number;
  회차표기: string;
  습관: 'none' | 'early' | 'mid' | 'late';
  proj: number;
  prob: number;
  재등록가능성: '낮음' | '보통' | '출석 저조';
  연락시점: string;
  연락일: string;
  남은일수: number;
  참고: string;
  멘트: string;
};

export type SummaryRow = {
  지점: string;
  대상: number;
  '1순위': number;
  '2순위': number;
  '3순위': number;
  '출석 관리': number;
  예상재등록률: number | null;
};

export const BRANCH_ORDER: readonly string[];
export const PRIORITY_ORDER: readonly Priority[];
export const BASE_RATE: number[][];
export const TIME_COEF: Record<'none' | 'early' | 'mid' | 'late', number[]>;
export const HOLIDAYS: readonly string[];

export function dayNum(v: unknown): number | null;
export function dayText(n: number): string;
export function ticketCat(name: unknown): 'excl' | 'single' | 'trial' | 'coupon' | 'regular' | 'other';
export function ticketSize(name: unknown): string;
export function retentionBranch(name: unknown): string;
export function cleanName(name: unknown): string;
export function instagramByPhone(csRows: ReadonlyArray<{ phone: unknown; memo: unknown }>): Map<string, string>;
export function secondContactDay(endN: number, T: number, holidays?: readonly string[]): number;
export function buildMessage(p: RetentionPerson): string;
export function buildRetentionList(
  rows: ReadonlyArray<Record<string, unknown>>,
  opts: { today: string; exclude?: string[]; insta?: Map<string, string>; holidays?: readonly string[] },
): { list: RetentionPerson[]; warnings: string[]; today: string };
export function summarize(list: readonly RetentionPerson[]): SummaryRow[];
