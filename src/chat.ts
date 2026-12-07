export interface ChatMessage {
  channelId: number;
  messageId: number;
  /** Fingerprint des Absenders */
  author: string;
  content: string;
  /** Nachricht in einer Direktnachricht an den Bot */
  dm: boolean;
}

export interface ChatChannel {
  id: number;
  name: string;
  kind: 'text' | 'voice';
}

export type MemberRole = 'admin' | 'moderator' | 'user' | 'guest';

/** Schnittstelle zur Chat-Plattform; die Bot-Logik kennt nur diesen Port. */
export interface ChatPort {
  connect(): Promise<void>;
  close(): Promise<void>;
  /** liefert die ID der gesendeten Nachricht */
  send(channelId: number, content: string): Promise<number>;
  /** ändert den Inhalt einer eigenen Nachricht (löst keinen neuen Web Push aus) */
  edit(messageId: number, content: string): Promise<void>;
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
