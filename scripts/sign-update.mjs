#!/usr/bin/env node
// Signiert ein Update der Desktop-App (RCP-0062): baut für das ZIP ein Manifest und eine abgetrennte Signatur.
// Aufruf: `node scripts/sign-update.mjs <zip> [<ausgabeordner>]` (Standard: Ordner des ZIP)
// Privater Schlüssel (PEM, Ed25519) aus `RC_UPDATE_SIGNING_KEY` oder aus der Datei `RC_UPDATE_SIGNING_KEY_FILE`.
// Ergebnis: `rust-companion-desktop-<version>-update.json` (Manifest, genau diese Bytes sind signiert) und
// `rust-companion-desktop-<version>-update.json.sig` (Signatur, base64, eine Zeile). Ohne Schlüssel: Exit 2.
// `RC_UPDATE_EXPECT_PUBLIC_KEY=<x>`: bricht ohne zu schreiben ab (Exit 1), wenn der Schlüssel nicht zu diesem
// öffentlichen Schlüssel gehört (der Release-Workflow übergibt den der App).
import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { createReadStream, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** Muster des ZIP-Namens; daraus nimmt das Skript die Version (wie die App, `updater.ts`) */
export const ZIP_PATTERN = /^rust-companion-desktop-(\d{1,6}\.\d{1,6}\.\d{1,6})-win-x64\.zip$/;

/** Manifest in fester Form und Reihenfolge; die App prüft genau diese Bytes */
export function manifestBytes(m) {
  return Buffer.from(
    JSON.stringify({ v: 1, version: m.version, file: m.file, size: m.size, sha256: m.sha256 }),
    'utf8',
  );
}

export function manifestName(version) {
  return `rust-companion-desktop-${version}-update.json`;
}

async function sha256File(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

/** Lädt den privaten Schlüssel aus der Umgebung; wirft mit fester Meldung, nie mit dem Inhalt */
export function loadSigningKey(env) {
  let pem = env.RC_UPDATE_SIGNING_KEY?.trim();
  if (!pem && env.RC_UPDATE_SIGNING_KEY_FILE) pem = readFileSync(env.RC_UPDATE_SIGNING_KEY_FILE, 'utf8');
  if (!pem) throw new Error('Kein Signierschlüssel: RC_UPDATE_SIGNING_KEY oder RC_UPDATE_SIGNING_KEY_FILE setzen.');
  let key;
  try {
    key = createPrivateKey(pem);
  } catch {
    throw new Error('Der Signierschlüssel ist kein lesbarer privater Schlüssel (PEM).');
  }
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Der Signierschlüssel ist kein Ed25519-Schlüssel.');
  return key;
}

/** Baut Manifest und Signatur für `zip` und schreibt beide nach `outDir`; liefert die Pfade und den öffentlichen Schlüssel */
export async function signUpdate(zip, outDir, key, expectPublic) {
  const file = path.basename(zip);
  const m = ZIP_PATTERN.exec(file);
  if (!m) throw new Error(`Unerwarteter Dateiname: ${file}`);
  const version = m[1];
  const size = statSync(zip).size;
  const bytes = manifestBytes({ version, file, size, sha256: await sha256File(zip) });
  const signature = sign(null, bytes, key);
  const publicKey = createPublicKey(key);
  const publicX = /** @type {string} */ (publicKey.export({ format: 'jwk' }).x);
  if (expectPublic && expectPublic !== publicX) {
    throw new Error('Der Signierschlüssel gehört nicht zum öffentlichen Schlüssel der App.');
  }
  if (!verify(null, bytes, publicKey, signature)) throw new Error('Signatur ließ sich nicht prüfen.');
  const manifestPath = path.join(outDir, manifestName(version));
  const signaturePath = `${manifestPath}.sig`;
  writeFileSync(manifestPath, bytes);
  writeFileSync(signaturePath, `${signature.toString('base64')}\n`);
  return { manifestPath, signaturePath, publicX };
}

if (process.argv[1]?.endsWith('sign-update.mjs')) {
  const zip = process.argv[2];
  if (!zip) {
    process.stderr.write('Aufruf: node scripts/sign-update.mjs <zip> [<ausgabeordner>]\n');
    process.exit(2);
  }
  let key;
  try {
    key = loadSigningKey(process.env);
  } catch (e) {
    process.stderr.write(`${e instanceof Error ? e.message : 'Kein Signierschlüssel.'}\n`);
    process.exit(2);
  }
  try {
    const out = await signUpdate(
      path.resolve(zip),
      path.resolve(process.argv[3] ?? path.dirname(zip)),
      key,
      process.env.RC_UPDATE_EXPECT_PUBLIC_KEY?.trim() || undefined,
    );
    process.stdout.write(`${out.manifestPath}\n${out.signaturePath}\npublic key: ${out.publicX}\n`);
  } catch (e) {
    process.stderr.write(`${e instanceof Error ? e.message : 'Signieren fehlgeschlagen.'}\n`);
    process.exit(1);
  }
}
