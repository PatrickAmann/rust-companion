// RCP-0005: Integration gegen echten Piscord-Server (ChatPort send/edit); nur mit RC_TEST_PISCORD_REPO=<Piscord-Checkout>
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PiscordChat } from '../apps/bot/src/piscord-chat.js';

const repo = process.env.RC_TEST_PISCORD_REPO;

/* eslint-disable @typescript-eslint/no-explicit-any */
describe.skipIf(!repo)('RCP-0005 Integration Chat send/edit', () => {
  let dir: string;
  let dbFile: string;
  let url: string;
  let stopServer: () => Promise<void>;
  let runCli: (argv: string[], db: string, out: (s: string) => void) => number;
  let join: (url: string, id?: any, extra?: any) => Promise<any>;
  const humans: any[] = [];
  const chats: PiscordChat[] = [];

  const load = (rel: string) => import(/* @vite-ignore */ path.join(repo!, rel));

  beforeEach(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'rc-int5-'));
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
    await Promise.all(chats.splice(0).map((c) => c.close().catch(() => {})));
    await Promise.all(humans.splice(0).map((h) => h.close().catch(() => {})));
    await stopServer();
    rmSync(dir, { recursive: true, force: true });
  });

  function newBotCode(): string {
    let text = '';
    expect(runCli(['bot', 'add', 'Rust Companion'], dbFile, (s) => (text += s))).toBe(0);
    const m = /^\s{2}(\S+)\s*$/m.exec(text);
    if (!m) throw new Error('Bot-Code nicht in CLI-Ausgabe: ' + text);
    return m[1]!;
  }

  async function setup() {
    const a = await join(url, undefined, { nickname: 'admin' });
    humans.push(a.c);
    expect(runCli(['admin', 'grant', a.fp], dbFile, () => {})).toBe(0);
    await a.c.request('ping', {});
    const channel = await a.c.request('channel.create', { name: 'rust-alarme', kind: 'text' });
    const chat = new PiscordChat({ url, keyFile: path.join(dir, 'bot.key'), botCode: newBotCode() });
    chats.push(chat);
    await chat.connect();
    return { a, channel, chat };
  }

  it('[AK Schnittstelle send] send liefert die ID der gesendeten Nachricht (MessageDto.id)', async () => {
    const { a, channel, chat } = await setup();
    const seen = a.c.next((f: any) => f.t === 'message.created' && f.d.content === 'Hallo Alarm', 15_000);
    const id = await (chat as any).send(channel.id, 'Hallo Alarm');
    const f: any = await seen;
    expect(typeof id).toBe('number');
    expect(id).toBe(f.d.id);
  }, 60_000);

  it('[AK Schnittstelle edit] edit ändert den Inhalt der Nachricht', async () => {
    const { a, channel, chat } = await setup();
    const id: number = await (chat as any).send(channel.id, 'Raid-Alarm: Alarm auf Server');
    const updated = a.c.next((f: any) => f.t === 'message.updated' && f.d.id === id, 15_000);
    await (chat as any).edit(id, 'Raid-Alarm: Alarm auf Server\nAusgelöst: 2×, zuletzt 11:01');
    const f: any = await updated;
    expect(f.d.content).toBe('Raid-Alarm: Alarm auf Server\nAusgelöst: 2×, zuletzt 11:01');
  }, 60_000);

  it('[AK Schnittstelle send] aufeinanderfolgende Nachrichten haben verschiedene IDs', async () => {
    const { channel, chat } = await setup();
    const a: number = await (chat as any).send(channel.id, 'eins');
    const b: number = await (chat as any).send(channel.id, 'zwei');
    expect(b).not.toBe(a);
  }, 60_000);
});
