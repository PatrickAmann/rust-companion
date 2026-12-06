export interface ChatMessage {
  channelId: number;
  messageId: number;
  /** Fingerprint des Absenders */
  author: string;
  content: string;
}

/** Schnittstelle zur Chat-Plattform; die Bot-Logik kennt nur diesen Port. */
export interface ChatPort {
  connect(): Promise<void>;
  close(): Promise<void>;
  send(channelId: number, content: string): Promise<void>;
  onMessage(cb: (m: ChatMessage) => void): void;
  onStatus(cb: (s: string) => void): void;
}
