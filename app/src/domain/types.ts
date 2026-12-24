/** 送迎記録アプリのデータモデル。
 *  Apps Script 版では運行中の状態を「進行中」シートに状態JSONとして持っていたが、
 *  ここでは運行そのものに status を持たせ、運行中と確定済みを同じ形で扱う。
 *  これにより「運行中の記録だけ手で直せない」という問題が構造的に消える。 */

/** 'HH:MM'。未記録は '' */
export type Time = string;
/** 'YYYY-MM-DD' */
export type Day = string;

/** 乗せた児童。記録そのものに氏名を持たせる（マスタを引かずに読めるようにする）。
 *  月次で提出したあとにマスタを直しても、過去の記録が変わらないため。 */
export type Rider = {
  /** 報告書に載せる正式な氏名 */
  name: string;
  /** ふだん画面に出す呼び名 */
  alias: string;
};

/** 立ち寄り。送迎では学校、おでかけでは行き先（座喜味城など）。
 *  riders / count の意味は運行の種類で変わる：
 *    送迎   … その学校で「新たに乗せた」児童（乗っている児童は増えていくだけ）
 *    おでかけ … その行き先を出るときに「乗っている」児童（行き先では全員が降りる） */
export type Stop = {
  school: string;
  arriveAt: Time;
  departAt: Time;   // 乗車出発。まだなら ''
  count: number;    // riders の人数。氏名を登録する前の記録は人数だけを持つ
  riders?: Rider[];
};

export type Trip = {
  id: string;
  date: Day;
  vehicle: string;
  driver: string;
  base: string;
  departAt: Time;
  dest: string;
  returnAt: Time;   // 運行中は ''
  stops: Stop[];
  mokushi: boolean; // 車内目視（置き去り防止）
  handover: boolean;
  note: string;
  status: 'running' | 'done';
  /** 運行の種類。無ければ学校からの送迎（学校で乗せて拠点へ戻る）。
   *  'outing' は拠点からのおでかけ（拠点で乗せて行き先へ行き、降りて過ごし、また乗せて戻る） */
  kind?: 'outing';
  /** おでかけで、拠点を出たときに乗っていた児童と人数。送迎では使わない */
  startRiders?: Rider[];
  startCount?: number;
};

export type AlcoholKind = '運転前' | '運転後';

export type AlcoholCheck = {
  id: string;
  date: Day;
  kind: AlcoholKind;
  driver: string;
  vehicle: string;
  at: Time;
  result: string;     // '0.00' または '検出'
  inspection: string; // 日常点検 '良' | '否'。運転後は ''
  note: string;
  checker: string;
  method: string;     // 対面 / 写真送付 / 電話 / ビデオ
  /** 検知器の表示を撮った写真があるか。画像は alcoholPhotos/{id} に別置き
   *  （一覧を開くたびに画像まで読み込まないようにするため） */
  photo?: boolean;
};

export type Vehicle = {
  name: string; regno: string; active: boolean;
  /** 社用車。ガソリン代（距離に応じた支払い）の対象にしない */
  company?: boolean;
};

/** 2地点間の片道の距離（km）。向きは問わない（a→b も b→a も同じ距離）。
 *  地点は学校名か「拠点」。拠点はすべて1つの代表地点として扱う。 */
export type Distance = { a: string; b: string; km: number };

/** ガソリン代（距離に応じた支払い）の決め方 */
export type MileageSettings = {
  /** 1km あたりの単価（円） */
  rate: number;
  /** 円未満の扱い */
  rounding: 'floor' | 'round';
  /** 支払う運転者（自家用車で送迎している人） */
  drivers: string[];
};

/** 送迎する児童。氏名はこのリポジトリに置かず、管理画面の「設定」から
 *  登録して Firestore（config/master）に保存する。 */
export type Child = {
  /** 報告書に載せる正式な氏名 */
  name: string;
  /** ふだん画面に出す呼び名 */
  alias: string;
  /** どの学校で乗るか。学校ボタンから絞り込むのに使う */
  school: string;
  grade: string;
  /** 学校からの送迎で、その学校の候補に出す。保護者が送り迎えする子は外す */
  active: boolean;
  /** 在籍している（おでかけ・緊急の候補に出す）。退所した子だけ false にする。持たない記録は在籍とみなす */
  enrolled?: boolean;
};

/** 在籍している児童。おでかけや緊急では、学校からの送迎を使わない子も対象になる */
export const enrolledKids = (c: { children: Child[] }) => c.children.filter(k => k.enrolled !== false);
/** 学校からの送迎を使う児童 */
export const pickupKids = (c: { children: Child[] }) => enrolledKids(c).filter(k => k.active);

