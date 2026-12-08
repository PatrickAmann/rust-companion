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
  /** Anhang-ID (aus `upload`) derselben Nachricht */
  image?: string;
}

/** Schaltfläche unter einer Nachricht (wie `ButtonDto` aus Piscord, Fähigkeit `buttons`) */
export interface Button {
  id: string;
  label: string;
  style?: 'normal' | 'primary' | 'danger';
  icon?: string;
  disabled?: true;
  /** Texteingabe beim Druck (Fähigkeit `buttonInputs`); höchstens eines von `input` und `confirm` */
  input?: { label: string; placeholder?: string; maxLength: number; value?: string };
  /** Bestätigungs-Rückfrage vor dem Druck (Fähigkeit `buttonInputs`) */
  confirm?: { text: string; label?: string };
}

export interface Interaction {
  id: string;
  messageId: number;
  channelId: number;
  buttonId: string;
  /** Fingerprint des Drückenden */
  user: string;
  /** eingegebener Text bei Buttons mit `input` */
  value?: string;
}

export type MemberRole = 'admin' | 'moderator' | 'user' | 'guest';

/** Schnittstelle zur Chat-Plattform; die Bot-Logik kennt nur diesen Port. */
export interface ChatPort {
  connect(): Promise<void>;
  close(): Promise<void>;
  /** liefert die ID der gesendeten Nachricht; `alarm`: Alarm-Priorität (Piscord-Fähigkeit `alarms`) */
  send(
    channelId: number,
    content: string,
    extra?: { cards?: Card[]; alarm?: boolean; buttons?: Button[][]; attachments?: string[] },
  ): Promise<number>;
  /** lädt eine Datei für `send { attachments }` hoch; liefert die Anhang-ID */
  upload(channelId: number, file: { name: string; mime: string; data: Uint8Array }): Promise<string>;
  /**
   * ändert den Inhalt einer eigenen Nachricht (löst keinen neuen Web Push aus);
   * `cards` ersetzt die Karten, ohne `extra` bleiben vorhandene Karten unverändert;
   * `buttons` ersetzt die Buttons, `null` entfernt sie, fehlt es, bleiben sie;
   * `attachments` ersetzt die Anhänge (IDs aus `upload`, Fähigkeit `editAttachments`), fehlt es, bleiben sie
   */
  edit(
    messageId: number,
    content: string,
    extra?: { cards?: Card[]; buttons?: Button[][] | null; attachments?: string[] },
  ): Promise<void>;
  /** löscht eine eigene Nachricht; Fehler wie bei `edit` mit `code` */
  delete(messageId: number): Promise<void>;
  /** Button-Druck (Piscord `interaction.created`) */
  onInteraction?(cb: (i: Interaction) => void): void;
  /** beantwortet einen Button-Druck (innerhalb von 10 s) mit einer kurzen Rückmeldung für den Drückenden */
  respond?(id: string, text?: string): Promise<void>;
  /** Fähigkeiten des Piscord-Servers aus dem Welcome (`cards`, `alarms`, `buttons`); fehlt die Methode, gilt die Menge als leer */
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
