// RCP-0016: Buttons Umbenennen/Entfernen an Geräte-Karten (Einheit createDevices)
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { openDb } from '../packages/core/src/db/index.js';
import { devices } from '../packages/core/src/db/schema.js';
import { createDevices } from '../packages/core/src/devices.js';
import type { Button, Interaction } from '../packages/core/src/chat.js';
import type { ServerLink } from '../packages/core/src/servers.js';

async function setup() {
  const db = openDb(path.join(mkdtempSync(path.join(tmpdir(), 'rc-dev-')), 'db.sqlite'));
  const sent: { id: number; buttons?: Button[][] }[] = [];
  const responses: (string | undefined)[] = [];
  const deleted: number[] = [];
  let id = 100;
  const chat = {
    capabilities: () => new Set(['cards', 'buttons', 'buttonInputs']),
    send: async (_c: number, _t: string, extra?: { buttons?: Button[][] }) => {
      sent.push({ id: ++id, buttons: extra?.buttons });
      return id;
    },
    edit: async () => {},
    delete: async (m: number) => void deleted.push(m),
    respond: async (_i: string, t?: string) => void responses.push(t),
  };
  const servers = {
    active: () => ({ relayId: 'R1', name: 'S' }),
    connected: () => false,
    statusLines: () => [],
    request: async () => ({}),
  } as unknown as ServerLink;
  const dev = createDevices({
    db,
    chat: chat as never,
    servers,
    channelFor: () => 9,
    formatDuration: String,
    now: () => 0,
    timeZone: 'Europe/Berlin',
    log: () => {},
    isStaff: (f) => f === 'staff',
  });
  db.insert(devices)
    .values({ relayId: 'R1', entityId: '1', type: 'Smart Alarm', name: 'x'.repeat(60) })
    .run();
  await dev.tick();
  const press = (buttonId: string, user: string, value?: string): Interaction => ({
    id: 'i',
    messageId: 101,
    channelId: 9,
    buttonId,
    user,
    value,
  });
  return { dev, sent, responses, deleted, press };
}

describe('RCP-0016 Buttons', () => {
  it('Umbenennen/Entfernen auch ohne Verbindung nicht gesperrt, Vorbelegung auf 50 Zeichen gekürzt', async () => {
    const t = await setup();
    const row = t.sent[0]!.buttons![0]!;
    expect(row.map((b) => b.id)).toEqual(['geraet:1:name', 'geraet:1:entfernen']);
    expect(row.some((b) => b.disabled)).toBe(false);
    expect(row[0]!.input).toEqual({ label: 'Neuer Name', maxLength: 50, value: 'x'.repeat(50) });
    expect(row[1]!.confirm).toEqual({ text: `${'x'.repeat(60)} wirklich entfernen?`, label: 'Entfernen' });
  });

  it('Umbenennen per Druck: Staff benennt um, Nicht-Staff und leerer Wert ändern nichts', async () => {
    const t = await setup();
    await t.dev.press(t.press('geraet:1:name', 'user', 'Neu'));
    await t.dev.press(t.press('geraet:1:name', 'staff', '  '));
    await t.dev.press(t.press('geraet:1:name', 'staff', 'Neu'));
    expect(t.responses).toEqual([
      'Geräte umbenennen und entfernen dürfen nur Admins und Moderatoren.',
      'Name fehlt.',
      'Gerät 1 heißt jetzt Neu',
    ]);
  });

  it('Entfernen per Druck: Staff entfernt Gerät und Karte', async () => {
    const t = await setup();
    await t.dev.press(t.press('geraet:1:entfernen', 'user'));
    expect(t.dev.list()).toHaveLength(1);
    await t.dev.press(t.press('geraet:1:entfernen', 'staff'));
    expect(t.dev.list()).toHaveLength(0);
    expect(t.deleted).toEqual([101]);
    expect(t.responses[1]).toMatch(/^Gerät 1 \(x+\) entfernt$/);
  });
});
