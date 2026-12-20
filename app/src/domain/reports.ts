/** 月次帳票の集計。Apps Script 版で運用・検証してきたロジックをそのまま移植する。
 *  保険会社ひな形の区間分割、待機の扱い、運転者単位の1日通算、保険料区分は
 *  提出物の根拠になるため、挙動を変えないこと。 */
import type { Trip, AlcoholCheck, Config, Finding, Day, Rider } from './types';
import { elapsed, hm, normResult, toMin, isAfter } from './time';

export const BRACKETS = [
  '1時間以内', '1時間超2時間以内', '2時間超3時間以内', '3時間超4時間以内', '4時間超5時間以内',
  '5時間超6時間以内', '6時間超7時間以内', '7時間超8時間以内', '8時間超9時間以内', '9時間超24時間以内',
] as const;

/** 提供時間（分）から保険料の時間区分へ。1時間未満も「1時間以内」に入る */
export function bracketIndex(min: number): number {
  const h = Math.max(1, Math.ceil(min / 60));
  return h <= 9 ? h - 1 : 9;
}

const inMonth = (d: Day, ym: string) => d.slice(0, 7) === ym;
/** 保険会社の様式の「利用者」欄。正式な氏名で書く。
 *  氏名を登録する前の記録は人数しか持っていないので、その場合だけ「児童N名」に落とす。 */
const passengers = (riders: Rider[], n: number) =>
  riders.length ? riders.map(r => r.name).join('、') : n > 0 ? `児童${n}名` : '待機';
export const isOuting = (t: Trip) => t.kind === 'outing';

/** 地点 i を出たときに乗っている児童と人数。i = -1 は拠点を出たとき。
 *  送迎は学校ごとに乗せた児童が積み重なる。おでかけは地点ごとに乗っている児童を記録する */
export function aboard(t: Trip, i: number): { riders: Rider[]; count: number } {
  if (isOuting(t)) {
    if (i < 0) return { riders: t.startRiders ?? [], count: t.startCount ?? 0 };
    const s = t.stops[i]!;
    return { riders: s.riders ?? [], count: s.count };
  }
  let riders: Rider[] = [], count = 0;
  for (let k = 0; k <= i && k < t.stops.length; k++) {
    count += t.stops[k]!.count;
    riders = [...riders, ...(t.stops[k]!.riders ?? [])];
  }
  return { riders, count };
}

/** この運行で乗った児童（同じ子は1回だけ） */
function allRiders(t: Trip): Rider[] {
  const list = isOuting(t)
    ? [...(t.startRiders ?? []), ...t.stops.flatMap(s => s.riders ?? [])]
    : t.stops.flatMap(s => s.riders ?? []);
  const seen = new Set<string>();
  return list.filter(r => !seen.has(r.name) && seen.add(r.name));
}

/** 乗車人数。送迎は学校ごとの人数の合計、おでかけは乗った児童の人数（名前が無ければ最大の人数） */
export const totalCount = (t: Trip) => {
  if (!isOuting(t)) return t.stops.reduce((s, x) => s + x.count, 0);
  const named = allRiders(t).length;
  return named || Math.max(t.startCount ?? 0, ...t.stops.map(s => s.count));
};

export type Segment = {
  driver: string; regno: string; users: string;
  from: string; to: string;
  startDay: Day; startAt: string; endDay: Day; endAt: string;
  duration: string; note: string;
};

export type InsuranceReport = {
  counts: number[];
  segments: Segment[];
  daily: { date: Day; driver: string; total: string; bracket: string }[];
};

