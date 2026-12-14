// Auto-Updater der Desktop-App (RCP-0062): lädt auf Klick das ZIP des gemeldeten Release, prüft es gegen ein signiertes
// Manifest und übergibt es dem Tausch (`updater-swap.ts`). Ohne Electron testbar; Netz und Tausch liegen hinter Ports.
//
// Reihenfolge der Prüfung (erst danach wird etwas entpackt oder ausgeführt):
// 1. Signatur des Manifests (Ed25519 über die exakten Bytes) mit dem eingebauten öffentlichen Schlüssel
// 2. Version im Manifest strikt neuer als die laufende und gleich dem Tag des Release
// 3. Dateiname passt zum festen Muster
// 4. Download mit Größenbegrenzung (Größe aus dem Manifest, höchstens `ZIP_MAX_BYTES`)
// 5. SHA-256 der geladenen Datei gleich dem Manifest
import { createHash, createPublicKey, verify } from 'node:crypto';
import { open, rm } from 'node:fs/promises';
import path from 'node:path';
import type { Log } from '@rust-companion/core/log.js';
import type { ActionResult, UpdateInstall } from '../shared/api.js';
import { describeError } from './applog.js';
import { abortable, compareVersions, ownVersion, parseVersion, REPO, type Version } from './update.js';

/**
 * Öffentlicher Schlüssel der Update-Signatur (Ed25519, JWK-`x`, base64url). Einzige Stelle in der App; erzeugt mit
 * `scripts/update-keygen.mjs`, der private Schlüssel liegt nur beim Betreiber und als Secret im Release-Workflow.
 */
export const UPDATE_PUBLIC_KEY = '57KBpmGfs8RNXi3bZeDDqPFbB77E-Z81rse8fU6Hqjc';
/** Harte Obergrenze für das ZIP (das ZIP ist heute rund 155 MB) */
export const ZIP_MAX_BYTES = 400 * 1024 * 1024;
/** Manifest und Signatur sind klein */
export const MANIFEST_MAX_BYTES = 4096;
export const SIGNATURE_MAX_BYTES = 256;
/**
 * Hosts, die der Download anspricht: `github.com` (Adresse des Assets) und GitHubs Hosts für Release-Dateien, auf die
 * er weiterleitet. Quelle: `https://api.github.com/meta`, `domains.actions_inbound.full_domains` (2026-12-14); beobachtet
 * wurde die Weiterleitung auf `release-assets.githubusercontent.com`, die beiden anderen sind die älteren Hosts.
 */
export const DOWNLOAD_HOSTS: readonly string[] = [
  'github.com',
  'release-assets.githubusercontent.com',
  'objects.githubusercontent.com',
  'github-releases.githubusercontent.com',
];
const MAX_REDIRECTS = 5;
const SMALL_TIMEOUT_MS = 10_000;
/** Ohne neue Daten so lange: Abbruch */
const IDLE_TIMEOUT_MS = 30_000;
/** Gesamtfrist des Downloads */
const FILE_TIMEOUT_MS = 30 * 60_000;
/** Fortschritt höchstens so oft an die Oberfläche */
const PROGRESS_EVERY_MS = 250;

export const zipName = (version: string): string => `rust-companion-desktop-${version}-win-x64.zip`;
export const manifestName = (version: string): string => `rust-companion-desktop-${version}-update.json`;
const ASSET_PATTERN =
  /^rust-companion-desktop-\d{1,6}\.\d{1,6}\.\d{1,6}-(win-x64\.zip|update\.json|update\.json\.sig)$/;

/** Adresse eines Assets, gebaut aus Repo, geprüftem Tag und festem Namensmuster; `undefined` bei allem anderen */
export function assetUrl(tag: string, name: string): string | undefined {
  if (!parseVersion(tag) || !ASSET_PATTERN.test(name)) return undefined;
  return `https://github.com/${REPO}/releases/download/${tag}/${name}`;
}

export type UpdateErrorCode =
  | 'unsupported'
  | 'location'
  | 'not_writable'
  | 'network'
  | 'redirect'
  | 'signature'
  | 'manifest'
  | 'version'
  | 'file'
  | 'too_large'
  | 'size'
  | 'hash'
  | 'launch'
  | 'cancelled';

export class UpdateError extends Error {
  constructor(readonly code: UpdateErrorCode) {
    super(code);
    this.name = 'UpdateError';
  }
}

