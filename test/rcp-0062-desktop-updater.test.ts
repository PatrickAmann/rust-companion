// RCP-0062: Auto-Updater der Desktop-App. Kein Netz: `fetch` ist gestellt, der Tausch ein Port; eigenes, im Test
// erzeugtes Schlüsselpaar (nie der Schlüssel des Releases).
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, createPublicKey, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { registerBridge } from '../apps/desktop/src/main/bridge.js';
import { createFakeUpdate } from '../apps/desktop/src/main/fake-update.js';
import { createStore } from '../apps/desktop/src/main/settings.js';
import { createUpdateCheck, REPO } from '../apps/desktop/src/main/update.js';
import {
  allowedDownloadUrl,
  assetUrl,
  checkManifest,
  createUpdateInstaller,
  DOWNLOAD_HOSTS,
  FAIL_TEXT,
  githubDownloads,
  manifestName,
  NO_SWAP,
  SWAP_FAILED_TEXT,
  UPDATE_PUBLIC_KEY,
  UpdateError,
  verifyManifest,
  ZIP_MAX_BYTES,
  zipName,
  type UpdateSwap,
} from '../apps/desktop/src/main/updater.js';
import {
  isInside,
  SWAP_SCRIPT,
  swapStart,
  windowsSwap,
  type SwapSpawn,
} from '../apps/desktop/src/main/updater-swap.js';
import { CHANNELS, type UpdateInstall } from '../apps/desktop/src/shared/api.js';
import { openDb } from '../packages/core/src/db/index.js';

const root = path.resolve(import.meta.dirname, '..');
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
/** Ordner mit Leerzeichen und Sonderzeichen im Namen */
const tmp = () => {
  const d = mkdtempSync(path.join(tmpdir(), "rc upd [x] $y 'z' ä-"));
  dirs.push(d);
  return d;
};

const keyX = (k: KeyObject) => createPublicKey(k).export({ format: 'jwk' }).x as string;
const pair = () => {
  const { privateKey } = generateKeyPairSync('ed25519');
  return { privateKey, x: keyX(privateKey) };
};
const KEY = pair();
const OTHER = pair();

interface Fixture {
  zip: Buffer;
  manifest: Buffer;
  sig: string;
}
function fixture(
  over: { version?: string; file?: string; size?: number; sha256?: string; extra?: object } = {},
  key = KEY.privateKey,
): Fixture {
  const zip = Buffer.alloc(300_000, 7);
  const version = over.version ?? '0.7.0';
  const manifest = Buffer.from(
    JSON.stringify({
      v: 1,
      version,
      file: over.file ?? zipName(version),
      size: over.size ?? zip.length,
      sha256: over.sha256 ?? createHash('sha256').update(zip).digest('hex'),
      ...over.extra,
    }),
  );
  return { zip, manifest, sig: `${sign(null, manifest, key).toString('base64')}\n` };
}

/** Gestellter `fetch`: `github.com` leitet wie GitHub weiter, der Asset-Host liefert */
function server(f: Fixture, opts: { tag?: string; redirectTo?: string; slow?: boolean; zip?: Buffer } = {}) {
  const tag = opts.tag ?? 'v0.7.0';
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    const u = new URL(url);
    const prefix = `/${REPO}/releases/download/${tag}/`;
    if (u.hostname === 'github.com' && u.pathname.startsWith(prefix)) {
      const name = u.pathname.slice(prefix.length);
      return new Response(null, {
        status: 302,
        headers: { location: opts.redirectTo ?? `https://release-assets.githubusercontent.com/a/${name}?sig=1` },
      });
    }
    if (u.hostname === 'release-assets.githubusercontent.com') {
      const name = u.pathname.slice('/a/'.length);
      if (name.endsWith('-update.json')) return new Response(f.manifest);
      if (name.endsWith('-update.json.sig')) return new Response(f.sig);
      if (name.endsWith('.zip')) {
        const bytes = opts.zip ?? f.zip;
        if (!opts.slow) return new Response(bytes);
        let i = 0;
        return new Response(
          new ReadableStream<Uint8Array>({
            async pull(c) {
              await new Promise((r) => setTimeout(r, 30));
              if (init?.signal?.aborted) return c.error(new Error('abgebrochen'));
              if (i >= bytes.length) return c.close();
              c.enqueue(new Uint8Array(bytes.subarray(i, i + 10_000)));
              i += 10_000;
            },
          }),
        );
      }
    }
    return new Response('nein', { status: 404 });
  }) as typeof fetch;
  return {
    fetcher,
    calls,
    kinds: () => calls.map((c) => c.url.replace(/^https:\/\/([^/]+).*?([^/?]+)(\?.*)?$/, '$1 $2')),
  };
}

function memorySwap(over: Partial<UpdateSwap> = {}) {
  const dir = path.join(tmp(), 'update');
  const launches: [string, string, string][] = [];
  const swap: UpdateSwap = {
    supported: true,
    async prepare() {
      mkdirSync(dir, { recursive: true });
      return { ok: true, dir };
    },
    async launch(zip, from, to) {
      launches.push([zip, from, to]);
    },
    outcome: () => undefined,
    cleanup: async () => undefined,
    ...over,
  };
  return { swap, dir, launches };
}

const AVAILABLE = { tag: 'v0.7.0', version: '0.7.0' };

