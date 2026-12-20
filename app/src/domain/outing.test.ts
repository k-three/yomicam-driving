import { describe, expect, it } from 'vitest';
import type { Config, Trip } from './types';
import { aboard, buildInsuranceReport, riderNames, summarize, totalCount } from './reports';
import { buildBoard } from './status';
import { tripSpans } from './timeline';
import { buildReview } from './review';
import { buildMileageReport } from './mileage';
import { CONFIG } from './fixtures';

/** 拠点からのおでかけ：拠点で乗せて行き先へ行き、降りて過ごし、また乗せて戻る。
 *  児童の氏名は仮名 */
const SORA = { name: '山田そら', alias: 'そら' }, RION = { name: '田中りおん', alias: 'りおん' };
const outing = (o: Partial<Trip> = {}): Trip => ({
  id: 'o1', date: '2026-12-18', vehicle: 'ハイエース', driver: '運転者A',
  base: '読谷村文化センター', departAt: '10:00', dest: '読谷村文化センター', returnAt: '12:30',
  kind: 'outing', startRiders: [SORA, RION], startCount: 2,
  stops: [{ school: '座喜味城', arriveAt: '10:15', departAt: '12:10', count: 2, riders: [SORA, RION] }],
  mokushi: true, handover: true, note: '', status: 'done', ...o,
});
const cfg: Config = { ...CONFIG, vehicles: [{ name: 'ハイエース', regno: '沖縄300あ12-34', active: true }] };

describe('おでかけ：乗っている児童', () => {
  it('拠点を出るときに乗せた児童が、行き先までの区間に乗っている', () => {
    expect(aboard(outing(), -1).riders.map(r => r.alias)).toEqual(['そら', 'りおん']);
  });
  it('行き先を出るときは、そのとき乗せた児童に入れ替わる（増えていかない）', () => {
    const t = outing({ stops: [{ school: '座喜味城', arriveAt: '10:15', departAt: '12:10', count: 1, riders: [SORA] }] });
    expect(aboard(t, 0)).toEqual({ riders: [SORA], count: 1 });
  });
  it('乗車人数は乗った児童の人数（同じ子を2回数えない）', () => {
    expect(totalCount(outing())).toBe(2);
    expect(riderNames(outing())).toBe('山田そら、田中りおん');
  });
  it('氏名が無い記録は、いちばん多いときの人数', () => {
    expect(totalCount(outing({ startRiders: [], startCount: 3,
      stops: [{ school: '残波岬', arriveAt: '10:20', departAt: '11:00', count: 2 }] }))).toBe(3);
  });
  it('運行日報の経由は「おでかけ」と分かる', () => {
    expect(summarize(outing())).toBe('おでかけ（そら・りおん）：座喜味城 10:15→12:10');
  });
});

describe('おでかけ：輸送記録（保険会社向け）', () => {
  const r = buildInsuranceReport([outing()], cfg, '2026-12');

  it('行きと帰りの2行（乗っている児童の氏名）。行き先での滞在は運送ではないので行を出さない', () => {
    expect(r.segments.map(s => [s.from, s.to, s.users, s.startAt, s.endAt, s.note])).toEqual([
      ['読谷村文化センター', '座喜味城', '山田そら、田中りおん', '10:00', '10:15', 'おでかけ'],
      ['座喜味城', '読谷村文化センター', '山田そら、田中りおん', '12:10', '12:30', 'おでかけ'],
    ]);
  });
  it('自動車登録番号が入る', () => {
    expect(r.segments[0]!.regno).toBe('沖縄300あ12-34');
  });
  it('1日の運送時間に、行き先での滞在は入れない（行き15分＋帰り20分＝35分）', () => {
    expect(r.daily).toEqual([{ date: '2026-12-18', driver: '運転者A', total: '0時間35分', bracket: '1時間以内' }]);
  });
  it('行き先を2か所まわったときも、それぞれの滞在を引く', () => {
    const two = outing({ returnAt: '13:00', stops: [
      { school: '座喜味城', arriveAt: '10:15', departAt: '11:00', count: 2, riders: [SORA, RION] },
      { school: '残波岬', arriveAt: '11:20', departAt: '12:40', count: 2, riders: [SORA, RION] }] });
    // 行き15分＋移動20分＋帰り20分＝55分（滞在45分と80分は入れない）
    expect(buildInsuranceReport([two], cfg, '2026-12').daily[0]!.total).toBe('0時間55分');
  });
  it('同じ日の送迎とおでかけは、運転者ごとに合わせて数える（送迎は学校での待機も含む）', () => {
    const school: Trip = { ...outing(), id: 's2', kind: undefined, startRiders: undefined, startCount: undefined,
      stops: [{ school: '渡慶次小学校', arriveAt: '13:15', departAt: '13:30', count: 1, riders: [SORA] }],
      departAt: '13:00', returnAt: '13:50' };
    expect(buildInsuranceReport([outing(), school], cfg, '2026-12').daily[0]!.total).toBe('1時間25分');   // 35分＋50分
  });
  it('学校からの送迎の輸送記録は、これまでと変わらない', () => {
    const school: Trip = { ...outing(), id: 's1', kind: undefined, startRiders: undefined, startCount: undefined,
      stops: [{ school: '渡慶次小学校', arriveAt: '13:15', departAt: '13:30', count: 1, riders: [SORA] }],
      departAt: '13:00', returnAt: '13:50' };
    const s = buildInsuranceReport([school], cfg, '2026-12').segments;
    expect(s.map(x => [x.users, x.note])).toEqual([['待機', ''], ['待機', '学校で待機'], ['山田そら', '']]);
  });
});

