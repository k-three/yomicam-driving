/** 管理者が記録を直すための入力欄。
 *  運行中の記録も確定済みの記録も同じ形（Trip）なので、同じ画面で直せる。
 *  Apps Script 版では運行中の状態が別シートの状態JSONだったため手で直せず、
 *  「おかしいと分かっても直せない」状態が起きていた。ここではそれが起きない。 */
import type { AlcoholCheck, Child, Config, Contact, Distance, Stop, Trip, Vehicle } from '../domain/types';
import { BASE_POINT, ROUNDING_LABEL } from '../domain/mileage';
import { normSchool } from '../domain/time';
import { totalCount } from '../domain/reports';
import { shrink } from './photo';
import type { TripPatch } from '../store/store';

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, c => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

const opts = (list: string[], sel: string) =>
  list.map(v => `<option value="${esc(v)}"${v === sel ? ' selected' : ''}>${esc(v)}</option>`).join('');

/** 一覧に無い値（過去の記録など）を選べるように、先頭に足しておく */
const withCurrent = (list: string[], v: string) => (v && !list.includes(v) ? [v, ...list] : list);

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function dialog(title: string, body: string, opt: { danger?: string } = {}): HTMLDialogElement {
  const d = document.createElement('dialog');
  d.className = 'editor';
  // 見出しに焦点を当てておく。入力欄に当たると、スマホでは選択メニューが
  // 勝手に開いて誤操作のもとになる
  d.innerHTML = `<form method="dialog"><h2 tabindex="-1">${esc(title)}</h2>
    <div class="fields">${body}</div>
    <p class="err" data-err hidden></p>
    <menu>
      ${opt.danger ? `<button type="button" class="danger" data-act="delete">${esc(opt.danger)}</button>` : ''}
      <span class="sp"></span>
      <button type="button" data-act="cancel">キャンセル</button>
      <button type="button" class="primary" data-act="save">保存する</button>
    </menu></form>`;
  document.body.appendChild(d);
  d.addEventListener('close', () => d.remove());
  d.showModal();
  d.querySelector<HTMLElement>('h2')!.focus();
  return d;
}

