import { test, expect, type Page } from '@playwright/test';

/** 運転手の1運行を通しで確認する。Apps Script 版で実機に出してしまった
 *  「案内どおりに押せない」「順序を守らずに記録できる」を、ここで先に潰す。
 *  ?mock=1 はメモリ実装。Firestore 実装も同じ規則で動く（store/firestore.ts）。 */
async function unlock(page: Page) {
  await page.goto('./?mock=1');
  await page.getByTestId('pw').fill('mock');
  await page.getByTestId('login').click();
  await page.getByTestId('pick-driver').click();
  await page.getByRole('button', { name: '運転者H' }).click();
  await page.getByTestId('pick-vehicle').click();
  await page.getByRole('button', { name: 'パッソ' }).click();
}

test('パスワードが違うと入れない', async ({ page }) => {
  await page.goto('./?mock=1');
  await page.getByTestId('pw').fill('ちがうやつ');
  await page.getByTestId('login').click();
  await expect(page.getByTestId('pw-error')).toHaveText('パスワードが違います');
  await expect(page.getByTestId('pick-driver')).toBeHidden();
});

test('運転前チェックを記録するまで出発できない', async ({ page }) => {
  await unlock(page);
  await expect(page.getByTestId('depart')).toBeDisabled();
  await expect(page.getByTestId('today')).toContainText('運転前のアルコールチェックから');
  await expect(page.getByTestId('alc-運転後')).toHaveText('運転前を記録してから');

  await page.getByTestId('alc-record-運転前').click();
  await expect(page.getByTestId('alc-運転前')).toContainText('✓ 0.00');
  await expect(page.getByTestId('depart')).toBeEnabled();
});

test('出発から拠点到着までを記録できる', async ({ page }) => {
  await unlock(page);
  await page.getByTestId('alc-record-運転前').click();
  await page.getByTestId('depart').click();
  await expect(page.getByTestId('enroute')).toContainText('運行中');

  await page.getByRole('button', { name: /渡慶次小学校/ }).click();
  await expect(page.getByTestId('at-school')).toContainText('渡慶次小学校');

  // 人数を選ぶまで出発できない
  await expect(page.getByTestId('board')).toBeDisabled();
  await page.getByRole('button', { name: '2', exact: true }).click();
  await expect(page.getByTestId('board')).toBeEnabled();
  await page.getByTestId('board').click();

  await expect(page.getByTestId('enroute')).toContainText('乗車 2人');
  await page.getByTestId('return').click();
  await page.getByTestId('note').fill('道路工事で迂回した');
  await page.getByTestId('finish').click();

  await expect(page.getByText('本日の運行（全車両）')).toBeVisible();
  // どこへ行って何人乗せたかが、その場で読める
  await expect(page.getByText('渡慶次小学校 2人')).toBeVisible();
  await expect(page.getByText('合計 2人')).toBeVisible();

  // 1回運行したあとは、次にやることが2つとも見えている
  await expect(page.getByTestId('today')).toContainText('本日 1回 運行しました');
  await expect(page.getByTestId('depart')).toHaveText(/もう1度 出発する（本日 2 回目）/);
  await expect(page.getByRole('button', { name: /本日の運転を終える/ })).toBeVisible();

  // 入れたメモは、管理者が直す画面から確認できる
  await page.getByRole('button', { name: '修正' }).click();
  await expect(page.getByRole('dialog').getByLabel('特記')).toHaveValue('道路工事で迂回した');
  // 必要なときは開いて変えられる
  await page.getByRole('dialog').getByText('運転者・車両・場所を変える').click();
  await expect(page.getByRole('dialog').getByLabel('運転者')).toBeVisible();
});

