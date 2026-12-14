// RCP-0027: Der Kern (`packages/core`) kommt ohne `@piscord/bot` und `@napi-rs/canvas` aus; ohne Kartenzeichner gibt es kein Kartenbild.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp } from '../packages/core/src/app.js';
import type { ChatMessage, ChatPort } from '../packages/core/src/chat.js';
import { openDb } from '../packages/core/src/db/index.js';
import type { RustPlusAuth, RustPlusPush, RustPlusRelay } from '../packages/core/src/rustplus/ports.js';

const root = path.resolve(import.meta.dirname, '..');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const FORBIDDEN = ['@piscord/bot', '@napi-rs/canvas'];

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? sources(p) : e.name.endsWith('.ts') ? [p] : [];
  });
}

class FakeChat implements ChatPort {
  sent: { channelId: number; content: string }[] = [];
  uploads = 0;
  private msgCbs: ((m: ChatMessage) => void)[] = [];
  async connect() {}
  async close() {}
  async send(channelId: number, content: string) {
    this.sent.push({ channelId, content });
    return this.sent.length;
  }
  async upload(): Promise<string> {
    this.uploads++;
    return 'upload';
  }
  async edit(): Promise<void> {}
  async delete(): Promise<void> {}
  async openDm(): Promise<number> {
    return 99;
  }
  memberName(): string | undefined {
    return undefined;
  }
  channels() {
    return [];
  }
  memberRole() {
    return undefined;
  }
  onChannels() {}
  onMessage(cb: (m: ChatMessage) => void) {
    this.msgCbs.push(cb);
  }
  onStatus() {}
  say(content: string, channelId = 7) {
    for (const cb of this.msgCbs) cb({ channelId, messageId: 1, author: 'ab:cd', content, dm: false });
  }
}

describe('RCP-0027 Kern ohne Piscord und ohne Zeichenbibliothek', () => {
  it('[AK Abhängigkeiten] package.json des Kerns nennt weder @piscord/bot noch @napi-rs/canvas', () => {
    const pkg = JSON.parse(readFileSync(path.join(root, 'packages/core/package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
    expect(deps.filter((d) => FORBIDDEN.includes(d))).toEqual([]);
  });

  it('[AK Abhängigkeiten] keine Quelldatei des Kerns importiert @piscord/bot, @napi-rs/canvas oder den Bot', () => {
    const hits = sources(path.join(root, 'packages/core/src')).filter((file) => {
      const text = readFileSync(file, 'utf8');
      return (
        FORBIDDEN.some((f) => text.includes(`'${f}'`)) ||
        text.includes('apps/bot') ||
        text.includes('@rust-companion/bot')
      );
    });
    expect(hits).toEqual([]);
  });

  it('[AK Aufteilung] Prozess, Konfiguration, PiscordChat und Zeichner liegen im Bot', () => {
    const files = readdirSync(path.join(root, 'apps/bot/src')).sort();
    // RCP-0051: API, Geräte-Token, leerer Chat und der Prozess (`service.ts`, früher `main.ts`) liegen ebenfalls im Bot
    // RCP-0052: Anmeldung per Steam, Rückfrage bei Steam, Team-Beziehung und Nutzer des Companion-Servers auch
    // RCP-0054: geteilte Karteneinträge des Companion-Servers
    // RCP-0055: geteilte Basen und Türcodes samt Schlüssel der Codes
    // RCP-0059: Piscord-Schalter zur Laufzeit und Automatik des aktiven Servers
    expect(files).toEqual([
      'api.ts',
      'autoserver.ts',
      'bmcli.ts',
      'codekey.ts',
      'config.ts',
      'login.ts',
      'main.ts',
      'mapimage.ts',
      'mapitems.ts',
      'null-chat.ts',
      'piscord-chat.ts',
      'piscord-switch.ts',
      'service.ts',
      'sharedbases.ts',
      'steam-openid.ts',
      'steamweb.ts',
      'teams.ts',
      'tokens.ts',
      'users.ts',
    ]);
  });

  it('[AK Zeichner] ohne renderMap: mapTick ohne Wirkung, `!rust karte` nennt den Grund', async () => {
    const chat = new FakeChat();
    const app = createApp({
      chat,
      db: openDb(':memory:'),
      auth: {} as RustPlusAuth,
      push: {} as RustPlusPush,
      relay: {} as RustPlusRelay,
      version: '1.0.0',
      log: () => {},
    });
    await app.start();
    await app.mapTick();
    chat.say('!rust karte');
    await sleep(50);
    expect(chat.sent).toEqual([{ channelId: 7, content: 'Keine Karte: Kartenbild nicht verfügbar' }]);
    expect(chat.uploads).toBe(0);
    await app.stop();
  });
});
