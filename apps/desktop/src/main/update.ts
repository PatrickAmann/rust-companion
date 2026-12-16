// Hinweis auf eine neue Version (RCP-0038): fragt höchstens einmal in 24 h das neueste GitHub-Release ab und merkt
// sich das Ergebnis. Kein Download, kein Ausführen; die Abfrage liegt hinter einem Port (Tests, Probe-Modus).
import type { Log } from '@rust-companion/core/log.js';
import { printable } from '@rust-companion/core/rustplus/ports.js';
import type { ActionResult, UpdateState } from '../shared/api.js';
import type { Store } from './settings.js';

/** Öffentliches Repository der App; daraus baut die App Abfrage und Release-Adresse selbst */
export const REPO = 'PatrickAmann/rust-companion';
export const CHECK_EVERY_MS = 24 * 3_600_000;
export const CHECK_TIMEOUT_MS = 10_000;
/** RCP-0070: Abstand zwischen zwei Suchen von Hand (GitHub erlaubt ohne Konto 60 Anfragen je Stunde und Adresse) */
export const MANUAL_EVERY_MS = 60_000;
const KEY = 'desktopUpdate';
const BODY_MAX = 1_000_000;
const ASSETS_MAX = 100;

export interface Release {
  tag: string;
  prerelease: boolean;
  draft: boolean;
  /** Dateinamen der angehängten Dateien */
  assets: string[];
}

/** Quelle des neuesten Release; wirft bei jedem Fehler */
export interface ReleaseSource {
  latest(): Promise<Release>;
}

export type Version = [number, number, number];

/** `1.2.3` oder `v1.2.3`; Vorabversionen (`1.2.3-rc.1`) und alles andere: `undefined` */
export function parseVersion(text: unknown): Version | undefined {
  if (typeof text !== 'string') return undefined;
  const m = /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/.exec(text);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
}

/** Version der laufenden App; ein Zusatz (`-beta.1`, `+build`) zählt hier nicht */
export function ownVersion(text: string): Version | undefined {
  return parseVersion(text.replace(/[-+].*$/, ''));
}

export function compareVersions(a: Version, b: Version): number {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! < b[i]! ? -1 : 1;
  return 0;
}

/** Hat das Release das ZIP der Desktop-App? */
export function hasDesktopAsset(assets: string[]): boolean {
  return assets.some((name) => name.startsWith('rust-companion-desktop') && name.endsWith('.zip'));
}

/** Adresse der Release-Seite, gebaut aus dem geprüften Tag; `undefined`, wenn das Tag keine Version ist */
export function releaseUrl(tag: string): string | undefined {
  return parseVersion(tag) ? `https://github.com/${REPO}/releases/tag/${tag}` : undefined;
}

/** Liest die Antwort von `releases/latest`; wirft, wenn sie nicht wie erwartet aussieht */
export function parseRelease(raw: unknown): Release {
  if (!raw || typeof raw !== 'object') throw new Error('Antwort ohne Release');
  const o = raw as Record<string, unknown>;
  if (typeof o.tag_name !== 'string' || o.tag_name.length > 60) throw new Error('Antwort ohne Tag');
  const assets = Array.isArray(o.assets) ? o.assets.slice(0, ASSETS_MAX) : [];
  return {
    tag: o.tag_name,
    prerelease: o.prerelease === true,
    draft: o.draft === true,
    assets: assets
      .map((a) => (a && typeof a === 'object' ? (a as Record<string, unknown>).name : undefined))
      .filter((n): n is string => typeof n === 'string' && n.length <= 200),
  };
}

/** Wartet auf `p`, höchstens bis `signal` abbricht (auch wenn `p` selbst das Signal nicht beachtet) */
export function abortable<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(new Error('Zeitlimit'));
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

/** Liest den Körper als Text, bricht aber ab, sobald er größer als `max` Byte wird oder das Signal kommt */
async function readLimited(res: Response, max: number, signal: AbortSignal): Promise<string> {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > max) throw new Error('Antwort zu groß');
  const reader = res.body?.getReader();
  if (!reader) return '';
  const parts: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await abortable(reader.read(), signal);
      if (done) break;
      total += value.byteLength;
      if (total > max) throw new Error('Antwort zu groß');
      parts.push(value);
    }
  } catch (e) {
    // den Rest nicht mehr laden
    void reader.cancel().catch(() => undefined);
    throw e;
  }
  return Buffer.concat(parts).toString('utf8');
}

