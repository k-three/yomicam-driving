/** 帳票の「表」の定義。Excel も印刷用HTMLも、ここで作った同じ表から描く。
 *  2つの経路で列がずれないようにするため、表の形は1か所にまとめている。 */
import type { AlcoholCheck, Config, Trip } from './types';
import { BRACKETS, buildAlcoholReport, buildInsuranceReport, buildTripReport,
         riderNames, summarize, totalCount } from './reports';
import { buildReview } from './review';
import { buildMileageReport, kmText, ROUNDING_LABEL, yenText } from './mileage';
import { elapsed, hm } from './time';
import type { SheetSpec } from '../export/xlsx';

export type ReportKind = 'insurance' | 'alcohol' | 'trips' | 'mileage' | 'review';

/** ダウンロードするファイル名は半角英数にしてある。
 *  ブラウザによっては日本語のファイル名が落ちて「download」という名前で
 *  保存されてしまうため（実測）。中身のシート名と表題は日本語のまま。 */
export const REPORT: Record<ReportKind, { label: string; file: string; note: string }> = {
  insurance: { label: '輸送記録（保険会社向け）', file: 'yomicam_insurance',
    note: '移動支援サービス専用自動車保険の月次通知。区間ごとに1行、学校での待機も1行として出します。' },
  alcohol: { label: 'アルコールチェック記録簿（安全運転管理者）', file: 'yomicam_alcohol',
    note: '運転者・1日で1行。保存義務は1年です。' },
  trips: { label: '運行日報（内部管理用）', file: 'yomicam_trips',
    note: '1運行1行。提出物ではなく、社内の確認用です。' },
  mileage: { label: '送迎ガソリン代算出表', file: 'yomicam_mileage',
    note: '設定で「ガソリン代を支払う運転者」にした人ごとに、区間距離 × 単価で算出します。1人1枚と、全員の支払額一覧。' },
  review: { label: '要確認一覧（提出前チェック）', file: 'yomicam_review',
    note: '誤入力・記録漏れの疑いを機械的に洗い出したものです。提出前にここを空にしてください。' },
};

export type Source = { trips: Trip[]; checks: AlcoholCheck[]; config: Config; ym: string };

const jpMonth = (ym: string) => `${ym.slice(0, 4)}年${Number(ym.slice(5, 7))}月`;

