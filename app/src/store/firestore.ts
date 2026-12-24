/** Firestore のデータ層。MemoryStore とまったく同じ規則で動く。
 *
 *  設計の要点
 *  - 書き込みは待たない。電波が切れていても端末内キャッシュに入り、
 *    画面はすぐ更新される（Firestore の遅延補償）。届いていない件数は
 *    Snapshot.pending で画面に出す。運転手を電波待ちで止めないための作り。
 *  - 順序の規則（運転前チェックが先、乗車人数が先）は手元の最新スナップショットで
 *    判定する。セキュリティルールは「確定済みの帳簿を書き換えさせない」線を守る役で、
 *    業務の順序はこちらが受け持つ。
 *  - 日付が変わったら購読し直す。日をまたいで開きっぱなしでも当日分に切り替わる。
 */
import {
  addDoc, collection, deleteDoc, doc, getDoc, getDocs, onSnapshot, query, serverTimestamp, setDoc,
  updateDoc, where, writeBatch, type QuerySnapshot,
} from 'firebase/firestore';
import type { AlcoholCheck, Config, Incident, Rider, Stop, Trip } from '../domain/types';
import {
  InputError, monthRange, type AlcoholPatch, type IncidentInput, type Snapshot, type StartInput, type Store,
  type TripPatch,
} from './store';
import { hhmm, today } from './clock';
import { SEED_CONFIG } from './memory';
import { DEFAULT_DISTANCES, DEFAULT_MILEAGE, DEFAULT_PLACES } from '../domain/mileage';
import { fbDb } from './firebase';

/** 日付の切り替わりを見に行く間隔 */
const DAY_WATCH_MS = 30_000;

/** 'YYYY-MM-DD' → 20260908。セキュリティルールで「当日の記録か」を判定するために持たせる。
 *  文字列の日付のままだと、ルール側で日付の比較ができない。 */
const ymdOf = (date: string) => Number(date.replace(/-/g, '')) || 0;

type Doc = Record<string, unknown>;

/** Firestore から来た値を型どおりに整える。欠けたフィールドで画面を壊さない */
function toTrip(id: string, d: Doc): Trip {
  const stops = Array.isArray(d.stops) ? (d.stops as Doc[]) : [];
  return {
    id,
    date: String(d.date ?? ''),
    vehicle: String(d.vehicle ?? ''),
    driver: String(d.driver ?? ''),
    base: String(d.base ?? ''),
    departAt: String(d.departAt ?? ''),
    dest: String(d.dest ?? ''),
    returnAt: String(d.returnAt ?? ''),
    stops: stops.map(s => {
      const riders = Array.isArray(s.riders)
        ? (s.riders as Doc[]).map(r => ({
            name: String(r.name ?? ''), alias: String(r.alias ?? r.name ?? '') }))
        : undefined;
      return {
        school: String(s.school ?? ''),
        arriveAt: String(s.arriveAt ?? ''),
        departAt: String(s.departAt ?? ''),
        count: Number(s.count ?? 0),
        ...(riders?.length ? { riders } : {}),
      };
    }),
    mokushi: d.mokushi === true,
    // 以前は codomon（コドモン打刻）という名前だった。運用が変わり
    // 「拠点の担当者への引き渡し」を記録する項目になったので、旧名も読む
    handover: d.handover === true || d.codomon === true,
    note: String(d.note ?? ''),
    status: d.status === 'done' ? 'done' : 'running',
    ...(d.kind === 'outing' ? {
      kind: 'outing' as const,
      startCount: Number(d.startCount ?? 0),
      startRiders: Array.isArray(d.startRiders)
        ? (d.startRiders as Doc[]).map(r => ({ name: String(r.name ?? ''), alias: String(r.alias ?? r.name ?? '') }))
        : [],
    } : {}),
  };
}

function toCheck(id: string, d: Doc): AlcoholCheck {
  return {
    id,
    date: String(d.date ?? ''),
    kind: d.kind === '運転後' ? '運転後' : '運転前',
    driver: String(d.driver ?? ''),
    vehicle: String(d.vehicle ?? ''),
    at: String(d.at ?? ''),
    result: String(d.result ?? ''),
    inspection: String(d.inspection ?? ''),
    note: String(d.note ?? ''),
    checker: String(d.checker ?? ''),
    method: String(d.method ?? ''),
    photo: d.photo === true,
  };
}