/** Feste Hinweistexte der Oberfläche je Fehler */
export const FAIL_TEXT: Record<UpdateErrorCode, string> = {
  unsupported:
    'Die App aktualisiert sich nur als Windows-App (ZIP) selbst. Lade die neue Version von der Release-Seite.',
  location:
    'Der Datenordner liegt im Programmordner, aber nicht als Ordner „data“. So kann die App sich nicht selbst aktualisieren.',
  not_writable:
    'Der Programmordner ist nicht beschreibbar. Verschiebe die App in einen eigenen Ordner (z. B. unter Dokumente) oder lade die neue Version von der Release-Seite.',
  network: 'Das Update ließ sich nicht laden (Netz oder GitHub nicht erreichbar). Später erneut versuchen.',
  redirect: 'Das Update ließ sich nicht laden: unerwartete Weiterleitung. Es wurde nichts geändert.',
  signature: 'Das Update ist nicht gültig signiert und wurde verworfen. Es wurde nichts geändert.',
  manifest: 'Die Beschreibung des Updates ist unbrauchbar. Es wurde nichts geändert.',
  version: 'Das Update passt nicht zur gemeldeten Version. Es wurde nichts geändert.',
  file: 'Das Update hat einen unerwarteten Dateinamen. Es wurde nichts geändert.',
  too_large: 'Das Update ist größer als erlaubt und wurde nicht geladen.',
  size: 'Die geladene Datei hat nicht die angekündigte Größe und wurde verworfen.',
  hash: 'Die geladene Datei stimmt nicht mit der signierten Prüfsumme überein und wurde verworfen.',
  launch: 'Der Austausch der Programmdateien ließ sich nicht starten. Es wurde nichts geändert.',
  cancelled: 'Abgebrochen.',
};
/** Ergebnis eines früheren Tauschs beim nächsten Start */
export const SWAP_FAILED_TEXT =
  'Das Update ließ sich nicht einspielen; die bisherige Version läuft weiter. Lade die neue Version notfalls von der Release-Seite.';

export interface UpdateManifest {
  v: 1;
  version: string;
  file: string;
  size: number;
  sha256: string;
}

const MANIFEST_KEYS = ['file', 'sha256', 'size', 'v', 'version'];

/** Schritt 1: Signatur über die exakten Bytes, danach die feste Form des Manifests; wirft `UpdateError` */
export function verifyManifest(bytes: Uint8Array, signature: Uint8Array, publicKey: string): UpdateManifest {
  const text = Buffer.from(signature).toString('utf8').trim();
  if (!/^[A-Za-z0-9+/]{86}==$/.test(text)) throw new UpdateError('signature');
  let ok = false;
  try {
    const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: publicKey }, format: 'jwk' });
    ok = verify(null, bytes, key, Buffer.from(text, 'base64'));
  } catch {
    ok = false;
  }
  if (!ok) throw new UpdateError('signature');
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(bytes).toString('utf8'));
  } catch {
    throw new UpdateError('manifest');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new UpdateError('manifest');
  const o = raw as Record<string, unknown>;
  if (Object.keys(o).sort().join(',') !== MANIFEST_KEYS.join(',')) throw new UpdateError('manifest');
  if (
    o.v !== 1 ||
    typeof o.version !== 'string' ||
    !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(o.version) ||
    typeof o.file !== 'string' ||
    o.file.length > 200 ||
    typeof o.size !== 'number' ||
    !Number.isSafeInteger(o.size) ||
    o.size <= 0 ||
    typeof o.sha256 !== 'string' ||
    !/^[0-9a-f]{64}$/.test(o.sha256)
  ) {
    throw new UpdateError('manifest');
  }
  return { v: 1, version: o.version, file: o.file, size: o.size, sha256: o.sha256 };
}

/** Schritte 2 und 3 (und die Obergrenze): Version, Tag, Dateiname, Größe; wirft `UpdateError` */
export function checkManifest(m: UpdateManifest, ctx: { own: Version; tag: string }): void {
  const version = parseVersion(m.version);
  const tag = parseVersion(ctx.tag);
  if (!version || !tag || compareVersions(version, ctx.own) <= 0 || compareVersions(version, tag) !== 0) {
    throw new UpdateError('version');
  }
  if (m.file !== zipName(m.version)) throw new UpdateError('file');
  if (m.size > ZIP_MAX_BYTES) throw new UpdateError('too_large');
}

