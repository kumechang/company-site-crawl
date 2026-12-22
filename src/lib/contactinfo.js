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
        const m = ls[i].match(new RegExp(`^${esc(lb)}(?:$|[\\t:：]\\s*|\\s+)(.*)$`));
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

const TITLES = /代表取締役|取締役|代表社員|代表者|代表|社長|副社長|会長|執行役員|グループ|最高経営責任者|CEO|COO|CFO|兼|President|[・/／、,()（）]/gi;
const NAME_LIKE = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー々]{1,8}(?:[\s　][\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー々]{1,8})?$/u;
const stripTitles = (v) => (v ?? '').replace(/[（(][^）)]*[）)]/g, ' ').replace(TITLES, ' ').replace(/\s+/g, ' ').trim();

/** 肩書きを除いて人名らしい部分だけを返す。肩書きだけなら null */
export function personName(v) {
  const rest = stripTitles(v);
  return rest.length >= 2 && NAME_LIKE.test(rest) ? rest : null;
}

const PLACE = /(東京都|北海道|京都府|大阪府|[\p{Script=Han}]{2,3}県)|[\p{Script=Han}ぁ-んァ-ヶ]+[市区郡][\p{Script=Han}ぁ-んァ-ヶ\d]/u;

/** ラベル行の値と、その後ろの数行から「住所」「人名」として読めるものを探す（値が郵便番号・見出し・肩書きだけのことがあるため） */
function nearLabel(text, labels, test) {
  const ls = nfkc(text ?? '').split('\n').map((x) => x.trim()).filter(Boolean);
  for (let i = 0; i < ls.length; i++) {
    for (const lb of labels) {
      const m = ls[i].match(new RegExp(`^${esc(lb)}(?:$|[\\t:：]\\s*|\\s+)(.*)$`));
      if (!m) continue;
      let postal = '';
      for (const v of [m[1], ...ls.slice(i + 1, i + 4)]) {
        if (/^〒?\s*\d{3}-?\d{4}$/.test(v)) {
          postal = v + ' ';
          continue;
        }
        const hit = test(v);
        if (hit) return postal + hit;
      }
    }
  }
  return null;
}
const addressNear = (text, labels) => nearLabel(text, labels, (v) => (v.length <= 120 && PLACE.test(v) ? v : null));
const personNear = (text, labels) => nearLabel(text, labels, personName);

/** 特定商取引法に基づく表記のページか */
export function isTokushoho(text) {
  const t = nfkc(text ?? '');
  if (!/特定商取引|特商法/.test(t)) return false;
  const f = labeled(t, TOKUSHOHO_FIELDS);
  return !!f.company && !!(f.address || f.phone || f.email) && /販売(?:業者|事業者|価格)|運営(?:統括)?責任者|返品|支払/.test(t);
}

/** 特商法ページ → 会社名・責任者名・所在地・電話・メール */
export function parseTokushoho(text, anchors = []) {
  const f = labeled(text, TOKUSHOHO_FIELDS);
  f.address = addressNear(text, TOKUSHOHO_FIELDS.address);
  f.person = personNear(text, TOKUSHOHO_FIELDS.person);
  const emails = extractEmails(text, anchors);
  return { ...f, email: f.email ? (extractEmails(f.email)[0] ?? f.email) : emails[0] ?? null, emails, phones: extractPhones(text) };
}

/** 会社概要ページ → 会社名・所在地・電話・代表者名・メール */
export function parseProfile(text, anchors = []) {
  const f = labeled(text, PROFILE_FIELDS);
  f.address = addressNear(text, PROFILE_FIELDS.address);
  f.person = personNear(text, PROFILE_FIELDS.person);
  const emails = extractEmails(text, anchors);
  return { ...f, email: f.email ? (extractEmails(f.email)[0] ?? f.email) : emails[0] ?? null, emails, phones: extractPhones(text) };
}

const PRESS_MARK = /(?:本件|本リリース|本プレスリリース|取材|報道関係者?|掲載|サービス)?(?:に関する|に関しての|についての)?(?:お問い?合わせ|問い?合わせ)(?:先|窓口)?|広報担当|PR担当|報道窓口/;
const NAME_CHAR = '[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}ー々]';

const RELEASE_END = /このプレスリリースには、?メディア関係者向けの情報があります|\nすべての画像\n|\nプレスリリース素材ダウンロード|Copyright © PR TIMES/;

/**
 * プレスリリース本文の「お問い合わせ先」→ 担当者名・メール・電話。ブロック本文(先頭400字)も返す（人が見て確かめられるように）。
 * PR TIMES の「メディアユーザー登録で閲覧できる担当者の連絡先」はログインが必要なため対象外(mediaOnly で有無だけ返す)。
 * メール・電話・担当者名のどれも無いブロック(案内文やサイトのフッター)は窓口とみなさない。
 */
export function parsePressContact(text) {
  const all = nfkc(text ?? '');
  const mediaOnly = /メディア関係者向けの情報があります/.test(all);
  const end = all.search(RELEASE_END);
  const t = end >= 0 ? all.slice(0, end) : all;
  const nameRe = new RegExp(`(?:担当者名|担当者|広報担当|PR担当|担当)\\s*[:：]?\\s*(?:[^\\s\\n]{0,12}[部課室]\\s*)?(${NAME_CHAR}{1,6}[ \\u3000]?${NAME_CHAR}{0,6})`, 'u');
  const marks = [...t.matchAll(new RegExp(PRESS_MARK, 'g'))].map((m) => m.index).reverse(); // 末尾側の窓口から順に見る
  for (const idx of marks) {
    const block = t.slice(idx, idx + 600);
    const emails = extractEmails(block);
    const phones = extractPhones(block);
    const person = personName(block.match(nameRe)?.[1]);
    if (!emails.length && !phones.length && !person) continue;
    return { found: true, mediaOnly, block: block.replace(/\s*\n\s*/g, ' / ').slice(0, 400), person, emails, phones };
  }
  return { found: false, mediaOnly, block: null, person: null, emails: [], phones: [] };
}
