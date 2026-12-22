#!/usr/bin/env node
// gBizINFO API で「東京の小さい会社が何社取れて、どの欄がどれだけ埋まっているか」を調べる（収集データは使わない・変更しない）
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { FIELDS, fillCounts, filled, gbizClient, spread } from './lib/gbizapi.js';
import { log } from './lib/util.js';

const { values: opt } = parseArgs({ options: { n: { type: 'string', default: '30' }, out: { type: 'string', default: 'out/gbiz' } } });
const N = Number(opt.n);
const api = gbizClient(process.env.GBIZINFO_API_TOKEN);

const TOKYO = { prefecture: '13', corporate_type: '301,305' }; // 株式会社・合同会社
const GROUPS = [
  { key: 'small', label: '東京都・従業員1〜20人', params: { ...TOKYO, employee_number_from: '1', employee_number_to: '20' } },
  { key: 'capital', label: '東京都・資本金1,000万円以下', params: { ...TOKYO, capital_stock_from: '1', capital_stock_to: '10000000' } },
  { key: 'all', label: '東京都・条件なし（一覧の先頭側）', params: TOKYO, maxPage: 1 },
];

const csv = (rows) => '﻿' + rows.map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');

fs.mkdirSync(opt.out, { recursive: true });
const report = { at: new Date().toISOString(), groups: [] };
for (const g of GROUPS) {
  const rec = { key: g.key, label: g.label };
  report.groups.push(rec);
  try {
    const { rows, capped } = await api.search(g.params, { maxPage: g.maxPage });
    rec.total = rows.length;
    rec.capped = capped;
    log(`gBizINFO ${g.label}: ${rows.length}社${capped ? '以上' : ''}`);
    fs.writeFileSync(`${opt.out}/list_${g.key}.csv`, csv([['法人番号', '会社名', '郵便番号', '所在地'], ...rows.map((r) => [r.corporate_number, r.name, r.postal_code, r.location])]));
    rec.sample = [];
    for (const r of spread(rows, N)) {
      const d = await api.detail(r.corporate_number);
      if (d) rec.sample.push(Object.fromEntries([['corporate_number', d.corporate_number], ...FIELDS.map(([k]) => [k, d[k] ?? null])]));
    }
    rec.counts = fillCounts(rec.sample);
  } catch (e) {
    rec.error = e.message;
    log(`! ${g.label}: ${e.message}`);
  }
}

const num = (n) => n.toLocaleString('ja-JP');
const md = [
  '# gBizINFO の試し取り',
  `実行: ${report.at}`,
  '',
  `| 条件（株式会社・合同会社） | 一覧の件数 | 詳細を見た数 | ${FIELDS.map(([, l]) => l).join(' | ')} |`,
  `|---|---|---|${FIELDS.map(() => '---').join('|')}|`,
  ...report.groups.map((g) => (g.error ? `| ${g.label} | 失敗: ${g.error} |` : `| ${g.label} | ${num(g.total)}${g.capped ? '以上' : ''} | ${g.sample.length} | ${FIELDS.map(([k]) => g.counts[k]).join(' | ')} |`)),
];
for (const g of report.groups.filter((x) => x.sample?.length)) {
  md.push('', `## ${g.label}: 例`, '| 会社名 | 所在地 | 従業員数 | 資本金 | ホームページ | 業種・営業品目 |', '|---|---|---|---|---|---|');
  for (const r of g.sample.slice(0, 10)) {
    md.push(`| ${r.name} | ${r.location ?? '-'} | ${r.employee_number ?? '-'} | ${r.capital_stock ?? '-'} | ${r.company_url || '-'} | ${[r.industry, r.business_items].filter(filled).flat().join('、').slice(0, 60) || '-'} |`);
  }
}
fs.writeFileSync(`${opt.out}/report.md`, md.join('\n'));
fs.writeFileSync(`${opt.out}/report.json`, JSON.stringify(report, null, 1));
console.log(md.slice(0, 7).join('\n'));
if (report.groups.every((g) => g.error)) process.exit(1);