export function reportSheets(kind: ReportKind, src: Source): SheetSpec[] {
  const { trips, checks, config, ym } = src;
  const m = jpMonth(ym);

  if (kind === 'insurance') {
    const r = buildInsuranceReport(trips, config, ym);
    return [
      { name: '輸送記録', title: `${m}　輸送記録`,
        head: ['運転者', '自動車登録番号', '利用者', '出発地', '到着地',
               '開始日', '開始時刻', '終了日', '終了時刻', '所要時間', '備考'],
        rows: r.segments.map(s => [s.driver, s.regno, s.users, s.from, s.to,
                                   s.startDay, s.startAt, s.endDay, s.endAt, s.duration, s.note]) },
      { name: '時間区分集計', title: `${m}　運送時間の区分別件数`, landscape: false,
        head: ['時間区分', '件数'],
        rows: BRACKETS.map((b, i) => [b, r.counts[i] ?? 0]) },
      { name: '日別合計', title: `${m}　運転者・日別の運送時間`, landscape: false,
        head: ['日付', '運転者', '合計時間', '時間区分'],
        rows: r.daily.map(d => [d.date, d.driver, d.total, d.bracket]) },
    ];
  }

  if (kind === 'alcohol') {
    const rows = buildAlcoholReport(checks, ym);
    return [{
      name: 'アルコールチェック記録簿', title: `${m}　アルコールチェック記録簿`, landscape: false,
      head: ['日付', '運転者', '日常点検', '運転前 時刻', '運転前 結果',
             '運転後 時刻', '運転後 結果', '確認方法', '確認者', '備考'],
      rows: rows.map(r => [r.date, r.driver, r.inspection, r.preAt, r.preResult,
                           r.postAt, r.postResult, r.method, r.checker, r.note]),
    }];
  }

  if (kind === 'trips') {
    const list = buildTripReport(trips, ym);
    return [{
      name: '運行日報', title: `${m}　運行日報`,
      head: ['日付', '車両', '運転者', '出発地', '出発', '到着地', '到着', '所要時間',
             '乗車人数', '児童', '経由', '車内目視', '引き渡し', '特記'],
      rows: list.map(t => [t.date, t.vehicle, t.driver, t.base, t.departAt, t.dest, t.returnAt,
                           hm(elapsed(t.departAt, t.returnAt)), totalCount(t), riderNames(t),
                           summarize(t), t.mokushi ? '済' : '', t.handover ? '済' : '', t.note]),
    }];
  }

  if (kind === 'mileage') {
    const r = buildMileageReport(trips, config, ym);
    const s = r.settings;
    const rule = `単価 ${s.rate}円/km（${ROUNDING_LABEL[s.rounding]}）`;
    const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
    const count = r.people.reduce((n, p) => n + p.count, 0);
    const total = r.people.reduce((n, p) => n + p.total, 0);
    const summary: SheetSpec = {
      name: '支払額一覧', title: `${m}　送迎ガソリン代　支払額一覧`, landscape: false,
      note: s.drivers.length
        ? `${rule}。全拠点を指定の代表地点として算出した。`
        : '設定の「ガソリン代を支払う運転者」がまだ選ばれていません。',
      head: ['運転者', '移動回数', '走行距離', '支払額', '距離が未登録の区間'],
      rows: [
        ...r.people.map(p => [p.driver, `${p.count}回`, kmText(p.total), yenText(p.yen),
                              p.missing.length ? `${p.missing.length}件（支払額に入っていない）` : '']),
        ...(r.people.length > 1
          ? [['合計', `${count}回`, kmText(total), yenText(r.people.reduce((n, p) => n + p.yen, 0)), '']] : []),
      ],
    };
    // シート名は Excel の決まり（31文字まで・使えない記号あり）に合わせ、重ならないようにする
    const names = new Set(['支払額一覧']);
    const sheetName = (d: string) => {
      let n = d.replace(/[:\\/?*[\]]/g, '').slice(0, 28) || '運転者';
      for (let i = 2; names.has(n); i++) n = `${n.slice(0, 26)}(${i})`;
      names.add(n);
      return n;
    };
    return [summary, ...r.people.map<SheetSpec>(p => ({
      name: sheetName(p.driver), title: `${m}　送迎ガソリン代算出表　${p.driver}`, landscape: false,
      note: '全拠点を指定の代表地点として算出した。区間距離（片道）は設定に登録した値（Google マップで計測）。',
      head: ['移動区間', '区間距離（片道）', '回数', '走行距離'],
      rows: [
        ...p.segments.map(x => [x.seg, x.d === null ? '未登録' : kmText(x.d), `${x.count}回`,
                                x.d === null ? '—' : kmText(x.total)]),
        ['合計', '', `${p.count}回`, kmText(p.total)],
      ],
      after: [
        { text: `支払単価 ${s.rate}円/km　　支払額 ${yenText(p.yen)}（${ROUNDING_LABEL[s.rounding]}）` },
        ...(p.missing.length
          ? [{ text: `⚠ 距離が未登録の区間が ${p.missing.length}回分あり、支払額に入っていません（設定の区間距離に登録してください）` }]
          : []),
        { title: '移動明細', head: ['日付', 'スタッフ', '出発地', '到着地', '移動区間', '回数'],
          rows: p.legs.map(l => [md(l.date), l.driver, l.from, l.to, l.seg, '1回']) },
        { text: `移動回数合計　${p.count}回` },
      ],
    }))];
  }

  const findings = buildReview(trips, checks, config, ym);
  return [{
    name: '要確認', title: `${m}　要確認一覧`,
    head: ['区分', '日付', '対象', '内容', '対応'],
    rows: findings.map(f => [f.severity, f.date, f.subject, f.what, f.how]),
  }];
}

export const reportFilename = (kind: ReportKind, ym: string) =>
  `${REPORT[kind].file}_${ym.replace('-', '')}.xlsx`;
