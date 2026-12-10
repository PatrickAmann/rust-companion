// RCP-0019-karte: PiscordChat gegen echtes Piscord (upload, send mit Anhang, Karte mit image);
// nur mit RC_TEST_PISCORD_REPO=<Piscord-Checkout> (Vorbild rcp-0016-piscord)
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChatPort } from '../packages/core/src/chat.js';
import { PiscordChat } from '../apps/bot/src/piscord-chat.js';

const repo = process.env.RC_TEST_PISCORD_REPO;

/* eslint-disable @typescript-eslint/no-explicit-any */
describe.skipIf(!repo)('RCP-0019-karte PiscordChat Upload, Anhang und Kartenbild', () => {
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
    dir = mkdtempSync(path.join(tmpdir(), 'rc-int19-'));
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
    const channel = await a.c.request('channel.create', { name: 'rust-info', kind: 'text' });
    const chat = new PiscordChat({ url, keyFile: path.join(dir, 'bot.key'), botCode: newBotCode() });
    chats.push(chat);
    await chat.connect();
    return { a, channel, chat: chat as unknown as Required<ChatPort> & PiscordChat, fp: a.fp as string };
  }

  // 1x1-PNG (Piscord prüft nur MIME und Größe; Karten dürfen PNG/JPEG/GIF/WebP zeigen)
  const PNG = new Uint8Array(
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      'base64',
    ),
  );

  it('[Schnittstelle] upload liefert eine Anhang-ID, send mit attachments zeigt den Anhang in der Nachricht', async () => {
    const { a, channel, chat } = await setup();
    const id = await chat.upload(channel.id, { name: 'karte-1100.jpg', mime: 'image/png', data: PNG });
    expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    const seen = a.c.next((f: any) => f.t === 'message.created' && (f.d.attachments?.length ?? 0) > 0, 15_000);
    const msgId = await chat.send(channel.id, 'Karte: RustForNoobs · Stand 11:00', { attachments: [id] });
    const f: any = await seen;
    expect(f.d.id).toBe(msgId);
    expect(f.d.content).toBe('Karte: RustForNoobs · Stand 11:00');
    expect(f.d.attachments).toHaveLength(1);
    expect(f.d.attachments[0]).toMatchObject({ id, name: 'karte-1100.jpg', mime: 'image/png' });
  }, 60_000);

  it('[Schnittstelle] Karte mit image (Anhang derselben Nachricht) kommt mit image und Anhang an', async () => {
    const { a, channel, chat } = await setup();
    const id = await chat.upload(channel.id, { name: 'karte-1100.jpg', mime: 'image/png', data: PNG });
    const seen = a.c.next((f: any) => f.t === 'message.created' && (f.d.cards?.length ?? 0) > 0, 15_000);
    const msgId = await chat.send(channel.id, '', {
      cards: [{ title: 'Karte: RustForNoobs', footer: 'Stand 11:00', tone: 'info', image: id }],
      attachments: [id],
    });
    const f: any = await seen;
    expect(f.d.id).toBe(msgId);
    expect(f.d.cards[0]).toMatchObject({
      title: 'Karte: RustForNoobs',
      footer: 'Stand 11:00',
      tone: 'info',
      image: id,
    });
    expect(f.d.attachments.map((x: any) => x.id)).toEqual([id]);
  }, 60_000);

  it('[Schnittstelle] edit mit Karte (image unverändert) ändert Footer und Ton, Anhang bleibt', async () => {
    const { a, channel, chat } = await setup();
    const id = await chat.upload(channel.id, { name: 'karte-1100.jpg', mime: 'image/png', data: PNG });
    const msgId = await chat.send(channel.id, '', {
      cards: [{ title: 'Karte: RustForNoobs', footer: 'Stand 11:00', tone: 'info', image: id }],
      attachments: [id],
    });
    const upd = a.c.next((f: any) => f.t === 'message.updated' && f.d.id === msgId, 15_000);
    await chat.edit(msgId, '', {
      cards: [
        {
          title: 'Karte: RustForNoobs',
          footer: 'Stand 11:00',
          tone: 'warning',
          image: id,
          fields: [{ name: 'Rust+', value: 'nicht verbunden: server offline' }],
        },
      ],
    });
    const f: any = await upd;
    expect(f.d.cards[0]).toMatchObject({ tone: 'warning', image: id });
    expect(f.d.attachments.map((x: any) => x.id)).toEqual([id]);
  }, 60_000);

  it('[Schnittstelle] delete der Nachricht löscht sie (alte Kartenbilder werden aufgeräumt)', async () => {
    const { a, channel, chat } = await setup();
    const id = await chat.upload(channel.id, { name: 'karte-1100.jpg', mime: 'image/png', data: PNG });
    const msgId = await chat.send(channel.id, 'Karte', { attachments: [id] });
    const del = a.c.next((f: any) => f.t === 'message.deleted' && f.d.messageId === msgId, 15_000);
    await chat.delete(msgId);
    await del;
  }, 60_000);
});
