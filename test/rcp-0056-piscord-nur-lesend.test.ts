// RCP-0056 A: Der Bot verändert über Rust+ nichts im Spiel (Quelltext von Kern und Bot) und die Hilfe folgt.
// Verhalten an gestellten Relays: rcp-0013-teamchat (Kanal → Spiel entfällt), rcp-0015-geraete (Buttons alter Karten,
// `!rust geraet …`), rcp-0025-spielbefehl (`!time` im Teamchat).
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEVICES_IN_APP } from '../packages/core/src/app.js';
import { helpText } from '../packages/core/src/help.js';

const ROOT = path.resolve(import.meta.dirname, '..');

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.(ts|tsx|js|mjs)$/.test(e.name) ? [p] : [];
  });
}

describe('RCP-0056 Piscord zeigt nur an', () => {
  it('[AK A] Kern und Bot senden weder setEntityValue noch sendTeamMessage', () => {
    const files = [...sources(path.join(ROOT, 'packages/core/src')), ...sources(path.join(ROOT, 'apps/bot/src'))];
    expect(files.length).toBeGreaterThan(30);
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      expect(text, path.relative(ROOT, f)).not.toMatch(/setEntityValue|sendTeamMessage/);
    }
  });

  it('[AK A] Hilfe: `!rust geraete` bleibt, Verwalten steht als Hinweis auf die App; Kanal team nur aus dem Spiel', () => {
    const text = helpText({ bm: false, channels: [{ role: 'team', name: 'rust-team' }] });
    expect(text).toContain('`!rust geraete` – Geräte des aktiven Servers auflisten');
    expect(text).not.toContain('!rust geraet <n>');
    expect(text).toContain('Schalten, Umbenennen und Entfernen geschehen in der App (Geräte & Kameras).');
    expect(text).toContain('team: Team-Ereignisse und Teamchat aus dem Spiel');
    expect(DEVICES_IN_APP).toBe(
      'Geräte schalten, umbenennen und entfernen geschieht jetzt in der App (Geräte & Kameras); Piscord zeigt sie nur an.',
    );
  });
});
