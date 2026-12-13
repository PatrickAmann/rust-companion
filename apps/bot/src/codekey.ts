// Schlüssel und Verschlüsselung der geteilten Türcodes (RCP-0055, Companion-Server).
//
// Codes stehen in der Datenbank nur verschlüsselt (AES-256-GCM, je Code ein eigener Zufalls-Nonce, die zusätzlichen
// Daten binden den Geheimtext an Code-ID und Basis-ID: ein umkopierter Geheimtext lässt sich nicht öffnen). Der
// Schlüssel (32 Byte) liegt in einer eigenen Datei, `codes.key` im Datenordner oder an `RC_API_CODE_KEY_FILE`, nie in
// der Datenbank, nie im Log. Das schützt, wenn die Datenbank allein abfließt, nicht gegen den Betreiber und nicht, wenn
// der ganze Datenordner abfließt.
//
// Fehlt die Datei, obwohl schon Codes gespeichert sind, legt der Server **keinen** neuen Schlüssel an (die alten Codes
// wären sonst stillschweigend wertlos): Codes sind dann nicht lesbar, bis die Datei zurück ist. Eine Datei mit falscher
// Länge wird nie überschrieben.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';

const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

export type CodeKey =
  | { ok: true; key: Buffer; created: boolean }
  /** `missing`: Datei fehlt bei gespeicherten Codes; `invalid`: falsche Länge; `unreadable`: anderer Dateifehler */
  | { ok: false; reason: 'missing' | 'invalid' | 'unreadable'; code?: string };

/**
 * Lädt den Schlüssel aus `file`; fehlt die Datei und gibt es noch keine Codes (`codesExist` falsch), wird sie mit 32
 * Zufallsbytes angelegt (0600). Wirft nie: Fehler kommen als Ergebnis zurück, der Dienst läuft ohne Codes weiter.
 */
export function loadCodeKey(file: string, codesExist: boolean): CodeKey {
  const code = (e: unknown) => {
    const c = (e as { code?: unknown }).code;
    return typeof c === 'string' ? c : 'Fehler';
  };
  let created = false;
  try {
    chmodSync(file, 0o600);
  } catch (e) {
    if (code(e) !== 'ENOENT') return { ok: false, reason: 'unreadable', code: code(e) };
    if (codesExist) return { ok: false, reason: 'missing' };
    try {
      writeFileSync(file, randomBytes(KEY_BYTES), { mode: 0o600, flag: 'wx' });
      created = true;
    } catch (w) {
      if (code(w) !== 'EEXIST') return { ok: false, reason: 'unreadable', code: code(w) };
    }
  }
  let key: Buffer;
  try {
    key = readFileSync(file);
  } catch (e) {
    return { ok: false, reason: 'unreadable', code: code(e) };
  }
  if (key.length !== KEY_BYTES) {
    key.fill(0);
    return { ok: false, reason: 'invalid' };
  }
  return { ok: true, key, created };
}

/** Zusätzliche Daten: der Geheimtext gilt nur für genau diesen Code an genau dieser Basis */
const aad = (codeId: number, baseId: number) => Buffer.from(`rust-companion/base-code/v1:${codeId}:${baseId}`, 'utf8');

/** Verschlüsselt einen Code: Nonce | Prüfwert | Geheimtext. Der Klartext-Puffer wird danach genullt. */
export function sealCode(key: Buffer, codeId: number, baseId: number, code: string): Buffer {
  const plain = Buffer.from(code, 'utf8');
  try {
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(aad(codeId, baseId));
    const body = Buffer.concat([cipher.update(plain), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), body]);
  } finally {
    plain.fill(0);
  }
}

/** Entschlüsselt einen Code; `undefined`, wenn Schlüssel, Code-ID oder Basis-ID nicht passen oder die Daten kaputt sind */
export function openCode(key: Buffer, codeId: number, baseId: number, secret: Buffer): string | undefined {
  if (secret.length <= NONCE_BYTES + TAG_BYTES) return undefined;
  let plain: Buffer | undefined;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, secret.subarray(0, NONCE_BYTES));
    decipher.setAAD(aad(codeId, baseId));
    decipher.setAuthTag(secret.subarray(NONCE_BYTES, NONCE_BYTES + TAG_BYTES));
    plain = Buffer.concat([decipher.update(secret.subarray(NONCE_BYTES + TAG_BYTES)), decipher.final()]);
    return plain.toString('utf8');
  } catch {
    return undefined;
  } finally {
    plain?.fill(0);
  }
}
