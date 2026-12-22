#!/usr/bin/env node
/**
 * 連絡先の取得可否の検証（GitHub Actions 用）。
 * 少数の会社について、次の取得元から 会社名・所在地・担当者名・メールアドレス・電話番号 が実際に取れるかを調べ、
 * 項目ごとの取得数と、見つかった値・取得元URLを report.json / report.md に出す。収集データ(companies.json)は変更しない。
 *
 *  1. 特定商取引法の表記ページ（公式サイトのリンク、または一般的なパス）
 *  2. 公式サイトの会社概要ページ・問い合わせページ
 *  3. PR TIMES のプレスリリース末尾の「お問い合わせ先」
 *  4. 有価証券報告書の表紙（EDINET・事務連絡者）
 * robots.txt は守り、同一ホストは 2.5 秒以上あける。1社あたり数ページだけ見る。
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { Crawler } from './lib/crawler.js';
import { proxyPoolFromEnv } from './lib/proxy.js';
import { Store } from './lib/store.js';
import { consolidate } from './lib/merge.js';
import { findProfileLinks } from './lib/extract.js';
import { isTokushoho, parseTokushoho, parseProfile, parsePressContact, extractEmails, extractPhones } from './lib/contactinfo.js';
import { Edinet } from './sources/edinet.js';
import { readZip } from './lib/zip.js';
import { clip } from './lib/util.js';

const { values: opt } = parseArgs({
  options: {
    n: { type: 'string', default: '10' }, // 検証する会社数（化粧品D2C の判定OKから）
    'press-n': { type: 'string', default: '6' }, // PR TIMES を調べる会社数
    out: { type: 'string', default: 'out/probe' },
    'no-proxy': { type: 'boolean', default: false },
    'edinet-doc': { type: 'string', default: 'S100XTTF' }, // 有報の表紙を見る書類ID（既定: ミルボン）
  },
});

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const SHOP_TEXT = /オンライン(ショップ|ストア)|公式(通販|ショップ|ストア)|通販サイト|ONLINE\s?(SHOP|STORE)|公式オンライン/i;
const TOKUSHO_PATHS = ['/tokushoho', '/tokushoho/', '/law', '/law/', '/legal', '/pages/tokushoho', '/pages/law', '/policies/legal-notice', '/tokusho', '/specified-commercial-transactions'];

const crawler = new Crawler({ minDelayMs: 2500, proxies: opt['no-proxy'] ? null : proxyPoolFromEnv() });
const store = new Store();

const snap = async (url, o = {}) => {
  try {
    return await crawler.snapshot(url, { retries: 0, timeoutMs: 30000, ...o });
  } catch (e) {
    return { error: e.message.split('\n')[0].slice(0, 100) };
  }
};

const pick = (c) => ({ c, r: consolidate(c, { minEmployees: 20 }) });
const all = store.all().map(pick);
const d2c = all.filter(({ c, r }) => c.seedCategories.includes('cosme_d2c') && r.status === 'OK' && r.officialUrl);
const chosen = d2c.slice(0, Number(opt.n));
const withPr = all.filter(({ c, r }) => c.sources.some((s) => s.source === 'prtimes') && r.officialUrl);
const pressTargets = [...chosen.filter(({ c }) => c.sources.some((s) => s.source === 'prtimes')), ...withPr.filter((x) => !chosen.includes(x))].slice(0, Number(opt['press-n']));
log(`対象: 特商法・会社概要 ${chosen.length}社 / PR TIMES ${pressTargets.length}社 (化粧品D2Cの判定OK ${d2c.length}社から)`);

await crawler.launch();
const report = { startedAt: new Date().toISOString(), proxy: !!crawler.proxies, companies: [], press: [], edinet: null };

/** 1社: 特商法 → 会社概要 → 問い合わせページ */
async function probeCompany({ c, r }) {
  const rec = { name: c.name, official: r.officialUrl, tokushoho: null, profile: null, contact: null, topPage: null };
  const top = await snap(r.officialUrl);
  if (top.error) {
    rec.topPage = { error: top.error };
    return rec;
  }
  rec.topPage = { emails: extractEmails(top.text, top.anchors), phones: extractPhones(top.text) };
  // 特商法ページ: 公式サイトのリンク・一般的なパス → 無ければ、公式サイトから張られた通販サイトのリンクをたどる
  const tokushoLinks = (page) => (page.anchors ?? []).filter((a) => /^https?:/.test(a.href ?? '') && (/特定商取引|特商法/.test(a.text ?? '') || /tokusho|tokutei|legal-notice|specified|\/law(\/|\.|$)/i.test(a.href))).map((a) => a.href.split('#')[0]);
  const findTokushoho = async (urls) => {
    for (const u of [...new Set(urls)]) {
      const s = await snap(u);
      if (!s.error && isTokushoho(s.text)) return { url: u, ...parseTokushoho(s.text, s.anchors) };
    }
    return null;
  };
  const origin = new URL(top.finalUrl ?? r.officialUrl).origin;
  const own = tokushoLinks(top).slice(0, 2);
  rec.tokushoho = await findTokushoho(own.length ? own : TOKUSHO_PATHS.slice(0, 4).map((p) => origin + p));
  if (!rec.tokushoho) {
    const shop = (top.anchors ?? []).find((a) => /^https?:/.test(a.href ?? '') && SHOP_TEXT.test(a.text ?? '') && a.href.split('#')[0] !== r.officialUrl);
    if (shop) {
      rec.shop = shop.href.split('#')[0];
      const s = await snap(rec.shop);
      if (!s.error) rec.tokushoho = await findTokushoho(tokushoLinks(s).slice(0, 2));
    }
  }
  // 会社概要ページ
  for (const l of findProfileLinks(top.anchors, r.officialUrl).slice(0, 2)) {
    const s = await snap(l.url);
    if (s.error) continue;
    rec.profile = { url: l.url, ...parseProfile(s.text, s.anchors) };
    if (rec.profile.company || rec.profile.address) break;
  }
  // 問い合わせページ（収集済みのURL）
  if (r.contactUrl) {
    const s = await snap(r.contactUrl);
    rec.contact = s.error ? { url: r.contactUrl, error: s.error } : { url: r.contactUrl, emails: extractEmails(s.text, s.anchors), phones: extractPhones(s.text) };
  }
  return rec;
}

