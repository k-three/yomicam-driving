/** ガソリン代（距離に応じた支払い）の算出。
 *
 *  これまで手作業で作っていた「送迎ガソリン代算出表」と同じ考え方で、運行の記録から作る。
 *    - 1回の運行は「拠点 → 学校 → （学校）→ 拠点」の移動の連なり。立ち寄った順に1区間ずつ数える
 *    - 拠点はすべて1つの代表地点「拠点」として扱う（出発地・到着地が拠点のどれでも同じ）
 *    - 区間の距離は、設定に登録した片道の距離（Google マップで測ったもの）
 *    - 支払額 ＝ 走行距離の合計 × 単価（円/km）。円未満は設定に従う
 *
 *  距離は 0.1km 単位なので、合計は 0.1km を1とした整数で数え、小数の誤差を出さない。 */
import type { Config, Distance, MileageSettings, Trip } from './types';
import { normSchool } from './time';

export const BASE_POINT = '拠点';

/** 手作業の算出表（2026年9月）で使っていた区間距離。学校と拠点の距離なので個人情報ではない。
 *  設定に距離が1件も無いときの初期値にする */
export const DEFAULT_DISTANCES: Distance[] = [
  { a: BASE_POINT, b: '渡慶次小学校', km: 3.4 },
  { a: BASE_POINT, b: '古堅小学校', km: 2.6 },
  { a: BASE_POINT, b: 'よみたん自然学校', km: 4.1 },
  { a: BASE_POINT, b: '喜名小学校', km: 2.9 },
  { a: '古堅小学校', b: 'よみたん自然学校', km: 4.3 },
  { a: '渡慶次小学校', b: '古堅小学校', km: 4.8 },
];

/** 拠点からのおでかけ先の初期値（公共の場所・店舗）。設定から増やせる */
export const DEFAULT_PLACES = ['座喜味城', '残波岬', 'セーラの森公園', 'サンエー大湾シティ', '宇座海岸'];

export const DEFAULT_MILEAGE: MileageSettings = { rate: 15, rounding: 'floor', drivers: [] };

export const ROUNDING_LABEL: Record<MileageSettings['rounding'], string> = {
  floor: '円未満切り捨て', round: '円未満四捨五入',
};

/** 照合用の名前。学校は「渡慶次小」「渡慶次小学校」を同じに扱う */
const keyOf = (point: string) => (point === BASE_POINT ? BASE_POINT : normSchool(point));
const pairKey = (a: string, b: string) => [keyOf(a), keyOf(b)].sort().join('|');

/** 0.1km を1とした整数 */
const deci = (km: number) => Math.round(km * 10);
export const kmText = (d: number) => `${(d / 10).toFixed(1)}km`;
export const yenText = (y: number) => `${y.toLocaleString('ja-JP')}円`;

export type Leg = {
  date: string; driver: string; vehicle: string;
  from: string; to: string;
  /** 「拠点→渡慶次小学校」 */
  seg: string;
  /** 片道距離（0.1km 単位）。未登録なら null */
  d: number | null;
};

/** 1回の運行を区間に分ける。拠点から拠点へ戻っただけ（どこにも寄らない）なら区間は無い */
export function tripLegs(t: Trip): Omit<Leg, 'd'>[] {
  const points = [BASE_POINT, ...t.stops.map(s => s.school), BASE_POINT];
  const legs: Omit<Leg, 'd'>[] = [];
  for (let i = 1; i < points.length; i++) {
    const from = points[i - 1]!, to = points[i]!;
    if (keyOf(from) === keyOf(to)) continue;
    legs.push({ date: t.date, driver: t.driver, vehicle: t.vehicle, from, to, seg: `${from}→${to}` });
  }
  return legs;
}

/** この運行がガソリン代の対象か（支払う運転者が、社用車以外で運転した） */
export function isMileageTrip(t: Trip, config: Config): boolean {
  if (!config.mileage.drivers.includes(t.driver)) return false;
  return !config.vehicles.some(v => v.name === t.vehicle && v.company);
}

export type SegmentRow = { seg: string; d: number | null; count: number; total: number };
export type PersonMileage = {
  driver: string;
  legs: Leg[];
  segments: SegmentRow[];
  count: number;
  /** 走行距離（0.1km 単位）。距離未登録の区間は含めない */
  total: number;
  yen: number;
  /** 距離が未登録で、支払額に入っていない区間 */
  missing: Leg[];
};
export type MileageReport = { ym: string; settings: MileageSettings; people: PersonMileage[] };

export function yenOf(total: number, s: MileageSettings): number {
  const exact = (total * s.rate) / 10;
  // 0.1km×単価の小数の誤差（例 49.49999…）で端数処理がずれないよう、先に丸めてから処理する
  const fixed = Math.round(exact * 1000) / 1000;
  return s.rounding === 'round' ? Math.round(fixed) : Math.floor(fixed);
}

export function buildMileageReport(trips: Trip[], config: Config, ym: string): MileageReport {
  const dist = new Map(config.distances.map(x => [pairKey(x.a, x.b), deci(x.km)]));
  const target = trips
    .filter(t => t.status === 'done' && t.date.slice(0, 7) === ym && isMileageTrip(t, config))
    .sort((a, b) => a.date.localeCompare(b.date) || a.departAt.localeCompare(b.departAt));

  const legs: Leg[] = target.flatMap(t => tripLegs(t)
    .map(l => ({ ...l, d: dist.get(pairKey(l.from, l.to)) ?? null })));

  // 区間の並びは全員でそろえる（手作業の算出表と同じく、だれかが走った区間をすべて並べる）。
  // 登録した距離の順に「拠点→学校」「学校→拠点」、そのあとに距離が未登録の区間
  const dirKey = (from: string, to: string) => `${keyOf(from)}→${keyOf(to)}`;
  const shown = new Map<string, string>();               // 向き付きの照合用の名前 → 表に出す区間名
  for (const l of legs) if (!shown.has(dirKey(l.from, l.to))) shown.set(dirKey(l.from, l.to), l.seg);
  const order: string[] = [];
  for (const x of config.distances)
    for (const k of [dirKey(x.a, x.b), dirKey(x.b, x.a)]) {
      const seg = shown.get(k);
      if (seg && !order.includes(seg)) order.push(seg);
    }
  for (const seg of shown.values()) if (!order.includes(seg)) order.push(seg);

  const drivers = config.mileage.drivers.filter(d => legs.some(l => l.driver === d));
  const people = drivers.map<PersonMileage>(driver => {
    const mine = legs.filter(l => l.driver === driver);
    const segments = order.map<SegmentRow>(seg => {
      const of = mine.filter(l => l.seg === seg);
      const d = legs.find(l => l.seg === seg)?.d ?? null;
      return { seg, d, count: of.length, total: d === null ? 0 : d * of.length };
    });
    const total = segments.reduce((s, r) => s + r.total, 0);
    return {
      driver, legs: mine, segments, count: mine.length, total,
      yen: yenOf(total, config.mileage), missing: mine.filter(l => l.d === null),
    };
  });
  return { ym, settings: config.mileage, people };
}
