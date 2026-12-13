// Kommandozeile `bm list|set` (Nacharbeit RCP-0053): der Betreiber sieht und setzt die Battlemetrics-Zuordnung je
// Rust-Server, auch gegen die Sperre der API (`mapping_locked`). Ohne den Dienst, gegen den Datenordner `RC_DATA_DIR`
// (Prüfungen wie `token …`). Die Relay-ID steht nur in der Ausgabe für den Betreiber auf dem Host, nie im Log.
import { eq } from 'drizzle-orm';
import { BattlemetricsApi, parseBmServerRef } from '@rust-companion/core/battlemetrics/api.js';
import { BattlemetricsError } from '@rust-companion/core/battlemetrics/ports.js';
import type { Db } from '@rust-companion/core/db/index.js';
import { bmServers, bmTracked, rustState, servers } from '@rust-companion/core/db/schema.js';
import { neutral } from '@rust-companion/core/rustplus/ports.js';
import { withDataDb } from './tokens.js';

const USAGE = [
  'Aufruf:',
  '  node dist/main.js bm list                          Zuordnungen je Rust-Server (Relay-ID, BM-Server, Einträge)',
  '  node dist/main.js bm set <Relay-ID|aktiv> <BM-ID>  Zuordnung setzen (prüft die ID mit RC_BM_TOKEN)',
  'Datenordner: RC_DATA_DIR',
].join('\n');

const cell = (text: string) => text.replace(/[\p{C}\s]+/gu, ' ').trim();

/** `bm list` und das Schreiben von `bm set` (Name schon geprüft) gegen eine offene Datenbank */
export function runBmCli(
  args: string[],
  db: Db,
  out: (line: string) => void,
  err: (line: string) => void,
  checked?: { bmId: string; name: string },
): number {
  const [command, target] = args;
  if (command === 'list' && args.length === 1) {
    const active = db.select().from(rustState).where(eq(rustState.key, 'activeServer')).get()?.value;
    const relays = new Set<string>([
      ...db
        .select()
        .from(bmServers)
        .all()
        .map((r) => r.relayId),
      ...db
        .selectDistinct({ relayId: bmTracked.relayId })
        .from(bmTracked)
        .all()
        .map((r) => r.relayId)
        .filter((r) => r !== ''),
    ]);
    if (relays.size === 0) {
      err('keine Zuordnungen und keine Einträge');
      return 0;
    }
    out(['Relay-ID', 'Rust-Server', 'Battlemetrics', 'Einträge'].join('\t'));
    for (const relayId of relays) {
      const m = db.select().from(bmServers).where(eq(bmServers.relayId, relayId)).get();
      const name = db.select().from(servers).where(eq(servers.relayId, relayId)).get()?.name;
      const entries = db.select().from(bmTracked).where(eq(bmTracked.relayId, relayId)).all().length;
      out(
        [
          `${relayId}${relayId === active ? ' (aktiv)' : ''}`,
          cell(name ?? '-'),
          m ? `${m.bmId} ${cell(m.name)}` : '-',
          String(entries),
        ].join('\t'),
      );
    }
    return 0;
  }
  if (command === 'set' && args.length === 3 && target && checked) {
    const relayId =
      target === 'aktiv' ? db.select().from(rustState).where(eq(rustState.key, 'activeServer')).get()?.value : target;
    if (!relayId) {
      err('kein aktiver Rust-Server');
      return 1;
    }
    db.insert(bmServers)
      .values({ relayId, bmId: checked.bmId, name: checked.name })
      .onConflictDoUpdate({ target: bmServers.relayId, set: { bmId: checked.bmId, name: checked.name } })
      .run();
    err(`zugeordnet: ${checked.name} (ID ${checked.bmId}); ein laufender Dienst nutzt sie beim nächsten Abruf`);
    return 0;
  }
  err(USAGE);
  return 2;
}

/** `node dist/main.js bm …`; `lookup` prüft die BM-ID (Tests ersetzen es, sonst die echte API mit `RC_BM_TOKEN`) */
export async function bmCommand(
  args: string[],
  env: NodeJS.ProcessEnv,
  out: (line: string) => void,
  err: (line: string) => void,
  uid: number | undefined = process.getuid?.(),
  lookup?: (id: string) => Promise<{ name: string }>,
): Promise<number> {
  let checked: { bmId: string; name: string } | undefined;
  if (args[0] === 'set' && args.length === 3) {
    const id = parseBmServerRef(args[2]!);
    if (!id) {
      err('BM-ID: Zahl oder Adresse …/servers/rust/<ID>');
      return 2;
    }
    const token = env.RC_BM_TOKEN?.trim();
    const find =
      lookup ??
      (token ? async (x: string) => ({ name: (await new BattlemetricsApi(token).server(x)).server.name }) : undefined);
    if (!find) {
      err('Konfigurationsfehler: RC_BM_TOKEN fehlt (zum Prüfen der BM-ID)');
      return 2;
    }
    try {
      checked = { bmId: id, name: neutral((await find(id)).name, 100) };
    } catch (e) {
      err(
        e instanceof BattlemetricsError && e.code === 'NOT_FOUND'
          ? 'Battlemetrics kennt diesen Server nicht'
          : 'Battlemetrics nicht erreichbar',
      );
      return 1;
    }
  }
  return withDataDb(env, err, uid, (db) => runBmCli(args, db, out, err, checked));
}
