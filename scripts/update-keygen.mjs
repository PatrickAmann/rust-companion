#!/usr/bin/env node
// Erzeugt das Schlüsselpaar für signierte Updates der Desktop-App (RCP-0062).
// Aufruf: `node scripts/update-keygen.mjs <datei-für-den-privaten-schlüssel>`
// Schreibt den privaten Schlüssel als PEM (PKCS#8) mit Modus 0600 in die Datei und weigert sich, eine vorhandene Datei
// zu überschreiben. Ausgegeben wird nur der öffentliche Schlüssel (JWK-`x`, base64url), der in
// `apps/desktop/src/main/updater.ts` als `UPDATE_PUBLIC_KEY` steht. Der private Schlüssel gehört nie ins Repo; im
// Release-Workflow steht er als Secret `RC_UPDATE_SIGNING_KEY`.
import { generateKeyPairSync } from 'node:crypto';
import { closeSync, openSync, writeSync } from 'node:fs';
import path from 'node:path';

export function generate() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return {
    pem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    publicX: /** @type {string} */ (publicKey.export({ format: 'jwk' }).x),
  };
}

/** Schreibt den privaten Schlüssel nur in eine neue Datei (`wx`, 0600); wirft, wenn es sie schon gibt */
export function writeKey(file, pem) {
  const fd = openSync(file, 'wx', 0o600);
  try {
    writeSync(fd, pem);
  } finally {
    closeSync(fd);
  }
}

if (process.argv[1]?.endsWith('update-keygen.mjs')) {
  const target = process.argv[2];
  if (!target) {
    process.stderr.write('Aufruf: node scripts/update-keygen.mjs <datei-für-den-privaten-schlüssel>\n');
    process.exit(2);
  }
  const { pem, publicX } = generate();
  try {
    writeKey(path.resolve(target), pem);
  } catch (e) {
    const code = e && typeof e === 'object' && 'code' in e ? e.code : 'Fehler';
    process.stderr.write(
      code === 'EEXIST'
        ? 'Die Datei gibt es schon; sie wird nicht überschrieben.\n'
        : `Schreiben fehlgeschlagen (${String(code)}).\n`,
    );
    process.exit(1);
  }
  process.stdout.write(`${publicX}\n`);
}
