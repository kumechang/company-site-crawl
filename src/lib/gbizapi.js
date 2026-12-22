import { sleep } from './util.js';

// gBizINFO REST API v2（仕様: https://api.info.gbiz.go.jp/hojin/swagger-ui/index.html ）
const BASE = 'https://api.info.gbiz.go.jp/hojin/v2/hojin';
export const PAGE_LIMIT = 5000; // 1ページの上限
export const MAX_PAGE = 10; // ページ番号の上限（1条件で最大5万件）

/** トークンはヘッダで渡し、ログやエラー文には出さない */
export function gbizClient(token, { fetchImpl = fetch, delayMs = 500 } = {}) {
  if (!token) throw new Error('GBIZINFO_API_TOKEN がありません');
  async function get(url) {
    await sleep(delayMs);
    const res = await fetchImpl(url, { headers: { 'X-hojinInfo-api-token': token, accept: 'application/json' }, signal: AbortSignal.timeout(60000) });
    if (res.status === 404) return { 'hojin-infos': [] };
    if (!res.ok) throw new Error(`gBizINFO API HTTP ${res.status}`);
    return res.json();
  }
  return {
    /** 条件に合う法人の一覧（法人番号・名称・所在地）。capped=true は上限に達して続きがある */
    async search(params, { maxPage = MAX_PAGE, limit = PAGE_LIMIT } = {}) {
      const rows = [];
      for (let page = 1; page <= maxPage; page++) {
        const got = (await get(`${BASE}?${new URLSearchParams({ ...params, page, limit })}`))['hojin-infos'] ?? [];
        rows.push(...got);
        if (got.length < limit) return { rows, capped: false };
      }
      return { rows, capped: true };
    },
    /** 法人番号を指定して基本情報を取る。無ければ null */
    async detail(corporateNumber) {
      return (await get(`${BASE}/${encodeURIComponent(corporateNumber)}`))['hojin-infos']?.[0] ?? null;
    },
  };
}

export const FIELDS = [
  ['name', '会社名'],
  ['location', '所在地'],
  ['representative_name', '代表者名'],
  ['company_url', 'ホームページ'],
  ['employee_number', '従業員数'],
  ['capital_stock', '資本金'],
  ['business_summary', '事業概要'],
  ['industry', '業種'],
  ['business_items', '営業品目'],
];

export const filled = (v) => (Array.isArray(v) ? v.length > 0 : v !== null && v !== undefined && String(v).trim() !== '' && v !== '-');

/** 欄ごとの埋まった件数 */
export const fillCounts = (records) => Object.fromEntries(FIELDS.map(([k]) => [k, records.filter((r) => filled(r[k])).length]));

/** 再現できるように間隔を一定にして n 件を抜き出す */
export function spread(rows, n) {
  if (rows.length <= n) return [...rows];
  return Array.from({ length: n }, (_, i) => rows[Math.floor((i + 0.5) * (rows.length / n))]);
}