function setup(
  opts: {
    f?: Fixture;
    srv?: Parameters<typeof server>[1];
    swap?: Partial<UpdateSwap>;
    version?: string;
    key?: string;
    blocked?: string;
  } = {},
) {
  const f = opts.f ?? fixture();
  const srv = server(f, opts.srv);
  const sw = memorySwap(opts.swap);
  const logs: string[] = [];
  let changes = 0;
  const installer = createUpdateInstaller({
    version: opts.version ?? '0.6.0',
    publicKey: opts.key ?? KEY.x,
    downloads: githubDownloads(opts.version ?? '0.6.0', srv.fetcher),
    swap: sw.swap,
    blocked: () => opts.blocked,
    log: (area, text) => void logs.push(`${area}: ${text}`),
    onChange: () => void changes++,
  });
  /** wartet, bis der Ablauf steht (fertig, gescheitert oder zurück auf „bereit“) */
  const settle = async (available = AVAILABLE): Promise<UpdateInstall | undefined> => {
    for (let i = 0; i < 400; i++) {
      const s = installer.state(available);
      if (!s || !['check', 'download', 'verify'].includes(s.phase)) return s;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error('Ablauf endet nicht');
  };
  return { f, srv, sw, installer, logs, settle, changes: () => changes };
}

const failed = (code: keyof typeof FAIL_TEXT) => ({ phase: 'failed', text: FAIL_TEXT[code], retry: true });

describe('RCP-0062 Prüfkette', () => {
  it('[AK gültig] signiertes Manifest, neuere Version, Download, Prüfsumme: Tausch mit dem geprüften ZIP', async () => {
    const s = setup();
    expect(s.installer.state(AVAILABLE)).toEqual({ phase: 'ready' });
    expect(s.installer.start(AVAILABLE)).toEqual({ ok: true });
    expect(await s.settle()).toEqual({ phase: 'restart' });
    const zip = path.join(s.sw.dir, zipName('0.7.0'));
    expect(s.sw.launches).toEqual([[zip, '0.6.0', '0.7.0']]);
    expect(readFileSync(zip).equals(s.f.zip)).toBe(true);
    // Reihenfolge: Manifest, Signatur, ZIP; jede Anfrage erst über github.com, dann den Asset-Host
    expect(s.srv.kinds()).toEqual([
      `github.com ${manifestName('0.7.0')}`,
      `release-assets.githubusercontent.com ${manifestName('0.7.0')}`,
      `github.com ${manifestName('0.7.0')}.sig`,
      `release-assets.githubusercontent.com ${manifestName('0.7.0')}.sig`,
      `github.com ${zipName('0.7.0')}`,
      `release-assets.githubusercontent.com ${zipName('0.7.0')}`,
    ]);
    // anonym: keine Cookies, keine Zugangsdaten, Weiterleitungen nur von Hand
    for (const c of s.srv.calls) {
      expect(c.init).toMatchObject({ credentials: 'omit', redirect: 'manual' });
      expect(Object.keys(c.init!.headers as object).sort()).toEqual(['accept', 'user-agent']);
    }
    expect(s.logs.join('\n')).not.toContain(s.sw.dir);
  });

  it('[AK Signatur] fremder Schlüssel, verändertes Manifest, kaputte Signatur: verworfen, kein ZIP geladen', async () => {
    const cases: Fixture[] = [];
    cases.push(fixture({}, OTHER.privateKey));
    const changed = fixture();
    changed.manifest = Buffer.from(changed.manifest.toString().replace('"size":300000', '"size":300001'));
    cases.push(changed);
    cases.push({ ...fixture(), sig: 'kein base64\n' });
    cases.push({ ...fixture(), sig: `${Buffer.alloc(64).toString('base64')}\n` });
    for (const f of cases) {
      const s = setup({ f });
      s.installer.start(AVAILABLE);
      expect(await s.settle()).toEqual(failed('signature'));
      expect(s.srv.kinds().some((k) => k.endsWith('.zip'))).toBe(false);
      expect(s.sw.launches).toEqual([]);
    }
    // die App prüft mit ihrem Schlüssel: ein für einen anderen Schlüssel gültiges Manifest gilt nicht
    const s = setup({ key: OTHER.x });
    s.installer.start(AVAILABLE);
    expect(await s.settle()).toEqual(failed('signature'));
  });

  it('[AK Version] ältere oder gleiche Version und Tag ungleich Version: verworfen', async () => {
    for (const [f, version] of [
      [fixture({ version: '0.6.0' }), '0.6.0'],
      [fixture({ version: '0.5.9' }), '0.6.0'],
      [fixture({ version: '0.7.0' }), '0.7.0'],
      [fixture({ version: '0.8.0' }), '0.6.0'],
    ] as const) {
      const s = setup({ f, version });
      s.installer.start(AVAILABLE);
      expect(await s.settle()).toEqual(failed('version'));
      expect(s.sw.launches).toEqual([]);
    }
    const own = [0, 6, 0] as [number, number, number];
    expect(() => checkManifest(JSON.parse(fixture().manifest.toString()), { own, tag: 'v0.7.0' })).not.toThrow();
    expect(() => checkManifest(JSON.parse(fixture().manifest.toString()), { own, tag: 'v0.7.1' })).toThrow('version');
  });

  it('[AK Dateiname] fremder Dateiname im Manifest: verworfen, nichts geladen', async () => {
    for (const file of ['evil.exe', '../rust-companion-desktop-0.7.0-win-x64.zip', zipName('0.7.1')]) {
      const s = setup({ f: fixture({ file }) });
      s.installer.start(AVAILABLE);
      expect(await s.settle()).toEqual(failed('file'));
      expect(s.srv.kinds().some((k) => k.endsWith('.zip') || k.endsWith('.exe'))).toBe(false);
    }
  });

  it('[AK Größe] zu groß laut Manifest: nichts geladen; abweichende Größe: Datei gelöscht', async () => {
    const big = setup({ f: fixture({ size: ZIP_MAX_BYTES + 1 }) });
    big.installer.start(AVAILABLE);
    expect(await big.settle()).toEqual(failed('too_large'));
    expect(big.srv.kinds().some((k) => k.endsWith('.zip'))).toBe(false);
    // Datei größer als angekündigt: Abbruch beim Überschreiten
    const longer = setup({ f: fixture({ size: 1000 }) });
    longer.installer.start(AVAILABLE);
    expect(await longer.settle()).toEqual(failed('size'));
    // Datei kürzer als angekündigt
    const shorter = setup({ f: fixture({ size: 300_001 }) });
    shorter.installer.start(AVAILABLE);
    expect(await shorter.settle()).toEqual(failed('size'));
    for (const s of [longer, shorter]) {
      expect(existsSync(s.sw.dir) ? readdirSync(s.sw.dir) : []).toEqual([]);
      expect(s.sw.launches).toEqual([]);
    }
  });

  it('[AK Prüfsumme] falscher Hash: verworfen und gelöscht, kein Tausch', async () => {
    const f = fixture();
    const s = setup({ f, srv: { zip: Buffer.alloc(f.zip.length, 8) } });
    s.installer.start(AVAILABLE);
    expect(await s.settle()).toEqual(failed('hash'));
    expect(readdirSync(s.sw.dir)).toEqual([]);
    expect(s.sw.launches).toEqual([]);
  });

  it('[AK Weiterleitung] nur https und nur GitHubs Hosts; alles andere bricht vor der Anfrage ab', async () => {
    for (const target of [
      'https://example.invalid/x',
      'http://release-assets.githubusercontent.com/a/x',
      'https://release-assets.githubusercontent.com.example.invalid/a/x',
      'https://user:pw@release-assets.githubusercontent.com/a/x',
      'https://release-assets.githubusercontent.com:8443/a/x',
      'file:///etc/passwd',
    ]) {
      const s = setup({ srv: { redirectTo: target } });
      s.installer.start(AVAILABLE);
      expect(await s.settle()).toEqual(failed('redirect'));
      // die fremde Adresse wurde nie angefragt
      expect(s.srv.calls.map((c) => new URL(c.url).hostname)).toEqual(['github.com']);
    }
    expect(DOWNLOAD_HOSTS).toEqual([
      'github.com',
      'release-assets.githubusercontent.com',
      'objects.githubusercontent.com',
      'github-releases.githubusercontent.com',
    ]);
    expect(allowedDownloadUrl('https://objects.githubusercontent.com/x')).toBe(true);
    expect(allowedDownloadUrl('https://raw.githubusercontent.com/x')).toBe(false);
    // Endlosschleife von Weiterleitungen
    const loop = githubDownloads(
      '0.6.0',
      (async () =>
        new Response(null, { status: 302, headers: { location: 'https://github.com/loop' } })) as typeof fetch,
    );
    await expect(loop.small('https://github.com/x', 100, new AbortController().signal)).rejects.toThrow('redirect');
  });

  it('[AK Abbruch] Abbrechen während des Downloads: nichts geändert, Datei gelöscht, wieder „bereit“', async () => {
    const s = setup({ srv: { slow: true } });
    s.installer.start(AVAILABLE);
    for (let i = 0; i < 200 && s.installer.state(AVAILABLE)?.phase !== 'download'; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    await new Promise((r) => setTimeout(r, 80));
    const progress = s.installer.state(AVAILABLE) as Extract<UpdateInstall, { phase: 'download' }>;
    expect(progress.phase).toBe('download');
    expect(progress.total).toBe(300_000);
    expect(s.installer.cancel()).toBe(true);
    expect(await s.settle()).toEqual({ phase: 'ready' });
    expect(readdirSync(s.sw.dir)).toEqual([]);
    expect(s.sw.launches).toEqual([]);
    expect(s.installer.cancel()).toBe(false);
  });

  it('[AK Vorbedingungen] nicht beschreibbar, Anmeldefenster offen, läuft schon, ohne Version, nicht unterstützt', async () => {
    const ro = setup({ swap: { prepare: async () => ({ ok: false, code: 'not_writable' }) } });
    ro.installer.start(AVAILABLE);
    expect(await ro.settle()).toEqual(failed('not_writable'));
    expect(ro.srv.calls).toEqual([]);

    const blocked = setup({ blocked: 'Erst das Anmeldefenster schließen, dann aktualisieren.' });
    expect(blocked.installer.start(AVAILABLE)).toEqual({
      ok: false,
      text: 'Erst das Anmeldefenster schließen, dann aktualisieren.',
    });
    expect(blocked.installer.state(AVAILABLE)).toEqual({ phase: 'ready' });

    const twice = setup({ srv: { slow: true } });
    expect(twice.installer.start(AVAILABLE)).toEqual({ ok: true });
    expect(twice.installer.start(AVAILABLE)).toEqual({ ok: false, text: 'Ein Update läuft schon.' });
    twice.installer.cancel();
    await twice.settle();

    const none = setup();
    expect(none.installer.start(undefined).ok).toBe(false);
    expect(none.installer.state(undefined)).toBeUndefined();

    const unsupported = createUpdateInstaller({
      version: '0.6.0',
      publicKey: KEY.x,
      downloads: githubDownloads('0.6.0', (async () => {
        throw new Error('kein Netz erwartet');
      }) as typeof fetch),
      swap: NO_SWAP,
      blocked: () => undefined,
      log: () => undefined,
      onChange: () => undefined,
    });
    expect(unsupported.state(AVAILABLE)).toEqual({ phase: 'unsupported' });
    expect(unsupported.start(AVAILABLE)).toEqual({ ok: false, text: FAIL_TEXT.unsupported });
  });

  it('[AK Tausch] scheitert der Start des Tauschs: Hinweis, ZIP gelöscht; erneuter Versuch möglich', async () => {
    const s = setup({
      swap: {
        launch: async () => {
          throw new Error('spawn EACCES C:\\Users\\Jemand\\geheim');
        },
      },
    });
    s.installer.start(AVAILABLE);
    expect(await s.settle()).toEqual(failed('launch'));
    expect(readdirSync(s.sw.dir)).toEqual([]);
    // Log nur feste Texte und die Art des Fehlers, nie die Meldung (Pfade)
    expect(s.logs.join('\n')).not.toContain('Jemand');
    s.installer.dismiss();
    expect(s.installer.state(AVAILABLE)).toEqual({ phase: 'ready' });
  });

  it('[AK Ergebnis] früherer Tausch: eingespielt oder gescheitert, ausblendbar', () => {
    const ok = createUpdateInstaller({
      version: '0.7.0',
      publicKey: KEY.x,
      downloads: githubDownloads('0.7.0'),
      swap: { ...NO_SWAP, supported: true, outcome: () => ({ ok: true, to: '0.7.0' }) },
      blocked: () => undefined,
      log: () => undefined,
      onChange: () => undefined,
    });
    expect(ok.state(undefined)).toEqual({ phase: 'done', version: '0.7.0' });
    ok.dismiss();
    expect(ok.state(undefined)).toBeUndefined();
    const bad = createUpdateInstaller({
      version: '0.6.0',
      publicKey: KEY.x,
      downloads: githubDownloads('0.6.0'),
      swap: { ...NO_SWAP, supported: true, outcome: () => ({ ok: false, to: '0.7.0' }) },
      blocked: () => undefined,
      log: () => undefined,
      onChange: () => undefined,
    });
    expect(bad.state(AVAILABLE)).toEqual({ phase: 'failed', text: SWAP_FAILED_TEXT, retry: true });
    expect(bad.state(undefined)).toEqual({ phase: 'failed', text: SWAP_FAILED_TEXT, retry: false });
  });

  it('[AK Manifest] feste Form: zusätzliche Felder, falsche Typen, kein JSON gelten nicht', () => {
    const signed = (text: string) => ({
      bytes: Buffer.from(text),
      sig: Buffer.from(sign(null, Buffer.from(text), KEY.privateKey).toString('base64')),
    });
    const good = fixture();
    expect(verifyManifest(good.manifest, Buffer.from(good.sig), KEY.x).version).toBe('0.7.0');
    for (const text of [
      JSON.stringify({ ...JSON.parse(good.manifest.toString()), url: 'https://example.invalid' }),
      JSON.stringify({ ...JSON.parse(good.manifest.toString()), v: 2 }),
      JSON.stringify({ ...JSON.parse(good.manifest.toString()), size: '300000' }),
      JSON.stringify({ ...JSON.parse(good.manifest.toString()), sha256: 'ABC' }),
      JSON.stringify({ ...JSON.parse(good.manifest.toString()), version: 'v0.7.0' }),
      '[1]',
      'kein json',
    ]) {
      const { bytes, sig } = signed(text);
      expect(() => verifyManifest(bytes, sig, KEY.x), text).toThrow(UpdateError);
    }
  });

  it('[AK Adresse] Adressen baut die App aus Repo, geprüftem Tag und festem Namensmuster', () => {
    expect(assetUrl('v0.7.0', zipName('0.7.0'))).toBe(
      'https://github.com/PatrickAmann/rust-companion/releases/download/v0.7.0/rust-companion-desktop-0.7.0-win-x64.zip',
    );
    expect(assetUrl('v0.7.0', `${manifestName('0.7.0')}.sig`)).toContain('-update.json.sig');
    for (const [tag, name] of [
      ['v0.7.0/..', zipName('0.7.0')],
      ['latest', zipName('0.7.0')],
      ['v0.7.0', 'evil.exe'],
      ['v0.7.0', `../${zipName('0.7.0')}`],
      ['v0.7.0', `${zipName('0.7.0')}?x=1`],
    ]) {
      expect(assetUrl(tag!, name!)).toBeUndefined();
    }
  });
});

describe('RCP-0062 Skripte gegen die Prüfung der App', () => {
  const keygen = path.join(root, 'scripts/update-keygen.mjs');
  const signer = path.join(root, 'scripts/sign-update.mjs');
  const verifier = path.join(root, 'scripts/verify-update.mjs');

  it('[AK Keygen] privater Schlüssel nur in der Datei (0600), nie überschrieben; ausgegeben wird nur der öffentliche', () => {
    const d = tmp();
    const file = path.join(d, 'key.pem');
    const out = execFileSync(process.execPath, [keygen, file], { encoding: 'utf8' });
    expect(out).toMatch(/^[A-Za-z0-9_-]{43}\n$/);
    expect(out).not.toContain('PRIVATE');
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const pem = readFileSync(file, 'utf8');
    expect(pem).toContain('BEGIN PRIVATE KEY');
    const again = spawnSync(process.execPath, [keygen, file], { encoding: 'utf8' });
    expect(again.status).toBe(1);
    expect(again.stdout).toBe('');
    expect(readFileSync(file, 'utf8')).toBe(pem);
    expect(spawnSync(process.execPath, [keygen], { encoding: 'utf8' }).status).toBe(2);
  });

  it('[AK Signieren] Manifest und Signatur aus dem Skript bestehen die Prüfung der App', () => {
    const d = tmp();
    const file = path.join(d, 'key.pem');
    const x = execFileSync(process.execPath, [keygen, file], { encoding: 'utf8' }).trim();
    const zip = path.join(d, zipName('0.7.0'));
    const content = Buffer.alloc(12_345, 3);
    writeFileSync(zip, content);
    const env = { ...process.env, RC_UPDATE_SIGNING_KEY_FILE: file };
    const out = execFileSync(process.execPath, [signer, zip], { encoding: 'utf8', env });
    expect(out).not.toContain('PRIVATE');
    expect(out).toContain(`public key: ${x}`);
    const manifest = readFileSync(path.join(d, manifestName('0.7.0')));
    const sig = readFileSync(path.join(d, `${manifestName('0.7.0')}.sig`));
    const m = verifyManifest(manifest, sig, x);
    expect(m).toEqual({
      v: 1,
      version: '0.7.0',
      file: zipName('0.7.0'),
      size: content.length,
      sha256: createHash('sha256').update(content).digest('hex'),
    });
    expect(() => checkManifest(m, { own: [0, 6, 0], tag: 'v0.7.0' })).not.toThrow();
    // mit einem anderen öffentlichen Schlüssel (dem der App) gilt die Signatur nicht
    expect(() => verifyManifest(manifest, sig, OTHER.x)).toThrow('signature');
    // Schlüssel als PEM in der Umgebung geht ebenso
    const viaEnv = execFileSync(process.execPath, [signer, zip, d], {
      encoding: 'utf8',
      env: { ...process.env, RC_UPDATE_SIGNING_KEY: readFileSync(file, 'utf8') },
    });
    expect(viaEnv).toContain(x);
  });

  it('[AK Signieren] ohne Schlüssel Exit 2; falscher Schlüssel für die App oder falscher Name: Exit 1, nichts geschrieben', () => {
    const d = tmp();
    const file = path.join(d, 'key.pem');
    execFileSync(process.execPath, [keygen, file], { encoding: 'utf8' });
    const zip = path.join(d, zipName('0.7.0'));
    writeFileSync(zip, 'x');
    const clean = { ...process.env };
    delete clean.RC_UPDATE_SIGNING_KEY;
    delete clean.RC_UPDATE_SIGNING_KEY_FILE;
    expect(spawnSync(process.execPath, [signer, zip], { env: clean }).status).toBe(2);
    const wrong = spawnSync(process.execPath, [signer, zip], {
      encoding: 'utf8',
      env: { ...clean, RC_UPDATE_SIGNING_KEY_FILE: file, RC_UPDATE_EXPECT_PUBLIC_KEY: OTHER.x },
    });
    expect(wrong.status).toBe(1);
    expect(existsSync(path.join(d, manifestName('0.7.0')))).toBe(false);
    const other = path.join(d, 'rust-companion-desktop-0.7.0-linux-x64.zip');
    writeFileSync(other, 'x');
    expect(
      spawnSync(process.execPath, [signer, other], { env: { ...clean, RC_UPDATE_SIGNING_KEY_FILE: file } }).status,
    ).toBe(1);
  });

  it('[AK Prüfskript] verify-update liest den Schlüssel aus der Quelle der App; fremder Schlüssel oder anderes ZIP: Exit 1', () => {
    const d = tmp();
    const file = path.join(d, 'key.pem');
    const x = execFileSync(process.execPath, [keygen, file], { encoding: 'utf8' }).trim();
    const zip = path.join(d, zipName('0.7.0'));
    writeFileSync(zip, Buffer.alloc(5000, 1));
    execFileSync(process.execPath, [signer, zip], { env: { ...process.env, RC_UPDATE_SIGNING_KEY_FILE: file } });
    const manifest = path.join(d, manifestName('0.7.0'));
    const sig = `${manifest}.sig`;
    // Quelle der App mit dem Test-Schlüssel (gleiche Zeile wie in updater.ts)
    const source = path.join(d, 'updater.ts');
    writeFileSync(source, `export const UPDATE_PUBLIC_KEY = '${x}';\n`);
    const run = (args: string[], src = source) =>
      spawnSync(process.execPath, [verifier, ...args], {
        encoding: 'utf8',
        env: { ...process.env, RC_UPDATE_APP_SOURCE: src },
      });
    const ok = run([manifest, sig, zip]);
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stdout).toContain(x);
    expect(run([manifest, sig]).status).toBe(0);
    // anderer Schlüssel in der App (wie ein Secret, das nicht zum eingebauten Schlüssel passt)
    const other = path.join(d, 'other.ts');
    writeFileSync(other, `export const UPDATE_PUBLIC_KEY = '${OTHER.x}';\n`);
    const wrong = run([manifest, sig, zip], other);
    expect(wrong.status).toBe(1);
    expect(wrong.stderr).toContain('öffentlichen Schlüssel der App');
    // gegen den echten Schlüssel der App (ohne RC_UPDATE_APP_SOURCE) gilt eine Test-Signatur nie
    const clean = { ...process.env };
    delete clean.RC_UPDATE_APP_SOURCE;
    expect(spawnSync(process.execPath, [verifier, manifest, sig, zip], { env: clean }).status).toBe(1);
    // ZIP verändert
    writeFileSync(zip, Buffer.alloc(5000, 2));
    expect(run([manifest, sig, zip]).status).toBe(1);
    // Aufruf ohne Dateien, Quelle ohne Schlüssel
    expect(run([]).status).toBe(2);
    writeFileSync(other, 'nichts\n');
    expect(run([manifest, sig], other).status).toBe(2);
  });

  it('[AK Schlüssel] der öffentliche Schlüssel der App ist ein Ed25519-Schlüssel und steht an genau einer Stelle', () => {
    expect(UPDATE_PUBLIC_KEY).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: UPDATE_PUBLIC_KEY }, format: 'jwk' });
    expect(key.asymmetricKeyType).toBe('ed25519');
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const file = path.join(dir, name);
        if (statSync(file).isDirectory()) walk(file);
        else if (readFileSync(file, 'utf8').includes(UPDATE_PUBLIC_KEY)) hits.push(path.relative(root, file));
      }
    };
    walk(path.join(root, 'apps/desktop/src'));
    expect(hits).toEqual(['apps/desktop/src/main/updater.ts']);
    // der Workflow liest ihn aus dieser einen Stelle
    const workflow = readFileSync(path.join(root, '.github/workflows/release.yml'), 'utf8');
    expect(workflow).toContain("UPDATE_PUBLIC_KEY = '[A-Za-z0-9_-]{43}'");
    expect(readFileSync(path.join(root, 'apps/desktop/src/main/updater.ts'), 'utf8')).toContain(
      `export const UPDATE_PUBLIC_KEY = '${UPDATE_PUBLIC_KEY}';`,
    );
  });
});

