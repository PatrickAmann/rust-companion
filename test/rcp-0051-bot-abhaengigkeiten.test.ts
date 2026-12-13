// Der Release-Tarball installiert je Paket nur dessen eigene Abhängigkeiten: Ein Import im Bot, der nur über den
// Kern mitkommt, läuft in Tests (gemeinsames node_modules), aber nicht auf dem Host. Gefunden beim Bau des Tarballs
// nach RCP-0051 (`drizzle-orm` in `apps/bot/src/tokens.ts`).
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '..');

function imports(dir: string): Set<string> {
  const found = new Set<string>();
  for (const file of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
    if (!file.endsWith('.ts') || file.endsWith('.test.ts')) continue;
    const code = readFileSync(path.join(dir, file), 'utf8');
    const found_ = [
      ...code.matchAll(/^\s*(?:import|export)\b[^'"\n;]*?\bfrom\s+['"]([^'"\n]+)['"]/gm),
      ...code.matchAll(/^\s*import\s+['"]([^'"\n]+)['"]/gm),
      ...code.matchAll(/\b(?:import|require)\(\s*['"]([^'"\n]+)['"]\s*\)/g),
    ];
    for (const m of found_) {
      const spec = m[1]!;
      if (spec.startsWith('.') || spec.startsWith('node:')) continue;
      found.add(spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]!);
    }
  }
  return found;
}

describe('Abhängigkeiten der Pakete', () => {
  for (const pkg of ['apps/bot', 'packages/core']) {
    it(`${pkg}: jeder Import aus einem fremden Paket steht in dessen package.json`, () => {
      const manifest = JSON.parse(readFileSync(path.join(root, pkg, 'package.json'), 'utf8')) as {
        dependencies?: Record<string, string>;
      };
      const declared = new Set(Object.keys(manifest.dependencies ?? {}));
      const missing = [...imports(path.join(root, pkg, 'src'))].filter((name) => !declared.has(name)).sort();
      expect(missing).toEqual([]);
    });
  }
});
