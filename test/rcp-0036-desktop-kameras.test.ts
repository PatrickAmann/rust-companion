// RCP-0036: Kameras der Desktop-App (Liste, ein Abo zur Zeit, Bild, Steuerung) mit gestelltem Server und eigener Uhr.
// RCP-0040: derselbe Ablauf im Kamera-Protokoll Version 1 (Version im Abo, neue Form der Strahlen, Baum-Zellen,
// Fehlercodes); die Strahlen der Tests sind unverdichtet („stored“), der Dekodierer selbst steht in
// `rcp-0040-kamera-strahlen.test.ts`.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { registerBridge } from '../apps/desktop/src/main/bridge.js';
import { createCameraRecorder, replayRecording } from '../apps/desktop/src/main/camera-record.js';
import { encodeRays, encodeStored, sampleScene } from '../apps/desktop/src/main/camera-rays-encode.js';
import { applyRays, createRayImage, isComplete, packRay, samplePattern } from '../apps/desktop/src/main/camera-rays.js';
import {
  BAD_RAYS_SHOWN,
  CAMERA_LIMIT,
  CAMERA_VERSION,
  controlsOf,
  createCameras,
  explain,
  fileThumbCache,
  INPUT_MS,
  isCameraId,
  PAN_FLAGS,
  RAYS_MAX_BYTES,
  RENEW_MS,
  RETRY_MS,
  STALL_MS,
  SUBSCRIBE_BURST,
  SWITCH_QUIET_MS,
  thumbKey,
  TREE_CELLS_MAX,
  VIEW_TIMEOUT_MS,
  type CameraRecord,
  type ThumbCache,
} from '../apps/desktop/src/main/cameras.js';
import { createFakePorts, FAKE_CAMERA_SIZE, FAKE_TREE_CELLS } from '../apps/desktop/src/main/fake.js';
import type { Store } from '../apps/desktop/src/main/settings.js';
import { CHANNELS } from '../apps/desktop/src/shared/api.js';
import { RustPlusError } from '../packages/core/src/rustplus/ports.js';

