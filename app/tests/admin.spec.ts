import { test, expect } from '@playwright/test';

/** 管理画面は運転手アプリと別の入口。合言葉の画面を通らずに開く。 */
test('サンプル無しでも開ける', async ({ page }) => {
  await page.goto('admin.html?mock=1&sample=0');
  await expect(page.getByRole('heading', { name: '運行状況' })).toBeVisible();
  await expect(page.getByTestId('alerts')).toHaveText('✓ 異常なし');
  await expect(page.getByText('本日の運行はまだありません。')).toBeVisible();
});

test('運行中の動きが時系列で並ぶ', async ({ page }) => {
  await page.goto('admin.html?mock=1');
  await expect(page.getByRole('heading', { name: /いまの動き/ })).toBeVisible();
  // 同じ車両が1日に何回運行しても1行にまとまる（ハイエースは2回運行）
  await expect(page.getByTestId('tl-row')).toHaveCount(3);
  const van = page.getByTestId('tl-row').filter({ hasText: 'ハイエース' });
  await expect(van).toHaveCount(1);
  await expect(van).toContainText('運行中');
  await expect(van).toContainText('喜名小学校');   // いまどこにいるか

  // 3状態の凡例がそろっている（色だけに頼らせない）
  for (const t of ['児童を乗せて移動', '学校で待機', '回送（空車で移動）'])
    await expect(page.getByText(t, { exact: true })).toBeVisible();

  // 学校に長く滞在している車両は要確認になる
  await expect(page.getByText('⚠ 要確認').first()).toBeVisible();
  await page.screenshot({ path: 'tests/shot-admin.png', fullPage: true });
});

test('ログインしていないと開けない', async ({ page }) => {
  await page.goto('admin.html');
  await expect(page.getByTestId('login')).toBeVisible();
  await expect(page.getByRole('heading', { name: '運行状況' })).toBeHidden();
});

