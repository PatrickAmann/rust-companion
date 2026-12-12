// Leerer Chat (RCP-0051): Betrieb ohne Piscord. Keine Kanäle, keine Mitglieder, keine Fähigkeiten; Senden,
// Bearbeiten, Löschen und Hochladen bleiben ohne Wirkung. Der Kern bleibt unverändert.
import type { ChatChannel, ChatPort, MemberRole } from '@rust-companion/core/chat.js';

const NONE: ReadonlySet<string> = new Set();

export class NullChat implements ChatPort {
  async connect(): Promise<void> {}
  async close(): Promise<void> {}
  async send(): Promise<number> {
    return 0;
  }
  async upload(): Promise<string> {
    return '';
  }
  async edit(): Promise<void> {}
  async delete(): Promise<void> {}
  capabilities(): ReadonlySet<string> {
    return NONE;
  }
  async openDm(): Promise<number> {
    return 0;
  }
  memberName(): string | undefined {
    return undefined;
  }
  channels(): ChatChannel[] {
    return [];
  }
  memberRole(): MemberRole | undefined {
    return undefined;
  }
  // ohne Piscord gibt es weder Kanallisten noch Nachrichten noch Statuswechsel; die Rückrufe werden nie gerufen
  onChannels(): void {}
  onMessage(): void {}
  onStatus(): void {}
}
