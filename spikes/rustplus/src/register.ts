// Step 2: register our own push receiver with Google (as the Rust+ Android app), get an Expo token and
// register it with Facepunch using the Rust+ token. Afterwards Facepunch sends us the same pushes as the app.
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { load, mask, save } from './store.js';

const require = createRequire(import.meta.url);
const AndroidFCM = require('@liamcottle/push-receiver/src/android/fcm') as {
  register(...args: string[]): Promise<{ gcm: { androidId: string; securityToken: string }; fcm: { token: string } }>;
};

// Public Firebase configuration of the Rust+ Android app (same values as rustplus.js).
const FIREBASE = {
  apiKey: 'AIzaSyB5y2y-Tzqb4-I4Qnlsh_9naYv_TD8pCvY',
  projectId: 'rust-companion-app',
  gcmSenderId: '976529667804',
  gmsAppId: '1:976529667804:android:d6f1ddeb4403b338fea619',
  androidPackageName: 'com.facepunch.rust.companion',
  androidPackageCert: 'E28D05345FB78A7A1A63D70F4A302DBF426CA5AD',
};
const EXPO_PROJECT_ID = '49451aca-a822-41e6-ad59-955718d0ff9c';

async function postJson(url: string, body: unknown): Promise<unknown> {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const text = await res.text();
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

const state = load();

if (!state.fcm || process.argv.includes('--new')) {
  console.log('FCM-Registrierung bei Google …');
  const creds = await AndroidFCM.register(
    FIREBASE.apiKey,
    FIREBASE.projectId,
    FIREBASE.gcmSenderId,
    FIREBASE.gmsAppId,
    FIREBASE.androidPackageName,
    FIREBASE.androidPackageCert,
  );
  console.log('Expo-Push-Token holen …');
  const expo = (await postJson('https://exp.host/--/api/v2/push/getExpoPushToken', {
    type: 'fcm',
    deviceId: randomUUID(),
    development: false,
    appId: FIREBASE.androidPackageName,
    deviceToken: creds.fcm.token,
    projectId: EXPO_PROJECT_ID,
  })) as { data: { expoPushToken: string } };
  state.fcm = {
    androidId: String(creds.gcm.androidId),
    securityToken: String(creds.gcm.securityToken),
    fcmToken: creds.fcm.token,
    expoPushToken: expo.data.expoPushToken,
  };
  save(state);
}

console.log(`Push-Empfänger bereit: Android-ID ${mask(state.fcm.androidId)}, Expo-Token ${mask(state.fcm.expoPushToken)}`);
if (!state.auth) {
  console.log('Noch kein Rust+-Token: pnpm auth, danach pnpm register erneut.');
  process.exit(0); // push-receiver keeps sockets open
}
console.log('Bei Facepunch registrieren …');
await postJson('https://companion-rust.facepunch.com/api/push/register', {
  AuthToken: state.auth.token,
  DeviceId: 'rust-companion-spike',
  PushKind: 3,
  PushToken: state.fcm.expoPushToken,
});
state.fcm.registeredAt = new Date().toISOString();
save(state);
console.log(`Registriert. Android-ID ${mask(state.fcm.androidId)}, Expo-Token ${mask(state.fcm.expoPushToken)}`);
console.log('Weiter mit: pnpm listen (und dann im Spiel ESC → Rust+ → Pair with server)');
process.exit(0); // push-receiver keeps sockets open
