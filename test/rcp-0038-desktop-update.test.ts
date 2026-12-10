// RCP-0038: Hinweis auf eine neue Version. Keine echte Abfrage: die Quelle ist ein Port, `fetch` ein Fake.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { registerBridge } from '../apps/desktop/src/main/bridge.js';
import { createFakePorts } from '../apps/desktop/src/main/fake.js';
import { createStore } from '../apps/desktop/src/main/settings.js';
import {
  CHECK_EVERY_MS,
  CHECK_TIMEOUT_MS,
  compareVersions,
  createUpdateCheck,
  githubReleases,
  hasDesktopAsset,
  ownVersion,
  parseRelease,
  parseVersion,
  releaseUrl,
  REPO,
  type Release,
} from '../apps/desktop/src/main/update.js';
import { CHANNELS } from '../apps/desktop/src/shared/api.js';
import { openDb } from '../packages/core/src/db/index.js';

const root = path.resolve(import.meta.dirname, '..');
const T0 = Date.UTC(2026, 11, 10, 12, 0, 0);
const ZIP = 'rust-companion-desktop-0.7.0-win-x64.zip';
const release = (tag: string, assets = [ZIP], extra: Partial<Release> = {}): Release => ({
  tag,
  prerelease: false,
  draft: false,
  assets,
  ...extra,
});

function setup(
  opts: { version?: string; answer?: Release | Error; db?: ReturnType<typeof openDb>; noSource?: boolean } = {},
) {
  const time = { t: T0 };
  const db = opts.db ?? openDb(':memory:');
  const source = { answer: opts.answer ?? release('v0.7.0'), requests: 0 };
  const logs: string[] = [];
  let changes = 0;
  const update = createUpdateCheck({
    store: createStore(db),
    now: () => time.t,
    version: opts.version ?? '0.6.0',
    source: opts.noSource
      ? undefined
      : {
          async latest() {
            source.requests++;
            if (source.answer instanceof Error) throw source.answer;
            return source.answer;
          },
        },
    log: (area, text) => void logs.push(`${area}: ${text}`),
    onChange: () => void changes++,
  });
  return {
    update,
    time,
    db,
    source,
    logs,
    changes: () => changes,
    saved: () => createStore(db).read('desktopUpdate', null),
  };
}