describe('RCP-0062 Tausch unter Windows (Port gestellt, nur die Dateien)', () => {
  function swapSetup(opts: { dataName?: string; status?: string; pendingAt?: number; version?: string } = {}) {
    const appDir = path.join(tmp(), 'Rust Companion [neu]');
    mkdirSync(appDir, { recursive: true });
    const spawned: { command: string; args: string[]; options: object }[] = [];
    let quits = 0;
    let fail: 'error' | 'exit' | 'silent' | undefined;
    const spawn: SwapSpawn = (command, args, options) => {
      spawned.push({ command, args, options });
      // das gestartete Skript meldet sich mit `started.txt` (hier gestellt)
      if (!fail) writeFileSync(path.join(appDir, 'update', 'started.txt'), 'started');
      return {
        once(event, fn) {
          if (fail === 'error' && event === 'error') setTimeout(() => fn(new Error('ENOENT')), 1);
          if (fail !== 'error' && event === 'exit') setTimeout(() => fn(fail === 'exit' ? 1 : 0), 1);
          return this;
        },
        unref() {},
      };
    };
    const swap = windowsSwap({
      exePath: path.join(appDir, 'rust-companion.exe'),
      dataDir: path.join(appDir, opts.dataName ?? 'data'),
      version: opts.version ?? '0.6.0',
      pid: 4242,
      systemRoot: 'C:\\Windows',
      quit: () => void quits++,
      now: () => 10_000_000,
      spawn,
      startedTimeoutMs: 300,
    });
    return {
      appDir,
      swap,
      spawned,
      quits: () => quits,
      setFail: (how: 'error' | 'exit' | 'silent' = 'error') => void (fail = how),
    };
  }

  it('[AK Tausch] beschreibbar: Ordner `update`; Datenordner mit anderem Namen im Programmordner: abgelehnt', async () => {
    const s = swapSetup();
    expect(await s.swap.prepare()).toEqual({ ok: true, dir: path.join(s.appDir, 'update') });
    expect(readdirSync(s.appDir)).toEqual(['update']);
    expect(await swapSetup({ dataName: 'profil' }).swap.prepare()).toEqual({ ok: false, code: 'location' });
    expect(isInside('/a/b', '/a/b/c')).toBe(true);
    expect(isInside('/a/b', '/a/bc')).toBe(false);
  });

  it('[AK Tausch] Hilfsskript mit festem Inhalt, Argumente nur PID, Programmordner, ZIP; danach beendet sich die App', async () => {
    const s = swapSetup();
    const prep = await s.swap.prepare();
    if (!prep.ok) throw new Error('prepare');
    const zip = path.join(prep.dir, zipName('0.7.0'));
    writeFileSync(zip, 'zip');
    await s.swap.launch(zip, '0.6.0', '0.7.0');
    expect(readFileSync(path.join(prep.dir, 'swap.ps1'), 'utf8')).toBe(SWAP_SCRIPT);
    expect(JSON.parse(readFileSync(path.join(prep.dir, 'pending.json'), 'utf8'))).toEqual({
      from: '0.6.0',
      to: '0.7.0',
      at: 10_000_000,
    });
    expect(s.spawned).toHaveLength(1);
    expect(s.spawned[0]!.command).toMatch(/WindowsPowerShell[\\/]v1\.0[\\/]powershell\.exe$/);
    // RCP-0071: nicht losgelöst (PowerShell ohne Konsole beendet sich sofort), sondern ein Starter mit Start-Process
    expect(s.spawned[0]!.options).toMatchObject({ detached: false, stdio: 'ignore', windowsHide: true });
    expect(s.spawned[0]!.args.slice(0, 5)).toEqual([
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
    ]);
    const q = (text: string) => `'"${text.replace(/'/g, "''")}"'`;
    expect(s.spawned[0]!.args[5]).toBe(
      `Start-Process -FilePath '${s.spawned[0]!.command}' -WindowStyle Hidden -ArgumentList ` +
        [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-WindowStyle',
          'Hidden',
          '-File',
          path.join(prep.dir, 'swap.ps1'),
          '-ParentPid',
          '4242',
          '-AppDir',
          s.appDir,
          '-Zip',
          zip,
        ]
          .map(q)
          .join(','),
    );
    expect(s.spawned[0]!.args).toHaveLength(6);
    expect(s.quits()).toBe(1);
    // scheitert der Start des Skripts, endet die App nicht
    const f = swapSetup();
    f.setFail();
    const p2 = await f.swap.prepare();
    if (!p2.ok) throw new Error('prepare');
    await expect(f.swap.launch(path.join(p2.dir, 'x.zip'), '0.6.0', '0.7.0')).rejects.toThrow();
    expect(f.quits()).toBe(0);
  });

  it('[RCP-0071] die App endet nur, wenn der Starter gelang und das Skript sich gemeldet hat', async () => {
    for (const how of ['exit', 'silent'] as const) {
      const s = swapSetup();
      s.setFail(how);
      const prep = await s.swap.prepare();
      if (!prep.ok) throw new Error('prepare');
      await expect(s.swap.launch(path.join(prep.dir, 'x.zip'), '0.6.0', '0.7.0'), how).rejects.toThrow();
      expect(s.quits(), how).toBe(0);
      // kein Merker: der nächste Start meldet kein gescheitertes Update
      expect(existsSync(path.join(prep.dir, 'pending.json')), how).toBe(false);
      expect(s.swap.outcome(), how).toBeUndefined();
    }
    // ein Rest von `started.txt` aus einem früheren Versuch zählt nicht
    const old = swapSetup();
    old.setFail('silent');
    const prep = await old.swap.prepare();
    if (!prep.ok) throw new Error('prepare');
    writeFileSync(path.join(prep.dir, 'started.txt'), 'started');
    await expect(old.swap.launch(path.join(prep.dir, 'x.zip'), '0.6.0', '0.7.0')).rejects.toThrow();
    expect(old.quits()).toBe(0);
  });

  it('[RCP-0071] Starter: Pfade als Literale, Hochkomma verdoppelt; nicht übergebbare Pfade werden abgelehnt', () => {
    const ps = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
    const start = swapStart(
      ps,
      "C:\\A's [x] $y\\update\\swap.ps1",
      7,
      "C:\\A's [x] $y",
      "C:\\A's [x] $y\\update\\a.zip",
    );
    expect(start.command).toBe(ps);
    expect(start.args[5]).toContain(`'"C:\\A''s [x] $y\\update\\swap.ps1"'`);
    expect(start.args[5]).toContain(`'-AppDir','"C:\\A''s [x] $y"'`.replace("'-AppDir'", `'"-AppDir"'`));
    for (const bad of ['C:\\a"b', 'C:\\a\\', 'C:\\a\nb']) {
      expect(() => swapStart(ps, 'C:\\s.ps1', 7, bad, 'C:\\z.zip'), bad).toThrow();
    }
    expect(SWAP_SCRIPT).toContain("'started.txt'");
  });

  it('[AK Ergebnis] beim nächsten Start: eingespielt nur mit Erfolg und neuer Version; aufräumen erst danach', async () => {
    const write = (appDir: string, status: string | undefined, at = 10_000_000) => {
      const dir = path.join(appDir, 'update');
      mkdirSync(path.join(dir, 'alt'), { recursive: true });
      writeFileSync(path.join(dir, 'alt', 'rust-companion.exe'), 'alt');
      writeFileSync(path.join(dir, 'pending.json'), JSON.stringify({ from: '0.6.0', to: '0.7.0', at }));
      if (status !== undefined) writeFileSync(path.join(dir, 'status.txt'), status);
      return dir;
    };
    // gelungen: neue Version läuft, alles weg
    const ok = swapSetup({ version: '0.7.0' });
    const okDir = write(ok.appDir, 'ok');
    expect(ok.swap.outcome()).toEqual({ ok: true, to: '0.7.0' });
    await ok.swap.cleanup();
    expect(existsSync(okDir)).toBe(false);
    // „ok“ gemeldet, aber die alte Version läuft: gescheitert
    const stale = swapSetup({ version: '0.6.0' });
    write(stale.appDir, 'ok');
    expect(stale.swap.outcome()).toEqual({ ok: false, to: '0.7.0' });
    // gescheitert, alte Fassung nicht ganz zurückgeholt: `alt` bleibt liegen
    const bad = swapSetup();
    const badDir = write(bad.appDir, 'failed:new');
    expect(bad.swap.outcome()).toEqual({ ok: false, to: '0.7.0' });
    await bad.swap.cleanup();
    expect(readdirSync(badDir)).toEqual(['alt']);
    // ohne Ergebnis und jung: das Skript läuft womöglich noch, nichts anfassen
    const young = swapSetup();
    const youngDir = write(young.appDir, undefined, 10_000_000 - 1000);
    expect(young.swap.outcome()).toBeUndefined();
    await young.swap.cleanup();
    expect(existsSync(path.join(youngDir, 'pending.json'))).toBe(true);
    // ohne Ergebnis und alt: gescheitert
    const old = swapSetup();
    write(old.appDir, undefined, 1);
    expect(old.swap.outcome()).toEqual({ ok: false, to: '0.7.0' });
    // kein Merker: nichts
    expect(swapSetup().swap.outcome()).toBeUndefined();
  });
});

