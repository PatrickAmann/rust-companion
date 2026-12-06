// Step 1: Rust+ login without browser extension.
//   pnpm auth                  → prints the login URL
//   pnpm auth '<URL or code>'  → exchanges the one-time code for the Rust+ token
//
// Facepunch's login (`/login-direct`) only redirects back to app.playrust.com, but to any path there.
// We send it to a static file of the web app, so the web app itself does not consume the code first.
import { load, mask, parseAuthToken, save } from './store.js';

const API = 'https://companion-rust.facepunch.com';
const RETURN_URL = 'https://app.playrust.com/assets/yandex-browser-manifest.json';

function codeFrom(input: string): string {
  const trimmed = input.trim();
  const hash = trimmed.includes('#') ? trimmed.slice(trimmed.indexOf('#') + 1) : '';
  const fromHash = new URLSearchParams(hash).get('code');
  if (fromHash) return fromHash;
  try {
    const fromQuery = new URL(trimmed).searchParams.get('code');
    if (fromQuery) return fromQuery;
  } catch {
    // not a URL, treat as raw code
  }
  return trimmed;
}

async function exchange(code: string): Promise<{ steamId: string; token: string }> {
  const res = await fetch(`${API}/login/exchange`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://app.playrust.com' },
    body: JSON.stringify({ code }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`login/exchange: HTTP ${res.status} ${text.slice(0, 300)}`);
  const data = JSON.parse(text) as Record<string, unknown>;
  const token = String(data.token ?? data.Token ?? '');
  const steamId = String(data.steamId ?? data.SteamId ?? '');
  if (!token) throw new Error(`login/exchange: no token in response (keys: ${Object.keys(data).join(', ')})`);
  return { steamId, token };
}

const arg = process.argv[2];
if (!arg) {
  const url = `${API}/login-direct?${new URLSearchParams({ returnUrl: RETURN_URL })}`;
  console.log('1. Diese Adresse im Browser öffnen und mit Steam anmelden:\n');
  console.log(`   ${url}\n`);
  console.log('2. Danach landest du auf app.playrust.com (eine JSON-Datei). Die komplette Adresse aus der');
  console.log("   Adresszeile kopieren (enthält #code=…) und sofort ausführen: pnpm auth '<Adresse>'");
} else {
  const { steamId, token } = await exchange(codeFrom(arg));
  const parsed = parseAuthToken(token);
  const state = load();
  state.auth = {
    steamId: steamId || parsed.steamId || '',
    token,
    expiresAt: parsed.expiresAt,
    receivedAt: new Date().toISOString(),
  };
  save(state);
  const exp = parsed.expiresAt ? new Date(parsed.expiresAt * 1000).toISOString() : 'unbekannt';
  console.log(`Token gespeichert: SteamID ${state.auth.steamId}, Token ${mask(token)}, gültig bis ${exp}`);
}