describe('RCP-0038 Versionen', () => {
  it('[AK Vergleich] semantisch nach Zahlen, nicht nach Text', () => {
    expect(parseVersion('v1.2.3')).toEqual([1, 2, 3]);
    expect(parseVersion('1.2.3')).toEqual([1, 2, 3]);
    const order = ['0.6.0', '0.6.1', '0.6.9', '0.6.10', '0.10.0', '1.0.0', '10.0.0'].map((v) => parseVersion(v)!);
    for (let i = 0; i < order.length; i++) {
      for (let j = 0; j < order.length; j++) {
        expect(compareVersions(order[i]!, order[j]!)).toBe(Math.sign(i - j));
      }
    }
  });

  it('[AK Vergleich] Vorabversionen und alles, was keine Version ist, zählen nicht', () => {
    for (const bad of [
      'v1.2.3-rc.1',
      '1.2.3-beta',
      '1.2.3+build',
      '1.2',
      '1.2.3.4',
      'V1.2.3',
      'v1.2.x',
      ' 1.2.3',
      '1.2.3\n',
      'desktop-v1.2.3',
      '',
      '../../1.2.3',
      '1234567.0.0',
      null,
      7,
      undefined,
    ]) {
      expect(parseVersion(bad), String(bad)).toBeUndefined();
    }
    // die laufende App darf einen Zusatz tragen
    expect(ownVersion('0.6.0-beta.1')).toEqual([0, 6, 0]);
    expect(ownVersion('kaputt')).toBeUndefined();
  });

  it('[AK Asset] nur ein ZIP, dessen Name mit `rust-companion-desktop` beginnt', () => {
    expect(hasDesktopAsset([ZIP])).toBe(true);
    expect(hasDesktopAsset(['install.sh', 'rust-companion-0.7.0.tar.gz', ZIP])).toBe(true);
    for (const names of [
      [],
      ['rust-companion-0.7.0.tar.gz', 'rust-companion-0.7.0.tar.gz.sha256', 'install.sh'],
      ['rust-companion-0.7.0-win-x64.zip'],
      ['rust-companion-desktop-0.7.0-win-x64.zip.sha256'],
      ['x-rust-companion-desktop.zip'],
      ['Rust-Companion-Desktop-0.7.0.ZIP'],
    ]) {
      expect(hasDesktopAsset(names), names.join()).toBe(false);
    }
  });

  it('[AK Asset] der Name des ZIPs aus dem Build passt zum Muster', () => {
    const pkg = JSON.parse(readFileSync(path.join(root, 'apps/desktop/package.json'), 'utf8')) as {
      version: string;
      build: { artifactName: string };
    };
    expect(pkg.build.artifactName).toBe('rust-companion-desktop-${version}-${os}-${arch}.${ext}');
    const name = pkg.build.artifactName
      .replace('${version}', pkg.version)
      .replace('${os}', 'win')
      .replace('${arch}', 'x64')
      .replace('${ext}', 'zip');
    expect(hasDesktopAsset([name])).toBe(true);
    // der Workflow lädt jedes ZIP aus dem Ausgabeordner hoch und kennt keinen eigenen Namen
    const workflow = readFileSync(path.join(root, '.github/workflows/desktop.yml'), 'utf8');
    expect(workflow).toContain('apps/desktop/release/rust-companion-desktop-*.zip');
  });

  it('[AK Adresse] die Release-Adresse baut die App selbst aus dem geprüften Tag', () => {
    expect(REPO).toBe('PatrickAmann/rust-companion');
    expect(releaseUrl('v0.7.0')).toBe('https://github.com/PatrickAmann/rust-companion/releases/tag/v0.7.0');
    expect(releaseUrl('0.7.0')).toBe('https://github.com/PatrickAmann/rust-companion/releases/tag/0.7.0');
    for (const bad of ['v0.7.0/../../x', 'v0.7.0?x=1', 'https://example.invalid', 'v0.7.0#a', 'latest', '']) {
      expect(releaseUrl(bad), bad).toBeUndefined();
    }
  });
});

describe('RCP-0038 Antwort von GitHub', () => {
  it('[AK Abfrage] liest Tag, Kennzeichen und Dateinamen; Adressen aus der Antwort bleiben ungenutzt', () => {
    expect(
      parseRelease({
        tag_name: 'v0.7.0',
        html_url: 'https://example.invalid/boese',
        prerelease: false,
        draft: false,
        assets: [{ name: ZIP, browser_download_url: 'https://example.invalid/x.zip' }, { name: 5 }, null, 'x'],
      }),
    ).toEqual({ tag: 'v0.7.0', prerelease: false, draft: false, assets: [ZIP] });
    expect(parseRelease({ tag_name: 'v1.0.0' })).toEqual({
      tag: 'v1.0.0',
      prerelease: false,
      draft: false,
      assets: [],
    });
    for (const bad of [null, 'x', 5, {}, { tag_name: 7 }, { tag_name: 'v'.repeat(100) }]) {
      expect(() => parseRelease(bad)).toThrow();
    }
  });

  it('[AK Abfrage] eine Anfrage an `releases/latest`, ohne Token und ohne Nutzerdaten, mit Zeitlimit', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetcher = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ tag_name: 'v0.7.0', assets: [{ name: ZIP }] }), { status: 200 });
    }) as typeof fetch;
    expect(await githubReleases('0.6.0', fetcher).latest()).toEqual(release('v0.7.0'));
    expect(calls.length).toBe(1);
    expect(calls[0]!.url).toBe('https://api.github.com/repos/PatrickAmann/rust-companion/releases/latest');
    expect(calls[0]!.init.headers).toEqual({
      'user-agent': 'rust-companion-desktop/0.6.0',
      accept: 'application/vnd.github+json',
    });
    expect(calls[0]!.init.method).toBeUndefined();
    expect(calls[0]!.init.body).toBeUndefined();
    expect(calls[0]!.init.credentials).toBe('omit');
    // Weiterleitungen folgt die App nicht
    expect(calls[0]!.init.redirect).toBe('error');
    expect(calls[0]!.init.signal).toBeInstanceOf(AbortSignal);
    expect(CHECK_TIMEOUT_MS).toBe(10_000);
  });

  it('[AK Abfrage] Fehlerstatus, kaputtes JSON und Netzfehler werfen', async () => {
    const answer = (res: Response | Error) =>
      githubReleases('0.6.0', (async () => {
        if (res instanceof Error) throw res;
        return res;
      }) as typeof fetch).latest();
    await expect(answer(new Response('{}', { status: 404 }))).rejects.toThrow('HTTP 404');
    await expect(answer(new Response('rate limit', { status: 403 }))).rejects.toThrow('HTTP 403');
    await expect(answer(new Response('<html>', { status: 200 }))).rejects.toThrow();
    await expect(answer(new Response('{"x":1}', { status: 200 }))).rejects.toThrow();
    await expect(answer(new Response('x'.repeat(1_000_001), { status: 200 }))).rejects.toThrow('zu groß');
    await expect(answer(new TypeError('fetch failed'))).rejects.toThrow('fetch failed');
  });
});

