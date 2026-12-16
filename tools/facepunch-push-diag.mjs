#!/usr/bin/env node
// Diagnose der Push-Registrierung bei Facepunch: macht genau einen Versuch wie die App und zeigt
// Statuscode, Kopfzeilen und Antworttext (die App loggt nur den Statuscode).
//
//   pnpm build
//   node tools/facepunch-push-diag.mjs            fragt nach der Adresse des Rücksprungs
//   node tools/facepunch-push-diag.mjs --no-register   nur Login und Verlauf, keine Registrierung
//
// Token, Push-Token, Code und SteamID erscheinen nie in der Ausgabe (durch Platzhalter ersetzt).
// Gelingt die Registrierung, meldet das Skript das Gerät sofort wieder ab. Gespeichert wird nichts.
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { registerFcm } from '../packages/core/dist/rustplus/fcm.js';
import { codeFromInput, CODE_PATTERN } from '../packages/core/dist/rustplus/ports.js';

const API = 'https://companion-rust.facepunch.com';
const ORIGIN = 'https://app.playrust.com';
const RETURN_URL = `${ORIGIN}/assets/yandex-browser-manifest.json`;
// Öffentliche Werte der Rust+-Android-App, wie in packages/core/src/rustplus/facepunch.ts
const FIREBASE = {
  apiKey: 'AIzaSyB5y2y-Tzqb4-I4Qnlsh_9naYv_TD8pCvY',
  projectId: 'rust-companion-app',
  gcmSenderId: '976529667804',
  gmsAppId: '1:976529667804:android:d6f1ddeb4403b338fea619',
  androidPackageName: 'com.facepunch.rust.companion',
  androidPackageCert: 'E28D05345FB78A7A1A63D70F4A302DBF426CA5AD',
};
const EXPO_PROJECT_ID = '49451aca-a822-41e6-ad59-955718d0ff9c';
const SHOWN_HEADERS = ['date', 'content-type', 'retry-after', 'cf-ray', 'cf-mitigated', 'server', 'x-ratelimit-remaining'];

const secrets = new Map();
function hide(value, label) {
  if (typeof value === 'string' && value.length >= 6) secrets.set(value, `<${label}>`);
}
function scrub(text) {
  let out = String(text);
  for (const [value, label] of secrets) out = out.split(value).join(label);
  out = out.replace(/7656119\d{10}/g, '<steamid>');
  return out.length > 2000 ? `${out.slice(0, 2000)} … (${out.length} Zeichen)` : out;
}

async function call(title, url, body, method = 'POST', extra = {}) {
  console.log(`\n== ${title}`);
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: { 'content-type': 'application/json', origin: ORIGIN, ...extra },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    console.log(`   keine Antwort: ${e instanceof Error ? e.message : String(e)}`);
    return { status: 0, text: '', json: null };
  }
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // kein JSON, der Text wird unten gezeigt
  }
  console.log(`   HTTP ${res.status} ${res.statusText}`);
  for (const name of SHOWN_HEADERS) {
    const value = res.headers.get(name);
    if (value) console.log(`   ${name}: ${scrub(value)}`);
  }
  return { status: res.status, ok: res.ok, text, json };
}

function showBody(r) {
  console.log(`   Antworttext: ${r.text ? scrub(r.text) : '(leer)'}`);
}

const noRegister = process.argv.includes('--no-register');
console.log('Diagnose der Rust+-Push-Registrierung bei Facepunch');
console.log('\n1. Diese Adresse im Browser öffnen und mit Steam anmelden:');
console.log(`   ${API}/login-direct?${new URLSearchParams({ returnUrl: RETURN_URL })}`);
console.log('2. Danach die ganze Adresse aus der Adresszeile kopieren (sie enthält "code=") und hier einfügen.');
console.log('   Der Code gilt nur kurz und nur einmal.');
const rl = createInterface({ input: process.stdin, output: process.stdout });
const input = await rl.question('\nAdresse oder Code: ');
rl.close();
const code = codeFromInput(input);
if (!CODE_PATTERN.test(code)) {
  console.log('Das ist kein gültiger Code. Nichts gesendet.');
  process.exit(2);
}
hide(code, 'code');

