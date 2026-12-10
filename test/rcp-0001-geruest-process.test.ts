// RCP-0001: Prozesstests für dist/main.js als Kindprozess (Konfiguration, Datenordner, Log, SIGTERM)
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// nur Kern und Bot: der Build der Desktop-App würde `apps/desktop/out` leeren, während der Rauchtest daraus startet
const BOT_BUILD = ['--filter', '@rust-companion/core', '--filter', '@rust-companion/bot', 'build'];
const main = path.join(root, 'apps', 'bot', 'dist', 'main.js');
const ISO = '\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?Z';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let tmp: string;
const children: ChildProcess[] = [];

interface Run {
  child: ChildProcess;
  out: () => string;
  err: () => string;
  exit: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
}

function run(env: Record<string, string>): Run {
  const child = spawn(process.execPath, [main], {
    cwd: tmp,
    env: { PATH: process.env.PATH ?? '', HOME: tmp, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(child);
  let out = '';
  let err = '';
  child.stdout!.on('data', (d) => (out += d));
  child.stderr!.on('data', (d) => (err += d));
  const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((res) =>
    child.on('exit', (code, signal) => res({ code, signal })),
  );
  return { child, out: () => out, err: () => err, exit };
}

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(p));
    });
  });
}

async function until(cond: () => boolean, ms = 8000) {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error('timeout in until()');
    await sleep(20);
  }
}

beforeAll(() => {
  tmp = mkdtempSync(path.join(tmpdir(), 'rc-proc-'));
  execFileSync('pnpm', BOT_BUILD, { cwd: root, stdio: 'pipe' });
  expect(existsSync(main)).toBe(true);
}, 180_000);

afterAll(() => {
  for (const c of children) if (c.exitCode === null) c.kill('SIGKILL');
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

describe('RCP-0001 Konfigurationsfehler (AK Konfiguration)', () => {
  it('RC_PISCORD_URL fehlt: stderr nennt die Variable, Exit 2', async () => {
    const r = run({ RC_DATA_DIR: path.join(tmp, 'd1') });
    const { code } = await r.exit;
    expect(code).toBe(2);
    expect(r.err()).toContain('RC_PISCORD_URL');
  });

  it('RC_PISCORD_URL keine ws(s)-Adresse: stderr nennt die Variable, Exit 2', async () => {
    for (const url of ['http://127.0.0.1:1/ws', 'piscord.example', 'ftp://x/ws']) {
      const r = run({ RC_PISCORD_URL: url, RC_DATA_DIR: path.join(tmp, 'd2') });
      const { code } = await r.exit;
      expect(code, url).toBe(2);
      expect(r.err(), url).toContain('RC_PISCORD_URL');
    }
  });

  it('RC_DATA_DIR fehlt: stderr nennt die Variable, Exit 2', async () => {
    const r = run({ RC_PISCORD_URL: 'ws://127.0.0.1:1/ws' });
    const { code } = await r.exit;
    expect(code).toBe(2);
    expect(r.err()).toContain('RC_DATA_DIR');
  });
});

describe('RCP-0001 Betrieb gegen unerreichbaren Port', () => {
  it('[AK Datenordner] 0700, [AK Log] Zeitstempel-Zeilen, [AK SIGTERM] Exit 0 in 5 s', async () => {
    const port = await freePort();
    const data = path.join(tmp, 'data', 'nested');
    const r = run({ RC_PISCORD_URL: `ws://127.0.0.1:${port}/ws`, RC_DATA_DIR: data, RC_BOT_CODE: 'dummy-code' });
    await until(() => new RegExp(`^${ISO} \\S+: .+`, 'm').test(r.out()));
    expect(r.child.exitCode).toBeNull();
    expect(statSync(data).mode & 0o777).toBe(0o700);
    const key = path.join(data, 'bot.key');
    if (existsSync(key)) expect(statSync(key).mode & 0o777).toBe(0o600);
    // jede nicht leere Log-Zeile (vollständig empfangene) hat das Format "<ISO> <bereich>: <text>"
    const lines = r.out().split('\n');
    lines.pop(); // evtl. unvollständige letzte Zeile
    for (const line of lines.filter(Boolean)) {
      expect(line).toMatch(new RegExp(`^${ISO} [\\w-]+: .+`));
    }
    const t0 = Date.now();
    r.child.kill('SIGTERM');
    const { code } = await r.exit;
    expect(code).toBe(0);
    expect(Date.now() - t0).toBeLessThan(5000);
  }, 30_000);
});
