// RCP-0044: Namen der Gegenstände im Storage Monitor der Desktop-App (Tabelle, Hash, Anzeige, Reihenfolge).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseEntity } from '../apps/desktop/src/main/devices.js';
import {
  itemHash,
  itemLabel,
  ITEMS,
  knownItem,
  orderItems,
  unknownItems,
  UPKEEP_ITEMS,
} from '../apps/desktop/src/shared/items.js';

const SOURCE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../apps/desktop/src/shared/items.ts');

describe('RCP-0044 Hash des Kurznamens', () => {
  it('[AK Hash] rechnet die bekannten Paare (in zwei unabhängigen Listen belegt, siehe Spec)', () => {
    const pairs: [string, number][] = [
      ['wood', -151838493],
      ['stones', -2099697608],
      ['metal.fragments', 69511070],
      ['metal.refined', 317398316],
      ['sulfur', -1581843485],
      ['scrap', -932201673],
      ['lowgradefuel', -946369541],
      ['gunpowder', -265876753],
      ['cloth', -858312878],
      ['charcoal', -1938052175],
      ['explosives', -592016202],
      ['leather', 1381010055],
      ['fat.animal', -1018587433],
      ['ammo.rifle', -1211166256],
      ['rifle.ak', 1545779598],
    ];
    for (const [shortname, id] of pairs) expect([shortname, itemHash(shortname)]).toEqual([shortname, id]);
  });

  it('[AK Hash] bleibt im int32-Bereich, auch für leere und einzelne Zeichen', () => {
    for (const s of ['', 'a', 'ab', 'abc', 'x'.repeat(200)]) {
      const h = itemHash(s);
      expect(Number.isInteger(h) && h >= -(2 ** 31) && h < 2 ** 31).toBe(true);
    }
    expect(itemHash('')).toBe((5381 + Math.imul(5381, 1566083941)) | 0);
  });
});

describe('RCP-0044 Tabelle', () => {
  it('[AK Tabelle] jede ID passt zum Kurznamen, liegt im int32-Bereich und kommt nur einmal vor', () => {
    expect(ITEMS.length).toBeGreaterThanOrEqual(150);
    const ids = new Set<number>();
    const shortnames = new Set<string>();
    for (const [id, shortname, name] of ITEMS) {
      expect([shortname, id]).toEqual([shortname, itemHash(shortname)]);
      expect(Number.isInteger(id) && id >= -(2 ** 31) && id < 2 ** 31).toBe(true);
      expect(shortname).toMatch(/^[a-z0-9]+([._][a-z0-9]+)*$/);
      expect(name).toBe(name.trim());
      expect(name.length).toBeGreaterThan(1);
      expect(name.length).toBeLessThanOrEqual(32);
      // nie ein Name, der wie die ehrliche Ersatzanzeige aussieht
      expect(name).not.toMatch(/^ID\b|^Blaupause/);
      ids.add(id);
      shortnames.add(shortname);
    }
    expect(ids.size).toBe(ITEMS.length);
    expect(shortnames.size).toBe(ITEMS.length);
    expect(new Set(ITEMS.map((i) => i[2])).size).toBe(ITEMS.length);
  });

  it('[AK Tabelle] enthält, was für Upkeep und Raid-Vorbereitung zählt', () => {
    const need = [
      'wood',
      'stones',
      'metal.fragments',
      'metal.refined',
      'sulfur',
      'gunpowder',
      'charcoal',
      'cloth',
      'leather',
      'fat.animal',
      'scrap',
      'lowgradefuel',
      'explosives',
      'ammo.rocket.basic',
      'explosive.timed',
      'explosive.satchel',
      'ammo.rifle',
      'ammo.rifle.explosive',
      'ammo.pistol',
      'ammo.shotgun',
    ];
    const have = new Set(ITEMS.map((i) => i[1]));
    expect(need.filter((s) => !have.has(s))).toEqual([]);
  });

  it('[AK Größe] die Datei bleibt klein und hat keine Importe (landet im Bündel der Oberfläche)', () => {
    const source = readFileSync(SOURCE, 'utf8');
    expect(source.length).toBeLessThan(20_000);
    expect(source).not.toMatch(/^import /m);
    // Herkunft steht im Kopf
    expect(source.slice(0, 2000)).toContain('RCP-0044');
    expect(source.slice(0, 2000)).toContain('eigene deutsche Benennung');
  });
});

