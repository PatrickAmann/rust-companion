// Befehlsübersicht `!rust help`: Karten (je Gruppe eine) oder Text mit gleichem Inhalt.
import type { Card } from './chat.js';
import type { ChannelRole } from './channels.js';

export interface HelpOptions {
  bm: boolean;
  /** API des Companion-Servers läuft (RCP-0053: Tracken in der App); ohne Angabe: aus */
  trackerApi?: boolean;
  channels: { role: ChannelRole; name: string | undefined }[];
}

const cmd = (command: string, description: string, admin = false): string =>
  `\`${command}\` – ${description}${admin ? ' (Admins/Mods)' : ''}`;

const WRITES: Record<ChannelRole, string> = {
  info: 'Server, Team',
  alarme: 'Raid-Alarme',
  events: 'Kartenereignisse, Login/Logout getrackter Spieler',
  geraete: 'Geräte-Karten',
  team: 'Team-Ereignisse und Teamchat',
};

/** Gruppen in fester Reihenfolge: Titel und Zeilen */
function groups(opts: HelpOptions): { title: string; lines: string[] }[] {
  // RCP-0053: Tracken und Zuordnen geschehen in der App, Piscord zeigt nur an
  const battlemetrics = opts.bm
    ? [
        cmd('!rust players', 'Spieler des Servers laut Battlemetrics'),
        cmd('!rust tracked', 'getrackte Spieler und Gruppen'),
        opts.trackerApi
          ? 'Tracken und die Battlemetrics-Zuordnung geschehen in der App (Spieler & Tracker).'
          : 'Tracken geschieht in der App und braucht die API des Companion-Servers (RC_API_LISTEN).',
      ]
    : ['Battlemetrics ist nicht eingerichtet (RC_BM_TOKEN fehlt).'];
  return [
    {
      title: 'Kopplung',
      lines: [
        'Nur per DM.',
        cmd('!rust link', 'Rust+-Konto koppeln'),
        cmd('!rust unlink', 'Kopplung lösen'),
        cmd('!rust accounts', 'gekoppelte Konten zeigen'),
      ],
    },
    {
      title: 'Server',
      lines: [
        cmd('!rust status', 'Zustand des Bots'),
        cmd('!rust server', 'Server auflisten'),
        cmd('!rust karte', 'Kartenbild des aktiven Servers'),
        cmd('!time', 'Uhrzeit im Spiel und Zeit bis Tag/Nacht'),
        cmd('!rust server use <n>', 'aktiven Server wählen', true),
        cmd('!rust main @Mitglied', 'Haupt-Account festlegen', true),
      ],
    },
    { title: 'Battlemetrics', lines: battlemetrics },
    {
      title: 'Geräte',
      lines: [
        cmd('!rust geraete', 'Geräte des aktiven Servers auflisten'),
        cmd('!rust geraet <n> name <Name>', 'Gerät umbenennen', true),
        cmd('!rust geraet <n> entfernen', 'Gerät entfernen', true),
      ],
    },
    { title: 'Alarm', lines: [cmd('!rust alarm test', 'Test-Alarm senden', true)] },
    {
      title: 'Einrichtung',
      lines: [
        cmd('!rust setup [<rolle> …]', 'diesen Kanal einer Rolle zuordnen', true),
        cmd('!rust help', 'diese Übersicht'),
      ],
    },
    {
      title: 'Kanäle',
      lines: [
        ...opts.channels.map((c) =>
          c.name === undefined
            ? `${c.role}: fehlt (Kanal rust-${c.role} anlegen oder !rust setup ${c.role})`
            : `${c.role}: #${c.name}`,
        ),
        `Der Bot schreibt dort selbst: ${opts.channels.map((c) => `${c.role}: ${WRITES[c.role]}`).join('; ')}.`,
      ],
    },
  ];
}

export function helpCards(opts: HelpOptions): Card[] {
  return groups(opts).map((g) => ({ title: g.title, text: g.lines.join('\n'), tone: 'info' }));
}

export function helpText(opts: HelpOptions): string {
  return groups(opts)
    .map((g) => `${g.title}\n${g.lines.join('\n')}`)
    .join('\n\n');
}
