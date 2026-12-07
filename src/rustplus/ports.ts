export class RustPlusError extends Error {
  constructor(
    readonly code: 'CODE_INVALID' | 'UNAVAILABLE',
    message: string,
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
}

export interface RustPlusPush {
  register(token: string): Promise<PushCredentials>;
  unregister(token: string, creds: PushCredentials): Promise<void>;
  /** Kehrt sofort zurück, verbindet im Hintergrund; `persistentIds`: schon zugestellte Push-IDs */
  listen(
    creds: PushCredentials,
    opts: { persistentIds: string[] },
    onPush: (p: PushNotification) => void,
  ): Promise<{ stop(): Promise<void> }>;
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
