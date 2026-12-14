// RCP-0059, App-Seite: Abschnitt „Piscord“ (`companion-setup.ts`: Schalter, Bot-Code, Automatik) mit dem unechten
// Server des Probe-Modus, ältere Server ohne die Felder, Brücke nur im Hauptfenster; dazu das echte `companionApi`
// gegen den echten Companion-Server (`api.ts` mit `piscord-switch.ts`) hinter einem mitschreibenden Proxy: der
// Bot-Code geht genau einmal im Rumpf hinaus, nie in einer Adresse, und kommt in keiner Antwort zurück.
// RCP-0061: kein Geräte-Token von Hand mehr; die Modul-Tests melden sich per Steam am unechten Server an; der Schritt
// „Piscord“ des Assistenten gilt für Betreiber (`onboardingSteps(true)`).
import { readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createPiscordSwitch, type InnerChat } from '../apps/bot/src/piscord-switch.js';
import { registerBridge, type BridgeDeps } from '../apps/desktop/src/main/bridge.js';
import { companionApi, type CompanionApi } from '../apps/desktop/src/main/companion-api.js';
import { createCompanionSetup } from '../apps/desktop/src/main/companion-setup.js';
import { createCompanion } from '../apps/desktop/src/main/companion.js';
import { createFakeCompanion, FAKE_COMPANION } from '../apps/desktop/src/main/fake.js';
import { createStore } from '../apps/desktop/src/main/settings.js';
import { CHANNELS } from '../apps/desktop/src/shared/api.js';
import { onboardingSteps, ONBOARDING_STEP_LABEL } from '../apps/desktop/src/shared/onboarding.js';
import { openDb } from '../packages/core/src/db/index.js';
import { rustState } from '../packages/core/src/db/schema.js';
import { harness, T0 } from './helpers/companion-login.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const WRONG = 'probe-falscher-code-2026';

function setup(o: { wrap?: (api: CompanionApi) => CompanionApi } = {}) {
  const time = { t: T0 };
  const db = openDb(':memory:');
  const logs: string[] = [];
  const server = createFakeCompanion(() => time.t);
  const sent: unknown[][] = [];
  const api = (address: string, token: string): CompanionApi => {
    const inner = server.api(address, token);
    const counted: CompanionApi = {
      ...inner,
      setupPiscord: (enabled, code) => {
        sent.push([enabled, code]);
        return inner.setupPiscord!(enabled, code);
      },
    };
    return o.wrap ? o.wrap(counted) : counted;
  };
  const log = (area: string, text: string) => logs.push(`${area}: ${text}`);
  const companion = createCompanion({
    db,
    store: createStore(db),
    now: () => time.t,
    log,
    api,
    active: () => undefined,
    onEvent: () => {},
    onChange: () => {},
    login: server.login,
  });
  /** Anmeldung per Steam am unechten Server (gestelltes Fenster) */
  const signIn = () => companion.login(FAKE_COMPANION.address, 'PC');
  const mod = createCompanionSetup({
    access: () => companion.setupAccess(),
    configured: () => companion.configured(),
    window: async () => null,
    now: () => time.t,
    log,
    onChange: () => {},
  });
  return { time, db, logs, server, companion, signIn, setup: mod, sent };
}

/** Nichts vom Bot-Code in Log, Datenbank und Stand */
function clean(s: ReturnType<typeof setup>, codes: string[]) {
  const rows = JSON.stringify(s.db.select().from(rustState).all());
  const text = s.logs.join('\n') + rows + JSON.stringify(s.setup.state());
  for (const c of codes) expect(text, c).not.toContain(c);
}

