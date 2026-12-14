// RCP-0059: Integration gegen echten Piscord-Server; nur mit RC_TEST_PISCORD_REPO=<Piscord-Checkout>. Der Dienst
// startet mit API und Piscord-Adresse, aber ohne Bot-Code: er läuft weiter („Bot-Code nötig“), ein falscher Code aus
// der App ergibt `bot_code_invalid`, ein echter Code aus `bot add` verbindet zur Laufzeit; aus/an ohne Neustart.
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const repo = process.env.RC_TEST_PISCORD_REPO;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BOT_BUILD = ['--filter', '@rust-companion/core', '--filter', '@rust-companion/bot', 'build'];
const main = path.join(root, 'apps', 'bot', 'dist', 'main.js');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/* eslint-disable @typescript-eslint/no-explicit-any */
describe.skipIf(!repo)('RCP-0059 Integration mit Piscord: Bot-Code aus der App', () => {
  let dir: string;
  let dbFile: string;
  let url: string;
  let stopServer: () => Promise<void>;
  let runCli: (argv: string[], db: string, out: (s: string) => void) => number;
  let join: (url: string, id?: any, extra?: any) => Promise<any>;
  const children: ChildProcess[] = [];
  const humans: any[] = [];

  const load = (rel: string) => import(/* @vite-ignore */ path.join(repo!, rel));

  beforeAll(() => {
    execFileSync('pnpm', BOT_BUILD, { cwd: root, stdio: 'pipe' });
  }, 180_000);

  beforeEach(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'rc-0059-int-'));
    dbFile = path.join(dir, 'piscord.sqlite');
    const { buildApp } = await load('apps/server/src/app');
    const { openDb } = await load('apps/server/src/db');
    runCli = (await load('apps/server/src/cli')).runCli;
    join = (await load('apps/server/test/helpers')).join;
    const db = openDb(dbFile);
    const { app } = await buildApp({
      db,
      gateway: { heartbeatMs: 60_000 },
      uploads: { dir: path.join(dir, 'uploads'), maxBytes: 100_000, quotaBytes: 1_000_000 },
    });
    await app.listen({ host: '127.0.0.1', port: 0 });
    url = `ws://127.0.0.1:${(app.server.address() as { port: number }).port}/ws`;
    stopServer = async () => {
      const closing = app.close();
      app.server.closeAllConnections();
      await closing;
      db.$client.close();
    };
  });

  afterEach(async () => {
    for (const c of children.splice(0)) if (c.exitCode === null) c.kill('SIGKILL');
    await Promise.all(humans.splice(0).map((h) => h.close().catch(() => {})));
    await stopServer();
    rmSync(dir, { recursive: true, force: true });
  });

  async function freePort(): Promise<number> {
    return new Promise((resolve) => {
      const s = net.createServer();
      s.listen(0, '127.0.0.1', () => {
        const p = (s.address() as net.AddressInfo).port;
        s.close(() => resolve(p));
      });
    });
  }

  function service(env: Record<string, string>) {
    const child = spawn(process.execPath, [main], {
      cwd: dir,
      env: {
        PATH: process.env.PATH ?? '',
        HOME: dir,
        RC_PISCORD_URL: url,
        RC_DATA_DIR: path.join(dir, 'data'),
        ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    children.push(child);
    let out = '';
    let err = '';
    child.stdout!.on('data', (d) => (out += d));
    child.stderr!.on('data', (d) => (err += d));
    const exit = new Promise<number | null>((res) => child.on('exit', (c) => res(c)));
    return { child, out: () => out, err: () => err, exit };
  }

  async function until(cond: () => boolean | Promise<boolean>, ms = 15_000) {
    const start = Date.now();
    while (!(await cond())) {
      if (Date.now() - start > ms) throw new Error('timeout in until()');
      await sleep(100);
    }
  }

  function newBotCode(): string {
    let text = '';
    expect(runCli(['bot', 'add', 'Rust Companion'], dbFile, (s) => (text += s))).toBe(0);
    const m = /^\s{2}(\S+)\s*$/m.exec(text);
    if (!m) throw new Error('Bot-Code nicht in CLI-Ausgabe: ' + text);
    return m[1]!;
  }

  async function botIsMember(): Promise<boolean> {
    const h = await join(url, undefined, { nickname: 'beobachter' });
    humans.push(h.c);
    return h.welcome.members.some((m: any) => m.bot === true && m.nickname === 'Rust Companion');
  }

  it('[AK Code] ohne Code läuft der Dienst weiter; falscher Code 400, echter Code verbindet ohne Neustart; aus/an', async () => {
    const data = path.join(dir, 'data');
    const t = spawnSync(process.execPath, [main, 'token', 'add', 'laptop'], {
      cwd: dir,
      env: { PATH: process.env.PATH ?? '', HOME: dir, RC_DATA_DIR: data },
      encoding: 'utf8',
    }).stdout.trim();
    const port = await freePort();
    const s = service({ RC_API_LISTEN: `127.0.0.1:${port}` });
    const call = async (method: string, p: string, body?: unknown) => {
      const res = await fetch(`http://127.0.0.1:${port}${p}`, {
        method,
        headers: { authorization: `Bearer ${t}`, ...(body !== undefined && { 'content-type': 'application/json' }) },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
      return { status: res.status, text: await res.text() };
    };
    const link = async () => JSON.parse((await call('GET', '/api/v1/setup')).text).piscordLink;
    await until(async () => s.out().includes('api: lauscht auf'));
    await until(async () => (await link()).status === 'needs_code');
    expect(s.child.exitCode).toBeNull();
    expect(s.out()).toMatch(/Piscord-Verbindung fehlgeschlagen \(needs_code\); der Dienst läuft weiter/);

    const wrong = 'FalscherCode_aaaaaaaaaaaaaaaa';
    const bad = await call('PUT', '/api/v1/setup/piscord', { enabled: true, code: wrong });
    expect(bad.status).toBe(400);
    expect(JSON.parse(bad.text)).toMatchObject({ error: 'bot_code_invalid' });
    expect(await link()).toMatchObject({ status: 'needs_code', identity: false });

    const code = newBotCode();
    const good = await call('PUT', '/api/v1/setup/piscord', { enabled: true, code });
    expect(good.status, good.text).toBe(200);
    expect(JSON.parse(good.text)).toMatchObject({ result: 'redeemed', piscordLink: { identity: true } });
    await until(async () => (await link()).status === 'connected');
    expect(await botIsMember()).toBe(true);

    const off = await call('PUT', '/api/v1/setup/piscord', { enabled: false });
    expect(JSON.parse(off.text)).toMatchObject({ result: 'disabled', piscordLink: { status: 'off' } });
    const on = await call('PUT', '/api/v1/setup/piscord', { enabled: true });
    expect(on.status).toBe(200);
    await until(async () => (await link()).status === 'connected');
    expect(s.child.exitCode).toBeNull();
    for (const secret of [code, wrong, t]) expect(s.out() + s.err()).not.toContain(secret);
    expect(good.text + bad.text).not.toContain(code);

    // Neustart ohne Code: die gespeicherte Identität verbindet
    s.child.kill('SIGTERM');
    expect(await s.exit).toBe(0);
    const s2 = service({ RC_API_LISTEN: `127.0.0.1:${port}` });
    await until(async () => /piscord: connected/.test(s2.out()));
    s2.child.kill('SIGTERM');
    expect(await s2.exit).toBe(0);
  }, 90_000);

  it('[AK env] mit API: ungültiger RC_BOT_CODE beim Start beendet den Dienst weiter mit Exit 1', async () => {
    const port = await freePort();
    const s = service({ RC_API_LISTEN: `127.0.0.1:${port}`, RC_BOT_CODE: 'ungueltig-ungueltig-ungueltig' });
    expect(await s.exit).toBe(1);
    expect(s.out()).toContain('Piscord-Verbindung fehlgeschlagen, beende');
    expect(s.out() + s.err()).not.toContain('ungueltig-ungueltig-ungueltig');
  }, 30_000);
});