/**
 * Echte Abfrage bei GitHub: ohne Token, ohne Nutzerdaten. Das Zeitlimit (10 s) gilt für Anfrage und Körper zusammen,
 * der Körper wird höchstens bis 1 MB gelesen, Weiterleitungen folgt die App nicht (nach einer Umbenennung des
 * Repositorys findet sie dann nichts mehr; das ist gewollt, sie spricht nur mit der einen festen Adresse).
 */
export function githubReleases(
  version: string,
  fetcher: typeof fetch = fetch,
  timeoutMs = CHECK_TIMEOUT_MS,
): ReleaseSource {
  return {
    async latest() {
      const control = new AbortController();
      const timer = setTimeout(() => control.abort(), timeoutMs);
      try {
        const res = await abortable(
          fetcher(`https://api.github.com/repos/${REPO}/releases/latest`, {
            headers: {
              'user-agent': `rust-companion-desktop/${version}`,
              accept: 'application/vnd.github+json',
            },
            signal: control.signal,
            credentials: 'omit',
            redirect: 'error',
          }),
          control.signal,
        );
        if (res.redirected || !res.ok) {
          void res.body?.cancel().catch(() => undefined);
          throw new Error(res.redirected ? 'Weiterleitung' : `HTTP ${res.status}`);
        }
        return parseRelease(JSON.parse(await readLimited(res, BODY_MAX, control.signal)));
      } finally {
        clearTimeout(timer);
        // beendet auch eine Anfrage, die nach dem Zeitlimit noch läuft
        control.abort();
      }
    },
  };
}

interface Saved {
  enabled: boolean;
  /** Letzter Versuch (ms seit Epoche), auch ein gescheiterter */
  checkedAt: number;
  /** Tag des neuesten Release mit Desktop-ZIP, das die App gesehen hat */
  latest: string | null;
  /** Version, für die der Hinweis nicht mehr erscheinen soll */
  dismissed: string | null;
}

function cleanSaved(raw: unknown): Saved {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    // Standard an: eine anonyme Anfrage an GitHub je Tag
    enabled: o.enabled !== false,
    checkedAt: typeof o.checkedAt === 'number' && Number.isFinite(o.checkedAt) && o.checkedAt > 0 ? o.checkedAt : 0,
    latest: parseVersion(o.latest) ? (o.latest as string) : null,
    dismissed: parseVersion(o.dismissed) ? (o.dismissed as string) : null,
  };
}

export interface UpdateCheck {
  state(): UpdateState;
  /** Schaltet die Suche ein oder aus; alles außer einem Wahrheitswert bleibt ohne Wirkung */
  setEnabled(on: unknown): UpdateState;
  /** „Für diese Version nicht mehr anzeigen“ */
  dismiss(): UpdateState;
  /** Adresse der Release-Seite der gemeldeten Version; `undefined` ohne Hinweis */
  url(): string | undefined;
  /** Fragt, wenn es Zeit ist (höchstens einmal in 24 h, auch über Neustarts); der Hauptprozess ruft es regelmäßig auf */
  tick(): Promise<void>;
  /**
   * RCP-0070: „Jetzt suchen“. Fragt sofort, unabhängig von der Frist von 24 h, aber höchstens einmal je Minute;
   * blendet eine für „nicht mehr anzeigen“ gemerkte Version wieder ein. Der Text sagt das Ergebnis.
   */
  check(): Promise<ActionResult>;
  /** RCP-0062: „Jetzt aktualisieren“ für die gemeldete Version; ohne Updater abgelehnt */
  install(): ActionResult;
  /** RCP-0062: laufenden Download abbrechen */
  cancelInstall(): boolean;
  /** RCP-0062: Hinweis auf das Ergebnis eines Updates ausblenden */
  dismissNotice(): UpdateState;
}

/** Der Teil des Auto-Updaters (RCP-0062, `updater.ts`), den die Suche braucht */
export interface InstallerLike {
  state(available: { tag: string; version: string } | undefined): UpdateState['install'];
  start(available: { tag: string; version: string } | undefined): ActionResult;
  cancel(): boolean;
  dismiss(): void;
}