function toIncident(id: string, d: Doc, pending = false): Incident {
  const sl = d.slack as Doc | undefined;
  return {
    id,
    date: String(d.date ?? ''),
    startedAt: String(d.startedAt ?? ''),
    startedMs: Number(d.startedMs ?? 0),
    kind: String(d.kind ?? ''),
    via: String(d.via ?? ''),
    driver: String(d.driver ?? ''),
    vehicle: String(d.vehicle ?? ''),
    place: String(d.place ?? ''),
    riders: Array.isArray(d.riders) ? d.riders.map(String) : [],
    note: String(d.note ?? ''),
    status: d.status === 'closed' ? 'closed' : 'open',
    outcome: d.outcome === 'resolved' || d.outcome === 'cancelled' ? d.outcome : '',
    closedAt: String(d.closedAt ?? ''),
    closedMs: Number(d.closedMs ?? 0),
    closedBy: String(d.closedBy ?? ''),
    closedNote: String(d.closedNote ?? ''),
    slack: sl && typeof sl.ok === 'boolean' ? { ok: sl.ok, error: String(sl.error ?? '') } : null,
    pending,
  };
}

/** config/master が未作成でも動くよう、足りない項目は初期値で埋める */
function toConfig(d: Doc | null): Config {
  if (!d) return SEED_CONFIG;
  const list = (v: unknown, fb: string[]) =>
    Array.isArray(v) && v.length ? v.map(String) : fb;
  const vehicles = Array.isArray(d.vehicles) && d.vehicles.length
    ? (d.vehicles as Doc[]).map(v => ({
        name: String(v.name ?? ''), regno: String(v.regno ?? ''), active: v.active !== false,
        company: v.company === true }))
    : SEED_CONFIG.vehicles;
  // ガソリン代：距離が未登録なら、これまでの算出表の距離を初期値にする
  const distances = Array.isArray(d.distances) && d.distances.length
    ? (d.distances as Doc[]).map(x => ({ a: String(x.a ?? ''), b: String(x.b ?? ''), km: Number(x.km ?? 0) }))
        .filter(x => x.a && x.b && x.km > 0)
    : DEFAULT_DISTANCES;
  const m = (d.mileage ?? {}) as Doc;
  const mileage = {
    rate: Number(m.rate) > 0 ? Number(m.rate) : DEFAULT_MILEAGE.rate,
    rounding: m.rounding === 'round' ? 'round' as const : 'floor' as const,
    drivers: Array.isArray(m.drivers) ? m.drivers.map(String) : [],
  };
  const children = Array.isArray(d.children)
    ? (d.children as Doc[]).map(c => ({
        name: String(c.name ?? ''), alias: String(c.alias ?? c.name ?? ''),
        school: String(c.school ?? ''), grade: String(c.grade ?? ''), active: c.active !== false,
        enrolled: c.enrolled !== false }))
    : [];
  const contacts = Array.isArray(d.contacts)
    ? (d.contacts as Doc[]).map(c => ({
        name: String(c.name ?? ''), phone: String(c.phone ?? ''), note: String(c.note ?? '') }))
    : [];
  return {
    drivers: list(d.drivers, SEED_CONFIG.drivers),
    vehicles, children, contacts, distances, mileage,
    bases: list(d.bases, SEED_CONFIG.bases),
    inspectors: list(d.inspectors, SEED_CONFIG.inspectors),
    schools: list(d.schools, SEED_CONFIG.schools),
    places: list(d.places, DEFAULT_PLACES),
  };
}

const pendingIn = (s: QuerySnapshot | null) =>
  s ? s.docs.filter(d => d.metadata.hasPendingWrites).length : 0;

export class FirestoreStore implements Store {
  private db = fbDb();
  private config: Config = SEED_CONFIG;
  /** config/master がまだ無いあいだは、仮の名前で動いている */
  private configured = false;
  private trips: Trip[] = [];
  private checks: AlcoholCheck[] = [];
  private incidents: Incident[] = [];
  private tripSnap: QuerySnapshot | null = null;
  private checkSnap: QuerySnapshot | null = null;
  private day = today();
  private listeners = new Set<(s: Snapshot) => void>();
  private offDay: Array<() => void> = [];
  private offAll: Array<() => void> = [];
  private timer: ReturnType<typeof setInterval> | null = null;