describe('RCP-0038 Nacharbeit: Größe, Zeitlimit, Weiterleitung (Fund 5)', () => {
  const source = (res: () => Response | Promise<Response>, timeoutMs = 10_000) =>
    githubReleases('0.6.0', (async () => res()) as typeof fetch, timeoutMs);

  it('[Fund 5] `content-length` über 1 MB: abgelehnt, ohne den Körper zu lesen', async () => {
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        pulled++;
        c.enqueue(new Uint8Array(1000));
      },
    });
    await expect(
      source(() => new Response(body, { status: 200, headers: { 'content-length': '5000000' } })).latest(),
    ).rejects.toThrow('zu groß');
    expect(pulled).toBeLessThanOrEqual(1);
  });

  it('[Fund 5] Körper ohne Längenangabe, der nicht endet: Abbruch bei 1 MB, der Rest wird nicht geladen', async () => {
    let sent = 0;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        sent += 65_536;
        c.enqueue(new Uint8Array(65_536).fill(0x20));
      },
      cancel() {
        cancelled = true;
      },
    });
    await expect(source(() => new Response(body, { status: 200 })).latest()).rejects.toThrow('zu groß');
    expect(sent).toBeLessThan(1_300_000);
    expect(cancelled).toBe(true);
  });

  it('[Fund 5] hängender Körper und hängende Anfrage enden mit dem Zeitlimit', async () => {
    let cancelled = false;
    const hanging = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode('{"tag_name":'));
      },
      cancel() {
        cancelled = true;
      },
    });
    const t0 = Date.now();
    await expect(source(() => new Response(hanging, { status: 200 }), 60).latest()).rejects.toThrow('Zeitlimit');
    expect(cancelled).toBe(true);
    // auch wenn `fetch` selbst nie antwortet und das Signal nicht beachtet
    await expect(source(() => new Promise<Response>(() => {}), 60).latest()).rejects.toThrow('Zeitlimit');
    expect(Date.now() - t0).toBeLessThan(3000);
  });

  it('[Fund 5] Weiterleitung: `fetch` lehnt sie ab; eine dennoch gefolgte Antwort gilt nicht', async () => {
    // so meldet `fetch` mit `redirect: "error"` eine Weiterleitung
    await expect(
      githubReleases('0.6.0', (async () => {
        throw new TypeError('fetch failed');
      }) as typeof fetch).latest(),
    ).rejects.toThrow('fetch failed');
    const followed = new Response(JSON.stringify({ tag_name: 'v9.9.9', assets: [{ name: ZIP }] }), { status: 200 });
    Object.defineProperty(followed, 'redirected', { value: true });
    await expect(source(() => followed).latest()).rejects.toThrow('Weiterleitung');
    await expect(
      source(() => new Response('', { status: 302, headers: { location: 'https://example.invalid/' } })).latest(),
    ).rejects.toThrow('HTTP 302');
  });

  it('[Fund 5] eine gewöhnliche Antwort in mehreren Stücken wird ganz gelesen', async () => {
    const text = JSON.stringify({ tag_name: 'v0.7.0', assets: [{ name: ZIP }] });
    const bytes = new TextEncoder().encode(text);
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < bytes.length; i += 7) c.enqueue(bytes.subarray(i, i + 7));
        c.close();
      },
    });
    expect(await source(() => new Response(body, { status: 200 })).latest()).toEqual(release('v0.7.0'));
  });
});

