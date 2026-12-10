// RCP-0015: Details des Geräte-Moduls (Fake-Link, Fake-Chat, echte SQLite).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { Button, Card } from '../packages/core/src/chat.js';
import { openDb } from '../packages/core/src/db/index.js';
import { devices } from '../packages/core/src/db/schema.js';
import { createDevices } from '../packages/core/src/devices.js';
import type { ServerLink } from '../packages/core/src/servers.js';

const T0 = Date.parse('2026-12-07T10:00:00Z');

function setup(caps: string[] = ['cards', 'buttons']) {
  const db = openDb(path.join(mkdtempSync(path.join(tmpdir(), 'rc-dev-')), 'db.sqlite'));
  const sent: { id: number; extra?: { cards?: Card[]; buttons?: Button[][] }; content: string }[] = [];
  const edits: number[] = [];
  const deleted: number[] = [];
  const responses: (string | undefined)[] = [];
  let id = 100;
  const chat = {
    capabilities: () => new Set(caps),
    send: async (_c: number, content: string, extra?: never) => {
      sent.push({ id: ++id, content, extra });
      return id;
    },
    edit: async (m: number) => void edits.push(m),
    delete: async (m: number) => void deleted.push(m),
    respond: async (_i: string, t?: string) => void responses.push(t),
  };
  const link = {
    connected: true,
    active: { relayId: 'R1', name: 'S' },
    requests: [] as Record<string, unknown>[],
    reply: (b: Record<string, unknown>): Record<string, unknown> =>
      b.getEntityInfo ? { entityInfo: { type: 1, payload: { value: false } } } : {},
  };
  const servers = {
    active: () => link.active,
    connected: () => link.connected,
    statusLines: () => ['Rust+: nicht verbunden: getrennt'],
    request: async (b: Record<string, unknown>) => {
      link.requests.push(b);
      return link.reply(b);
    },
  } as unknown as ServerLink;
  const dev = createDevices({
    db,
    chat: chat as never,
    servers,
    channelFor: () => 9,
    formatDuration: (ms) => `${Math.floor(ms / 60_000)} min`,
    now: () => T0,
    timeZone: 'Europe/Berlin',
    log: () => {},
    isStaff: (f) => f === 'staff',
  });
  const add = (entityId: string, type: string, name: string, relayId = 'R1') =>
    db.insert(devices).values({ relayId, entityId, type, name }).run();
  return { db, dev, sent, edits, deleted, responses, link, add };
}

describe('devices', () => {
  it('sendet je Gerät eine Karte, bearbeitet nur bei Änderung', async () => {
    const t = setup();
    t.add('1', 'Smart Switch', 'Lampe');
    await t.dev.tick();
    expect(t.sent).toHaveLength(1);
    const card = t.sent[0]!.extra!.cards![0]!;
    expect(card.fields).toContainEqual({ name: 'Zustand', value: 'aus' });
    expect(card.footer).toBe('Gerät 1');
    expect(t.sent[0]!.extra!.buttons![0]!.map((b) => b.id)).toEqual(['geraet:1:an']);
    await t.dev.tick();
    expect(t.edits).toHaveLength(0);
    const before = t.link.requests.length;
    t.dev.broadcast({ entityChanged: { entityId: 1, payload: { value: true } } });
    await t.dev.tick();
    expect(t.edits.length).toBeGreaterThanOrEqual(1);
    expect(t.link.requests.length - before).toBe(1);
  });

  it('Relay-Fehler sperrt die Buttons', async () => {
    const t = setup();
    t.add('1', 'Smart Switch', 'Lampe');
    t.link.reply = () => {
      throw new Error('Relay-Fehler: {"error":"not_found"}');
    };
    await t.dev.tick();
    const msg = t.sent[0]!.extra!;
    expect(msg.cards![0]!.tone).toBe('warning');
    expect(msg.buttons![0]!.every((b) => b.disabled)).toBe(true);
  });

  it('Alarm false -> true setzt die Auslösezeit, Push über Kopplungsnamen', async () => {
    const t = setup();
    t.add('2', 'Smart Alarm', 'Tür');
    t.link.reply = () => ({ entityInfo: { payload: { value: false } } });
    await t.dev.tick();
    t.dev.broadcast({ entityChanged: { entityId: '2', payload: { value: true } } });
    await t.dev.tick();
    expect(t.db.select().from(devices).where(eq(devices.entityId, '2')).get()?.lastTriggered).toBe(T0);
    t.dev.alarmed('R1', 'Tür', T0 - 1000);
    await t.dev.tick();
    expect(t.db.select().from(devices).get()?.lastTriggered).toBe(T0 - 1000);
  });

  it('Schalten: Erfolg und Fehler', async () => {
    const t = setup();
    t.add('1', 'Smart Switch', 'Lampe');
    await t.dev.tick();
    const press = (buttonId: string) => t.dev.press({ id: 'i', messageId: 101, channelId: 9, buttonId, user: 'u' });
    await press('geraet:1:an');
    expect(t.link.requests.find((r) => r.setEntityValue)).toEqual({ entityId: 1, setEntityValue: { value: true } });
    expect(t.responses.at(-1)).toBe('Lampe ist an.');
    t.link.reply = () => {
      throw new Error('Relay-Fehler: x');
    };
    await press('geraet:1:aus');
    expect(t.responses.at(-1)).toBe('Nicht geschaltet: Gerät nicht erreichbar');
    await press('geraet:9:an');
    expect(t.responses.at(-1)).toBe('Gerät unbekannt.');
    await press('foo:1:an');
    expect(t.responses).toHaveLength(3);
    t.link.connected = false;
    await press('geraet:1:an');
    expect(t.responses.at(-1)).toBe('Nicht geschaltet: nicht verbunden: getrennt');
  });

  it('löscht Karten fremder Server; entfernen löscht Nachricht', async () => {
    const t = setup();
    t.add('1', 'Smart Switch', 'Lampe');
    await t.dev.tick();
    t.link.active = { relayId: 'R2', name: 'T' };
    await t.dev.tick();
    expect(t.deleted).toEqual([101]);
    expect(t.db.select().from(devices).get()?.messageId).toBeNull();
    t.link.active = { relayId: 'R1', name: 'S' };
    await t.dev.tick();
    expect(await t.dev.remove(1)).toMatchObject({ name: 'Lampe' });
    expect(t.deleted).toEqual([101, 102]);
    expect(t.dev.list()).toEqual([]);
  });
});
