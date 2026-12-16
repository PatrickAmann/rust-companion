export class RustPlusError extends Error {
  constructor(
    readonly code: 'CODE_INVALID' | 'UNAVAILABLE',
    message: string,
    /** RCP-0069: Statuscode und `Retry-After` einer HTTP-Ablehnung (nie der Antworttext) */
    readonly info?: { status?: number; retryAfterMs?: number },
  ) {
    super(message);
  }
}

/** Zugangsdaten des Push-Empfängers; JSON-serialisierbar, enthalten Geheimnisse. */
export type PushCredentials = Record<string, unknown>;

export interface PushNotification {
  /** Push-ID von Google (persistentId) */
  id: string;
  channel: string;
  title: string;
  message: string;
  body: Record<string, unknown>;
}

export interface RustPlusAuth {
  /** Facepunch-Login mit Rücksprung auf eine statische Datei von app.playrust.com */
  loginUrl(): string;
  /** `input`: Adresse mit `#code=`/`?code=` oder der Code selbst; `expiresAt` in ms seit Epoche */
  exchange(input: string): Promise<{ steamId: string; token: string; expiresAt: number }>;
  steamName(steamId: string): Promise<string | null>;
  /** Facepunchs Benachrichtigungsverlauf des Accounts; Fehler als `RustPlusError('UNAVAILABLE')` */
  history(token: string): Promise<HistoryEntry[]>;
}

export interface HistoryEntry {
  id: string;
  /** ms seit Epoche */
  at: number;
  title: string;
  message: string;
  /** geparstes `data` */
  body: Record<string, unknown>;
}

export interface RelayConnection {
  /** Schickt einen `AppRequest` (`seq`, `playerId`, `playerToken` werden ergänzt); Fehlerantwort oder 10 s ohne Antwort: `RustPlusError('UNAVAILABLE')` */
  request(body: Record<string, unknown>): Promise<Record<string, unknown>>;
  close(): void;
}

export interface RustPlusRelay {
  /** Kein eigenes Wiederverbinden: nach Abbruch `status('closed', reason)` */
  connect(
    opts: { serverId: string; token: string; playerId: string; playerToken: string },
    events: {
      status(s: 'connecting' | 'connected' | 'closed', reason?: string): void;
      broadcast(b: Record<string, unknown>): void;
    },
  ): RelayConnection;
}

export interface RustPlusPush {
  /**
   * Meldet ein Gerät für den Push-Empfang an. `reuse` (RCP-0069): Zugangsdaten eines bestehenden Geräts desselben
   * Accounts; es wird mit dem neuen Token angemeldet statt ein neues anzulegen (Ergebnis dann dieselbe `deviceId`).
   */
  register(token: string, reuse?: PushCredentials): Promise<PushCredentials>;
  unregister(token: string, creds: PushCredentials): Promise<void>;
  /** Kehrt sofort zurück, verbindet im Hintergrund; `persistentIds`: schon zugestellte Push-IDs */
  listen(
    creds: PushCredentials,
    opts: { persistentIds: string[] },
    onPush: (p: PushNotification) => void,
  ): Promise<{ stop(): Promise<void> }>;
}

/** RCP-0069: beide Zugangsdaten gehören zum selben bei Facepunch gemeldeten Gerät */
export function sameDevice(a: PushCredentials | undefined, b: PushCredentials | undefined): boolean {
  const id = a?.deviceId;
  return typeof id === 'string' && id !== '' && id === b?.deviceId;
}

/** Format eines Login-Codes von Facepunch */
export const CODE_PATTERN = /^[A-Za-z0-9_-]{20,}$/;

/** Liest den Code aus einer Adresse mit `#code=`/`?code=`; sonst gilt die Eingabe selbst als Code. */
export function codeFromInput(input: string): string {
  const trimmed = input.trim();
  const hash = trimmed.includes('#') ? trimmed.slice(trimmed.indexOf('#') + 1) : '';
  const fromHash = new URLSearchParams(hash).get('code');
  if (fromHash) return fromHash;
  try {
    const fromQuery = new URL(trimmed).searchParams.get('code');
    if (fromQuery) return fromQuery;
  } catch {
    // keine Adresse, also der Code selbst
  }
  return trimmed;
}

/** Fremdtext ohne wirksame Erwähnung: wie `printable`, `<@` wird mit unsichtbarem Zeichen entschärft */
export function neutral(text: string, max: number): string {
  return printable(text, max).replaceAll('<@', '<\u200b@');
}

/** Text für Anzeige und Speicherung: eine druckbare Zeile, höchstens `max` Zeichen */
export function printable(text: string, max: number): string {
  return clipUnits(text.replace(/[\p{C}\s]+/gu, ' ').trim(), max);
}

/** Höchstens `max` UTF-16-Einheiten, ohne ein Surrogatpaar zu teilen */
export function clipUnits(text: string, max: number): string {
  let out = '';
  for (const ch of text) {
    if (out.length + ch.length > max) break;
    out += ch;
  }
  return out;
}
