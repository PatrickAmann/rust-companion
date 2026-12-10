// RCP-0015-geraete: PiscordChat gegen echtes Piscord (Buttons senden/entfernen, delete, Interaktion bis respond);
// nur mit RC_TEST_PISCORD_REPO=<Piscord-Checkout mit PSC-0017> (Vorbild rcp-0010-karten-piscord, rcp-0005-alarm-integration)
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Button, ChatPort } from '../packages/core/src/chat.js';
import { PiscordChat } from '../apps/bot/src/piscord-chat.js';

const repo = process.env.RC_TEST_PISCORD_REPO;

/* eslint-disable @typescript-eslint/no-explicit-any */
describe.skipIf(!repo)('RCP-0015-geraete PiscordChat Buttons, delete, Interaktion', () => {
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
    dir = mkdtempSync(path.join(tmpdir(), 'rc-int15-'));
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
    const channel = await a.c.request('channel.create', { name: 'rust-geraete', kind: 'text' });
    const chat = new PiscordChat({ url, keyFile: path.join(dir, 'bot.key'), botCode: newBotCode() });
    chats.push(chat);
    await chat.connect();
    return { a, channel, chat: chat as unknown as Required<ChatPort> & PiscordChat, fp: a.fp as string };
  }

  const ROWS: Button[][] = [
    [
      { id: 'geraet:4711:an', label: 'Einschalten', style: 'primary', icon: 'power' },
      { id: 'geraet:4711:name', label: 'Umbenennen', icon: 'edit' },
    ],
  ];

  it('[AK Buttons] capabilities() enthält buttons', async () => {
    const { chat } = await setup();
    expect(chat.capabilities().has('buttons')).toBe(true);
  }, 60_000);

  it('[AK Buttons] send mit Buttons: Nachricht trägt die Buttons', async () => {
    const { a, channel, chat } = await setup();
    const seen = a.c.next((f: any) => f.t === 'message.created' && f.d.content === 'Karte', 15_000);
    const id = await chat.send(channel.id, 'Karte', { buttons: ROWS });
    const f: any = await seen;
    expect(f.d.id).toBe(id);
    expect(f.d.buttons).toEqual(ROWS);
  }, 60_000);

  it('[AK Buttons] edit mit Buttons ersetzt sie, ohne buttons bleiben sie, null entfernt sie', async () => {
    const { a, channel, chat } = await setup();
    const id = await chat.send(channel.id, 'Karte', { buttons: ROWS });
    const next: Button[][] = [[{ id: 'geraet:4711:aus', label: 'Ausschalten', style: 'danger', icon: 'power' }]];
    let upd = a.c.next((f: any) => f.t === 'message.updated' && f.d.id === id, 15_000);
    await chat.edit(id, 'Karte', { buttons: next });
    expect(((await upd) as any).d.buttons).toEqual(next);
    upd = a.c.next((f: any) => f.t === 'message.updated' && f.d.id === id, 15_000);
    await chat.edit(id, 'Karte 2');
    const kept: any = await upd;
    expect(kept.d.content).toBe('Karte 2');
    expect(kept.d.buttons).toEqual(next);
    upd = a.c.next((f: any) => f.t === 'message.updated' && f.d.id === id, 15_000);
    await chat.edit(id, 'Karte 3', { buttons: null });
    const removed: any = await upd;
    expect(removed.d.content).toBe('Karte 3');
    expect(removed.d.buttons ?? null).toBeNull();
  }, 60_000);

  it('[AK delete] delete löscht die Nachricht (message.deleted)', async () => {
    const { a, channel, chat } = await setup();
    const id = await chat.send(channel.id, 'weg damit');
    const gone = a.c.next((f: any) => f.t === 'message.deleted' && f.d.messageId === id, 15_000);
    await chat.delete(id);
    await gone;
  }, 60_000);

  it('[AK delete] delete einer nicht vorhandenen Nachricht wirft mit code NOT_FOUND', async () => {
    const { channel, chat } = await setup();
    const id = await chat.send(channel.id, 'x');
    await chat.delete(id);
    await expect(chat.delete(id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  }, 60_000);

  it('[AK Interaktion] Druck eines Menschen: onInteraction liefert id/messageId/channelId/buttonId/user, respond erreicht den Drückenden', async () => {
    const { a, channel, chat, fp } = await setup();
    const got: any[] = [];
    chat.onInteraction((i) => {
      got.push(i);
      void chat.respond(i.id, 'Tor ist an.').catch(() => {});
    });
    const id = await chat.send(channel.id, 'Karte', { buttons: ROWS });
    const res: any = await a.c.request('interaction.press', { messageId: id, buttonId: 'geraet:4711:an' });
    expect(res.text).toBe('Tor ist an.');
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ messageId: id, channelId: channel.id, buttonId: 'geraet:4711:an', user: fp });
    expect(typeof got[0].id).toBe('string');
  }, 60_000);

  it('[AK Interaktion] respond ohne Text beantwortet den Druck ebenfalls', async () => {
    const { a, channel, chat } = await setup();
    chat.onInteraction((i) => {
      void chat.respond(i.id).catch(() => {});
    });
    const id = await chat.send(channel.id, 'Karte', { buttons: ROWS });
    const res: any = await a.c.request('interaction.press', { messageId: id, buttonId: 'geraet:4711:name' });
    expect(res.text).toBeUndefined();
  }, 60_000);
});
