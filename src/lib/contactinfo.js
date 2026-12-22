import { nfkc } from './util.js';

/**
 * ページ本文から連絡先(メール・電話)と、ラベル付きの項目(会社名・所在地・責任者名など)を読み取る。
 * 取得可否の検証用(src/probe-contacts.js)。値の正しさの判定はしない。見つかった生の値を返す。
 */

const IMAGE_TLD = /\.(png|jpe?g|gif|webp|svg|js|css|ico|woff2?)$/i;
const JUNK_DOMAIN = /(^|\.)(example\.(com|jp|co\.jp)|sentry\.io|wixpress\.com|domain\.com|email\.com)$/i;

/** 「info＠example.co.jp」「info [at] example.co.jp」「info(at)example.co.jp」などを通常の表記にする */
export function deobfuscate(text) {
  return nfkc(text ?? '')
    .replace(/\s*[\[(<{]\s*(?:at|AT|アット)\s*[\])>}]\s*/g, '@')
    .replace(/\s*[\[(<{]\s*(?:dot|DOT|ドット)\s*[\])>}]\s*/g, '.');
}

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;

/** メールアドレス(重複なし・小文字)。本文のほか、mailto: リンクからも拾う */
export function extractEmails(text, anchors = []) {
  const out = new Set();
  const add = (e) => {
    const v = e.toLowerCase().replace(/[.,;:]+$/, '');
    const domain = v.split('@')[1] ?? '';
    if (IMAGE_TLD.test(v) || JUNK_DOMAIN.test(domain)) return;
    out.add(v);
  };
  for (const m of deobfuscate(text).matchAll(EMAIL_RE)) add(m[0]);
  for (const a of anchors) {
    if (!/^mailto:/i.test(a.href ?? '')) continue;
    let addr = a.href.replace(/^mailto:/i, '').split('?')[0];
    try {
      addr = decodeURIComponent(addr);
    } catch {}
    for (const m of deobfuscate(addr).matchAll(EMAIL_RE)) add(m[0]);
  }
  return [...out];
}

const PHONE_RE = /(?<![\d-])(0120-\d{2,3}-\d{3,4}|0\d{1,4}-\d{1,4}-\d{3,4}|\(0\d{1,4}\)\s?\d{1,4}-\d{3,4})(?![\d-])/g;

/** 電話番号(重複なし)。ハイフン区切りのものだけ（数字の羅列は誤検出が多いため） */
export function extractPhones(text) {
  const out = new Set();
  for (const m of nfkc(text ?? '').matchAll(PHONE_RE)) out.add(m[1].replace(/^\(/, '').replace(/\)\s?/, '-').replace(/\s+/g, ''));
  return [...out];
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * `ラベル 値` / `ラベル：値` / `ラベル<TAB>値` / `ラベル⏎値` の並びから、項目ごとの最初の値を取る。
 * fields: { キー: [ラベル候補…] }（長いラベルを先に書く）
 */
export function labeled(text, fields) {
  const ls = nfkc(text ?? '').split('\n').map((x) => x.trim()).filter(Boolean);
  const all = Object.values(fields).flat();
  const isLabelLine = (l) => all.some((lb) => new RegExp(`^${esc(lb)}(?:[\\t:：]|\\s|$)`).test(l));
  const out = {};
  for (const [key, labels] of Object.entries(fields)) {
    for (let i = 0; i < ls.length && out[key] == null; i++) {
      for (const lb of labels) {
        const m = ls[i].match(new RegExp(`^${esc(lb)}(?:[\\t:：]\\s*|\\s+)?(.*)$`));
        if (!m) continue;
        if (m[1] && m[1].length <= 200) out[key] = m[1].trim();
        else if (!m[1] && ls[i + 1] && !isLabelLine(ls[i + 1]) && ls[i + 1].length <= 200) out[key] = ls[i + 1];
        if (out[key] != null) break;
      }
    }
  }
  return out;
}

export const TOKUSHOHO_FIELDS = {
  company: ['販売事業者', '販売業者', '事業者名', '運営会社', '販売会社', '会社名', '社名', '事業者'],
  person: ['運営統括責任者名', '運営統括責任者', '運営責任者', '販売責任者', '代表者名', '代表者', '責任者'],
  address: ['事業者の所在地', '販売業者住所', '本社所在地', '所在地', '住所'],
  phone: ['電話番号', 'TEL', 'Tel', '電話'],
  email: ['メールアドレス', 'E-mail', 'Email', 'e-mail', 'Mail', 'メール'],
};

export const PROFILE_FIELDS = {
  company: ['会社名', '商号', '社名', '名称'],
  address: ['本社所在地', '本店所在地', '所在地', '本社'],
  phone: ['代表電話番号', '代表電話', '電話番号', 'TEL', 'Tel'],
  person: ['代表者名', '代表取締役', '代表者', '代表'],
  email: ['メールアドレス', 'E-mail', 'Email', 'メール'],
};

/** 特定商取引法に基づく表記のページか */
export const isTokushoho = (text) => /特定商取引|特商法/.test(nfkc(text ?? '')) && /販売業者|販売事業者|事業者|責任者|返品|支払方法/.test(nfkc(text ?? ''));

/** 特商法ページ → 会社名・責任者名・所在地・電話・メール */
export function parseTokushoho(text, anchors = []) {
  const f = labeled(text, TOKUSHOHO_FIELDS);
  const emails = extractEmails(text, anchors);
  return { ...f, email: f.email ? (extractEmails(f.email)[0] ?? f.email) : emails[0] ?? null, emails, phones: extractPhones(text) };
}

/** 会社概要ページ → 会社名・所在地・電話・代表者名・メール */
export function parseProfile(text, anchors = []) {
  const f = labeled(text, PROFILE_FIELDS);
  const emails = extractEmails(text, anchors);
  return { ...f, email: f.email ? (extractEmails(f.email)[0] ?? f.email) : emails[0] ?? null, emails, phones: extractPhones(text) };
}

const PRESS_MARK = /(?:本件|本リリース|本プレスリリース|取材|報道関係者?|掲載|サービス)?(?:に関する|に関しての|についての)?(?:お問い?合わせ|問い?合わせ)(?:先|窓口)?|広報担当|PR担当|報道窓口/;
const NAME_CHAR = '[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}ー々]';

/** プレスリリース末尾の「お問い合わせ先」ブロック → 担当者名・メール・電話。ブロック本文(先頭400字)も返す（人が見て確かめられるように） */
export function parsePressContact(text) {
  const t = nfkc(text ?? '');
  let idx = -1;
  for (const m of t.matchAll(new RegExp(PRESS_MARK, 'g'))) idx = m.index; // 最後に出てくるもの(末尾の窓口)を採用
  if (idx < 0) return { found: false, block: null, person: null, emails: [], phones: [] };
  const block = t.slice(idx, idx + 600);
  const nameRe = new RegExp(`(?:担当者?|担当者名|広報担当|PR担当|窓口)\\s*[:：]?\\s*(?:[^\\s\\n]{0,12}[部課室]\\s*)?(${NAME_CHAR}{1,6}[\\s　]?${NAME_CHAR}{0,6})`, 'u');
  const person = block.match(nameRe)?.[1]?.trim() ?? null;
  return { found: true, block: block.replace(/\s*\n\s*/g, ' / ').slice(0, 400), person, emails: extractEmails(block), phones: extractPhones(block) };
}