/** 緊急時の連絡先。上から順に優先。実名と電話番号はこのリポジトリに置かず、
 *  管理画面の「設定」から登録して Firestore（config/master）に保存する。 */
export type Contact = { name: string; phone: string; note: string };

export type Config = {
  drivers: string[];
  vehicles: Vehicle[];
  children: Child[];
  bases: string[];
  inspectors: string[];
  schools: string[];
  /** 拠点からのおでかけ先（座喜味城・残波岬など）。運転手アプリで行き先として選べる */
  places: string[];
  contacts: Contact[];
  /** ガソリン代のための区間距離（片道） */
  distances: Distance[];
  mileage: MileageSettings;
};

/** 緊急対応（こどもの所在が分からない、など）。開始から解決までを1件として残す。
 *  開いている間は、送迎記録・虎の巻のすべての画面の先頭に赤い帯が出る。 */
export type Incident = {
  id: string;
  date: Day;
  /** 開始時刻。表示は 'HH:MM'、経過時間の計算はエポックms で行う */
  startedAt: Time;
  startedMs: number;
  /** 何が起きたか（INCIDENT_KINDS の id）。種別を持つ前の記録は '' */
  kind: string;
  /** どこから出したか（'送迎記録' | '管理画面' | '虎の巻'）。持たない古い記録は '' */
  via: string;
  /** 誰が・どの車で・どこで。管理画面から出したときは運転者が '管理者' になる */
  driver: string;
  vehicle: string;
  place: string;
  /** 対象の児童の呼び名（任意）。所在不明なら「来ていない」児童、ケガなら「ケガをした」児童 */
  riders: string[];
  note: string;
  status: 'open' | 'closed';
  /** 閉じ方。解決したのか、誤報として取り消したのか */
  outcome: '' | 'resolved' | 'cancelled';
  closedAt: Time;
  closedMs: number;
  closedBy: string;
  closedNote: string;
  /** Slack への一報の結果。サーバー（Cloud Functions）が書き戻す。まだなら null */
  slack: { ok: boolean; error: string } | null;
  /** この端末から送ったが、まだサーバーに届いていない */
  pending: boolean;
};

export type Severity = '要確認' | '確認推奨';

/** 指摘をどこで直すか。画面の「直す」ボタンの行き先になる */
export type FixTarget =
  | { kind: 'trip'; id: string }
  | { kind: 'alcohol'; id: string }
  | { kind: 'config' };

export type Finding = {
  severity: Severity;
  /** 該当する運行。運行に紐づかない指摘は '' */
  tripId: string;
  fix: FixTarget;
  date: Day;
  subject: string;
  what: string;
  how: string;
};

/** 緊急の種別。何が起きたかで、最初にかける電話と Slack の見出しが変わる。
 *  dial は社内の連絡先より先に案内する公的な番号（命に関わるとき・事故のとき）。 */
export const INCIDENT_KINDS = [
  { id: '所在不明', icon: '🔍', kids: '来ていない・所在が分からない児童',
    placeholder: '例：下校時刻を20分過ぎても来ない／拠点で姿が見えない', hint: '', dial: [] as string[] },
  { id: 'ケガ', icon: '🩹', kids: 'ケガをした児童',
    placeholder: '例：転んで膝を切った・遊具から落ちた',
    hint: '意識がない・呼吸がおかしい・出血が止まらないなど、命に関わりそうなときは迷わず 119 を最優先に。',
    dial: ['119'] },
  { id: '体調不良', icon: '🤒', kids: '具合が悪い児童',
    placeholder: '例：吐いた・熱っぽい・ぐったりしている',
    hint: '意識がない・呼吸がおかしい・けいれんが止まらないなど、命に関わりそうなときは迷わず 119 を最優先に。',
    dial: ['119'] },
  // 送迎中の事故だけでなく、歩いていて車と接触した、なども含む
  { id: '交通事故', icon: '🚗', kids: '関係する児童',
    placeholder: '例：交差点で接触。けが人なし',
    hint: 'まず安全の確保と、けが人の救護を。警察（110）にも連絡を。'
      + '車を運転していた場合、警察への報告は運転者の義務です（道路交通法第72条）。',
    dial: ['119', '110'] },
  { id: 'その他', icon: '⚠️', kids: '対象の児童', placeholder: '何が起きたかを短く', hint: '', dial: [] },
] as const;

export const kindOf = (id: string) => INCIDENT_KINDS.find(k => k.id === id);