/** 保険会社へ毎月通知する輸送記録 */
export function buildInsuranceReport(trips: Trip[], config: Config, ym: string): InsuranceReport {
  const regnoOf = new Map(config.vehicles.map(v => [v.name, v.regno]));
  const target = trips
    .filter(t => t.status === 'done' && inMonth(t.date, ym))
    .sort((a, b) => (a.date + a.departAt < b.date + b.departAt ? -1 : 1));

  const segments: Segment[] = [];
  const dailyMin = new Map<string, number>();

  for (const t of target) {
    const regno = regnoOf.get(t.vehicle) || t.vehicle;
    const key = `${t.driver}|${t.date}`;
    // おでかけ先での滞在は運送時間に入れない（車両は止まっていて、児童は降りている）。
    // 運送時間は出発から帰着までから、行き先での滞在を引いたもの
    const outing = isOuting(t);
    const stay = outing ? t.stops.reduce((m, s) => m + (s.departAt ? elapsed(s.arriveAt, s.departAt) : 0), 0) : 0;
    dailyMin.set(key, (dailyMin.get(key) ?? 0) + Math.max(0, elapsed(t.departAt, t.returnAt) - stay));

    // おでかけは「おでかけ」と分かるようにする。行き先での滞在は運送ではないので行を出さない
    let place = t.base, at = t.departAt;
    t.stops.forEach((s, i) => {
      const on = aboard(t, i - 1);
      // 前の地点 → 学校・行き先（乗っている児童がいなければ回送）
      segments.push({
        driver: t.driver, regno, users: passengers(on.riders, on.count),
        from: place, to: s.school,
        startDay: t.date, startAt: at, endDay: t.date, endAt: s.arriveAt,
        duration: hm(elapsed(at, s.arriveAt)), note: outing ? 'おでかけ' : '',
      });
      // 学校での待機（到着 → 乗車出発）。おでかけ先での滞在は運送時間に入れないので出さない
      if (!outing && s.departAt && s.departAt !== s.arriveAt) {
        segments.push({
          driver: t.driver, regno,
          users: on.count > 0 ? `${passengers(on.riders, on.count)}／待機` : '待機',
          from: s.school, to: s.school,
          startDay: t.date, startAt: s.arriveAt, endDay: t.date, endAt: s.departAt,
          duration: hm(elapsed(s.arriveAt, s.departAt)), note: '学校で待機',
        });
      }
      place = s.school; at = s.departAt || s.arriveAt;
    });
    // 最終区間（最後の地点 → 到着場所）
    const last = aboard(t, t.stops.length - 1);
    segments.push({
      driver: t.driver, regno, users: passengers(last.riders, last.count),
      from: place, to: t.dest,
      startDay: t.date, startAt: at, endDay: t.date, endAt: t.returnAt,
      duration: hm(elapsed(at, t.returnAt)), note: outing ? 'おでかけ' : '',
    });
  }

  const counts = BRACKETS.map(() => 0);
  const daily = [...dailyMin.entries()]
    .map(([k, min]) => {
      const [driver, date] = k.split('|') as [string, Day];
      counts[bracketIndex(min)]!++;
      return { date, driver, total: hm(min), bracket: BRACKETS[bracketIndex(min)]! };
    })
    .sort((a, b) => (a.date + a.driver < b.date + b.driver ? -1 : 1));

  return { counts, segments, daily };
}

export type AlcoholRow = {
  date: Day; driver: string; inspection: string;
  preAt: string; preResult: string; postAt: string; postResult: string;
  note: string; method: string; checker: string;
};

/** 安全運転管理者の記録簿。運転者・1日=1行。最初の運転前と最後の運転後を採る */
export function buildAlcoholReport(checks: AlcoholCheck[], ym: string): AlcoholRow[] {
  const map = new Map<string, AlcoholRow & { notes: string[] }>();
  for (const c of checks.filter(c => inMonth(c.date, ym))) {
    const key = `${c.date}|${c.driver}`;
    let row = map.get(key);
    if (!row) {
      row = { date: c.date, driver: c.driver, inspection: '', preAt: '', preResult: '',
              postAt: '', postResult: '', note: '', method: '', checker: '', notes: [] };
      map.set(key, row);
    }
    if (c.kind === '運転前') {
      if (!row.preAt) { row.preAt = c.at; row.preResult = normResult(c.result); row.inspection = c.inspection; }
    } else {
      row.postAt = c.at; row.postResult = normResult(c.result);   // 最後の運転後を採る
    }
    if (c.note && c.note !== '良好' && !row.notes.includes(c.note)) row.notes.push(c.note);
    if (c.checker) row.checker = c.checker;
    if (c.method) row.method = c.method;
  }
  return [...map.values()]
    .map(({ notes, ...r }) => ({ ...r, note: notes.join('／') || '良好' }))
    .sort((a, b) => (a.date + a.driver < b.date + b.driver ? -1 : 1));
}

/** 内部管理用の運行日報。1運行1行 */
export function buildTripReport(trips: Trip[], ym: string): Trip[] {
  return trips
    .filter(t => t.status === 'done' && inMonth(t.date, ym))
    .sort((a, b) => (a.date + a.departAt < b.date + b.departAt ? -1 : 1));
}

/** 報告書に載せる正式な氏名。氏名を登録する前の記録は空になる */
export function riderNames(t: Trip): string {
  return allRiders(t).map(r => r.name).join('、');
}

/** 画面に出す呼び名。ふだんはこちらを使う */
export function riderAliases(t: Trip): string {
  return allRiders(t).map(r => r.alias).join('・');
}

const whoOf = (riders: Rider[] | undefined, n: number) =>
  riders?.length ? riders.map(r => r.alias).join('・') : `${n}人`;

export function summarize(t: Trip): string {
  if (isOuting(t)) {
    const start = t.startCount ? `（${whoOf(t.startRiders, t.startCount)}）` : '';
    return `おでかけ${start}：` + (t.stops.map(s => `${s.school} ${s.arriveAt}→${s.departAt}`).join(' ／ ') || '立ち寄りなし');
  }
  return t.stops
    .map(s => `${s.school} ${s.arriveAt}→${s.departAt}${s.count ? `（${whoOf(s.riders, s.count)}）` : '（乗車なし）'}`)
    .join(' ／ ');
}
