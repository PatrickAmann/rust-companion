import { describe, expect, it } from 'vitest';
import { fitCards, lineField } from '../packages/core/src/cards.js';

describe('fitCards', () => {
  it('kürzt Längen mit Ellipse und begrenzt Anzahlen', () => {
    const cards = Array.from({ length: 12 }, (_, i) => ({
      title: 'T'.repeat(300),
      text: 'x'.repeat(10),
      fields: Array.from({ length: 30 }, () => ({ name: 'n', value: 'v'.repeat(2000) })),
      footer: String(i),
    }));
    const out = fitCards(cards);
    expect(out[0]!.title).toHaveLength(256);
    expect(out[0]!.title.endsWith('…')).toBe(true);
    expect(out[0]!.fields!.length).toBeLessThanOrEqual(25);
    expect(out[0]!.fields![0]!.value).toHaveLength(1024);
    const total = out.reduce(
      (n, c) =>
        n +
        c.title.length +
        (c.text?.length ?? 0) +
        (c.footer?.length ?? 0) +
        (c.fields ?? []).reduce((m, f) => m + f.name.length + f.value.length, 0),
      0,
    );
    expect(total).toBeLessThanOrEqual(12_000);
    expect(out.length).toBeLessThanOrEqual(10);
  });

  it('gibt nur gültige Karten aus, auch wenn die Gesamtgrenze erreicht ist', () => {
    const cards = Array.from({ length: 10 }, () => ({
      title: 'T'.repeat(256),
      text: 'x'.repeat(4000),
      fields: Array.from({ length: 25 }, () => ({ name: 'n', value: 'v'.repeat(1024) })),
      footer: 'f',
    }));
    const out = fitCards(cards);
    expect(out.length).toBeGreaterThan(0);
    for (const c of out) {
      expect(c.title.trim()).not.toBe('');
      if (c.text !== undefined) expect(c.text).not.toBe('');
      if (c.footer !== undefined) expect(c.footer).not.toBe('');
      for (const f of c.fields ?? []) {
        expect(f.name.trim()).not.toBe('');
        expect(f.value.trim()).not.toBe('');
      }
    }
  });

  it('lässt leere Teile weg und trennt keine Graphem-Cluster', () => {
    const family = '👨‍👩‍👧‍👦';
    const out = fitCards([
      {
        title: 'a',
        text: '',
        footer: '  ',
        fields: [
          { name: 'x', value: '' },
          { name: ' ', value: 'v' },
          { name: 'ok', value: family.repeat(3) },
        ],
      },
    ]);
    expect(out[0]).not.toHaveProperty('text');
    expect(out[0]).not.toHaveProperty('footer');
    expect(out[0]!.fields).toEqual([{ name: 'ok', value: family.repeat(3) }]);
    expect(fitCards([{ title: family.repeat(100) }])[0]!.title).toMatch(/^(👨‍👩‍👧‍👦)+…$/u);
  });

  it('lässt kurze Karten unverändert', () => {
    const card = { title: 'a', text: 'b', tone: 'info' as const };
    expect(fitCards([card])).toEqual([card]);
  });
});

describe('lineField', () => {
  it('teilt am ersten ": "', () => {
    expect(lineField('A: b: c', true)).toEqual({ name: 'A', value: 'b: c', wide: true });
  });
});