describe('RCP-0059: Abschnitt „Piscord“ in der App (unechter Server)', () => {
  it('[AK App] Stand: Schalter, Identität, Verbindung, Automatik; Haupt-Account nur bei mehreren Accounts', async () => {
    const s = setup();
    expect((await s.signIn()).ok).toBe(true);
    await s.setup.refresh();
    const st = s.setup.state();
    expect(st.role).toBe('operator');
    expect(st.piscordLink).toMatchObject({
      available: true,
      enabled: true,
      identity: true,
      status: 'connected',
      error: null,
      redeeming: false,
    });
    expect(st.autoServer).toMatchObject({
      enabled: true,
      hint: null,
      last: { server: expect.stringContaining('Probe') },
    });
    // die Oberfläche blendet den Haupt-Account bei einem Account aus (Regel in `SettingsView.tsx`)
    expect(st.accounts).toHaveLength(1);
    const src = readFileSync(path.join(root, 'apps/desktop/src/renderer/views/SettingsView.tsx'), 'utf8');
    expect(src).toContain('const showMain = !withPiscord || state.accounts.length > 1;');
  });

  it('[AK Code] falscher Code: klarer Text, nichts gespeichert; richtiger Code: verbunden; nie in Log, Datenbank, Stand', async () => {
    const s = setup();
    expect((await s.signIn()).ok).toBe(true);
    s.server.mode('piscordNoIdentity');
    await s.setup.refresh();
    expect(s.setup.state().piscordLink).toMatchObject({ status: 'needs_code', identity: false });
    // eine andere Form geht nicht hinaus
    expect(await s.setup.setPiscord(true, 'kurz')).toMatchObject({ ok: false });
    expect(await s.setup.setPiscord(false, FAKE_COMPANION.botCode)).toMatchObject({ ok: false });
    expect(s.sent).toEqual([]);
    const bad = await s.setup.setPiscord(true, WRONG);
    expect(bad).toEqual({
      ok: false,
      text: expect.stringContaining('Piscord hat den Bot-Code abgelehnt'),
    });
    const good = await s.setup.setPiscord(true, ` ${FAKE_COMPANION.botCode} `);
    expect(good).toEqual({ ok: true, text: 'Bot-Code eingelöst: der Bot ist jetzt mit Piscord verbunden.' });
    // genau einmal je Versuch, ohne Leerraum
    expect(s.sent).toEqual([
      [true, WRONG],
      [true, FAKE_COMPANION.botCode],
    ]);
    expect(s.setup.state().piscordLink).toMatchObject({ status: 'connected', identity: true });
    expect(s.logs).toContain('companion: Piscord: Bot-Code eingelöst');
    expect(s.logs).toContain('companion: Piscord: Änderung fehlgeschlagen: refused (HTTP 400) bot_code_invalid');
    clean(s, [WRONG, FAKE_COMPANION.botCode]);
  });

  it('[AK Schalter] aus und an; Automatik aus und an; Hinweis der Automatik', async () => {
    const s = setup();
    expect((await s.signIn()).ok).toBe(true);
    await s.setup.refresh();
    expect(await s.setup.setPiscord(false)).toMatchObject({
      ok: true,
      text: expect.stringContaining('Piscord ist aus'),
    });
    expect(s.setup.state().piscordLink).toMatchObject({ enabled: false, status: 'off' });
    expect(s.setup.state().piscord).toBe(false);
    expect(await s.setup.setPiscord(true)).toEqual({ ok: true, text: 'Piscord ist an und verbunden.' });
    expect(await s.setup.setAuto(false)).toMatchObject({ ok: true, text: expect.stringContaining('Automatik aus') });
    expect(s.setup.state().autoServer?.enabled).toBe(false);
    s.server.mode('autoHint');
    expect(await s.setup.setAuto(true)).toMatchObject({ ok: true });
    expect(s.setup.state().autoServer?.hint).toMatchObject({ code: 'not_linked', server: 'Probe-Server 3 | Modded' });
  });

  it('[AK Ohne Adresse, ältere Server] keine Piscord-Adresse: Hinweis, Schalter abgelehnt; älterer Server: wie RCP-0057', async () => {
    const s = setup();
    expect((await s.signIn()).ok).toBe(true);
    s.server.mode('piscordUnavailable');
    await s.setup.refresh();
    expect(s.setup.state().piscordLink).toMatchObject({ available: false, enabled: false, status: 'unavailable' });
    const r = await s.setup.setPiscord(true, FAKE_COMPANION.botCode);
    expect(r).toMatchObject({ ok: false, text: expect.stringContaining('RC_PISCORD_URL') });
    s.server.mode('piscordAvailable');
    s.server.mode('piscordOld');
    await s.setup.refresh();
    const st = s.setup.state();
    expect(st).toMatchObject({ role: 'operator', piscordLink: null, autoServer: null, piscord: true });
    expect(st.accounts).toHaveLength(1);
  });

  it('[AK Brücke] nur das Hauptfenster; Eingaben geprüft; Antworten ohne Code', async () => {
    const s = setup();
    expect((await s.signIn()).ok).toBe(true);
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    let viewer: string | undefined = 'main';
    registerBridge({ handle: (channel, listener) => void handlers.set(channel, listener) }, {
      viewer: () => viewer,
      trusted: () => viewer !== undefined,
      serverSetup: s.setup,
    } as unknown as BridgeDeps);
    const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args);
    const bad = { ok: false, text: 'Ungültige Eingabe.' };
    expect(await call(CHANNELS.serverSetupPiscord, 'ja')).toEqual(bad);
    expect(await call(CHANNELS.serverSetupPiscord, true, 42)).toEqual(bad);
    expect(await call(CHANNELS.serverSetupPiscord, true, 'x'.repeat(201))).toEqual(bad);
    expect(await call(CHANNELS.serverSetupAuto, 'nein')).toEqual(bad);
    const answers = [
      await call(CHANNELS.serverSetupPiscord, true, FAKE_COMPANION.botCode),
      await call(CHANNELS.serverSetup),
      await call(CHANNELS.serverSetupAuto, false),
    ];
    expect(answers[0]).toMatchObject({ ok: true });
    expect(JSON.stringify(answers)).not.toContain(FAKE_COMPANION.botCode);
    viewer = 'minimap';
    expect(await call(CHANNELS.serverSetupPiscord, false)).toEqual({ ok: false, text: 'Nur im Hauptfenster.' });
    expect(await call(CHANNELS.serverSetupAuto, true)).toEqual({ ok: false, text: 'Nur im Hauptfenster.' });
    viewer = undefined;
    expect(() => call(CHANNELS.serverSetupPiscord, false)).toThrow('Aufruf nicht erlaubt');
    expect(s.sent).toHaveLength(1);
    expect(s.server.setupLinks().botCodes).toBe(1);
  });

  it('[AK Assistent] der Schritt heißt „Piscord“ und nutzt denselben Baustein', () => {
    expect(onboardingSteps(true)).toContain('serverSetup');
    expect(onboardingSteps(false)).not.toContain('serverSetup');
    expect(ONBOARDING_STEP_LABEL.serverSetup).toBe('Piscord');
    const wizard = readFileSync(path.join(root, 'apps/desktop/src/renderer/views/OnboardingWizard.tsx'), 'utf8');
    expect(wizard).toContain('<ServerSetup />');
    // das Feld des Bot-Codes ist unkontrolliert (kein `value`), der Wert steht nur im Feld
    const src = readFileSync(path.join(root, 'apps/desktop/src/renderer/views/SettingsView.tsx'), 'utf8');
    const field = src.slice(src.indexOf('ref={botCode}') - 200, src.indexOf('data-testid="piscord-code"'));
    expect(field).not.toMatch(/\bvalue=/);
    expect(src).toContain("if (field) field.value = '';");
  });
});

