import { cpSync } from 'node:fs';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';
import type { Plugin } from 'vite';

// Nur Dev-Server: React Fast Refresh fügt ein Inline-Skript ein, das die strenge CSP in index.html blockt.
const devCsp = (): Plugin => ({
  name: 'rc-dev-csp',
  apply: 'serve',
  transformIndexHtml: (html) => html.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'"),
});

// Migrationen und Protobuf-Datei des Kerns liegen neben dem gebündelten Hauptprozess (out/main/drizzle, out/main/proto),
// ebenso das App-Icon für Fenster (Linux) und Benachrichtigungen (out/main/icon.png, RCP-0039).
const coreFiles = (): Plugin => ({
  name: 'rc-core-files',
  closeBundle() {
    for (const dir of ['drizzle', 'proto']) {
      cpSync(
        path.resolve(import.meta.dirname, '../../packages/core', dir),
        path.resolve(import.meta.dirname, 'out/main', dir),
        { recursive: true },
      );
    }
    cpSync(
      path.resolve(import.meta.dirname, 'build/icon-256.png'),
      path.resolve(import.meta.dirname, 'out/main/icon.png'),
    );
  },
});

// Hauptprozess und Preload sind gebündelt (Kern und drizzle-orm eingeschlossen). Extern bleiben electron und,
// als echte Abhängigkeiten des Pakets, was zur Laufzeit geladen wird: better-sqlite3 (natives Modul, .node außerhalb
// des asar), @liamcottle/push-receiver (per createRequire, bringt eigene .proto-Dateien mit), protobufjs und ws.
const RUNTIME = ['better-sqlite3', '@liamcottle/push-receiver', 'protobufjs', 'ws'];
export default defineConfig({
  main: {
    plugins: [coreFiles()],
    build: {
      externalizeDeps: false,
      rollupOptions: {
        input: { index: 'src/main/index.ts' },
        external: RUNTIME.flatMap((name) => [name, new RegExp(`^${name}/`)]),
      },
    },
  },
  preload: {
    build: {
      externalizeDeps: false,
      rollupOptions: {
        input: { index: 'src/preload/index.ts' },
        // Preload-Skripte in der Sandbox müssen CommonJS sein
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  renderer: {
    root: 'src/renderer',
    plugins: [react(), devCsp()],
    build: { rollupOptions: { input: 'src/renderer/index.html' } },
  },
});
