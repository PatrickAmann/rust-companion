// Vergleich zweier Team-Stände für das Ereignisprotokoll. Eigene, kleine Fassung der Regeln aus
// `packages/core/src/team.ts` (dort an `ChatPort` und Textzeilen mit Uhrzeit gebunden).
import type { TeamMemberSummary } from '../shared/api.js';

export interface TeamChange {
  type: 'join' | 'leave' | 'name' | 'online' | 'offline' | 'death' | 'respawn' | 'leader';
  steamId: string;
  name: string;
  text: string;
  /** Nur `death`: Planquadrat oder `null` */
  grid?: string | null;
  /** Nur `death`: Ort in Spielkoordinaten, wenn bekannt */
  x?: number;
  y?: number;
}

/** Änderungen von `prev` nach `next`; Namen sind schon gekürzt und druckbar (`parseTeam`) */
export function diffTeam(prev: TeamMemberSummary[], next: TeamMemberSummary[]): TeamChange[] {
  const before = new Map(prev.map((m) => [m.steamId, m]));
  const out: TeamChange[] = [];
  const push = (type: TeamChange['type'], m: TeamMemberSummary, text: string, extra?: Partial<TeamChange>) =>
    out.push({ type, steamId: m.steamId, name: m.name, text, ...extra });
  for (const m of next) if (!before.has(m.steamId)) push('join', m, `${m.name} ist dem Team beigetreten`);
  for (const m of prev) {
    if (!next.some((n) => n.steamId === m.steamId)) push('leave', m, `${m.name} hat das Team verlassen`);
  }
  for (const m of next) {
    const old = before.get(m.steamId);
    if (!old) continue;
    if (m.name !== old.name) push('name', m, `${old.name} heißt jetzt ${m.name}`);
    if (m.online !== old.online)
      push(m.online ? 'online' : 'offline', m, `${m.name} ist ${m.online ? 'online' : 'offline'}`);
    if ((old.alive && !m.alive) || m.deathAt > old.deathAt) {
      // schon wieder am Leben: der Ort des Todes ist der vorige Stand
      const at = m.alive || m.x === null || m.y === null ? old : m;
      const grid = (m.alive ? old.grid : (m.grid ?? old.grid)) ?? null;
      push('death', m, `${m.name} ist gestorben (${grid ?? 'Position unbekannt'})`, {
        grid,
        ...(at.x !== null && at.y !== null && { x: at.x, y: at.y }),
      });
    }
    if ((!old.alive && m.alive) || (m.alive && m.spawnAt > old.spawnAt)) push('respawn', m, `${m.name} ist respawnt`);
  }
  const leader = next.find((m) => m.leader);
  if (leader && prev.find((m) => m.leader)?.steamId !== leader.steamId && prev.length > 0) {
    push('leader', leader, `${leader.name} ist jetzt Teamleader`);
  }
  return out;
}