  /**
   * @param uid   ログイン中の利用者。記録した人として残し、ルールの判定にも使う
   * @param onError 届かなかった書き込みの通知先（画面のトーストなど）
   */
  constructor(private uid: string, private onError: (msg: string) => void = () => {}) {}

  subscribe(fn: (s: Snapshot) => void) {
    this.listeners.add(fn);
    if (this.listeners.size === 1) this.start();
    fn(this.snapshot());
    return () => {
      this.listeners.delete(fn);
      if (this.listeners.size === 0) this.stop();
    };
  }

  private start() {
    this.offAll.push(onSnapshot(doc(this.db, 'config', 'master'),
      s => {
        this.configured = s.exists();
        this.config = toConfig(s.exists() ? (s.data() as Doc) : null);
        this.emit();
      },
      e => this.onError(`設定を読み込めませんでした（${e.code}）`)));
    // 開いている緊急対応。日付に関係なく、閉じられるまで出し続ける
    this.offAll.push(onSnapshot(query(collection(this.db, 'incidents'), where('status', '==', 'open')),
      { includeMetadataChanges: true },
      s => {
        this.incidents = s.docs.map(x => toIncident(x.id, x.data() as Doc, x.metadata.hasPendingWrites));
        this.emit();
      },
      e => this.onError(`緊急対応の状態を読み込めませんでした（${e.code}）`)));
    this.watchDay();
    this.timer = setInterval(() => {
      if (today() !== this.day) { this.day = today(); this.watchDay(); }
    }, DAY_WATCH_MS);
  }

  private stop() {
    [...this.offAll, ...this.offDay].forEach(off => off());
    this.offAll = []; this.offDay = [];
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
  }

  /** 当日分だけを購読する。読み込む量を当日に絞ることで、無料枠でも回る */
  private watchDay() {
    this.offDay.forEach(off => off());
    this.trips = []; this.checks = [];
    this.tripSnap = null; this.checkSnap = null;
    const d = this.day;
    // includeMetadataChanges を付けないと、サーバへ届いた瞬間（中身は変わらず
    // 「未送信」の印だけが外れるとき）に通知が来ない。付けないと画面が
    // 「未送信 N件」のまま張り付く。
    const opts = { includeMetadataChanges: true };
    this.offDay = [
      onSnapshot(query(collection(this.db, 'trips'), where('date', '==', d)), opts,
        s => { this.tripSnap = s; this.trips = s.docs.map(x => toTrip(x.id, x.data() as Doc)); this.emit(); },
        e => this.onError(`運行記録を読み込めませんでした（${e.code}）`)),
      onSnapshot(query(collection(this.db, 'alcohol'), where('date', '==', d)), opts,
        s => { this.checkSnap = s; this.checks = s.docs.map(x => toCheck(x.id, x.data() as Doc)); this.emit(); },
        e => this.onError(`アルコールチェックを読み込めませんでした（${e.code}）`)),
    ];
    this.emit();
  }

  private snapshot(): Snapshot {
    return {
      config: this.config,
      today: this.day,
      trips: [...this.trips].sort((a, b) => a.departAt.localeCompare(b.departAt)),
      checks: [...this.checks].sort((a, b) => a.at.localeCompare(b.at)),
      pending: pendingIn(this.tripSnap) + pendingIn(this.checkSnap),
      configured: this.configured,
      incident: [...this.incidents].sort((a, b) => a.startedMs - b.startedMs)[0] ?? null,
    };
  }
  private emit() { const s = this.snapshot(); this.listeners.forEach(fn => fn(s)); }

  /** 送信は待たない。オフラインでも端末内に入り、電波が戻れば自動で届く */
  private send(p: Promise<unknown>) {
    p.catch((e: { code?: string; message?: string }) => {
      this.onError(e.code === 'permission-denied'
        ? 'この記録を保存する権限がありません。管理者に連絡してください。'
        : `保存できませんでした（${e.code ?? e.message ?? '原因不明'}）`);
    });
  }