export function createUpdateCheck(opts: {
  store: Store;
  now: () => number;
  /** Version der laufenden App */
  version: string;
  /** Ohne Quelle fragt die App nie (Tests, Rauchtest: `RC_DESKTOP_NO_UPDATE_CHECK=1`) */
  source: ReleaseSource | undefined;
  log: Log;
  onChange: () => void;
  /** Auto-Updater (RCP-0062); ohne Angabe nur der Hinweis wie in RCP-0038 */
  installer?: InstallerLike;
}): UpdateCheck {
  const { store, now, source, log } = opts;
  const own = ownVersion(opts.version);
  let saved = cleanSaved(store.read<unknown>(KEY, {}));
  let busy = false;
  const save = (change: Partial<Saved>) => {
    saved = { ...saved, ...change };
    store.write(KEY, saved);
  };

  /** Gemeldete neuere Version, wenn sie nicht ausgeblendet ist */
  function available(): { tag: string; version: string } | undefined {
    if (!saved.enabled || !own || !saved.latest) return undefined;
    const latest = parseVersion(saved.latest);
    if (!latest || compareVersions(latest, own) <= 0) return undefined;
    const dismissed = parseVersion(saved.dismissed);
    if (dismissed && compareVersions(latest, dismissed) <= 0) return undefined;
    return { tag: saved.latest, version: latest.join('.') };
  }

  const state = (): UpdateState => {
    const a = available();
    const install = opts.installer?.state(a);
    return { enabled: saved.enabled, available: a ? { version: a.version } : null, ...(install ? { install } : {}) };
  };

  /** Eine Anfrage an die Quelle; `false`, wenn sie scheiterte. Der Aufrufer hat `source` und `busy` geprüft. */
  async function ask(from: ReleaseSource, t: number): Promise<boolean> {
    busy = true;
    // der Versuch zählt schon jetzt: auch ein Fehler oder ein Absturz führt nicht zu einer früheren Anfrage
    save({ checkedAt: t });
    try {
      const release = await from.latest();
      const version = parseVersion(release.tag);
      if (version && !release.prerelease && !release.draft && hasDesktopAsset(release.assets)) {
        save({ latest: release.tag });
      }
      return true;
    } catch (e) {
      // eine gekürzte Zeile im Log genügt
      log(
        'app',
        `Suche nach neuer Version fehlgeschlagen: ${printable(e instanceof Error ? e.message : String(e), 80)}`,
      );
      return false;
    } finally {
      busy = false;
    }
  }

  async function tick(): Promise<void> {
    if (!source || !own || !saved.enabled || busy) return;
    const t = now();
    // verstellte Uhr: ein Zeitpunkt in der Zukunft würde die Suche für immer sperren
    if (saved.checkedAt > t) return save({ checkedAt: t });
    if (saved.checkedAt > 0 && t - saved.checkedAt < CHECK_EVERY_MS) return;
    const before = available()?.tag;
    await ask(source, t);
    if (available()?.tag !== before) opts.onChange();
  }

  async function check(): Promise<ActionResult> {
    if (!source || !own) return { ok: false, text: 'Diese Fassung sucht nicht nach neuen Versionen.' };
    if (!saved.enabled) return { ok: false, text: 'Die Suche nach neuen Versionen ist ausgeschaltet.' };
    if (busy) return { ok: false, text: 'Die Suche läuft schon.' };
    const t = now();
    if (saved.checkedAt <= t && t - saved.checkedAt < MANUAL_EVERY_MS) {
      return { ok: false, text: 'Gerade erst gesucht. Bitte in einer Minute erneut versuchen.' };
    }
    const found = await ask(source, t);
    // wer von Hand sucht, will die gefundene Version sehen, auch eine früher ausgeblendete
    if (found && saved.dismissed) save({ dismissed: null });
    opts.onChange();
    if (!found) return { ok: false, text: 'Die Suche ist fehlgeschlagen. Bitte später erneut versuchen.' };
    const a = available();
    return {
      ok: true,
      text: a ? `Version ${a.version} ist verfügbar.` : `Du hast die neueste Version (${opts.version}).`,
    };
  }

  return {
    state,
    setEnabled(on) {
      if (typeof on === 'boolean' && on !== saved.enabled) {
        save({ enabled: on });
        opts.onChange();
        if (on) void tick();
      }
      return state();
    },
    dismiss() {
      const a = available();
      if (a) {
        save({ dismissed: a.tag });
        opts.onChange();
      }
      return state();
    },
    url: () => {
      const a = available();
      return a && releaseUrl(a.tag);
    },
    tick,
    check,
    install: () =>
      opts.installer
        ? opts.installer.start(available())
        : { ok: false, text: 'Diese Fassung aktualisiert sich nicht selbst.' },
    cancelInstall: () => opts.installer?.cancel() ?? false,
    dismissNotice() {
      opts.installer?.dismiss();
      return state();
    },
  };
}
