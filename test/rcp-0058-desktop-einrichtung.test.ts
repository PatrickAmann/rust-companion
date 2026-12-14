// RCP-0058: Einrichtungs-Assistent der Desktop-App: wann er sich zeigt, sein Zustand, Schrittfolge je Weg, Brücke.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { registerBridge, type BridgeDeps } from '../apps/desktop/src/main/bridge.js';
import { createOnboarding, ONBOARDING_KEY } from '../apps/desktop/src/main/onboarding.js';
import { createStore } from '../apps/desktop/src/main/settings.js';
import { CHANNELS } from '../apps/desktop/src/shared/api.js';
import {
  nextOnboardingStatus,
  onboardingAuto,
  onboardingSteps,
  ONBOARDING_STEP_LABEL,
} from '../apps/desktop/src/shared/onboarding.js';
import { openDb } from '../packages/core/src/db/index.js';

const root = path.resolve(import.meta.dirname, '..');

function setup(opts: { noAuto?: boolean } = {}) {
  const db = openDb(':memory:');
  const store = createStore(db);
  let linked = false;
  const onboarding = createOnboarding({ store, linked: () => linked, noAuto: opts.noAuto });
  return {
    db,
    store,
    onboarding,
    link: (on: boolean) => (linked = on),
  };
}

describe('RCP-0058 Schrittfolge je Weg', () => {
  it('[AK Wege] „Nur für mich“ ohne Companion-Server, mit eigenen Token für den Tracker', () => {
    expect(onboardingSteps('solo')).toEqual(['path', 'link', 'tokens', 'client', 'summary']);
  });
  it('[AK Wege] „Mit meinem Team“: Companion-Server statt eigener Token', () => {
    expect(onboardingSteps('team')).toEqual(['path', 'link', 'companion', 'client', 'summary']);
  });
  it('[AK Wege] „Ich betreibe den Server“: wie Team, danach „Server einrichten“', () => {
    expect(onboardingSteps('operator')).toEqual(['path', 'link', 'companion', 'serverSetup', 'client', 'summary']);
  });
  it('[AK Wege] ohne Wahl nur die Wahl; jeder Schritt hat eine Bezeichnung', () => {
    expect(onboardingSteps(null)).toEqual(['path']);
    for (const p of ['solo', 'team', 'operator'] as const) {
      for (const st of onboardingSteps(p)) expect(ONBOARDING_STEP_LABEL[st]).toBeTruthy();
      // alle Wege: Kopplung zuerst, Rust-Client vor der Zusammenfassung; nie Teamchat, Minimap, Updates
      expect(onboardingSteps(p).slice(0, 2)).toEqual(['path', 'link']);
      expect(onboardingSteps(p).slice(-2)).toEqual(['client', 'summary']);
    }
  });
});

describe('RCP-0058 Anzeige von selbst', () => {
  it('[AK Anzeige] nur ohne Kopplung und solange weder beendet noch übersprungen', () => {
    expect(onboardingAuto('open', false)).toBe(true);
    expect(onboardingAuto('open', true)).toBe(false);
    expect(onboardingAuto('finished', false)).toBe(false);
    expect(onboardingAuto('skipped', false)).toBe(false);
  });

  it('[AK Anzeige] erster Start: offen, ohne Weg, zeigt sich; mit Kopplung nicht mehr', () => {
    const s = setup();
    expect(s.onboarding.state()).toEqual({ path: null, status: 'open', auto: true });
    s.link(true);
    expect(s.onboarding.state()).toEqual({ path: null, status: 'open', auto: false });
    // Kopplung wieder entfernt, Assistent nie beendet: er zeigt sich wieder
    s.link(false);
    expect(s.onboarding.state().auto).toBe(true);
  });

  it('[AK Anzeige] „Später“ und „Fertig“ beenden die Anzeige von selbst', () => {
    const a = setup();
    expect(a.onboarding.set({ status: 'skipped' })).toEqual({ path: null, status: 'skipped', auto: false });
    const b = setup();
    expect(b.onboarding.set({ path: 'team', status: 'finished' })).toEqual({
      path: 'team',
      status: 'finished',
      auto: false,
    });
  });

  it('[AK Anzeige] `RC_DESKTOP_NO_ONBOARDING` (Tests): nie von selbst, Zustand sonst gleich', () => {
    const s = setup({ noAuto: true });
    expect(s.onboarding.state()).toEqual({ path: null, status: 'open', auto: false });
  });
});