describe('RCP-0044 Anzeige', () => {
  it('[AK Name] bekannte IDs mit Namen, unbekannte ehrlich als ID, Blaupausen als „Blaupause: …“', () => {
    expect(itemLabel({ itemId: -151838493 })).toBe('Holz');
    expect(itemLabel({ itemId: -151838493, blueprint: false })).toBe('Holz');
    expect(itemLabel({ itemId: itemHash('explosive.timed'), blueprint: true })).toBe('Blaupause: C4 (Zeitbombe)');
    expect(itemLabel({ itemId: 123456789 })).toBe('ID 123456789');
    expect(itemLabel({ itemId: -7, blueprint: true })).toBe('Blaupause: ID -7');
    expect(knownItem(-151838493)).toEqual({ itemId: -151838493, shortname: 'wood', name: 'Holz' });
    expect(knownItem(123456789)).toBeUndefined();
    expect(knownItem(0)).toBeUndefined();
  });

  it('[AK Hinweis] zählt die Einträge ohne Namen', () => {
    expect(unknownItems([])).toBe(0);
    expect(unknownItems([{ itemId: -151838493 }, { itemId: 1 }, { itemId: 2 }])).toBe(2);
  });

  it('[AK Reihenfolge] Tool Cupboard: Upkeep-Ressourcen in fester Reihenfolge vorn, der Rest wie geliefert', () => {
    const [wood, stones, frags, hqm] = UPKEEP_ITEMS as [number, number, number, number];
    expect(UPKEEP_ITEMS.map((id) => knownItem(id)?.name)).toEqual([
      'Holz',
      'Steine',
      'Metallfragmente',
      'Hochwertiges Metall',
    ]);
    const sulfur = itemHash('sulfur');
    const items = [
      { itemId: sulfur, quantity: 20_000, blueprint: false },
      { itemId: stones, quantity: 9800, blueprint: false },
      { itemId: wood, quantity: 4200, blueprint: false },
      { itemId: 123456789, quantity: 500, blueprint: false },
      { itemId: hqm, quantity: 38, blueprint: false },
      { itemId: wood, quantity: 2, blueprint: true },
      { itemId: frags, quantity: 1, blueprint: false },
    ];
    const before = JSON.stringify(items);
    expect(orderItems(items, true).map((i) => itemLabel(i))).toEqual([
      'Holz',
      'Steine',
      'Metallfragmente',
      'Hochwertiges Metall',
      'Schwefel',
      'ID 123456789',
      'Blaupause: Holz',
    ]);
    // andere Behälter: unverändert (größte Menge zuerst, RCP-0031)
    expect(orderItems(items, false)).toEqual(items);
    expect(JSON.stringify(items)).toBe(before);
  });

  it('[AK Geräte] der Leser der Geräte bleibt bei IDs; die Namen kommen erst aus der Tabelle', () => {
    const stand = parseEntity({
      capacity: 24,
      hasProtection: true,
      protectionExpiry: 1,
      items: [
        { itemId: -151838493, quantity: 1000, itemIsBlueprint: false },
        { itemId: -151838493, quantity: 3200, itemIsBlueprint: false },
        { itemId: -2099697608, quantity: 9800, itemIsBlueprint: false },
        { itemId: 123456789, quantity: 3, itemIsBlueprint: false },
      ],
    });
    const storage = stand.storage!;
    expect(Object.keys(storage.items[0]!).sort()).toEqual(['blueprint', 'itemId', 'quantity']);
    expect(orderItems(storage.items, storage.cupboard).map((i) => `${itemLabel(i)} ${i.quantity}`)).toEqual([
      'Holz 4200',
      'Steine 9800',
      'ID 123456789 3',
    ]);
    expect(unknownItems(storage.items)).toBe(1);
  });
});
