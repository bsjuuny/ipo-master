/**
 * apply-override.ts
 * 스크래핑 없이 competition_override.json을 ipo_list.json에 머지만 합니다.
 * GitHub Actions에서 admin 저장 후 빠른 배포용으로 사용됩니다.
 */
import fs from 'fs';
import path from 'path';
import { IPO, BrokerCompetition } from '@/types/ipo';
import { findWithdrawals, carryOver, Withdrawal } from './withdrawals';

type CompetitionOverride = {
  totalCompetition?: string;
  competitionData?: BrokerCompetition[];
};

const dataDir = path.join(process.cwd(), 'public', 'data');
const listPath = path.join(dataDir, 'ipo_list.json');
const overridePath = path.join(dataDir, 'competition_override.json');
// 공개 사이트(out/)에 실리지 않도록 public/ 밖에 둔다. git 추적 밖이라 정기 실행의 reset --hard 에도 남는다.
const cacheDir = path.join(process.cwd(), '.cache');
const withdrawnPath = path.join(cacheDir, 'ipo_withdrawn.json');

// 공모 철회 등으로 일정·알림에서 빼야 하는 종목(id 기준). 스크래핑 소스가 철회를 늦게 반영해도
// 매 실행(데이터 수집 → 이 스크립트 → 빌드 → 텔레그램)마다 여기서 빠진다.
// 2026-12-04 이노보테라퓨틱스 공모 철회 후에도 12-07~08 청약 예정으로 남아 있던 일로 추가.
const excludedPath = path.join(process.cwd(), 'scripts', 'excluded-ipos.json');
const excluded: Record<string, { companyName?: string; reason?: string }> = fs.existsSync(excludedPath)
  ? JSON.parse(fs.readFileSync(excludedPath, 'utf-8'))
  : {};

async function main() {
  const ipoList: IPO[] = JSON.parse(fs.readFileSync(listPath, 'utf-8'));
  const overrides: Record<string, CompetitionOverride> = JSON.parse(fs.readFileSync(overridePath, 'utf-8'));

  // 수동 목록에 없는 새 철회는 DART 에서 찾는다. 조회에 실패해도 배포는 계속하고 텔레그램에 알린다.
  type Saved = { lastSuccessAt?: string; auto?: Withdrawal[]; review?: Withdrawal[] };
  let previous: Saved = {};
  try { previous = JSON.parse(fs.readFileSync(withdrawnPath, 'utf-8')); } catch { /* 첫 실행 */ }
  const now = new Date().toISOString();
  const candidates = ipoList.filter(ipo => !excluded[ipo.id]);
  const withDate = (list: Withdrawal[]) => list.map(w => ({
    ...w,
    firstDetectedAt: [...(previous.auto ?? []), ...(previous.review ?? [])].find(p => p.id === w.id && p.rceptNo === w.rceptNo)?.firstDetectedAt ?? now,
  }));
  let auto: Withdrawal[] = [];
  let review: Withdrawal[] = [];
  let checkError = '';
  let lastSuccessAt = previous.lastSuccessAt ?? '';
  try {
    const found = await findWithdrawals(candidates);
    auto = withDate(found.withdrawals);
    review = withDate(found.review);
    if (found.failedIds.length > 0) {
      checkError = `철회 대상 확인 실패 ${found.failedIds.length}건`;
      // 확인 못 한 종목은 어제 결과를 그대로 이어받는다.
      const keep = (list: Withdrawal[] = []) => carryOver(list, candidates).filter(w => found.failedIds.includes(w.id));
      auto = [...auto, ...keep(previous.auto)];
      review = [...review, ...keep(previous.review)];
    } else {
      lastSuccessAt = now;
    }
  } catch (err) {
    checkError = err instanceof Error ? err.message : String(err);
    // 어제까지 감지한 철회 종목은 계속 뺀다.
    auto = carryOver(previous.auto ?? [], candidates);
    review = carryOver(previous.review ?? [], candidates);
  }
  if (checkError) console.log(`apply-override: DART 철회 확인 문제 — ${checkError}`);
  for (const w of auto) console.log(`apply-override: DART 철회 확인 ${w.id} ${w.companyName} (접수번호 ${w.rceptNo})`);
  for (const w of review) console.log(`apply-override: 철회신고서 있음, 공모 철회인지 불명(제외 안 함) ${w.id} ${w.companyName} (접수번호 ${w.rceptNo})`);
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(withdrawnPath, JSON.stringify({ checkedAt: now, lastSuccessAt, checkError, auto, review }, null, 2));
  const autoIds = new Set(auto.map(w => w.id));

  const kept = ipoList.filter(ipo => {
    if (autoIds.has(ipo.id)) return false;
    const entry = excluded[ipo.id];
    if (!entry) return true;
    console.log(`apply-override: 제외 ${ipo.id} ${ipo.companyName} — ${entry.reason ?? '사유 없음'}`);
    return false;
  });

  const merged = kept.map(ipo => {
    const override = overrides[ipo.id];
    if (!override) return ipo;
    return {
      ...ipo,
      ...(override.totalCompetition ? { totalCompetition: override.totalCompetition } : {}),
      ...(override.competitionData && override.competitionData.length > 0 ? { competitionData: override.competitionData } : {}),
    };
  });

  fs.writeFileSync(listPath, JSON.stringify(merged, null, 2));

  const count = Object.keys(overrides).length;
  console.log(`apply-override: ${count}개 항목 머지 완료 → ipo_list.json 업데이트`);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
