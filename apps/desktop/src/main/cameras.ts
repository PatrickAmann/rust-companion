// Kameras des aktiven Servers (RCP-0036, Protokoll RCP-0040): Liste des Nutzers, höchstens ein Abo zur Zeit
// (`cameraSubscribe`, Broadcast `cameraRays`, `cameraUnsubscribe`), Bild aus den Strahlen (`camera-rays.ts`),
// Schwenken. Ohne Electron testbar; die Fenster heißen hier nur `viewer` (eine Kennung je Fenster).
//
// Ablauf des Abos nach `camera.js` von rustplus.js (MIT, siehe `camera-rays.ts`): abonnieren, alle 10 s erneuern,
// abbestellen. Kamera-Protokoll Version 1 (Rust-Server ab Build 27096015) nach RustPlusApi (MIT, siehe
// `camera-rays.ts`): `version: 1` im Abo, gewährte Version in der Antwort, bekannte Baum-Zellen zurückmelden.
// Die App meldet nie eine gedrückte Taste (`buttons` ist immer 0): der Zoom einer Kamera läuft bei Rust+ über
// dieselbe Taste wie der Schuss eines Geschützes und entfällt deshalb ganz.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Log } from '@rust-companion/core/log.js';
import { printable } from '@rust-companion/core/rustplus/ports.js';
import type { ServerLink } from '@rust-companion/core/servers.js';
import type { ActionResult, CameraImage, CameraLive, CamerasState } from '../shared/api.js';
import { CAMERA_VIEW_MODES, paintClear, RAY_BYTES, type CameraViewMode } from '../shared/camera-paint.js';
import { applyRays, createRayImage, isComplete, shrink, validSize, type RayImage } from './camera-rays.js';
import type { LinkState } from './link.js';
import type { Store } from './settings.js';

export const CAMERA_ID_MAX = 32;
export const CAMERA_NAME_MAX = 50;
/** Höchstzahl an Kameras je Server */
export const CAMERA_LIMIT = 24;
/** Das Abo wird in diesem Abstand erneuert (wie rustplus.js), sonst lässt der Server es auslaufen */
export const RENEW_MS = 10_000;
/** Nach einem abgelehnten Abo wird frühestens nach dieser Zeit erneut gefragt */
export const RETRY_MS = 10_000;
/** Fragt das Fenster so lange nicht nach dem Bild, gilt die Ansicht als zu (Fenster verdeckt, abgestürzt, neu geladen) */
export const VIEW_TIMEOUT_MS = 3_000;
/** Ohne neues Bild in dieser Zeit: „kein Signal“ */
export const STALL_MS = 5_000;
/** Mindestabstand zweier `cameraInput` (höchstens 5 je Sekunde) */
export const INPUT_MS = 200;
/** Größte Mausbewegung je `cameraInput` */
export const DELTA_MAX = 30;
/** Größerer `rayData` wird verworfen (ein ganzer Abtastkreis des größten Bildes braucht unverdichtet rund 330 kB) */
export const RAYS_MAX_BYTES = 524_288;
/** Kamera-Protokoll, das die App spricht (`AppCameraSubscribe.version`): Strahlen und Bäume, ohne Objekte im Bild */
export const CAMERA_VERSION = 1;
/** Nach so vielen unlesbaren Broadcasts in Folge sagt die Live-Ansicht es */
export const BAD_RAYS_SHOWN = 5;
/**
 * Höchstens so viele Baum-Zellen je Verbindung merkt sich die App. Eine Kamera sieht laut Quelle höchstens 11 × 11
 * Zellen (100 m Kante, 500 m weit); die Zellen kommen vom Server, die Grenze hält die Liste und damit jedes Abo
 * klein (höchstens rund 10 kB; die Quelle merkt sich 4096).
 */
export const TREE_CELLS_MAX = 1000;
/** `cameraSubscribe` (Abo und Erneuern): höchstens so viele kurz nacheinander, danach eines je Sekunde */
export const SUBSCRIBE_BURST = 3;
export const SUBSCRIBE_REFILL_MS = 1_000;
/** Nach einem Wechsel der Kamera zählen Broadcasts so lange nicht (sie können noch von der alten stammen) */
export const SWITCH_QUIET_MS = 400;
/** Als Wechsel gilt ein Abo, dem höchstens so lange vorher ein anderes vorausging */
const SWITCH_RECENT_MS = 2_000;
/** Vorschaubilder sind höchstens so groß (Bildpunkte) */
const THUMB_PIXELS = 320 * 180;
/** Solange eine Kamera läuft, wird ihr Vorschaubild in diesem Abstand aufgefrischt */
const THUMB_MS = 60_000;
const THUMB_FILE_MAX = 16 + THUMB_PIXELS * 4;
const LIST_KEY = 'desktopCameras';
/** Gewählte Darstellung des Kamerabilds (RCP-0049): `klar` oder `original` */
const VIEW_KEY = 'desktopCameraView';

/** `AppCameraInfo.controlFlags` (Namen wie in rustplus.js) */
export const CONTROL = { movement: 1, mouse: 2, sprintAndDuck: 4, fire: 8, reload: 16, crosshair: 32 } as const;

/** Kennung einer Kamera: Buchstaben, Ziffern, `_`, `-`, `.`; 1 bis 32 Zeichen */
export const isCameraId = (v: unknown): v is string =>
  typeof v === 'string' && v.length <= CAMERA_ID_MAX && /^[A-Za-z0-9_.-]+$/.test(v);

/**
 * Positivliste fürs Schwenken, exakte Werte von `controlFlags`: „Maus“ allein (2) und „Maus + Feuern“ (10). 10 meldet
 * laut RustPlusApi eine echte PTZ-Kamera (dort am Server beobachtet; das Feuern-Bit ist ihr Zoom, den die App nicht
 * anbietet). Dort ebenso beobachtet und deshalb nicht in der Liste: Geschütz 58, Drohne 7 bzw. 15, feste Kamera 0.
 */