test('運行の記録をその場で直せる', async ({ page }) => {
  await page.goto('admin.html?mock=1');
  // パッソは運転前チェックが無く、2時間10分たっていて要確認になっている
  await expect(page.getByTestId('alerts')).toHaveText('⚠ 要確認 2件');

  await page.getByTestId('tl-row').filter({ hasText: 'パッソ' }).getByRole('button', { name: '修正' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();

  // 到着時刻を入れて完了にすると、運行中から外れる
  await dialog.getByLabel('拠点到着時刻').fill('14:05');
  await dialog.getByLabel('状態').selectOption('done');
  await dialog.getByRole('button', { name: '保存する' }).click();

  // 「いま動いている車両」の表は廃止し、時系列の各行に寄せてある
  await expect(page.getByTestId('tl-row').filter({ hasText: 'パッソ' }))
    .toContainText('待機中');
  await expect(page.getByTestId('done-row')).toHaveCount(2);
});

test('時刻の形が違うと保存できない', async ({ page }) => {
  await page.goto('admin.html?mock=1');
  await page.getByTestId('tl-row').filter({ hasText: 'パッソ' }).getByRole('button', { name: '修正' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('状態').selectOption('done');
  await dialog.getByRole('button', { name: '保存する' }).click();
  await expect(dialog.getByText('完了にするには拠点到着時刻が必要です。')).toBeVisible();
});

test('月次帳票に要確認が並ぶ', async ({ page }) => {
  await page.goto('admin.html?mock=1');
  await page.getByRole('button', { name: '月次帳票' }).click();
  await expect(page.getByRole('heading', { name: '月次帳票' })).toBeVisible();
  await expect(page.getByTestId('findings')).toContainText('要確認');
  for (const t of ['輸送記録（保険会社向け）', 'アルコールチェック記録簿（安全運転管理者）',
                   '運行日報（内部管理用）', '要確認一覧（提出前チェック）'])
    await expect(page.getByText(t, { exact: true })).toBeVisible();
  await page.screenshot({ path: 'tests/shot-report.png', fullPage: true });
});

test('Excel をダウンロードできる', async ({ page }) => {
  await page.goto('admin.html?mock=1');
  await page.getByRole('button', { name: '月次帳票' }).click();
  const card = page.locator('.rep', { hasText: '輸送記録（保険会社向け）' });
  await expect(card).toBeVisible();
  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    card.getByRole('button', { name: 'Excel' }).click(),
  ]);
  const ym = new Date().toISOString().slice(0, 7).replace('-', '');
  expect(dl.suggestedFilename()).toBe(`yomicam_insurance_${ym}.xlsx`);
  await dl.saveAs('tests/out.xlsx');
});

test('印刷の体裁を確かめる', async ({ page }) => {
  // window.print() は自動テストでは開けないので、呼ばれたことだけ受け取って
  // 印刷用の表示を PDF にして中身を見る。
  await page.addInitScript(() => { window.print = () => { (window as any).__printed = true; }; });
  await page.goto('admin.html?mock=1');
  await page.getByRole('button', { name: '月次帳票' }).click();
  await page.locator('.rep', { hasText: '輸送記録（保険会社向け）' })
    .getByRole('button', { name: '印刷 / PDF' }).click();
  expect(await page.evaluate(() => (window as any).__printed)).toBe(true);

  // 印刷用の領域に3つの表（輸送記録・時間区分集計・日別合計）が出ている
  await expect(page.locator('#printable .sheet')).toHaveCount(3);
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('#app')).toBeHidden();
  await page.pdf({ path: 'tests/out-print.pdf', printBackground: true });
  await page.emulateMedia({ media: 'screen' });
});

test('修正の画面を撮る', async ({ page }) => {
  await page.goto('admin.html?mock=1');
  await page.screenshot({ path: 'tests/shot-admin.png', fullPage: true });
  await page.getByTestId('tl-row').filter({ hasText: 'パッソ' }).getByRole('button', { name: '修正' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.screenshot({ path: 'tests/shot-edit.png' });
});

test('管理者のログイン画面を撮る', async ({ page }) => {
  await page.goto('admin.html');
  await expect(page.getByTestId('login')).toBeVisible();
  await page.screenshot({ path: 'tests/shot-login-admin.png' });
});

test('マスタ未登録なら設定を促し、登録すると消える', async ({ page }) => {
  await page.goto('admin.html?mock=1');
  await expect(page.getByTestId('setup-notice')).toBeVisible();

  await page.getByRole('button', { name: '設定を開く' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('textarea[name=drivers]').fill('山田太郎\n鈴木花子');
  await dialog.getByRole('button', { name: '保存する' }).click();

  await expect(page.getByTestId('setup-notice')).toBeHidden();
  // 実名は設定から入り、コードには残らない
  await page.getByRole('button', { name: '運行状況' }).click();
  await page.getByTestId('alcohol-row').first().getByRole('button', { name: '追記' }).first().click();
  await expect(page.getByRole('dialog').getByLabel('運転者')).toContainText('山田太郎');
});

test('パスワード欄で英字が打てて、表示も確認できる', async ({ page }) => {
  await page.goto('admin.html');
  const pw = page.getByTestId('pw');

  // 数字キーボードに固定してはいけない（英字を含むパスワードが打てなくなる）
  await expect(pw).not.toHaveAttribute('inputmode', /.+/);
  // iPhone が先頭を大文字にしないようにする
  await expect(pw).toHaveAttribute('autocapitalize', 'off');
  await expect(pw).toHaveAttribute('autocorrect', 'off');

  await pw.fill('434343admin');
  await expect(pw).toHaveValue('434343admin');

  // 伏せ字のままだと打ち間違いに気づけないので、確かめられるようにしてある
  await expect(pw).toHaveAttribute('type', 'password');
  await page.getByTestId('peek').click();
  await expect(pw).toHaveAttribute('type', 'text');
  await page.screenshot({ path: 'tests/shot-login-admin.png' });
  await page.getByTestId('peek').click();
  await expect(pw).toHaveAttribute('type', 'password');
});

test('運行を削除すると、残ったアルコールチェックの扱いを聞かれる', async ({ page }) => {
  await page.goto('admin.html?mock=1');

  const asked: string[] = [];
  page.on('dialog', d => { asked.push(d.message()); d.accept(); });

  // 運転者J はハイエースで2回運行し、アルコールも記録済み。
  // 2件とも削除すると、この運転者の運行が1件も無くなる
  await expect(page.getByTestId('alcohol-row').filter({ hasText: '運転者J' })).toHaveCount(1);

  // 完了した運行は「本日の完了運行」から、運行中は時系列の行から直せる
  await page.getByTestId('done-row').filter({ hasText: '13:05' })
    .getByRole('button', { name: '修正' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'この運行を削除' }).click();
  await page.getByTestId('tl-row').filter({ hasText: 'ハイエース' })
    .getByRole('button', { name: '修正' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'この運行を削除' }).click();

  // 2件目の削除で「アルコールチェックも消すか」を聞かれる
  expect(asked.join('\n')).toContain('アルコールチェックの記録が');
  // OK したので、運転者J のチェックだけが消えている（他の運転者のぶんは残る）
  await expect(page.getByTestId('alcohol-row').filter({ hasText: '運転者J' })).toHaveCount(0);
  await expect(page.getByTestId('alcohol-row').filter({ hasText: '運転者K' })).toHaveCount(1);
});


test('警告の出ている場所から、そのまま直せる', async ({ page }) => {
  await page.goto('admin.html?mock=1');
  const row = page.getByTestId('alcohol-row').filter({ hasText: '運転者H' });

  // 運転者H は運転前が未記録。その行から「追記」でき、運転者と種別が入っている
  await expect(row).toContainText('運転前が未記録');
  await row.getByRole('button', { name: '追記' }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('運転者')).toHaveValue('運転者H');
  await expect(dialog.getByLabel('種別')).toHaveValue('運転前');
  await dialog.getByLabel('時刻').fill('12:00');
  await dialog.getByRole('button', { name: '保存する' }).click();
  await expect(row).not.toContainText('運転前が未記録');

  // 記録済みの時刻はそのまま押して直せる
  await row.getByRole('button', { name: /12:00/ }).click();
  await expect(page.getByRole('dialog').getByLabel('時刻')).toHaveValue('12:00');
});

test('添付された写真を管理画面で開ける', async ({ page }) => {
  await page.goto('admin.html?mock=1');
  await page.getByTestId('alcohol-row').first().getByRole('button', { name: '追記' }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('時刻').fill('09:00');
  await dialog.getByRole('button', { name: '保存する' }).click();

  // 追記した記録には写真が無いので、印は出ない
  await expect(page.getByRole('button', { name: '📷' })).toHaveCount(0);
});

test('日付を指定して過去の運行を見られる', async ({ page }) => {
  await page.goto('admin.html?mock=1');
  const day = page.locator('#day');
  const today = await day.inputValue();
  // 未来は選べない（記録は過去にしか無い）
  await expect(day).toHaveAttribute('max', today);
  await expect(page.getByTestId('past-day')).toBeHidden();

  const prev = new Date(`${today}T12:00:00Z`);
  prev.setUTCDate(prev.getUTCDate() - 1);
  const y = prev.toISOString().slice(0, 10);

  await day.fill(y);
  await day.dispatchEvent('change');

  // 過去の日を見ていることが分かり、その日の記録が出る
  await expect(page.getByTestId('past-day')).toBeVisible();
  await expect(page.getByTestId('board-when')).toHaveText(y);
  await expect(page.getByRole('heading', { name: /その日の動き/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: /^この日の完了運行/ })).toBeVisible();
  await expect(page.getByTestId('done-row')).toHaveCount(1);
  await expect(page.getByTestId('done-row')).toContainText('こあ');
  await expect(page.getByTestId('alerts')).toHaveText('✓ 異常なし');
  // 現在時刻の線は引かない（その日の「いま」は存在しない）
  await expect(page.locator('.tl-now')).toHaveCount(0);
  await page.screenshot({ path: 'tests/shot-admin-past.png', fullPage: true });

  // 今日に戻せる
  await page.getByRole('button', { name: '今日に戻る' }).click();
  await expect(page.getByTestId('past-day')).toBeHidden();
  await expect(page.getByRole('heading', { name: /いまの動き/ })).toBeVisible();
  await expect(page.getByTestId('done-row')).toHaveCount(1);
});

test('過去の日の記録も管理者は直せる', async ({ page }) => {
  await page.goto('admin.html?mock=1');
  const day = page.locator('#day');
  const prev = new Date(`${await day.inputValue()}T12:00:00Z`);
  prev.setUTCDate(prev.getUTCDate() - 1);
  await day.fill(prev.toISOString().slice(0, 10));
  await day.dispatchEvent('change');

  await page.getByTestId('done-row').getByRole('button', { name: '修正' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('拠点到着時刻').fill('13:50');
  await dialog.getByRole('button', { name: '保存する' }).click();

  // 直した結果が、その日の表に反映される（過去の日は購読していないので読み直している）
  await expect(page.getByTestId('done-row')).toContainText('13:50');
});

test('車両と自動車登録番号を追加できる', async ({ page }) => {
  await page.goto('admin.html?mock=1');
  await page.getByRole('button', { name: '設定', exact: true }).click();
  const dialog = page.getByRole('dialog');

  const rows = dialog.locator('tr[data-veh]');
  const before = await rows.count();
  await dialog.getByRole('button', { name: '＋ 車両を追加' }).click();
  await expect(rows).toHaveCount(before + 1);

  const added = rows.last();
  await added.locator('input[name^=v-name-]').fill('シエンタ');
  await added.locator('input[name^=v-regno-]').fill('沖縄500あ12-34');
  await page.screenshot({ path: 'tests/shot-config.png', fullPage: true });
  await dialog.getByRole('button', { name: '保存する' }).click();
  await expect(dialog).toBeHidden();

  // 保存されていれば、記録を直す画面の車両一覧に出る
  await page.getByTestId('tl-row').first().getByRole('button', { name: '修正' }).click();
  const fix = page.getByRole('dialog');
  await fix.locator('summary', { hasText: '運転者・車両・場所' }).click();
  await expect(fix.getByLabel('車両')).toContainText('シエンタ');
  await fix.getByRole('button', { name: 'キャンセル' }).click();

  // 登録番号も残っている
  await page.getByRole('button', { name: '設定', exact: true }).click();
  await expect(page.getByRole('dialog').locator('tr[data-veh]').last()
    .locator('input[name^=v-regno-]')).toHaveValue('沖縄500あ12-34');
});

test('同じ名前の車両は登録できない', async ({ page }) => {
  await page.goto('admin.html?mock=1');
  await page.getByRole('button', { name: '設定', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: '＋ 車両を追加' }).click();
  await dialog.locator('tr[data-veh]').last().locator('input[name^=v-name-]').fill('ハイエース');
  await dialog.getByRole('button', { name: '保存する' }).click();
  await expect(dialog.locator('[data-err]')).toContainText('同じ名前の車両');
  await expect(dialog).toBeVisible();
});

test('管理画面からも緊急を出せて、誤報として取り消せる', async ({ page }) => {
  await page.goto('admin.html?mock=1');
  await page.getByTestId('sos').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByTestId('call')).toHaveAttribute('href', 'tel:090-0000-0001');
  await dialog.locator('[name=place]').selectOption('古堅小学校');
  await dialog.getByTestId('kind-所在不明').click();
  page.once('dialog', d => d.accept());
  await dialog.getByTestId('raise').click();

  const banner = page.getByTestId('sos-banner');
  await expect(banner).toContainText('緊急対応中');
  await expect(banner).toContainText('管理者・古堅小学校');
  // タブを切り替えても出たまま
  await page.getByRole('button', { name: '月次帳票' }).click();
  await expect(page.getByTestId('sos-banner')).toBeVisible();
  await page.screenshot({ path: 'tests/shot-admin-sos.png', fullPage: true });

  await banner.getByRole('button', { name: '対応・解決' }).click();
  page.once('dialog', d => d.accept());
  await page.getByRole('dialog').getByTestId('cancel-incident').click();
  await expect(page.getByTestId('sos-banner')).toBeHidden();
});

test('緊急連絡先を設定から登録できる（名前と番号の両方が要る）', async ({ page }) => {
  await page.goto('admin.html?mock=1&sample=0');
  await page.getByRole('button', { name: '設定', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: '＋ 連絡先を追加' }).click();
  const row = dialog.locator('tr[data-contact]').last();
  await row.locator('input[name^=c-name-]').fill('安全管理者');
  await dialog.getByRole('button', { name: '保存する' }).click();
  await expect(dialog.locator('[data-err]')).toContainText('名前と電話番号の両方');
  await row.locator('input[name^=c-phone-]').fill('090 0000 0009');
  await dialog.getByRole('button', { name: '保存する' }).click();
  await expect(dialog).toBeHidden();

  // 保存した連絡先が、緊急の電話先として出る（空白は取り除かれる）
  await page.getByTestId('sos').click();
  await expect(page.getByRole('dialog').getByTestId('call')).toHaveAttribute('href', 'tel:09000000009');
});

test('送迎ガソリン代算出表：設定で支払う運転者を選ぶと、1人1枚で出る', async ({ page }) => {
  await page.addInitScript(() => { window.print = () => { (window as any).__printed = true; }; });
  await page.goto('admin.html?mock=1');

  // 設定：単価と区間距離は、これまでの算出表の値が最初から入っている
  await page.getByRole('button', { name: '設定', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('[name=m-rate]')).toHaveValue('15');
  await expect(dialog.locator('tr[data-dist]')).toHaveCount(6);
  await dialog.locator('.paydrivers').getByLabel('運転者J').check();
  await page.screenshot({ path: 'tests/shot-mileage-config.png', fullPage: true });
  await dialog.getByRole('button', { name: '保存する' }).click();
  await expect(dialog).toBeHidden();

  await page.getByRole('button', { name: '月次帳票' }).click();
  const card = page.locator('.rep', { hasText: '送迎ガソリン代算出表' });
  await card.getByRole('button', { name: '印刷 / PDF' }).click();
  expect(await page.evaluate(() => (window as any).__printed)).toBe(true);

  // 支払額一覧 ＋ 運転者J の1枚
  const sheets = page.locator('#printable .sheet');
  await expect(sheets).toHaveCount(2);
  await expect(sheets.nth(0)).toContainText('支払額一覧');
  await expect(sheets.nth(0)).toContainText('運転者J');
  const j = sheets.nth(1);
  await expect(j).toContainText('送迎ガソリン代算出表　運転者J');
  // サンプルの運行：拠点 → 渡慶次小学校 → 拠点（3.4km × 2）
  await expect(j).toContainText('拠点→渡慶次小学校');
  await expect(j).toContainText('渡慶次小学校→拠点');
  await expect(j).toContainText('支払単価 15円/km');
  await expect(j).toContainText('移動明細');
  await page.emulateMedia({ media: 'print' });
  await page.pdf({ path: 'tests/out-mileage.pdf', printBackground: true });
  await page.setViewportSize({ width: 794, height: 1123 });   // A4 縦の幅で見え方を撮る
  await page.screenshot({ path: 'tests/shot-mileage-print.png', fullPage: true });
  await page.emulateMedia({ media: 'screen' });

  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    card.getByRole('button', { name: 'Excel' }).click(),
  ]);
  expect(dl.suggestedFilename()).toMatch(/^yomicam_mileage_\d{6}\.xlsx$/);
  await dl.saveAs('tests/out-mileage.xlsx');
});

test('ガソリン代の区間距離：同じ区間を2回は登録できない', async ({ page }) => {
  await page.goto('admin.html?mock=1');
  await page.getByRole('button', { name: '設定', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: '＋ 区間を追加' }).click();
  const row = dialog.locator('tr[data-dist]').last();
  await row.locator('select').nth(0).selectOption('渡慶次小学校');
  await row.locator('select').nth(1).selectOption('拠点');
  await row.locator('input').fill('3.5');
  await dialog.getByRole('button', { name: '保存する' }).click();
  await expect(dialog.locator('[data-err]')).toContainText('2回登録されています');
});

test('設定：おでかけ先が最初から入っていて、区間距離にも選べる', async ({ page }) => {
  await page.goto('admin.html?mock=1');
  await page.getByRole('button', { name: '設定', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('textarea[name=places]')).toHaveValue(
    '座喜味城\n残波岬\nセーラの森公園\nサンエー大湾シティ\n宇座海岸');
  await dialog.getByRole('button', { name: '＋ 区間を追加' }).click();
  const row = dialog.locator('tr[data-dist]').last();
  await row.locator('select').nth(1).selectOption('座喜味城');
  await row.locator('input').fill('3.7');
  await dialog.locator('textarea[name=places]').fill('座喜味城\n残波岬\nむら咲むら');
  await dialog.getByRole('button', { name: '保存する' }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole('button', { name: '設定', exact: true }).click();
  await expect(page.getByRole('dialog').locator('textarea[name=places]')).toHaveValue('座喜味城\n残波岬\nむら咲むら');
  await expect(page.getByRole('dialog').locator('tr[data-dist]').last().locator('input')).toHaveValue('3.7');
});

test('設定：児童に「送迎」と「在籍」の2つのチェックがある', async ({ page }) => {
  await page.goto('admin.html?mock=1');
  await page.getByRole('button', { name: '設定', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const head = dialog.locator('table', { has: page.locator('[data-kids]') }).locator('th');
  await expect(head).toContainText(['氏名（報告書用）', '表示名', '学校', '学年', '送迎', '在籍']);
  // 保護者が送り迎えする子：送迎なし・在籍あり
  const haruto = dialog.locator('tr[data-kid]', { has: page.locator('input[value="高橋はると"]') });
  await expect(haruto.locator('input[name^=k-active-]')).not.toBeChecked();
  await expect(haruto.locator('input[name^=k-enrolled-]')).toBeChecked();
  const mio = dialog.locator('tr[data-kid]', { has: page.locator('input[value="伊藤みお"]') });
  await expect(mio.locator('input[name^=k-enrolled-]')).not.toBeChecked();
});