test('運転後を記録すると、終了したことが画面で分かる', async ({ page }) => {
  await unlock(page);
  await page.getByTestId('alc-record-運転前').click();
  await expect(page.getByTestId('today')).toContainText('出発できます');

  await page.getByTestId('depart').click();
  await page.getByTestId('return').click();
  await page.getByTestId('finish').click();
  await expect(page.getByTestId('today')).toContainText('本日 1回 運行しました');

  await page.getByRole('button', { name: /本日の運転を終える/ }).click();
  await expect(page.getByTestId('today')).toContainText('本日の運転は終了しました');
  await expect(page.getByTestId('alc-運転後')).toContainText('✓ 0.00');
  await page.screenshot({ path: 'tests/shot-finished.png', fullPage: true });
});

test('運転後のあとでも、取り消さずに もう1度 出発できる', async ({ page }) => {
  const at = (hm: string) => page.evaluate(t =>
    (window as unknown as { setClock: (s: string) => void }).setClock(t), hm);

  await unlock(page);
  await at('09:00'); await page.getByTestId('alc-record-運転前').click();
  await at('09:10'); await page.getByTestId('depart').click();
  await at('09:40'); await page.getByTestId('return').click();
  await page.getByTestId('finish').click();
  await at('09:45'); await page.getByRole('button', { name: /本日の運転を終える/ }).click();
  await expect(page.getByTestId('today')).toContainText('本日の運転は終了しました');

  // 取り消しを求めず、そのまま出発できる。ただし終わったときに気づかせる
  const notices: string[] = [];
  page.on('dialog', d => { notices.push(d.message()); d.accept(); });
  await at('14:00'); await page.getByTestId('depart').click();
  await expect(page.getByTestId('enroute')).toContainText('運行中');
  await at('14:50'); await page.getByTestId('return').click();
  await page.getByTestId('finish').click();
  await expect.poll(() => notices.join('\n')).toContain('もう1度記録してください');

  // 戻ったら「記録し直してください」に変わる。運転後は残ったまま
  await expect(page.getByTestId('today')).toContainText('記録し直してください');
  await expect(page.getByTestId('alc-運転後')).toContainText('✓ 0.00');
  await expect(page.getByRole('button', { name: /記録し直す/ })).toBeVisible();

  await page.getByRole('button', { name: /記録し直す/ }).click();
  await expect(page.getByTestId('today')).toContainText('本日の運転は終了しました');
});

test('運行をリセットすると記録が残らない', async ({ page }) => {
  await unlock(page);
  await page.getByTestId('alc-record-運転前').click();
  await page.getByTestId('depart').click();
  await page.getByRole('button', { name: /古堅小学校/ }).click();

  page.on('dialog', d => d.accept());
  await page.getByTestId('reset').click();

  await expect(page.getByTestId('depart')).toBeEnabled();     // 出発前の画面に戻る
  await expect(page.getByText('本日の運行（全車両）')).toBeHidden();
});

test('画面を撮る', async ({ page }) => {
  await unlock(page);
  await page.screenshot({ path: 'tests/shot-idle.png', fullPage: true });
  await page.getByTestId('alc-record-運転前').click();
  await page.getByTestId('depart').click();
  await page.getByRole('button', { name: /渡慶次小学校/ }).click();
  await page.screenshot({ path: 'tests/shot-school.png', fullPage: true });
  await page.getByRole('button', { name: '2', exact: true }).click();
  await page.getByTestId('board').click();
  await page.getByTestId('return').click();
  await page.screenshot({ path: 'tests/shot-return.png', fullPage: true });
});

test('Firebase 接続版はパスワードを聞く', async ({ page }) => {
  // 起動時に落ちて真っ白、を防ぐための最低限の確認。
  await page.goto('./');
  await expect(page.getByTestId('login')).toBeVisible();
  await expect(page.getByTestId('pick-driver')).toBeHidden();
});

test('ログイン画面を撮る', async ({ page }) => {
  await page.goto('./?mock=1');
  await page.screenshot({ path: 'tests/shot-login.png' });
  await page.getByTestId('pw').fill('ちがうやつ');
  await page.getByTestId('login').click();
  await expect(page.getByTestId('pw-error')).toHaveText('パスワードが違います');
  await page.screenshot({ path: 'tests/shot-login-ng.png' });
});