export const PAN_FLAGS: readonly number[] = [CONTROL.mouse, CONTROL.mouse | CONTROL.fire];

/**
 * Was die App an einer Kamera steuert: nur die Blickrichtung, und nur bei einem Wert aus `PAN_FLAGS`. Jedes weitere
 * oder unbekannte Bit (Bewegung, Sprinten/Ducken, Nachladen, Fadenkreuz, …) heißt: nur ansehen.
 */
export function controlsOf(flags: number): { pan: boolean; note: string | null } {
  if (PAN_FLAGS.includes(flags)) return { pan: true, note: null };
  if (flags === 0) return { pan: false, note: null };
  if ((flags & (CONTROL.crosshair | CONTROL.reload)) !== 0) {
    return { pan: false, note: 'Nur Ansicht: Geschütze steuert die App nicht.' };
  }
  return { pan: false, note: 'Nur Ansicht: Die App schwenkt nur reine Kameras.' };
}

const message = (e: unknown) => String(e instanceof Error ? e.message : e);
/** Der Spielserver hat mit einem `AppError` geantwortet (siehe `rustplus/relay.ts`) */
const isRelayError = (e: unknown) => message(e).includes('Relay-Fehler');

/** Verständlicher Grund, warum sich eine Kamera nicht abonnieren lässt */
export function explain(e: unknown): string {
  const text = message(e);
  if (!isRelayError(e)) return 'Der Server antwortet nicht.';
  const code = /"error":"([^"]{1,60})"/.exec(text)?.[1] ?? '';
  // Codes des Servers für `cameraSubscribe` laut RustPlusApi (`docs/articles/cameras.md`)
  if (code === 'update_app') return 'Der Server verlangt ein neueres Kamera-Protokoll, als die App kennt.';
  if (code === 'player_online') {
    return 'Kameras zeigt Rust+ nur, solange du nicht selbst auf dem Server im Spiel bist.';
  }
  if (code === 'no_player') return 'Der Server findet deine Spielfigur nicht (weder wach noch schlafend).';
  if (code === 'not_enabled') return 'Kameras sind auf diesem Server abgeschaltet.';
  if (code === 'server_error') return 'Der Server kann gerade keine Kamerabilder liefern.';
  if (code === 'invalid_id') return 'Der Server nimmt diese Kennung nicht an.';
  if (code === 'access_denied') return 'Kein Zugriff: Die festen Kameras der Monumente gibt Rust+ nicht frei.';
  if (code.includes('not_found')) return 'Kamera nicht gefunden. Stimmt die Kennung?';
  if (/access|denied|permission|not_allowed|forbidden/.test(code)) return 'Kein Zugriff auf diese Kamera.';
  if (/rate|limit|too_many|busy|full/.test(code)) return 'Der Server lässt gerade kein weiteres Kamerabild zu.';
  return `Der Server lehnt die Kamera ab (${printable(code, 40) || 'ohne Angabe'}).`;
}

interface StoredThumb {
  image: RayImage;
  at: number;
}

/** Ablage der Vorschaubilder; der Schlüssel ist ein Hash (kein fremder Text im Dateinamen) */
export interface ThumbCache {
  load(key: string): StoredThumb | undefined;
  save(key: string, thumb: StoredThumb): void;
  remove(key: string): void;
}

export const thumbKey = (relayId: string, id: string) =>
  createHash('sha256').update(`${relayId}\n${id}`).digest('hex').slice(0, 32);

/** Vorschaubilder als Dateien im Ordner `dir`: 16 Bytes Kopf (`RCC1`, Breite, Höhe, Zeitpunkt), dann RGBA */
export function fileThumbCache(dir: string, log: Log): ThumbCache {
  const file = (key: string) => path.join(dir, `${key}.bin`);
  return {
    load(key) {
      // alles Unlesbare oder Unpassende gilt als „kein Vorschaubild“
      try {
        if (statSync(file(key)).size > THUMB_FILE_MAX) return undefined;
        const raw = readFileSync(file(key));
        if (raw.length < 16 || raw.toString('latin1', 0, 4) !== 'RCC1') return undefined;
        const width = raw.readUInt16LE(4);
        const height = raw.readUInt16LE(6);
        const at = raw.readDoubleLE(8);
        if (!validSize(width, height) || raw.length !== 16 + width * height * 4 || !Number.isFinite(at)) {
          return undefined;
        }
        return { image: { width, height, rgba: new Uint8Array(raw.subarray(16)) }, at };
      } catch {
        return undefined;
      }
    },
    save(key, thumb) {
      try {
        mkdirSync(dir, { recursive: true });
        const head = Buffer.alloc(16);
        head.write('RCC1', 0, 'latin1');
        head.writeUInt16LE(thumb.image.width, 4);
        head.writeUInt16LE(thumb.image.height, 6);
        head.writeDoubleLE(thumb.at, 8);
        // über eine Zwischendatei, damit nie ein halbes Bild gilt
        writeFileSync(`${file(key)}.tmp`, Buffer.concat([head, thumb.image.rgba]));
        renameSync(`${file(key)}.tmp`, file(key));
      } catch (e) {
        log('app', `Vorschaubild nicht gespeichert: ${message(e)}`);
      }
    },
    remove(key) {
      try {
        rmSync(file(key), { force: true });
      } catch {
        // bleibt liegen; ein neues Bild überschreibt es
      }
    },
  };
}

/** Was die Aufzeichnung (nur Entwicklung) erfährt: Maße des Abos und jeder Broadcast, ohne Namen und Positionen */
export type CameraRecord =
  | {
      t: 'info';
      width: number;
      height: number;
      nearPlane: number;
      farPlane: number;
      controlFlags: number;
      /** Vom Server gewährte Version des Kamera-Protokolls */
      version: number;
    }
  | {
      t: 'rays';
      verticalFov: number;
      sampleOffset: number;
      /** Zahl der Strahlen (`sampleCount`) und Angaben zum Versatz der Strahlen; `null`: nicht gemeldet */
      sampleCount: number | null;
      sampleJitter: number | null;
      jitterSeed: number | null;
      distance: number;
      rayData: Uint8Array;
      /** Zahl der gemeldeten Objekte je Art (`Tree`, `Player`); Namen und Positionen werden nicht übernommen */
      entities: Record<string, number>;
    };

