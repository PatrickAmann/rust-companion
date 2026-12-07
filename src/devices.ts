// Geräte-Kanal: je gekoppeltem Gerät des aktiven Servers eine Karte (bzw. Text) im Kanal `geraete`, mit Buttons zum Schalten.
import { and, asc, eq, ne, sql } from 'drizzle-orm';
import { cardModes, fitCards } from './cards.js';
import type { Button, Card, CardField, ChatPort, Interaction } from './chat.js';
import type { Db } from './db/index.js';
import { devices } from './db/schema.js';
import type { Log } from './log.js';
import { clipUnits, neutral, printable } from './rustplus/ports.js';
import type { ServerLink } from './servers.js';

const SWITCH_WAIT_MS = 8_000;
const POLL_MS = 100;
const BUTTON_ID = /^geraet:(\d+):(an|aus|name|entfernen)$/;

type Row = typeof devices.$inferSelect;

interface Stand {
  value: boolean;
  items: number;
  quantity: number;
  capacity: number;
  /** Unix-Sekunden, 0 = kein Schutz */
  protectionExpiry: number;
}

interface State {
  stand?: Stand;
  unreachable: boolean;
}

export interface DeviceInfo {
  /** 1-basiert, Reihenfolge der Kopplung */
  number: number;
  type: string;
  /** `alias ?? name` */
  name: string;
}

export interface Devices {
  /** Siehe `App.devicesTick`; Ticks, Broadcasts und Auffrischungen laufen nacheinander */
  tick(): Promise<void>;
  /** Verarbeitet einen Broadcast der Verbindung zum aktiven Server (nur `entityChanged`) */
  broadcast(b: Record<string, unknown>): void;
  /** Raid-Alarm-Push: Smart Alarm mit diesem Kopplungsnamen wurde ausgelöst */
  alarmed(relayId: string, name: string, at: number): void;
  /** Button-Druck; beantwortet ihn immer, ohne auf die Warteschlange zu warten */
  press(i: Interaction): Promise<void>;
  /** Geräte des aktiven Servers */
  list(): DeviceInfo[];
  /** Gibt einem Gerät einen Namen und frischt die Karte auf; `undefined` bei unbekannter Nummer */
  rename(n: number, alias: string): Promise<DeviceInfo | undefined>;
  /** Entfernt Gerät und Nachricht; `undefined` bei unbekannter Nummer */
  remove(n: number): Promise<DeviceInfo | undefined>;
}

const num = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};
const grouped = new Intl.NumberFormat('de-DE');

const codeOf = (e: unknown) => (e as { code?: unknown } | null)?.code;
/** Die Nachricht ist weg; `FORBIDDEN` gilt auch beim Löschen (z. B. fremder Karten) als gelöscht */
const isGone = (e: unknown) => codeOf(e) === 'NOT_FOUND' || codeOf(e) === 'FORBIDDEN';