describe('RCP-0062 Anbindung', () => {
  it('[AK Hinweis] der Stand des Updaters steht im Update-Stand, nur mit Hinweis oder Ergebnis', async () => {
    const db = openDb(':memory:');
    const s = setup();
    const update = createUpdateCheck({
      store: createStore(db),
      now: () => Date.UTC(2026, 11, 14),
      version: '0.6.0',
      source: { latest: async () => ({ tag: 'v0.7.0', prerelease: false, draft: false, assets: [zipName('0.7.0')] }) },
      log: () => undefined,
      onChange: () => undefined,
      installer: s.installer,
    });
    expect(update.state()).toEqual({ enabled: true, available: null });
    expect(update.install().ok).toBe(false);
    await update.tick();
    expect(update.state()).toEqual({ enabled: true, available: { version: '0.7.0' }, install: { phase: 'ready' } });
    expect(update.install()).toEqual({ ok: true });
    expect(await s.settle()).toEqual({ phase: 'restart' });
    // ausgeschaltet: kein Hinweis, kein Knopf
    const off = createUpdateCheck({
      store: createStore(openDb(':memory:')),
      now: () => 1,
      version: '0.6.0',
      source: undefined,
      log: () => undefined,
      onChange: () => undefined,
      installer: setup().installer,
    });
    expect(off.state()).toEqual({ enabled: true, available: null });
  });

  it('[AK Brücke] Aktualisieren, Abbrechen, Ausblenden nur aus dem Hauptfenster und ohne Argumente', () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const calls: unknown[][] = [];
    let viewer: string | undefined = 'main';
    let trusted = true;
    const state = { enabled: true, available: { version: '0.7.0' }, install: { phase: 'ready' } };
    registerBridge({ handle: (c, l) => void handlers.set(c, l) }, {
      update: {
        state: () => state,
        setEnabled: () => state,
        dismiss: () => state,
        install: (...args: unknown[]) => (calls.push(['install', ...args]), { ok: true }),
        cancelInstall: (...args: unknown[]) => (calls.push(['cancel', ...args]), true),
        dismissNotice: (...args: unknown[]) => (calls.push(['notice', ...args]), state),
      },
      openRelease: () => false,
      viewer: () => viewer,
      trusted: () => trusted,
    } as never);
    expect(handlers.get(CHANNELS.installUpdate)!({}, 'v0.0.1', 'https://example.invalid')).toEqual({ ok: true });
    expect(handlers.get(CHANNELS.cancelUpdate)!({}, 'x')).toBe(true);
    expect(handlers.get(CHANNELS.dismissUpdateNotice)!({}, 'x')).toBe(state);
    expect(calls).toEqual([['install'], ['cancel'], ['notice']]);
    viewer = 'minimap';
    expect(handlers.get(CHANNELS.installUpdate)!({})).toEqual({ ok: false, text: 'Nur im Hauptfenster.' });
    expect(handlers.get(CHANNELS.cancelUpdate)!({})).toBe(false);
    expect(handlers.get(CHANNELS.dismissUpdateNotice)!({})).toBe(state);
    expect(calls).toHaveLength(3);
    trusted = false;
    for (const c of [CHANNELS.installUpdate, CHANNELS.cancelUpdate, CHANNELS.dismissUpdateNotice]) {
      expect(() => handlers.get(c)!({})).toThrow('Aufruf nicht erlaubt');
    }
  });

  it('[AK Probe] gestelltes Release: echte Prüfkette mit Probe-Schlüssel, Fehlerfälle, Neustart nur gezählt', async () => {
    const run = async (mode: string) => {
      const dir = path.join(tmp(), 'probe-update');
      const fake = createFakeUpdate({ release: 'v9.9.9', dir });
      fake.probe.mode(mode);
      const installer = createUpdateInstaller({
        version: '0.6.0',
        publicKey: fake.key,
        downloads: githubDownloads('0.6.0', fake.fetcher),
        swap: fake.swap,
        blocked: () => undefined,
        log: () => undefined,
        onChange: () => undefined,
      });
      const available = { tag: 'v9.9.9', version: '9.9.9' };
      installer.start(available);
      for (let i = 0; i < 500; i++) {
        const s = installer.state(available);
        if (s && !['check', 'download', 'verify'].includes(s.phase)) return { s, fake, dir };
        await new Promise((r) => setTimeout(r, 10));
      }
      throw new Error('Probe endet nicht');
    };
    const ok = await run('ok');
    expect(ok.s).toEqual({ phase: 'restart' });
    expect(ok.fake.probe.state().launches).toBe(1);
    expect(ok.fake.swap.outcome()).toEqual({ ok: true, to: '9.9.9' });
    expect((await run('signature')).s).toMatchObject({ text: FAIL_TEXT.signature });
    expect((await run('manifest')).s).toMatchObject({ text: FAIL_TEXT.signature });
    expect((await run('hash')).s).toMatchObject({ text: FAIL_TEXT.hash });
    expect((await run('redirect')).s).toMatchObject({ text: FAIL_TEXT.redirect });
    expect((await run('notWritable')).s).toMatchObject({ text: FAIL_TEXT.not_writable });
    const sf = await run('swapFail');
    expect(sf.fake.swap.outcome()).toEqual({ ok: false, to: '9.9.9' });
    expect(ok.fake.probe.mode('unbekannt')).toBe(false);
  });
});

