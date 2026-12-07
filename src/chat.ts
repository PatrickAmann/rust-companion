export interface ChatMessage {
  channelId: number;
  messageId: number;
  /** Fingerprint des Absenders */
  author: string;
  content: string;
  /** Nachricht in einer Direktnachricht an den Bot */
  dm: boolean;
}

/** Schnittstelle zur Chat-Plattform; die Bot-Logik kennt nur diesen Port. */
export interface ChatPort {
  connect(): Promise<void>;
  close(): Promise<void>;
  send(channelId: number, content: string): Promise<void>;
  /** Kanal-ID der DM mit dem Mitglied; legt sie bei Bedarf an */
  openDm(fingerprint: string): Promise<number>;
  /** aktueller Piscord-Nickname */
  memberName(fingerprint: string): string | undefined;
  onMessage(cb: (m: ChatMessage) => void): void;
  onStatus(cb: (s: string) => void): void;
}
