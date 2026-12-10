// RCP-0010-karten: reiner Helfer `fitCards` (src/cards.ts) kürzt Karten auf die Grenzen von Piscord
import { describe, expect, it } from 'vitest';
import { fitCards } from '../packages/core/src/cards.js';
import type { Card } from '../packages/core/src/chat.js';

const x = (n: number) => 'x'.repeat(n);
const total = (cards: Card[]) =>
  cards.reduce(
    (sum, c) =>
      sum +
      c.title.length +
      (c.text?.length ?? 0) +
      (c.footer?.length ?? 0) +
      (c.fields ?? []).reduce((s, f) => s + f.name.length + f.value.length, 0),
    0,
  );

describe('RCP-0010-karten fitCards', () => {
  it('[AK Grenzen] Karten innerhalb der Grenzen bleiben unverändert (auch genau auf der Grenze, ohne „…“)', () => {
    const card: Card = {
      title: x(256),
      text: x(4000),
      fields: [{ name: x(256), value: x(1024), wide: true }],
      footer: x(256),
      timestamp: 123,
      tone: 'danger',
    };
    // 256 + 4000 + 256 + 1024 + 256 = 5792, unter 12 000
    expect(fitCards([card])).toEqual([card]);
    expect(fitCards([])).toEqual([]);
  });

  it('[AK Grenzen] mehr als 10 Karten: die ersten 10 bleiben', () => {
    const cards = Array.from({ length: 12 }, (_, i) => ({ title: `Karte ${i}` }));
    const out = fitCards(cards);
    expect(out).toHaveLength(10);
    expect(out.map((c) => c.title)).toEqual(cards.slice(0, 10).map((c) => c.title));
  });

  it('[AK Grenzen] Titel über 256 Zeichen wird auf 256 gekürzt und endet mit „…“', () => {
    const [c] = fitCards([{ title: x(300) }]);
    expect(c!.title).toHaveLength(256);
    expect(c!.title.endsWith('…')).toBe(true);
    expect(c!.title.startsWith(x(255))).toBe(true);
  });

  it('[AK Grenzen] Text über 4000 Zeichen wird auf 4000 gekürzt und endet mit „…“', () => {
    const [c] = fitCards([{ title: 't', text: x(4500) }]);
    expect(c!.text).toHaveLength(4000);
    expect(c!.text!.endsWith('…')).toBe(true);
  });

  it('[AK Grenzen] mehr als 25 Felder: die ersten 25 bleiben', () => {
    const fields = Array.from({ length: 30 }, (_, i) => ({ name: `F${i}`, value: `${i}` }));
    const [c] = fitCards([{ title: 't', fields }]);
    expect(c!.fields).toHaveLength(25);
    expect(c!.fields!.map((f) => f.name)).toEqual(fields.slice(0, 25).map((f) => f.name));
  });

  it('[AK Grenzen] Feldname über 256 und Feldwert über 1024 Zeichen werden gekürzt, „wide“ bleibt', () => {
    const [c] = fitCards([{ title: 't', fields: [{ name: x(300), value: x(2000), wide: true }] }]);
    const f = c!.fields![0]!;
    expect(f.name).toHaveLength(256);
    expect(f.name.endsWith('…')).toBe(true);
    expect(f.value).toHaveLength(1024);
    expect(f.value.endsWith('…')).toBe(true);
    expect(f.wide).toBe(true);
  });

  it('[AK Grenzen] Fußzeile über 256 Zeichen wird auf 256 gekürzt und endet mit „…“', () => {
    const [c] = fitCards([{ title: 't', footer: x(400) }]);
    expect(c!.footer).toHaveLength(256);
    expect(c!.footer!.endsWith('…')).toBe(true);
  });

  it('[AK Grenzen] gesamt höchstens 12 000 Zeichen über alle Karten', () => {
    const cards: Card[] = Array.from({ length: 10 }, (_, i) => ({
      title: `Karte ${i}`,
      text: x(4000),
      fields: [{ name: 'Name', value: x(1000) }],
      footer: 'Fuß',
    }));
    const out = fitCards(cards);
    expect(out.length).toBeGreaterThan(0);
    expect(out.length).toBeLessThanOrEqual(10);
    expect(total(out)).toBeLessThanOrEqual(12_000);
  });

  it('[AK Grenzen] Felder aller Karten zusammen unter 12 000 Zeichen bleiben unverändert', () => {
    const cards: Card[] = Array.from({ length: 4 }, (_, i) => ({ title: `K${i}`, text: x(2000) }));
    expect(fitCards(cards)).toEqual(cards);
  });

  it('[AK Grenzen] reiner Helfer: die Eingabe wird nicht verändert', () => {
    const cards: Card[] = [{ title: x(300), text: x(5000), fields: [{ name: 'a', value: x(2000) }], footer: x(300) }];
    const copy = structuredClone(cards);
    fitCards(cards);
    expect(cards).toEqual(copy);
  });
});

