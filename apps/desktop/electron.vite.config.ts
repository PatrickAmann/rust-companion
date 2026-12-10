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

// Die Migrationen des Kerns liegen neben dem gebündelten Hauptprozess (out/main/drizzle).
const migrations = (): Plugin => ({
  name: 'rc-migrations',
  closeBundle() {
    cpSync(
      path.resolve(import.meta.dirname, '../../packages/core/drizzle'),
      path.resolve(import.meta.dirname, 'out/main/drizzle'),
      {
        recursive: true,
      },
    );
  },
});

// Hauptprozess und Preload sind vollständig gebündelt (Kern und drizzle-orm eingeschlossen). Extern bleiben nur
// electron und das native Modul better-sqlite3 (echte Abhängigkeit, die .node-Datei liegt außerhalb des asar).
export default defineConfig({
  main: {
    plugins: [migrations()],
    build: {
      externalizeDeps: false,
      rollupOptions: { input: { index: 'src/main/index.ts' }, external: ['better-sqlite3'] },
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
