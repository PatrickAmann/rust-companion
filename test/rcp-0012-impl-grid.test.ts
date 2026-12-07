import { describe, expect, it } from 'vitest';
import { gridLabel } from '../src/team.js';

describe('gridLabel', () => {
  it('Beispiel aus der Spec und Ränder', () => {
    expect(gridLabel(1650, 1650, 3750)).toBe('L14');
    expect(gridLabel(0, 3749, 3750)).toBe('A0');
    expect(gridLabel(3749, 0, 3750)).toBe('Y25');
    expect(gridLabel(3750, 10, 3750)).toBeUndefined();
    expect(gridLabel(-1, 10, 3750)).toBeUndefined();
    expect(gridLabel(10, 10, 100)).toBeUndefined();
  });

  it('Spalten über Z', () => {
    // mapSize 4500: n = 30, Zelle 150 m; Spalte 26 = AA, 27 = AB
    expect(gridLabel(26 * 150, 4499, 4500)).toBe('AA0');
    expect(gridLabel(27 * 150 + 1, 4499, 4500)).toBe('AB0');
  });
});