const T0 = Date.parse('2026-12-10T12:00:00Z');
const RELAY = 'relay-1';
const W = 16;
const H = 9;
const relayError = (code: string) => new RustPlusError('UNAVAILABLE', `Relay-Fehler: {"error":"${code}"}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const tmp = () => {
  const d = mkdtempSync(path.join(tmpdir(), 'rc-cam-'));
  dirs.push(d);
  return d;
};

/**
 * Ein ganzes Bild in einer Farbe (Material bei voller Helligkeit): ein ganzer Abtastkreis ab Stelle 0, unverdichtet
 * („stored“: eine 1, dann 3 Bytes je Strahl). Die ersten `1 + 3 * n` Bytes sind ein gültiger Broadcast mit n Strahlen.
 */
const fullImage = (material: number, w = W, h = H): Uint8Array =>
  encodeStored(new Array<number>(samplePattern(w, h).cycleLength).fill(packRay(10, 63, material)));

/** Gestellter Spielserver: ein Abo je Verbindung, zählt mit */
class Model {
  /** Alle Server des laufenden Tests (für die Zusicherung „nie eine Taste“) */
  static all: Model[] = [];
  constructor() {
    Model.all.push(this);
  }
  /** Jedes empfangene `cameraInput.buttons`, auch von Anfragen, die der Server ablehnt */
  buttons: unknown[] = [];
  /** Antwortet auf `cameraSubscribe` ohne `cameraSubscribeInfo` */
  noInfo = false;
  /** Version, die der Server gewährt; `undefined`: er nennt keine (alter Server), `'asked'`: die verlangte */
  grants: number | undefined | 'asked' = 'asked';
  /** Jedes empfangene `cameraSubscribe` */
  subs: { cameraId?: unknown; version?: unknown; knownTreeCells?: unknown; skipRays?: unknown }[] = [];
  log: string[] = [];
  active: string | null = null;
  /** Abos, die ein anderes verdrängt haben, ohne dass vorher abbestellt wurde */
  replaced = 0;
  flags: Record<string, number> = { A: 0, B: 0, PTZ: 2, TURM: 2 | 8 | 16 | 32, DROHNE: 1 | 2 | 4 };
  size: Record<string, unknown> = { width: W, height: H };
  /** Hält die nächsten Antworten auf `cameraSubscribe` an, bis sie freigegeben werden */
  gates: { open: () => void; wait: Promise<void> }[] = [];
  fail: ((kind: string, id: string) => Error | undefined) | undefined;
  hold() {
    let open = () => {};
    const wait = new Promise<void>((r) => (open = r));
    this.gates.push({ open, wait });
    return open;
  }
  async request(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    if ('cameraSubscribe' in body) {
      const ask = body.cameraSubscribe as Model['subs'][number];
      this.subs.push(ask);
      const id = String(ask.cameraId);
      this.log.push(`sub ${id}`);
      await this.gates.shift()?.wait;
      const error = this.fail?.('sub', id);
      if (error) throw error;
      // wie ein echter Server ab Build 27096015: ohne Version 1 gibt es kein Bild
      if (!(Number(ask.version ?? 0) >= 1)) throw relayError('update_app');
      if (!(id in this.flags)) throw relayError('not_found');
      if (this.active !== null && this.active !== id) this.replaced++;
      this.active = id;
      if (this.noInfo) return {};
      const version = this.grants === 'asked' ? Math.min(Number(ask.version), 1) : this.grants;
      return {
        cameraSubscribeInfo: {
          ...this.size,
          nearPlane: 0.1,
          farPlane: 250,
          controlFlags: this.flags[id],
          ...(version === undefined ? {} : { version }),
        },
      };
    }
    if ('cameraUnsubscribe' in body) {
      this.log.push('unsub');
      const error = this.fail?.('unsub', '');
      if (error) throw error;
      this.active = null;
      return { success: {} };
    }
    if ('cameraInput' in body) {
      const i = body.cameraInput as { buttons: number; mouseDelta: { x: number; y: number } };
      this.buttons.push(i.buttons);
      this.log.push(`input ${i.buttons} ${i.mouseDelta.x} ${i.mouseDelta.y}`);
      return { success: {} };
    }
    throw new Error(`unerwartete Anfrage ${Object.keys(body).join()}`);
  }
  count(prefix: string) {
    return this.log.filter((l) => l.startsWith(prefix)).length;
  }
}

function setup(opts: { thumbs?: ThumbCache; record?: (e: CameraRecord) => void; stored?: unknown } = {}) {
  const state = {
    t: T0,
    connected: true,
    conn: 1 as number | undefined,
    active: { relayId: RELAY, name: 'Probe' } as { relayId: string; name: string } | undefined,
    changes: 0,
  };
  const model = new Model();
  const data = new Map<string, string>();
  if (opts.stored !== undefined) data.set('desktopCameras', JSON.stringify(opts.stored));
  const store: Store = {
    read: (key, fallback) => (data.has(key) ? (JSON.parse(data.get(key)!) as typeof fallback) : fallback),
    write: (key, value) => void data.set(key, JSON.stringify(value)),
  };
  const timers: { at: number; fn: () => void }[] = [];
  const logs: string[] = [];
  const cams = createCameras({
    store,
    servers: {
      active: () => state.active,
      request: (body) =>
        state.connected && state.conn !== undefined
          ? model.request(body)
          : Promise.reject(new RustPlusError('UNAVAILABLE', 'nicht verbunden')),
      connectionId: () => state.conn,
    },
    link: { connected: () => state.connected, text: () => (state.connected ? 'verbunden' : 'getrennt') },
    now: () => state.t,
    log: (_area, text) => void logs.push(text),
    onChange: () => void state.changes++,
    thumbs: opts.thumbs,
    record: opts.record,
    schedule: (fn, ms) => {
      const timer = { at: state.t + ms, fn };
      timers.push(timer);
      return () => void timers.splice(timers.indexOf(timer) >>> 0, 1);
    },
  });
  /** Lässt die Zeit laufen: fällige Wecker, jede Sekunde `tick`, das Fenster `viewer` fragt alle 100 ms nach dem Bild */
  async function run(ms: number, viewer?: string): Promise<void> {
    const end = state.t + ms;
    while (state.t < end) {
      state.t += 100;
      for (const timer of [...timers].filter((x) => x.at <= state.t)) {
        timers.splice(timers.indexOf(timer), 1);
        timer.fn();
      }
      if (viewer) cams.frame(viewer, Number.MAX_SAFE_INTEGER);
      if ((state.t - T0) % 1000 === 0) cams.tick();
      await cams.idle();
      await sleep(0);
      await cams.idle();
    }
  }
  const rays = (material = 5, sampleOffset = 0, size = { w: W, h: H }) =>
    cams.broadcast({ cameraRays: { sampleOffset, rayData: fullImage(material, size.w, size.h), distance: 250 } });
  const add = (...ids: string[]) => ids.forEach((id) => expect(cams.add(RELAY, id, '')).toEqual({ ok: true }));
  return { cams, model, state, store, data, logs, run, rays, add };
}

// [AK kein Feuern] Über alle Abläufe dieser Datei (Schwenken, Umschalten, Fehler, Erneuern, Schließen): jedes
// `cameraInput`, das den gestellten Server erreicht, trägt `buttons === 0`.
// [RCP-0040] Ebenso: jedes `cameraSubscribe` verlangt genau Version 1 und nie `skipRays`.
afterEach(() => {
  for (const model of Model.all.splice(0)) {
    expect(model.subs.every((ask) => ask.version === CAMERA_VERSION && ask.skipRays === undefined)).toBe(true);
    expect(model.buttons.every((b) => b === 0)).toBe(true);
    expect(model.log.filter((l) => l.startsWith('input')).every((l) => l.startsWith('input 0 '))).toBe(true);
  }
});

describe('RCP-0036 Kameraliste', () => {
  it('[AK Liste] Kennungen sind fremde Eingaben: Zeichen, Länge, doppelt, Höchstzahl', () => {
    const { cams, data } = setup();
    for (const ok of ['PROBE1', 'cam_2', 'a.b-c', 'x'.repeat(32)]) expect(isCameraId(ok)).toBe(true);
    for (const bad of ['', ' ', 'a b', 'ä', 'x'.repeat(33), '<b>', 'a/b', '..\\x', 'a\nb', 5, null]) {
      expect(isCameraId(bad)).toBe(false);
      expect(cams.add(RELAY, bad as string, '').ok).toBe(false);
    }
    expect(cams.add(RELAY, 'TOR', '  Tor  <b>Nord</b>\n ')).toEqual({ ok: true });
    expect(cams.add(RELAY, 'TOR', 'x')).toEqual({ ok: false, text: 'Diese Kennung ist schon eingetragen.' });
    expect(cams.add(RELAY, 'HOF', 'n'.repeat(80))).toEqual({ ok: true });
    expect(cams.add('relay-2', 'X', '').ok).toBe(false);
    expect(cams.read().cameras).toEqual([
      { id: 'TOR', name: 'Tor <b>Nord</b>', thumbAt: null, open: false },
      { id: 'HOF', name: 'n'.repeat(50), thumbAt: null, open: false },
    ]);
    for (let i = 2; i < CAMERA_LIMIT; i++) expect(cams.add(RELAY, `C${i}`, '').ok).toBe(true);
    expect(cams.add(RELAY, 'ZUVIEL', '').text).toContain(`Mehr als ${CAMERA_LIMIT}`);
    expect(cams.read().cameras).toHaveLength(CAMERA_LIMIT);
    expect(cams.read().max).toBe(CAMERA_LIMIT);
    // dauerhaft je Server in `rust_state` (Schlüssel `desktopCameras`)
    expect(Object.keys(JSON.parse(data.get('desktopCameras')!) as object)).toEqual([RELAY]);
  });

  it('[AK Liste] umbenennen, verschieben, entfernen; nur für den aktiven Server', () => {
    const { cams, state } = setup();
    for (const id of ['A', 'B', 'PTZ']) cams.add(RELAY, id, '');
    expect(cams.read().cameras.map((c) => c.name)).toEqual(['A', 'B', 'PTZ']);
    expect(cams.rename(RELAY, 'B', ' Hof ')).toEqual({ ok: true });
    // leerer Name: wieder die Kennung
    expect(cams.rename(RELAY, 'A', '   ')).toEqual({ ok: true });
    expect(cams.rename(RELAY, 'FEHLT', 'x').ok).toBe(false);
    expect(cams.move(RELAY, 'PTZ', -1)).toEqual({ ok: true });
    expect(cams.move(RELAY, 'A', -1)).toEqual({ ok: true });
    expect(cams.move(RELAY, 'B', 1)).toEqual({ ok: true });
    expect(cams.read().cameras.map((c) => `${c.id}=${c.name}`)).toEqual(['A=A', 'PTZ=PTZ', 'B=Hof']);
    expect(cams.remove(RELAY, 'PTZ')).toEqual({ ok: true });
    expect(cams.remove(RELAY, 'PTZ').ok).toBe(false);
    expect(cams.read().cameras.map((c) => c.id)).toEqual(['A', 'B']);
    state.active = { relayId: 'relay-2', name: 'Anderer' };
    expect(cams.read()).toMatchObject({ relayId: 'relay-2', cameras: [] });
    for (const r of [cams.rename(RELAY, 'A', 'x'), cams.remove(RELAY, 'A'), cams.move(RELAY, 'A', 1)]) {
      expect(r).toEqual({ ok: false, text: 'Dieser Server ist nicht mehr der aktive.' });
    }
    expect(cams.open('main', RELAY, 'A').ok).toBe(false);
    state.active = undefined;
    expect(cams.read()).toMatchObject({ server: null, relayId: null, cameras: [] });
  });

  it('[AK Liste] ein unlesbarer oder fremder Eintrag in der Ablage wird bereinigt', () => {
    const { cams } = setup({
      stored: {
        [RELAY]: [{ id: 'A', name: 'x\ny' }, { id: 'A' }, { id: 'böse id' }, 7, null, { id: 'B', name: 5 }],
        kaputt: 'nein',
      },
    });
    expect(cams.read().cameras.map((c) => `${c.id}=${c.name}`)).toEqual(['A=x y', 'B=B']);
    expect(setup({ stored: [1, 2] }).cams.read().cameras).toEqual([]);
    expect(setup({ stored: 'x' }).cams.read().cameras).toEqual([]);
  });
});

describe('RCP-0036 Abo', () => {
  it('[AK Abo] öffnen abonniert, Bilder kommen an, schließen bestellt ab', async () => {
    const { cams, model, add, run, rays } = setup();
    add('A', 'B');
    expect(cams.frame('main', 0).state).toBe('idle');
    expect(cams.open('main', RELAY, 'FEHLT').ok).toBe(false);
    expect(cams.open('main', RELAY, 'A')).toEqual({ ok: true });
    expect(cams.frame('main', 0)).toMatchObject({ id: 'A', state: 'connecting', text: 'verbindet', image: null });
    await cams.idle();
    expect(model.log).toEqual(['sub A']);
    expect(cams.read().cameras.map((c) => c.open)).toEqual([true, false]);
    // abonniert, aber noch kein Bild
    expect(cams.frame('main', 0)).toMatchObject({ state: 'connecting', text: 'Bild wird aufgebaut', image: null });
    // der Server schickt das Bild in Teilen: gezeigt wird es erst, wenn einmal alle Bildpunkte da waren
    cams.broadcast({ cameraRays: { sampleOffset: 0, rayData: fullImage(7).subarray(0, 3 * 100 + 1) } });
    expect(cams.frame('main', 0)).toMatchObject({ state: 'connecting', text: 'Bild wird aufgebaut', image: null });
    rays(7);
    const f = cams.frame('main', 0);
    expect(f).toMatchObject({ id: 'A', state: 'live', text: 'live', control: { pan: false } });
    expect(f.image).toMatchObject({ width: W, height: H });
    expect(f.image!.data).toBeInstanceOf(Uint8Array);
    expect(f.image!.data.length).toBe(W * H * 4);
    expect([...f.image!.data.slice(0, 4)]).toEqual([255, 25, 25, 255]);
    // kein neueres Bild: nur der Stand
    expect(cams.frame('main', f.seq).image).toBeNull();
    rays(2);
    expect([...cams.frame('main', f.seq).image!.data.slice(0, 4)]).toEqual([76, 178, 255, 255]);
    // ohne neue Bilder: „kein Signal“, das letzte Bild bleibt abrufbar
    await run(STALL_MS, 'main');
    expect(cams.frame('main', 0)).toMatchObject({ state: 'stalled', text: 'kein Signal', lastAt: T0 });
    expect(cams.frame('main', 0).image).not.toBeNull();
    cams.close('main');
    await cams.idle();
    expect(model.log.filter((l) => l !== 'sub A')).toEqual(['unsub']);
    expect(model.active).toBeNull();
    expect(cams.frame('main', 0).state).toBe('idle');
    // Bilder nach dem Abbestellen ändern nichts mehr
    rays(1);
    expect(cams.frame('main', 0).image).toBeNull();
  });

  it('[AK Abo] Wechsel der Kamera: erst abbestellen, dann abonnieren', async () => {
    const { cams, model, add, rays } = setup();
    add('A', 'B');
    cams.open('main', RELAY, 'A');
    await cams.idle();
    rays(7);
    cams.open('main', RELAY, 'B');
    // das Bild der alten Kamera wird nicht mehr gezeigt
    expect(cams.frame('main', 0)).toMatchObject({ id: 'B', state: 'connecting', image: null });
    await cams.idle();
    expect(model.log).toEqual(['sub A', 'unsub', 'sub B']);
    expect(model.replaced).toBe(0);
    expect(model.active).toBe('B');
    expect(cams.frame('main', 0).image).toBeNull();
  });

  it('[AK Wettlauf] schnelles Umschalten A→B→A während des Abonnierens: am Ende genau ein Abo, nie zwei', async () => {
    const { cams, model, add } = setup();
    add('A', 'B');
    const release = model.hold();
    cams.open('main', RELAY, 'A');
    cams.open('main', RELAY, 'B');
    cams.open('main', RELAY, 'A');
    expect(model.log).toEqual(['sub A']);
    release();
    await cams.idle();
    // die Antwort galt der Kamera, die am Ende wieder gewünscht ist: kein weiteres Hin und Her
    expect(model.log).toEqual(['sub A']);
    expect(model.active).toBe('A');
    // noch einmal, diesmal endet es bei B
    const release2 = model.hold();
    cams.open('main', RELAY, 'B');
    await sleep(0);
    cams.open('main', RELAY, 'A');
    cams.open('main', RELAY, 'B');
    release2();
    await cams.idle();
    expect(model.log).toEqual(['sub A', 'unsub', 'sub B']);
    expect(model.replaced).toBe(0);
    expect(model.active).toBe('B');
    expect(model.count('sub')).toBe(model.count('unsub') + 1);
  });

  it('[AK Wettlauf] Schließen während des Abonnierens: das Abo wird danach abbestellt', async () => {
    const { cams, model, add } = setup();
    add('A', 'B');
    const release = model.hold();
    cams.open('main', RELAY, 'A');
    cams.close('main');
    expect(model.log).toEqual(['sub A']);
    release();
    await cams.idle();
    expect(model.log).toEqual(['sub A', 'unsub']);
    expect(model.active).toBeNull();
    // Entfernen der gezeigten Kamera während des Abonnierens
    const release2 = model.hold();
    cams.open('main', RELAY, 'B');
    expect(cams.remove(RELAY, 'B')).toEqual({ ok: true });
    release2();
    await cams.idle();
    expect(model.log).toEqual(['sub A', 'unsub', 'sub B', 'unsub']);
    expect(model.active).toBeNull();
    expect(cams.frame('main', 0).state).toBe('idle');
  });

  it('[AK Fehler] unbekannte Kennung, kein Zugriff, Limit, keine Antwort: verständlich und ohne hängendes Abo', async () => {
    const { cams, model, add, run } = setup();
    add('A', 'GIBTSNICHT');
    cams.open('main', RELAY, 'GIBTSNICHT');
    await cams.idle();
    expect(cams.frame('main', 0)).toMatchObject({
      id: 'GIBTSNICHT',
      state: 'error',
      text: 'Kamera nicht gefunden. Stimmt die Kennung?',
      image: null,
    });
    // der Server hat abgelehnt: es gibt nichts abzubestellen
    expect(model.log).toEqual(['sub GIBTSNICHT']);
    // nicht im Sekundentakt, sondern frühestens nach 10 s erneut
    await run(RETRY_MS - 1000, 'main');
    expect(model.count('sub')).toBe(1);
    await run(1500, 'main');
    expect(model.count('sub')).toBe(2);
    // erneutes Öffnen versucht es sofort
    cams.open('main', RELAY, 'GIBTSNICHT');
    await cams.idle();
    expect(model.count('sub')).toBe(3);

    expect(explain(relayError('permission_denied'))).toBe('Kein Zugriff auf diese Kamera.');
    expect(explain(relayError('rate_limit'))).toBe('Der Server lässt gerade kein weiteres Kamerabild zu.');
    expect(explain(relayError('too_many_subscribers'))).toBe('Der Server lässt gerade kein weiteres Kamerabild zu.');
    expect(explain(relayError('etwas <b>anderes</b>'))).toBe('Der Server lehnt die Kamera ab (etwas <b>anderes</b>).');
    expect(explain(new RustPlusError('UNAVAILABLE', 'keine Antwort vom Relay'))).toBe('Der Server antwortet nicht.');

    // bleibt die Antwort aus, kann das Abo trotzdem bestehen: im Zweifel abbestellen
    model.log.length = 0;
    model.fail = (kind) => (kind === 'sub' ? new RustPlusError('UNAVAILABLE', 'keine Antwort vom Relay') : undefined);
    cams.open('main', RELAY, 'A');
    await cams.idle();
    expect(model.log).toEqual(['sub A', 'unsub']);
    expect(cams.frame('main', 0)).toMatchObject({ state: 'error', text: 'Der Server antwortet nicht.' });
    model.fail = undefined;
    await run(RETRY_MS + 500, 'main');
    expect(cams.frame('main', 0).state).toBe('connecting');
    expect(model.active).toBe('A');
  });

  it('[AK Fehler] unbrauchbare Bildgröße vom Server: abbestellt und gemeldet', async () => {
    for (const size of [{ width: 4000, height: 4000 }, { width: 0, height: 90 }, { width: 160.5, height: 90 }, {}]) {
      const { cams, model, add } = setup();
      add('A');
      model.size = size;
      cams.open('main', RELAY, 'A');
      await cams.idle();
      expect(model.log).toEqual(['sub A', 'unsub']);
      expect(cams.frame('main', 0).state).toBe('error');
      expect(cams.frame('main', 0).text).toContain('kann das Bild dieser Kamera nicht zeigen');
    }
  });

  it('[AK Abo] erneuert das Abo alle 10 s; scheitert das, wird abbestellt und gemeldet', async () => {
    const { cams, model, add, run, rays } = setup();
    add('A');
    cams.open('main', RELAY, 'A');
    await cams.idle();
    rays();
    await run(RENEW_MS * 3 + 500, 'main');
    expect(model.log).toEqual(['sub A', 'sub A', 'sub A', 'sub A']);
    expect(model.replaced).toBe(0);
    // das Bild bleibt über das Erneuern hinweg bestehen
    expect(cams.frame('main', 0).image).not.toBeNull();
    model.fail = (kind) => (kind === 'sub' ? relayError('not_found') : undefined);
    await run(RENEW_MS, 'main');
    expect(model.log.slice(4)).toEqual(['sub A', 'unsub']);
    expect(cams.frame('main', 0)).toMatchObject({ state: 'error', image: null });
  });

  it('[AK Sichtbarkeit] verstecktes Fenster und ausbleibende Fragen lassen das Abo ruhen', async () => {
    const { cams, model, add, run } = setup();
    add('A');
    cams.open('main', RELAY, 'A');
    await cams.idle();
    cams.visible('main', false);
    await cams.idle();
    expect(model.log).toEqual(['sub A', 'unsub']);
    // versteckt fragt die Oberfläche gedrosselt weiter: kein neues Abo
    await run(4000, 'main');
    expect(model.count('sub')).toBe(1);
    // ein anderes Fenster zu verstecken ändert nichts
    cams.visible('main', true);
    await cams.idle();
    cams.visible('minimap', false);
    await run(1000, 'main');
    expect(model.log).toEqual(['sub A', 'unsub', 'sub A']);
    // die Oberfläche fragt nicht mehr (verdeckt, neu geladen, abgestürzt): nach 3 s abbestellt
    await run(VIEW_TIMEOUT_MS + 1000);
    expect(model.log).toEqual(['sub A', 'unsub', 'sub A', 'unsub']);
    expect(model.active).toBeNull();
    await run(30_000);
    expect(model.count('sub')).toBe(2);
    // fragt sie wieder, läuft es weiter
    cams.frame('main', 0);
    await cams.idle();
    expect(model.active).toBe('A');
    // Fenster zu
    cams.gone('main');
    await cams.idle();
    expect(model.active).toBeNull();
    expect(model.count('sub')).toBe(model.count('unsub'));
    expect(cams.frame('main', 0).state).toBe('idle');
  });

  it('[AK Verbindung] Abbruch beendet das Abo ohne Anfrage, nach der Neuverbindung wird neu abonniert', async () => {
    const { cams, model, add, run, rays, state } = setup();
    add('A');
    cams.open('main', RELAY, 'A');
    await cams.idle();
    rays();
    state.connected = false;
    state.conn = undefined;
    model.active = null;
    await run(1000, 'main');
    expect(model.log).toEqual(['sub A']);
    expect(cams.frame('main', 0)).toMatchObject({ state: 'offline', text: 'Keine Verbindung (getrennt)', image: null });
    // Bilder einer alten Verbindung zählen nicht
    rays();
    expect(cams.frame('main', 0).image).toBeNull();
    await run(15_000, 'main');
    expect(model.log).toEqual(['sub A']);
    state.connected = true;
    state.conn = 2;
    cams.connected();
    await cams.idle();
    expect(model.log).toEqual(['sub A', 'sub A']);
    expect(model.active).toBe('A');
    expect(cams.frame('main', 0).state).toBe('connecting');
    rays();
    expect(cams.frame('main', 0).state).toBe('live');
    // nur der WebSocket steht, der Spielserver hat noch nicht geantwortet (`link.connected()` falsch): keine Anfrage
    state.connected = false;
    state.conn = 3;
    await run(2000, 'main');
    expect(model.log).toEqual(['sub A', 'sub A']);
  });

  it('[AK Verbindung] Serverwechsel und App-Ende bestellen ab', async () => {
    const { cams, model, add, state } = setup();
    add('A');
    cams.open('main', RELAY, 'A');
    await cams.idle();
    cams.leaving(true);
    // die Anfrage ist schon unterwegs, bevor der Wechsel die Verbindung schließt
    expect(model.log).toEqual(['sub A', 'unsub']);
    await cams.idle();
    state.active = { relayId: 'relay-2', name: 'Anderer' };
    state.conn = 2;
    expect(cams.frame('main', 0).state).toBe('idle');

    state.active = { relayId: RELAY, name: 'Probe' };
    cams.open('main', RELAY, 'A');
    await cams.idle();
    await cams.stop();
    expect(model.log).toEqual(['sub A', 'unsub', 'sub A', 'unsub']);
    expect(model.active).toBeNull();
    expect(cams.open('main', RELAY, 'A').ok).toBe(false);
    cams.tick();
    await cams.idle();
    expect(model.count('sub')).toBe(2);
  });

  it('[AK Abo] scheitert das Abbestellen, bleibt die App bedienbar', async () => {
    const { cams, model, add, logs } = setup();
    add('A', 'B');
    cams.open('main', RELAY, 'A');
    await cams.idle();
    model.fail = (kind) => (kind === 'unsub' ? new RustPlusError('UNAVAILABLE', 'keine Antwort vom Relay') : undefined);
    cams.open('main', RELAY, 'B');
    await cams.idle();
    expect(model.log).toEqual(['sub A', 'unsub', 'sub B']);
    expect(logs.some((l) => l.includes('abbestellen fehlgeschlagen'))).toBe(true);
    // Kennungen stehen nicht im Log
    expect(logs.join('\n')).not.toMatch(/\b[AB]\b/);
  });

  it('[AK zwei Fenster] höchstens ein Abo; Bilder nur an das Fenster, das die Kamera zeigt', async () => {
    const { cams, model, add, rays } = setup();
    add('A', 'B');
    cams.open('main', RELAY, 'A');
    await cams.idle();
    rays();
    expect(cams.frame('main', 0).image).not.toBeNull();
    expect(cams.frame('minimap', 0)).toMatchObject({ id: null, state: 'idle', image: null });
    expect(cams.input('minimap', 1, 0).ok).toBe(false);
    cams.close('minimap');
    await cams.idle();
    expect(model.active).toBe('A');
    // das andere Fenster übernimmt: dieselbe Kamera ohne neues Abo, eine andere mit Wechsel
    cams.open('minimap', RELAY, 'A');
    await cams.idle();
    expect(model.log).toEqual(['sub A']);
    expect(cams.frame('main', 0)).toMatchObject({ state: 'idle', image: null });
    expect(cams.frame('minimap', 0).image).not.toBeNull();
    cams.open('main', RELAY, 'B');
    await cams.idle();
    expect(model.log).toEqual(['sub A', 'unsub', 'sub B']);
    expect(cams.frame('minimap', 0).state).toBe('idle');
    cams.gone('minimap');
    await cams.idle();
    expect(model.active).toBe('B');
  });
});

describe('RCP-0036 Bild und Speicher', () => {
  it('[AK Speicher] unbrauchbare Broadcasts werden verworfen; das Bild wächst nie', async () => {
    const { cams, model, add } = setup();
    add('A');
    cams.open('main', RELAY, 'A');
    await cams.idle();
    cams.broadcast({ cameraRays: { sampleOffset: 0, rayData: 'text' } });
    cams.broadcast({ cameraRays: { sampleOffset: 0, rayData: [1, 2, 3] } });
    cams.broadcast({ cameraRays: { sampleOffset: 0, rayData: new Uint8Array(RAYS_MAX_BYTES + 1) } });
    // unbekannte Form, bereichskodiert ohne Zahl der Strahlen, unmögliche Zahl, krumme Länge, Rauschen
    cams.broadcast({ cameraRays: { sampleOffset: 0, rayData: Uint8Array.from([2, 0, 0, 0]) } });
    cams.broadcast({ cameraRays: { sampleOffset: 0, rayData: Uint8Array.from([0, 1, 2, 3, 4, 5, 6, 7]) } });
    cams.broadcast({ cameraRays: { sampleOffset: 0, sampleCount: 100_000, rayData: fullImage(1) } });
    cams.broadcast({ cameraRays: { sampleOffset: 0, sampleCount: 1.5, rayData: fullImage(1) } });
    cams.broadcast({ cameraRays: { sampleOffset: 0, rayData: fullImage(1).subarray(0, 30) } });
    cams.broadcast({ cameraRays: { sampleOffset: 0, sampleCount: 160, rayData: new Uint8Array(4000).fill(0x5a, 1) } });
    cams.broadcast({ cameraRays: null });
    cams.broadcast({ teamChanged: {} });
    // nichts davon ändert das Bild; nach mehreren unlesbaren Broadcasts in Folge sagt die Live-Ansicht es
    expect(cams.frame('main', 0)).toMatchObject({
      state: 'stalled',
      text: 'Bilddaten nicht lesbar',
      image: null,
      seq: 0,
    });
    // `sampleOffset` 0 lässt Protobuf weg
    cams.broadcast({ cameraRays: { rayData: Buffer.from(fullImage(7)) } });
    expect(cams.frame('main', 0).seq).toBe(1);
    for (let i = 0; i < 2000; i++) {
      cams.broadcast({ cameraRays: { sampleOffset: i * 7, rayData: fullImage(i % 8).subarray(0, 61) } });
    }
    const f = cams.frame('main', 0);
    expect(f.seq).toBe(2001);
    expect(f.image!.data.length).toBe(W * H * 4);
    // jede Antwort ist eine eigene Kopie (spätere Broadcasts ändern sie nicht)
    const copy = [...f.image!.data];
    cams.broadcast({ cameraRays: { sampleOffset: 0, rayData: fullImage(2) } });
    expect([...f.image!.data]).toEqual(copy);
    expect(model.log).toEqual(['sub A']);
  });

  it('[AK Vorschau] letztes Bild je Kamera: nach einem ganzen Bild gemerkt, auch als Datei; entfernt mit der Kamera', async () => {
    const dir = tmp();
    const noLog = () => {};
    const cache = fileThumbCache(dir, noLog);
    const { cams, add, rays, state } = setup({ thumbs: cache });
    add('A', 'B');
    expect(cams.thumb(RELAY, 'A')).toBeNull();
    cams.open('main', RELAY, 'A');
    await cams.idle();
    // ein Teil eines Bildes taugt noch nicht als Vorschau
    cams.broadcast({ cameraRays: { sampleOffset: 0, rayData: fullImage(7).subarray(0, 31) } });
    cams.close('main');
    await cams.idle();
    expect(cams.read().cameras[0]!.thumbAt).toBeNull();
    expect(readdirSync(dir)).toEqual([]);
    cams.open('main', RELAY, 'A');
    await cams.idle();
    state.t += 5000;
    const before = state.changes;
    rays(7);
    // schon beim ersten ganzen Bild, nicht erst beim Schließen
    expect(cams.read().cameras[0]!.thumbAt).toBe(T0 + 5000);
    expect(state.changes).toBe(before + 1);
    state.t += 1000;
    rays(2);
    cams.close('main');
    await cams.idle();
    expect(cams.read().cameras.map((c) => c.thumbAt)).toEqual([T0 + 6000, null]);
    const thumb = cams.thumb(RELAY, 'A')!;
    expect(thumb).toMatchObject({ width: W, height: H, at: T0 + 6000 });
    expect([...thumb.data.slice(0, 4)]).toEqual([76, 178, 255, 255]);
    // der Dateiname ist ein Hash, nicht die Kennung
    expect(readdirSync(dir)).toEqual([`${thumbKey(RELAY, 'A')}.bin`]);
    // ein neuer Start liest es aus der Datei
    const again = setup({ thumbs: fileThumbCache(dir, noLog) });
    again.add('A');
    expect(again.cams.read().cameras[0]!.thumbAt).toBe(T0 + 6000);
    expect(again.cams.thumb(RELAY, 'A')).toMatchObject({ width: W, height: H });
    expect(again.cams.thumb(RELAY, 'B')).toBeNull();
    expect(again.cams.thumb('relay-2', 'A')).toBeNull();
    // unbrauchbare Dateien gelten als „kein Bild“
    const file = path.join(dir, `${thumbKey(RELAY, 'A')}.bin`);
    for (const bytes of [Buffer.from('kaputt'), Buffer.alloc(16 + W * H * 4), readFileSync(file).subarray(0, 100)]) {
      writeFileSync(file, bytes);
      expect(cache.load(thumbKey(RELAY, 'A'))).toBeUndefined();
    }
    expect(cams.remove(RELAY, 'A')).toEqual({ ok: true });
    expect(existsSync(file)).toBe(false);
    expect(cams.thumb(RELAY, 'A')).toBeNull();
  });

  it('[AK Aufzeichnung] nur Maße, Strahlen und Zahl der Objekte; abspielbar; keine Namen, keine Kennung', async () => {
    const dir = tmp();
    const logs: string[] = [];
    const recorder = createCameraRecorder(
      dir,
      () => T0,
      (_a, text) => void logs.push(text),
    );
    const { cams, model, add } = setup({ record: recorder });
    model.flags.GEHEIM1 = 0;
    add('GEHEIM1');
    cams.open('main', RELAY, 'GEHEIM1');
    await cams.idle();
    // zwei Broadcasts, wie sie ein Server schickt: bereichskodiert mit Zahl der Strahlen, der zweite ab Stelle 100
    const pattern = samplePattern(W, H);
    const scene = (x: number, y: number) => packRay(100 + x + 2 * y, 40 + (x % 3), 6);
    const parts = [
      { sampleOffset: 0, sampleCount: 100 },
      { sampleOffset: 100, sampleCount: 60 },
    ].map((part) => ({
      ...part,
      rayData: encodeRays(sampleScene(pattern, part.sampleOffset, part.sampleCount, scene), part.sampleOffset, pattern),
    }));
    expect(parts.map((part) => part.rayData[0])).toEqual([0, 0]);
    for (const part of parts) {
      cams.broadcast({
        cameraRays: {
          verticalFov: 65,
          distance: 250,
          sampleJitter: 0.5,
          jitterSeed: 4711,
          ...part,
          entities: [
            { entityId: 1, type: 'Player', name: 'Fremder Spieler', position: { x: 12.5, y: 3, z: 99.25 } },
            { entityId: 2, type: 'Tree', position: { x: 1, y: 2, z: 3 } },
            { entityId: 3, type: 'Tree' },
          ],
        },
      });
    }
    const files = readdirSync(dir);
    expect(files, logs.join('|')).toHaveLength(1);
    const text = readFileSync(path.join(dir, files[0]!), 'utf8');
    const lines = text
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(lines[0]).toMatchObject({ t: 'info', width: W, height: H, controlFlags: 0, farPlane: 250, version: 1 });
    expect(lines[1]).toMatchObject({
      t: 'rays',
      sampleOffset: 0,
      sampleCount: 100,
      sampleJitter: 0.5,
      jitterSeed: 4711,
      verticalFov: 65,
      entities: { Player: 1, Tree: 2 },
    });
    expect(lines[2]).toMatchObject({ t: 'rays', sampleOffset: 100, sampleCount: 60 });
    // die Live-Ansicht erfährt nur die Zahl der Spieler
    expect(cams.frame('main', 0)).toMatchObject({ players: 1 });
    expect(
      JSON.stringify(cams.frame('main', 0), (_k, v: unknown) => (v instanceof Uint8Array ? 'bytes' : v)),
    ).not.toContain('Fremder');
    expect(text).not.toContain('Fremder');
    expect(text).not.toContain('GEHEIM1');
    expect(text).not.toContain('12.5');
    expect(text).not.toContain(RELAY);
    expect(files[0]).not.toContain('GEHEIM1');
    // abspielen ergibt dasselbe Bild wie direktes Dekodieren
    const direct = createRayImage(W, H);
    for (const part of parts) applyRays(direct, part.sampleOffset, part.rayData, part.sampleCount);
    expect(isComplete(direct)).toBe(true);
    const replayed = replayRecording(text)!;
    expect(replayed).toMatchObject({ rays: 2, bad: 0 });
    expect(Buffer.from(replayed.image.rgba).equals(Buffer.from(direct.rgba))).toBe(true);
    // eine verfälschte Zeile zählt als unlesbar, statt das Abspielen abzubrechen
    const broken = text.replace(/"sampleCount":100/, '"sampleCount":99999');
    expect(replayRecording(broken)).toMatchObject({ rays: 2, bad: 1 });
    expect(replayRecording('kein json\n{"t":"rays"}')).toBeUndefined();
    expect(logs.join('\n')).toContain('Kamera-Aufzeichnung');
  });
});

describe('RCP-0036 Steuerung', () => {
  it('[AK Steuerung] Positivliste: schwenkbar sind genau „Maus“ (2) und „Maus + Feuern“ (10, echte PTZ-Kamera); alles andere nur ansehen', () => {
    // RCP-0040: 10 meldet laut RustPlusApi eine echte PTZ-Kamera (das Feuern-Bit ist ihr Zoom); die Liste nennt
    // exakte Werte, keine Bits
    expect(PAN_FLAGS).toEqual([2, 10]);
    expect(controlsOf(2)).toEqual({ pan: true, note: null });
    expect(controlsOf(2 | 8)).toEqual({ pan: true, note: null });
    expect(controlsOf(0)).toEqual({ pan: false, note: null });
    const view = { pan: false, note: 'Nur Ansicht: Die App schwenkt nur reine Kameras.' };
    // Maus mit Sprinten/Ducken, mit einem unbekannten Bit, Feuern allein, Drohne (alt 7, neu 15), Bewegung allein,
    // Maus + Feuern mit jedem weiteren Bit
    for (const other of [2 | 4, 2 | 64, 8, 1 | 2 | 4, 1 | 2 | 4 | 8, 1, 4, 64, 1 << 20, -1 & ~48, 2 | 1024]) {
      expect(controlsOf(other), String(other)).toEqual(view);
    }
    for (const more of [1 | 2 | 8, 2 | 4 | 8, 2 | 8 | 64, 2 | 8 | 1024, 2 | 8 | (1 << 20)]) {
      expect(controlsOf(more), String(more)).toEqual(view);
    }
    // über alle kleinen Werte: schwenkbar sind genau die zwei der Liste
    const pannable = [];
    for (let flags = -8; flags < 4096; flags++) if (controlsOf(flags).pan) pannable.push(flags);
    expect(pannable).toEqual([2, 10]);
    for (const turret of [32, 2 | 32, 2 | 8 | 16 | 32, 2 | 16, 2 | 8 | 16, 2 | 8 | 32, 16, 63, -1]) {
      expect(controlsOf(turret), String(turret)).toEqual({
        pan: false,
        note: 'Nur Ansicht: Geschütze steuert die App nicht.',
      });
    }
    // es gibt keinen Zoom mehr
    for (let flags = 0; flags < 128; flags++) expect(Object.keys(controlsOf(flags))).toEqual(['pan', 'note']);
  });

  it('[AK Steuerung] Schwenken gedrosselt auf 5 je Sekunde, Bewegungen zusammengefasst und begrenzt', async () => {
    const { cams, model, add, run, rays } = setup();
    add('A', 'PTZ');
    cams.open('main', RELAY, 'A');
    await cams.idle();
    expect(cams.input('main', 1, 0)).toEqual({ ok: false, text: 'Diese Kamera lässt sich nicht schwenken.' });
    expect('zoom' in cams).toBe(false);
    cams.open('main', RELAY, 'PTZ');
    // noch nicht abonniert
    expect(cams.input('main', 1, 0)).toEqual({ ok: false, text: 'Keine Kamera offen.' });
    await cams.idle();
    await run(SWITCH_QUIET_MS, 'main');
    rays();
    expect(cams.frame('main', 0).control).toEqual({ pan: true });
    model.log.length = 0;
    // 30 Eingaben in einer Sekunde
    for (let i = 0; i < 30; i++) {
      expect(cams.input('main', 1, -0.5)).toEqual({ ok: true });
      if (i % 3 === 2) await run(100, 'main');
    }
    await run(INPUT_MS * 2, 'main');
    const inputs = model.log.filter((l) => l.startsWith('input'));
    expect(inputs.length).toBeGreaterThanOrEqual(4);
    expect(inputs.length).toBeLessThanOrEqual(6);
    // nichts geht verloren, keine Taste gedrückt
    const sum = inputs.map((l) => l.split(' ').map(Number)).reduce((a, p) => [a[0]! + p[2]!, a[1]! + p[3]!], [0, 0]);
    expect(sum).toEqual([30, -15]);
    expect(model.buttons).toHaveLength(inputs.length);
    // riesige und unbrauchbare Werte
    model.log.length = 0;
    await run(INPUT_MS, 'main');
    cams.input('main', 1e9, -1e9);
    cams.input('main', 1e9, -1e9);
    expect(cams.input('main', Number.NaN, 0).ok).toBe(false);
    expect(cams.input('main', 0, Infinity).ok).toBe(false);
    await run(INPUT_MS * 2, 'main');
    expect(model.log.filter((l) => l.startsWith('input'))).toEqual(['input 0 30 -30']);
    // Wechsel der Kamera: ausstehende Eingaben der alten gehen nicht an die neue
    model.log.length = 0;
    cams.input('main', 5, 5);
    cams.input('main', 5, 5);
    cams.open('main', RELAY, 'A');
    await cams.idle();
    await run(INPUT_MS * 3, 'main');
    expect(model.log.filter((l) => l.startsWith('input')).length).toBeLessThanOrEqual(1);
    expect(model.active).toBe('A');
  });

  it('[AK Erneuern] wird die Kennung beim Erneuern zum Geschütz, baut die App das Abo neu auf und steuert nicht mehr', async () => {
    const { cams, model, add, run, rays } = setup();
    add('PTZ');
    cams.open('main', RELAY, 'PTZ');
    await cams.idle();
    rays(7);
    expect(cams.frame('main', 0)).toMatchObject({ state: 'live', control: { pan: true }, note: null });
    expect(cams.input('main', 1, 1).ok).toBe(true);
    await run(INPUT_MS * 2, 'main');
    expect(model.count('input')).toBe(1);
    // im Spiel trägt jetzt ein Geschütz diese Kennung, mit anderem Bild
    model.flags.PTZ = 2 | 8 | 16 | 32;
    model.size = { width: 8, height: 6 };
    await run(RENEW_MS + 1000, 'main');
    // erneuert, abbestellt, neu abonniert: neues Bild, keine Steuerung
    expect(model.log.filter((l) => !l.startsWith('input'))).toEqual(['sub PTZ', 'sub PTZ', 'unsub', 'sub PTZ']);
    expect(cams.frame('main', 0)).toMatchObject({
      control: { pan: false },
      note: 'Nur Ansicht: Geschütze steuert die App nicht.',
      image: null,
    });
    expect(cams.input('main', 1, 1).ok).toBe(false);
    await run(SWITCH_QUIET_MS + 2000, 'main');
    expect(model.count('input')).toBe(1);
    rays(2, 0, { w: 8, h: 6 });
    expect(cams.frame('main', 0).image).toMatchObject({ width: 8, height: 6 });
    // unverändert erneuert: kein Neuaufbau
    const before = model.log.length;
    await run(RENEW_MS, 'main');
    expect(model.log.slice(before)).toEqual(['sub PTZ']);
  });

  it('[AK Erneuern] nennt der Server beim Erneuern keine Angaben mehr, ist die Steuerung gesperrt', async () => {
    const { cams, model, add, run, rays } = setup();
    add('PTZ');
    cams.open('main', RELAY, 'PTZ');
    await cams.idle();
    rays();
    expect(cams.input('main', 4, 0).ok).toBe(true);
    model.noInfo = true;
    await run(RENEW_MS + 500, 'main');
    expect(cams.frame('main', 0)).toMatchObject({
      control: { pan: false },
      note: 'Nur Ansicht: Der Server nennt die Steuerung nicht mehr.',
    });
    expect(cams.input('main', 1, 0).ok).toBe(false);
    const sent = model.count('input');
    await run(2000, 'main');
    expect(model.count('input')).toBe(sent);
    // das Abo selbst läuft weiter
    expect(model.log.filter((l) => l === 'unsub')).toEqual([]);
  });

  it('[AK kein Feuern] echte PTZ-Kamera (Maus + Feuern): schwenkbar, aber nie mit einer Taste', async () => {
    const { cams, model, add, run, rays } = setup();
    model.flags.PTZ10 = 2 | 8;
    add('PTZ10');
    cams.open('main', RELAY, 'PTZ10');
    await cams.idle();
    rays();
    expect(cams.frame('main', 0)).toMatchObject({ state: 'live', control: { pan: true }, note: null });
    for (let i = 0; i < 12; i++) {
      expect(cams.input('main', 2, -1).ok).toBe(true);
      await run(100, 'main');
    }
    await run(INPUT_MS * 2, 'main');
    expect(model.count('input')).toBeGreaterThan(2);
    // das Feuern-Bit der Kamera ändert nichts: jede Meldung trägt nur die Blickrichtung
    expect(model.buttons.length).toBe(model.count('input'));
    expect(model.buttons.every((b) => b === 0)).toBe(true);
    // wird die Kennung beim Erneuern zur Drohne mit Feuern-Bit (15), ist es vorbei
    model.flags.PTZ10 = 1 | 2 | 4 | 8;
    const sent = model.count('input');
    await run(RENEW_MS + 1500, 'main');
    expect(cams.frame('main', 0).control).toEqual({ pan: false });
    expect(cams.input('main', 3, 3).ok).toBe(false);
    await run(1000, 'main');
    expect(model.count('input')).toBe(sent);
  });

  it('[AK kein Feuern] Geschütz, Drohne und Kameras mit weiteren Bits: gar keine Eingabe', async () => {
    const { cams, model, add, run, rays } = setup();
    // Drohne laut Quelle auf neuem Stand des Servers (Bewegung, Maus, Sprinten/Ducken, Feuern)
    model.flags.FEUER = 1 | 2 | 4 | 8;
    model.flags.FREMD = 2 | 64;
    add('TURM', 'DROHNE', 'FEUER', 'FREMD');
    cams.open('main', RELAY, 'TURM');
    await cams.idle();
    rays();
    expect(cams.frame('main', 0)).toMatchObject({
      state: 'live',
      control: { pan: false },
      note: 'Nur Ansicht: Geschütze steuert die App nicht.',
    });
    for (const id of ['TURM', 'DROHNE', 'FEUER', 'FREMD']) {
      cams.open('main', RELAY, id);
      await run(1200, 'main');
      expect(model.active).toBe(id);
      expect(cams.frame('main', 0).control).toEqual({ pan: false });
      expect(cams.input('main', 3, 3).ok).toBe(false);
      await run(600, 'main');
    }
    expect(model.count('input')).toBe(0);
    expect(model.buttons).toEqual([]);
  });

  it('[AK kein Feuern] im Quelltext der App kann kein `cameraInput` mit einer Taste entstehen', () => {
    const root = path.resolve(import.meta.dirname, '../apps/desktop/src');
    const files = (readdirSync(root, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f));
    expect(files.length).toBeGreaterThan(30);
    const read = (f: string) => readFileSync(path.join(root, f), 'utf8');
    // genau eine Stelle baut die Anfrage, mit fester 0 und ohne Parameter für Tasten
    const builders = files.filter((f) => /cameraInput:\s*\{/.test(read(f)));
    expect(builders).toEqual([path.join('main', 'cameras.ts')]);
    const src = read(builders[0]!);
    expect(src.match(/cameraInput:\s*\{/g)).toHaveLength(1);
    expect(src).toContain(
      'const inputBody = (dx: number, dy: number) => ({ cameraInput: { buttons: 0, mouseDelta: { x: dx, y: dy } } });',
    );
    // `buttons` kommt im Kamera-Code nur dort (und in Kommentaren) vor, nie als Variable oder Parameter
    const code = src
      .split('\n')
      .filter((l) => !/^\s*(\/\/|\/?\*)/.test(l))
      .join('\n');
    expect(code.match(/\bbuttons\b/g)).toHaveLength(1);
    // jede Anfrage an den Server im Kamera-Modul ist eine der drei bekannten
    const requests: string[] = [];
    for (const m of code.matchAll(/servers\.request\(/g)) {
      // bis zur schließenden Klammer des Aufrufs
      const from = m.index + m[0].length;
      let at = from;
      for (let depth = 1; depth > 0; at++) depth += code[at] === '(' ? 1 : code[at] === ')' ? -1 : 0;
      requests.push(code.slice(from, at - 1).replace(/\s+/g, ' '));
    }
    expect(requests).toHaveLength(5);
    expect([...new Set(requests)].sort()).toEqual([
      'body',
      'subscribeBody(s.id, s.conn)',
      'subscribeBody(t.id, conn)',
      '{ cameraUnsubscribe: {} }',
    ]);
    // RCP-0040: genau eine Stelle baut ein `cameraSubscribe`, immer mit der festen Version, nie mit `skipRays`
    expect(code.match(/cameraSubscribe:\s*\{/g)).toHaveLength(1);
    expect(code).toMatch(/cameraSubscribe:\s*\{\s*cameraId: id,\s*version: CAMERA_VERSION,/);
    expect(code).toContain('export const CAMERA_VERSION = 1;');
    expect(code).not.toMatch(/skipRays/);
    expect(code).toMatch(/const body = inputBody\(s\.pend\.dx, s\.pend\.dy\);/);
    expect(code.match(/inputBody\(/g)).toHaveLength(1);
    // Oberfläche, Brücke, Preload und Typen kennen weder Tasten noch Zoom der Kamera
    for (const f of files) {
      const text = read(f);
      if (f === path.join('main', 'fake.ts')) continue;
      expect(text, f).not.toMatch(/FIRE_PRIMARY|BUTTON_PRIMARY/);
      expect(text, f).not.toMatch(/cameraZoom|camera-zoom|controls\.zoom|\bheld\b/);
    }
    for (const f of [
      'renderer/cameras.tsx',
      'renderer/views/CamerasSection.tsx',
      'preload/index.ts',
      'main/bridge.ts',
    ]) {
      expect(read(f), f).not.toMatch(/\bbuttons\b|zoom|\b1024\b/i);
    }
    // die Zahl der Zoom-Taste (1024) steht weder im Kamera-Modul noch in den Typen der Brücke
    expect(src).not.toMatch(/\b1024\b/);
    expect(read('shared/api.ts')).not.toMatch(/\b1024\b/);
  });
});

describe('RCP-0036 Nacharbeit', () => {
  it('[N4] `leaving` und `stop` während eines laufenden `cameraSubscribe`: sofort abbestellt, die späte Antwort gilt nicht', async () => {
    for (const end of ['leaving', 'stop'] as const) {
      const { cams, model, add, rays } = setup();
      add('A');
      const release = model.hold();
      cams.open('main', RELAY, 'A');
      expect(model.log).toEqual(['sub A']);
      if (end === 'leaving') cams.leaving(true);
      else void cams.stop();
      // ohne auf die Antwort zu warten: beim Server kommt das Abbestellen nach dem Abo an
      expect(model.log).toEqual(['sub A', 'unsub']);
      release();
      await cams.idle();
      await sleep(0);
      await cams.idle();
      // die verspätete Antwort macht kein Abo mehr daraus
      expect(cams.frame('main', 0).state).toBe('idle');
      rays();
      expect(cams.frame('main', 0).image).toBeNull();
      expect(model.count('sub')).toBe(1);
    }
  });

  it('[N4] `leaving` und `stop` während des Erneuerns; `leaving(false)` nimmt das Abo danach wieder auf', async () => {
    for (const end of ['leaving', 'stop', 'keep'] as const) {
      const { cams, model, add, run, state } = setup();
      add('A');
      cams.open('main', RELAY, 'A');
      await cams.idle();
      const release = model.hold();
      state.t += RENEW_MS;
      cams.frame('main', 0);
      await sleep(0);
      expect(model.log).toEqual(['sub A', 'sub A']);
      if (end === 'leaving') cams.leaving(true);
      else if (end === 'keep') cams.leaving(false);
      else void cams.stop();
      expect(model.log).toEqual(['sub A', 'sub A', 'unsub']);
      release();
      await cams.idle();
      await sleep(0);
      await cams.idle();
      if (end === 'keep') {
        // die Ansicht bleibt gewünscht: steht die Verbindung danach noch, wird neu abonniert (nicht im selben Zug)
        await run(1500, 'main');
        expect(model.log).toEqual(['sub A', 'sub A', 'unsub', 'sub A']);
        expect(cams.frame('main', 0).id).toBe('A');
      } else {
        await run(1500);
        expect(model.log).toEqual(['sub A', 'sub A', 'unsub']);
        expect(cams.frame('main', 0).state).toBe('idle');
      }
    }
  });

  it('[N4] `leaving` ohne laufenden Abgleich bestellt sofort ab; ohne Abo und ohne Verbindung geschieht nichts', async () => {
    const { cams, model, add, state } = setup();
    add('A');
    cams.leaving(true);
    expect(model.log).toEqual([]);
    cams.open('main', RELAY, 'A');
    await cams.idle();
    cams.leaving(false);
    expect(model.log).toEqual(['sub A', 'unsub']);
    await cams.idle();
    state.connected = false;
    state.conn = undefined;
    cams.leaving(true);
    expect(model.log.filter((l) => l === 'unsub')).toHaveLength(1);
  });

  it('[N7] späte Broadcasts der alten Kamera zählen nach dem Umschalten nicht ins neue Bild und Vorschaubild', async () => {
    const { cams, model, add, run, rays } = setup();
    add('A', 'B');
    cams.open('main', RELAY, 'A');
    await cams.idle();
    // erstes Abo: keine Schonzeit
    rays(7);
    expect(cams.frame('main', 0).image).not.toBeNull();
    cams.open('main', RELAY, 'B');
    await cams.idle();
    expect(model.active).toBe('B');
    // ein ganzes Bild der alten Kamera trifft noch ein
    rays(7);
    expect(cams.frame('main', 0)).toMatchObject({ id: 'B', image: null, players: null, lastAt: null });
    expect(cams.read().cameras.find((c) => c.id === 'B')!.thumbAt).toBeNull();
    await run(SWITCH_QUIET_MS, 'main');
    rays(2);
    expect([...cams.frame('main', 0).image!.data.slice(0, 4)]).toEqual([76, 178, 255, 255]);
    expect(cams.thumb(RELAY, 'B')).toMatchObject({ width: W, height: H });
    expect([...cams.thumb(RELAY, 'B')!.data.slice(0, 4)]).toEqual([76, 178, 255, 255]);
  });

  it('[N8] wiederholtes Öffnen im Fehlerzustand und schnelles Hin und Her ergeben keine Abo-Flut', async () => {
    const { cams, model, add, run } = setup();
    add('X1', 'X2', 'A');
    for (let i = 0; i < 200; i++) {
      cams.open('main', RELAY, i % 2 ? 'X1' : 'X2');
      await cams.idle();
    }
    expect(model.count('sub')).toBe(SUBSCRIBE_BURST);
    for (let i = 0; i < 50; i++) {
      cams.open('main', RELAY, 'X1');
      cams.open('main', RELAY, 'X2');
      await run(100, 'main');
    }
    // 5 s: höchstens eines je Sekunde dazu
    expect(model.count('sub')).toBeLessThanOrEqual(SUBSCRIBE_BURST + 5);
    expect(model.count('sub')).toBeGreaterThanOrEqual(SUBSCRIBE_BURST + 4);
    // der Vorrat füllt sich wieder: eine gute Kamera läuft danach normal an
    await run(4000);
    cams.open('main', RELAY, 'A');
    await cams.idle();
    expect(model.active).toBe('A');
  });

  it('[N9] derselbe Fehler steht nur einmal im Log, ein anderer wieder', async () => {
    const { cams, model, add, run, logs } = setup();
    add('WEG');
    cams.open('main', RELAY, 'WEG');
    await run(RETRY_MS * 4 + 1000, 'main');
    expect(model.count('sub')).toBeGreaterThanOrEqual(4);
    expect(logs.filter((l) => l.includes('fehlgeschlagen'))).toHaveLength(1);
    model.fail = () => relayError('access_denied');
    await run(RETRY_MS * 2 + 1000, 'main');
    expect(logs.filter((l) => l.includes('fehlgeschlagen'))).toHaveLength(2);
    model.fail = undefined;
    await run(RETRY_MS * 2 + 1000, 'main');
    expect(logs.filter((l) => l.includes('fehlgeschlagen'))).toHaveLength(3);
  });

  it('[N5] Bildgröße: höchstens 320 × 320, also höchstens 409 600 Bytes je Bild über die Brücke', async () => {
    const { cams, model, add } = setup();
    add('A');
    model.size = { width: 320, height: 320 };
    cams.open('main', RELAY, 'A');
    await cams.idle();
    cams.broadcast({ cameraRays: { rayData: fullImage(3, 320, 320) } });
    expect(fullImage(3, 320, 320).length).toBeLessThan(RAYS_MAX_BYTES);
    expect(cams.frame('main', 0).image!.data.length).toBe(409_600);
    const big = setup();
    big.add('A');
    big.model.size = { width: 321, height: 320 };
    big.cams.open('main', RELAY, 'A');
    await big.cams.idle();
    expect(big.cams.frame('main', 0).state).toBe('error');
    expect(big.model.log).toEqual(['sub A', 'unsub']);
  });

  it('[Vorschau] Datei über der Grenze oder mit Maßen 0 im Kopf gilt als „kein Bild“', () => {
    const dir = tmp();
    const cache = fileThumbCache(dir, () => {});
    const key = thumbKey(RELAY, 'A');
    const file = path.join(dir, `${key}.bin`);
    const head = (w: number, h: number) => {
      const b = Buffer.alloc(16);
      b.write('RCC1', 0, 'latin1');
      b.writeUInt16LE(w, 4);
      b.writeUInt16LE(h, 6);
      b.writeDoubleLE(T0, 8);
      return b;
    };
    writeFileSync(file, Buffer.concat([head(2, 2), Buffer.alloc(16, 9)]));
    expect(cache.load(key)).toMatchObject({ at: T0, image: { width: 2, height: 2 } });
    // Maße 0, Maße passen nicht zur Länge, Zeitpunkt unbrauchbar
    writeFileSync(file, Buffer.concat([head(0, 0), Buffer.alloc(16)]));
    expect(cache.load(key)).toBeUndefined();
    writeFileSync(file, head(0, 0));
    expect(cache.load(key)).toBeUndefined();
    writeFileSync(file, Buffer.concat([head(2, 3), Buffer.alloc(16)]));
    expect(cache.load(key)).toBeUndefined();
    const nan = head(2, 2);
    nan.writeDoubleLE(Number.NaN, 8);
    writeFileSync(file, Buffer.concat([nan, Buffer.alloc(16)]));
    expect(cache.load(key)).toBeUndefined();
    // größer als das größte Vorschaubild (320 × 180): gar nicht erst gelesen
    writeFileSync(file, Buffer.concat([head(320, 181), Buffer.alloc(320 * 181 * 4)]));
    expect(cache.load(key)).toBeUndefined();
    writeFileSync(file, Buffer.concat([head(320, 180), Buffer.alloc(320 * 180 * 4)]));
    expect(cache.load(key)).toMatchObject({ image: { width: 320, height: 180 } });
    expect(cache.load('fehlt')).toBeUndefined();
  });
});

describe('RCP-0036 Brücke', () => {
  function bridge() {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const calls: unknown[][] = [];
    const note =
      (name: string, result: unknown = { ok: true }) =>
      (...args: unknown[]) => (calls.push([name, ...args]), result);
    const deps = {
      cameras: {
        read: note('read'),
        add: note('add'),
        rename: note('rename'),
        remove: note('remove'),
        move: note('move'),
        thumb: note('thumb', null),
        open: note('open'),
        close: note('close', undefined),
        frame: note('frame', { id: null }),
        input: note('input'),
      },
      trusted: (event: unknown) => (event as { from?: string }).from !== 'fremd',
      viewer: (event: unknown) => {
        const from = (event as { from?: string }).from;
        return from === 'main' || from === 'minimap' ? from : undefined;
      },
    };
    registerBridge({ handle: (c, l) => void handlers.set(c, l) }, deps as never);
    const call = (channel: string, from: string, ...args: unknown[]) => handlers.get(channel)!({ from }, ...args);
    return { call, calls };
  }
  const bad = { ok: false, text: 'Ungültige Eingabe.' };

  it('[AK Brücke] Eingaben werden geprüft', () => {
    const { call, calls } = bridge();
    expect(call(CHANNELS.addCamera, 'main', 'r', 'PROBE1', 'Tor')).toEqual({ ok: true });
    expect(call(CHANNELS.renameCamera, 'main', 'r', 'PROBE1', 'Hof')).toEqual({ ok: true });
    expect(call(CHANNELS.moveCamera, 'main', 'r', 'PROBE1', -1)).toEqual({ ok: true });
    expect(call(CHANNELS.removeCamera, 'main', 'r', 'PROBE1')).toEqual({ ok: true });
    expect(call(CHANNELS.cameraThumb, 'main', 'r', 'PROBE1')).toBeNull();
    expect(calls.map((c) => c[0])).toEqual(['add', 'rename', 'move', 'remove', 'thumb']);
    calls.length = 0;
    for (const args of [
      [CHANNELS.addCamera, '', 'A', ''],
      [CHANNELS.addCamera, 'r', 5, ''],
      [CHANNELS.addCamera, 'r', 'x'.repeat(201), ''],
      [CHANNELS.addCamera, 'r', 'A', null],
      [CHANNELS.addCamera, 'r', 'A', 'n'.repeat(201)],
      [CHANNELS.renameCamera, 'r', 'a b', 'x'],
      [CHANNELS.renameCamera, 'r', 'A', 7],
      [CHANNELS.removeCamera, 'r', '<b>'],
      [CHANNELS.removeCamera, 5, 'A'],
      [CHANNELS.moveCamera, 'r', 'A', 2],
      [CHANNELS.moveCamera, 'r', 'A', '1'],
      [CHANNELS.openCamera, 'r', 'a/b'],
      [CHANNELS.openCamera, 'x'.repeat(201), 'A'],
      [CHANNELS.cameraInput, 1, 'x'],
      [CHANNELS.cameraInput, Number.NaN, 0],
      [CHANNELS.cameraInput, 0, 101],
      [CHANNELS.cameraInput, Infinity, 0],
    ] as [string, ...unknown[]][]) {
      expect(call(args[0], 'main', ...args.slice(1)), JSON.stringify(args)).toEqual(bad);
    }
    expect(call(CHANNELS.cameraThumb, 'main', 'r', 'a b')).toBeNull();
    expect(calls).toEqual([]);
    // unbrauchbarer Bildstand: wie „noch keines“
    call(CHANNELS.cameraFrame, 'main', 'x');
    call(CHANNELS.cameraFrame, 'main', -3);
    call(CHANNELS.cameraFrame, 'main', 12);
    expect(calls).toEqual([
      ['frame', 'main', 0],
      ['frame', 'main', 0],
      ['frame', 'main', 12],
    ]);
  });

  it('[AK Brücke] Live-Aufrufe tragen das fragende Fenster; fremde Absender bekommen nichts', () => {
    const { call, calls } = bridge();
    expect(call(CHANNELS.openCamera, 'minimap', 'r', 'PROBE1')).toEqual({ ok: true });
    call(CHANNELS.cameraFrame, 'main', 3);
    call(CHANNELS.cameraInput, 'main', 1.5, -2);
    call(CHANNELS.closeCamera, 'minimap');
    expect(calls).toEqual([
      ['open', 'minimap', 'r', 'PROBE1'],
      ['frame', 'main', 3],
      ['input', 'main', 1.5, -2],
      ['close', 'minimap'],
    ]);
    calls.length = 0;
    for (const channel of [
      CHANNELS.cameras,
      CHANNELS.addCamera,
      CHANNELS.cameraThumb,
      CHANNELS.openCamera,
      CHANNELS.closeCamera,
      CHANNELS.cameraFrame,
      CHANNELS.cameraInput,
    ]) {
      expect(() => call(channel, 'fremd', 'r', 'PROBE1', '')).toThrow('Aufruf nicht erlaubt');
    }
    expect(() => call(CHANNELS.openCamera, 'fremd', 'r', 'PROBE1')).toThrow('Aufruf nicht erlaubt');
    // überzählige Argumente (etwa eine Taste) erreichen den Kern der App nie
    call(CHANNELS.cameraInput, 'main', 1, 2, 1024, { buttons: 1024 }, 'x');
    call(CHANNELS.cameraFrame, 'main', 4, 1024);
    call(CHANNELS.closeCamera, 'main', 1024);
    expect(calls).toEqual([
      ['input', 'main', 1, 2],
      ['frame', 'main', 4],
      ['close', 'main'],
    ]);
    calls.length = 0;
    // einen Kanal für Zoom oder Tasten gibt es nicht
    expect(Object.values(CHANNELS).filter((c) => /zoom|button|fire/i.test(c))).toEqual([]);
    // vertraut, aber keinem Fenster zuzuordnen: keine Live-Ansicht
    expect(() => call(CHANNELS.cameraFrame, 'login', 0)).toThrow('Aufruf nicht erlaubt');
    expect(calls).toEqual([]);
  });
});

describe('RCP-0040 Kamera-Protokoll Version 1', () => {
  it('[AK Version] jedes Abo und jedes Erneuern verlangt Version 1; die gewährte Version wird geprüft', async () => {
    const { cams, model, add, run, rays, logs } = setup();
    add('A');
    cams.open('main', RELAY, 'A');
    await cams.idle();
    rays();
    await run(RENEW_MS + 500, 'main');
    expect(model.subs).toEqual([
      { cameraId: 'A', version: 1 },
      { cameraId: 'A', version: 1 },
    ]);
    rays();
    expect(cams.frame('main', 0).state).toBe('live');
    // der Server gewährt beim Erneuern plötzlich eine andere Version: Abo neu aufbauen, dann klarer Fehler statt Rauschen
    model.grants = 2;
    await run(RENEW_MS, 'main');
    expect(model.log.slice(2)).toEqual(['sub A', 'unsub', 'sub A', 'unsub']);
    expect(cams.frame('main', 0)).toMatchObject({
      state: 'error',
      text: 'Die App kennt dieses Kamera-Protokoll noch nicht (Version 2).',
      image: null,
    });
    // Strahlen ohne Abo zählen nicht
    rays();
    expect(cams.frame('main', 0).image).toBeNull();
    // frühestens nach 10 s erneut, derselbe Fehler steht einmal im Log
    await run(RETRY_MS * 2 + 1000, 'main');
    expect(logs.filter((l) => l.includes('Protokoll-Version 2 nicht unterstützt'))).toHaveLength(1);
    // jeder Versuch endet mit dem Abbestellen: kein Abo bleibt hängen
    expect(model.log.slice(-2)).toEqual(['sub A', 'unsub']);
    expect(model.active).toBeNull();
  });

  it('[AK Version] unerwartete oder fehlende Version: abbestellt und verständlich gemeldet', async () => {
    for (const [grants, text] of [
      [undefined, 'Der Server spricht ein älteres Kamera-Protokoll, das die App nicht mehr kennt.'],
      [0, 'Die App kennt dieses Kamera-Protokoll noch nicht (Version 0).'],
      [2, 'Die App kennt dieses Kamera-Protokoll noch nicht (Version 2).'],
      [3, 'Die App kennt dieses Kamera-Protokoll noch nicht (Version 3).'],
      [1.5, 'Die App kennt dieses Kamera-Protokoll noch nicht (Version 1.5).'],
    ] as const) {
      const { cams, model, add } = setup();
      model.grants = grants;
      add('A');
      cams.open('main', RELAY, 'A');
      await cams.idle();
      expect(model.log, String(grants)).toEqual(['sub A', 'unsub']);
      expect(cams.frame('main', 0)).toMatchObject({ state: 'error', text, image: null });
      expect(cams.input('main', 1, 1).ok).toBe(false);
    }
  });

  it('[AK Fehlercodes] die Codes des Servers für ein Kamera-Abo in Worten', async () => {
    const texts: Record<string, string> = {
      update_app: 'Der Server verlangt ein neueres Kamera-Protokoll, als die App kennt.',
      player_online: 'Kameras zeigt Rust+ nur, solange du nicht selbst auf dem Server im Spiel bist.',
      no_player: 'Der Server findet deine Spielfigur nicht (weder wach noch schlafend).',
      not_enabled: 'Kameras sind auf diesem Server abgeschaltet.',
      server_error: 'Der Server kann gerade keine Kamerabilder liefern.',
      invalid_id: 'Der Server nimmt diese Kennung nicht an.',
      access_denied: 'Kein Zugriff: Die festen Kameras der Monumente gibt Rust+ nicht frei.',
      not_found: 'Kamera nicht gefunden. Stimmt die Kennung?',
    };
    for (const [code, text] of Object.entries(texts)) expect(explain(relayError(code)), code).toBe(text);
    // im Ablauf: abgelehnt heißt kein Abo, nichts abzubestellen, erneuter Versuch nach 10 s
    const { cams, model, add, run } = setup();
    add('A');
    model.fail = (kind) => (kind === 'sub' ? relayError('player_online') : undefined);
    cams.open('main', RELAY, 'A');
    await cams.idle();
    expect(cams.frame('main', 0)).toMatchObject({ state: 'error', text: texts.player_online });
    expect(model.log).toEqual(['sub A']);
    model.fail = undefined;
    await run(RETRY_MS + 500, 'main');
    expect(model.active).toBe('A');
  });

  it('[AK Strahlen] bereichskodierte Broadcasts mit `sampleCount` ergeben das Bild; unlesbare ändern es nicht', async () => {
    const { cams, add, logs } = setup();
    add('A');
    cams.open('main', RELAY, 'A');
    await cams.idle();
    const pattern = samplePattern(W, H);
    const scene = (x: number, y: number) => packRay(50 + 3 * x + y, 63, y < 4 ? 5 : 2);
    const send = (sampleOffset: number, sampleCount: number, tamper?: (data: Uint8Array) => Uint8Array) => {
      const data = encodeRays(sampleScene(pattern, sampleOffset, sampleCount, scene), sampleOffset, pattern);
      expect(data[0]).toBe(0);
      cams.broadcast({ cameraRays: { sampleOffset, sampleCount, rayData: tamper ? tamper(data) : data } });
    };
    send(0, 70);
    expect(cams.frame('main', 0)).toMatchObject({ state: 'connecting', text: 'Bild wird aufgebaut', image: null });
    // abgeschnitten: verworfen, einmal im Log
    send(70, 90, (data) => data.subarray(0, data.length - 6));
    send(70, 90, (data) => data.subarray(0, 3));
    expect(cams.frame('main', 0)).toMatchObject({ state: 'connecting', seq: 1 });
    expect(logs.filter((l) => l.startsWith('Kamerabild nicht lesbar'))).toHaveLength(1);
    send(70, 90);
    const f = cams.frame('main', 0);
    expect(f).toMatchObject({ state: 'live', seq: 2 });
    // Zeile 0 der Strahlen ist unten: oben Material 2, unten Material 5
    expect([...f.image!.data.slice(0, 4)]).toEqual([76, 178, 255, 255]);
    expect([...f.image!.data.slice((H - 1) * W * 4, (H - 1) * W * 4 + 4)]).toEqual([204, 153, 102, 255]);
    // kommt nur noch Unlesbares, sagt die Live-Ansicht es; das letzte Bild bleibt, ein lesbarer Broadcast heilt
    for (let i = 0; i < BAD_RAYS_SHOWN; i++) cams.broadcast({ cameraRays: { rayData: Uint8Array.from([9, 9]) } });
    expect(cams.frame('main', 0)).toMatchObject({ state: 'stalled', text: 'Bilddaten nicht lesbar', seq: 2 });
    expect(Buffer.from(cams.frame('main', 0).image!.data).equals(Buffer.from(f.image!.data))).toBe(true);
    send(0, 10);
    expect(cams.frame('main', 0)).toMatchObject({ state: 'live', seq: 3 });
    expect(logs.filter((l) => l.startsWith('Kamerabild nicht lesbar'))).toHaveLength(1);
  });

  it('[AK Bäume] Baum-Zellen werden nur gemerkt und beim Erneuern als bekannt gemeldet; `cameraView` zählt nicht', async () => {
    const { cams, model, add, run, rays, state } = setup();
    add('A', 'B');
    cams.open('main', RELAY, 'A');
    await cams.idle();
    rays();
    const before = cams.frame('main', 0);
    cams.broadcast({
      cameraTrees: {
        cellSize: 100,
        gridSize: 40,
        radius: 500,
        cells: [
          { index: 815, version: 3, trees: new Uint8Array(50), netIds: ['1', '2'] },
          { index: 816, version: 1 },
          // dieselbe Zelle neu: der neuere Stand gilt
          { index: 815, version: 4 },
          // `index` 0 und `version` 0 lässt Protobuf weg
          {},
          // unbrauchbar
          { index: -1, version: 1 },
          { index: 1.5, version: 1 },
          { index: 7, version: 'x' },
          { index: 2 ** 32, version: 1 },
          null,
          'zelle',
        ],
      },
    });
    cams.broadcast({ cameraTrees: { cells: 'keine Liste' } });
    cams.broadcast({ cameraTrees: null });
    cams.broadcast({ cameraView: { hour: 12.5, visibleEntities: [{ entityId: '5', name: 'Fremder Spieler' }] } });
    // weder Bild noch Zähler noch Zustand ändern sich
    expect(cams.frame('main', 0)).toMatchObject({ state: 'live', seq: before.seq, players: before.players });
    await run(RENEW_MS + 500, 'main');
    const cell = (index: number, version: number) => ((BigInt(index) << 32n) | BigInt(version)).toString();
    expect(model.subs[1]).toEqual({ cameraId: 'A', version: 1, knownTreeCells: [cell(815, 4), cell(816, 1), '0'] });
    // auch ein Wechsel der Kamera meldet sie (dieselbe Verbindung)
    cams.open('main', RELAY, 'B');
    await cams.idle();
    expect((model.subs[2]!.knownTreeCells as string[]).length).toBe(3);
    // neue Verbindung: der Server weiß nichts mehr, die App meldet nichts
    state.conn = 2;
    cams.connected();
    await cams.idle();
    expect(model.subs.at(-1)).toEqual({ cameraId: 'B', version: 1 });
    // Zellen ohne Abo oder von einer anderen Verbindung zählen nicht
    cams.close('main');
    await cams.idle();
    cams.broadcast({ cameraTrees: { cells: [{ index: 1, version: 1 }] } });
    cams.open('main', RELAY, 'A');
    // der Vorrat für Abos ist nach vier Abos kurz leer
    await run(1500, 'main');
    expect(model.subs.at(-1)).toEqual({ cameraId: 'A', version: 1 });
  });

  it('[AK Bäume] die Liste bekannter Zellen bleibt begrenzt, auch wenn der Server ohne Ende Zellen schickt', async () => {
    const { cams, model, add, run } = setup();
    add('A');
    cams.open('main', RELAY, 'A');
    await cams.idle();
    const flood = (from: number, count: number) =>
      cams.broadcast({
        cameraTrees: { cells: Array.from({ length: count }, (_, i) => ({ index: from + i, version: 1 })) },
      });
    flood(0, TREE_CELLS_MAX);
    // ein Broadcast mit mehr Zellen, als die App je merkt: der Überhang wird nicht gelesen
    flood(100_000, TREE_CELLS_MAX * 3);
    for (let i = 0; i < 50; i++) flood(200_000 + i * 1000, 1000);
    await run(RENEW_MS + 500, 'main');
    const known = model.subs.at(-1)!.knownTreeCells as string[];
    expect(known.length).toBeGreaterThan(0);
    expect(known.length).toBeLessThanOrEqual(TREE_CELLS_MAX);
    expect(new Set(known).size).toBe(known.length);
  });
});

describe('RCP-0036 Probe-Kamera', () => {
  it('[AK Probe] das Probe-Relay spricht Version 1: Strahlen ergeben ein Bild; Schwenken ändert es; unbekannte Kennung scheitert', async () => {
    const ports = await createFakePorts({ pushDelayMs: 1 });
    try {
      const got: Record<string, unknown>[] = [];
      const conn = ports.relay.connect(
        { serverId: 'probe-relay-1', token: 't', playerId: '1', playerToken: '2' },
        { status: () => {}, broadcast: (b) => void got.push(b) },
      );
      // wie ein echter Server: ohne Version 1 `update_app`, und zwar noch vor der Prüfung der Kennung
      await expect(conn.request({ cameraSubscribe: { cameraId: 'PROBEPTZ' } })).rejects.toThrow('update_app');
      await expect(conn.request({ cameraSubscribe: { cameraId: 'UNBEKANNT', version: 0 } })).rejects.toThrow(
        'update_app',
      );
      expect(ports.probe.cameras()).toMatchObject({ subscribes: 0, active: null, outdated: 2 });
      await expect(conn.request({ cameraSubscribe: { cameraId: 'UNBEKANNT', version: 1 } })).rejects.toThrow(
        'not_found',
      );
      expect(ports.probe.cameras()).toMatchObject({ subscribes: 0, active: null });
      const info = await conn.request({ cameraSubscribe: { cameraId: 'PROBEPTZ', version: 1 } });
      // schwenkbar wie eine echte PTZ-Kamera: Maus + Feuern
      expect(info.cameraSubscribeInfo).toMatchObject({ ...FAKE_CAMERA_SIZE, controlFlags: 10, version: 1 });
      const image = createRayImage(FAKE_CAMERA_SIZE.width, FAKE_CAMERA_SIZE.height);
      const trees: unknown[] = [];
      let ranged = 0;
      const paint = () => {
        for (const b of got.splice(0)) {
          if (b.cameraTrees) {
            trees.push(b.cameraTrees);
            continue;
          }
          const r = b.cameraRays as { sampleOffset: number; sampleCount: number; rayData: Uint8Array };
          if (r.rayData[0] === 0) ranged++;
          applyRays(image, r.sampleOffset, r.rayData, r.sampleCount);
        }
      };
      const t0 = Date.now();
      while (!isComplete(image)) {
        if (Date.now() - t0 > 5000) throw new Error('kein ganzes Bild');
        await sleep(50);
        paint();
      }
      // bereichskodiert, wie vom Server
      expect(ranged).toBeGreaterThan(0);
      // die Baum-Zellen kamen einmal; als bekannt gemeldet, kommen sie beim Erneuern nicht wieder
      expect(trees).toEqual([{ cellSize: 100, gridSize: 40, radius: 500, cells: [...FAKE_TREE_CELLS] }]);
      const known = FAKE_TREE_CELLS.map((c) => ((BigInt(c.index) << 32n) | BigInt(c.version)).toString());
      await conn.request({ cameraSubscribe: { cameraId: 'PROBEPTZ', version: 1, knownTreeCells: known } });
      await sleep(100);
      paint();
      expect(trees).toHaveLength(1);
      expect(ports.probe.cameras()).toMatchObject({ version: 1, knownTreeCells: 2, trees: 1, subscribes: 2 });
      // Himmel oben, Boden unten: mehrere Farben
      const colours = new Set<string>();
      for (let i = 0; i < image.rgba.length; i += 4) colours.add(image.rgba.slice(i, i + 3).join());
      expect(colours.size).toBeGreaterThan(4);
      expect(colours.has('208,230,252')).toBe(true);
      expect([...image.rgba.slice(0, 3)]).toEqual([208, 230, 252]);
      const before = Buffer.from(image.rgba);
      await conn.request({ cameraInput: { buttons: 0, mouseDelta: { x: 3, y: 5 } } });
      await sleep(900);
      paint();
      const changed = image.rgba.reduce((n, v, i) => n + (v !== before[i] ? 1 : 0), 0);
      // deutlich mehr als der wandernde Pfeiler allein
      expect(changed).toBeGreaterThan(2000);
      expect(ports.probe.cameras()).toMatchObject({ subscribes: 2, unsubscribes: 0, active: 'PROBEPTZ', inputs: 1 });
      await conn.request({ cameraUnsubscribe: {} });
      const rest = got.length;
      await sleep(300);
      expect(got.length).toBe(rest);
      expect(ports.probe.cameras()).toMatchObject({ unsubscribes: 1, active: null, replaced: 0, fired: 0 });
      conn.close();
    } finally {
      ports.stop();
    }
  });
});
