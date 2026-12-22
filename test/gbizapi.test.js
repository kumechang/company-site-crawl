import test from 'node:test';
import assert from 'node:assert/strict';
import { fillCounts, gbizClient, spread } from '../src/lib/gbizapi.js';

const reply = (rows, status = 200) => ({ ok: status < 400, status, json: async () => ({ 'hojin-infos': rows }) });

test('gbizClient: トークンはヘッダで渡し、件数が limit 未満になるまでページを送る', async () => {
  const seen = [];
  const api = gbizClient('secret-token', {
    delayMs: 0,
    fetchImpl: async (url, o) => {
      seen.push([url, o.headers['X-hojinInfo-api-token']]);
      return reply(url.includes('page=1&') ? [{ name: 'a' }, { name: 'b' }] : [{ name: 'c' }]);
    },
  });
  const r = await api.search({ prefecture: '13' }, { limit: 2 });
  assert.deepEqual([r.rows.length, r.capped, seen.length], [3, false, 2]);
  assert.ok(seen.every(([url, t]) => t === 'secret-token' && !url.includes('secret-token')));
  assert.equal((await api.search({}, { limit: 2, maxPage: 1 })).capped, true);
});

test('gbizClient: エラー文にトークンを含めない。404 は該当なし', async () => {
  const api = gbizClient('secret-token', { delayMs: 0, fetchImpl: async (url) => reply([], url.endsWith('/1') ? 404 : 401) });
  assert.equal(await api.detail('1'), null);
  await assert.rejects(api.detail('2'), (e) => /HTTP 401/.test(e.message) && !e.message.includes('secret-token'));
  assert.throws(() => gbizClient(''), /GBIZINFO_API_TOKEN/);
});

test('fillCounts / spread', () => {
  const c = fillCounts([{ name: 'a', employee_number: 0, industry: [], company_url: '' }, { name: 'b', industry: ['x'] }]);
  assert.deepEqual([c.name, c.employee_number, c.industry, c.company_url], [2, 1, 1, 0]);
  assert.deepEqual(spread([1, 2, 3, 4, 5, 6], 3), [2, 4, 6]);
});
