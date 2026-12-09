/**
 * DART 공개 공시검색(키 불필요)에서 '철회신고서'를 찾아 공모 철회 종목을 가려낸다.
 */
import axios from 'axios';
import * as cheerio from 'cheerio';
import { IPO } from '../src/types/ipo';

export type Filing = { corpName: string; reportName: string; rceptNo: string };
export type Search = (params: { reportName: string; corpName?: string; from: string; to: string }) => Promise<Filing[]>;
export type Withdrawal = { id: string; companyName: string; date: string; rceptNo: string };

const LOOKBACK_DAYS = 90;
const MAX_PAGES = 10;

export const normalizeName = (name: string) =>
  name.replace(/주식회사|㈜|\(.*?\)|\s+/g, '').toUpperCase();

export function parseFilings(html: string): Filing[] {
  const $ = cheerio.load(html);
  // 표가 없으면 차단·점검·화면 개편이다. '철회 없음'으로 넘기지 않는다.
  if ($('#tbody').length === 0) throw new Error('DART 검색 결과 표를 찾지 못했습니다');
  const rows = $('#tbody tr').toArray();
  const filings = rows.flatMap(tr => {
    const cells = $(tr).find('td');
    const link = cells.eq(2).find('a').first();
    const rceptNo = link.attr('href')?.match(/rcpNo=(\d{14})/)?.[1];
    if (!rceptNo) return [];
    return [{
      corpName: cells.eq(1).find('a').first().text().trim(),
      reportName: link.text().replace(/\s+/g, ''),
      rceptNo,
    }];
  });
  if (filings.length === 0 && rows.length > 0 && !/없습니다/.test($('#tbody').text())) {
    throw new Error('DART 검색 결과 형식이 바뀌었습니다');
  }
  return filings;
}

export const searchDart: Search = async ({ reportName, corpName = '', from, to }) => {
  const all: Filing[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const body = new URLSearchParams({
      currentPage: String(page), maxResults: '100', maxLinks: '10', sort: 'date', series: 'desc',
      textCrpNm: corpName, startDate: from, endDate: to, reportName,
    });
    const { data } = await axios.post('https://dart.fss.or.kr/dsab007/detailSearch.ax', body.toString(), {
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'User-Agent': 'Mozilla/5.0',
        'X-Requested-With': 'XMLHttpRequest',
      },
      timeout: 20000,
    });
    const filings = parseFilings(data);
    all.push(...filings);
    if (filings.length < 100) return all;
  }
  throw new Error('DART 검색 결과가 너무 많습니다');
};

/**
 * DART 조회가 실패한 날에도 전날까지 감지한 철회 종목을 계속 뺀다(이름이 같은 종목만).
 * 안 그러면 장애 하루 동안 철회 종목이 사이트·텔레그램에 다시 나온다.
 */
export function carryOver(previous: Withdrawal[], ipos: IPO[]): Withdrawal[] {
  return previous.filter(w => ipos.some(i => i.id === w.id && normalizeName(i.companyName) === normalizeName(w.companyName)));
}

const yyyymmdd = (d: Date) => new Date(d.getTime() + 9 * 3600e3).toISOString().slice(0, 10).replace(/-/g, '');

export async function findWithdrawals(ipos: IPO[], search: Search = searchDart, now = new Date()): Promise<Withdrawal[]> {
  const to = yyyymmdd(now);
  const from = yyyymmdd(new Date(now.getTime() - LOOKBACK_DAYS * 86400e3));

  // 회사별 가장 최근 철회신고서
  const latest = new Map<string, Filing>();
  for (const f of await search({ reportName: '철회신고서', from, to })) {
    const key = normalizeName(f.corpName);
    const prev = latest.get(key);
    if (!prev || f.rceptNo > prev.rceptNo) latest.set(key, f);
  }

  const result: Withdrawal[] = [];
  for (const ipo of ipos) {
    const filing = latest.get(normalizeName(ipo.companyName));
    if (!filing) continue;
    const date = filing.rceptNo.slice(0, 8);
    // 철회 전에 이미 상장한 회사의 철회신고서는 유상증자 등 다른 건이다.
    const listing = (ipo.listingDate ?? '').replace(/\D/g, '');
    if (listing.length === 8 && listing < date) continue;
    // 철회 뒤에 증권신고서를 다시 냈으면 재추진이므로 남긴다.
    const later = await search({ reportName: '증권신고서', corpName: filing.corpName, from: date, to });
    const refiled = later.some(f =>
      normalizeName(f.corpName) === normalizeName(filing.corpName)
      && f.reportName.includes('증권신고서(지분증권)')
      && f.rceptNo > filing.rceptNo);
    if (refiled) continue;
    result.push({ id: ipo.id, companyName: ipo.companyName, date, rceptNo: filing.rceptNo });
  }
  return result;
}