describe('RCP-0062 Quelltext', () => {
  const read = (rel: string) => readFileSync(path.join(root, rel), 'utf8');

  it('[AK Hilfsskript] fester Inhalt ohne eingesetzte Werte, nur über Parameter, reines ASCII, kein Ausführen von Text', () => {
    const source = read('apps/desktop/src/main/updater-swap.ts');
    const literal = /export const SWAP_SCRIPT = `([\s\S]*?)`;/.exec(source)?.[1] ?? '';
    expect(literal.length).toBeGreaterThan(500);
    // keine Platzhalter im Template: nichts aus Laufzeit oder Netz wird eingesetzt
    expect(literal).not.toContain('${');
    expect(SWAP_SCRIPT).toBe(literal);
    expect(/^[\x09\x0a\x0d\x20-\x7e]*$/.test(SWAP_SCRIPT)).toBe(true);
    expect(SWAP_SCRIPT).toMatch(/param\(\s*\[Parameter\(Mandatory = \$true\)\]\[int\]\$ParentPid,/);
    for (const bad of ['Invoke-Expression', 'iex ', '-Command', 'Invoke-WebRequest', 'DownloadString', 'cmd.exe']) {
      expect(SWAP_SCRIPT).not.toContain(bad);
    }
    // Daten und Updates bleiben stehen, die alte Fassung wandert nach `update\alt`, scheitert etwas: zurück
    expect(SWAP_SCRIPT).toContain("if ($name -ieq 'data' -or $name -ieq 'update') { continue }");
    expect(SWAP_SCRIPT).toContain("Write-Status ('failed:' + $step)");
    // Pfade nur über .NET (literal), nie über Cmdlets mit Platzhaltern
    expect(SWAP_SCRIPT).not.toMatch(/Move-Item|Remove-Item|Copy-Item|Expand-Archive|Start-Process/);
  });

  it('[AK Netz] Adressen nur selbst gebaut; echter Schlüssel und echter Tausch nur ohne Probe-Modus', () => {
    const updater = read('apps/desktop/src/main/updater.ts');
    expect(updater.match(/https:\/\/[^`'"\s]+/g)).toEqual([
      'https://api.github.com/meta',
      'https://github.com/${REPO}/releases/download/${tag}/${name}',
    ]);
    const index = read('apps/desktop/src/main/index.ts');
    expect(index).toContain('publicKey: fakeUpdate ? fakeUpdate.key : UPDATE_PUBLIC_KEY');
    expect(index).toContain("app.isPackaged && process.platform === 'win32'");
    expect(index.match(/windowsSwap\(/g)).toHaveLength(1);
    // Logzeilen des Updaters: feste Texte, nur geprüfte Versionen und Fehlercodes
    for (const line of updater.match(/log\('app', [^;]*\);/g) ?? []) {
      expect(line).not.toMatch(/\b(zip|dest|url|manifestUrl|zipUrl|dir)\b(?!\))/);
    }
    // der Probe-Modus verwendet nie den echten Schlüssel
    expect(read('apps/desktop/src/main/fake-update.ts')).not.toContain('UPDATE_PUBLIC_KEY');
  });

  it('[AK Workflow] Release baut, signiert und hängt ZIP, Manifest und Signatur an; ohne Secret scheitert er', () => {
    const wf = read('.github/workflows/release.yml');
    expect(wf).toContain('runs-on: windows-2022');
    expect(wf).toContain('RC_UPDATE_SIGNING_KEY: ${{ secrets.RC_UPDATE_SIGNING_KEY }}');
    expect(wf).toMatch(/if \[ -z "\$RC_UPDATE_SIGNING_KEY" \]; then[\s\S]*?exit 1/);
    expect(wf).toContain('node scripts/sign-update.mjs');
    expect(wf).toContain('needs: [build, desktop]');
    // nach dem Signieren gegen den eingebauten Schlüssel geprüft, bevor das Artefakt entsteht
    expect(wf.indexOf('node scripts/verify-update.mjs')).toBeGreaterThan(wf.indexOf('node scripts/sign-update.mjs'));
    expect(wf.indexOf('node scripts/verify-update.mjs')).toBeLessThan(wf.indexOf('name: desktop-release'));
    expect(wf).toContain('rust-companion-desktop-*-update.json.sig');
  });
});
