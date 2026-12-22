import test from 'node:test';
import assert from 'node:assert/strict';
import { extractEmails, extractPhones, labeled, parseTokushoho, parseProfile, parsePressContact, isTokushoho, deobfuscate, personName } from '../src/lib/contactinfo.js';

test('メール: 本文・全角・[at]表記・mailto リンクから拾い、画像名やダミーは除く', () => {
  assert.deepEqual(extractEmails('お問い合わせ info＠example-corp.co.jp / sales [at] shop.example-corp.jp / logo@2x.png / test@example.com'), ['info@example-corp.co.jp', 'sales@shop.example-corp.jp']);
  assert.deepEqual(extractEmails('', [{ href: 'mailto:Press@Brand.jp?subject=%E5%8F%96%E6%9D%90' }, { href: 'https://a.jp/' }]), ['press@brand.jp']);
  assert.equal(deobfuscate('a(at)b.jp'), 'a@b.jp');
});

test('電話: ハイフン区切り(全角・括弧つき含む)を拾い、数字だけの羅列は拾わない', () => {
  assert.deepEqual(extractPhones('TEL：０３－１２３４－５６７８ / フリーダイヤル 0120-123-456 / (06)6123-4567 / 注文番号 1234567890'), ['03-1234-5678', '0120-123-456', '06-6123-4567']);
});

test('ラベル付き: 同じ行・タブ・次の行のどれでも値を取る。次のラベルは値にしない', () => {
  const t = '販売業者\n株式会社テスト\n運営統括責任者\n山田 太郎\n所在地\n〒150-0001 東京都渋谷区神宮前1-1-1\n電話番号\t03-1234-5678\nメールアドレス：shop@test.co.jp\n返品について\n未開封のみ';
  const f = labeled(t, { company: ['販売業者'], person: ['運営統括責任者'], address: ['所在地'], phone: ['電話番号'], email: ['メールアドレス'] });
  assert.deepEqual(f, { company: '株式会社テスト', person: '山田 太郎', address: '〒150-0001 東京都渋谷区神宮前1-1-1', phone: '03-1234-5678', email: 'shop@test.co.jp' });
  // 値が空でラベルが続くときは値にしない
  assert.deepEqual(labeled('資本金\n従業員数\n26人', { cap: ['資本金'], emp: ['従業員数'] }), { emp: '26人' });
});

test('特商法ページ: 判定と、会社名・責任者・所在地・電話・メールの抽出', () => {
  const t = '特定商取引法に基づく表記\n販売業者 株式会社テスト\n運営統括責任者 山田 太郎\n所在地 東京都渋谷区神宮前1-1-1\n電話番号 03-1234-5678\nメールアドレス info＠test.co.jp\n返品・交換 未開封のみ';
  assert.equal(isTokushoho(t), true);
  assert.equal(isTokushoho('会社概要\n会社名 株式会社テスト'), false);
  const r = parseTokushoho(t);
  assert.deepEqual([r.company, r.person, r.address, r.phone, r.email], ['株式会社テスト', '山田 太郎', '東京都渋谷区神宮前1-1-1', '03-1234-5678', 'info@test.co.jp']);
});

test('会社概要: 会社名・所在地・代表者・電話', () => {
  const r = parseProfile('会社概要\n会社名\n株式会社テスト\n本社所在地\n東京都港区南青山1-2-3\n代表者\n鈴木 一郎\n電話番号 03-9999-0000');
  assert.deepEqual([r.company, r.address, r.person, r.phone], ['株式会社テスト', '東京都港区南青山1-2-3', '鈴木 一郎', '03-9999-0000']);
});

test('プレスリリース末尾の問い合わせ先: 担当者名・メール・電話を読む。窓口が無ければ found=false', () => {
  const t = '新商品を発売します。\n詳細は公式サイトへ。\n\n【本件に関するお問い合わせ】\n株式会社テスト 広報部\n担当：佐藤 花子\nTEL：03-1111-2222\nMAIL：pr＠test.co.jp';
  const r = parsePressContact(t);
  assert.equal(r.found, true);
  assert.equal(r.person, '佐藤 花子');
  assert.deepEqual([r.emails, r.phones], [['pr@test.co.jp'], ['03-1111-2222']]);
  assert.equal(parsePressContact('新商品を発売します。').found, false);
});

test('解説記事は特商法ページとみなさず、ラベルに続けて書かれた語は値にしない', () => {
  assert.equal(isTokushoho('特定商取引法の解説\n事業者の名前・住所・電話番号\t正式な名前を書く\n返品の条件も必要です'), false);
  assert.deepEqual(labeled('所在地紹介\n会社の事業者の話', { address: ['所在地'] }), {});
});

test('担当者名は肩書きを除く。住所が郵便番号や見出しだけなら続きの行を読む', () => {
  assert.equal(personName('代表取締役社長 執行役員'), null);
  assert.equal(personName('会長 CEO'), null);
  assert.equal(personName('代表取締役社長 松元 詞音(まつもと しおん)'), '松元 詞音');
  const r = parseProfile('代表者\n代表取締役社長 執行役員\n新澤 明男\n所在地\n〒107-6034\n東京都港区赤坂1-12-32');
  assert.deepEqual([r.person, r.address], ['新澤 明男', '〒107-6034 東京都港区赤坂1-12-32']);
  assert.equal(parseProfile('本社所在地\n東京本社\n東京都品川区東品川2-2-20').address, '東京都品川区東品川2-2-20');
});

test('プレスリリース: 会員限定欄やサイトのフッターは窓口にしない', () => {
  const r = parsePressContact('本文です。\n■お問い合わせ\nご相談ください。\nこのプレスリリースには、メディア関係者向けの情報があります\nメディアユーザー登録を行うと、企業担当者の連絡先を閲覧できます。\nすべての画像\n報道関係者様からのお問い合わせ\nCopyright © PR TIMES Corporation');
  assert.deepEqual([r.found, r.mediaOnly, r.person, r.emails], [false, true, null, []]);
});