/** Darf der Download diese Adresse ansprechen? Nur https, nur die festen Hosts, ohne Zugangsdaten und eigenen Port */
export function allowedDownloadUrl(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  return (
    u.protocol === 'https:' &&
    u.username === '' &&
    u.password === '' &&
    u.port === '' &&
    DOWNLOAD_HOSTS.includes(u.hostname)
  );
}

/** Netzzugriff des Updaters; wirft `UpdateError` */
export interface UpdateDownloads {
  /** Kleine Datei (Manifest, Signatur), höchstens `max` Byte */
  small(url: string, max: number, signal: AbortSignal): Promise<Buffer>;
  /** Lädt nach `dest` (neu angelegt), höchstens `size` Byte; liefert SHA-256 (hex) und Länge */
  file(
    url: string,
    dest: string,
    size: number,
    onProgress: (received: number) => void,
    signal: AbortSignal,
  ): Promise<{ sha256: string; bytes: number }>;
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/**
 * Echte Downloads von GitHub: anonym, ohne Cookies, Weiterleitungen nur auf https und nur auf `DOWNLOAD_HOSTS`
 * (jede Stufe geprüft, höchstens fünf), Fristen für kleine Dateien (10 s) und für das ZIP (30 s ohne Daten, 30 min
 * gesamt). `fetcher` ist im Probe-Modus und in Tests gestellt.
 */
export function githubDownloads(version: string, fetcher: typeof fetch = fetch): UpdateDownloads {
  const headers = { 'user-agent': `rust-companion-desktop/${version}`, accept: 'application/octet-stream' };

  async function follow(url: string, signal: AbortSignal): Promise<Response> {
    let current = url;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (!allowedDownloadUrl(current)) throw new UpdateError('redirect');
      let res: Response;
      try {
        res = await abortable(fetcher(current, { headers, signal, credentials: 'omit', redirect: 'manual' }), signal);
      } catch (e) {
        if (e instanceof UpdateError) throw e;
        throw new UpdateError(signal.aborted ? 'cancelled' : 'network');
      }
      if (REDIRECTS.has(res.status)) {
        void res.body?.cancel().catch(() => undefined);
        const location = res.headers.get('location');
        if (!location) throw new UpdateError('redirect');
        try {
          current = new URL(location, current).toString();
        } catch {
          throw new UpdateError('redirect');
        }
        continue;
      }
      if (res.redirected || res.type === 'opaqueredirect') {
        void res.body?.cancel().catch(() => undefined);
        throw new UpdateError('redirect');
      }
      if (!res.ok) {
        void res.body?.cancel().catch(() => undefined);
        throw new UpdateError('network');
      }
      return res;
    }
    throw new UpdateError('redirect');
  }

  /** Liest den Körper Stück für Stück; `idleMs`: Frist je Stück */
  async function read(
    res: Response,
    max: number,
    signal: AbortSignal,
    onChunk: (chunk: Uint8Array) => Promise<void> | void,
    idleMs: number,
  ): Promise<number> {
    const declared = Number(res.headers.get('content-length') ?? NaN);
    if (Number.isFinite(declared) && declared > max) {
      void res.body?.cancel().catch(() => undefined);
      throw new UpdateError('size');
    }
    const reader = res.body?.getReader();
    if (!reader) return 0;
    let total = 0;
    try {
      for (;;) {
        const idle = new AbortController();
        const timer = setTimeout(() => idle.abort(), idleMs);
        const stop = () => idle.abort();
        signal.addEventListener('abort', stop, { once: true });
        let step: Awaited<ReturnType<typeof reader.read>>;
        try {
          step = await abortable(reader.read(), idle.signal);
        } catch {
          throw new UpdateError(signal.aborted ? 'cancelled' : 'network');
        } finally {
          clearTimeout(timer);
          signal.removeEventListener('abort', stop);
        }
        if (step.done) break;
        total += step.value.byteLength;
        if (total > max) throw new UpdateError('size');
        await onChunk(step.value);
      }
    } catch (e) {
      void reader.cancel().catch(() => undefined);
      throw e;
    }
    return total;
  }

