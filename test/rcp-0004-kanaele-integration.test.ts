// RCP-0004: Integration gegen echten Piscord-Server; nur mit RC_TEST_PISCORD_REPO=<Piscord-Checkout>
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const repo = process.env.RC_TEST_PISCORD_REPO;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// nur Kern und Bot: der Build der Desktop-App würde `apps/desktop/out` leeren, während der Rauchtest daraus startet
const BOT_BUILD = ['--filter', '@rust-companion/core', '--filter', '@rust-companion/bot', 'build'];
const main = path.join(root, 'apps', 'bot', 'dist', 'main.js');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/* eslint-disable @typescript-eslint/no-explicit-any */
describe.skipIf(!repo)('RCP-0004 Integration Kanalzuordnung', () => {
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
    // der Orchestrator baut vorher; nur bauen, wenn dist/main.js fehlt
    if (!existsSync(main)) execFileSync('pnpm', BOT_BUILD, { cwd: root, stdio: 'pipe' });
  }, 180_000);

  beforeEach(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'rc-int4-'));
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
    const addr = app.server.address() as { port: number };
    url = `ws://127.0.0.1:${addr.port}/ws`;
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

  async function until(cond: () => boolean, ms = 15_000) {
    const start = Date.now();
    while (!cond()) {
      if (Date.now() - start > ms) throw new Error('timeout in until()');
      await sleep(50);
    }
  }

  async function admin() {
    const a = await join(url, undefined, { nickname: 'admin' });
    humans.push(a.c);
    expect(runCli(['admin', 'grant', a.fp], dbFile, () => {})).toBe(0);
    await a.c.request('ping', {});
    return a;
  }

  function newBotCode(): string {
    let text = '';
    expect(runCli(['bot', 'add', 'Rust Companion'], dbFile, (s) => (text += s))).toBe(0);
    const m = /^\s{2}(\S+)\s*$/m.exec(text);
    if (!m) throw new Error('Bot-Code nicht in CLI-Ausgabe: ' + text);
    return m[1]!;
  }

  /** Admin legt zwei Textkanäle an, dann startet der Dienst; liefert Admin, Kanäle und Dienst. */
  async function setup() {
    const a = await admin();
    const zwei = await a.c.request('channel.create', { name: 'zwei', kind: 'text' });
    const drei = await a.c.request('channel.create', { name: 'drei', kind: 'text' });
    const s = service({ RC_BOT_CODE: newBotCode() });
    await until(() => /piscord: connected/.test(s.out()));
    return { a, zwei, drei, s };
  }

  const botSays = (h: any, re: RegExp) =>
    h.c.next((f: any) => f.t === 'message.created' && re.test(f.d.content), 15_000);

  it('[AK Zuordnung] Admin schreibt "!rust setup alarme" und bekommt "zugeordnet"; [AK Absage] normales Mitglied bekommt "nur Admins und Moderatoren"', async () => {
    const { a, drei } = await setup();
    const ok = botSays(a, /zugeordnet/);
    await a.c.request('message.send', { channelId: drei.id, content: '!rust setup alarme' });
    const f: any = await ok;
    expect(f.d.channelId).toBe(drei.id);
    expect(f.d.content).toContain('alarme');

    const u = await join(url, undefined, { nickname: 'normal' });
    humans.push(u.c);
    const no = botSays(u, /nur Admins und Moderatoren/);
    await u.c.request('message.send', { channelId: drei.id, content: '!rust setup events' });
    const g: any = await no;
    expect(g.d.channelId).toBe(drei.id);
    expect(g.d.content).not.toContain('zugeordnet');
  }, 90_000);

  it('[AK Verschwinden] nach channel.reorder und channel.delete des zugeordneten Kanals erscheint der Hinweis im nach neuer Reihenfolge ersten Textkanal', async () => {
    const { a, zwei, drei } = await setup();
    const ok = botSays(a, /zugeordnet/);
    await a.c.request('message.send', { channelId: drei.id, content: '!rust setup alarme' });
    await ok;

    const ids: number[] = a.welcome.channels.map((c: any) => c.id);
    const rest = [...ids, zwei.id, drei.id].filter((id, i, all) => all.indexOf(id) === i && id !== zwei.id);
    await a.c.request('channel.reorder', { order: [zwei.id, ...rest] });

    const hint = botSays(a, /!rust setup alarme/);
    await a.c.request('channel.delete', { channelId: drei.id });
    const f: any = await hint;
    expect(f.d.channelId).toBe(zwei.id);
    expect(f.d.content).toContain('alarme');
  }, 90_000);
});