describe('RCP-0038 Suche und Hinweis', () => {
  it('[Nacharbeit Start] ein bekannter Hinweis und „nicht mehr anzeigen“ gelten sofort beim Start, ohne neue Anfrage', async () => {
    const first = setup();
    await first.update.tick();
    // Neustart eine Stunde später: der Hinweis steht sofort da, schon vor dem ersten Takt
    const again = setup({ db: first.db });
    again.time.t = T0 + 3_600_000;
    expect(again.update.state()).toEqual({ enabled: true, available: { version: '0.7.0' } });
    expect(again.update.url()).toBe('https://github.com/PatrickAmann/rust-companion/releases/tag/v0.7.0');
    await again.update.tick();
    expect(again.source.requests).toBe(0);
    expect(again.update.state().available).toEqual({ version: '0.7.0' });
    // ausgeblendet: nach dem nächsten Start sofort weg, ebenfalls ohne Anfrage
    again.update.dismiss();
    const third = setup({ db: first.db });
    third.time.t = T0 + 7_200_000;
    expect(third.update.state()).toEqual({ enabled: true, available: null });
    await third.update.tick();
    expect(third.source.requests).toBe(0);
  });

  it('[AK Hinweis] neueres Release mit Desktop-ZIP: Hinweis mit Version und eigener Adresse', async () => {
    const s = setup();
    expect(s.update.state()).toEqual({ enabled: true, available: null });
    await s.update.tick();
    expect(s.source.requests).toBe(1);
    expect(s.update.state()).toEqual({ enabled: true, available: { version: '0.7.0' } });
    expect(s.update.url()).toBe('https://github.com/PatrickAmann/rust-companion/releases/tag/v0.7.0');
    expect(s.changes()).toBe(1);
    expect(s.logs).toEqual([]);
  });

  it('[AK Hinweis] kein Hinweis: gleiche oder ältere Version, Vorabversion, Entwurf, ohne Desktop-ZIP, kein Versions-Tag', async () => {
    for (const answer of [
      release('v0.6.0'),
      release('v0.5.9'),
      release('v0.7.0-rc.1'),
      release('v0.7.0', [ZIP], { prerelease: true }),
      release('v0.7.0', [ZIP], { draft: true }),
      release('v0.7.0', ['rust-companion-0.7.0.tar.gz', 'install.sh']),
      release('desktop-latest'),
    ]) {
      const s = setup({ answer });
      await s.update.tick();
      expect(s.source.requests).toBe(1);
      expect(s.update.state().available, answer.tag).toBe(null);
      expect(s.update.url()).toBeUndefined();
      expect(s.changes()).toBe(0);
    }
  });

  it('[AK Takt] höchstens eine Anfrage in 24 Stunden, auch über Neustarts', async () => {
    const s = setup({ answer: release('v0.6.0') });
    await s.update.tick();
    for (let i = 0; i < 100; i++) {
      s.time.t += 10 * 60_000;
      await s.update.tick();
    }
    // 100 × 10 min = 16 h 40 min
    expect(s.source.requests).toBe(1);
    // Neustart im selben Datenordner: der gemerkte Zeitpunkt gilt weiter
    const again = setup({ db: s.db });
    again.time.t = s.time.t;
    await again.update.tick();
    expect(again.source.requests).toBe(0);
    again.time.t = T0 + CHECK_EVERY_MS - 1;
    await again.update.tick();
    expect(again.source.requests).toBe(0);
    again.time.t = T0 + CHECK_EVERY_MS;
    await again.update.tick();
    expect(again.source.requests).toBe(1);
    expect(again.update.state().available).toEqual({ version: '0.7.0' });
  });

  it('[AK Takt] gleichzeitige Aufrufe ergeben eine Anfrage', async () => {
    const s = setup();
    await Promise.all([s.update.tick(), s.update.tick(), s.update.tick()]);
    expect(s.source.requests).toBe(1);
  });

  it('[AK Fehler] ein Fehler bleibt still und verkürzt den Abstand nicht', async () => {
    const s = setup({ answer: new Error('HTTP 403') });
    await s.update.tick();
    expect(s.update.state()).toEqual({ enabled: true, available: null });
    expect(s.changes()).toBe(0);
    expect(s.logs).toEqual(['app: Suche nach neuer Version fehlgeschlagen: HTTP 403']);
    s.time.t += CHECK_EVERY_MS - 60_000;
    await s.update.tick();
    expect(s.source.requests).toBe(1);
    s.source.answer = release('v0.7.0');
    s.time.t += 60_000;
    await s.update.tick();
    expect(s.source.requests).toBe(2);
    expect(s.update.state().available).toEqual({ version: '0.7.0' });
    expect(s.logs.length).toBe(1);
  });

  it('[AK Fehler] ein früherer Hinweis bleibt nach einem Fehler stehen', async () => {
    const s = setup();
    await s.update.tick();
    s.source.answer = new Error('Zeitlimit');
    s.time.t += CHECK_EVERY_MS;
    await s.update.tick();
    expect(s.update.state().available).toEqual({ version: '0.7.0' });
  });

  it('[AK Fehler] verstellte Uhr: ein Zeitpunkt in der Zukunft sperrt die Suche nicht für immer und löst keine Anfrage aus', async () => {
    const s = setup();
    await s.update.tick();
    s.time.t = T0 - 30 * 86_400_000;
    await s.update.tick();
    expect(s.source.requests).toBe(1);
    s.time.t += CHECK_EVERY_MS;
    await s.update.tick();
    expect(s.source.requests).toBe(2);
  });

  it('[AK ausblenden] „für diese Version nicht mehr anzeigen“ gilt bis zur nächsten Version', async () => {
    const s = setup();
    await s.update.tick();
    expect(s.update.dismiss()).toEqual({ enabled: true, available: null });
    expect(s.update.url()).toBeUndefined();
    // übersteht den Neustart
    const again = setup({ db: s.db, answer: release('v0.7.0') });
    expect(again.update.state().available).toBe(null);
    again.time.t = T0 + CHECK_EVERY_MS;
    await again.update.tick();
    expect(again.update.state().available).toBe(null);
    // eine noch neuere Version meldet sich wieder
    again.source.answer = release('v0.8.0', ['rust-companion-desktop-0.8.0-win-x64.zip']);
    again.time.t += CHECK_EVERY_MS;
    await again.update.tick();
    expect(again.update.state().available).toEqual({ version: '0.8.0' });
    // ohne Hinweis ändert „ausblenden“ nichts
    const none = setup({ answer: release('v0.6.0') });
    await none.update.tick();
    none.update.dismiss();
    expect(none.changes()).toBe(0);
  });

  it('[AK Hinweis] nach dem Aktualisieren der App verschwindet der Hinweis von selbst', async () => {
    const s = setup();
    await s.update.tick();
    expect(setup({ db: s.db, version: '0.7.0' }).update.state().available).toBe(null);
    expect(setup({ db: s.db, version: '0.7.1' }).update.state().available).toBe(null);
    expect(setup({ db: s.db, version: '0.6.5' }).update.state().available).toEqual({ version: '0.7.0' });
  });

  it('[AK Einstellung] Standard an; aus: keine Anfrage und kein Hinweis; wieder an: Suche nach der 24-h-Regel', async () => {
    const s = setup();
    expect(s.update.state().enabled).toBe(true);
    expect(s.update.setEnabled(false)).toEqual({ enabled: false, available: null });
    for (let i = 0; i < 5; i++) {
      s.time.t += CHECK_EVERY_MS;
      await s.update.tick();
    }
    expect(s.source.requests).toBe(0);
    // übersteht den Neustart
    const again = setup({ db: s.db });
    await again.update.tick();
    expect(again.source.requests).toBe(0);
    expect(again.update.state().enabled).toBe(false);
    // falsche Typen ändern nichts
    for (const bad of ['true', 1, null, undefined, {}]) expect(again.update.setEnabled(bad).enabled).toBe(false);
    // einschalten fragt sofort (es gab noch keine Anfrage)
    again.update.setEnabled(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(again.source.requests).toBe(1);
    expect(again.update.state().available).toEqual({ version: '0.7.0' });
    // aus- und wieder einschalten löst keine zweite Anfrage aus
    again.update.setEnabled(false);
    expect(again.update.state().available).toBe(null);
    again.update.setEnabled(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(again.source.requests).toBe(1);
    expect(again.update.state().available).toEqual({ version: '0.7.0' });
  });

  it('[AK abgeschaltet] ohne Quelle (Tests, Rauchtest) fragt die App nie', async () => {
    const s = setup({ noSource: true });
    for (let i = 0; i < 3; i++) {
      s.time.t += CHECK_EVERY_MS;
      await s.update.tick();
    }
    expect(s.source.requests).toBe(0);
    expect(s.saved()).toBe(null);
  });

  it('[AK Datenordner] gemerkt werden nur Schalter, Zeitpunkt und Tags; Unbrauchbares im Datenordner zählt nicht', async () => {
    const s = setup();
    await s.update.tick();
    s.update.dismiss();
    expect(s.saved()).toEqual({ enabled: true, checkedAt: T0, latest: 'v0.7.0', dismissed: 'v0.7.0' });
    createStore(s.db).write('desktopUpdate', { enabled: 'x', checkedAt: 'y', latest: 'v9.9.9/../x', dismissed: 4 });
    const again = setup({ db: s.db });
    expect(again.update.state()).toEqual({ enabled: true, available: null });
    expect(again.update.url()).toBeUndefined();
  });
});

describe('RCP-0038 Probe-Modus und Brücke', () => {
  it('[AK Probe] unechte Quelle ohne Netz: meldet das gestellte Release, sonst nichts Neueres', async () => {
    const plain = await createFakePorts();
    const staged = await createFakePorts({ release: 'v9.9.9' });
    try {
      expect(await plain.release.latest()).toEqual(release('v0.0.0', ['rust-companion-desktop-0.0.0-win-x64.zip']));
      expect(await staged.release.latest()).toEqual(release('v9.9.9', ['rust-companion-desktop-9.9.9-win-x64.zip']));
      expect(staged.probe.releaseRequests()).toBe(1);
    } finally {
      plain.stop();
      staged.stop();
    }
  });

  it('[AK Brücke] Öffnen nimmt keine Adresse an; fremde Fenster bekommen keine Antwort', () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const calls: unknown[][] = [];
    let trusted = true;
    const state = { enabled: true, available: { version: '0.7.0' } };
    registerBridge({ handle: (c, l) => void handlers.set(c, l) }, {
      update: {
        state: () => state,
        setEnabled: (on: unknown) => (calls.push(['set', on]), state),
        dismiss: () => (calls.push(['dismiss']), state),
      },
      openRelease: (...args: unknown[]) => (calls.push(['open', ...args]), true),
      trusted: () => trusted,
    } as never);
    expect(handlers.get(CHANNELS.update)!({})).toBe(state);
    expect(handlers.get(CHANNELS.setUpdateCheck)!({}, false)).toBe(state);
    expect(handlers.get(CHANNELS.dismissUpdate)!({}, 'x')).toBe(state);
    // was die Oberfläche mitschickt, kommt nicht an
    expect(handlers.get(CHANNELS.openRelease)!({}, 'https://example.invalid', { url: 'x' })).toBe(true);
    expect(calls).toEqual([['set', false], ['dismiss'], ['open']]);
    trusted = false;
    for (const c of [CHANNELS.update, CHANNELS.setUpdateCheck, CHANNELS.dismissUpdate, CHANNELS.openRelease]) {
      expect(() => handlers.get(c)!({}, true)).toThrow('Aufruf nicht erlaubt');
    }
    expect(calls.length).toBe(3);
  });

  it('[Nacharbeit Brücke] `rc:update-set` gegen das echte Modul: nur ein Wahrheitswert ändert etwas', async () => {
    const s = setup();
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    registerBridge({ handle: (c, l) => void handlers.set(c, l) }, { update: s.update, trusted: () => true } as never);
    for (const bad of ['x'.repeat(100_000), 0, 1, null, undefined, 'false', [], { enabled: false }]) {
      expect(handlers.get(CHANNELS.setUpdateCheck)!({}, bad)).toEqual({ enabled: true, available: null });
    }
    expect(s.saved()).toBe(null);
    expect(handlers.get(CHANNELS.setUpdateCheck)!({}, false)).toEqual({ enabled: false, available: null });
    expect(s.saved()).toMatchObject({ enabled: false });
    expect(s.source.requests).toBe(0);
  });

  it('[AK Sicherheit] der Hauptprozess öffnet nur die selbst gebaute Adresse; Tests und Rauchtest fragen nie bei GitHub', () => {
    const index = readFileSync(path.join(root, 'apps/desktop/src/main/index.ts'), 'utf8');
    const open = /openRelease: \(\) => \{[\s\S]*?\n {6}\},/.exec(index)?.[0] ?? '';
    expect(open).toContain('desktop.update.url()');
    expect(open).toContain('if (fake) opened.push(url)');
    // die echte Quelle gibt es nur ohne Probe-Modus und ohne den Schalter der Tests
    expect(index).toContain(
      "source: 'release' in ports ? ports.release : realUpdateCheck ? githubReleases(app.getVersion()) : undefined",
    );
    expect(index).toContain("const noUpdateCheck = process.env.RC_DESKTOP_NO_UPDATE_CHECK === '1'");
    // Nacharbeit: ungepackt (Entwicklung) fragt die App nur auf ausdrücklichen Wunsch
    expect(index).toContain(
      "const realUpdateCheck = !noUpdateCheck && (app.isPackaged || process.env.RC_DESKTOP_UPDATE_CHECK === '1');",
    );
    expect(index.match(/githubReleases\(/g)?.length).toBe(1);
    const helper = readFileSync(path.join(root, 'test/helpers/desktop.ts'), 'utf8');
    // nach den Angaben des Tests gesetzt: kein Test kann den Schalter versehentlich aufheben
    expect(helper.indexOf("env.RC_DESKTOP_NO_UPDATE_CHECK = '1'")).toBeGreaterThan(
      helper.indexOf('Object.assign(env, opts.env)'),
    );
    // sonst nirgends im Quelltext der App eine Adresse von GitHub oder ein `fetch`
    const update = readFileSync(path.join(root, 'apps/desktop/src/main/update.ts'), 'utf8');
    expect(update.match(/https:\/\/[^`'"\s]+/g)).toEqual([
      'https://github.com/${REPO}/releases/tag/${tag}',
      'https://api.github.com/repos/${REPO}/releases/latest',
    ]);
  });
});
