// RCP-0070: „Jetzt suchen“, die Suche nach einer neuen Version von Hand. Keine echte Abfrage: die Quelle ist ein Port.
import { describe, expect, it } from 'vitest';
import { registerBridge } from '../apps/desktop/src/main/bridge.js';
import { createStore } from '../apps/desktop/src/main/settings.js';
import { CHECK_EVERY_MS, createUpdateCheck, MANUAL_EVERY_MS, type Release } from '../apps/desktop/src/main/update.js';
import { CHANNELS } from '../apps/desktop/src/shared/api.js';
import { openDb } from '../packages/core/src/db/index.js';

const T0 = Date.UTC(2026, 11, 16, 12, 0, 0);
const release = (tag: string, extra: Partial<Release> = {}): Release => ({
  tag,
  prerelease: false,
  draft: false,
  assets: [`rust-companion-desktop-${tag.slice(1)}-win-x64.zip`],
  ...extra,
});

function setup(opts: { version?: string; answer?: Release | Error; noSource?: boolean } = {}) {
  const time = { t: T0 };
  const db = openDb(':memory:');
  const source = {
    answer: opts.answer ?? release('v0.7.1'),
    requests: 0,
    gate: undefined as Promise<void> | undefined,
  };
  const logs: string[] = [];
  let changes = 0;
  const update = createUpdateCheck({
    store: createStore(db),
    now: () => time.t,
    version: opts.version ?? '0.7.0',
    source: opts.noSource
      ? undefined
      : {
          async latest() {
            source.requests++;
            await source.gate;
            if (source.answer instanceof Error) throw source.answer;
            return source.answer;
          },
        },
    log: (area, text) => void logs.push(`${area}: ${text}`),
    onChange: () => void changes++,
  });
  return { update, time, source, logs, changes: () => changes };
}

describe('RCP-0070 Jetzt suchen', () => {
  it('[AK Sofort] sucht auch innerhalb der 24 h und meldet die neue Version', async () => {
    const s = setup({ answer: release('v0.7.0') });
    await s.update.tick();
    expect(s.source.requests).toBe(1);
    expect(s.update.state().available).toBeNull();
    // eine Stunde später erscheint ein Release; der Takt fragt noch lange nicht
    s.time.t += 3_600_000;
    s.source.answer = release('v0.7.1');
    await s.update.tick();
    expect(s.source.requests).toBe(1);
    expect(await s.update.check()).toEqual({ ok: true, text: 'Version 0.7.1 ist verfügbar.' });
    expect(s.source.requests).toBe(2);
    expect(s.update.state().available).toEqual({ version: '0.7.1' });
    expect(s.changes()).toBeGreaterThan(0);
  });

  it('[AK Sofort] ohne neuere Version sagt der Text das; die Suche von Hand zählt für die Frist des Takts', async () => {
    const s = setup({ answer: release('v0.7.0') });
    expect(await s.update.check()).toEqual({ ok: true, text: 'Du hast die neueste Version (0.7.0).' });
    s.time.t += CHECK_EVERY_MS - 1;
    await s.update.tick();
    expect(s.source.requests).toBe(1);
    s.time.t += 1;
    await s.update.tick();
    expect(s.source.requests).toBe(2);
  });

  it('[AK Grenze] höchstens eine Suche je Minute, auch direkt nach dem Takt; nie zwei zugleich', async () => {
    const s = setup();
    expect((await s.update.check()).ok).toBe(true);
    s.time.t += MANUAL_EVERY_MS - 1;
    expect(await s.update.check()).toEqual({
      ok: false,
      text: 'Gerade erst gesucht. Bitte in einer Minute erneut versuchen.',
    });
    expect(s.source.requests).toBe(1);
    s.time.t += 1;
    let open!: () => void;
    s.source.gate = new Promise<void>((r) => (open = r));
    const running = s.update.check();
    expect(await s.update.check()).toEqual({ ok: false, text: 'Die Suche läuft schon.' });
    open();
    expect((await running).ok).toBe(true);
    expect(s.source.requests).toBe(2);
  });

  it('[AK Ausgeblendet] eine früher ausgeblendete Version erscheint nach der Suche von Hand wieder', async () => {
    const s = setup();
    await s.update.tick();
    s.update.dismiss();
    expect(s.update.state().available).toBeNull();
    s.time.t += MANUAL_EVERY_MS;
    expect(await s.update.check()).toEqual({ ok: true, text: 'Version 0.7.1 ist verfügbar.' });
    expect(s.update.state().available).toEqual({ version: '0.7.1' });
  });

  it('[AK Fehler] scheitert die Anfrage: fester Text, Zeile im Log, Stand und Ausblenden unverändert', async () => {
    const s = setup();
    await s.update.tick();
    s.update.dismiss();
    s.time.t += MANUAL_EVERY_MS;
    s.source.answer = new Error('HTTP 403');
    expect(await s.update.check()).toEqual({
      ok: false,
      text: 'Die Suche ist fehlgeschlagen. Bitte später erneut versuchen.',
    });
    expect(s.logs.join('\n')).toContain('Suche nach neuer Version fehlgeschlagen: HTTP 403');
    expect(s.update.state().available).toBeNull();
  });

  it('[AK Aus] ausgeschaltet oder ohne Quelle wird nicht gefragt', async () => {
    const off = setup();
    off.update.setEnabled(false);
    expect(await off.update.check()).toEqual({ ok: false, text: 'Die Suche nach neuen Versionen ist ausgeschaltet.' });
    expect(off.source.requests).toBe(0);
    const none = setup({ noSource: true });
    expect(await none.update.check()).toEqual({ ok: false, text: 'Diese Fassung sucht nicht nach neuen Versionen.' });
  });

  it('[AK Brücke] nur aus dem Hauptfenster, ohne Argumente', async () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const calls: unknown[][] = [];
    let viewer = 'main';
    let trusted = true;
    const state = { enabled: true, available: null };
    registerBridge({ handle: (c, l) => void handlers.set(c, l) }, {
      update: {
        state: () => state,
        setEnabled: () => state,
        dismiss: () => state,
        check: (...args: unknown[]) => (calls.push(args), Promise.resolve({ ok: true, text: 'x' })),
      },
      openRelease: () => false,
      viewer: () => viewer,
      trusted: () => trusted,
    } as never);
    const check = handlers.get(CHANNELS.checkUpdate)!;
    expect(await check({}, 'https://example.invalid', 'v9.9.9')).toEqual({ ok: true, text: 'x' });
    expect(calls).toEqual([[]]);
    viewer = 'minimap';
    expect(await check({})).toEqual({ ok: false, text: 'Nur im Hauptfenster.' });
    expect(calls).toHaveLength(1);
    trusted = false;
    expect(() => check({})).toThrow('Aufruf nicht erlaubt');
  });
});
