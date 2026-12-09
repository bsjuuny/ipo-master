/**
 * DART 공개 공시검색(키 불필요)에서 '철회신고서'를 찾아 공모 철회 종목을 가려낸다.
 */
import axios from 'axios';
import * as cheerio from 'cheerio';
import { IPO } from '../src/types/ipo';

export type Filing = { corpName: string; reportName: string; rceptNo: string };
export type Search = (params: { reportName: string; corpName?: string; from: string; to: string }) => Promise<Filing[]>;
export type Withdrawal = { id: string; companyName: string; date: string; rceptNo: string; firstDetectedAt?: string };
/** 철회신고서 본문을 읽어 오는 함수(시험에서 바꿔 끼운다). */
export type ReadDoc = (rceptNo: string) => Promise<string>;
export type FindResult = {
  /** 공모 철회로 확인돼 뺄 종목 */
  withdrawals: Withdrawal[];
  /** 철회신고서는 있지만 공모 철회인지 확신 못 하는 종목 — 빼지 않고 알리기만 한다 */
  review: Withdrawal[];
  /** 확인 중 조회가 실패한 종목 id — 빼지도 풀지도 않고 이전 결과를 이어받는다 */
  failedIds: string[];
};

const LOOKBACK_DAYS = 90;
const MAX_PAGES = 10;

export const normalizeName = (name: string) =>
  name.replace(/주식회사|㈜|\(.*?\)|\s+/g, '').toUpperCase();

export function parseFilingsPage(html: string): { filings: Filing[]; rowCount: number } {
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
  return { filings, rowCount: rows.length };
}

export const parseFilings = (html: string): Filing[] => parseFilingsPage(html).filings;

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
    const { filings, rowCount } = parseFilingsPage(data);
    all.push(...filings);
    if (rowCount < 100) return all; // 행 수로 판단한다 — 접수번호 없는 행이 있어도 다음 쪽을 놓치지 않게
  }
  throw new Error('DART 검색 결과가 너무 많습니다');
};

const HEADERS = { 'User-Agent': 'Mozilla/5.0' };

/** 철회신고서 본문 글자만 가져온다. 철회 대상 증권과 사유가 여기에만 있다. */
export const readWithdrawalDoc: ReadDoc = async (rceptNo) => {
  const main = (await axios.get(`https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${rceptNo}`, { headers: HEADERS, timeout: 20000 })).data as string;
  const a = main.match(/viewDoc\("(\d{14})", "(\d+)", "(\d+)", "(\d+)", "(\d+)", "([^"]+)"/);
  if (!a) throw new Error('철회신고서 본문 주소를 찾지 못했습니다');
  const { data } = await axios.get('https://dart.fss.or.kr/report/viewer.do', {
    params: { rcpNo: a[1], dcmNo: a[2], eleId: a[3], offset: a[4], length: a[5], dtd: a[6] },
    headers: HEADERS, timeout: 20000,
  });
  const text = cheerio.load(String(data)).text().replace(/\s+/g, ' ');
  if (!text.includes('철회')) throw new Error('철회신고서 본문 형식이 바뀌었습니다');
  return text;
};

/** 보통주 공모 철회면 'ipo', 사채·합병 등 다른 증권이거나 알 수 없으면 'other'. */
export function classifyWithdrawal(text: string): 'ipo' | 'other' {
  if (/사채|채무증권|합병|분할|파생결합|수익증권/.test(text)) return 'other';
  return /보통주|공모/.test(text) ? 'ipo' : 'other';
}

/**
 * DART 조회가 실패한 날에도 전날까지 감지한 철회 종목을 계속 뺀다(이름이 같은 종목만).
 * 안 그러면 장애 하루 동안 철회 종목이 사이트·텔레그램에 다시 나온다.
 */
export function carryOver(previous: Withdrawal[], ipos: IPO[]): Withdrawal[] {
  return previous.filter(w => ipos.some(i => i.id === w.id && normalizeName(i.companyName) === normalizeName(w.companyName)));
}

const yyyymmdd = (d: Date) => new Date(d.getTime() + 9 * 3600e3).toISOString().slice(0, 10).replace(/-/g, '');

export async function findWithdrawals(
  ipos: IPO[], search: Search = searchDart, now = new Date(), readDoc: ReadDoc = readWithdrawalDoc,
): Promise<FindResult> {
  const to = yyyymmdd(now);
  const from = yyyymmdd(new Date(now.getTime() - LOOKBACK_DAYS * 86400e3));

  // 회사별 가장 최근 철회신고서. 여기서 실패하면 전체 실패로 보고 호출한 쪽이 이전 결과를 이어받는다.
  const latest = new Map<string, Filing>();
  for (const f of await search({ reportName: '철회신고서', from, to })) {
    const key = normalizeName(f.corpName);
    const prev = latest.get(key);
    if (!prev || f.rceptNo > prev.rceptNo) latest.set(key, f);
  }

  const result: FindResult = { withdrawals: [], review: [], failedIds: [] };
  for (const ipo of ipos) {
    const filing = latest.get(normalizeName(ipo.companyName));
    if (!filing) continue;
    const date = filing.rceptNo.slice(0, 8);
    // 철회 전에 이미 상장한 회사의 철회신고서는 유상증자 등 다른 건이다.
    const listing = (ipo.listingDate ?? '').replace(/\D/g, '');
    if (listing.length === 8 && listing < date) continue;
    const entry: Withdrawal = { id: ipo.id, companyName: ipo.companyName, date, rceptNo: filing.rceptNo };
    try {
      // 철회 뒤에 증권신고서를 다시 냈으면 재추진이므로 남긴다.
      const later = await search({ reportName: '증권신고서', corpName: filing.corpName, from: date, to });
      const refiled = later.some(f =>
        normalizeName(f.corpName) === normalizeName(filing.corpName)
        && f.reportName.includes('증권신고서(지분증권)')
        && f.rceptNo > filing.rceptNo);
      if (refiled) continue;
      // 같은 회사의 사채(CB 등) 철회가 공모주 철회로 오인되지 않게 본문에서 대상 증권을 확인한다.
      (classifyWithdrawal(await readDoc(filing.rceptNo)) === 'ipo' ? result.withdrawals : result.review).push(entry);
    } catch {
      result.failedIds.push(ipo.id);
    }
  }
  return result;
}
