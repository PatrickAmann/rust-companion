// Read the notification history Facepunch keeps per account (used by app.playrust.com instead of pushes).
//   pnpm history
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dataDir, load } from './store.js';

const state = load();
if (!state.auth) throw new Error('Erst pnpm auth ausführen.');
const res = await fetch('https://companion-rust.facepunch.com/api/history/read', {
  method: 'POST',
  headers: { 'content-type': 'application/json', origin: 'https://app.playrust.com' },
  body: JSON.stringify({ AuthToken: state.auth.token }),
});
const text = await res.text();
console.log(`HTTP ${res.status}, ${text.length} Bytes`);
writeFileSync(join(dataDir, 'history.json'), text, { mode: 0o600 });
try {
  const entries = JSON.parse(text) as any[];
  for (const e of (Array.isArray(entries) ? entries : [entries]).slice(0, 15)) {
    const red = JSON.stringify(e, (k, v) => (/token/i.test(k) ? '<…>' : v));
    console.log(red.slice(0, 600));
  }
} catch {
  console.log(text.slice(0, 500));
}
