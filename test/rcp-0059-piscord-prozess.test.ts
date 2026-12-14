// RCP-0059: Prozesstests für apps/bot/dist/main.js: Piscord zur Laufzeit aus- und einschalten über die API, ohne
// Neustart; der Schalter gilt nach einem Neustart; ohne Piscord-Adresse nicht bedienbar. Piscord ist hier ein Port, an
// dem niemand lauscht (der Bot verbindet sich also nie); nur 127.0.0.1.
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// nur Kern und Bot: der Build der Desktop-App würde `apps/desktop/out` leeren, während der Rauchtest daraus startet
const BOT_BUILD = ['--filter', '@rust-companion/core', '--filter', '@rust-companion/bot', 'build'];
const main = path.join(root, 'apps', 'bot', 'dist', 'main.js');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let tmp: string;
const children: ChildProcess[] = [];

function run(env: Record<string, string>) {
  const child = spawn(process.execPath, [main], {
    cwd: tmp,
    env: { PATH: process.env.PATH ?? '', HOME: tmp, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(child);
  let out = '';
  let err = '';
  child.stdout!.on('data', (d) => (out += d));
  child.stderr!.on('data', (d) => (err += d));
  const exit = new Promise<{ code: number | null }>((res) => child.on('exit', (code) => res({ code })));
  return { child, out: () => out, err: () => err, exit };
}

const token = (data: string) =>
  spawnSync(process.execPath, [main, 'token', 'add', 'laptop'], {
    cwd: tmp,
    env: { PATH: process.env.PATH ?? '', HOME: tmp, RC_DATA_DIR: data },
    encoding: 'utf8',
  }).stdout.trim();

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(p));
    });
  });
}

async function until(cond: () => boolean, ms = 8000) {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error('timeout in until()');
    await sleep(20);
  }
}

async function call(port: number, t: string, method: string, p: string, body?: unknown) {
  const once = () =>
    fetch(`http://127.0.0.1:${port}${p}`, {
      method,
      headers: {
        authorization: `Bearer ${t}`,
        ...(body !== undefined && { 'content-type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  // Der Dienst meldet „bereit“, kurz bevor die API lauscht: eine abgelehnte Verbindung gilt 3 s lang als „noch nicht“
  // (ein abgestürzter Dienst lehnt danach weiter ab, der Test scheitert dann wie bisher)
  const start = Date.now();
  let res: Response;
  for (;;) {
    try {
      res = await once();
      break;
    } catch (e) {
      if (Date.now() - start > 3000) throw e;
      await sleep(50);
    }
  }
  return { status: res.status, json: (await res.json()) as Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
}

beforeAll(() => {
  tmp = mkdtempSync(path.join(tmpdir(), 'rc-0059-proc-'));
  execFileSync('pnpm', BOT_BUILD, { cwd: root, stdio: 'pipe' });
}, 180_000);

afterAll(() => {
  for (const c of children) if (c.exitCode === null) c.kill('SIGKILL');
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

describe('RCP-0059 A: Piscord-Schalter im laufenden Dienst', () => {
  it('[AK Schalter] aus ohne Neustart (der Start wartet nicht mehr auf Piscord), gilt nach Neustart, wieder an', async () => {
    const data = path.join(tmp, 'a1');
    const t = token(data);
    const piscord = await freePort();
    const port = await freePort();
    const env = {
      RC_DATA_DIR: data,
      RC_PISCORD_URL: `ws://127.0.0.1:${piscord}/ws`,
      RC_API_LISTEN: `127.0.0.1:${port}`,
    };
    const r = run(env);
    await until(() => r.out().includes('api: lauscht auf'));
    await until(() => r.out().includes('piscord: connecting'));
    const before = await call(port, t, 'GET', '/api/v1/setup');
    expect(before.json).toMatchObject({
      piscord: true,
      piscordLink: { available: true, enabled: true, identity: false, error: null, since: null },
    });
    expect(['connecting', 'reconnecting']).toContain(before.json.piscordLink.status);
    // Piscord ist nicht erreichbar: der Start wartet auf die erste Verbindung (wie bisher)
    expect(r.out()).not.toContain('app: bereit');
    const off = await call(port, t, 'PUT', '/api/v1/setup/piscord', { enabled: false });
    expect(off.status).toBe(200);
    expect(off.json).toMatchObject({ result: 'disabled', piscordLink: { enabled: false, status: 'off' } });
    await until(() => r.out().includes('app: bereit'));
    expect(r.out()).toContain('piscord: vom Betreiber ausgeschaltet');
    r.child.kill('SIGTERM');
    expect((await r.exit).code).toBe(0);

    const r2 = run(env);
    await until(() => r2.out().includes('app: bereit'));
    expect(r2.out()).toMatch(/app: rust-companion \S+ startet \(Piscord ausgeschaltet\)/);
    expect(r2.out()).not.toContain('piscord: connecting');
    expect((await call(port, t, 'GET', '/api/v1/setup')).json).toMatchObject({
      piscord: false,
      piscordLink: { enabled: false, status: 'off' },
    });
    const on = await call(port, t, 'PUT', '/api/v1/setup/piscord', { enabled: true });
    expect(on.status).toBe(200);
    expect(on.json).toMatchObject({ result: 'enabled', piscordLink: { enabled: true } });
    await until(() => r2.out().includes('piscord: connecting'));
    expect(r2.out() + r2.err()).not.toContain(t);
    r2.child.kill('SIGTERM');
    expect((await r2.exit).code).toBe(0);
  }, 60_000);

  it('[AK Ohne Adresse] ohne RC_PISCORD_URL: Stand „nicht verfügbar“, Einschalten 409', async () => {
    const data = path.join(tmp, 'a2');
    const t = token(data);
    const port = await freePort();
    const r = run({ RC_DATA_DIR: data, RC_API_LISTEN: `127.0.0.1:${port}` });
    await until(() => r.out().includes('app: bereit'));
    // ohne Piscord meldet der Dienst „bereit“ wenige Millisekunden, bevor die API lauscht
    await until(() => r.out().includes('api: lauscht auf'));
    expect(r.out()).toContain('startet (ohne Piscord)');
    expect((await call(port, t, 'GET', '/api/v1/setup')).json).toMatchObject({
      piscord: false,
      piscordLink: { available: false, enabled: false, status: 'unavailable' },
    });
    const on = await call(port, t, 'PUT', '/api/v1/setup/piscord', {
      enabled: true,
      code: 'BotCodeGeheim_aaaaaaaaaaaa',
    });
    expect(on.status).toBe(409);
    expect(on.json).toMatchObject({ error: 'piscord_unavailable' });
    expect(r.out()).not.toContain('BotCodeGeheim');
    r.child.kill('SIGTERM');
    expect((await r.exit).code).toBe(0);
  }, 30_000);
});