export interface DesktopCameras {
  /** Kameras des aktiven Servers */
  read(): CamerasState;
  add(relayId: string, id: string, name: string): ActionResult;
  rename(relayId: string, id: string, name: string): ActionResult;
  remove(relayId: string, id: string): ActionResult;
  move(relayId: string, id: string, by: number): ActionResult;
  thumb(relayId: string, id: string): CameraImage | null;
  /** Das Fenster `viewer` zeigt ab jetzt diese Kamera; eine andere Live-Ansicht (auch eines anderen Fensters) endet */
  open(viewer: string, relayId: string, id: string): ActionResult;
  close(viewer: string): void;
  /**
   * Stand und Bild für das Fenster; zählt zugleich als Lebenszeichen der Ansicht. Mit `view` (RCP-0049) kommen statt
   * des fertigen Bildes die Strahlen (`rays`; die Oberfläche zeichnet selbst), und die Darstellung wird gemerkt.
   */
  frame(viewer: string, since: number, view?: CameraViewMode): CameraLive;
  input(viewer: string, dx: number, dy: number): ActionResult;
  /** Das Fenster ist sichtbar bzw. versteckt oder minimiert (dann ruht das Abo) */
  visible(viewer: string, on: boolean): void;
  /** Das Fenster ist zu */
  gone(viewer: string): void;
  /** Nach jeder neuen Verbindung */
  connected(): void;
  /**
   * Die Verbindung wird gleich abgebaut (Serverwechsel, neue Kopplung, Ablauf): sofort abbestellen, solange sie noch
   * steht, ohne auf einen laufenden Abgleich zu warten. `forget`: die Live-Ansicht endet (anderer Server); sonst
   * bleibt sie gewünscht und läuft nach der Neuverbindung weiter.
   */
  leaving(forget: boolean): void;
  /** Broadcast der Verbindung zum aktiven Server (`cameraRays`, `cameraTrees`, `cameraView`; anderes zählt nicht) */
  broadcast(b: Record<string, unknown>): void;
  /** Einmal je Sekunde: Erneuern, Ruhen, Wiederaufnehmen */
  tick(): void;
  /** Läuft gerade ein Abgleich mit dem Server, wartet es auf dessen Ende (Tests) */
  idle(): Promise<void>;
  /** Bestellt ab und nimmt keine Ansicht mehr an */
  stop(): Promise<void>;
}

interface Entry {
  id: string;
  name: string;
}

interface Want {
  viewer: string;
  relayId: string;
  id: string;
  /** Letzte Frage des Fensters nach dem Bild */
  seenAt: number;
  error?: { text: string; at: number; conn: number | undefined };
  /** Zuletzt geloggter Fehlertext (derselbe Fehler steht nur einmal im Log) */
  logged?: string;
}

interface Sub {
  relayId: string;
  id: string;
  /** Verbindung (`connectionId`), über die abonniert wurde */
  conn: number;
  image: RayImage;
  /** Die Strahlen desselben Bildes (3 Bytes je Bildpunkt, siehe `applyRays`), Grundlage der Darstellung „Klar“ */
  rays: Uint8Array;
  /** Reichweite der Kamera in Metern (`farPlane`): die Entfernungen der Strahlen sind Anteile davon */
  far: number;
  /** Tageszeit laut letztem Broadcast (`timeOfDay`: 0 Nacht, 1 Tag); `null`: nicht gemeldet */
  day: number | null;
  /** `controlFlags` und daraus die erlaubte Steuerung; jedes Erneuern prüft sie neu */
  flags: number;
  /** Jeder Bildpunkt war einmal da: ab dann wird das Bild gezeigt und taugt als Vorschau */
  ready: boolean;
  /** Unlesbare Broadcasts in Folge; im Log steht das je Abo einmal */
  bad: number;
  badLogged: boolean;
  controls: { pan: boolean; note: string | null };
  /** Bis dahin zählen Broadcasts nicht (Reste der vorigen Kamera) */
  quietUntil: number;
  subscribedAt: number;
  renewedAt: number;
  lastAt: number | null;
  /** Spieler im Bild laut letztem Broadcast (nur die Zahl) */
  players: number;
  thumbAt: number;
  pend: { dx: number; dy: number };
  lastInputAt: number;
  timer: (() => void) | undefined;
  inputFailed: boolean;
}

const num = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};
const clamp = (v: number) => Math.min(DELTA_MAX, Math.max(-DELTA_MAX, v));

