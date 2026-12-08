import fs from 'fs';
import path from 'path';
import type { Metadata } from 'next';
import { IPO } from '@/types/ipo';
import IPODetailClient from '@/components/IPODetailClient';
import { notFound } from 'next/navigation';
import Link from 'next/link';

/**
 * 철회로 목록에서 뺀 종목. 업로드가 서버의 옛 상세 페이지를 지우지 않으므로 안내 페이지로 덮어쓴다.
 */
function getWithdrawn(): Map<string, string> {
  const read = (...segments: string[]) => {
    const file = path.join(process.cwd(), ...segments);
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
  };
  const manual: Record<string, { companyName?: string }> = read('scripts', 'excluded-ipos.json') ?? {};
  const auto: { id: string; companyName: string }[] = read('public', 'data', 'ipo_withdrawn.json')?.auto ?? [];
  return new Map([
    ...Object.entries(manual).map(([id, v]) => [id, v.companyName ?? ''] as [string, string]),
    ...auto.map(w => [w.id, w.companyName] as [string, string]),
  ]);
}

export async function generateStaticParams() {
  try {
    const dataPath = path.join(process.cwd(), 'public', 'data', 'ipo_list.json');
    if (!fs.existsSync(dataPath)) return [];
    const file = fs.readFileSync(dataPath, 'utf8');
    const data: IPO[] = JSON.parse(file);
    const ids = new Set([...data.map((ipo) => ipo.id), ...getWithdrawn().keys()]);
    return [...ids].map((id) => ({ id }));
  } catch (err) {
    console.error('Error generating static params:', err);
    return [];
  }
}

async function getIpoData(id: string): Promise<IPO | null> {
  try {
    const dataPath = path.join(process.cwd(), 'public', 'data', 'ipo_list.json');
    if (!fs.existsSync(dataPath)) return null;
    const file = fs.readFileSync(dataPath, 'utf8');
    const data: IPO[] = JSON.parse(file);
    return data.find(i => i.id === id) || null;
  } catch (err) {
    console.error('Error fetching IPO data:', err);
    return null;
  }
}

const SITE_URL = 'https://bsjuuny2026.mycafe24.com/ipomaster';
const won = (n?: number) => (n ? `${n.toLocaleString('ko-KR')}원` : '');

/**
 * 검색 결과에 나오는 제목·설명. 수집한 사실 값(일정·공모가·주관사·업종)만 쓴다.
 * investmentPoints·riskFactors·aiVerdict 는 근거 없는 문구가 섞여 있어 넣지 않는다.
 */
function ipoMetadata(ipo: IPO | null, id: string): Metadata {
  if (!ipo) return { title: '공모주', robots: { index: false } };
  const sub = ipo.subscriptionStart
    ? `${ipo.subscriptionStart}${ipo.subscriptionEnd ? `~${ipo.subscriptionEnd}` : ''}`
    : '';
  const price = ipo.offeringPrice
    ? `확정 공모가 ${won(ipo.offeringPrice)}`
    : ipo.priceBandLow && ipo.priceBandHigh && ipo.priceBandLow !== ipo.priceBandHigh
      ? `희망 공모가 ${won(ipo.priceBandLow)}~${won(ipo.priceBandHigh)}`
      : ipo.priceBandLow ? `공모가 ${won(ipo.priceBandLow)}` : '';
  const parts = [
    sub && `청약 ${sub}`,
    price,
    ipo.listingDate && `상장 ${ipo.listingDate}`,
    ipo.institutionalCompetition && `기관 경쟁률 ${ipo.institutionalCompetition}`,
    ipo.underwriter && `주관사 ${ipo.underwriter}`,
    ipo.sector,
  ].filter(Boolean);
  const title = `${ipo.companyName} 공모주 청약 일정·공모가`;
  const description = `${ipo.companyName} 공모주 ${parts.join(' · ')}. 수요예측·경쟁률·상장 일정을 한눈에 확인하세요.`;
  const url = `${SITE_URL}/ipo/${id}/`;
  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: { title, description, url, type: 'article', locale: 'ko_KR', siteName: 'IPO Master' },
  };
}

export async function generateMetadata(props: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await props.params;
  const ipo = await getIpoData(id);
  const withdrawn = ipo ? undefined : getWithdrawn().get(id);
  if (withdrawn !== undefined) return { title: `${withdrawn} 공모 철회`, robots: { index: false } };
  return ipoMetadata(ipo, id);
}

export default async function IPODetailPage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const ipo = await getIpoData(params.id);

  if (!ipo) {
    const withdrawn = getWithdrawn().get(params.id);
    if (withdrawn === undefined) notFound();
    return (
      <main className="mx-auto max-w-xl px-6 py-24 text-center">
        <h1 className="text-2xl font-bold">{withdrawn} 공모 철회</h1>
        <p className="mt-4">공모가 철회되어 청약 일정을 제공하지 않습니다.</p>
        <Link href="/" className="mt-8 inline-block underline">공모주 목록 보기</Link>
      </main>
    );
  }

  // 견본 문구(investmentPoints·riskFactors·aiVerdict)는 화면에 안 쓰므로 페이지 데이터에도 싣지 않는다.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { investmentPoints, riskFactors, aiVerdict, ...shown } = ipo;
  return <IPODetailClient ipo={shown} />;
}
