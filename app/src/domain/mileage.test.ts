import { describe, expect, it } from 'vitest';
import type { Config, Trip } from './types';
import { BASE_POINT, buildMileageReport, DEFAULT_DISTANCES, kmText, tripLegs, yenOf } from './mileage';
import { CONFIG } from './fixtures';

/** 手作業で作っていた「2026年9月 送迎ガソリン代算出表」3人分を、運行の記録から作り直す。
 *  明細の移動を、1回の運行（拠点を出て拠点に戻るまで）ごとにまとめ直したもの。
 *  氏名は公開リポジトリに置かないので仮の名前にしてある。 */
const T = '渡慶次小学校', F = '古堅小学校', N = 'よみたん自然学校', K = '喜名小学校';
let seq = 0;
const trip = (driver: string, day: number, schools: string[], o: Partial<Trip> = {}): Trip => ({
  id: `t${++seq}`, date: `2026-09-${String(day).padStart(2, '0')}`, vehicle: '自家用', driver,
  base: '読谷村文化センター', departAt: `13:${String(seq % 60).padStart(2, '0')}`, dest: '読谷村文化センター',
  returnAt: '14:00', stops: schools.map(school => ({ school, arriveAt: '', departAt: '', count: 1 })),
  mokushi: true, handover: true, note: '', status: 'done', ...o,
});
const A = '運転者A', B = '運転者B', C = '運転者C';
const SEPT: Trip[] = [
  // A（明細37回・123.2km・1,848円）
  trip(A, 1, [T]), trip(A, 4, [F]), trip(A, 7, [T]), trip(A, 8, [T]), trip(A, 8, [K]),
  trip(A, 11, [T]), trip(A, 11, [F, T]), trip(A, 14, [F, T]), trip(A, 15, [T]),
  trip(A, 18, [T]), trip(A, 18, [T]), trip(A, 25, [T]), trip(A, 25, [T]),
  trip(A, 28, [F, T]), trip(A, 28, [F]), trip(A, 29, [N]), trip(A, 29, [F]),
  // B（14回・46.6km・699円）
  trip(B, 3, [K]), trip(B, 3, [F]), trip(B, 10, [T, F]), trip(B, 17, [N]),
  trip(B, 24, [T, F]), trip(B, 24, [K]),
  // C（10回・33.8km・507円）
  trip(C, 2, [T]), trip(C, 9, [T]), trip(C, 16, [F]), trip(C, 16, [N]), trip(C, 30, [T]),
];
const cfg = (o: Partial<Config> = {}): Config => ({
  ...CONFIG, distances: DEFAULT_DISTANCES,
  mileage: { rate: 15, rounding: 'floor', drivers: [A, B, C] }, ...o,
});
const person = (r: ReturnType<typeof buildMileageReport>, d: string) => r.people.find(p => p.driver === d)!;

describe('ガソリン代：手作業の算出表（2026年9月）と同じ結果になる', () => {
  const r = buildMileageReport(SEPT, cfg(), '2026-09');

  it('3人とも、移動回数・走行距離・支払額が一致する', () => {
    expect([A, B, C].map(d => {
      const p = person(r, d);
      return [p.count, kmText(p.total), p.yen];
    })).toEqual([[37, '123.2km', 1848], [14, '46.6km', 699], [10, '33.8km', 507]]);
  });

  it('区間ごとの回数も一致する（Aの例）', () => {
    const rows = Object.fromEntries(person(r, A).segments.map(s => [s.seg, s.count]));
    expect(rows).toMatchObject({
      [`${BASE_POINT}→${T}`]: 9, [`${T}→${BASE_POINT}`]: 12,
      [`${BASE_POINT}→${F}`]: 6, [`${F}→${BASE_POINT}`]: 3,
      [`${BASE_POINT}→${N}`]: 1, [`${N}→${BASE_POINT}`]: 1,
      [`${BASE_POINT}→${K}`]: 1, [`${K}→${BASE_POINT}`]: 1,
      [`${F}→${T}`]: 3,
    });
  });

  it('区間の並びは全員でそろえる（だれかが走った区間をすべて、0回の行も出す）', () => {
    const segs = r.people.map(p => p.segments.map(s => s.seg));
    expect(segs[0]).toEqual(segs[1]);
    expect(segs[1]).toEqual(segs[2]);
    expect(person(r, C).segments.find(s => s.seg === `${F}→${T}`)?.count).toBe(0);
    // 拠点→学校、学校→拠点 の順に並ぶ
    expect(segs[0]!.slice(0, 2)).toEqual([`${BASE_POINT}→${T}`, `${T}→${BASE_POINT}`]);
  });

  it('移動明細は日付順に1区間1行', () => {
    const legs = person(r, B).legs;
    expect(legs).toHaveLength(14);
    expect(legs.slice(4, 7).map(l => `${l.date} ${l.seg}`)).toEqual([
      `2026-09-10 ${BASE_POINT}→${T}`, `2026-09-10 ${T}→${F}`, `2026-09-10 ${F}→${BASE_POINT}`]);
  });
});

describe('ガソリン代：対象と端数', () => {
  it('どの拠点から出ても、拠点は1つの代表地点として数える', () => {
    const legs = tripLegs(trip(A, 1, [T], { base: '健康増進センター', dest: '図書館' }));
    expect(legs.map(l => l.seg)).toEqual([`${BASE_POINT}→${T}`, `${T}→${BASE_POINT}`]);
  });
  it('どこにも寄らずに拠点へ戻った運行は、区間が無い', () => {
    expect(tripLegs(trip(A, 1, []))).toEqual([]);
  });
  it('「渡慶次小」と「渡慶次小学校」は同じ学校として距離を引く', () => {
    const r = buildMileageReport([trip(A, 1, ['渡慶次小'])], cfg(), '2026-09');
    expect(person(r, A).total).toBe(68);   // 3.4km × 2
  });
  it('支払う運転者に入っていない人、社用車、運行中、別の月は数えない', () => {
    const r = buildMileageReport([
      trip('運転者Z', 1, [T]),
      trip(A, 2, [T], { vehicle: 'ハイエース' }),
      trip(A, 3, [T], { status: 'running', returnAt: '' }),
      trip(A, 1, [T], { date: '2026-10-01' }),
      trip(A, 4, [T]),
    ], cfg({ vehicles: [{ name: 'ハイエース', regno: '', active: true, company: true }] }), '2026-09');
    expect(r.people.map(p => p.driver)).toEqual([A]);
    expect(person(r, A).count).toBe(2);
  });
  it('距離が未登録の区間は支払額に入れず、未登録として残す', () => {
    const r = buildMileageReport([trip(A, 1, [T, K])], cfg(), '2026-09');
    const p = person(r, A);
    expect(p.missing.map(l => l.seg)).toEqual([`${T}→${K}`]);
    expect(kmText(p.total)).toBe('6.3km');   // 拠点→渡慶次 3.4 ＋ 喜名→拠点 2.9
    expect(p.segments.find(s => s.seg === `${T}→${K}`)?.d).toBeNull();
  });
  it('円未満は設定どおり（切り捨て・四捨五入）', () => {
    expect(yenOf(33, { rate: 15, rounding: 'floor', drivers: [] })).toBe(49);   // 3.3km → 49.5円
    expect(yenOf(33, { rate: 15, rounding: 'round', drivers: [] })).toBe(50);
    expect(yenOf(1232, { rate: 15, rounding: 'floor', drivers: [] })).toBe(1848);
  });
});