for (const x of chosen) {
  log(`会社: ${x.c.name}`);
  report.companies.push(await probeCompany(x));
}

/** PR TIMES: 企業ページ → 最新リリース2件 → 末尾の問い合わせ先 */
for (const { c } of pressTargets) {
  const src = c.sources.find((s) => s.source === 'prtimes');
  log(`PR TIMES: ${c.name}`);
  const rec = { name: c.name, companyPage: src.url, releases: [] };
  const page = await snap(src.url, { settleMs: 1500 });
  if (page.error) rec.error = page.error;
  else {
    const rel = [...new Set((page.anchors ?? []).map((a) => a.href).filter((h) => /\/main\/html\/rd\/p\/\d+\.\d+\.html/.test(h)))].slice(0, 3);
    rec.releaseLinks = rel.length;
    for (const u of rel) {
      const s = await snap(u, { settleMs: 1000 });
      rec.releases.push(s.error ? { url: u, error: s.error } : { url: u, title: clip(s.title ?? '', 60), ...parsePressContact(s.text) });
    }
  }
  report.press.push(rec);
}

/** EDINET: 有報の表紙（事務連絡者・電話） */
try {
  const ed = new Edinet({ cacheDir: 'out/edinet-cache' });
  const buf = await ed.get(`/documents/${opt['edinet-doc']}?type=5`);
  const ent = readZip(buf).find((e) => /XBRL_TO_CSV\/jpcrp030000-asr-.*\.csv$/i.test(e.name));
  const rows = [];
  for (const line of new TextDecoder('utf-16le').decode(ent.data).split(/\r?\n/)) {
    const cells = line.split('\t').map((x) => x.replace(/^"|"$/g, ''));
    if (/事務連絡者|連絡場所|電話番号|代表者の役職氏名|本店の所在の場所|メール|E-mail/.test(cells[1] ?? '') && !/テキストブロック/.test(cells[1])) rows.push({ element: cells[0], label: cells[1], value: clip(cells[8] ?? '', 80) });
  }
  report.edinet = { doc: opt['edinet-doc'], rows: rows.slice(0, 12) };
} catch (e) {
  report.edinet = { error: String(e.message).replace(/Subscription-Key=[^&\s]+/g, '***').slice(0, 120) };
}

await crawler.close();