const login = await call('Login einlösen (login/exchange)', `${API}/login/exchange`, { code });
const token = String(login.json?.token ?? login.json?.Token ?? '');
hide(token, 'token');
for (const part of token.split('.')) hide(part, 'token-teil');
if (!login.ok || !token) {
  showBody(login);
  console.log('\nKein Token erhalten. Ende, keine Registrierung versucht.');
  process.exit(1);
}
console.log('   Token erhalten (nicht gezeigt).');
try {
  const payload = JSON.parse(Buffer.from(token.split('.')[0], 'base64').toString('utf8'));
  const exp = Number(payload.exp);
  const known = new Set(['steamid', 'exp', 'iss', 'version']);
  console.log(`   Felder im Token: ${Object.keys(payload).join(', ')}`);
  if (Number.isFinite(exp)) console.log(`   läuft ab: ${new Date(exp * 1000).toISOString()}`);
  for (const [key, value] of Object.entries(payload)) {
    if (!known.has(key.toLowerCase())) console.log(`   ${key}: ${scrub(JSON.stringify(value))}`);
  }
} catch {
  console.log('   Token-Inhalt nicht lesbar.');
}

const history = await call('Verlauf lesen (api/history/read)', `${API}/api/history/read`, { AuthToken: token });
if (history.ok) console.log(`   ${Array.isArray(history.json) ? `${history.json.length} Einträge` : 'Antwort ist keine Liste'}`);
else showBody(history);

if (noRegister) {
  console.log('\n--no-register: keine Registrierung versucht.');
  process.exit(0);
}

console.log('\n== Gerät bei Google anlegen (FCM)');
let fcm;
try {
  fcm = await registerFcm(FIREBASE, AbortSignal.timeout(60_000));
  hide(fcm.fcm.token, 'fcm-token');
  hide(fcm.gcm.securityToken, 'fcm-geheimnis');
  hide(fcm.gcm.androidId, 'android-id');
  console.log('   ok');
} catch (e) {
  console.log(`   fehlgeschlagen: ${scrub(e instanceof Error ? e.message : String(e))}`);
  process.exit(1);
}

const expo = await call('Expo-Push-Token holen', 'https://exp.host/--/api/v2/push/getExpoPushToken', {
  type: 'fcm',
  deviceId: randomUUID(),
  development: false,
  appId: FIREBASE.androidPackageName,
  deviceToken: fcm.fcm.token,
  projectId: EXPO_PROJECT_ID,
});
const expoPushToken = expo.json?.data?.expoPushToken;
hide(expoPushToken, 'expo-token');
if (!expoPushToken) {
  showBody(expo);
  console.log('\nKein Expo-Token. Ende, bei Facepunch nichts registriert.');
  process.exit(1);
}
console.log('   Token erhalten (nicht gezeigt).');

const deviceId = randomUUID();
const reg = await call('Bei Facepunch registrieren (api/push/register)', `${API}/api/push/register`, {
  AuthToken: token,
  DeviceId: deviceId,
  PushKind: 3,
  PushToken: expoPushToken,
});
showBody(reg);

if (reg.ok) {
  const un = await call(
    'Wieder abmelden (api/push/unregister)',
    `${API}/api/push/unregister`,
    { AuthToken: token, DeviceId: deviceId },
    'DELETE',
    { accept: 'application/json' },
  );
  if (!un.ok) showBody(un);
  console.log('\nErgebnis: Die Registrierung klappt wieder. Du kannst in der App neu koppeln.');
} else {
  console.log(`\nErgebnis: Facepunch lehnt die Registrierung mit HTTP ${reg.status} ab. Der Antworttext oben nennt, wenn überhaupt, den Grund.`);
}