  /** Verknüpft das Signal des Aufrufers mit einer Gesamtfrist */
  function withDeadline(signal: AbortSignal, ms: number): { signal: AbortSignal; done: () => void } {
    const control = new AbortController();
    const stop = () => control.abort();
    if (signal.aborted) control.abort();
    signal.addEventListener('abort', stop, { once: true });
    const timer = setTimeout(stop, ms);
    return {
      signal: control.signal,
      done: () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', stop);
        control.abort();
      },
    };
  }

  return {
    async small(url, max, outer) {
      const d = withDeadline(outer, SMALL_TIMEOUT_MS);
      try {
        const res = await follow(url, d.signal);
        const parts: Uint8Array[] = [];
        await read(res, max, d.signal, (c) => void parts.push(c), SMALL_TIMEOUT_MS);
        return Buffer.concat(parts);
      } catch (e) {
        if (e instanceof UpdateError && e.code === 'network' && outer.aborted) throw new UpdateError('cancelled');
        throw e;
      } finally {
        d.done();
      }
    },
    async file(url, dest, size, onProgress, outer) {
      const d = withDeadline(outer, FILE_TIMEOUT_MS);
      const hash = createHash('sha256');
      let handle: Awaited<ReturnType<typeof open>> | undefined;
      try {
        const res = await follow(url, d.signal);
        await rm(dest, { force: true });
        handle = await open(dest, 'wx');
        const fh = handle;
        let received = 0;
        const bytes = await read(
          res,
          size,
          d.signal,
          async (chunk) => {
            hash.update(chunk);
            await fh.write(chunk);
            received += chunk.byteLength;
            onProgress(received);
          },
          IDLE_TIMEOUT_MS,
        );
        return { sha256: hash.digest('hex'), bytes };
      } catch (e) {
        if (outer.aborted) throw new UpdateError('cancelled');
        if (e instanceof UpdateError) throw e;
        throw new UpdateError('network');
      } finally {
        await handle?.close().catch(() => undefined);
        d.done();
      }
    },
  };
}

/** Tausch der Programmdateien (Windows: `updater-swap.ts`); im Probe-Modus gestellt */
export interface UpdateSwap {
  /** Nur die gepackte Windows-App (und der Probe-Modus) tauscht wirklich */
  supported: boolean;
  /** Vor dem Download: Lage des Datenordners, Programmordner beschreibbar; liefert den Ordner für den Download */
  prepare(): Promise<{ ok: true; dir: string } | { ok: false; code: 'location' | 'not_writable' }>;
  /** Startet den Tausch für das geprüfte ZIP und beendet danach die App; wirft, wenn der Start scheitert */
  launch(zip: string, from: string, to: string): Promise<void>;
  /** Ergebnis eines früheren Tauschs, beim Start gelesen */
  outcome(): { ok: boolean; to: string } | undefined;
  /** Räumt nach einem gelungenen Start auf (alte Fassung, ZIP, Merker) */
  cleanup(): Promise<void>;
}

/** Kein Tausch (ungepackt, nicht Windows) */
export const NO_SWAP: UpdateSwap = {
  supported: false,
  prepare: async () => ({ ok: false, code: 'not_writable' }),
  launch: async () => {
    throw new UpdateError('unsupported');
  },
  outcome: () => undefined,
  cleanup: async () => undefined,
};

export interface UpdateInstaller {
  /** Stand für die Oberfläche; `available` ist die gemeldete neuere Version (RCP-0038) */
  state(available: { tag: string; version: string } | undefined): UpdateInstall | undefined;
  /** „Jetzt aktualisieren“: prüft die Vorbedingungen und startet den Ablauf im Hintergrund */
  start(available: { tag: string; version: string } | undefined): ActionResult;
  /** Bricht einen laufenden Download ab; `false`, wenn nichts zu abbrechen ist */
  cancel(): boolean;
  /** Merker des früheren Tauschs und den Fehlerhinweis ausblenden */
  dismiss(): void;
  /** Nach dem Start: Reste eines früheren Tauschs wegräumen (erst nachdem der Start gelungen ist) */
  cleanup(): Promise<void>;
}