describe('おでかけ：運行状況と時系列', () => {
  it('行き先にいる間は「滞在中」で、乗っている児童は0人。長くいても警告しない', () => {
    const t = outing({ status: 'running', returnAt: '',
      stops: [{ school: '座喜味城', arriveAt: '10:15', departAt: '', count: 0 }] });
    const b = buildBoard([t], [{ id: 'c', date: t.date, kind: '運転前', driver: '運転者A', vehicle: 'ハイエース',
      at: '09:50', result: '0.00', inspection: '良', note: '', checker: '', method: '対面' }], '11:40',
      { stayMin: 30, tripMin: 120, outingMin: 360 });
    expect(b.running[0]!.place).toContain('座喜味城（10:15 到着・滞在85分）');
    expect(b.running[0]!.onboard).toBe(0);
    expect(b.running[0]!.worries).toEqual([]);
  });
  it('本日の動きに「おでかけに出発（そら・りおん）」「おでかけ先に到着」が出る', () => {
    const b = buildBoard([outing()], [], '13:00', { stayMin: 30, tripMin: 120 });
    const what = b.events.map(e => e.what);
    expect(what).toContain('おでかけに出発（そら・りおん）');
    expect(what).toContain('おでかけ先に到着');
    expect(what).toContain('そら・りおん を乗せて出発');
  });
  it('時系列：行きと帰りは乗車、行き先は滞在', () => {
    const spans = tripSpans(outing(), '13:00');
    expect(spans.map(s => s.kind)).toEqual(['onboard', 'wait', 'onboard']);
    expect(spans[1]!.detail).toContain('座喜味城で滞在（児童は降車）');
  });
});

describe('おでかけ：要確認とガソリン代', () => {
  it('行き先での滞在が長くても「押し忘れ」とは言わない。2時間半の運行も長すぎとはしない', () => {
    const f = buildReview([outing()], [], cfg, '2026-12').filter(x => x.tripId === 'o1').map(x => x.what);
    expect(f.some(w => w.includes('待機が'))).toBe(false);
    expect(f.some(w => w.includes('極端に長い'))).toBe(false);
  });
  it('ガソリン代：拠点 → 行き先 → 拠点 を、設定の距離で数える。距離が無ければ未登録として出す', () => {
    const base = { ...cfg, mileage: { rate: 15, rounding: 'floor' as const, drivers: ['運転者A'] } };
    const none = buildMileageReport([outing()], base, '2026-12').people[0]!;
    expect(none.missing.map(l => l.seg)).toEqual(['拠点→座喜味城', '座喜味城→拠点']);
    const withKm = buildMileageReport([outing()], { ...base,
      distances: [...base.distances, { a: '拠点', b: '座喜味城', km: 3.7 }] }, '2026-12').people[0]!;
    expect([withKm.total, withKm.yen]).toEqual([74, 111]);   // 7.4km × 15円
  });
});
