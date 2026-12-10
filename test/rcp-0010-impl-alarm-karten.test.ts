// RCP-0010: Alarm-Karten bleiben für Piscord gültig, Rückfall auf Text und Modus der Ergänzung
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { createAlarms } from '../packages/core/src/alarms.js';
import type { Card, ChatPort } from '../packages/core/src/chat.js';
import { openDb } from '../packages/core/src/db/index.js';
import type { ServerLink } from '../packages/core/src/servers.js';

interface Sent {
  id: number;
  content: string;
  extra?: { cards?: Card[]; alarm?: boolean };
}

function setup(
  o: { team?: { steamId: string; name: string; online: boolean }[]; reject?: boolean; plain?: boolean } = {},
) {
  const sent: Sent[] = [];
  const edits: { id: number; content: string; cards?: Card[] }[] = [];
  const logs: string[] = [];
  let n = 100;
  const chat = {
    capabilities: () => new Set(o.plain ? [] : ['cards', 'alarms']),
    async send(_ch: number, content: string, extra?: Sent['extra']) {
      if (o.reject && extra?.cards) throw Object.assign(new Error('bad'), { code: 'BAD_REQUEST' });
      sent.push({ id: n, content, ...(extra && { extra }) });
      return n++;
    },
    async edit(id: number, content: string, extra?: { cards?: Card[] }) {
      edits.push({ id, content, ...(extra?.cards && { cards: extra.cards }) });
    },
  } as unknown as ChatPort;
  const t = { now: Date.parse('2026-12-07T10:00:00Z') };
  const alarms = createAlarms({
    db: openDb(path.join(mkdtempSync(path.join(tmpdir(), 'rcp10-')), 'x.sqlite')),
    chat,
    servers: { team: async () => o.team } as unknown as ServerLink,
    channelFor: () => 7,
    now: () => t.now,
    log: (_a, text) => void logs.push(text),
    timeZone: 'Europe/Berlin',
  });
  return { alarms, sent, edits, logs, t };
}
const account = { fingerprint: 'aa:01' } as never;
const push = (message: string) =>
  ({ id: 'p', channel: 'alarm', title: 'Alarm', message, body: { type: 'alarm', id: 'r1', name: 'S' } }) as never;

it('leerer Alarmtext: die Karte hat kein text-Feld', async () => {
  const { alarms, sent } = setup();
  alarms.onPush(account, push('\u0007'));
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]!.extra!.cards![0]).not.toHaveProperty('text');
});

it('Online im Spiel ohne verwertbaren Namen ist nie leer', async () => {
  const { alarms, sent } = setup({ team: [{ steamId: '1', name: '\u0007', online: true }] });
  await alarms.test('r1', 'S');
  const field = sent[0]!.extra!.cards![0]!.fields!.find((f) => f.name === 'Online im Spiel');
  expect(field?.value).toBe('unbekannt');
});

it('ohne Karten bleibt der Text wie vor RCP-0010, auch bei nur leeren Namen', async () => {
  const { alarms, sent } = setup({ plain: true, team: [{ steamId: '1', name: '\u0007', online: true }] });
  await alarms.test('r1', 'S');
  expect(sent[0]!.content).toMatch(/\nOnline im Spiel: (\n|$)/);
  expect(sent[0]!.content).not.toContain('unbekannt');
});

it('Test-Alarm: BAD_REQUEST auf die Karte, dann Text mit alarm', async () => {
  const { alarms, sent, logs } = setup({ reject: true });
  await alarms.test('r1', 'S');
  expect(sent).toHaveLength(1);
  expect(sent[0]!.extra).toEqual({ alarm: true });
  expect(sent[0]!.content).toContain('TEST – Raid-Alarm');
  expect(logs.some((l) => l.includes('Karte abgelehnt'))).toBe(true);
});

it('Ergänzung folgt dem tatsächlichen Modus (Text nach Rückfall)', async () => {
  const { alarms, sent, edits, t } = setup({ reject: true });
  alarms.onPush(account, push('Boom'));
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  t.now += 30_000;
  alarms.onPush(account, push('Boom'));
  await vi.waitFor(() => expect(edits).toHaveLength(1));
  expect(edits[0]!.cards).toBeUndefined();
  expect(edits[0]!.content).toContain('Ausgelöst: 2×');
});

it('Ergänzung einer Karte bleibt Karte', async () => {
  const { alarms, sent, edits, t } = setup();
  alarms.onPush(account, push('Boom'));
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  t.now += 30_000;
  alarms.onPush(account, push('Boom'));
  await vi.waitFor(() => expect(edits).toHaveLength(1));
  expect(edits[0]!.cards![0]!.fields!.some((f) => f.name === 'Ausgelöst')).toBe(true);
});