export function createUpdateInstaller(opts: {
  /** Version der laufenden App */
  version: string;
  publicKey: string;
  downloads: UpdateDownloads;
  swap: UpdateSwap;
  /** Grund, warum gerade kein Update starten darf (Anmeldefenster offen, App endet); sonst `undefined` */
  blocked: () => string | undefined;
  log: Log;
  onChange: () => void;
  now?: () => number;
}): UpdateInstaller {
  const { swap, downloads, log } = opts;
  const now = opts.now ?? Date.now;
  const own = ownVersion(opts.version);
  type Phase = 'idle' | 'check' | 'download' | 'verify' | 'restart';
  let phase: Phase = 'idle';
  let received = 0;
  let total = 0;
  let control: AbortController | undefined;
  let failure: string | undefined;
  let done: string | undefined;
  let lastProgress = 0;
  const before = swap.outcome();
  if (before?.ok) done = before.to;
  else if (before) failure = SWAP_FAILED_TEXT;
  if (before) log('app', before.ok ? `Update auf ${before.to} eingespielt` : 'Update ließ sich nicht einspielen');

  async function run(tag: string, signal: AbortSignal): Promise<void> {
    let zip: string | undefined;
    try {
      if (!own) throw new UpdateError('version');
      const prep = await swap.prepare();
      if (!prep.ok) throw new UpdateError(prep.code);
      const version = parseVersion(tag)!.join('.');
      const manifestUrl = assetUrl(tag, manifestName(version));
      if (!manifestUrl) throw new UpdateError('version');
      const manifestBytes = await downloads.small(manifestUrl, MANIFEST_MAX_BYTES, signal);
      const signature = await downloads.small(`${manifestUrl}.sig`, SIGNATURE_MAX_BYTES, signal);
      const m = verifyManifest(manifestBytes, signature, opts.publicKey);
      checkManifest(m, { own, tag });
      const zipUrl = assetUrl(tag, m.file);
      if (!zipUrl) throw new UpdateError('file');
      phase = 'download';
      total = m.size;
      received = 0;
      opts.onChange();
      log('app', `Update: lade Version ${m.version}`);
      zip = path.join(prep.dir, m.file);
      const got = await downloads.file(
        zipUrl,
        zip,
        m.size,
        (n) => {
          received = n;
          const t = now();
          if (t - lastProgress >= PROGRESS_EVERY_MS) {
            lastProgress = t;
            opts.onChange();
          }
        },
        signal,
      );
      phase = 'verify';
      opts.onChange();
      if (got.bytes !== m.size) throw new UpdateError('size');
      if (got.sha256 !== m.sha256) throw new UpdateError('hash');
      if (signal.aborted) throw new UpdateError('cancelled');
      phase = 'restart';
      opts.onChange();
      log('app', `Update: Version ${m.version} geprüft, App startet neu`);
      try {
        await swap.launch(zip, own.join('.'), m.version);
      } catch (e) {
        if (!(e instanceof UpdateError)) log('app', `Update: Tausch nicht gestartet (${describeError(e)})`);
        throw new UpdateError('launch');
      }
    } catch (e) {
      const code: UpdateErrorCode = e instanceof UpdateError ? e.code : 'network';
      if (!(e instanceof UpdateError)) log('app', `Update fehlgeschlagen: ${describeError(e)}`);
      else log('app', `Update abgebrochen (${code})`);
      if (zip) await rm(zip, { force: true }).catch(() => undefined);
      phase = 'idle';
      failure = code === 'cancelled' ? undefined : FAIL_TEXT[code];
      opts.onChange();
    } finally {
      control = undefined;
    }
  }

  return {
    state(available) {
      if (phase === 'check') return { phase: 'check' };
      if (phase === 'download') return { phase: 'download', received, total };
      if (phase === 'verify') return { phase: 'verify' };
      if (phase === 'restart') return { phase: 'restart' };
      if (failure) return { phase: 'failed', text: failure, retry: !!available && swap.supported };
      if (done) return { phase: 'done', version: done };
      if (!available) return undefined;
      return swap.supported ? { phase: 'ready' } : { phase: 'unsupported' };
    },
    start(available) {
      if (!available) return { ok: false, text: 'Es ist keine neuere Version gemeldet.' };
      if (!swap.supported) return { ok: false, text: FAIL_TEXT.unsupported };
      if (phase !== 'idle') return { ok: false, text: 'Ein Update läuft schon.' };
      const reason = opts.blocked();
      if (reason) return { ok: false, text: reason };
      if (!parseVersion(available.tag)) return { ok: false, text: FAIL_TEXT.version };
      phase = 'check';
      failure = undefined;
      done = undefined;
      const c = new AbortController();
      control = c;
      opts.onChange();
      void run(available.tag, c.signal);
      return { ok: true };
    },
    cancel() {
      if (!control || (phase !== 'check' && phase !== 'download')) return false;
      control.abort();
      return true;
    },
    dismiss() {
      if (phase !== 'idle' || (!failure && !done)) return;
      failure = undefined;
      done = undefined;
      opts.onChange();
    },
    cleanup: () => swap.cleanup(),
  };
}