export function createCameras(opts: {
  store: Store;
  servers: Pick<ServerLink, 'active' | 'request' | 'connectionId'>;
  /** Bestätigte Verbindung (siehe `link.ts`) */
  link: LinkState;
  now: () => number;
  log: Log;
  /** Liste oder Vorschaubilder haben sich geändert (Oberfläche neu laden); nicht je Bild */
  onChange: () => void;
  /** Vorschaubilder im Datenordner; ohne Angabe nur im Speicher */
  thumbs?: ThumbCache;
  /** Einmaliger Wecker; liefert das Abstellen. Ohne Angabe `setTimeout` */
  schedule?: (fn: () => void, ms: number) => () => void;
  /** Aufzeichnung echter Broadcasts (nur Entwicklung, siehe `camera-record.ts`) */
  record?: (entry: CameraRecord) => void;
}): DesktopCameras {
  const { store, servers, link, now, log, onChange } = opts;
  const schedule =
    opts.schedule ??
    ((fn, ms) => {
      const t = setTimeout(fn, ms);
      t.unref();
      return () => clearTimeout(t);
    });

  let want: Want | undefined;
  let sub: Sub | undefined;
  let seq = 0;
  let stopped = false;
  /** Fenster, die als versteckt gemeldet sind */
  const hidden = new Set<string>();
  /** Vorschaubilder des Servers `thumbRelay` (aus der Ablage nachgeladen, sobald gefragt) */
  let thumbRelay: string | undefined;
  const thumbs = new Map<string, StoredThumb | null>();

  // ---- Liste ----
  const all = (): Record<string, Entry[]> => {
    const raw = store.read<unknown>(LIST_KEY, {});
    const out: Record<string, Entry[]> = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (const [relayId, list] of Object.entries(raw as Record<string, unknown>)) {
      if (!Array.isArray(list)) continue;
      const seen = new Set<string>();
      const clean: Entry[] = [];
      for (const e of list as unknown[]) {
        const c = (e && typeof e === 'object' ? e : {}) as Record<string, unknown>;
        if (!isCameraId(c.id) || seen.has(c.id) || clean.length >= CAMERA_LIMIT) continue;
        seen.add(c.id);
        clean.push({ id: c.id, name: printable(typeof c.name === 'string' ? c.name : '', CAMERA_NAME_MAX) || c.id });
      }
      out[relayId] = clean;
    }
    return out;
  };
  const list = (relayId: string): Entry[] => all()[relayId] ?? [];
  const write = (relayId: string, entries: Entry[]) => {
    const next = all();
    if (entries.length > 0) next[relayId] = entries;
    else delete next[relayId];
    store.write(LIST_KEY, next);
  };
  const NOT_ACTIVE: ActionResult = { ok: false, text: 'Dieser Server ist nicht mehr der aktive.' };
  const UNKNOWN: ActionResult = { ok: false, text: 'Diese Kamera gibt es nicht mehr.' };
  const isActive = (relayId: string) => servers.active()?.relayId === relayId;

  // ---- Vorschaubilder ----
  const thumbOf = (relayId: string, id: string): StoredThumb | undefined => {
    if (thumbRelay !== relayId) {
      thumbs.clear();
      thumbRelay = relayId;
    }
    let t = thumbs.get(id);
    if (t === undefined) {
      t = opts.thumbs?.load(thumbKey(relayId, id)) ?? null;
      thumbs.set(id, t);
    }
    return t ?? undefined;
  };
  // ---- Darstellung (RCP-0049) ----
  /** Vom Nutzer gewählte Darstellung; `undefined`, solange keine gemerkt ist (dann gilt in der Oberfläche „Klar“) */
  const storedView = (): CameraViewMode | undefined => {
    const v = store.read<unknown>(VIEW_KEY, null);
    return CAMERA_VIEW_MODES.find((m) => m === v);
  };
  let view = storedView();
  const setView = (next: CameraViewMode) => {
    if (view === next || !CAMERA_VIEW_MODES.includes(next)) return;
    view = next;
    store.write(VIEW_KEY, next);
    // die Oberfläche nimmt die gemerkte Darstellung als Startwert der nächsten Live-Ansicht: sofort melden
    onChange();
  };
  /** Bild für die Vorschau: in der gemerkten Darstellung (ohne gemerkte das Original, wie vor RCP-0049) */
  const thumbImage = (s: Sub): RayImage => {
    if (view !== 'klar') return s.image;
    const { width, height } = s.image;
    const painted = paintClear({ width, height, data: s.rays }, { scale: 1, day: s.day });
    return { width, height, rgba: new Uint8Array(painted.rgba.buffer) };
  };

  const keepThumb = (s: Sub) => {
    // erst ein ganzes Bild taugt als Vorschau
    if (s.lastAt === null || !s.ready || s.thumbAt === s.lastAt) return;
    if (!list(s.relayId).some((c) => c.id === s.id)) return;
    const thumb = { image: shrink(thumbImage(s), THUMB_PIXELS), at: s.lastAt };
    s.thumbAt = s.lastAt;
    if (thumbRelay === s.relayId) thumbs.set(s.id, thumb);
    opts.thumbs?.save(thumbKey(s.relayId, s.id), thumb);
    onChange();
  };

  // ---- Abo ----
  /** Verbindung, über die gefragt werden darf */
  const connection = () => (link.connected() ? servers.connectionId() : undefined);
  /** Die Kamera, die jetzt abonniert sein soll */
  const target = (): Want | undefined => {
    const t = want;
    if (!t || stopped || hidden.has(t.viewer)) return undefined;
    if (now() - t.seenAt > VIEW_TIMEOUT_MS) return undefined;
    if (!isActive(t.relayId) || !link.connected()) return undefined;
    return t;
  };

  /** Die einzige Stelle, die ein `cameraInput` baut: nur Blickrichtung, nie eine Taste */
  const inputBody = (dx: number, dy: number) => ({ cameraInput: { buttons: 0, mouseDelta: { x: dx, y: dy } } });

  /**
   * Baum-Zellen (Nummer → Stand), die der Server über die Verbindung `treeConn` geschickt hat. Die App zeichnet keine
   * Bäume; sie meldet die Zellen nur mit jedem Abo zurück, damit der Server sie nicht alle 10 s neu schickt (er setzt
   * seine Buchführung laut Quelle bei jedem Abo auf genau diese Liste).
   */
  const treeCells = new Map<number, number>();
  let treeConn: number | undefined;
  const treesOf = (conn: number): Map<number, number> => {
    if (treeConn !== conn) {
      treeCells.clear();
      treeConn = conn;
    }
    return treeCells;
  };
  const uint32 = (v: unknown): number | undefined => {
    const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d{1,10}$/.test(v) ? Number(v) : NaN;
    return Number.isInteger(n) && n >= 0 && n <= 0xffffffff ? n : undefined;
  };

  /** Die einzige Stelle, die ein `cameraSubscribe` baut (Abo und Erneuern): immer Version 1, nie `skipRays` */
  const subscribeBody = (id: string, conn: number) => {
    // Form der Leitung: `Nummer << 32 | Stand` (64 Bit, deshalb als Dezimaltext)
    const cells = [...treesOf(conn)].map(([index, version]) => ((BigInt(index) << 32n) | BigInt(version)).toString());
    return {
      cameraSubscribe: {
        cameraId: id,
        version: CAMERA_VERSION,
        ...(cells.length > 0 ? { knownTreeCells: cells } : {}),
      },
    };
  };

  /** Antwort auf `cameraSubscribe`; `undefined`, wenn die Angaben fehlen */
  const readInfo = (response: Record<string, unknown>) => {
    const raw = response.cameraSubscribeInfo;
    if (!raw || typeof raw !== 'object') return undefined;
    const info = raw as Record<string, unknown>;
    return {
      width: num(info.width),
      height: num(info.height),
      flags: Math.trunc(num(info.controlFlags)),
      nearPlane: num(info.nearPlane),
      farPlane: num(info.farPlane),
      /** Gewährte Version; `undefined`: der Server nennt keine (Stand vor Build 27096015) */
      version: info.version === undefined || info.version === null ? undefined : num(info.version),
    };
  };
  /** Warum die App die gewährte Version nicht zeigen kann; `undefined`: sie passt */
  const versionProblem = (version: number | undefined): string | undefined => {
    if (version === CAMERA_VERSION) return undefined;
    return version === undefined
      ? 'Der Server spricht ein älteres Kamera-Protokoll, das die App nicht mehr kennt.'
      : `Die App kennt dieses Kamera-Protokoll noch nicht (Version ${printable(String(version), 12)}).`;
  };

  /** Vorrat für `cameraSubscribe`: schützt den Server vor einer Flut (z. B. wiederholtes Öffnen im Fehlerzustand) */
  let tokens = SUBSCRIBE_BURST;
  let refilledAt = now();
  const takeToken = (): boolean => {
    const t = now();
    if (t < refilledAt) refilledAt = t;
    const add = Math.floor((t - refilledAt) / SUBSCRIBE_REFILL_MS);
    if (add > 0) {
      tokens = Math.min(SUBSCRIBE_BURST, tokens + add);
      refilledAt += add * SUBSCRIBE_REFILL_MS;
    }
    if (tokens >= SUBSCRIBE_BURST) refilledAt = t;
    if (tokens <= 0) return false;
    tokens--;
    return true;
  };
  /** Ende des letzten Abos (für die Schonzeit nach einem Wechsel) */
  let ended: { at: number; conn: number } | undefined;
  /** Wächst mit jedem sofortigen Abbruch; eine Antwort auf ein älteres `cameraSubscribe` gilt dann nicht mehr */
  let epoch = 0;
  /** Verbindung, über die gerade ein `cameraSubscribe` unterwegs ist */
  let asking: number | undefined;

  /** Abo beenden, ohne den Server zu fragen (die Verbindung ist weg oder das Abbestellen folgt) */
  const endSub = (): Sub | undefined => {
    const s = sub;
    if (!s) return undefined;
    sub = undefined;
    s.timer?.();
    s.timer = undefined;
    ended = { at: now(), conn: s.conn };
    keepThumb(s);
    return s;
  };

  /**
   * Sofort abbestellen, ohne auf den laufenden Abgleich zu warten (Serverwechsel, Beenden): Ist gerade ein
   * `cameraSubscribe` unterwegs, kommt das Abbestellen beim Server nach ihm an; dessen Antwort gilt dann nicht mehr.
   */
  const abandon = (): Promise<void> => {
    const conn = connection();
    const s = endSub();
    const pending = asking !== undefined && asking === conn;
    epoch++;
    if (conn === undefined || (!pending && s?.conn !== conn)) return Promise.resolve();
    return servers.request({ cameraUnsubscribe: {} }).then(
      () => log('app', 'Kamera abbestellt'),
      () => undefined,
    );
  };

  const cancel = async (conn: number): Promise<void> => {
    if (connection() !== conn) return;
    try {
      await servers.request({ cameraUnsubscribe: {} });
    } catch (e) {
      // der Server lässt ein nicht erneuertes Abo von selbst auslaufen
      log('app', `Kamera abbestellen fehlgeschlagen: ${printable(message(e), 120)}`);
    }
  };

  const unsubscribe = async (): Promise<void> => {
    const s = endSub();
    if (!s) return;
    await cancel(s.conn);
    log('app', 'Kamera abbestellt');
  };

  const fail = (t: Want, conn: number | undefined, e: unknown, what: string) => {
    const text = explain(e);
    if (want === t) t.error = { text, at: now(), conn };
    // derselbe Fehler (z. B. „nicht gefunden“ alle 10 s) steht nur einmal im Log
    if (t.logged === text) return;
    t.logged = text;
    log('app', `${what} fehlgeschlagen: ${printable(message(e), 120)}`);
  };

  const subscribe = async (t: Want, conn: number): Promise<void> => {
    let response: Record<string, unknown>;
    const mine = epoch;
    asking = conn;
    try {
      response = await servers.request(subscribeBody(t.id, conn));
    } catch (e) {
      asking = undefined;
      // Blieb nur die Antwort aus, kann das Abo trotzdem bestehen: im Zweifel abbestellen.
      // Nach einem `AppError` des Servers gibt es keines.
      if (!isRelayError(e) && mine === epoch) await cancel(conn);
      fail(t, conn, e, 'Kamera abonnieren');
      return;
    }
    asking = undefined;
    // inzwischen neu verbunden (das Abo ist mit der alten Verbindung gegangen) oder sofort abgebrochen
    // (das Abbestellen ist schon unterwegs)
    if (connection() !== conn || mine !== epoch) return;
    const info = readInfo(response);
    const width = info?.width ?? 0;
    const height = info?.height ?? 0;
    if (!info || !validSize(width, height)) {
      await cancel(conn);
      const text = `Die App kann das Bild dieser Kamera nicht zeigen (${Math.trunc(width)} × ${Math.trunc(height)}).`;
      if (want === t) t.error = { text, at: now(), conn };
      log('app', `Kamera: Bildgröße ${Math.trunc(width)} × ${Math.trunc(height)} nicht unterstützt`);
      return;
    }
    // Die Strahlen einer anderen Version sähen aus wie Rauschen: lieber ein klarer Fehler
    const problem = versionProblem(info.version);
    if (problem) {
      await cancel(conn);
      if (want === t) t.error = { text: problem, at: now(), conn };
      if (t.logged !== problem) {
        log('app', `Kamera: Protokoll-Version ${printable(String(info.version ?? 'fehlt'), 12)} nicht unterstützt`);
      }
      t.logged = problem;
      return;
    }
    const flags = info.flags;
    const at = now();
    // direkt nach einem anderen Abo derselben Verbindung können noch dessen Broadcasts eintreffen
    const switched = ended !== undefined && ended.conn === conn && at - ended.at < SWITCH_RECENT_MS;
    t.logged = undefined;
    sub = {
      relayId: t.relayId,
      id: t.id,
      conn,
      image: createRayImage(width, height),
      rays: new Uint8Array(width * height * RAY_BYTES),
      far: info.farPlane,
      day: null,
      flags,
      ready: false,
      bad: 0,
      badLogged: false,
      controls: controlsOf(flags),
      quietUntil: switched ? at + SWITCH_QUIET_MS : 0,
      subscribedAt: at,
      renewedAt: at,
      lastAt: null,
      players: 0,
      thumbAt: 0,
      pend: { dx: 0, dy: 0 },
      lastInputAt: 0,
      timer: undefined,
      inputFailed: false,
    };
    log(
      'app',
      `Kamera abonniert (${width} × ${height}, Steuerung ${flags}, Reichweite ${Math.round(info.farPlane)} m)`,
    );
    opts.record?.({
      t: 'info',
      width,
      height,
      nearPlane: info.nearPlane,
      farPlane: info.farPlane,
      controlFlags: flags,
      version: CAMERA_VERSION,
    });
  };

  const renew = async (s: Sub, t: Want): Promise<void> => {
    let response: Record<string, unknown>;
    const mine = epoch;
    asking = s.conn;
    try {
      response = await servers.request(subscribeBody(s.id, s.conn));
    } catch (e) {
      asking = undefined;
      if (mine !== epoch) return;
      endSub();
      // ob das alte Abo noch besteht, ist offen: abbestellen
      await cancel(s.conn);
      fail(t, s.conn, e, 'Kamera-Abo erneuern');
      return;
    }
    asking = undefined;
    if (sub !== s || mine !== epoch || connection() !== s.conn) return;
    s.renewedAt = now();
    // Eine Kennung kann im Spiel neu vergeben werden: Maße und Steuerung gelten nur, solange der Server sie bestätigt
    const info = readInfo(response);
    if (!info) {
      s.controls = { pan: false, note: 'Nur Ansicht: Der Server nennt die Steuerung nicht mehr.' };
      s.pend = { dx: 0, dy: 0 };
      s.timer?.();
      s.timer = undefined;
      return;
    }
    if (
      info.width !== s.image.width ||
      info.height !== s.image.height ||
      info.flags !== s.flags ||
      info.version !== CAMERA_VERSION
    ) {
      log('app', 'Kamera hat sich geändert: Abo wird neu aufgebaut');
      // neues Bild, neue Steuerung: abbestellen, der Abgleich abonniert gleich neu
      await unsubscribe();
    }
  };

  /** Bringt das Abo beim Server auf den gewünschten Stand; nach jedem Warten wird neu bewertet */
  const settle = async (): Promise<void> => {
    for (let round = 0; round < 50; round++) {
      const conn = connection();
      const t = target();
      if (sub) {
        if (conn === undefined || sub.conn !== conn) {
          // Verbindung weg oder neu: das Abo ist mit ihr gegangen
          endSub();
        } else if (!t || t.id !== sub.id || t.relayId !== sub.relayId) {
          await unsubscribe();
        } else if (now() - sub.renewedAt >= RENEW_MS) {
          // kein Vorrat: der nächste Takt versucht es wieder
          if (!takeToken()) return;
          await renew(sub, t);
        } else return;
        continue;
      }
      if (!t || conn === undefined) return;
      if (t.error && t.error.conn === conn && now() - t.error.at < RETRY_MS) return;
      if (!takeToken()) return;
      t.error = undefined;
      await subscribe(t, conn);
    }
  };

  let running: Promise<void> | undefined;
  let again = false;
  const sync = (): Promise<void> => {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      try {
        do {
          again = false;
          await settle();
        } while (again);
      } catch (e) {
        log('app', `Kamera-Abgleich fehlgeschlagen: ${printable(message(e), 120)}`);
      } finally {
        running = undefined;
      }
    })();
    return running;
  };

  // ---- Steuerung ----
  const flush = (s: Sub) => {
    s.timer = undefined;
    if (sub !== s || connection() !== s.conn) return;
    if (!s.controls.pan || (s.pend.dx === 0 && s.pend.dy === 0)) return;
    const body = inputBody(s.pend.dx, s.pend.dy);
    s.pend.dx = 0;
    s.pend.dy = 0;
    s.lastInputAt = now();
    servers.request(body).catch((e: unknown) => {
      if (s.inputFailed) return;
      s.inputFailed = true;
      log('app', `Kamera steuern fehlgeschlagen: ${printable(message(e), 120)}`);
    });
    pump(s);
  };
  function pump(s: Sub): void {
    if (s.timer || sub !== s) return;
    if (s.pend.dx === 0 && s.pend.dy === 0) return;
    const wait = Math.max(0, s.lastInputAt + INPUT_MS - now());
    s.timer = schedule(() => flush(s), wait);
  }
  const NO_VIEW: ActionResult = { ok: false, text: 'Keine Kamera offen.' };
  const shownTo = (viewer: string): Sub | undefined =>
    want && sub && want.viewer === viewer && want.id === sub.id && want.relayId === sub.relayId ? sub : undefined;

  const IDLE: CameraLive = {
    id: null,
    state: 'idle',
    text: '',
    lastAt: null,
    control: { pan: false },
    note: null,
    players: null,
    seq: 0,
    image: null,
  };

  return {
    read() {
      const active = servers.active();
      const connected = link.connected();
      if (want && want.relayId !== active?.relayId) {
        want = undefined;
        void sync();
      }
      return {
        server: active?.name ?? null,
        relayId: active?.relayId ?? null,
        connection: { connected, text: link.text() },
        cameras: active
          ? list(active.relayId).map((c) => ({
              id: c.id,
              name: c.name,
              thumbAt: thumbOf(active.relayId, c.id)?.at ?? null,
              open: want?.relayId === active.relayId && want.id === c.id,
            }))
          : [],
        max: CAMERA_LIMIT,
        view: view ?? 'klar',
      };
    },
    add(relayId, id, name) {
      if (!isActive(relayId)) return NOT_ACTIVE;
      if (!isCameraId(id)) {
        return {
          ok: false,
          text: `Die Kennung darf nur Buchstaben, Ziffern, „_“, „-“ und „.“ enthalten (höchstens ${CAMERA_ID_MAX} Zeichen).`,
        };
      }
      const entries = list(relayId);
      if (entries.some((c) => c.id === id)) return { ok: false, text: 'Diese Kennung ist schon eingetragen.' };
      if (entries.length >= CAMERA_LIMIT) {
        return { ok: false, text: `Mehr als ${CAMERA_LIMIT} Kameras je Server nimmt die App nicht auf.` };
      }
      write(relayId, [...entries, { id, name: printable(name, CAMERA_NAME_MAX) || id }]);
      onChange();
      return { ok: true };
    },
    rename(relayId, id, name) {
      if (!isActive(relayId)) return NOT_ACTIVE;
      const entries = list(relayId);
      const entry = entries.find((c) => c.id === id);
      if (!entry) return UNKNOWN;
      entry.name = printable(name, CAMERA_NAME_MAX) || id;
      write(relayId, entries);
      onChange();
      return { ok: true };
    },
    remove(relayId, id) {
      if (!isActive(relayId)) return NOT_ACTIVE;
      const entries = list(relayId);
      if (!entries.some((c) => c.id === id)) return UNKNOWN;
      write(
        relayId,
        entries.filter((c) => c.id !== id),
      );
      if (want?.relayId === relayId && want.id === id) want = undefined;
      if (thumbRelay === relayId) thumbs.delete(id);
      opts.thumbs?.remove(thumbKey(relayId, id));
      void sync();
      onChange();
      return { ok: true };
    },
    move(relayId, id, by) {
      if (!isActive(relayId)) return NOT_ACTIVE;
      const entries = list(relayId);
      const from = entries.findIndex((c) => c.id === id);
      if (from < 0) return UNKNOWN;
      const to = from + (by < 0 ? -1 : 1);
      if (to < 0 || to >= entries.length) return { ok: true };
      [entries[from], entries[to]] = [entries[to]!, entries[from]!];
      write(relayId, entries);
      onChange();
      return { ok: true };
    },
    thumb(relayId, id) {
      if (!isActive(relayId) || !list(relayId).some((c) => c.id === id)) return null;
      const t = thumbOf(relayId, id);
      return t ? { width: t.image.width, height: t.image.height, data: t.image.rgba, at: t.at } : null;
    },
    open(viewer, relayId, id) {
      if (stopped) return NO_VIEW;
      if (!isActive(relayId)) return NOT_ACTIVE;
      if (!list(relayId).some((c) => c.id === id)) return UNKNOWN;
      const same = want && want.viewer === viewer && want.relayId === relayId && want.id === id;
      if (same && want) {
        // erneutes Öffnen derselben Kamera: sofort neu versuchen
        want.seenAt = now();
        want.error = undefined;
      } else want = { viewer, relayId, id, seenAt: now() };
      void sync();
      onChange();
      return { ok: true };
    },
    close(viewer) {
      if (want?.viewer !== viewer) return;
      want = undefined;
      void sync();
      onChange();
    },
    frame(viewer, since, asked) {
      if (asked !== undefined) setView(asked);
      const t = want;
      if (!t || t.viewer !== viewer) return IDLE;
      t.seenAt = now();
      void sync();
      const s = shownTo(viewer);
      const base: Omit<CameraLive, 'state' | 'text' | 'image'> = {
        id: t.id,
        lastAt: s?.lastAt ?? null,
        control: s ? { pan: s.controls.pan } : IDLE.control,
        note: s?.controls.note ?? null,
        players: s && s.lastAt !== null ? s.players : null,
        seq,
      };
      if (!isActive(t.relayId) || !link.connected()) {
        return { ...base, state: 'offline', text: `Keine Verbindung (${link.text()})`, image: null };
      }
      if (!s) {
        return t.error
          ? { ...base, state: 'error', text: t.error.text, image: null }
          : { ...base, state: 'connecting', text: 'verbindet', image: null };
      }
      // Der Server schickt das Bild in Teilen: gezeigt wird es erst, wenn einmal alle Bildpunkte da waren
      const ready = s.lastAt !== null && s.ready;
      const fresh = ready && s.lastAt !== null && seq > since;
      // mit `asked` zeichnet die Oberfläche selbst: die Strahlen (3 statt 4 Bytes je Bildpunkt) statt des Bildes
      const image =
        fresh && asked === undefined && s.lastAt !== null
          ? { width: s.image.width, height: s.image.height, data: s.image.rgba.slice(), at: s.lastAt }
          : null;
      if (asked !== undefined) {
        Object.assign(base, {
          rays:
            fresh && s.lastAt !== null
              ? {
                  width: s.image.width,
                  height: s.image.height,
                  data: s.rays.slice(),
                  at: s.lastAt,
                  far: s.far,
                  day: s.day,
                }
              : null,
        });
      }
      if (s.bad >= BAD_RAYS_SHOWN) {
        return { ...base, state: 'stalled', text: 'Bilddaten nicht lesbar', image };
      }
      if (now() - (s.lastAt ?? s.subscribedAt) >= STALL_MS) {
        return { ...base, state: 'stalled', text: 'kein Signal', image };
      }
      return ready
        ? { ...base, state: 'live', text: 'live', image }
        : { ...base, state: 'connecting', text: 'Bild wird aufgebaut', image };
    },
    input(viewer, dx, dy) {
      const s = shownTo(viewer);
      if (!s) return NO_VIEW;
      if (!s.controls.pan) return { ok: false, text: 'Diese Kamera lässt sich nicht schwenken.' };
      if (!Number.isFinite(dx) || !Number.isFinite(dy)) return { ok: false, text: 'Ungültige Eingabe.' };
      s.pend.dx = clamp(s.pend.dx + dx);
      s.pend.dy = clamp(s.pend.dy + dy);
      pump(s);
      return { ok: true };
    },
    visible(viewer, on) {
      if (on) hidden.delete(viewer);
      else hidden.add(viewer);
      if (want?.viewer === viewer) void sync();
    },
    gone(viewer) {
      hidden.delete(viewer);
      if (want?.viewer !== viewer) return;
      want = undefined;
      void sync();
    },
    connected() {
      void sync();
    },
    leaving(forget) {
      if (!want && !sub && asking === undefined) return;
      if (forget) want = undefined;
      // Die Anfrage geht noch über die bestehende Verbindung hinaus, bevor der Aufrufer sie schließt. Kein Abgleich
      // im selben Zug: er würde über die alte Verbindung gleich neu abonnieren; der nächste Takt holt ihn nach.
      void abandon();
    },
    broadcast(b) {
      const s = sub;
      if (!s || s.conn !== servers.connectionId()) return;
      // Baum-Zellen: nur Nummer und Stand merken (für `knownTreeCells`), der Inhalt wird nicht gelesen
      const trees = b.cameraTrees;
      if (trees && typeof trees === 'object') {
        const cells = (trees as { cells?: unknown }).cells;
        const known = treesOf(s.conn);
        for (const c of Array.isArray(cells) ? (cells as unknown[]).slice(0, TREE_CELLS_MAX) : []) {
          if (!c || typeof c !== 'object') continue;
          const cell = c as { index?: unknown; version?: unknown };
          const index = uint32(cell.index ?? 0);
          const version = uint32(cell.version ?? 0);
          if (index === undefined || version === undefined) continue;
          // Vergessen schadet nie: der Server schickt, was ihm nicht als bekannt gemeldet wird
          if (known.size >= TREE_CELLS_MAX && !known.has(index)) known.clear();
          known.set(index, version);
        }
        return;
      }
      // `cameraView` (Objekte im Bild, Version 2) bestellt die App nicht; käme es doch, zählt es nicht
      const rays = b.cameraRays;
      if (!rays || typeof rays !== 'object') return;
      const r = rays as Record<string, unknown>;
      const data = r.rayData;
      if (!(data instanceof Uint8Array) || data.length > RAYS_MAX_BYTES) return;
      const sampleOffset = Math.trunc(num(r.sampleOffset));
      const optional = (v: unknown): number | undefined =>
        v === undefined || v === null || !Number.isFinite(Number(v)) ? undefined : Number(v);
      const sampleCount = optional(r.sampleCount);
      // gleich nach einem Wechsel können noch Broadcasts der vorigen Kamera eintreffen: sie zählen nicht
      if (now() < s.quietUntil) return;
      if (opts.record) {
        const entities: Record<string, number> = {};
        for (const e of Array.isArray(r.entities) ? (r.entities as unknown[]) : []) {
          const type = printable(String((e as { type?: unknown } | null)?.type ?? 'unbekannt'), 20);
          entities[type] = (entities[type] ?? 0) + 1;
        }
        opts.record({
          t: 'rays',
          verticalFov: num(r.verticalFov),
          sampleOffset,
          sampleCount: sampleCount ?? null,
          sampleJitter: optional(r.sampleJitter) ?? null,
          jitterSeed: optional(r.jitterSeed) ?? null,
          distance: num(r.distance),
          rayData: data,
          entities,
        });
      }
      let written: number;
      try {
        written = applyRays(s.image, sampleOffset, data, sampleCount, s.rays);
      } catch (e) {
        // unlesbare Daten ändern das Bild nicht; je Abo steht es einmal im Log
        if (!s.badLogged) log('app', `Kamerabild nicht lesbar: ${printable(message(e), 120)}`);
        s.badLogged = true;
        s.bad++;
        return;
      }
      s.bad = 0;
      // nur die Zahl der Spieler; Namen und Positionen aus `entities` verlassen diese Stelle nicht
      s.players = (Array.isArray(r.entities) ? (r.entities as unknown[]) : []).filter((e) => {
        const type = (e as { type?: unknown } | null)?.type;
        return type === 'Player' || type === 2;
      }).length;
      // Tageszeit: wirkt nur auf den Himmel der Darstellung „Klar“
      const day = optional(r.timeOfDay);
      s.day = day === undefined ? null : Math.min(1, Math.max(0, day));
      if (written === 0) return;
      seq++;
      if (!s.ready) s.ready = isComplete(s.image);
      s.lastAt = now();
      if (s.lastAt - s.thumbAt >= THUMB_MS) keepThumb(s);
    },
    tick() {
      if (want || sub) void sync();
    },
    idle: () => running ?? Promise.resolve(),
    async stop() {
      stopped = true;
      want = undefined;
      // läuft gerade ein `cameraSubscribe`, nicht auf dessen Antwort warten: sofort abbestellen
      if (asking !== undefined) await abandon();
      else await sync();
    },
  };
}
