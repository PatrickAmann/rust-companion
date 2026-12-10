import { eq, sql } from 'drizzle-orm';
import type { Db } from '@rust-companion/core/db/index.js';
import { devices, rustState, serverPlayers, servers } from '@rust-companion/core/db/schema.js';
import type { ServerSummary } from '../shared/api.js';

/** Gekoppelte Server in der Reihenfolge der Kopplung; ohne Tokens. */
export function listServers(db: Db): ServerSummary[] {
  const active = db.select().from(rustState).where(eq(rustState.key, 'activeServer')).get()?.value;
  const count = (table: typeof devices | typeof serverPlayers) =>
    new Map(
      db
        .select({ relayId: table.relayId, n: sql<number>`count(*)` })
        .from(table)
        .groupBy(table.relayId)
        .all()
        .map((r) => [r.relayId, r.n]),
    );
  const deviceCount = count(devices);
  const accountCount = count(serverPlayers);
  return db
    .select()
    .from(servers)
    .orderBy(servers.id)
    .all()
    .map((s) => ({
      id: s.id,
      relayId: s.relayId,
      name: s.name,
      devices: deviceCount.get(s.relayId) ?? 0,
      accounts: accountCount.get(s.relayId) ?? 0,
      active: active === s.relayId,
    }));
}
