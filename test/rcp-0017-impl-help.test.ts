import { describe, expect, it } from 'vitest';
import { fitCards } from '../src/cards.js';
import { helpCards, helpText } from '../src/help.js';

const channels = [
  { role: 'info', name: 'rust-info' },
  { role: 'alarme', name: undefined },
  { role: 'events', name: 'ev' },
  { role: 'geraete', name: undefined },
  { role: 'team', name: 'tm' },
] as const;

describe('help', () => {
  it('Kanalzeilen und Admin-Markierung', () => {
    const text = helpText({ bm: true, channels: [...channels] });
    expect(text).toContain('info: #rust-info');
    expect(text).toContain('alarme: fehlt (Kanal rust-alarme anlegen oder !rust setup alarme)');
    expect(text).toContain('`!rust server use <n>` – aktiven Server wählen (Admins/Mods)');
    expect(text).not.toMatch(/`!rust status` .*Admins/);
    expect(text.match(/`!rust help`/g)).toHaveLength(1);
  });

  it('ohne BM nur der Hinweissatz; Karten bleiben in den Grenzen', () => {
    const opts = { bm: false, channels: [...channels] };
    const text = helpText(opts);
    expect(text).toContain('Battlemetrics ist nicht eingerichtet (RC_BM_TOKEN fehlt).');
    expect(text).not.toContain('!rust players');
    const cards = helpCards(opts);
    expect(cards.map((c) => c.title)).toEqual([
      'Kopplung',
      'Server',
      'Battlemetrics',
      'Geräte',
      'Alarm',
      'Einrichtung',
      'Kanäle',
    ]);
    expect(fitCards(cards)).toEqual(cards);
  });
});
