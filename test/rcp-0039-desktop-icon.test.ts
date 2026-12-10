// RCP-0039: eigenes App-Icon (SVG-Quelle, PNG, ICO) und seine Einbindung.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '..');
const build = path.join(root, 'apps/desktop/build');
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Breite und Höhe aus dem IHDR-Block eines PNG */
function pngSize(png: Buffer): { width: number; height: number } {
  expect(png.subarray(0, 8).equals(PNG_MAGIC)).toBe(true);
  expect(png.subarray(12, 16).toString('latin1')).toBe('IHDR');
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

describe('RCP-0039 App-Icon', () => {
  it('[AK Quelle] SVG: rostfarbener Grund, das „R“ als Pfad, keine Schrift, nichts Fremdes eingebunden', () => {
    const svg = readFileSync(path.join(build, 'icon.svg'), 'utf8');
    expect(svg).toContain('fill="#c4562a"');
    expect(svg).toMatch(/<path fill="#ffffff"[^>]* d="M/);
    expect(svg).not.toMatch(/<text|font|<image|<use|href|url\(|<script|<style/i);
    // dieselbe Farbe wie das Logo der Titelleiste
    expect(read('apps/desktop/src/renderer/styles.css')).toContain('--rust: #c4562a;');
  });

  it('[AK PNG] 512 und 256 Pixel, quadratisch', () => {
    expect(pngSize(readFileSync(path.join(build, 'icon.png')))).toEqual({ width: 512, height: 512 });
    expect(pngSize(readFileSync(path.join(build, 'icon-256.png')))).toEqual({ width: 256, height: 256 });
  });

  it('[AK ICO] gültige ICO-Datei mit PNG-Einträgen von 16 bis 256 Pixel', () => {
    const ico = readFileSync(path.join(build, 'icon.ico'));
    expect([ico.readUInt16LE(0), ico.readUInt16LE(2)]).toEqual([0, 1]);
    const count = ico.readUInt16LE(4);
    const sizes: number[] = [];
    let expected = 6 + 16 * count;
    for (let i = 0; i < count; i++) {
      const at = 6 + 16 * i;
      const size = ico.readUInt8(at) || 256;
      expect(ico.readUInt8(at + 1) || 256).toBe(size);
      expect([ico.readUInt16LE(at + 4), ico.readUInt16LE(at + 6)]).toEqual([1, 32]);
      const length = ico.readUInt32LE(at + 8);
      const offset = ico.readUInt32LE(at + 12);
      // lückenlos hintereinander
      expect(offset).toBe(expected);
      expected += length;
      expect(pngSize(ico.subarray(offset, offset + length))).toEqual({ width: size, height: size });
      sizes.push(size);
    }
    expect(expected).toBe(ico.length);
    expect(sizes).toEqual([16, 24, 32, 48, 64, 128, 256]);
  });

  it('[AK Skript] `ico()` des Skripts schreibt Kopf und Einträge wie oben geprüft', async () => {
    const script = path.join(root, 'scripts/build-desktop-icon.mjs');
    const mod = (await import(script)) as {
      ico: (images: { size: number; png: Buffer }[]) => Buffer;
      ICO_SIZES: number[];
    };
    expect(mod.ICO_SIZES).toEqual([16, 24, 32, 48, 64, 128, 256]);
    const a = Buffer.from('aaaa');
    const b = Buffer.from('bbbbbb');
    const out = mod.ico([
      { size: 16, png: a },
      { size: 256, png: b },
    ]);
    expect(out.length).toBe(6 + 32 + 10);
    expect(out.readUInt16LE(4)).toBe(2);
    expect([out.readUInt8(6), out.readUInt32LE(14), out.readUInt32LE(18)]).toEqual([16, 4, 38]);
    expect([out.readUInt8(22), out.readUInt32LE(30), out.readUInt32LE(34)]).toEqual([0, 6, 42]);
    expect(out.subarray(38).toString()).toBe('aaaabbbbbb');
  });

  it('[AK Einbindung] electron-builder, beide Fenster unter Linux und Benachrichtigungen nutzen das Icon', () => {
    const pkg = JSON.parse(read('apps/desktop/package.json')) as {
      build: { win: { icon: string }; linux: { icon: string } };
      dependencies: Record<string, string>;
    };
    expect(pkg.build.win.icon).toBe('build/icon.ico');
    expect(pkg.build.linux.icon).toBe('build/icon.png');
    for (const file of [pkg.build.win.icon, pkg.build.linux.icon]) {
      expect(existsSync(path.join(root, 'apps/desktop', file))).toBe(true);
    }
    // keine neue Laufzeit-Abhängigkeit der App
    expect(Object.keys(pkg.dependencies).sort()).toEqual([
      '@liamcottle/push-receiver',
      'better-sqlite3',
      'protobufjs',
      'ws',
    ]);
    // der Build legt das Icon neben den Hauptprozess
    expect(read('apps/desktop/electron.vite.config.ts')).toContain("'build/icon-256.png'");
    const index = read('apps/desktop/src/main/index.ts');
    expect(index).toContain("const ICON = path.join(import.meta.dirname, 'icon.png')");
    expect(index.match(/^ {4}icon: windowIcon\(\),$/gm)?.length).toBe(2);
    expect(index).toContain("const windowIcon = () => (process.platform === 'linux' ? ICON : undefined);");
    expect(index.match(/new BrowserWindow\(/g)?.length).toBe(2);
    expect(index).toContain('silent: n.silent, icon: ICON }');
  });
});