  private trip(id: string): Trip {
    const t = this.trips.find(x => x.id === id);
    if (!t) throw new InputError('運行が見つかりません。画面をリセットしてください。');
    return t;
  }
  private openStop(t: Trip): Stop | undefined {
    const last = t.stops[t.stops.length - 1];
    return last && !last.departAt ? last : undefined;
  }

  async startTrip({ vehicle, driver, base, outing }: StartInput) {
    const d = this.day;
    if (this.trips.some(t => t.vehicle === vehicle && t.status === 'running'))
      throw new InputError(`${vehicle} はすでに運行中です。`);
    if (!this.checks.some(c => c.kind === '運転前' && c.driver === driver))
      throw new InputError('先に運転前のアルコールチェックを記録してください。');
    const at = hhmm();
    const id = `${d.replace(/-/g, '')}-${vehicle}-${at.replace(':', '')}`;
    this.send(setDoc(doc(this.db, 'trips', id), {
      date: d, ymd: ymdOf(d), vehicle, driver, base, departAt: at,
      dest: '読谷村文化センター', returnAt: '', stops: [],
      mokushi: false, handover: false, note: '', status: 'running', createdBy: this.uid,
      // Firestore は undefined を書けないので、おでかけのときだけ項目を足す
      ...(outing ? { kind: 'outing', startRiders: outing.riders, startCount: outing.riders.length || outing.count } : {}),
    }));
  }

  async arriveSchool(tripId: string, school: string) {
    const t = this.trip(tripId);
    if (this.openStop(t)) throw new InputError('先に乗車人数を記録してください。');
    const stops = [...t.stops, { school, arriveAt: hhmm(), departAt: '', count: 0 }];
    this.send(updateDoc(doc(this.db, 'trips', tripId), { stops }));
  }

  async departSchool(tripId: string, riders: Rider[], count?: number) {
    const t = this.trip(tripId);
    if (!this.openStop(t)) throw new InputError('到着した学校がありません。');
    const stops = t.stops.map((s, i) => i === t.stops.length - 1
      ? { ...s, departAt: hhmm(),
          count: riders.length || Math.max(0, Math.min(20, Math.round(count ?? 0))),
          riders }
      : s);
    this.send(updateDoc(doc(this.db, 'trips', tripId), { stops }));
  }

  async finishTrip(tripId: string, input: { dest: string; mokushi: boolean; handover: boolean; note: string }) {
    const t = this.trip(tripId);
    if (this.openStop(t)) throw new InputError('学校での乗車人数が未記録です。先に記録してください。');
    this.send(updateDoc(doc(this.db, 'trips', tripId), { ...input, returnAt: hhmm(), status: 'done' }));
  }

  async undoLast(tripId: string) {
    const t = this.trip(tripId);
    if (this.openStop(t)) {
      this.send(updateDoc(doc(this.db, 'trips', tripId), { stops: t.stops.slice(0, -1) }));
    } else if (t.stops.length) {
      const stops = t.stops.map((s, i) =>
        i === t.stops.length - 1 ? { ...s, departAt: '', count: 0 } : s);
      this.send(updateDoc(doc(this.db, 'trips', tripId), { stops }));
    } else {
      this.send(deleteDoc(doc(this.db, 'trips', tripId)));
    }
  }

  async cancelTrip(tripId: string) {
    this.send(deleteDoc(doc(this.db, 'trips', tripId)));
  }

  // --- 管理者の是正操作 ---
  // 当日分の購読には無い記録（過去の月）も直せるよう、手元の一覧は参照しない。
  // 対象が無ければ Firestore 側で失敗し、onError で理由が出る。

  async editTrip(tripId: string, patch: TripPatch) {
    this.send(updateDoc(doc(this.db, 'trips', tripId), { ...patch }));
  }

  async addAlcohol({ photoData, ...input }: Omit<AlcoholCheck, 'id'> & { photoData?: string }) {
    this.withPhoto(addDoc(collection(this.db, 'alcohol'),
      { ...input, ymd: ymdOf(input.date), photo: !!photoData, createdBy: this.uid }), photoData, input.date);
  }

  /** 写真は別の文書に置く。一覧を開くたびに画像まで読み込まないため */
  private withPhoto(p: Promise<{ id: string }>, photo: string | undefined, date: string) {
    this.send(photo
      ? p.then(ref => setDoc(doc(this.db, 'alcoholPhotos', ref.id),
          { data: photo, ymd: ymdOf(date), createdBy: this.uid }))
      : p);
  }

