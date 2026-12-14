#!/usr/bin/env node
// Prüft ein signiertes Update der Desktop-App (RCP-0062) mit dem öffentlichen Schlüssel, der in der App eingebaut ist.
// Aufruf: `node scripts/verify-update.mjs <manifest> <signatur> [<zip>]`
// Den Schlüssel liest das Skript aus `apps/desktop/src/main/updater.ts` (`UPDATE_PUBLIC_KEY`; Tests:
// `RC_UPDATE_APP_SOURCE=<datei>`). Geprüft wie in der App: Signatur über die exakten Bytes, feste Form des Manifests,
// Dateiname; mit ZIP zusätzlich Name, Größe und SHA-256. Der Release-Workflow ruft es nach dem Signieren auf, damit
// kein Update veröffentlicht wird, das jede App ablehnt. Exit 0: gültig; 1: ungültig; 2: Aufruf oder Quelle unbrauchbar.
import { createHash, createPublicKey, verify } from 'node:crypto';
import { createReadStream, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const KEY_PATTERN = /export const UPDATE_PUBLIC_KEY = '([A-Za-z0-9_-]{43})';/;
const KEYS = ['file', 'sha256', 'size', 'v', 'version'];

/** Öffentlicher Schlüssel aus der Quelldatei der App */
export function appPublicKey(source = path.join(root, 'apps/desktop/src/main/updater.ts')) {
  const m = KEY_PATTERN.exec(readFileSync(source, 'utf8'));
  if (!m) throw new Error('UPDATE_PUBLIC_KEY nicht gefunden.');
  return m[1];
}

async function sha256File(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

/** Prüft Manifest, Signatur und (optional) ZIP; wirft mit fester Meldung, liefert sonst das Manifest */
export async function verifyUpdate(manifestBytes, signatureText, publicX, zip) {
  const text = signatureText.trim();
  if (!/^[A-Za-z0-9+/]{86}==$/.test(text)) throw new Error('Signatur hat nicht die erwartete Form.');
  const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: publicX }, format: 'jwk' });
  if (!verify(null, manifestBytes, key, Buffer.from(text, 'base64'))) {
    throw new Error('Signatur passt nicht zum öffentlichen Schlüssel der App.');
  }
  const m = JSON.parse(manifestBytes.toString('utf8'));
  if (
    !m ||
    typeof m !== 'object' ||
    Object.keys(m).sort().join(',') !== KEYS.join(',') ||
    m.v !== 1 ||
    typeof m.version !== 'string' ||
    !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(m.version) ||
    m.file !== `rust-companion-desktop-${m.version}-win-x64.zip` ||
    !Number.isSafeInteger(m.size) ||
    m.size <= 0 ||
    m.size > 400 * 1024 * 1024 ||
    typeof m.sha256 !== 'string' ||
    !/^[0-9a-f]{64}$/.test(m.sha256)
  ) {
    throw new Error('Manifest hat nicht die erwartete Form.');
  }
  if (zip) {
    if (path.basename(zip) !== m.file) throw new Error('ZIP-Name passt nicht zum Manifest.');
    if (statSync(zip).size !== m.size) throw new Error('ZIP-Größe passt nicht zum Manifest.');
    if ((await sha256File(zip)) !== m.sha256) throw new Error('SHA-256 des ZIP passt nicht zum Manifest.');
  }
  return m;
}

if (process.argv[1]?.endsWith('verify-update.mjs')) {
  const [manifest, signature, zip] = process.argv.slice(2);
  if (!manifest || !signature) {
    process.stderr.write('Aufruf: node scripts/verify-update.mjs <manifest> <signatur> [<zip>]\n');
    process.exit(2);
  }
  let publicX;
  try {
    publicX = appPublicKey(process.env.RC_UPDATE_APP_SOURCE || undefined);
  } catch (e) {
    process.stderr.write(`${e instanceof Error ? e.message : 'Quelle unbrauchbar.'}\n`);
    process.exit(2);
  }
  try {
    const m = await verifyUpdate(readFileSync(manifest), readFileSync(signature, 'utf8'), publicX, zip);
    process.stdout.write(`ok: ${m.file} (${m.version}), public key ${publicX}\n`);
  } catch (e) {
    process.stderr.write(`Update ungültig: ${e instanceof Error ? e.message : 'Fehler'}\n`);
    process.exit(1);
  }
}
