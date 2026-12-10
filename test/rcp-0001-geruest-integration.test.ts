// RCP-0001: Integration gegen echten Piscord-Server; nur mit RC_TEST_PISCORD_REPO=<Piscord-Checkout>
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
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
describe.skipIf(!repo)('RCP-0001 Integration mit Piscord', () => {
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
    dir = mkdtempSync(path.join(tmpdir(), 'rc-int-'));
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

  async function botIsMember(): Promise<boolean> {
    const h = await join(url, undefined, { nickname: 'beobachter' });
    humans.push(h.c);
    return h.welcome.members.some((m: any) => m.bot === true && m.nickname === 'Rust Companion');
  }

  it('[AK erster Start] mit RC_BOT_CODE: Bot ist Mitglied mit bot: true; [AK Neustart] ohne Code wieder verbunden; [AK Befehl] Antwort mit Version', async () => {
    const code = newBotCode();
    const s1 = service({ RC_BOT_CODE: code });
    await until(() => /piscord: connected/.test(s1.out()));
    expect(await botIsMember()).toBe(true);

    s1.child.kill('SIGTERM');
    expect(await s1.exit).toBe(0);

    const s2 = service({});
    await until(() => /piscord: connected/.test(s2.out()));

    const a = await admin();
    const ch = a.welcome.channels.find((c: any) => c.kind === 'text');
    const reply = a.c.next(
      (f: any) => f.t === 'message.created' && /rust-companion/.test(f.d.content + (f.d.cards?.[0]?.title ?? '')),
      15_000,
    );
    await a.c.request('message.send', { channelId: ch.id, content: '!rust status' });
    const f: any = await reply;
    expect(f.d.channelId).toBe(ch.id);
    const card = f.d.cards?.[0];
    if (card) {
      // Piscord mit Karten: Antwort ist eine Karte
      expect(card.title).toMatch(/rust-companion \S+/);
      const names = (card.fields ?? []).map((x: any) => x.name);
      expect(names).toContain('Laufzeit');
      expect(names).toContain('Piscord');
    } else {
      expect(f.d.content).toMatch(/rust-companion \S+/);
      expect(f.d.content).toContain('läuft seit');
      expect(f.d.content).toContain('Piscord: connected');
    }

    s2.child.kill('SIGTERM');
    expect(await s2.exit).toBe(0);
  }, 90_000);

  it('[AK Fehler] ungültiger Bot-Code: Meldung und Exit 1', async () => {
    const s = service({ RC_BOT_CODE: 'ungueltig-ungueltig-ungueltig' });
    expect(await s.exit).toBe(1);
    expect(s.out() + s.err()).toMatch(/failed|Bot-Code|BOT_CODE/i);
  }, 30_000);
});
