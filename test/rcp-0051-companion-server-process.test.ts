// RCP-0051: Prozesstests für apps/bot/dist/main.js: Token-Kommandozeile, Start ohne Piscord mit API, Widerruf im
// laufenden Dienst, Konfigurationsfehler, mit Piscord wie bisher. Nur 127.0.0.1, kein Netz nach außen.
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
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

function cli(args: string[], env: Record<string, string>) {
  const r = spawnSync(process.execPath, [main, 'token', ...args], {
    cwd: tmp,
    env: { PATH: process.env.PATH ?? '', HOME: tmp, ...env },
    encoding: 'utf8',
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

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

const get = async (port: number, token: string) => {
  const res = await fetch(`http://127.0.0.1:${port}/api/v1/info`, { headers: { authorization: `Bearer ${token}` } });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
};

beforeAll(() => {
  tmp = mkdtempSync(path.join(tmpdir(), 'rc-0051-proc-'));
  execFileSync('pnpm', BOT_BUILD, { cwd: root, stdio: 'pipe' });
  expect(existsSync(main)).toBe(true);
}, 180_000);

afterAll(() => {
  for (const c of children) if (c.exitCode === null) c.kill('SIGKILL');
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

describe('RCP-0051 C: Token-Kommandozeile', () => {
  it('[AK C] add zeigt das Token genau einmal auf stdout, list ohne Token, revoke; Fehler mit Exit-Code', () => {
    const env = { RC_DATA_DIR: path.join(tmp, 'cli') };
    expect(cli(['list'], {})).toMatchObject({ code: 2, out: '' });
    expect(cli(['list'], {}).err).toContain('RC_DATA_DIR');
    const add = cli(['add', 'laptop'], env);
    expect(add.code).toBe(0);
    expect(add.out).toMatch(/^rc_[A-Za-z0-9_-]{43}\n$/);
    const token = add.out.trim();
    expect(add.err).toContain('nur jetzt angezeigt');
    expect(add.err).not.toContain(token);
    const list = cli(['list'], env);
    expect(list.code).toBe(0);
    expect(list.out).toMatch(/^Name\tangelegt\tzuletzt benutzt\tStatus\nlaptop\t\S+Z\t-\taktiv\n$/);
    expect(cli(['add', 'laptop'], env).code).toBe(1);
    expect(cli(['revoke', 'laptop'], env)).toMatchObject({ code: 0, out: '' });
    expect(cli(['revoke', 'laptop'], env).code).toBe(1);
    expect(cli(['löschen', 'laptop'], env).code).toBe(2);
    expect(cli(['list'], env).out).toMatch(/laptop\t\S+\t-\twiderrufen \S+Z/);
  });
});

describe('RCP-0051 E: Start ohne Piscord', () => {
  it('[AK E] ohne RC_PISCORD_URL und ohne RC_API_LISTEN: Konfigurationsfehler, Exit 2', async () => {
    const r = run({ RC_DATA_DIR: path.join(tmp, 'e1') });
    expect((await r.exit).code).toBe(2);
    expect(r.err()).toContain('RC_PISCORD_URL');
    expect(r.err()).toContain('RC_API_LISTEN');
  });

  it('[AK E] falsches RC_API_LISTEN: Konfigurationsfehler, Exit 2 (auch mit Piscord)', async () => {
    const r = run({ RC_DATA_DIR: path.join(tmp, 'e2'), RC_PISCORD_URL: 'ws://127.0.0.1:1/ws', RC_API_LISTEN: '8787' });
    expect((await r.exit).code).toBe(2);
    expect(r.err()).toContain('RC_API_LISTEN');
  });

  it('[AK E, B, C] nur mit API: läuft, /info sagt was fehlt; Widerruf und neues Token gelten ohne Neustart; SIGTERM Exit 0', async () => {
    const data = path.join(tmp, 'e3');
    const env = { RC_DATA_DIR: data };
    const first = cli(['add', 'laptop'], env).out.trim();
    const port = await freePort();
    const r = run({ ...env, RC_API_LISTEN: `127.0.0.1:${port}` });
    await until(() => r.out().includes('api: lauscht auf'));
    expect(r.out()).toContain('startet (ohne Piscord)');
    expect(r.out()).not.toContain('piscord:');
    const info = await get(port, first);
    expect(info.status).toBe(200);
    expect(info.json).toMatchObject({
      device: 'laptop',
      piscord: false,
      server: null,
      battlemetrics: { enabled: false, server: null },
      missing: ['rustServer', 'battlemetrics'],
    });
    // der Dienst läuft weiter; die Kommandozeile arbeitet daneben auf derselben Datei
    const second = cli(['add', 'handy'], env).out.trim();
    expect((await get(port, second)).status).toBe(200);
    expect(cli(['revoke', 'laptop'], env).code).toBe(0);
    expect((await get(port, first)).status).toBe(401);
    expect((await get(port, second)).status).toBe(200);
    expect(cli(['list'], env).out).toMatch(/handy\t\S+Z\t\S+Z\taktiv/);
    // Token stehen nie im Log
    expect(r.out() + r.err()).not.toContain(first);
    expect(r.out() + r.err()).not.toContain(second);
    const t0 = Date.now();
    r.child.kill('SIGTERM');
    expect((await r.exit).code).toBe(0);
    expect(Date.now() - t0).toBeLessThan(5000);
  }, 30_000);

  it('[AK B] belegter Port: Log nennt es, Exit 1 (systemd versucht es erneut)', async () => {
    const blocker = net.createServer();
    await new Promise<void>((res) => blocker.listen(0, '127.0.0.1', () => res()));
    const port = (blocker.address() as net.AddressInfo).port;
    try {
      const r = run({ RC_DATA_DIR: path.join(tmp, 'e4'), RC_API_LISTEN: `127.0.0.1:${port}` });
      expect((await r.exit).code).toBe(1);
      expect(r.out()).toContain(`api: Lauschen auf 127.0.0.1:${port} fehlgeschlagen (EADDRINUSE), beende`);
    } finally {
      blocker.close();
    }
  }, 15_000);
});

describe('RCP-0051 E: mit Piscord wie bisher', () => {
  it('[AK E] ohne RC_API_LISTEN: keine API, Startzeile wie bisher, Piscord-Verbindung wird versucht', async () => {
    const port = await freePort();
    const r = run({ RC_DATA_DIR: path.join(tmp, 'p1'), RC_PISCORD_URL: `ws://127.0.0.1:${port}/ws` });
    await until(() => r.out().includes('piscord:'));
    expect(r.out()).toMatch(/app: rust-companion \d+\.\d+\.\d+ startet\n/);
    expect(r.out()).not.toContain('api:');
    // auf dem Port der Piscord-Adresse lauscht niemand, und der Bot öffnet keinen eigenen
    r.child.kill('SIGTERM');
    expect((await r.exit).code).toBe(0);
  }, 15_000);

  it('[AK E, B] mit Piscord und API: beides läuft, /info meldet Piscord', async () => {
    const data = path.join(tmp, 'p2');
    const token = cli(['add', 'laptop'], { RC_DATA_DIR: data }).out.trim();
    const piscord = await freePort();
    const port = await freePort();
    const r = run({
      RC_DATA_DIR: data,
      RC_PISCORD_URL: `ws://127.0.0.1:${piscord}/ws`,
      RC_API_LISTEN: `127.0.0.1:${port}`,
    });
    await until(() => r.out().includes('api: lauscht auf'));
    expect((await get(port, token)).json).toMatchObject({ piscord: true });
    r.child.kill('SIGTERM');
    expect((await r.exit).code).toBe(0);
  }, 15_000);
});