test('自分の運行を、その場で直せる', async ({ page }) => {
  await unlock(page);
  await page.getByTestId('alc-record-運転前').click();
  await page.getByTestId('depart').click();
  await page.getByRole('button', { name: /渡慶次小学校/ }).click();
  await page.getByRole('button', { name: '2', exact: true }).click();
  await page.getByTestId('board').click();
  await page.getByTestId('return').click();
  await page.getByTestId('finish').click();

  // 最後に拠点へ戻った時刻が出ている
  await expect(page.getByTestId('today')).toContainText('最後に拠点へ戻ったのは');

  await page.getByRole('button', { name: '修正' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();

  // 開いた直後に入力欄へ焦点が当たっていない（スマホで選択メニューが勝手に開くのを防ぐ）
  expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('H2');
  // 運転者と車両は畳んである。ふだんは触らない
  await expect(dialog.getByLabel('運転者')).toBeHidden();
  await expect(dialog.getByText('パッソ・運転者H')).toBeVisible();
  await page.screenshot({ path: 'tests/shot-fix.png' });

  await dialog.getByLabel('拠点到着時刻').fill('17:30');
  await dialog.getByRole('button', { name: '保存する' }).click();

  await expect(page.getByTestId('today')).toContainText('最後に拠点へ戻ったのは 17:30');
  await expect(page.getByText(/〜17:30/)).toBeVisible();
  await page.screenshot({ path: 'tests/shot-driving.png', fullPage: true });
});

test('誤って記録した運行を、運転手が自分で削除できる', async ({ page }) => {
  const asked: string[] = [];
  page.on('dialog', d => { asked.push(d.message()); d.accept(); });

  await unlock(page);
  await page.getByTestId('alc-record-運転前').click();
  await page.getByTestId('depart').click();
  await page.getByTestId('return').click();
  await page.getByTestId('finish').click();
  await expect(page.getByText('本日の運行（全車両）')).toBeVisible();

  await page.getByRole('button', { name: '修正' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'この運行を削除' }).click();

  // 運行は消え、出発前の画面に戻る
  await expect(page.getByText('本日の運行（全車両）')).toBeHidden();
  // 残るアルコールチェックの扱いも聞かれる（法定記録なので自動では消さない）
  expect(asked.join('\n')).toContain('アルコールチェックの記録が');
});

test('運行を全部消したら「終了しました」ではなく、チェックの削除を促す', async ({ page }) => {
  // 削除の確認は通し、アルコールをまとめて消すかどうかは断る
  page.on('dialog', d => (d.message().includes('アルコールチェックの記録が')
    ? d.dismiss() : d.accept()));

  await unlock(page);
  await page.getByTestId('alc-record-運転前').click();
  await page.getByTestId('depart').click();
  await page.getByTestId('return').click();
  await page.getByTestId('finish').click();
  await page.getByRole('button', { name: /本日の運転を終える/ }).click();
  await expect(page.getByTestId('today')).toContainText('本日の運転は終了しました');

  // 運行を消すと、運行が無いのにチェックだけ残った状態になる
  await page.getByRole('button', { name: '修正' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'この運行を削除' }).click();

  await expect(page.getByTestId('today')).toContainText('本日の運行がありません');
  await expect(page.getByTestId('today')).not.toContainText('終了しました');
  await page.screenshot({ path: 'tests/shot-orphan.png', fullPage: true });

  // その場でまとめて消せる
  await page.getByTestId('clear-alc').click();
  await expect(page.getByTestId('alc-record-運転前')).toBeVisible();   // 未記録に戻る
  await expect(page.getByTestId('today')).toContainText('運転前のアルコールチェックから');
});

test('運転手も全車両の運行状況を見られる（直せはしない）', async ({ page }) => {
  await unlock(page);
  await page.getByTestId('alc-record-運転前').click();
  await page.getByTestId('depart').click();

  await page.getByRole('button', { name: '運行状況' }).click();
  await expect(page.getByRole('heading', { name: /いまの動き/ })).toBeVisible();
  await expect(page.getByTestId('tl-row').filter({ hasText: 'パッソ' })).toContainText('運行中');
  await expect(page.getByText('見るだけの画面です')).toBeVisible();

  // 直す導線は出ない（運転手は読み取りだけ）
  await expect(page.getByRole('button', { name: '修正' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '追記' })).toHaveCount(0);

  // アルコールチェックは自分のぶんだけ。同僚の数値は出さない
  await expect(page.getByTestId('alcohol-row')).toHaveCount(1);
  await expect(page.getByTestId('alcohol-row')).toContainText('運転者H');
  await expect(page.getByText('アルコールチェックは自分のぶんだけ')).toBeVisible();
  await page.screenshot({ path: 'tests/shot-driver-board.png', fullPage: true });

  // 「記録」に戻れば、いつもの操作ができる
  await page.getByRole('button', { name: '記録' }).click();
  await expect(page.getByTestId('enroute')).toContainText('運行中');
});

test('0.00 以外の値と、対面以外の確認方法も記録できる', async ({ page }) => {
  await unlock(page);
  await page.getByTestId('alc-detail-運転前').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();

  await dialog.getByLabel('検知器の表示').fill('0.15');
  await dialog.getByLabel('確認方法').selectOption('写真送付');
  await dialog.getByLabel('備考').fill('自宅から出発のため写真で確認');

  // 検知器の表示を撮った写真も付けられる（縮めてから保存する）
  await dialog.getByLabel('写真（任意）').setInputFiles({
    name: 'meter.png', mimeType: 'image/png',
    // 検証用の小さな画像
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGM4oaGBFTEMLQkAgl1GAWqNFmsAAAAASUVORK5CYII=', 'base64'),
  });
  await expect(dialog.locator('.photo-state')).toContainText('写真を添付しました');
  await dialog.getByRole('button', { name: '保存する' }).click();

  // 値と確認方法が記録に残る
  await expect(page.getByTestId('alc-運転前')).toContainText('⚠ 0.15');
  await expect(page.getByTestId('alc-運転前')).toContainText('写真送付');
  await expect(page.getByTestId('alc-運転前')).toContainText('📷');

  // 検出されているあいだは出発できない
  await expect(page.getByTestId('today')).toContainText('アルコールが検出されています');
  await expect(page.getByTestId('depart')).toBeDisabled();
  await page.screenshot({ path: 'tests/shot-detected.png', fullPage: true });

  // 入力を間違えた場合は取り消してやり直せる
  await page.getByRole('button', { name: '取消' }).click();
  await page.getByTestId('alc-record-運転前').click();
  await expect(page.getByTestId('depart')).toBeEnabled();
});

test('同僚のアルコールチェックは運転手の画面に出ない', async ({ page }) => {
  await unlock(page);
  await page.getByTestId('alc-record-運転前').click();

  // 別の運転者に切り替えて記録すると、2人ぶんの記録ができる
  await page.getByTestId('pick-driver').click();
  await page.getByRole('button', { name: '運転者J' }).click();
  await page.getByTestId('alc-record-運転前').click();

  await page.getByRole('button', { name: '運行状況' }).click();
  // いま選んでいる運転者のぶんだけが見える
  await expect(page.getByTestId('alcohol-row')).toHaveCount(1);
  await expect(page.getByTestId('alcohol-row')).toContainText('運転者J');
  await expect(page.getByText('運転者H')).toHaveCount(0);
});

test('児童を登録すると、人数ではなく名前で選べる', async ({ page }) => {
  await page.goto('./?mock=1');
  await page.getByTestId('pw').fill('mock');
  await page.getByTestId('login').click();

  // 児童は「設定」から登録する（コードには氏名を置かない）ので、
  // ここでは管理画面と同じサンプルの登録済み状態を使う
  await page.evaluate(() => (window as unknown as { seedKids?: () => void }).seedKids?.());

  await page.getByTestId('pick-driver').click();
  await page.getByRole('button', { name: '運転者H' }).click();
  await page.getByTestId('pick-vehicle').click();
  await page.getByRole('button', { name: 'パッソ' }).click();
  await page.getByTestId('alc-record-運転前').click();
  await page.getByTestId('depart').click();
  await page.getByRole('button', { name: /渡慶次小学校/ }).click();

  // その学校の児童だけが候補に出る（呼び名で表示）
  await expect(page.getByRole('button', { name: /そら/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /りおん/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /まいら/ })).toHaveCount(0);

  // 選ぶまで出発できない
  await expect(page.getByTestId('board')).toBeDisabled();
  await page.getByRole('button', { name: /そら/ }).click();
  await expect(page.getByTestId('board')).toHaveText(/1人 乗せて出発/);
  await page.getByRole('button', { name: /りおん/ }).click();
  await expect(page.getByTestId('board')).toHaveText(/2人 乗せて出発/);
  await page.screenshot({ path: 'tests/shot-kids.png', fullPage: true });

  await page.getByTestId('board').click();
  await expect(page.getByTestId('enroute')).toContainText('乗車 2人');

  // 本日の運行には呼び名で出る
  await page.getByTestId('return').click();
  await page.getByTestId('finish').click();
  await expect(page.getByText('渡慶次小学校 そら・りおん')).toBeVisible();
});

test('どの画面でも、いまの段階と次にやることが分かる', async ({ page }) => {
  await unlock(page);
  const now = async (label: string) => {
    // 「▶」が付いているのが、いまやる段階
    await expect(page.locator('.today .s.now')).toHaveText(new RegExp(`▶\\s*${label}`));
    await expect(page.locator('.today .k')).toHaveText('次にやること');
  };

  await now('1. 運転前チェック');
  await page.getByTestId('alc-record-運転前').click();
  await now('2. 出発');

  await page.getByTestId('depart').click();
  await now('3. 学校で乗車');                       // 学校へ向かっている
  await expect(page.getByTestId('enroute')).toContainText('学校に着いたら');

  await page.getByRole('button', { name: /渡慶次小学校/ }).click();
  await now('3. 学校で乗車');                       // 学校に着いた
  await page.getByRole('button', { name: '2', exact: true }).click();
  await page.getByTestId('board').click();
  await now('4. 拠点に到着');                       // 乗せて拠点へ戻る

  await page.getByTestId('return').click();
  await now('4. 拠点に到着');
  await page.getByTestId('finish').click();
  await now('5. 運転後チェック');                   // ここが抜けやすいので、必ず出す
  await expect(page.getByTestId('today')).toContainText('運転後のアルコールチェックを記録');

  await page.getByTestId('alc-record-運転後-main').click();
  // 全部おわると、いまやる段階は無くなる
  await expect(page.locator('.today .s.now')).toHaveCount(0);
  await expect(page.locator('.today .s.done')).toHaveCount(5);
  await expect(page.getByTestId('today')).toContainText('本日の運転は終了しました');
});

test('🚨 緊急：電話先を選べて、全員の画面に帯が出て、解決で消える', async ({ page }) => {
  await unlock(page);
  await page.evaluate(() => (window as unknown as { seedKids: () => void }).seedKids());
  await page.evaluate(() => (window as unknown as { seedContacts: () => void }).seedContacts());
  await expect(page.getByTestId('sos-banner')).toBeHidden();

  // 学校に着いたところで、こどもが来ない
  await page.getByTestId('alc-record-運転前').click();
  await page.getByTestId('depart').click();
  await page.getByRole('button', { name: /渡慶次小学校/ }).click();
  await page.getByTestId('sos').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('まず電話');

  // 連絡先は上から順に優先。切り替えると発信先も変わる
  const call = dialog.getByTestId('call');
  await expect(call).toHaveAttribute('href', 'tel:090-0000-0001');
  await expect(call).toContainText('安全管理者');
  await dialog.getByTestId('contact').selectOption('1');
  await expect(call).toHaveAttribute('href', 'tel:098-000-0002');
  await expect(call).toContainText('拠点');

  // いる学校のこどもが候補に出る。場所は入力させない
  await dialog.getByTestId('kind-所在不明').click();
  await expect(dialog).toContainText('来ていない・所在が分からない児童');
  await dialog.getByRole('button', { name: /そら/ }).click();
  await dialog.getByPlaceholder(/下校時刻/).fill('下校時刻を20分過ぎても来ない');
  await page.screenshot({ path: 'tests/shot-sos-dialog.png', fullPage: true });
  page.once('dialog', d => d.accept());
  await dialog.getByTestId('raise').click();

  const banner = page.getByTestId('sos-banner');
  await expect(banner).toBeVisible();
  await expect(banner).toContainText('緊急対応中：所在不明');
  await expect(banner).toContainText('渡慶次小学校');
  await expect(banner).toContainText('来ていない：そら');
  await expect(banner).toContainText('分経過');
  await page.screenshot({ path: 'tests/shot-sos.png', fullPage: true });

  // 別の画面（運行状況）でも帯は出たまま
  await page.getByRole('button', { name: '運行状況' }).click();
  await expect(page.getByTestId('sos-banner')).toBeVisible();
  await page.getByRole('button', { name: '記録' }).click();

  // 解決すると消える
  await banner.getByRole('button', { name: '対応・解決' }).click();
  await expect(page.getByRole('dialog')).toContainText('緊急対応中');
  await page.getByRole('dialog').getByTestId('resolve').click();
  await expect(page.getByTestId('sos-banner')).toBeHidden();
});

test('連絡先が未登録でも、緊急の帯は出せる', async ({ page }) => {
  await unlock(page);
  await page.getByTestId('sos').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('緊急連絡先がまだ登録されていません');
  // 運行中でなければ、場所を選ぶ
  await dialog.locator('[name=place]').selectOption('喜名小学校');
  await dialog.getByTestId('kind-所在不明').click();
  page.once('dialog', d => d.accept());
  await dialog.getByTestId('raise').click();
  await expect(page.getByTestId('sos-banner')).toContainText('喜名小学校');
});

test('🚨 帯に、Slack に届いたかが出る（届いていないのに伝わったと思わせない）', async ({ page }) => {
  await unlock(page);
  await page.getByTestId('sos').click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('[name=place]').selectOption('喜名小学校');
  await dialog.getByTestId('kind-所在不明').click();
  page.once('dialog', d => d.accept());
  await dialog.getByTestId('raise').click();
  const slack = page.getByTestId('sos-slack');
  type W = { setIncidentState: (o: unknown) => void };

  // サーバーからの結果待ち
  await expect(slack).toHaveText('Slack に投稿しています…');
  // 電波が悪く、まだ端末から出ていない
  await page.evaluate(() => (window as unknown as W).setIncidentState({ pending: true }));
  await expect(slack).toContainText('まだ送信できていません');
  await expect(slack).toContainText('電話で伝えてください');
  // 届いて、Slack に投稿できた
  await page.evaluate(() => (window as unknown as W).setIncidentState({ pending: false, slack: { ok: true, error: '' } }));
  await expect(slack).toHaveText('✓ Slack に投稿済み');
  await page.screenshot({ path: 'tests/shot-sos-slack.png' });
  // 投稿できなかった
  await page.evaluate(() => (window as unknown as W).setIncidentState({ slack: { ok: false, error: '500' } }));
  await expect(slack).toContainText('投稿できませんでした。手動で投稿してください');
});

test('🚨 種別を選ぶ：ケガなら 119、事故なら 110 もすぐかけられ、乗せている児童が候補に出る', async ({ page }) => {
  await unlock(page);
  await page.evaluate(() => (window as unknown as { seedKids: () => void }).seedKids());
  // 渡慶次小で2人乗せて、拠点へ戻る途中
  await page.getByTestId('alc-record-運転前').click();
  await page.getByTestId('depart').click();
  await page.getByRole('button', { name: /渡慶次小学校/ }).click();
  await page.getByRole('button', { name: /そら/ }).click();
  await page.getByRole('button', { name: /りおん/ }).click();
  await page.getByTestId('board').click();

  await page.getByTestId('sos').click();
  const dialog = page.getByRole('dialog');
  // 何が起きたかを選ぶまでは出せない
  await expect(dialog.getByTestId('raise')).toBeDisabled();
  await expect(dialog.getByTestId('dial-119')).toHaveCount(0);

  await dialog.getByTestId('kind-ケガ').click();
  await expect(dialog.getByTestId('dial-119')).toHaveAttribute('href', 'tel:119');
  await expect(dialog.getByTestId('dial-110')).toHaveCount(0);
  await expect(dialog).toContainText('迷わず 119 を最優先');
  await expect(dialog).toContainText('ケガをした児童');
  // 乗せている児童が候補に出る（ケガ・体調不良・事故の対象になるのは乗っている子）
  await expect(dialog.getByRole('button', { name: /そら.*乗車中/ })).toBeVisible();

  await dialog.getByTestId('kind-交通事故').click();
  await expect(dialog.getByTestId('dial-119')).toBeVisible();
  await expect(dialog.getByTestId('dial-110')).toHaveAttribute('href', 'tel:110');
  await expect(dialog).toContainText('道路交通法第72条');
  await page.screenshot({ path: 'tests/shot-sos-kind.png', fullPage: true });

  await dialog.getByTestId('kind-ケガ').click();
  await dialog.getByRole('button', { name: /りおん.*乗車中/ }).click();
  await expect(dialog.getByTestId('raise')).toHaveText('🚨 緊急対応中にする（ケガ）');
  page.once('dialog', d => d.accept());
  await dialog.getByTestId('raise').click();

  const banner = page.getByTestId('sos-banner');
  await expect(banner).toContainText('緊急対応中：ケガ');
  await expect(banner).toContainText('ケガ：りおん');
  // 対応中の画面からも 119 にすぐかけられる
  await banner.getByRole('button', { name: '対応・解決' }).click();
  await expect(page.getByRole('dialog').getByTestId('dial-119')).toBeVisible();
});

test('🌳 拠点からのおでかけ：乗せて出発 → 行き先で滞在 → 乗せて戻る → 終了', async ({ page }) => {
  await unlock(page);
  await page.evaluate(() => (window as unknown as { seedKids: () => void }).seedKids());
  await page.getByTestId('alc-record-運転前').click();

  // 出発ボタンの下に「おでかけ」
  await page.getByTestId('outing').click();
  await expect(page.getByTestId('today')).toContainText('こどもとおでかけ');
  await expect(page.locator('.today .s.now')).toHaveText(/2\. 出発/);
  await expect(page.getByTestId('outing-depart')).toBeDisabled();
  await page.getByRole('button', { name: /そら/ }).click();
  await page.getByRole('button', { name: /まいら/ }).click();
  await page.getByTestId('outing-depart').click();

  // 移動中：行き先（座喜味城など）を選ぶ
  await expect(page.getByTestId('enroute')).toContainText('おでかけ中　乗車 2人（そら・まいら）');
  await expect(page.locator('.today .s.now')).toHaveText(/3\. おでかけ先/);
  for (const p of ['座喜味城', '残波岬', 'セーラの森公園', 'サンエー大湾シティ', '宇座海岸'])
    await expect(page.getByRole('button', { name: p })).toBeVisible();
  await page.getByRole('button', { name: '座喜味城' }).click();

  // 滞在中：帰りに乗せる児童は、来たときの児童が選ばれている
  await expect(page.getByTestId('at-school')).toContainText('座喜味城');
  await expect(page.getByTestId('at-school')).toContainText('滞在中');
  await expect(page.locator('.kid.on')).toHaveCount(2);
  await page.screenshot({ path: 'tests/shot-outing-place.png', fullPage: true });
  await page.getByTestId('board').click();
  await expect(page.getByTestId('enroute')).toContainText('座喜味城 を');
  await expect(page.locator('.today .s.now')).toHaveText(/4\. 拠点に到着/);

  await page.getByTestId('return').click();
  await page.getByTestId('finish').click();
  await expect(page.getByTestId('today')).toContainText('本日 1回 運行しました');
  // 本日の運行に「おでかけ」と分かる形で出る
  await expect(page.locator('.log').first()).toContainText('おでかけ：座喜味城');
  await expect(page.locator('.log').first()).toContainText('そら・まいら');
});

test('🌳 おでかけ：一覧に無い場所は名前を入れて記録できる', async ({ page }) => {
  await unlock(page);
  await page.getByTestId('alc-record-運転前').click();
  await page.getByTestId('outing').click();
  // 児童が未登録のあいだは人数で
  await page.getByRole('button', { name: '3', exact: true }).click();
  await page.getByTestId('outing-depart').click();
  page.once('dialog', d => d.accept('むら咲むら'));
  await page.getByTestId('other-place').click();
  await expect(page.getByTestId('at-school')).toContainText('むら咲むら');
  // 来たときの人数が選ばれている
  await expect(page.locator('.counts button.on')).toHaveText('3');
});

test('運行を修正して保存しても、乗せた児童の名前が消えない', async ({ page }) => {
  await unlock(page);
  await page.evaluate(() => (window as unknown as { seedKids: () => void }).seedKids());
  await page.getByTestId('alc-record-運転前').click();
  await page.getByTestId('depart').click();
  await page.getByRole('button', { name: /渡慶次小学校/ }).click();
  await page.getByRole('button', { name: /そら/ }).click();
  await page.getByTestId('board').click();
  await page.getByTestId('return').click();
  await page.getByTestId('finish').click();
  await expect(page.locator('.log').first()).toContainText('そら');

  // 時刻だけ直して保存（以前はここで名前が消え、人数だけになっていた）
  await page.locator('.log').first().getByRole('button', { name: '修正' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('[name=note]').fill('時刻の確認');
  await dialog.getByRole('button', { name: '保存する' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('.log').first()).toContainText('そら');
});

test('おでかけ：学校からの送迎を使わない子も選べる。退所した子は出ない', async ({ page }) => {
  await unlock(page);
  // はると＝保護者が送り迎えする子（送迎のチェックなし・在籍）、みお＝退所した子（在籍のチェックなし）
  await page.evaluate(() => (window as unknown as { seedKids: () => void }).seedKids());
  await page.getByTestId('alc-record-運転前').click();

  await page.getByTestId('outing').click();
  await expect(page.getByRole('button', { name: /はると/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /みお/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'やめる（出発しない）' }).click();

  // 運行していないときの緊急（拠点など）の候補には、在籍の子が全員出る
  await page.getByTestId('sos').click();
  const sos = page.getByRole('dialog');
  await sos.getByTestId('kind-所在不明').click();
  await expect(sos.getByRole('button', { name: /はると/ })).toBeVisible();
  await expect(sos.getByRole('button', { name: /みお/ })).toHaveCount(0);
  await sos.getByRole('button', { name: '閉じる' }).click();

  // 学校からの送迎では、はるとは候補に出ない（その学校で送迎を使う子だけ）
  await page.getByTestId('depart').click();
  await page.getByRole('button', { name: /読谷小学校/ }).click();
  await expect(page.locator('.kid', { hasText: 'はると' })).toHaveCount(0);
  await expect(page.locator('.kid', { hasText: 'みお' })).toHaveCount(0);
});
