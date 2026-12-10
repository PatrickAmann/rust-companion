// RCP-0026-bearbeiten: PiscordChat.edit mit attachments gegen echtes Piscord (PSC-0020): ein Kartenbild, still ersetzt;
// nur mit RC_TEST_PISCORD_REPO=<Piscord-Checkout> (Vorbild rcp-0019-piscord)
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChatPort } from '../packages/core/src/chat.js';
import { PiscordChat } from '../apps/bot/src/piscord-chat.js';

const repo = process.env.RC_TEST_PISCORD_REPO;

/* eslint-disable @typescript-eslint/no-explicit-any */
describe.skipIf(!repo)('RCP-0026-bearbeiten PiscordChat edit mit Anhang', () => {
  let dir: string;
  let dbFile: string;
  let url: string;
  let http: string;
  let stopServer: () => Promise<void>;
  let runCli: (argv: string[], db: string, out: (s: string) => void) => number;
  let join: (url: string, id?: any, extra?: any) => Promise<any>;
  const humans: any[] = [];
  const chats: PiscordChat[] = [];

  const load = (rel: string) => import(/* @vite-ignore */ path.join(repo!, rel));

  beforeEach(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'rc-int26-'));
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
    http = `http://127.0.0.1:${addr.port}`;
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
    const viewer = await join(url, undefined, { nickname: 'zuschauer' });
    humans.push(viewer.c);
    const channel = await a.c.request('channel.create', { name: 'rust-info', kind: 'text' });
    const chat = new PiscordChat({ url, keyFile: path.join(dir, 'bot.key'), botCode: newBotCode() });
    chats.push(chat);
    await chat.connect();
    return { a, viewer, channel, chat: chat as unknown as Required<ChatPort> & PiscordChat };
  }

  // Piscord prüft nur MIME und Größe; zwei verschiedene kleine PNG
  const PNG = new Uint8Array(
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      'base64',
    ),
  );

  const card = (image: string, footer: string) => ({
    title: 'Karte: RustForNoobs',
    footer,
    tone: 'info' as const,
    image,
  });

  it('[AK 1] Capability editAttachments wird gemeldet', async () => {
    const { chat } = await setup();
    expect(chat.capabilities().has('editAttachments')).toBe(true);
  }, 60_000);

  it('[AK 1] nach zwei Ticks (senden, dann bearbeiten) gibt es genau eine Kartennachricht mit dem neuen Anhang; der alte Anhang ergibt 404', async () => {
    const { a, viewer, channel, chat } = await setup();
    const old = await chat.upload(channel.id, { name: 'karte-1100.jpg', mime: 'image/png', data: PNG });
    const msgId = await chat.send(channel.id, '', {
      cards: [card(old, 'Stand 11:00')],
      attachments: [old],
    });
    const neu = await chat.upload(channel.id, { name: 'karte-1105.jpg', mime: 'image/png', data: PNG });
    const upd = viewer.c.next((f: any) => f.t === 'message.updated' && f.d.id === msgId, 15_000);
    await chat.edit(msgId, '', { cards: [card(neu, 'Stand 11:05')], attachments: [neu] });
    const f: any = await upd;
    expect(f.d.attachments.map((x: any) => x.id)).toEqual([neu]);
    expect(f.d.cards[0]).toMatchObject({ image: neu, footer: 'Stand 11:05' });

    const { messages } = await a.c.request('message.list', { channelId: channel.id });
    const maps = (messages as any[]).filter((m) => m.cards?.[0]?.title === 'Karte: RustForNoobs');
    expect(maps).toHaveLength(1);
    expect(maps[0].id).toBe(msgId);
    expect(maps[0].attachments.map((x: any) => x.id)).toEqual([neu]);

    expect((await fetch(`${http}/files/${old}/karte-1100.jpg`)).status).toBe(404);
    expect((await fetch(`${http}/files/${neu}/karte-1105.jpg`)).status).toBe(200);
  }, 60_000);

  it('[AK 1] Textmodus: edit mit Text und Anhang ersetzt den Anhang', async () => {
    const { viewer, channel, chat } = await setup();
    const old = await chat.upload(channel.id, { name: 'karte-1100.jpg', mime: 'image/png', data: PNG });
    const msgId = await chat.send(channel.id, 'Karte: RustForNoobs · Stand 11:00', { attachments: [old] });
    const neu = await chat.upload(channel.id, { name: 'karte-1105.jpg', mime: 'image/png', data: PNG });
    const upd = viewer.c.next((f: any) => f.t === 'message.updated' && f.d.id === msgId, 15_000);
    await chat.edit(msgId, 'Karte: RustForNoobs · Stand 11:05', { attachments: [neu] });
    const f: any = await upd;
    expect(f.d.content).toBe('Karte: RustForNoobs · Stand 11:05');
    expect(f.d.attachments.map((x: any) => x.id)).toEqual([neu]);
  }, 60_000);

  it('[AK 1] still: ein zweiter Client bekommt beim Bearbeiten kein message.created', async () => {
    const { viewer, channel, chat } = await setup();
    const old = await chat.upload(channel.id, { name: 'karte-1100.jpg', mime: 'image/png', data: PNG });
    const msgId = await chat.send(channel.id, '', { cards: [card(old, 'Stand 11:00')], attachments: [old] });
    await viewer.c.waitFor((f: any) => f.t === 'message.created' && f.d.id === msgId, 15_000);
    const createdBefore = viewer.c.frames.filter((f: any) => f.t === 'message.created').length;
    const neu = await chat.upload(channel.id, { name: 'karte-1105.jpg', mime: 'image/png', data: PNG });
    const upd = viewer.c.next((f: any) => f.t === 'message.updated' && f.d.id === msgId, 15_000);
    await chat.edit(msgId, '', { cards: [card(neu, 'Stand 11:05')], attachments: [neu] });
    await upd;
    await new Promise((r) => setTimeout(r, 300));
    expect(viewer.c.frames.filter((f: any) => f.t === 'message.created')).toHaveLength(createdBefore);
  }, 60_000);
});
