// RCP-0058: Einrichtungs-Assistent der Desktop-App: wann er sich zeigt, sein Zustand, Schrittfolge, Brücke.
// RCP-0061: fester Ablauf ohne Wegwahl; Zustand nur noch `{status, auto}`, ein altes Feld `path` wird ignoriert.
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

describe('RCP-0058 Schrittfolge (RCP-0061: fester Ablauf)', () => {
  it('[AK Ablauf] ohne Betreiber-Rolle: Kopplung, Companion-Server, Rust-Client, Zusammenfassung', () => {
    expect(onboardingSteps(false)).toEqual(['link', 'companion', 'client', 'summary']);
  });
  it('[AK Ablauf] als Betreiber zusätzlich „Piscord“ nach dem Companion-Server', () => {
    expect(onboardingSteps(true)).toEqual(['link', 'companion', 'serverSetup', 'client', 'summary']);
  });
  it('[AK Ablauf] jeder Schritt hat eine Bezeichnung; keine Wegwahl, keine eigenen Token', () => {
    for (const op of [false, true]) {
      for (const st of onboardingSteps(op)) expect(ONBOARDING_STEP_LABEL[st]).toBeTruthy();
      // Kopplung zuerst, Rust-Client vor der Zusammenfassung; nie Teamchat, Minimap, Updates
      expect(onboardingSteps(op).slice(0, 2)).toEqual(['link', 'companion']);
      expect(onboardingSteps(op).slice(-2)).toEqual(['client', 'summary']);
      expect(onboardingSteps(op)).not.toContain('path');
      expect(onboardingSteps(op)).not.toContain('tokens');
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

  it('[AK Anzeige] erster Start: offen, zeigt sich; mit Kopplung nicht mehr', () => {
    const s = setup();
    expect(s.onboarding.state()).toEqual({ status: 'open', auto: true });
    s.link(true);
    expect(s.onboarding.state()).toEqual({ status: 'open', auto: false });
    // Kopplung wieder entfernt, Assistent nie beendet: er zeigt sich wieder
    s.link(false);
    expect(s.onboarding.state().auto).toBe(true);
  });

  it('[AK Anzeige] „Später“ und „Fertig“ beenden die Anzeige von selbst', () => {
    const a = setup();
    expect(a.onboarding.set({ status: 'skipped' })).toEqual({ status: 'skipped', auto: false });
    const b = setup();
    expect(b.onboarding.set({ status: 'finished' })).toEqual({ status: 'finished', auto: false });
  });

  it('[AK Anzeige] `RC_DESKTOP_NO_ONBOARDING` (Tests): nie von selbst, Zustand sonst gleich', () => {
    const s = setup({ noAuto: true });
    expect(s.onboarding.state()).toEqual({ status: 'open', auto: false });
  });
});

describe('RCP-0058 Zustand in rust_state', () => {
  it('[AK Zustand] Status unter `desktopOnboarding`, übersteht den Neustart', () => {
    const s = setup();
    s.onboarding.set({ status: 'skipped' });
    expect(s.store.read(ONBOARDING_KEY, null)).toEqual({ v: 2, status: 'skipped' });
    const again = createOnboarding({ store: s.store, linked: () => false });
    expect(again.state()).toEqual({ status: 'skipped', auto: false });
  });

  it('[AK Zustand] `set({path})` ändert nichts und schreibt nichts', () => {
    const s = setup();
    for (const p of ['solo', 'team', 'operator']) {
      expect(s.onboarding.set({ path: p })).toEqual({ status: 'open', auto: true });
    }
    expect(s.store.read(ONBOARDING_KEY, null)).toBeNull();
  });

  it('[AK Zustand] alter Eintrag mit Weg (Fassung 1): Status gilt, Weg wird ignoriert und beim Schreiben weggelassen', () => {
    const s = setup();
    s.store.write(ONBOARDING_KEY, { v: 1, path: 'solo', status: 'open' });
    expect(s.onboarding.state()).toEqual({ status: 'open', auto: true });
    s.store.write(ONBOARDING_KEY, { v: 1, path: 'operator', status: 'skipped' });
    expect(s.onboarding.state()).toEqual({ status: 'skipped', auto: false });
    s.onboarding.set({ status: 'finished' });
    expect(s.store.read(ONBOARDING_KEY, null)).toEqual({ v: 2, status: 'finished' });
  });

  it('[AK Zustand] erneutes Durchgehen setzt nichts zurück: „Später“ nach „Fertig“ bleibt „beendet“', () => {
    expect(nextOnboardingStatus('finished', 'skipped')).toBe('finished');
    expect(nextOnboardingStatus('skipped', 'finished')).toBe('finished');
    expect(nextOnboardingStatus('open', 'skipped')).toBe('skipped');
    const s = setup();
    s.onboarding.set({ status: 'finished' });
    expect(s.onboarding.set({ status: 'skipped' })).toEqual({ status: 'finished', auto: false });
  });

  it('[AK Zustand] Unbekanntes wird verworfen; zurück auf „offen“ nur über die Probe', () => {
    const s = setup();
    s.onboarding.set({ status: 'skipped' });
    for (const bad of [null, 'team', 42, { path: 'alle' }, { status: 'open' }, { path: { x: 1 } }, { token: 'x' }]) {
      expect(s.onboarding.set(bad)).toEqual({ status: 'skipped', auto: false });
    }
    expect(s.store.read(ONBOARDING_KEY, null)).toEqual({ v: 2, status: 'skipped' });
    expect(s.onboarding.reset()).toEqual({ status: 'open', auto: true });
  });

  it('[AK Zustand] kaputter Eintrag gilt als erster Start', () => {
    const s = setup();
    s.store.write(ONBOARDING_KEY, { v: 1, path: 'irgendwas', status: 'vielleicht', token: 'geheim' });
    expect(s.onboarding.state()).toEqual({ status: 'open', auto: true });
    // beim nächsten Schreiben stehen nur die bekannten Felder darin
    s.onboarding.set({ status: 'skipped' });
    expect(s.store.read(ONBOARDING_KEY, null)).toEqual({ v: 2, status: 'skipped' });
  });
});

describe('RCP-0058 Brücke', () => {
  it('[AK Brücke] nur das Hauptfenster; Antwort nur Status und `auto`', async () => {
    const s = setup();
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    let viewer: string | undefined = 'main';
    registerBridge({ handle: (channel, listener) => void handlers.set(channel, listener) }, {
      viewer: () => viewer,
      trusted: () => viewer !== undefined,
      onboarding: s.onboarding,
    } as unknown as BridgeDeps);
    const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args);
    expect(Object.keys((await call(CHANNELS.onboarding)) as object).sort()).toEqual(['auto', 'status']);
    expect(await call(CHANNELS.setOnboarding, { path: 'team', extra: 'x' })).toEqual({ status: 'open', auto: true });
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
    // Eingaben (Adresse, Ordner) kommen nur aus den Bausteinen der Einstellungen
    expect(wizard).not.toMatch(/<input\b|<textarea\b|<form\b/);
    const calls = [...wizard.matchAll(/window\.rc\s*\.(\w+)\(/g)].map((m) => m[1]);
    expect([...new Set(calls)].sort()).toEqual(['autoServer', 'companion', 'serverSetup', 'setOnboarding']);
    for (const part of ['Companion', 'RustAccount', 'RustClient', 'ServerSetup']) {
      expect(wizard).toContain(`<${part}`);
    }
    // RCP-0061: keine Wegwahl, keine Bausteine für eigene Token
    expect(wizard).not.toMatch(/<Battlemetrics\b|<Steam\b|onboarding-path|data-path/);
  });

  it('[AK Führung] `serverSetup()` nur, wenn `companion().configured`; „Piscord“ nur als Betreiber', () => {
    expect(wizard).toMatch(/companion\?\.configured \? await quiet\(window\.rc\.serverSetup\(\)\) : undefined/);
    expect(wizard).toMatch(/onboardingSteps\(status\.setup\?\.role === 'operator'\)/);
  });

  it('[AK Führung] das Modul im Hauptprozess kennt nur seinen Schlüssel: kein Netz, kein Log, keine Geheimnisse', () => {
    expect([...main.matchAll(/from '([^']+)'/g)].map((m) => m[1]).sort()).toEqual([
      '../shared/onboarding.js',
      './settings.js',
    ]);
    expect(main).not.toMatch(/fetch|log\(|token|secret/i);
  });
});