const val = (d: HTMLElement, name: string) =>
  d.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`)!.value.trim();
const checked = (d: HTMLElement, name: string) =>
  d.querySelector<HTMLInputElement>(`[name="${name}"]`)!.checked;

function wire(d: HTMLDialogElement, save: () => string | null, remove?: () => void) {
  const err = d.querySelector<HTMLElement>('[data-err]')!;
  const show = (m: string) => { err.textContent = m; err.hidden = false; };
  d.querySelector('[data-act=cancel]')!.addEventListener('click', () => d.close());
  d.querySelector('[data-act=save]')!.addEventListener('click', () => {
    const msg = save();
    if (msg) show(msg); else d.close();
  });
  d.querySelector('[data-act=delete]')?.addEventListener('click', () => {
    if (confirm('この記録を削除します。元に戻せません。よろしいですか？')) { remove?.(); d.close(); }
  });
}

const row = (label: string, inner: string, hint = '') =>
  `<label class="fld"><span>${esc(label)}</span>${inner}${
    hint ? `<small>${esc(hint)}</small>` : ''}</label>`;

const timeInput = (name: string, v: string) =>
  `<input name="${name}" type="time" value="${esc(v)}">`;

// ---------------------------------------------------------------- 運行

export function openTripEditor(
  trip: Trip, config: Config,
  // remove を渡さない場合は削除ボタンを出さない（運転手アプリなど、
  // 確定した記録を消せない立場から開くとき）
  handlers: { save: (patch: TripPatch) => void; remove?: () => void },
) {
  const outing = trip.kind === 'outing';
  // 立ち寄り先の候補。おでかけでは行き先を先に出す
  const schools = outing ? [...config.places, ...config.schools] : [...config.schools, ...config.places];
  const stopRow = (s: Stop, i: number) => `<tr data-stop="${i}">
    <td><select name="s-school-${i}">${opts(withCurrent(schools, s.school), s.school)}</select></td>
    <td>${timeInput(`s-arrive-${i}`, s.arriveAt)}</td>
    <td>${timeInput(`s-depart-${i}`, s.departAt)}</td>
    <td><input name="s-count-${i}" type="number" min="0" max="20" value="${s.count}"></td>
    <td><button type="button" class="mini danger" data-del="${i}">削除</button></td></tr>`;

  const d = dialog(`運行の修正　${trip.date}`, `
    <p class="who">${esc(trip.vehicle)}・${esc(trip.driver)}</p>
    <div class="grid2">
      ${row('出発時刻', timeInput('departAt', trip.departAt))}
      ${row('拠点到着時刻', timeInput('returnAt', trip.returnAt), '空欄のままだと運行中の扱いになります')}
      ${row('状態', `<select name="status">
        <option value="running"${trip.status === 'running' ? ' selected' : ''}>運行中</option>
        <option value="done"${trip.status === 'done' ? ' selected' : ''}>完了</option></select>`)}
      ${outing
        ? row('拠点を出たときの人数', `<input name="startCount" type="number" min="0" max="20" value="${trip.startCount ?? 0}">`,
              trip.startRiders?.length ? `乗せた児童：${trip.startRiders.map(r => r.alias).join('・')}` : '')
        : row('乗車人数の合計', `<input value="${totalCount(trip)}" disabled>`, '下の立ち寄りの合計です')}
    </div>
    <p class="sub">${outing ? 'おでかけ先' : '立ち寄った学校'}</p>
    <table class="stops"><thead><tr><th>${outing ? '行き先' : '学校'}</th><th>到着</th><th>${
      outing ? '出発' : '乗車出発'}</th><th>${outing ? '出発時の人数' : '人数'}</th><th></th></tr></thead>
      <tbody data-stops>${trip.stops.map(stopRow).join('')}</tbody></table>
    <button type="button" class="mini" data-add>＋ 立ち寄りを追加</button>
    <div class="grid2">
      ${row('車内目視', `<label class="chk"><input name="mokushi" type="checkbox"${trip.mokushi ? ' checked' : ''}> 実施した</label>`)}
      ${row('引き渡し', `<label class="chk"><input name="handover" type="checkbox"${trip.handover ? ' checked' : ''}> 拠点の担当者に引き渡した</label>`)}
    </div>
    ${row('特記', `<input name="note" value="${esc(trip.note)}" placeholder="修正の理由など">`,
      '直した理由を残しておくと、後から経緯を追えます')}

    <details class="fold"><summary>運転者・車両・場所を変える</summary>
      <p class="note">ふだんは触りません。取り違えて記録したときだけ使います。</p>
      <div class="grid2">
        ${row('車両', `<select name="vehicle">${opts(withCurrent(config.vehicles.map(v => v.name), trip.vehicle), trip.vehicle)}</select>`)}
        ${row('運転者', `<select name="driver">${opts(withCurrent(config.drivers, trip.driver), trip.driver)}</select>`)}
        ${row('出発地', `<select name="base">${opts(withCurrent(config.bases, trip.base), trip.base)}</select>`)}
        ${row('到着場所', `<select name="dest">${opts(withCurrent(config.bases, trip.dest), trip.dest)}</select>`)}
      </div>
    </details>`,
    handlers.remove ? { danger: 'この運行を削除' } : {});

  const body = d.querySelector<HTMLElement>('[data-stops]')!;
  let n = trip.stops.length;
  const rebind = () => body.querySelectorAll<HTMLElement>('[data-del]').forEach(b =>
    b.onclick = () => b.closest('tr')!.remove());
  rebind();
  d.querySelector('[data-add]')!.addEventListener('click', () => {
    body.insertAdjacentHTML('beforeend', stopRow({ school: schools[0] ?? '', arriveAt: '', departAt: '', count: 0 }, n++));
    rebind();
  });

  wire(d, () => {
    const departAt = val(d, 'departAt');
    const returnAt = val(d, 'returnAt');
    if (!TIME.test(departAt)) return '出発時刻を HH:MM で入れてください。';
    if (returnAt && !TIME.test(returnAt)) return '拠点到着時刻を HH:MM で入れてください。';

    const stops: Stop[] = [];
    const where = outing ? 'おでかけ先' : '学校';
    for (const tr of body.querySelectorAll<HTMLElement>('[data-stop]')) {
      const i = tr.dataset.stop!;
      const arriveAt = val(tr, `s-arrive-${i}`);
      const departAtS = val(tr, `s-depart-${i}`);
      if (!TIME.test(arriveAt)) return `${where}の到着時刻を HH:MM で入れてください。`;
      if (departAtS && !TIME.test(departAtS)) return `${where}の出発時刻を HH:MM で入れてください。`;
      const count = Math.max(0, Math.min(20, Number(val(tr, `s-count-${i}`)) || 0));
      // 乗せた児童の氏名は、人数を変えなければそのまま残す（以前はここで消えていた）。
      // 人数を変えたら、誰が乗ったかは分からないので人数だけにする
      const before = Number(i) < trip.stops.length ? trip.stops[Number(i)] : undefined;
      const riders = before?.riders?.length && before.riders.length === count ? before.riders : undefined;
      stops.push({ school: val(tr, `s-school-${i}`), arriveAt, departAt: departAtS, count, ...(riders ? { riders } : {}) });
    }
    stops.sort((a, b) => a.arriveAt.localeCompare(b.arriveAt));

    const status = val(d, 'status') as Trip['status'];
    if (status === 'done' && !returnAt) return '完了にするには拠点到着時刻が必要です。';

    // おでかけの出発時の人数。変えたら、誰が乗ったかは分からないので人数だけにする
    const start = outing ? Math.max(0, Math.min(20, Number(val(d, 'startCount')) || 0)) : 0;
    const startPatch = !outing ? {}
      : start === (trip.startCount ?? 0) ? { startCount: start }
      : { startCount: start, startRiders: [] };
    handlers.save({
      vehicle: val(d, 'vehicle'), driver: val(d, 'driver'), base: val(d, 'base'),
      departAt, dest: val(d, 'dest'), returnAt, status, stops,
      mokushi: checked(d, 'mokushi'), handover: checked(d, 'handover'), note: val(d, 'note'),
      ...startPatch,
    });
    return null;
  }, handlers.remove);
}

// ---------------------------------------------------- アルコールチェック

const METHODS = ['対面', '写真送付', '電話', 'ビデオ通話'];

export function openAlcoholEditor(
  check: AlcoholCheck | null, config: Config, defaultDate: string,
  // 追記のときも修正のときも、欠けたフィールドを作らないよう全項目を渡す
  handlers: { save: (rec: Omit<AlcoholCheck, 'id'>) => void; remove?: () => void },
  // 表のどのマスから開いたか。運転者と種別を最初から入れておく
  seed: { driver?: string; kind?: AlcoholCheck['kind'] } = {},
) {
  const c: AlcoholCheck = check ?? {
    id: '', date: defaultDate, kind: seed.kind ?? '運転前', driver: seed.driver || config.drivers[0] || '',
    vehicle: config.vehicles[0]?.name ?? '', at: '', result: '0.00', inspection: '良',
    note: '良好', checker: config.inspectors[0] ?? '安全運転管理者', method: '対面',
  };

  const d = dialog(check ? 'アルコールチェックの修正' : 'アルコールチェックの追記', `
    <div class="grid2">
      ${row('日付', `<input name="date" type="date" value="${esc(c.date)}">`)}
      ${row('運転者', `<select name="driver">${opts(withCurrent(config.drivers, c.driver), c.driver)}</select>`)}
      ${row('車両', `<select name="vehicle">${opts(withCurrent(config.vehicles.map(v => v.name), c.vehicle), c.vehicle)}</select>`)}
      ${row('種別', `<select name="kind">
        <option value="運転前"${c.kind === '運転前' ? ' selected' : ''}>運転前</option>
        <option value="運転後"${c.kind === '運転後' ? ' selected' : ''}>運転後</option></select>`)}
      ${row('時刻', timeInput('at', c.at))}
      ${row('結果', `<input name="result" value="${esc(c.result)}">`, '検知器の表示のまま。例：0.00')}
      ${row('日常点検', `<select name="inspection">${opts(['', '良', '否'], c.inspection)}</select>`, '運転前のみ')}
      ${row('確認方法', `<select name="method">${opts(withCurrent(METHODS, c.method), c.method)}</select>`)}
      ${row('確認者', `<select name="checker">${opts(withCurrent(config.inspectors, c.checker), c.checker)}</select>`)}
      ${row('備考', `<input name="note" value="${esc(c.note)}">`)}
    </div>
    <p class="sub note">実施していない記録をここで作らないでください。この記録簿は1年間の保存義務があります。</p>`,
    check ? { danger: 'この記録を削除' } : {});

  wire(d, () => {
    const date = val(d, 'date');
    const at = val(d, 'at');
    if (!DATE.test(date)) return '日付を入れてください。';
    if (!TIME.test(at)) return '時刻を HH:MM で入れてください。';
    handlers.save({
      date, driver: val(d, 'driver'), vehicle: val(d, 'vehicle'),
      kind: val(d, 'kind') as AlcoholCheck['kind'], at, result: val(d, 'result'),
      inspection: val(d, 'inspection'), method: val(d, 'method'),
      checker: val(d, 'checker'), note: val(d, 'note'),
    });
    return null;
  }, handlers.remove);
}

// ------------------------------------------------------------------ 設定

export function openConfigEditor(config: Config, handlers: { save: (c: Config) => void }) {
  const lines = (v: string[]) => esc(v.join('\n'));
  const vehRow = (v: Vehicle, i: number) => `<tr data-veh="${i}">
    <td><input name="v-name-${i}" value="${esc(v.name)}" placeholder="ハイエース"></td>
    <td><input name="v-regno-${i}" value="${esc(v.regno)}" placeholder="沖縄500あ00-00"></td>
    <td><input name="v-active-${i}" type="checkbox"${v.active ? ' checked' : ''}></td>
    <td><input name="v-company-${i}" type="checkbox"${v.company ? ' checked' : ''}
      title="社用車はガソリン代（距離に応じた支払い）の対象にしない"></td>
    <td><button type="button" class="mini danger" data-del-veh="${i}">削除</button></td></tr>`;
  // ガソリン代の区間距離。地点は「拠点」か学校
  const points = [BASE_POINT, ...config.schools, ...config.places];
  const distRow = (x: Distance, i: number) => `<tr data-dist="${i}">
    <td><select name="d-a-${i}">${opts(withCurrent(points, x.a), x.a)}</select></td>
    <td><select name="d-b-${i}">${opts(withCurrent(points, x.b), x.b)}</select></td>
    <td><input name="d-km-${i}" type="number" min="0.1" max="99.9" step="0.1" value="${x.km || ''}" placeholder="3.4"></td>
    <td><button type="button" class="mini danger" data-del-dist="${i}">削除</button></td></tr>`;
  const payDrivers = config.drivers.concat(
    config.mileage.drivers.filter(x => !config.drivers.includes(x)));
  const contactRow = (c: Contact, i: number) => `<tr data-contact="${i}">
    <td><input name="c-name-${i}" value="${esc(c.name)}" placeholder="安全管理者"></td>
    <td><input name="c-phone-${i}" value="${esc(c.phone)}" type="tel" inputmode="tel" placeholder="090-0000-0000"></td>
    <td><input name="c-note-${i}" value="${esc(c.note)}" placeholder="最優先・在館 など"></td>
    <td><button type="button" class="mini danger" data-del-contact="${i}">削除</button></td></tr>`;
  const kidRow = (c: Child, i: number) => `<tr data-kid="${i}">
    <td><input name="k-name-${i}" value="${esc(c.name)}" placeholder="山田太郎"></td>
    <td><input name="k-alias-${i}" value="${esc(c.alias)}" placeholder="たろう"></td>
    <td><input name="k-school-${i}" value="${esc(c.school)}" placeholder="◯◯小学校"></td>
    <td><input name="k-grade-${i}" value="${esc(c.grade)}" placeholder="1年"></td>
    <td><input name="k-active-${i}" type="checkbox"${c.active ? ' checked' : ''}
      title="学校からの送迎を使う（その学校の候補に出す）"></td>
    <td><input name="k-enrolled-${i}" type="checkbox"${c.enrolled !== false ? ' checked' : ''}
      title="在籍している（おでかけ・緊急の候補に出す）。退所したら外す"></td>
    <td><button type="button" class="mini danger" data-del-kid="${i}">削除</button></td></tr>`;
  const d = dialog('設定（マスタ）', `
    <p class="sub note">1行に1つ。ここを直すと運転手アプリの選択肢も変わります。</p>
    <div class="grid2">
      ${row('運転者', `<textarea name="drivers" rows="8">${lines(config.drivers)}</textarea>`)}
      ${row('学校', `<textarea name="schools" rows="8">${lines(config.schools)}</textarea>`)}
      ${row('おでかけ先（拠点から）', `<textarea name="places" rows="6">${lines(config.places)}</textarea>`,
        '座喜味城・残波岬など。運転手アプリで「おでかけ」の行き先として選べます')}
      ${row('拠点・到着場所', `<textarea name="bases" rows="4">${lines(config.bases)}</textarea>`)}
      ${row('確認者', `<textarea name="inspectors" rows="4">${lines(config.inspectors)}</textarea>`)}
    </div>
    <p class="sub">児童</p>
    <p class="note">氏名はこのリポジトリには入れず、ここから登録して保存します。<br>
      <b>氏名</b>は報告書に載る正式な名前、<b>表示名</b>はふだん画面に出す呼び名です。
      <b>学校</b>は、その学校ボタンを押したときに候補として出すために使います。<br>
      <b>送迎</b>：学校からの送迎を使う子にチェック（保護者が送り迎えする子は外す）。
      <b>在籍</b>：おでかけ・緊急の候補に出す。退所した子だけ外してください。</p>
    <table class="stops"><thead><tr>
      <th>氏名（報告書用）</th><th>表示名</th><th>学校</th><th>学年</th><th>送迎</th><th>在籍</th><th></th></tr></thead>
      <tbody data-kids>${config.children.map(kidRow).join('')}</tbody></table>
    <button type="button" class="mini" data-add-kid>＋ 児童を追加</button>

    <p class="sub">車両と自動車登録番号</p>
    <p class="note">登録番号が空だと、保険会社向けの輸送記録に車両の呼び名がそのまま出ます。<br>
      使わなくなった車両は<b>「使用」のチェックを外す</b>と、運転手の選択肢から消えます
      （過去の記録はそのまま残ります）。「削除」は入力を間違えたときに使ってください。</p>
    <table class="stops"><thead><tr>
      <th>車両</th><th>自動車登録番号</th><th>使用</th><th>社用車</th><th></th></tr></thead>
      <tbody data-vehs>${config.vehicles.map(vehRow).join('')}</tbody></table>
    <button type="button" class="mini" data-add-veh>＋ 車両を追加</button>

    <p class="sub">緊急時の連絡先</p>
    <p class="note">「🚨 緊急」ボタンの電話先。<b>上から順に優先</b>（1番目が最初に選ばれます）。
      氏名と番号はここから登録して保存します（リポジトリには入りません）。</p>
    <table class="stops"><thead><tr>
      <th>名前</th><th>電話番号</th><th>メモ</th><th></th></tr></thead>
      <tbody data-contacts>${config.contacts.map(contactRow).join('')}</tbody></table>
    <button type="button" class="mini" data-add-contact>＋ 連絡先を追加</button>

    <p class="sub">ガソリン代（距離に応じた支払い）</p>
    <p class="note">自家用車で送迎している人に、走った距離 × 単価で支払う額を「月次帳票」の
      <b>送迎ガソリン代算出表</b>に出します。拠点はすべて1つの代表地点「拠点」として数えます。
      <b>社用車</b>にチェックした車両で走った分は数えません。</p>
    <div class="grid2">
      ${row('単価（円/km）', `<input name="m-rate" type="number" min="1" step="0.1" value="${config.mileage.rate}">`)}
      ${row('円未満', `<select name="m-rounding">${(['floor', 'round'] as const).map(r =>
        `<option value="${r}"${config.mileage.rounding === r ? ' selected' : ''}>${ROUNDING_LABEL[r]}</option>`).join('')}</select>`)}
    </div>
    <p class="note" style="margin-bottom:4px">ガソリン代を支払う運転者</p>
    <div class="paydrivers">${payDrivers.map(n => `<label class="chk"><input type="checkbox" name="m-driver"
      value="${esc(n)}"${config.mileage.drivers.includes(n) ? ' checked' : ''}> ${esc(n)}</label>`).join('')}</div>
    <p class="note" style="margin:10px 0 4px">区間距離（片道・km）。向きは問いません（行きも帰りも同じ距離）。
      Google マップなどで測った値を入れてください。</p>
    <table class="stops"><thead><tr><th>地点</th><th>地点</th><th>km</th><th></th></tr></thead>
      <tbody data-dists>${config.distances.map(distRow).join('')}</tbody></table>
    <button type="button" class="mini" data-add-dist>＋ 区間を追加</button>
    <p class="note">運転者・学校・おでかけ先を上の欄で増やしたときは、いったん保存して開き直すと、ここの選択肢にも出ます。</p>`);

  const kids = d.querySelector<HTMLElement>('[data-kids]')!;
  let k = config.children.length;
  const bindKidDel = () => kids.querySelectorAll<HTMLElement>('[data-del-kid]').forEach(b =>
    b.onclick = () => b.closest('tr')!.remove());
  bindKidDel();
  d.querySelector('[data-add-kid]')!.addEventListener('click', () => {
    kids.insertAdjacentHTML('beforeend',
      kidRow({ name: '', alias: '', school: config.schools[0] ?? '', grade: '', active: true }, k++));
    bindKidDel();
  });

  const vehs = d.querySelector<HTMLElement>('[data-vehs]')!;
  let v = config.vehicles.length;
  const bindVehDel = () => vehs.querySelectorAll<HTMLElement>('[data-del-veh]').forEach(b =>
    b.onclick = () => b.closest('tr')!.remove());
  bindVehDel();
  d.querySelector('[data-add-veh]')!.addEventListener('click', () => {
    vehs.insertAdjacentHTML('beforeend', vehRow({ name: '', regno: '', active: true }, v++));
    bindVehDel();
    // 足した行にすぐ入力できるようにする（スマホで探させない）
    vehs.querySelector<HTMLInputElement>('tr:last-child input')?.focus();
  });

  const contacts = d.querySelector<HTMLElement>('[data-contacts]')!;
  let c = config.contacts.length;
  const bindContactDel = () => contacts.querySelectorAll<HTMLElement>('[data-del-contact]').forEach(b =>
    b.onclick = () => b.closest('tr')!.remove());
  bindContactDel();
  d.querySelector('[data-add-contact]')!.addEventListener('click', () => {
    contacts.insertAdjacentHTML('beforeend', contactRow({ name: '', phone: '', note: '' }, c++));
    bindContactDel();
    contacts.querySelector<HTMLInputElement>('tr:last-child input')?.focus();
  });

  const dists = d.querySelector<HTMLElement>('[data-dists]')!;
  let di = config.distances.length;
  const bindDistDel = () => dists.querySelectorAll<HTMLElement>('[data-del-dist]').forEach(b =>
    b.onclick = () => b.closest('tr')!.remove());
  bindDistDel();
  d.querySelector('[data-add-dist]')!.addEventListener('click', () => {
    dists.insertAdjacentHTML('beforeend', distRow({ a: BASE_POINT, b: config.schools[0] ?? '', km: 0 }, di++));
    bindDistDel();
  });

  const list = (name: string) => val(d, name).split('\n').map(s => s.trim()).filter(Boolean);
  wire(d, () => {
    const children: Child[] = [];
    for (const tr of kids.querySelectorAll<HTMLElement>('[data-kid]')) {
      const i = tr.dataset.kid!;
      const name = val(tr, `k-name-${i}`);
      if (!name) continue;                       // 空の行は無視する
      children.push({
        name, alias: val(tr, `k-alias-${i}`) || name,
        school: val(tr, `k-school-${i}`), grade: val(tr, `k-grade-${i}`),
        active: checked(tr, `k-active-${i}`), enrolled: checked(tr, `k-enrolled-${i}`),
      });
    }
    const drivers = list('drivers'), schools = list('schools');
    if (!drivers.length) return '運転者を1人以上入れてください。';
    if (!schools.length) return '学校を1つ以上入れてください。';
    const vehicles: Vehicle[] = [];
    for (const tr of vehs.querySelectorAll<HTMLElement>('[data-veh]')) {
      const i = tr.dataset.veh!;
      const name = val(tr, `v-name-${i}`);
      if (!name) continue;                       // 空の行は無視する
      vehicles.push({ name, regno: val(tr, `v-regno-${i}`), active: checked(tr, `v-active-${i}`),
                      company: checked(tr, `v-company-${i}`) });
    }
    if (!vehicles.length) return '車両を1台以上入れてください。';
    // 同じ名前が2つあると、運行状況が車両ごとにまとまらなくなる
    if (new Set(vehicles.map(x => x.name)).size !== vehicles.length)
      return '同じ名前の車両が2つ以上あります。名前を分けてください。';
    const contactList: Contact[] = [];
    for (const tr of contacts.querySelectorAll<HTMLElement>('[data-contact]')) {
      const i = tr.dataset.contact!;
      const name = val(tr, `c-name-${i}`), phone = val(tr, `c-phone-${i}`).replace(/\s/g, '');
      if (!name && !phone) continue;               // 空の行は無視する
      if (!name || !phone) return '緊急連絡先は、名前と電話番号の両方を入れてください。';
      if (!/^[0-9+\-()]+$/.test(phone)) return `電話番号の形が違います：${phone}`;
      contactList.push({ name, phone, note: val(tr, `c-note-${i}`) });
    }
    const rate = Number(val(d, 'm-rate'));
    if (!(rate > 0 && rate <= 1000)) return 'ガソリン代の単価（円/km）を正しく入れてください。';
    const distances: Distance[] = [];
    const seen = new Set<string>();
    const key = (p: string) => (p === BASE_POINT ? p : normSchool(p));
    for (const tr of dists.querySelectorAll<HTMLElement>('[data-dist]')) {
      const i = tr.dataset.dist!;
      const a = val(tr, `d-a-${i}`), b = val(tr, `d-b-${i}`), kmText = val(tr, `d-km-${i}`);
      if (!kmText) continue;                      // 距離が空の行は無視する
      const km = Number(kmText);
      if (key(a) === key(b)) return `区間距離：同じ地点どうしになっています（${a}）。`;
      if (!(km > 0 && km < 100)) return `区間距離：${a}↔${b} の距離を正しく入れてください。`;
      const pair = [key(a), key(b)].sort().join('|');
      if (seen.has(pair)) return `区間距離：${a}↔${b} が2回登録されています。`;
      seen.add(pair);
      distances.push({ a, b, km: Math.round(km * 10) / 10 });
    }
    const payTo = [...d.querySelectorAll<HTMLInputElement>('[name=m-driver]:checked')].map(x => x.value);
    handlers.save({ drivers, schools, places: list('places'), bases: list('bases'), inspectors: list('inspectors'),
                    vehicles, children, contacts: contactList, distances,
                    mileage: { rate, rounding: val(d, 'm-rounding') === 'round' ? 'round' : 'floor', drivers: payTo } });
    return null;
  });
}

// ------------------------------------------ 運転手用（0.00 以外・別の方法）

/** 運転手アプリから、検知器の値と確認方法を入れて記録する。
 *  ふだんは「✓ 0.00 で記録」の1タップで済むが、
 *  数値が出たときや、対面で確認できず写真を送ってもらったときはこちらを使う。 */
export function openAlcoholQuick(
  kind: AlcoholCheck['kind'], config: Config,
  handlers: { save: (v: { result: string; method: string; inspection: string;
                          note: string; photoData?: string }) => void },
) {
  const d = dialog(`${kind}のアルコールチェック`, `
    ${row('検知器の表示', `<input name="result" value="" placeholder="例：0.15" autocomplete="off">`,
      '表示されたとおりに入れてください。数値が出ていない場合は 0.00')}
    ${row('確認方法', `<select name="method">${opts(METHODS, '対面')}</select>`,
      '対面でない場合（写真を送ってもらった、電話で確認したなど）はここを変えます')}
    ${kind === '運転前'
      ? row('日常点検', `<select name="inspection">${opts(['良', '否'], '良')}</select>`)
      : '<input name="inspection" type="hidden" value="">'}
    ${row('備考', `<input name="note" value="" placeholder="気づいたことがあれば">`)}
    ${row('写真（任意）', `<input name="photo" type="file" accept="image/*" capture="environment">`,
      'メーターを撮った写真を添付できます。対面で確認できないときの証跡になります')}
    <p class="photo-state" data-photo hidden></p>
    <p class="sub note">実施していない記録を作らないでください。1年間の保存義務があります。</p>`);

  // 写真はその場で縮める。撮ったままだと数MBあり、保存できない
  let photoData: string | undefined;
  const state = d.querySelector<HTMLElement>('[data-photo]')!;
  d.querySelector<HTMLInputElement>('[name=photo]')!.addEventListener('change', async e => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) { photoData = undefined; state.hidden = true; return; }
    state.hidden = false; state.textContent = '写真を読み込んでいます…';
    try {
      photoData = await shrink(file);
      state.textContent = `✓ 写真を添付しました（${Math.round(photoData.length / 1024)}KB）`;
    } catch (err) {
      photoData = undefined;
      state.textContent = err instanceof Error ? err.message : '写真を読み込めませんでした';
    }
  });

  wire(d, () => {
    const result = val(d, 'result');
    if (!result) return '検知器の表示を入れてください。';
    handlers.save({
      result, method: val(d, 'method'),
      inspection: val(d, 'inspection'), note: val(d, 'note') || '良好', photoData,
    });
    return null;
  });
}