export function createDevices(opts: {
  db: Db;
  chat: ChatPort;
  servers: ServerLink;
  channelFor: () => number | undefined;
  formatDuration: (ms: number) => string;
  now: () => number;
  timeZone: string;
  log: Log;
  isStaff: (fingerprint: string) => boolean;
}): Devices {
  const { db, chat, servers, channelFor, formatDuration, now, timeZone, log, isStaff } = opts;
  const dateParts = new Intl.DateTimeFormat('de-DE', {
    timeZone,
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const dateText = (ms: number) => {
    const p = Object.fromEntries(dateParts.formatToParts(ms).map((x) => [x.type, x.value]));
    return `${p.day}.${p.month}. ${p.hour}:${p.minute}`;
  };

  const states = new Map<string, State>();
  /** zuletzt gesendeter Inhalt je Gerät; ohne Eintrag wird beim nächsten Abgleich bearbeitet */
  const sent = new Map<string, string>();
  let queue: Promise<void> = Promise.resolve();

  const keyOf = (r: { relayId: string; entityId: string }) => `${r.relayId}:${r.entityId}`;
  const failed = (what: string) => (e: unknown) => log('devices', `${what} fehlgeschlagen: ${String(e)}`);
  const rowsOf = (relayId: string): Row[] =>
    db
      .select()
      .from(devices)
      .where(eq(devices.relayId, relayId))
      .orderBy(asc(sql`rowid`))
      .all();
  const displayName = (r: Row) => neutral(r.alias ?? r.name, 100);
  const infoOf = (r: Row, i: number): DeviceInfo => ({ number: i + 1, type: r.type, name: displayName(r) });
  const reason = () =>
    servers
      .statusLines()
      .find((l) => l.startsWith('Rust+: '))
      ?.slice('Rust+: '.length) ?? 'nicht verbunden';

  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = queue.then(task);
    queue = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  function parse(payload: unknown): Stand {
    const p = (payload ?? {}) as Record<string, unknown>;
    const items = Array.isArray(p.items) ? (p.items as Record<string, unknown>[]) : [];
    return {
      value: p.value === true,
      items: items.length,
      quantity: items.reduce((sum, i) => sum + num(i?.quantity), 0),
      capacity: num(p.capacity),
      protectionExpiry: num(p.protectionExpiry),
    };
  }

  function render(row: Row, number: number, channelId: number) {
    const modes = cardModes(chat);
    const state = states.get(keyOf(row));
    const stand = state?.stand;
    const connected = servers.connected();
    const blocked = !connected || state?.unreachable === true;
    const fields: CardField[] = [{ name: 'Typ', value: row.type }];
    if (state?.unreachable) fields.push({ name: 'Zustand', value: 'nicht erreichbar' });
    else if (!stand) fields.push({ name: 'Zustand', value: 'unbekannt' });
    else if (row.type === 'Smart Switch') fields.push({ name: 'Zustand', value: stand.value ? 'an' : 'aus' });
    else if (row.type === 'Smart Alarm') {
      fields.push({ name: 'Zustand', value: stand.value ? 'ausgelöst' : 'bereit' });
    } else if (row.type === 'Storage Monitor') {
      fields.push({ name: 'Füllstand', value: `${stand.items}/${stand.capacity} Plätze` });
      fields.push({ name: 'Inhalt', value: `${grouped.format(stand.quantity)} Gegenstände` });
      if (stand.protectionExpiry > 0) {
        const left = stand.protectionExpiry * 1000 - now();
        fields.push({ name: 'Schutz', value: left > 0 ? `noch ${formatDuration(left)}` : 'abgelaufen' });
      }
    }
    if (row.type === 'Smart Alarm') {
      fields.push({
        name: 'Zuletzt ausgelöst',
        value: row.lastTriggered === null ? 'noch nie' : dateText(row.lastTriggered),
      });
    }
    if (!connected) fields.push({ name: 'Rust+', value: neutral(reason(), 200) });

    const title = displayName(row);
    const footer = `Gerät ${number}`;
    const tone = blocked
      ? 'warning'
      : row.type === 'Smart Switch' && stand?.value
        ? 'success'
        : row.type === 'Smart Alarm' && stand?.value
          ? 'danger'
          : 'neutral';

    let buttons: Button[][] | undefined;
    if (modes.buttons) {
      const id = (action: string) => `geraet:${row.entityId}:${action}`;
      const row1: Button[] = [];
      if (row.type === 'Smart Switch') {
        if (stand?.value !== true) {
          row1.push({ id: id('an'), label: 'Einschalten', style: 'primary', icon: 'power' });
        }
        if (stand?.value !== false) {
          row1.push({ id: id('aus'), label: 'Ausschalten', style: 'danger', icon: 'power' });
        }
      }
      if (blocked) for (const [k, b] of row1.entries()) row1[k] = { ...b, disabled: true };
      if (modes.buttonInputs) {
        row1.push(
          {
            id: id('name'),
            label: 'Umbenennen',
            icon: 'edit',
            input: { label: 'Neuer Name', maxLength: 50, value: clipUnits(printable(row.alias ?? row.name, 50), 50) },
          },
          {
            id: id('entfernen'),
            label: 'Entfernen',
            style: 'danger',
            icon: 'trash',
            confirm: { text: `${title} wirklich entfernen?`, label: 'Entfernen' },
          },
        );
      }
      buttons = row1.length > 0 ? [row1] : undefined;
    }

    const display = `${modes.cards ? 'cards' : 'text'}${modes.buttons ? '+buttons' : ''}`;
    const content = modes.cards ? '' : [title, ...fields.map((f) => `${f.name}: ${f.value}`), footer].join('\n');
    const cards: Card[] | undefined = modes.cards ? fitCards([{ title, fields, footer, tone }]) : undefined;
    const extra = { ...(cards && { cards }), ...(buttons && { buttons }) };
    // leere Reihe im Button-Modus: beim Bearbeiten alte Buttons entfernen
    const editExtra = { ...extra, ...(modes.buttons && !buttons && { buttons: null }) };
    return {
      channelId,
      display,
      content,
      extra,
      editExtra,
      key: JSON.stringify([channelId, display, content, cards, buttons]),
    };
  }

  const clearMessage = (r: Row) =>
    db
      .update(devices)
      .set({ channelId: null, messageId: null, display: null })
      .where(and(eq(devices.relayId, r.relayId), eq(devices.entityId, r.entityId)))
      .run();

  /** Löscht die Nachricht des Geräts; `NOT_FOUND` gilt als gelöscht. Liefert, ob sie weg ist. */
  async function deleteMessage(r: Row): Promise<boolean> {
    if (r.messageId === null) return true;
    try {
      await chat.delete(r.messageId);
    } catch (e) {
      if (!isGone(e)) {
        log('devices', `Löschen fehlgeschlagen: ${String(e)}`);
        return false;
      }
    }
    sent.delete(keyOf(r));
    return true;
  }

  /** Bearbeitet die Karte des Geräts bei Änderung; sendet neu, wenn sie fehlt oder Kanal bzw. Modus wechseln */
  async function sync(row: Row, number: number, channelId: number): Promise<void> {
    const key = keyOf(row);
    const out = render(row, number, channelId);
    /** alte Nachricht, die nach dem Neusenden noch steht (anderer Kanal oder Modus) */
    let stale: number | undefined;
    if (row.messageId !== null && row.channelId === channelId && row.display === out.display) {
      if (sent.get(key) === out.key) return;
      try {
        await chat.edit(row.messageId, out.content, out.editExtra);
        sent.set(key, out.key);
        return;
      } catch (e) {
        if (!isGone(e)) throw e;
        log('devices', `Nachricht fehlt, sende neu: ${String(e)}`);
      }
    } else if (row.messageId !== null) stale = row.messageId;
    const messageId = await chat.send(channelId, out.content, out.extra);
    const still = db
      .select()
      .from(devices)
      .where(and(eq(devices.relayId, row.relayId), eq(devices.entityId, row.entityId)))
      .get();
    if (!still) {
      // inzwischen entfernt
      await chat.delete(messageId).catch(failed('Löschen'));
      return;
    }
    db.update(devices)
      .set({ channelId, messageId, display: out.display })
      .where(and(eq(devices.relayId, row.relayId), eq(devices.entityId, row.entityId)))
      .run();
    sent.set(key, out.key);
    if (stale !== undefined) {
      await chat.delete(stale).catch((e: unknown) => {
        if (!isGone(e)) failed('Löschen der alten Karte')(e);
      });
    }
  }

  /** Aktuelle Zeile und Nummer; `undefined`, wenn das Gerät nicht mehr zum aktiven Server gehört */
  function current(relayId: string, entityId: string): { row: Row; number: number } | undefined {
    if (servers.active()?.relayId !== relayId) return undefined;
    const rows = rowsOf(relayId);
    const i = rows.findIndex((r) => r.entityId === entityId);
    return i < 0 ? undefined : { row: rows[i]!, number: i + 1 };
  }

  async function syncOne(relayId: string, entityId: string): Promise<void> {
    const channelId = channelFor();
    const found = current(relayId, entityId);
    if (channelId !== undefined && found) await sync(found.row, found.number, channelId);
  }

  /** Holt den Stand eines Geräts; Fehler mit `Relay-Fehler` macht es „nicht erreichbar“, andere lassen den Stand stehen */
  async function fetchState(row: Row): Promise<void> {
    const key = keyOf(row);
    try {
      const res = await servers.request({ entityId: Number(row.entityId), getEntityInfo: {} });
      const payload = (res.entityInfo as { payload?: unknown } | undefined)?.payload;
      states.set(key, { stand: parse(payload), unreachable: false });
    } catch (e) {
      if (String(e instanceof Error ? e.message : e).includes('Relay-Fehler')) {
        states.set(key, { stand: states.get(key)?.stand, unreachable: true });
      } else log('devices', `getEntityInfo für ${row.entityId} fehlgeschlagen: ${String(e)}`);
    }
  }

  async function run(): Promise<void> {
    const channelId = channelFor();
    const server = servers.active();
    if (channelId === undefined || !server) return;
    // Karten von Geräten anderer Server
    for (const r of db
      .select()
      .from(devices)
      .where(and(ne(devices.relayId, server.relayId), sql`${devices.messageId} is not null`))
      .all()) {
      if (await deleteMessage(r)) clearMessage(r);
    }
    if (servers.connected()) {
      for (const row of rowsOf(server.relayId)) {
        await fetchState(row);
        if (servers.active()?.relayId !== server.relayId) return;
      }
    }
    let error: unknown;
    for (const { entityId } of rowsOf(server.relayId)) {
      try {
        await syncOne(server.relayId, entityId);
      } catch (e) {
        failed('Karte')(e);
        error ??= e;
      }
    }
    if (error !== undefined) throw error;
  }

  /** Antwort oder Fehler; nach 8 s (Uhr der App) `Error` */
  function withDeadline<T>(promise: Promise<T>): Promise<T> {
    const started = now();
    let poll: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_, reject) => {
      poll = setInterval(() => now() - started >= SWITCH_WAIT_MS && reject(new Error('Zeitüberschreitung')), POLL_MS);
      poll.unref();
    });
    return Promise.race([promise, deadline]).finally(() => clearInterval(poll));
  }

  /** Setzt den Namen des Geräts (Zeile nach relayId + entityId) */
  function renameEntity(relayId: string, entityId: string, alias: string): void {
    db.update(devices)
      .set({ alias })
      .where(and(eq(devices.relayId, relayId), eq(devices.entityId, entityId)))
      .run();
  }

  /** Löscht die Zeile des Geräts samt Stand; die Nachricht löscht der Aufrufer */
  function removeEntity(relayId: string, entityId: string): void {
    db.delete(devices)
      .where(and(eq(devices.relayId, relayId), eq(devices.entityId, entityId)))
      .run();
    states.delete(keyOf({ relayId, entityId }));
  }

  async function answer(i: Interaction, text: string): Promise<void> {
    await chat.respond?.(i.id, text).catch(failed('Antwort'));
  }

  const self: Devices = {
    tick() {
      return enqueue(run);
    },
    broadcast(b) {
      const changed = b.entityChanged as { entityId?: unknown; payload?: unknown } | undefined;
      const relayId = servers.active()?.relayId;
      if (!changed || !relayId || changed.entityId === undefined) return;
      const entityId = String(changed.entityId);
      void enqueue(async () => {
        const found = current(relayId, entityId);
        if (!found) return;
        const key = keyOf(found.row);
        const stand = parse(changed.payload);
        if (found.row.type === 'Smart Alarm' && stand.value && states.get(key)?.stand?.value !== true) {
          db.update(devices)
            .set({ lastTriggered: now() })
            .where(and(eq(devices.relayId, relayId), eq(devices.entityId, entityId)))
            .run();
        }
        states.set(key, { stand, unreachable: false });
        await syncOne(relayId, entityId);
      }).catch(failed('Broadcast'));
    },
    alarmed(relayId, name, at) {
      void enqueue(async () => {
        const hits = rowsOf(relayId).filter((r) => r.type === 'Smart Alarm' && r.name === name);
        for (const r of hits) {
          db.update(devices)
            .set({ lastTriggered: at })
            .where(and(eq(devices.relayId, relayId), eq(devices.entityId, r.entityId)))
            .run();
          await syncOne(relayId, r.entityId);
        }
      }).catch(failed('Alarm'));
    },
    async press(i) {
      const m = BUTTON_ID.exec(i.buttonId);
      if (!m) return;
      const [, entityId, action] = m as unknown as [string, string, 'an' | 'aus' | 'name' | 'entfernen'];
      const relayId = servers.active()?.relayId;
      const found = relayId === undefined ? undefined : current(relayId, entityId);
      // nur die aktuelle Karte des Geräts zählt
      if (!relayId || !found || found.row.messageId !== i.messageId || i.channelId !== channelFor()) {
        return answer(i, 'Gerät unbekannt.');
      }
      if (action === 'name' || action === 'entfernen') {
        if (!isStaff(i.user)) {
          return answer(i, 'Geräte umbenennen und entfernen dürfen nur Admins und Moderatoren.');
        }
        const n = found.number;
        if (action === 'entfernen') {
          removeEntity(relayId, entityId);
          await deleteMessage(found.row);
          return answer(i, `Gerät ${n} (${displayName(found.row)}) entfernt`);
        }
        const alias = printable(i.value ?? '', 50);
        if (!alias) return answer(i, 'Name fehlt.');
        renameEntity(relayId, entityId, alias);
        await answer(i, `Gerät ${n} heißt jetzt ${neutral(alias, 100)}`);
        void enqueue(() => syncOne(relayId, entityId)).catch(failed('Karte'));
        return;
      }
      if (!servers.connected()) return answer(i, `Nicht geschaltet: ${reason()}`);
      const value = action === 'an';
      try {
        await withDeadline(servers.request({ entityId: Number(entityId), setEntityValue: { value } }));
      } catch (e) {
        const text = String(e instanceof Error ? e.message : e).includes('Relay-Fehler')
          ? 'Gerät nicht erreichbar'
          : 'Server antwortet nicht';
        return answer(i, `Nicht geschaltet: ${text}`);
      }
      await answer(i, `${displayName(found.row)} ist ${value ? 'an' : 'aus'}.`);
      void enqueue(async () => {
        const again = current(relayId, entityId);
        if (!again) return;
        if (servers.connected()) await fetchState(again.row);
        await syncOne(relayId, entityId);
      }).catch(failed('Auffrischen'));
    },
    list() {
      const server = servers.active();
      return server ? rowsOf(server.relayId).map(infoOf) : [];
    },
    rename(n, alias) {
      return enqueue(async () => {
        const server = servers.active();
        const row = server && rowsOf(server.relayId)[n - 1];
        if (!server || !row) return undefined;
        renameEntity(row.relayId, row.entityId, alias);
        await syncOne(server.relayId, row.entityId).catch(failed('Karte'));
        return infoOf({ ...row, alias }, n - 1);
      });
    },
    remove(n) {
      return enqueue(async () => {
        const server = servers.active();
        const row = server && rowsOf(server.relayId)[n - 1];
        if (!server || !row) return undefined;
        await deleteMessage(row);
        removeEntity(row.relayId, row.entityId);
        return infoOf(row, n - 1);
      });
    },
  };
  return self;
}