describe('RCP-0058 Zustand in rust_state', () => {
  it('[AK Zustand] Weg und Status unter `desktopOnboarding`, übersteht den Neustart', () => {
    const s = setup();
    s.onboarding.set({ path: 'operator' });
    expect(s.store.read(ONBOARDING_KEY, null)).toEqual({ v: 1, path: 'operator', status: 'open' });
    const again = createOnboarding({ store: s.store, linked: () => false });
    expect(again.state()).toEqual({ path: 'operator', status: 'open', auto: true });
  });

  it('[AK Zustand] erneutes Durchgehen setzt nichts zurück: „Später“ nach „Fertig“ bleibt „beendet“', () => {
    expect(nextOnboardingStatus('finished', 'skipped')).toBe('finished');
    expect(nextOnboardingStatus('skipped', 'finished')).toBe('finished');
    expect(nextOnboardingStatus('open', 'skipped')).toBe('skipped');
    const s = setup();
    s.onboarding.set({ path: 'solo', status: 'finished' });
    expect(s.onboarding.set({ path: 'team', status: 'skipped' })).toMatchObject({ path: 'team', status: 'finished' });
  });

  it('[AK Zustand] Unbekanntes wird verworfen; zurück auf „offen“ nur über die Probe', () => {
    const s = setup();
    s.onboarding.set({ status: 'skipped' });
    for (const bad of [null, 'team', 42, { path: 'alle' }, { status: 'open' }, { path: { x: 1 } }, { token: 'x' }]) {
      expect(s.onboarding.set(bad)).toEqual({ path: null, status: 'skipped', auto: false });
    }
    expect(s.store.read(ONBOARDING_KEY, null)).toEqual({ v: 1, path: null, status: 'skipped' });
    expect(s.onboarding.reset()).toEqual({ path: null, status: 'open', auto: true });
  });

  it('[AK Zustand] kaputter Eintrag gilt als erster Start', () => {
    const s = setup();
    s.store.write(ONBOARDING_KEY, { v: 1, path: 'irgendwas', status: 'vielleicht', token: 'geheim' });
    expect(s.onboarding.state()).toEqual({ path: null, status: 'open', auto: true });
    // beim nächsten Schreiben stehen nur die bekannten Felder darin
    s.onboarding.set({ path: 'solo' });
    expect(s.store.read(ONBOARDING_KEY, null)).toEqual({ v: 1, path: 'solo', status: 'open' });
  });
});

describe('RCP-0058 Brücke', () => {
  it('[AK Brücke] nur das Hauptfenster; Antwort nur Weg, Status und `auto`', async () => {
    const s = setup();
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    let viewer: string | undefined = 'main';
    registerBridge({ handle: (channel, listener) => void handlers.set(channel, listener) }, {
      viewer: () => viewer,
      trusted: () => viewer !== undefined,
      onboarding: s.onboarding,
    } as unknown as BridgeDeps);
    const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args);
    expect(Object.keys((await call(CHANNELS.onboarding)) as object).sort()).toEqual(['auto', 'path', 'status']);
    expect(await call(CHANNELS.setOnboarding, { path: 'team', extra: 'x' })).toEqual({
      path: 'team',
      status: 'open',
      auto: true,
    });
    viewer = 'minimap';
    expect(() => call(CHANNELS.onboarding)).toThrow('Aufruf nicht erlaubt');
    expect(() => call(CHANNELS.setOnboarding, { status: 'finished' })).toThrow('Aufruf nicht erlaubt');
    viewer = undefined;
    expect(() => call(CHANNELS.onboarding)).toThrow('Aufruf nicht erlaubt');
    expect(s.onboarding.state().status).toBe('open');
  });
});

describe('RCP-0058 nur Führung (Quelltext)', () => {
  const wizard = readFileSync(path.join(root, 'apps/desktop/src/renderer/views/OnboardingWizard.tsx'), 'utf8');
  const main = readFileSync(path.join(root, 'apps/desktop/src/main/onboarding.ts'), 'utf8');

  it('[AK Führung] der Assistent hat keine eigenen Eingabefelder und ruft keine ändernden Kanäle außer seinem Zustand', () => {
    // Eingaben (Adresse, Beitrittscode, Token, Schlüssel, Ordner) kommen nur aus den Bausteinen der Einstellungen
    expect(wizard).not.toMatch(/<input\b|<textarea\b|<form\b/);
    const calls = [...wizard.matchAll(/window\.rc\.(\w+)\(/g)].map((m) => m[1]);
    expect([...new Set(calls)].sort()).toEqual([
      'autoServer',
      'companion',
      'serverSetup',
      'setOnboarding',
      'steamKey',
      'tracker',
    ]);
    for (const part of ['Battlemetrics', 'Companion', 'RustAccount', 'RustClient', 'ServerSetup', 'Steam']) {
      expect(wizard).toContain(`<${part}`);
    }
  });

  it('[AK Führung] das Modul im Hauptprozess kennt nur seinen Schlüssel: kein Netz, kein Log, keine Geheimnisse', () => {
    expect([...main.matchAll(/from '([^']+)'/g)].map((m) => m[1]).sort()).toEqual([
      '../shared/onboarding.js',
      './settings.js',
    ]);
    expect(main).not.toMatch(/fetch|log\(|token|secret/i);
  });
});
