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
  listen(creds: PushCredentials, onPush: (p: PushNotification) => void): Promise<{ stop(): Promise<void> }>;
}