  async loadPhoto(checkId: string) {
    const snap = await getDoc(doc(this.db, 'alcoholPhotos', checkId));
    const data = snap.exists() ? (snap.data() as Doc).data : null;
    return typeof data === 'string' ? data : null;
  }

  async editAlcohol(id: string, patch: AlcoholPatch) {
    this.send(updateDoc(doc(this.db, 'alcohol', id), { ...patch }));
  }

  async deleteAlcohol(id: string) {
    this.send(deleteDoc(doc(this.db, 'alcohol', id)));
  }

  async saveConfig(config: Config) {
    this.send(setDoc(doc(this.db, 'config', 'master'), { ...config }));
  }

  // --- 緊急対応 ---

  /** 緊急対応の本体（incidents）と、ログインしていなくても読める合図（public/alert）を
   *  一緒に書く。合図には個人情報を入れない（虎の巻の画面はログイン無しでこれを読む）。 */
  async raiseIncident(input: IncidentInput) {
    if (this.incidents.length)
      throw new InputError('すでに緊急対応中です。先に「解決」か「取り消し」をしてください。');
    const d = this.day, at = hhmm(), ms = Date.now();
    const id = `${d.replace(/-/g, '')}-${at.replace(':', '')}-${Math.random().toString(36).slice(2, 6)}`;
    const b = writeBatch(this.db);
    b.set(doc(this.db, 'incidents', id), {
      ...input, date: d, ymd: ymdOf(d), startedAt: at, startedMs: ms,
      status: 'open', outcome: '', closedAt: '', closedMs: 0, closedBy: '', closedNote: '',
      createdBy: this.uid,
    });
    b.set(doc(this.db, 'public', 'alert'), {
      active: true, since: serverTimestamp(), sinceMs: ms, sinceHm: at, incidentId: id,
      // 種別は個人情報ではないので、虎の巻の帯にも出す
      kind: input.kind,
      updatedAt: serverTimestamp(),
    });
    this.send(b.commit());
  }

  async closeIncident(id: string, outcome: 'resolved' | 'cancelled', input: { by: string; note: string }) {
    if (!this.incidents.some(i => i.id === id))
      throw new InputError('その緊急対応はすでに閉じられています。');
    const b = writeBatch(this.db);
    b.update(doc(this.db, 'incidents', id), {
      status: 'closed', outcome, closedAt: hhmm(), closedMs: Date.now(),
      closedBy: input.by, closedNote: input.note,
    });
    b.set(doc(this.db, 'public', 'alert'), {
      active: false, incidentId: id, updatedAt: serverTimestamp(),
    });
    this.send(b.commit());
  }

  /** 月次帳票用。当日分の購読とは別に、その月だけを1回読む */
  async loadMonth(ym: string) {
    const { from, to } = monthRange(ym);
    const span = (name: string) => query(collection(this.db, name),
      where('date', '>=', from), where('date', '<=', to));
    const [t, a] = await Promise.all([getDocs(span('trips')), getDocs(span('alcohol'))]);
    return {
      trips: t.docs.map(x => toTrip(x.id, x.data() as Doc)),
      checks: a.docs.map(x => toCheck(x.id, x.data() as Doc)),
    };
  }

  async recordAlcohol({ photoData, ...input }: Omit<AlcoholCheck, 'id' | 'date' | 'at'> & { photoData?: string }) {
    if (input.kind === '運転後' &&
        !this.checks.some(c => c.kind === '運転前' && c.driver === input.driver))
      throw new InputError('先に運転前のアルコールチェックを記録してください。');
    this.withPhoto(addDoc(collection(this.db, 'alcohol'),
      { ...input, date: this.day, ymd: ymdOf(this.day), at: hhmm(),
        photo: !!photoData, createdBy: this.uid }), photoData, this.day);
  }

  async undoAlcohol(kind: AlcoholCheck['kind'], driver: string) {
    const c = this.checks.filter(x => x.kind === kind && x.driver === driver).slice(-1)[0];
    if (!c) return;
    this.send(deleteDoc(doc(this.db, 'alcohol', c.id)));
  }
}
