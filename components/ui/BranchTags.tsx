import { BRANCHES } from '@/lib/members';

/* 수강권명들에 적힌 지점(청담·판교·광교 …)을 뽑는다. 순서는 BRANCHES 순서로 고정.
   지점 판정은 matchesBranch / 지점 필터와 같은 규칙(수강권명 부분일치)이다. */
export function branchesOfTickets(수강권명들: Iterable<unknown>): string[] {
  const names = Array.from(수강권명들, (s) => String(s ?? ''));
  return BRANCHES.filter((b) => names.some((s) => s.includes(b)));
}

/** 이름 옆에 붙이는 지점 꼬리표. 여러 지점이면 여러 개가 나란히 보인다. */
export function BranchTags({ branches }: { branches: readonly string[] | null | undefined }) {
  if (!branches?.length) return null;
  return (
    <>
      {branches.map((b) => (
        <span
          key={b}
          className="ml-[6px] inline-block rounded-[6px] bg-[#eef2ff] px-[6px] py-[2px] align-middle text-[11px] font-semibold text-primary"
        >
          {b}
        </span>
      ))}
    </>
  );
}
