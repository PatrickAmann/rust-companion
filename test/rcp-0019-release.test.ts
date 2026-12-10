// RCP-0019-karte: Release-Tarball (nur mit RC_TEST_RELEASE=1; baut mit scripts/build-release.sh, braucht Netz für pnpm).
// Der Tarball enthält die Schrift, nur die nötigen .node-Dateien und lädt renderMap aus dist/.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const enabled = process.env.RC_TEST_RELEASE === '1';
const root = path.resolve(import.meta.dirname, '..');

describe.skipIf(!enabled)('RCP-0019-karte Release-Tarball', () => {
  const dirs: string[] = [];
  afterAll(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  });

  it('[AK Release] baut, enthält Schrift und Lizenz, nur erlaubte .node-Dateien, renderMap läuft aus dist/', () => {
    const out = mkdtempSync(path.join(tmpdir(), 'rc-rel19-'));
    const unpack = mkdtempSync(path.join(tmpdir(), 'rc-rel19x-'));
    dirs.push(out, unpack);
    execFileSync('bash', [path.join(root, 'scripts/build-release.sh'), out], {
      cwd: root,
      stdio: 'pipe',
      timeout: 540_000,
    });
    const tarball = readdirSync(out).find((f) => f.endsWith('.tar.gz'))!;
    expect(tarball).toBeDefined();
    const list = execFileSync('tar', ['-tzf', path.join(out, tarball)], { encoding: 'utf8', maxBuffer: 1 << 28 })
      .split('\n')
      .filter(Boolean);
    expect(list.some((f) => f.endsWith('assets/fonts/DejaVuSans-Bold.ttf'))).toBe(true);
    expect(list.some((f) => f.endsWith('assets/fonts/LICENSE-DejaVu.txt'))).toBe(true);
    const nodes = list.filter((f) => f.endsWith('.node')).map((f) => path.basename(f));
    expect(nodes).toContain('skia.linux-x64-gnu.node');
    // außer der Skia-Datei für linux-x64-gnu nur der better-sqlite3-Prebuild
    const unexpected = nodes.filter((n) => n !== 'skia.linux-x64-gnu.node' && n !== 'linux-x64.node');
    expect(unexpected).toEqual([]);

    execFileSync('tar', ['-xzf', path.join(out, tarball), '-C', unpack]);
    const pkg = path.join(unpack, tarball.replace(/-linux-x64\.tar\.gz$/, ''), 'apps', 'bot');
    const script = `
      const { createCanvas } = require('@napi-rs/canvas');
      const c = createCanvas(1, 1);
      c.getContext('2d').fillRect(0, 0, 1, 1);
      const jpg = new Uint8Array(c.toBuffer('image/jpeg', 80));
      import('./dist/mapimage.js').then(async ({ renderMap }) => {
        const out = await renderMap({ jpg, width: 1, height: 1, oceanMargin: 0, mapSize: 1000, team: [], markers: [] });
        if (out[0] !== 0xff || out[1] !== 0xd8) throw new Error('kein JPEG');
        console.log('ok');
      });`;
    const res = execFileSync('node', ['-e', script], { cwd: pkg, encoding: 'utf8' });
    expect(res.trim()).toBe('ok');
  }, 600_000);
});
