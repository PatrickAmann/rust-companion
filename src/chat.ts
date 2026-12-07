export interface ChatMessage {
  channelId: number;
  messageId: number;
  /** Fingerprint des Absenders */
  author: string;
  content: string;
  /** Nachricht in einer Direktnachricht an den Bot */
  dm: boolean;
  /** Absender ist in Piscord ein Bot */
  bot?: true;
}

export interface ChatChannel {
  id: number;
  name: string;
  kind: 'text' | 'voice';
}

export interface CardField {
  name: string;
  value: string;
  wide?: true;
}

export type CardTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

export interface Card {
  title: string;
  text?: string;
  fields?: CardField[];
  footer?: string;
  /** ms seit Epoche */
  timestamp?: number;
  tone?: CardTone;
}

export type MemberRole = 'admin' | 'moderator' | 'user' | 'guest';

/** Schnittstelle zur Chat-Plattform; die Bot-Logik kennt nur diesen Port. */
export interface ChatPort {
  connect(): Promise<void>;
  close(): Promise<void>;
  /** liefert die ID der gesendeten Nachricht; `alarm`: Alarm-Priorität (Piscord-Fähigkeit `alarms`) */
  send(channelId: number, content: string, extra?: { cards?: Card[]; alarm?: boolean }): Promise<number>;
  /**
   * ändert den Inhalt einer eigenen Nachricht (löst keinen neuen Web Push aus);
   * `cards` ersetzt die Karten, ohne `extra` bleiben vorhandene Karten unverändert
   */
  edit(messageId: number, content: string, extra?: { cards?: Card[] }): Promise<void>;
  /** Fähigkeiten des Piscord-Servers aus dem Welcome (`cards`, `alarms`); fehlt die Methode, gilt die Menge als leer */
  capabilities?(): ReadonlySet<string>;
  /** Kanal-ID der DM mit dem Mitglied; legt sie bei Bedarf an */
  openDm(fingerprint: string): Promise<number>;
  /** aktueller Piscord-Nickname */
  memberName(fingerprint: string): string | undefined;
  /** vom Bot sichtbare Kanäle ohne DMs, in der Reihenfolge der Kanalliste */
  channels(): ChatChannel[];
  /** Piscord-Rolle des Mitglieds */
  memberRole(fingerprint: string): MemberRole | undefined;
  /** nach jedem Welcome und bei `channel.created`/`channel.updated`/`channel.deleted` */
  onChannels(cb: () => void): void;
  onMessage(cb: (m: ChatMessage) => void): void;
  onStatus(cb: (s: string) => void): void;
}