// ---------------------------------------------------------------- 集計
const has = (v) => (Array.isArray(v) ? v.length > 0 : !!v);
const fieldsOf = (o) => ({ 会社名: has(o?.company), 所在地: has(o?.address), 担当者名: has(o?.person), メールアドレス: has(o?.email) || has(o?.emails), 電話番号: has(o?.phone) || has(o?.phones) });
const tally = (list, get) => {
  const t = { 会社名: 0, 所在地: 0, 担当者名: 0, メールアドレス: 0, 電話番号: 0 };
  for (const x of list) for (const [k, v] of Object.entries(fieldsOf(get(x)))) if (v) t[k]++;
  return t;
};
const row = (name, n, t) => `| ${name} | ${n} | ${Object.values(t).join(' | ')} |`;
const releases = report.press.flatMap((p) => p.releases.filter((x) => !x.error));
const press = releases.filter((x) => x.found);
const md = [
  '# 連絡先の取得可否（実データ）',
  '',
  `実行: ${report.startedAt} / プロキシ: ${report.proxy ? 'あり' : 'なし'}`,
  '',
  '| 取得元 | 調べた数 | 会社名 | 所在地 | 担当者名 | メール | 電話 |',
  '|---|---|---|---|---|---|---|',
  row('特商法ページ（見つかったもの）', `${report.companies.filter((x) => x.tokushoho).length}/${report.companies.length}社`, tally(report.companies.filter((x) => x.tokushoho), (x) => x.tokushoho)),
  row('会社概要ページ', `${report.companies.filter((x) => x.profile).length}/${report.companies.length}社`, tally(report.companies.filter((x) => x.profile), (x) => x.profile)),
  row('問い合わせページ', `${report.companies.filter((x) => x.contact && !x.contact.error).length}/${report.companies.length}社`, tally(report.companies.filter((x) => x.contact && !x.contact.error), (x) => x.contact)),
  row('PR TIMES 本文の窓口（あったもの）', `${press.length}/${releases.length}件`, tally(press, (x) => x)),
  '',
  `PR TIMES で「メディア会員だけが見られる連絡先」があるリリース: ${releases.filter((x) => x.mediaOnly).length}/${releases.length}件（ログインが必要なため取得しない）`,
  '',
  '## 会社ごと',
  '',
  ...report.companies.flatMap((x) => [
    `### ${x.name}`,
    x.topPage?.error ? `- 公式サイトを開けない: ${x.topPage.error}` : '',
    x.tokushoho ? `- 特商法 ${x.tokushoho.url}\n  - 会社名: ${x.tokushoho.company ?? '-'} / 責任者: ${x.tokushoho.person ?? '-'} / 所在地: ${x.tokushoho.address ?? '-'} / 電話: ${x.tokushoho.phone ?? '-'} / メール: ${x.tokushoho.email ?? '-'}` : '- 特商法ページ: 見つからず',
    x.profile ? `- 会社概要 ${x.profile.url}\n  - 会社名: ${x.profile.company ?? '-'} / 代表者: ${x.profile.person ?? '-'} / 所在地: ${x.profile.address ?? '-'} / 電話: ${x.profile.phone ?? '-'} / メール: ${x.profile.email ?? '-'}` : '- 会社概要: 取れず',
    x.contact ? `- 問い合わせページ ${x.contact.url}: ${x.contact.error ? 'エラー ' + x.contact.error : `メール ${x.contact.emails.join(', ') || '-'} / 電話 ${x.contact.phones.join(', ') || '-'}`}` : '',
    x.topPage && !x.topPage.error ? `- トップページ: メール ${x.topPage.emails.join(', ') || '-'} / 電話 ${x.topPage.phones.join(', ') || '-'}` : '',
    '',
  ]),
  '## PR TIMES リリース末尾の問い合わせ先',
  '',
  ...report.press.flatMap((p) => [
    `### ${p.name}`,
    p.error ? `- 企業ページを開けない: ${p.error}` : `- 企業ページのリリースリンク: ${p.releaseLinks ?? 0}件`,
    ...p.releases.map((x) => (x.error ? `- ${x.url}: エラー ${x.error}` : x.found ? `- ${x.title} ${x.url}\n  - 担当者: ${x.person ?? '-'} / メール: ${x.emails.join(', ') || '-'} / 電話: ${x.phones.join(', ') || '-'}\n  - 原文: ${x.block}` : `- ${x.title} ${x.url}: 本文に窓口の記載なし${x.mediaOnly ? '（会員向けの欄あり）' : ''}`)),
    '',
  ]),
  '## 有価証券報告書の表紙（EDINET）',
  '',
  ...(report.edinet?.error ? [`- エラー: ${report.edinet.error}`] : (report.edinet?.rows ?? []).map((r) => `- ${r.label}: ${r.value}  (${r.element})`)),
  '',
].filter((l) => l !== '');
fs.mkdirSync(opt.out, { recursive: true });
fs.writeFileSync(path.join(opt.out, 'report.json'), JSON.stringify(report, null, 1));
fs.writeFileSync(path.join(opt.out, 'report.md'), md.join('\n') + '\n');
console.log('\n' + md.join('\n'));
process.exit(0);