/** Piscords zod-Regeln (protocol.ts): text/footer mind. 1 Zeichen, Feldname/-wert und Titel nach trim nicht leer */
function valid(cards: Card[]): boolean {
  return cards.every(
    (c) =>
      c.title.trim().length > 0 &&
      (c.text === undefined || c.text.length >= 1) &&
      (c.footer === undefined || c.footer.length >= 1) &&
      (c.fields ?? []).every((f) => f.name.trim().length > 0 && f.value.trim().length > 0),
  );
}

describe('RCP-0010-karten fitCards liefert nur Gültiges (AK „damit der Alarm nie verloren geht“)', () => {
  it('[AK gültig] Gesamtgrenze 12 000: an und um die Grenze bleibt jede Karte gültig', () => {
    for (let n = 3970; n <= 4010; n++) {
      const cards: Card[] = [
        { title: 'A', text: x(4000) },
        { title: 'B', text: x(4000) },
        { title: 'C', text: x(n), footer: 'F', fields: [{ name: 'N', value: 'V' }] },
        { title: 'D', text: 'd', footer: 'F', fields: [{ name: 'N', value: 'V' }] },
      ];
      const out = fitCards(cards);
      expect(valid(out), `n=${n}`).toBe(true);
      expect(total(out), `n=${n}`).toBeLessThanOrEqual(12_000);
    }
  });

  it('[AK gültig] Budget mitten in den Feldern aufgebraucht: kein leeres Feld, kein leerer Text/Footer', () => {
    for (let vlen = 1; vlen <= 40; vlen++) {
      for (const textLen of [3990, 4000]) {
        const fields = Array.from({ length: 25 }, (_, i) => ({ name: `n${i}`, value: x(vlen * 25) }));
        const cards: Card[] = [
          { title: x(256), text: x(textLen), fields, footer: 'Fuß' },
          { title: 'Zwei', text: x(textLen), fields, footer: 'Fuß' },
          { title: 'Drei', text: x(textLen), fields, footer: 'Fuß' },
        ];
        const out = fitCards(cards);
        expect(valid(out), `vlen=${vlen} text=${textLen}`).toBe(true);
        expect(total(out)).toBeLessThanOrEqual(12_000);
      }
    }
  });

  it('[AK gültig] Budget bei Titeln aufgebraucht: kein leerer Titel', () => {
    for (let n = 1150; n <= 1250; n += 5) {
      const cards: Card[] = Array.from({ length: 10 }, (_, i) => ({
        title: `Titel ${i}`,
        text: x(n),
        footer: 'F',
      }));
      const out = fitCards(cards);
      expect(valid(out), `n=${n}`).toBe(true);
      expect(total(out)).toBeLessThanOrEqual(12_000);
    }
  });
});

describe('RCP-0010-karten fitCards Surrogatpaare', () => {
  const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  const cases: [string, number, (v: string) => Card, (c: Card) => string][] = [
    ['Titel', 256, (v) => ({ title: v }), (c) => c.title],
    ['Text', 4000, (v) => ({ title: 't', text: v }), (c) => c.text!],
    ['Feldname', 256, (v) => ({ title: 't', fields: [{ name: v, value: 'w' }] }), (c) => c.fields![0]!.name],
    ['Feldwert', 1024, (v) => ({ title: 't', fields: [{ name: 'n', value: v }] }), (c) => c.fields![0]!.value],
    ['Fußzeile', 256, (v) => ({ title: 't', footer: v }), (c) => c.footer!],
  ];
  for (const [label, max, build, pick] of cases) {
    for (const offset of [2, 1, 0]) {
      it(`[AK Grenzen] ${label}: 😀 ab Index max-${offset} wird nicht zerschnitten, Länge ≤ max, Ende „…“`, () => {
        const value = x(max - offset) + '😀' + x(50);
        const [c] = fitCards([build(value)]);
        const out = pick(c!);
        expect(lone.test(out)).toBe(false);
        expect(out.length).toBeLessThanOrEqual(max);
        expect(out.endsWith('…')).toBe(true);
      });
    }
  }
});
