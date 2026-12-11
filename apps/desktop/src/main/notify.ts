// Benachrichtigungen des Betriebssystems und Sprachausgabe: welche Ereignisse melden, hinter einem Port (Tests, Probe-Modus).
import type { NotifySettings } from '../shared/api.js';
import type { JournalEntry } from './journal.js';

export interface Notice {
  title: string;
  body: string;
  /** Ohne Ton */
  silent: boolean;
}

/** Zeigt eine Benachrichtigung des Betriebssystems (Electron `Notification`); im Probe-Modus wird nur mitgezählt */
export interface Notifier {
  show(n: Notice): void;
}

export interface Notifications {
  /** Meldet das Ereignis, wenn seine Art eingeschaltet ist; `server`: Name des Servers */
  event(e: JournalEntry, server: string): void;
  test(): void;
}

export function createNotifications(opts: {
  settings: () => NotifySettings;
  notifier: Notifier;
  /** Text für die Sprachausgabe (die Oberfläche spricht) */
  speak: (text: string) => void;
  /** SteamID des eigenen Accounts: der eigene Tod und das eigene Kommen und Gehen werden nicht gemeldet */
  self: () => string | undefined;
}): Notifications {
  const { settings, notifier, speak, self } = opts;

  function wanted(e: JournalEntry, s: NotifySettings): boolean {
    const type = e.data.type;
    if (e.kind === 'alarm') return true;
    if (e.kind === 'team') {
      if (e.data.steamId !== undefined && e.data.steamId === self()) return false;
      if (type === 'death') return s.death;
      return (type === 'online' || type === 'offline') && s.teamOnline;
    }
    if (e.kind === 'device') return type === 'upkeep' && s.upkeep;
    if (e.kind === 'timer') return type === 'expired' && s.timer;
    if (e.kind === 'tracker') return (type === 'login' || type === 'logout') && s.tracker;
    return false;
  }

  return {
    event(e, server) {
      const s = settings();
      if (!wanted(e, s)) return;
      const message = e.kind === 'alarm' && typeof e.data.message === 'string' ? e.data.message : '';
      notifier.show({ title: e.text, body: [message, server].filter(Boolean).join(' · '), silent: s.silent });
      if (!s.speech) return;
      if (e.kind === 'alarm') speak(`Raid-Alarm ${String(e.data.name ?? '')}`.trim());
      // Timer aus dem Teamchat: den frei gewählten Namen eines Mitspielers spricht die App nicht aus
      else if (e.kind === 'timer')
        speak(e.data.chat === true ? 'Timer abgelaufen' : `Timer ${String(e.data.name ?? '')} abgelaufen`);
    },
    test() {
      const s = settings();
      notifier.show({
        title: 'Test-Benachrichtigung',
        body: 'So meldet rust-companion Alarme und Ereignisse.',
        silent: s.silent,
      });
      if (s.speech) speak('Raid-Alarm Test');
    },
  };
}
