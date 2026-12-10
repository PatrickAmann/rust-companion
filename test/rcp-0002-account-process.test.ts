// RCP-0002: Prozesstest für dist/main.js (Datenordner nicht anlegbar)
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// nur Kern und Bot: der Build der Desktop-App würde `apps/desktop/out` leeren, während der Rauchtest daraus startet
const BOT_BUILD = ['--filter', '@rust-companion/core', '--filter', '@rust-companion/bot', 'build'];
const main = path.join(root, 'apps', 'bot', 'dist', 'main.js');
let tmp: string;

beforeAll(() => {
  tmp = mkdtempSync(path.join(tmpdir(), 'rc-0002-proc-'));
  execFileSync('pnpm', BOT_BUILD, { cwd: root, stdio: 'pipe' });
  expect(existsSync(main)).toBe(true);
}, 180_000);

afterAll(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

describe('RCP-0002 Datenordner', () => {
  it('[AK Datenordner] RC_DATA_DIR nicht anlegbar (unter einer Datei): stderr nennt RC_DATA_DIR, Exit 2', async () => {
    const file = path.join(tmp, 'afile');
    writeFileSync(file, 'x');
    const child = spawn(process.execPath, [main], {
      cwd: tmp,
      env: {
        PATH: process.env.PATH ?? '',
        HOME: tmp,
        RC_PISCORD_URL: 'ws://127.0.0.1:1/ws',
        RC_DATA_DIR: path.join(file, 'sub'),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let err = '';
    child.stderr.on('data', (d) => (err += d));
    const code = await new Promise<number | null>((res) => child.on('exit', (c) => res(c)));
    expect(code).toBe(2);
    expect(err).toContain('RC_DATA_DIR');
  }, 30_000);
});
