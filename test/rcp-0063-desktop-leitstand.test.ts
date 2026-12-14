// RCP-0063: Rahmen „Leitstand“ der Desktop-App (Statusleiste, Lage-Spalte, Dock, nur dunkel), geprüft am Quelltext.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '..');
const read = (file: string) => readFileSync(path.join(root, 'apps/desktop/src', file), 'utf8');

describe('RCP-0063 Rahmen „Leitstand“', () => {
  const app = read('renderer/App.tsx');
  const shell = read('renderer/shell.tsx');
  const css = read('renderer/styles.css');

  it('[AK A] die Bereiche stehen unter der Titelleiste, Einstellungen und Version in der Fußleiste', () => {
    const top = app.slice(
      app.indexOf('<nav aria-label="Bereiche" className="topnav">'),
      app.indexOf('<div className="app">'),
    );
    expect(top).toContain('item={SERVER_NAV}');
    expect(top).toContain('ACTIVE_NAV.map');
    expect(top).not.toContain('SETTINGS_NAV');
    const dock = app.slice(app.indexOf('<footer className="dock">'), app.indexOf('</footer>'));
    expect(dock).toContain('<DockQuick');
    const foot = dock.slice(dock.indexOf('<div className="footbar">'));
    expect(foot).toContain('<nav aria-label="App">');
    expect(foot).toContain('item={SETTINGS_NAV}');
    expect(foot).toContain('data-testid="version"');
    expect(app.match(/<nav /g)).toHaveLength(2);
    const ids = [...app.matchAll(/\{ id: '([a-z]+)', label:/g)].map((m) => m[1]);
    expect(ids).toEqual([
      'servers',
      'overview',
      'map',
      'minimap',
      'devices',
      'alarms',
      'stats',
      'fights',
      'tracker',
      'bases',
      'settings',
    ]);
  });

  it('[AK A] die Lage-Spalte fehlt in „Server“, „Übersicht“ und „Einstellungen“ und ohne gezeigten Server', () => {
    expect(app).toContain("new Set(['servers', 'overview', 'settings'])");
    // in der Karte stehen Team, Alarm und Protokoll in deren eigenen Feldern (RCP-0065)
    expect(app).toContain("{shown && view !== 'map' && !NO_LAGE.has(view) ? (");
  });

  it('[AK C] der Rahmen fragt den Hauptprozess selbst nur nach der Übersicht, alles andere über bestehende Bausteine', () => {
    const direct = [...shell.matchAll(/window\.rc\.(\w+)/g)].map((m) => m[1]);
    expect([...new Set(direct)]).toEqual(['overview']);
    // eigene Kennungen: die der Ansichten (Schalter, Timer, Team) bleiben eindeutig
    for (const id of [...shell.matchAll(/data-testid="([^"]+)"/g)].map((m) => m[1])) {
      expect(id).toMatch(/^(status-strip|lage|lage-alarm|lage-member|dock-switch|dock-quick)$/);
    }
  });

  it('[AK B] nur dunkel: kein heller Modus im Stylesheet, Fensterfarben folgen nicht dem System', () => {
    expect(css).not.toContain('prefers-color-scheme');
    expect(css).toContain('color-scheme: dark;');
    const main = read('main/index.ts');
    expect(main).toContain("const background = () => '#0b1016';");
    expect(main).not.toMatch(/shouldUseDarkColors\s*\?/);
  });
});
