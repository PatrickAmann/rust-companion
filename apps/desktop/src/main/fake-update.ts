// Probe-Modus des Auto-Updaters (RCP-0062): ein gestelltes Release ohne Netz. Eigener Probe-Schlüssel (bei jedem Start
// neu, nie der echte), Manifest, Signatur und ein „ZIP“ aus Zufallsbytes im Speicher, ausgeliefert über einen
// gestellten `fetch` mit Weiterleitung wie bei GitHub. Die Prüfkette der App läuft dabei unverändert; der Tausch wird
// nur gezählt („Neustart“), das Ergebnis steht für den nächsten Start in einer Datei im Probe-Ordner.
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseVersion, REPO } from './update.js';
import { manifestName, type UpdateSwap, zipName } from './updater.js';

export const FAKE_UPDATE_MODES = [
  'ok',
  'slow',
  'signature',
  'manifest',
  'hash',
  'redirect',
  'notWritable',
  'swapFail',
] as const;
export type FakeUpdateMode = (typeof FAKE_UPDATE_MODES)[number];

const ZIP_BYTES = 2 * 1024 * 1024;
const CHUNK = 128 * 1024;

export interface FakeUpdate {
  /** Öffentlicher Probe-Schlüssel (JWK-`x`) */
  key: string;
  fetcher: typeof fetch;
  swap: UpdateSwap;
  probe: {
    mode(m: unknown): boolean;
    state(): { requests: Record<string, number>; launches: number; mode: FakeUpdateMode };
  };
}

export function createFakeUpdate(opts: { release: string | undefined; dir: string }): FakeUpdate {
  const tag = opts.release && parseVersion(opts.release) ? opts.release : 'v0.0.0';
  const version = parseVersion(tag)!.join('.');
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const zip = randomBytes(ZIP_BYTES);
  const manifest = Buffer.from(
    JSON.stringify({
      v: 1,
      version,
      file: zipName(version),
      size: zip.length,
      sha256: createHash('sha256').update(zip).digest('hex'),
    }),
  );
  const signature = `${sign(null, manifest, privateKey).toString('base64')}\n`;
  let mode: FakeUpdateMode = 'ok';
  const requests: Record<string, number> = {};
  let launches = 0;
  const resultFile = path.join(opts.dir, 'probe-result.json');
  const count = (k: string) => void (requests[k] = (requests[k] ?? 0) + 1);

  function body(bytes: Buffer, delayMs: number, signal: AbortSignal | null | undefined): ReadableStream<Uint8Array> {
    let offset = 0;
    return new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (signal?.aborted) return controller.error(new Error('abgebrochen'));
        await new Promise((r) => setTimeout(r, delayMs));
        if (offset >= bytes.length) return controller.close();
        controller.enqueue(new Uint8Array(bytes.subarray(offset, offset + CHUNK)));
        offset += CHUNK;
      },
    });
  }

  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const prefix = `/${REPO}/releases/download/${tag}/`;
    if (url.hostname === 'github.com' && url.pathname.startsWith(prefix)) {
      const name = url.pathname.slice(prefix.length);
      count(`github:${name.endsWith('.zip') ? 'zip' : name.endsWith('.sig') ? 'sig' : 'manifest'}`);
      const target =
        mode === 'redirect'
          ? 'https://example.invalid/probe'
          : `https://release-assets.githubusercontent.com/probe/${name}`;
      return new Response(null, { status: 302, headers: { location: target } });
    }
    if (url.hostname === 'release-assets.githubusercontent.com' && url.pathname.startsWith('/probe/')) {
      const name = url.pathname.slice('/probe/'.length);
      if (name === manifestName(version)) {
        count('manifest');
        const bytes =
          mode === 'manifest' ? Buffer.from(manifest.toString('utf8').replace(`"size":`, `"size":1`)) : manifest;
        return new Response(bytes, { status: 200 });
      }
      if (name === `${manifestName(version)}.sig`) {
        count('sig');
        const sig = mode === 'signature' ? `${randomBytes(64).toString('base64')}\n` : signature;
        return new Response(sig, { status: 200 });
      }
      if (name === zipName(version)) {
        count('zip');
        const bytes = mode === 'hash' ? Buffer.concat([zip.subarray(0, zip.length - 1), Buffer.from([0])]) : zip;
        return new Response(body(bytes, mode === 'slow' ? 400 : 30, init?.signal), {
          status: 200,
          headers: { 'content-length': String(bytes.length) },
        });
      }
    }
    count('other');
    return new Response('nicht gefunden', { status: 404 });
  }) as typeof fetch;

  const swap: UpdateSwap = {
    supported: true,
    async prepare() {
      if (mode === 'notWritable') return { ok: false, code: 'not_writable' };
      mkdirSync(opts.dir, { recursive: true });
      return { ok: true, dir: opts.dir };
    },
    async launch(_zip, _from, to) {
      launches++;
      // „Neustart“ nur gezählt; das Ergebnis gilt beim nächsten Start der Probe
      writeFileSync(resultFile, JSON.stringify({ ok: mode !== 'swapFail', to }));
    },
    outcome() {
      try {
        const raw = JSON.parse(readFileSync(resultFile, 'utf8')) as { ok?: unknown; to?: unknown };
        return parseVersion(raw.to) ? { ok: raw.ok === true, to: raw.to as string } : undefined;
      } catch {
        return undefined;
      }
    },
    async cleanup() {
      rmSync(opts.dir, { recursive: true, force: true });
    },
  };

  return {
    key: publicKey.export({ format: 'jwk' }).x as string,
    fetcher,
    swap,
    probe: {
      mode(m) {
        if (!(FAKE_UPDATE_MODES as readonly unknown[]).includes(m)) return false;
        mode = m as FakeUpdateMode;
        return true;
      },
      state: () => ({ requests: { ...requests }, launches, mode }),
    },
  };
}