// --- echte App-Schnittstelle gegen den echten Server ---

/** Proxy auf 127.0.0.1, der jede Anfrage samt Rumpf mitschreibt */
async function recordingProxy(target: () => string) {
  const seen: { method: string; path: string; body: string; answer: string }[] = [];
  const server = http.createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (c: Buffer) => parts.push(c));
    req.on('end', () => {
      const body = Buffer.concat(parts);
      const entry = { method: req.method ?? '', path: req.url ?? '', body: body.toString('utf8'), answer: '' };
      seen.push(entry);
      const up = new URL(target());
      const forward = http.request(
        { host: up.hostname, port: up.port, method: req.method, path: req.url, headers: req.headers },
        (r) => {
          const back: Buffer[] = [];
          r.on('data', (c: Buffer) => back.push(c));
          r.on('end', () => {
            entry.answer = Buffer.concat(back).toString('utf8');
            res.writeHead(r.statusCode ?? 502, r.headers);
            res.end(Buffer.concat(back));
          });
        },
      );
      forward.on('error', () => res.writeHead(502).end());
      forward.end(body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    seen,
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

/** Piscord im Speicher: nimmt genau `code` an und schreibt die Schlüsseldatei wie das Paket */
function fakePiscord(code: string) {
  return (o: { url: string; keyFile: string; botCode?: string }): InnerChat => {
    const status: ((s: string) => void)[] = [];
    let failure: { code: string; botRemoved: boolean; message: string } | undefined;
    return {
      async connect() {
        let registered = false;
        try {
          registered = (JSON.parse(readFileSync(o.keyFile, 'utf8')) as { registered: string[] }).registered.length > 0;
        } catch {
          /* neu */
        }
        if (!registered) {
          if (o.botCode !== code) {
            const message = o.botCode ? 'Bot-Code ungültig' : 'Unbekannter Server: Bot-Code nötig';
            failure = { code: 'BOT_CODE_INVALID', botRemoved: false, message };
            for (const cb of status) cb('failed');
            throw Object.assign(new Error('Bot-Code ungültig'), { code: 'BOT_CODE_INVALID' });
          }
          writeFileSync(o.keyFile, JSON.stringify({ version: 1, registered: ['srv'] }), { mode: 0o600 });
        }
        for (const cb of status) cb('connected');
      },
      lastFailure: () => failure,
      close: async () => {},
      send: async () => 1,
      upload: async () => 'u',
      edit: async () => {},
      delete: async () => {},
      openDm: async () => 1,
      memberName: () => undefined,
      memberRole: () => undefined,
      channels: () => [],
      onChannels: () => {},
      onMessage: () => {},
      onStatus: (cb) => void status.push(cb),
    };
  };
}

describe('RCP-0059: companionApi gegen den echten Companion-Server', () => {
  const closers: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const c of closers.splice(0)) await c();
  });

  it('[AK API] Bot-Code genau einmal im Rumpf, nie in einer Adresse oder Antwort; Stand und Automatik lesbar', async () => {
    const CODE = 'EchterBotCode_geheim_aaaaaaaa';
    const h = await harness({ setup: true, autoServer: true });
    const sw = createPiscordSwitch({
      url: 'ws://piscord.example.invalid/ws',
      keyFile: path.join(h.dir, 'bot.key'),
      db: h.db,
      log: () => {},
      create: fakePiscord(CODE),
      waitMs: 2000,
    });
    await sw.chat.connect();
    // dieselbe Datenbank, ein zweiter Server mit Schalter (die API des Harness hat keinen)
    const { createApiServer } = await import('../apps/bot/src/api.js');
    const { createAutoServer } = await import('../apps/bot/src/autoserver.js');
    const server = createApiServer({
      tracker: h.app.tracker,
      setup: h.app.setup,
      tokens: h.tokens,
      version: '9.9.9',
      piscord: true,
      piscordControl: sw.control,
      autoServer: createAutoServer({ db: h.db, setup: h.app.setup, log: () => {} }),
      log: () => {},
    });
    const port = await server.listen('127.0.0.1', 0);
    const proxy = await recordingProxy(() => `http://127.0.0.1:${port}`);
    closers.push(
      () => proxy.close(),
      () => server.close(),
      () => h.close(),
    );
    const api = companionApi(proxy.base, h.cli);
    const before = await api.setup!();
    expect(before.piscordLink).toEqual({
      available: true,
      enabled: true,
      identity: false,
      status: 'needs_code',
      error: null,
      since: null,
      redeeming: false,
    });
    expect(before.autoServer).toEqual({ enabled: true, hint: null, last: null });
    await expect(api.setupPiscord!(true, 'FalscherCode_aaaaaaaaaaa')).rejects.toMatchObject({
      kind: 'refused',
      detail: { status: 400, code: 'bot_code_invalid' },
    });
    const r = await api.setupPiscord!(true, CODE);
    expect(r).toMatchObject({ result: 'redeemed', link: { status: 'connected', identity: true } });
    expect(await api.setupAuto!(false)).toEqual({ enabled: false, hint: null, last: null });
    expect((await api.setupPiscord!(false)).link).toMatchObject({ enabled: false, status: 'off' });
    // eine andere Form geht nicht hinaus
    await expect(api.setupPiscord!(true, 'mit leerzeichen und so')).rejects.toBeTruthy();
    await expect(api.setupPiscord!(false, CODE)).rejects.toBeTruthy();
    const withCode = proxy.seen.filter((x) => x.body.includes(CODE));
    expect(withCode).toEqual([
      expect.objectContaining({
        method: 'PUT',
        path: '/api/v1/setup/piscord',
        body: JSON.stringify({ enabled: true, code: CODE }),
      }),
    ]);
    for (const x of proxy.seen) {
      expect(x.path).not.toContain(CODE);
      expect(x.answer).not.toContain(CODE);
    }
    await sleep(10);
  });
});
