// RCP-0052: Prozesstests für apps/bot/dist/main.js: Start mit Anmeldung per Steam, Konfigurationsfehler, eine Variable
// fehlt, `team.key`, Kommandozeile `user …`; RCP-0060: ein gesetztes `RC_API_JOIN_CODE` wird nur gemeldet. Nur 127.0.0.1; Steam wird
// nicht angefragt (der Start leitet nur weiter).
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openDb } from '../packages/core/src/db/index.js';
import { apiUsers } from '../packages/core/src/db/schema.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BOT_BUILD = ['--filter', '@rust-companion/core', '--filter', '@rust-companion/bot', 'build'];
const main = path.join(root, 'apps', 'bot', 'dist', 'main.js');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const JOIN = 'prozess-beitritt-42';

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
  const r = spawnSync(process.execPath, [main, ...args], {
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

beforeAll(() => {
  tmp = mkdtempSync(path.join(tmpdir(), 'rc-0052-proc-'));
  execFileSync('pnpm', BOT_BUILD, { cwd: root, stdio: 'pipe' });
  expect(existsSync(main)).toBe(true);
}, 180_000);

afterAll(() => {
  for (const c of children) if (c.exitCode === null) c.kill('SIGKILL');
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

describe('RCP-0052 A: Dienst mit Anmeldung per Steam', () => {
  it('[AK A, RCP-0060] mit RC_API_PUBLIC_URL: Anmeldung an, team.key 0600, Weiterleitung zu Steam; RC_API_JOIN_CODE nur gemeldet, nie im Log', async () => {
    const data = path.join(tmp, 'a1');
    const port = await freePort();
    const publicUrl = `http://127.0.0.1:${port}`;
    const r = run({
      RC_DATA_DIR: data,
      RC_API_LISTEN: `127.0.0.1:${port}`,
      RC_API_PUBLIC_URL: publicUrl,
      // Bestand: die Variable steht noch in der env-Datei (auch in einer Form, die früher Exit 2 war)
      RC_API_JOIN_CODE: JOIN,
    });
    await until(() => r.out().includes('Anmeldung per Steam an'));
    await until(() => r.out().includes('RC_API_JOIN_CODE'));
    expect(r.out()).toContain(`api: Anmeldung per Steam an, öffentliche Adresse ${publicUrl}`);
    expect(r.out()).toContain(
      'api: RC_API_JOIN_CODE ist gesetzt, wird aber nicht mehr verwendet (Zulassung über das Team); bitte aus der env-Datei entfernen',
    );
    expect(statSync(path.join(data, 'team.key')).mode & 0o777).toBe(0o600);
    expect(statSync(path.join(data, 'team.key')).size).toBe(32);
    const auth = await fetch(`${publicUrl}/api/v1/auth`);
    expect([auth.status, await auth.json()]).toEqual([200, { name: 'rust-companion', api: 1, login: { steam: true } }]);
    const start = await fetch(`${publicUrl}/auth/steam/start?challenge=${'A'.repeat(43)}`, { redirect: 'manual' });
    expect(start.status).toBe(302);
    expect(start.headers.get('location')).toMatch(/^https:\/\/steamcommunity\.com\/openid\/login\?/);
    r.child.kill('SIGTERM');
    expect((await r.exit).code).toBe(0);
    expect(r.out() + r.err()).not.toContain(JOIN);
  }, 20_000);

  it('[AK A] falsche Adresse: Exit 2; RCP-0060: RC_API_JOIN_CODE ohne RC_API_LISTEN ist kein Fehler mehr', async () => {
    const port = await freePort();
    const base = { RC_DATA_DIR: path.join(tmp, 'a2'), RC_API_LISTEN: `127.0.0.1:${port}` };
    const url = run({ ...base, RC_API_PUBLIC_URL: 'http://c.example.org', RC_API_JOIN_CODE: JOIN });
    expect((await url.exit).code).toBe(2);
    expect(url.err()).toContain('RC_API_PUBLIC_URL');
    expect(url.err()).not.toContain(JOIN);
    const noListen = run({
      RC_DATA_DIR: base.RC_DATA_DIR,
      RC_PISCORD_URL: 'ws://127.0.0.1:1/ws',
      RC_API_PUBLIC_URL: 'https://c.example.org',
    });
    expect((await noListen.exit).code).toBe(2);
    expect(noListen.err()).toContain('nur mit RC_API_LISTEN');
  }, 20_000);

  it('[AK A] nur RC_API_JOIN_CODE ohne öffentliche Adresse: Anmeldung aus (Log nennt RC_API_PUBLIC_URL), kein team.key', async () => {
    const data = path.join(tmp, 'a3');
    const port = await freePort();
    const r = run({
      RC_DATA_DIR: data,
      RC_API_LISTEN: `127.0.0.1:${port}`,
      RC_API_JOIN_CODE: JOIN,
    });
    await until(() => r.out().includes('api: lauscht auf'));
    await until(() => r.out().includes('Anmeldung per Steam aus'));
    expect(r.out()).toContain('api: Anmeldung per Steam aus (RC_API_PUBLIC_URL fehlt)');
    expect((await fetch(`http://127.0.0.1:${port}/api/v1/auth`)).status).toBe(401);
    expect(existsSync(path.join(data, 'team.key'))).toBe(false);
    r.child.kill('SIGTERM');
    expect((await r.exit).code).toBe(0);
    expect(r.out() + r.err()).not.toContain(JOIN);
  }, 20_000);

  it('[AK A] ohne die neuen Variablen: keine Zeile zur Anmeldung, kein team.key', async () => {
    const data = path.join(tmp, 'a4');
    const port = await freePort();
    const r = run({ RC_DATA_DIR: data, RC_API_LISTEN: `127.0.0.1:${port}` });
    await until(() => r.out().includes('api: lauscht auf'));
    await sleep(100);
    expect(r.out()).not.toContain('Anmeldung');
    expect(existsSync(path.join(data, 'team.key'))).toBe(false);
    r.child.kill('SIGTERM');
    expect((await r.exit).code).toBe(0);
  }, 20_000);
});

describe('RCP-0052 A: Kommandozeile user', () => {
  it('[AK A] user list|block|unblock gegen den Datenordner; Exit-Codes', () => {
    const data = path.join(tmp, 'u1');
    const env = { RC_DATA_DIR: data };
    expect(cli(['user', 'list'], {})).toMatchObject({ code: 2 });
    const empty = cli(['user', 'list'], env);
    expect([empty.code, empty.out, empty.err.trim()]).toEqual([0, '', 'keine Nutzer']);
    const db = openDb(path.join(data, 'rust-companion.sqlite'));
    db.insert(apiUsers)
      .values({ steamId: '76561198000000001', admittedAt: Date.parse('2026-12-13T10:00:00Z') })
      .run();
    db.$client.close();
    const list = cli(['user', 'list'], env);
    expect(list.code).toBe(0);
    expect(list.out).toBe(
      // RCP-0057: Spalte „Rolle“; RCP-0060: „zugelassen über“ (ohne Angabe: früher mit Beitrittscode)
      'SteamID\tzugelassen\tzugelassen über\tzuletzt gesehen\tStatus\tRolle\tGeräte\tTracker\n76561198000000001\t2026-12-13T10:00:00Z\tBeitrittscode (früher)\t-\taktiv\tNutzer\t0\t-\n',
    );
    expect(cli(['user', 'block', '76561198000000001'], env).code).toBe(0);
    expect(cli(['user', 'list'], env).out).toMatch(/gesperrt 20\d\d-/);
    expect(cli(['user', 'block', '76561198000000002'], env).code).toBe(1);
    expect(cli(['user', 'block', 'abc'], env).code).toBe(2);
    expect(cli(['user', 'unblock', '76561198000000001'], env).code).toBe(0);
    expect(cli(['user'], env).code).toBe(2);
    expect(statSync(data).mode & 0o777).toBe(0o700);
  });
});
