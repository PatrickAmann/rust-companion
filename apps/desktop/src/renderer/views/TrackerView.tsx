// Ansicht „Spieler & Tracker“ (RCP-0041, RCP-0051, RCP-0053; seit RCP-0061 nur noch mit Companion-Server): die Liste
// des aktiven Rust-Servers am Companion-Server mit den Einträgen der Teammitglieder, Gruppen, Online-Liste, Zuordnung
// des Battlemetrics-Servers und dem Verlauf je Spieler. Ohne Anmeldung per Steam nur eine Erklärung; ist der Server
// nicht erreichbar, bleibt der letzte Stand mit Alter und Grund stehen.
import {
  IconArrowsExchange,
  IconCalendarTime,
  IconChartBar,
  IconLink,
  IconRadar,
  IconRoute,
  IconSearch,
  IconServerBolt,
  IconTrash,
  IconUserPlus,
  IconUsersGroup,
} from '@tabler/icons-react';
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type {
  ActionResult,
  BmSearchResult,
  CompanionMissing,
  TrackerGroup,
  TrackerHistory,
  TrackerLookup,
  TrackerMember,
  TrackerRemoteState,
  TrackerState,
} from '../../shared/api.js';
import { useNow, when } from '../alarms.js';
import { duration, Notice, SkelLines, STAMP } from '../ui.js';

const POLL_MS = 10_000;
/** Meldet der Hauptprozess Änderungen dicht hintereinander, lädt die Ansicht frühestens so oft neu */
const RELOAD_MIN_MS = 5_000;
const ONLINE_SHOWN = 100;
const GROUP_MAX = 32;
const WEEKDAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
/** Ab so viel beobachteter Zeit zeigt ein Feld des Rasters einen Anteil */
const CELL_MIN_MS = 10 * 60_000;

/** Letzter Stand des Hauptprozesses: bei `rc:changed` und alle 10 s (der Server wird höchstens im eigenen Takt gefragt) */
function useTracker(): { data: TrackerState | undefined; reload: () => void } {
  const [data, setData] = useState<TrackerState>();
  const last = useRef(0);
  /** Der erste Abruf sagt dem Hauptprozess, dass die Ansicht geöffnet wurde (Companion-Server: sofort fragen) */
  const opened = useRef(true);
  const load = useCallback(() => {
    last.current = Date.now();
    const open = opened.current;
    opened.current = false;
    // `viewing`: der Abruf kommt aus der offenen Ansicht (nur dann holt die App die Online-Liste vom Server)
    window.rc.tracker(open, true).then(setData, () => undefined);
  }, []);
  useEffect(() => {
    load();
    let pending: ReturnType<typeof setTimeout> | undefined;
    // `rc:changed` kommt von allen Modulen der App: gedrosselt nachladen, die letzte Meldung geht nicht verloren
    const off = window.rc.onChanged(() => {
      if (pending !== undefined) return;
      const wait = RELOAD_MIN_MS - (Date.now() - last.current);
      if (wait <= 0) return load();
      pending = setTimeout(() => {
        pending = undefined;
        load();
      }, wait);
    });
    const timer = setInterval(load, POLL_MS);
    return () => {
      off();
      clearInterval(timer);
      clearTimeout(pending);
    };
  }, [load]);
  return { data, reload: load };
}

/** Spielzeit in Stunden und Minuten (ohne Tage, damit Wochen vergleichbar bleiben) */
function hours(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  const h = Math.floor(minutes / 60);
  return h > 0 ? (minutes % 60 ? `${h} h ${minutes % 60} min` : `${h} h`) : `${minutes} min`;
}

type Run = (action: Promise<ActionResult>, onOk?: () => void) => void;

function age(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  return s < 90 ? `vor ${s} s` : `vor ${duration(now - at)}`;
}

function GroupInput(props: {
  value: string;
  groups: TrackerGroup[];
  onChange: (v: string) => void;
  testid: string;
  listId: string;
}) {
  return (
    <>
      <input
        className="input"
        value={props.value}
        maxLength={GROUP_MAX}
        placeholder="Gruppe, z. B. Nachbarn Ost"
        aria-label="Gruppe"
        list={props.listId}
        data-testid={props.testid}
        onChange={(e) => props.onChange(e.target.value)}
      />
      <datalist id={props.listId}>
        {props.groups.map((g) => (
          <option key={g.key} value={g.name} />
        ))}
      </datalist>
    </>
  );
}

/** Zuordnung des aktiven Rust-Servers zu einem Battlemetrics-Server am Companion-Server: Suche nach Namen oder ID */
function Mapping(props: { state: TrackerState; run: Run; remote: TrackerRemoteState }) {
  const { state, run, remote } = props;
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(state.server ?? '');
  const [found, setFound] = useState<BmSearchResult>();
  const [busy, setBusy] = useState(false);
  const open = editing || !state.mapping;
  const direct = /^\s*(\d+|https?:\/\/\S+)\s*$/.test(text);
  const assign = (ref: string) =>
    run(window.rc.assignBmServer(ref), () => {
      setEditing(false);
      setFound(undefined);
    });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (direct) return assign(text.trim());
    setBusy(true);
    window.rc
      .searchBmServers(text)
      .then(setFound, (err: unknown) => setFound({ ok: false, text: err instanceof Error ? err.message : String(err) }))
      .finally(() => setBusy(false));
  };
  return (
    <div className="panel" data-testid="tracker-mapping">
      <h2>
        <IconLink size={16} stroke={1.75} aria-hidden="true" />
        Battlemetrics-Server
      </h2>
      {state.mapping ? (
        <div className="line flat">
          <div className="grow sel" data-testid="tracker-mapped">
            {state.mapping.name} <span className="m">ID {state.mapping.bmId}</span>
          </div>
          {!editing ? (
            <button type="button" className="link" data-testid="mapping-edit" onClick={() => setEditing(true)}>
              Ändern
            </button>
          ) : null}
        </div>
      ) : (
        <div className="k">
          Diesem Rust-Server ist am Companion-Server noch kein Battlemetrics-Server zugeordnet. Beim ersten Tracken
          sucht der Server selbst nach dem Namen (genau ein Treffer gilt); sonst suche ihn hier oder trage seine ID ein.
        </div>
      )}
      {state.mapping && remote.observed !== null ? (
        <div className="m" data-testid="tracker-observed">
          {remote.observed
            ? 'Der Companion-Server fragt diesen Server rund um die Uhr ab.'
            : 'Der Companion-Server fragt diesen Server gerade nicht regelmäßig ab (noch keine Einträge).'}
        </div>
      ) : null}
      {open ? (
        <>
          <form className="tform" onSubmit={submit}>
            <input
              className="input"
              value={text}
              maxLength={200}
              spellCheck={false}
              placeholder="Servername, BM-Server-ID oder Adresse …/servers/rust/<ID>"
              aria-label="Servername, ID oder Adresse"
              data-testid="mapping-input"
              onChange={(e) => setText(e.target.value)}
            />
            <button
              type="submit"
              className="btn sm pri"
              disabled={busy || text.trim().length < (direct ? 1 : 3)}
              data-testid="mapping-submit"
            >
              {direct ? 'Zuordnen' : 'Suchen'}
            </button>
            {state.mapping ? (
              <button type="button" className="btn sm" onClick={() => setEditing(false)}>
                Abbrechen
              </button>
            ) : null}
          </form>
          {found && !found.ok ? (
            <div className="m warn" role="status" data-testid="mapping-note">
              {found.text}
            </div>
          ) : null}
          {found?.ok && found.servers.length === 0 ? (
            <div className="m" role="status" data-testid="mapping-note">
              Kein Server mit diesem Namen gefunden.
            </div>
          ) : null}
          {found?.ok
            ? found.servers.map((s) => (
                <div className="line" key={s.id} data-testid="mapping-hit">
                  <div className="grow">
                    <div className="sel">{s.name}</div>
                    <div className="m">
                      ID {s.id} · {s.players} von {s.maxPlayers} online
                    </div>
                  </div>
                  <button type="button" className="btn sm" onClick={() => assign(s.id)}>
                    Zuordnen
                  </button>
                </div>
              ))
            : null}
          <div className="m">
            Suche und Zuordnung laufen über den Companion-Server (sein Battlemetrics-Token); die Zuordnung gilt für alle
            auf diesem Rust-Server.
          </div>
        </>
      ) : null}
    </div>
  );
}

function level(online: number, observed: number): string {
  if (observed < CELL_MIN_MS) return 'nd';
  const share = online / observed;
  return share <= 0 ? 'h0' : share < 0.25 ? 'h1' : share < 0.5 ? 'h2' : share < 0.75 ? 'h3' : 'h4';
}

const weekLabel = (start: string) => `ab ${start.slice(8, 10)}.${start.slice(5, 7)}.`;

/** Verlauf eines Spielers: Spielzeit je Woche und Raster Wochentag × Uhrzeit */
function History(props: {
  playerId: string;
  stamp: number | null;
  now: number;
  onClose: () => void;
  /** Eintrag der Liste zu diesem Spieler und seine Gruppen (RCP-0066): Zustand als Kopf über dem Verlauf */
  member?: TrackerMember;
  groups?: string[];
}) {
  const { playerId, stamp, now, member } = props;
  const [data, setData] = useState<TrackerHistory | null>();
  useEffect(() => {
    let live = true;
    window.rc.trackerHistory(playerId).then(
      (h) => live && setData(h),
      () => live && setData(null),
    );
    return () => {
      live = false;
    };
    // `stamp`: jeder neue Abruf schreibt den Verlauf fort
  }, [playerId, stamp]);
  const max = Math.max(1, ...(data?.weeks.map((w) => w.onlineMs) ?? []));
  return (
    <div className="panel" data-testid="tracker-history">
      <h2 className="withbtn">
        <span>
          <IconCalendarTime size={16} stroke={1.75} aria-hidden="true" />
          Verlauf{data ? `: ${data.name}` : ''}
        </span>
        <button type="button" className="link" onClick={props.onClose}>
          Schließen
        </button>
      </h2>
      {member ? (
        <div className="histstate" data-testid="history-status">
          <div className={`big${member.online ? ' on' : ''}`}>
            {member.online
              ? member.since !== null
                ? `online seit ${member.known ? '' : 'mind. '}${duration(now - member.since)}`
                : 'online'
              : 'offline'}
          </div>
          <div className="k">
            {[
              props.groups?.join(', '),
              member.lastLogin !== null ? `letzter Login ${when(member.lastLogin, now)}` : null,
              `diese Woche ${hours(member.weekMs)}`,
            ]
              .filter(Boolean)
              .join(' · ')}
          </div>
        </div>
      ) : null}
      {data === undefined ? (
        <SkelLines rows={3} />
      ) : data === null ? (
        <div className="k">Für diesen Spieler gibt es keinen Verlauf.</div>
      ) : data.since === null ? (
        <div className={`k${data.problem ? ' warn' : ''}`} data-testid="history-empty">
          {data.problem ??
            'Der Companion-Server hat diesen Spieler noch nicht beobachtet. Der Verlauf beginnt mit seinem nächsten Abruf.'}
        </div>
      ) : (
        <>
          <div className="k" data-testid="history-coverage">
            Vom Companion-Server beobachtet seit {when(data.since, now)}: {hours(data.observedMs)}, davon{' '}
            {hours(data.onlineMs)} online. Der Server beobachtet rund um die Uhr, auch wenn diese App nicht läuft;
            Zeiten, in denen er selbst ausfiel, fehlen.
          </div>
          <h2 className="sub2">Spielzeit je Woche</h2>
          <div className="weeks" data-testid="history-weeks">
            {data.weeks.map((w) => (
              <div className="wk" key={w.start} data-testid="history-week">
                <span className="m">{weekLabel(w.start)}</span>
                <svg className="wkbar" role="img" aria-label={`${hours(w.onlineMs)} online`}>
                  <title>
                    Woche {weekLabel(w.start)}: {hours(w.onlineMs)} online, {hours(w.observedMs)} beobachtet
                  </title>
                  <rect className="track" width="100%" height="100%" rx="3" />
                  {w.onlineMs > 0 ? (
                    <rect className="fill" width={`${Math.max(1, (w.onlineMs / max) * 100)}%`} height="100%" rx="3" />
                  ) : null}
                </svg>
                <span className="v">{w.observedMs > 0 ? hours(w.onlineMs) : '—'}</span>
                <span className="m">{w.observedMs > 0 ? `beobachtet ${hours(w.observedMs)}` : 'nicht beobachtet'}</span>
              </div>
            ))}
          </div>
          <h2 className="sub2">
            Wann online? <span className="m">Wochentag × Uhrzeit, Ortszeit, letzte {data.weeks.length} Wochen</span>
          </h2>
          <div
            className="heat"
            role="table"
            aria-label="Online-Anteil je Wochentag und Stunde"
            data-testid="history-heat"
          >
            <span />
            {Array.from({ length: 24 }, (_, h) => (
              <span className="hh" key={h} aria-hidden="true">
                {h % 3 === 0 ? h : ''}
              </span>
            ))}
            {WEEKDAYS.map((day, d) => (
              <div className="hrow" role="row" key={day}>
                <span className="hd" role="rowheader">
                  {day}
                </span>
                {Array.from({ length: 24 }, (_, h) => {
                  const on = data.online[d]?.[h] ?? 0;
                  const seen = data.observed[d]?.[h] ?? 0;
                  const cls = level(on, seen);
                  const label =
                    cls === 'nd'
                      ? `${day} ${h} Uhr: nicht beobachtet`
                      : `${day} ${h} Uhr: ${duration(on)} online von ${duration(seen)} beobachtet (${Math.round((on / seen) * 100)} %)`;
                  return <span className={`hc ${cls}`} role="cell" key={h} title={label} aria-label={label} />;
                })}
              </div>
            ))}
          </div>
          <div className="heatkey m" aria-hidden="true">
            <span className="hc nd" /> nicht beobachtet
            <span className="hc h0" /> nie online
            <span className="hc h1" />
            <span className="hc h2" />
            <span className="hc h3" />
            <span className="hc h4" /> fast immer online
          </div>
          <div className="m">
            Anteil der beobachteten Zeit, in der der Spieler online war. Aufbewahrt werden {data.keepDays} Tage.
          </div>
        </>
      )}
    </div>
  );
}

function MemberRow(props: {
  m: TrackerMember;
  group: TrackerGroup;
  groups: TrackerGroup[];
  now: number;
  selected: boolean;
  onSelect: () => void;
  run: Run;
}) {
  const { m, group, now, run } = props;
  const cols = 6;
  const others = (m.owners ?? []).map((o) => (o === 'self' ? 'du' : o));
  const [mode, setMode] = useState<'move' | 'remove'>();
  const [target, setTarget] = useState('');
  // online mit bekanntem Beginn: der Login laut Battlemetrics; sonst der Beginn der letzten beobachteten Sitzung
  const login = m.online && m.known && m.since !== null ? m.since : m.lastLogin;
  return (
    <>
      <tr data-testid="tracked" data-player={m.id} className={props.selected ? 'cur' : undefined}>
        <td className="sel">
          {m.name}
          {(m.owner && m.owner !== 'self') || m.origin === 'bot' || m.origin === 'cli' ? (
            <div className="owners">
              {m.owner && m.owner !== 'self' ? (
                <span className="badge" data-testid="tracked-owner" title={`Getrackt von: ${others.join(', ')}`}>
                  von {m.owner}
                </span>
              ) : null}
              {m.origin === 'bot' || m.origin === 'cli' ? (
                <span
                  className="badge"
                  data-testid="tracked-origin"
                  title={
                    m.origin === 'bot'
                      ? 'Stammt aus der früheren Liste des Bots (mit !rust track in Piscord angelegt).'
                      : 'Mit einem Geräte-Token von der Kommandozeile des Servers angelegt.'
                  }
                >
                  {m.origin === 'bot' ? 'über Piscord' : 'über Kommandozeile'}
                </span>
              ) : null}
            </div>
          ) : null}
        </td>
        <td className={m.online ? 'ok' : 'k'} data-testid="tracked-status">
          {m.online ? 'online' : m.lastSeen !== null ? `offline · seit ${when(m.lastSeen, now)}` : 'offline'}
        </td>
        <td>{m.online && m.since !== null ? `${m.known ? '' : 'mind. '}${duration(now - m.since)}` : '—'}</td>
        <td data-testid="tracked-login">{login !== null ? when(login, now) : '—'}</td>
        <td data-testid="tracked-week">{m.weekMs > 0 ? hours(m.weekMs) : '—'}</td>
        <td className="n acts-cell">
          <button
            type="button"
            className="link"
            data-testid="tracked-history"
            title="Verlauf"
            aria-label={`Verlauf von ${m.name}`}
            onClick={props.onSelect}
          >
            <IconChartBar size={16} stroke={1.75} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="link"
            data-testid="tracked-move"
            title="Gruppe am Companion-Server ändern"
            aria-label={`${m.name} verschieben`}
            onClick={() => setMode('move')}
          >
            <IconArrowsExchange size={16} stroke={1.75} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="link"
            data-testid="tracked-remove"
            title="Am Companion-Server nicht mehr tracken"
            aria-label={`${m.name} entfernen`}
            onClick={() => setMode('remove')}
          >
            <IconTrash size={16} stroke={1.75} aria-hidden="true" />
          </button>
        </td>
      </tr>
      {mode ? (
        <tr>
          <td colSpan={cols}>
            {mode === 'move' ? (
              <form
                className="tform flat"
                onSubmit={(e) => {
                  e.preventDefault();
                  run(window.rc.moveTrackedPlayer(m.id, group.key, target), () => setMode(undefined));
                }}
              >
                <GroupInput
                  value={target}
                  groups={props.groups}
                  onChange={setTarget}
                  testid="move-group"
                  listId={`mv-${group.key}-${m.id}`}
                />
                <button type="submit" className="btn sm pri" disabled={!target.trim()} data-testid="move-confirm">
                  Gruppe ändern
                </button>
                <button type="button" className="btn sm" onClick={() => setMode(undefined)}>
                  Abbrechen
                </button>
              </form>
            ) : (
              <div className="acts flat">
                <span className="k">
                  {m.name} am Companion-Server nicht mehr tracken (aus allen Gruppen)? Das entfernt auch die Einträge
                  deiner Teammitglieder für diesen Spieler; den Verlauf löscht der Server beim nächsten Aufräumen.
                </span>
                <button
                  type="button"
                  className="btn sm danger"
                  data-testid="remove-confirm"
                  onClick={() => run(window.rc.untrackPlayer(m.id, group.key), () => setMode(undefined))}
                >
                  Wirklich entfernen
                </button>
                <button type="button" className="btn sm" onClick={() => setMode(undefined)}>
                  Abbrechen
                </button>
              </div>
            )}
          </td>
        </tr>
      ) : null}
    </>
  );
}

function Group(props: {
  group: TrackerGroup;
  groups: TrackerGroup[];
  now: number;
  selected: string | undefined;
  onSelect: (id: string) => void;
  run: Run;
  /** Gruppen umbenennen und entfernen geht am Server (seit RCP-0053; ältere Server nicht) */
  editable: boolean;
}) {
  const { group, run, editable } = props;
  const [mode, setMode] = useState<'rename' | 'remove'>();
  const [name, setName] = useState(group.name);
  const online = group.members.filter((m) => m.online).length;
  return (
    <div className="panel" data-testid="tracker-group" data-group={group.key}>
      <h2 className="withbtn">
        <span>
          <IconRadar size={16} stroke={1.75} aria-hidden="true" />
          Gruppe „{group.name}“{' '}
          <span className={`badge${online > 0 ? ' bad' : ''}`} data-testid="group-online">
            {online} von {group.members.length} online
          </span>
        </span>
        {!editable ? null : (
          <span className="devacts nowrap">
            <button
              type="button"
              className="link"
              data-testid="group-rename"
              onClick={() => {
                setName(group.name);
                setMode('rename');
              }}
            >
              Umbenennen
            </button>
            <button type="button" className="link" data-testid="group-remove" onClick={() => setMode('remove')}>
              Entfernen
            </button>
          </span>
        )}
      </h2>
      {mode === 'rename' ? (
        <form
          className="tform"
          onSubmit={(e) => {
            e.preventDefault();
            run(window.rc.renameTrackerGroup(group.key, name), () => setMode(undefined));
          }}
        >
          <input
            className="input"
            value={name}
            maxLength={GROUP_MAX}
            aria-label="Name der Gruppe"
            data-testid="group-name"
            onChange={(e) => setName(e.target.value)}
          />
          <button type="submit" className="btn sm pri" disabled={!name.trim()} data-testid="group-rename-save">
            Speichern
          </button>
          <button type="button" className="btn sm" onClick={() => setMode(undefined)}>
            Abbrechen
          </button>
        </form>
      ) : mode === 'remove' ? (
        <div className="acts flat">
          <span className="k">
            Gruppe „{group.name}“ mit {group.members.length} Spielern am Companion-Server entfernen? Das entfernt alle
            Einträge der Gruppe, die du siehst, auch die deiner Teammitglieder.
          </span>
          <button
            type="button"
            className="btn sm danger"
            data-testid="group-remove-confirm"
            onClick={() => run(window.rc.removeTrackerGroup(group.key), () => setMode(undefined))}
          >
            Wirklich entfernen
          </button>
          <button type="button" className="btn sm" onClick={() => setMode(undefined)}>
            Abbrechen
          </button>
        </div>
      ) : null}
      <div className="tblwrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>Name</th>
              <th>Status</th>
              <th>Sitzung</th>
              <th>Letzter Login</th>
              <th>Diese Woche</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {group.members.map((m) => (
              <MemberRow
                key={m.id}
                m={m}
                group={group}
                groups={props.groups}
                now={props.now}
                selected={props.selected === m.id}
                onSelect={() => props.onSelect(m.id)}
                run={run}
              />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Gruppe wählen und tracken: für einen Spieler aus der Online-Liste */
function TrackForm(props: {
  player: { id: string; name: string };
  groups: TrackerGroup[];
  run: Run;
  onDone: () => void;
}) {
  const [group, setGroup] = useState(props.groups[0]?.name ?? '');
  return (
    <form
      className="tform"
      data-testid="track-form"
      onSubmit={(e) => {
        e.preventDefault();
        props.run(window.rc.trackPlayer(props.player.id, group), props.onDone);
      }}
    >
      <span className="k sel fixed">{props.player.name}</span>
      <GroupInput
        value={group}
        groups={props.groups}
        onChange={setGroup}
        testid="track-group"
        listId={`tg-${props.player.id}`}
      />
      <button type="submit" className="btn sm pri" data-testid="track-submit">
        Tracken
      </button>
      <button type="button" className="btn sm" onClick={props.onDone}>
        Abbrechen
      </button>
    </form>
  );
}

/**
 * „Spieler hinzufügen“ (RCP-0053): eine Eingabezeile für Name, Battlemetrics-ID, SteamID oder Steam-Adresse; alles
 * geht an den Companion-Server. Was eindeutig ist, wird gleich getrackt; sonst zeigt die Liste darunter Kandidaten.
 */
function AddPlayer(props: {
  state: TrackerState;
  now: number;
  run: Run;
  notify: (n: Notice | undefined) => void;
  /** Vorgabe für die Eingabezeile (Sprung aus „Kämpfe“); gesucht wird erst auf Knopfdruck */
  prefill?: string;
}) {
  const { state, now } = props;
  const [text, setText] = useState(props.prefill ?? '');
  const [group, setGroup] = useState(state.groups[0]?.name ?? '');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [lookup, setLookup] = useState<TrackerLookup>();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setProblem(undefined);
    props.notify(undefined);
    window.rc
      .addTrackedPlayer(text, group)
      .then(
        (r) => {
          if (!r.ok) return setProblem(r.text);
          if (!r.tracked) return setLookup(r.lookup);
          setLookup(undefined);
          setText('');
          // Meldung und Nachladen wie bei jeder anderen Aktion der Ansicht
          props.run(Promise.resolve({ ok: true, text: r.text }));
        },
        (err: unknown) => setProblem(err instanceof Error ? err.message : String(err)),
      )
      .finally(() => setBusy(false));
  };
  return (
    <div className="panel" data-testid="add-panel">
      <h2>
        <IconUserPlus size={16} stroke={1.75} aria-hidden="true" />
        Spieler hinzufügen
      </h2>
      <form className="tform" onSubmit={submit}>
        <input
          className="input wide"
          value={text}
          maxLength={200}
          spellCheck={false}
          placeholder="Name im Spiel, z. B. .psY"
          aria-label="Name im Spiel, SteamID oder Battlemetrics-ID"
          data-testid="add-input"
          onChange={(e) => setText(e.target.value)}
        />
        <GroupInput value={group} groups={state.groups} onChange={setGroup} testid="add-group" listId="tg-add" />
        <button type="submit" className="btn sm pri" disabled={busy || !text.trim()} data-testid="add-submit">
          <IconSearch size={15} stroke={1.75} aria-hidden="true" />
          {busy ? 'Sucht …' : 'Suchen'}
        </button>
      </form>
      {problem ? (
        <div className="m warn" role="status" data-testid="add-problem">
          {problem}
        </div>
      ) : null}
      {lookup ? (
        <div className="addfound" data-testid="add-lookup" data-via={lookup.via}>
          <div className="line flat">
            <div className="grow k" role="status" data-testid="add-note">
              {lookup.note}
            </div>
            <button type="button" className="link" data-testid="add-close" onClick={() => setLookup(undefined)}>
              Schließen
            </button>
          </div>
          {lookup.candidates.map((c) => {
            // die Gruppen aus dem laufenden Stand: nach „Tracken“ zeigt die Zeile sie sofort
            const groups = state.groups.filter((g) => g.members.some((m) => m.id === c.id)).map((g) => g.name);
            return (
              <div className="line" key={c.id} data-testid="add-candidate" data-player={c.id}>
                <div className="grow">
                  <div className="sel">
                    {c.name}{' '}
                    {groups.map((g) => (
                      <span className="badge bad" key={g}>
                        {g}
                      </span>
                    ))}
                  </div>
                  <div className="m">
                    <span className={c.online ? 'ok' : undefined}>
                      {c.online === true ? 'online' : c.online === false ? 'offline' : 'Status unbekannt'}
                    </span>
                    {c.online !== true && c.lastSeen !== null ? ` · zuletzt gesehen ${when(c.lastSeen, now)}` : ''} ·
                    BM-ID {c.id}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn sm"
                  data-testid="add-pick"
                  aria-label={`${c.name} tracken`}
                  onClick={() => props.run(window.rc.pickTrackedPlayer(c.id, group))}
                >
                  Tracken
                </button>
              </div>
            );
          })}
          {lookup.candidates.length >= lookup.max ? (
            <div className="m more">Es gibt womöglich weitere Treffer: den Namen genauer eingeben.</div>
          ) : null}
        </div>
      ) : null}
      <div className="m" data-testid="add-remote-note">
        Name im Spiel, Battlemetrics-ID oder -Adresse, SteamID64 oder Steam-Adresse (…/profiles/…, …/id/…). Alles geht
        an den Companion-Server; bei mehreren passenden Spielern erscheint eine Auswahl.{' '}
        <span className="warn" data-testid="add-steam-note">
          Eine eingegebene SteamID oder Steam-Adresse geht dabei an den Companion-Server.
        </span>{' '}
        Er löst sie mit seinem Steam-Schlüssel zum Profilnamen auf und speichert sie nicht. {state.tracked} Spieler in
        deiner Liste.
      </div>
    </div>
  );
}

function Online(props: { state: TrackerState; now: number; run: Run }) {
  const { state, now } = props;
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState<string>();
  const q = query.trim().toLowerCase();
  const hits = q ? state.online.filter((p) => p.name.toLowerCase().includes(q)) : state.online;
  const shown = hits.slice(0, ONLINE_SHOWN);
  return (
    <div className="panel" data-testid="tracker-online">
      <h2>
        <IconUsersGroup size={16} stroke={1.75} aria-hidden="true" />
        Online, längste Sitzung zuerst
      </h2>
      {state.at === null ? (
        state.reason === 'noch keine Daten' ? (
          <SkelLines rows={4} />
        ) : (
          <div className="k" data-testid="online-reason">
            Keine Daten: {(state.reason ?? 'noch kein Abruf').replace(/\.$/, '')}.
          </div>
        )
      ) : (
        <>
          <div className={`k${state.stale ? ' warn' : ''}`} data-testid="online-stand">
            {state.stale ? 'Letzter Stand' : 'Stand'} {age(state.at, now)} · {state.online.length} online
            {state.reason ? ` · ${state.reason}` : ''}
          </div>
          <div className="tform">
            <input
              className="input"
              type="search"
              value={query}
              maxLength={64}
              placeholder="Spieler suchen"
              aria-label="Spieler suchen"
              data-testid="online-search"
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <div className="loglist">
            {shown.map((p) => (
              <div key={p.id} data-testid="online-player" data-player={p.id}>
                <div className="line">
                  <div className="grow sel">
                    {p.name}{' '}
                    {p.groups.map((g) => (
                      <span className="badge bad" key={g}>
                        {g}
                      </span>
                    ))}
                  </div>
                  <span className="k">
                    {p.known ? '' : 'mind. '}
                    {duration(now - p.since)}
                  </span>
                  <button
                    type="button"
                    className="link"
                    data-testid="online-track"
                    aria-label={`${p.name} tracken`}
                    onClick={() => setAdding(adding === p.id ? undefined : p.id)}
                  >
                    <IconUserPlus size={15} stroke={1.75} aria-hidden="true" />
                    Tracken
                  </button>
                </div>
                {adding === p.id ? (
                  <TrackForm player={p} groups={state.groups} run={props.run} onDone={() => setAdding(undefined)} />
                ) : null}
              </div>
            ))}
            {hits.length === 0 ? (
              <div className="k">{q ? 'Kein Spieler mit diesem Namen online.' : 'Niemand online.'}</div>
            ) : null}
            {hits.length > shown.length ? (
              <div className="m more">… und {hits.length - shown.length} weitere (Suche eingrenzen)</div>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}

export function TrackerView(props: {
  name: string | undefined;
  goServers: () => void;
  goSettings: () => void;
  /** Einrichtungs-Assistent öffnen (RCP-0058) */
  startOnboarding: () => void;
  /** Eingabe für „Spieler hinzufügen“ aus der Ansicht „Kämpfe“ (RCP-0048); `n` zählt die Sprünge */
  prefill?: { text: string; n: number };
}) {
  const { data: state, reload } = useTracker();
  const now = useNow(15_000);
  const [notice, setNotice] = useState<Notice>();
  const [selected, setSelected] = useState<string>();
  const run: Run = (action, onOk) => {
    setNotice(undefined);
    action
      .then(
        (r) => {
          if (r.ok) onOk?.();
          setNotice(r.ok ? (r.text ? { ok: true, text: r.text } : undefined) : { ok: false, text: r.text });
        },
        (e: unknown) => setNotice({ ok: false, text: e instanceof Error ? e.message : String(e) }),
      )
      .finally(reload);
  };
  const head = (sub: string) => (
    <div className="head">
      <div>
        <h1>Spieler &amp; Tracker</h1>
        <div className="sub" data-testid="tracker-sub">
          {sub}
        </div>
      </div>
    </div>
  );

  if (!state) {
    return (
      <section data-testid="view-tracker">
        {head('Companion-Server')}
        <div className="panel">
          <SkelLines rows={4} />
        </div>
      </section>
    );
  }
  if (!state.remote) {
    return (
      <SignedOut
        refusal={state.refusal}
        head={head}
        goSettings={props.goSettings}
        startOnboarding={props.startOnboarding}
      />
    );
  }
  return (
    <RemoteTracker
      state={state}
      remote={state.remote}
      now={now}
      notice={notice}
      setNotice={setNotice}
      run={run}
      selected={selected}
      setSelected={setSelected}
      head={head}
      goSettings={props.goSettings}
      prefill={props.prefill}
    />
  );
}

/**
 * Ohne Anmeldung am Companion-Server (RCP-0061): die App hat keine eigene Trackerliste mehr. Erklärung und Wege zur
 * Anmeldung; nach einer abgelehnten Anmeldung „Kein Zugang“.
 */
function SignedOut(props: {
  refusal: TrackerState['refusal'];
  head: (sub: string) => ReactNode;
  goSettings: () => void;
  startOnboarding: () => void;
}) {
  const noAccess = props.refusal === 'no_access';
  const oldServer = props.refusal === 'old_server';
  return (
    <section data-testid="view-tracker" data-source="none">
      {props.head(noAccess ? 'Companion-Server · kein Zugang' : 'Companion-Server · nicht angemeldet')}
      <div className="panel intro" data-testid="tracker-signin" data-refusal={props.refusal ?? ''}>
        <h2>
          <IconRadar size={16} stroke={1.75} aria-hidden="true" />
          {noAccess ? 'Kein Zugang' : oldServer ? 'Companion-Server zu alt' : 'Melde dich am Companion-Server an'}
        </h2>
        {noAccess ? (
          <p data-testid="tracker-no-access">
            Der Companion-Server hat deine Anmeldung abgelehnt: Du bist im Spiel nicht im Team eines Nutzers dieses
            Servers. Lass dich im Spiel ins Team einladen und melde dich dann in den Einstellungen erneut an.
          </p>
        ) : oldServer ? (
          <p data-testid="tracker-old-server">
            Dieser Companion-Server ist älter und verlangt einen Beitrittscode; aktualisiere den Server.
          </p>
        ) : (
          <p>
            „Spieler &amp; Tracker“ zeigt die Trackerliste deines Teams am Companion-Server: wer auf dem aktiven Server
            online ist, getrackte Spieler in Gruppen und wann sie spielen. Der Server beobachtet rund um die Uhr, auch
            wenn diese App nicht läuft. Dafür meldest du dich einmal mit Steam am Companion-Server an; die Adresse
            bekommst du von dem, der ihn betreibt.
          </p>
        )}
        <p className="k">
          Alles, was direkt über Rust+ läuft (Übersicht, Karte, Geräte, Kameras, Alarme, Statistik, Kämpfe, private
          Marker und Basen), funktioniert auch ohne Anmeldung.
        </p>
        <div className="acts">
          <button type="button" className="btn pri" data-testid="tracker-settings" onClick={props.goSettings}>
            Zu den Einstellungen
          </button>
          <button type="button" className="btn" data-testid="tracker-onboarding" onClick={props.startOnboarding}>
            <IconRoute size={15} stroke={1.75} aria-hidden="true" />
            Einrichtung durchgehen
          </button>
        </div>
      </div>
    </section>
  );
}

const MISSING_TEXT: Record<CompanionMissing, string> = {
  rustServer: 'Der Server hat keinen aktiven Rust-Server (Betreiber: Einstellungen, Piscord).',
  battlemetrics: 'Battlemetrics ist am Server nicht eingerichtet (RC_BM_TOKEN).',
  bmServer:
    'Dem aktiven Server ist am Server kein Battlemetrics-Server zugeordnet (zuordnen lässt er sich in „Spieler & Tracker“).',
};

/** Was dem Companion-Server fehlt, als Sätze (auch für die Einstellungen); `ofList`: Liste je Rust-Server (RCP-0053) */
export const missingText = (m: CompanionMissing, ofList = false) =>
  ofList && m === 'bmServer'
    ? 'Diesem Rust-Server ist am Companion-Server noch kein Battlemetrics-Server zugeordnet: rechts suchen und zuordnen.'
    : MISSING_TEXT[m];

/** „Einträge von Teammitgliedern zeigen“ (RCP-0053): wirkt nur auf die Anzeige */
function TeamToggle(props: { remote: TrackerRemoteState; run: Run }) {
  const { remote } = props;
  return (
    <div className="panel" data-testid="tracker-team-toggle">
      <label className="line flat">
        <input
          type="checkbox"
          checked={remote.showTeam}
          data-testid="tracker-show-team"
          onChange={(e) => props.run(window.rc.setTrackerShowTeam(e.target.checked))}
        />
        <span className="grow">Einträge von Teammitgliedern zeigen</span>
        {!remote.showTeam && remote.hidden > 0 ? (
          <span className="badge" data-testid="tracker-hidden">
            {remote.hidden} ausgeblendet
          </span>
        ) : null}
      </label>
      <div className="m">
        Je Eintrag steht, von wem er stammt. Der Schalter wirkt nur auf diese Liste; Meldungen und Alarm-Zeilen nutzen
        weiter alle Einträge.
      </div>
    </div>
  );
}

/**
 * „Spieler & Tracker“ (RCP-0051, RCP-0053): Liste, Stand und Verlauf vom Companion-Server für den aktiven Rust-Server
 * der App, mit Online-Liste und Zuordnung. Ist er nicht erreichbar oder lehnt das Gerät ab, bleibt der letzte Stand
 * mit Alter und Grund stehen.
 */
function RemoteTracker(props: {
  state: TrackerState;
  remote: TrackerRemoteState;
  now: number;
  notice: Notice | undefined;
  setNotice: (n: Notice | undefined) => void;
  run: Run;
  selected: string | undefined;
  setSelected: (id: string | undefined) => void;
  head: (sub: string) => ReactNode;
  goSettings: () => void;
  prefill?: { text: string; n: number };
}) {
  const { state, remote, now, run, selected } = props;
  const waiting = remote.waiting !== null;
  const loaded = remote.fetchedAt !== null && !waiting;
  const players = remote.players;
  const sub = [
    'Companion-Server · Liste dieses Rust-Servers',
    remote.waitingCode === 'no_report' ? 'Team-Meldung fehlt' : null,
    remote.waitingCode === 'no_server' ? 'kein aktiver Server' : null,
    state.at !== null ? `${state.online.length} getrackt online` : null,
    state.at !== null ? `${state.stale ? 'letzter Stand' : 'Stand'} ${age(state.at, now)}` : null,
    remote.problem ? 'nicht aktuell' : state.reason,
  ]
    .filter(Boolean)
    .join(' · ');
  // Online-Liste vom Server in der Form der eigenen Online-Liste (Stand der Online-Liste statt der Trackerliste)
  const onlineState: TrackerState | undefined = players
    ? {
        ...state,
        online: players.online,
        at: players.at,
        stale: players.stale,
        reason: players.problem ?? players.reason ?? (players.fetchedAt === null ? 'noch keine Daten' : null),
      }
    : undefined;
  // RCP-0066: der gewählte Spieler steht mit Zustand und Verlauf neben der Liste
  const pickedIn = selected ? state.groups.filter((g) => g.members.some((m) => m.id === selected)) : [];
  const picked = pickedIn[0]?.members.find((m) => m.id === selected);
  const pickedGroups = pickedIn.map((g) => g.name);
  return (
    <section data-testid="view-tracker" data-source="server">
      {props.head(sub)}
      <Notice notice={props.notice} />
      {remote.problem ? (
        <div className="panel warnpanel" role="status" data-testid="tracker-remote-problem">
          <div className="line flat">
            <div className="grow">
              <div className="sel warn">{remote.problem}</div>
              <div className="k">
                {loaded
                  ? `Gezeigt wird der letzte Stand vom Server, abgerufen ${age(remote.fetchedAt!, now)}. Alles, was direkt über Rust+ läuft, arbeitet weiter.`
                  : 'Vom Server liegt noch kein Stand vor. Alles, was direkt über Rust+ läuft, arbeitet weiter.'}
              </div>
            </div>
            <button type="button" className="btn sm" data-testid="tracker-remote-settings" onClick={props.goSettings}>
              Zu den Einstellungen
            </button>
          </div>
        </div>
      ) : null}
      {remote.waiting ? (
        <div className="panel warnpanel" role="status" data-testid="tracker-remote-waiting">
          <div className="line flat">
            <div className="grow">
              <div className="sel warn">
                {remote.waitingCode === 'no_report'
                  ? 'Der Companion-Server wartet auf deine Team-Meldung'
                  : 'Kein aktiver Rust-Server'}
              </div>
              <div className="k">{remote.waiting}</div>
            </div>
            <button type="button" className="btn sm" data-testid="tracker-waiting-settings" onClick={props.goSettings}>
              Team am Server ansehen
            </button>
          </div>
        </div>
      ) : null}
      {waiting ? null : (
        <div className="trackadd">
          <AddPlayer
            key={`server|${props.prefill?.n ?? 0}`}
            state={state}
            now={now}
            run={run}
            notify={props.setNotice}
            prefill={props.prefill?.text}
          />
        </div>
      )}
      <div className="cols2">
        <div className="stack wide">
          {loaded ? <TeamToggle remote={remote} run={run} /> : null}
          {!loaded ? (
            <div className="panel">
              {remote.problem || waiting ? (
                <div className="k" data-testid="tracker-remote-none">
                  Keine Liste vom Server.
                </div>
              ) : (
                <SkelLines rows={4} />
              )}
            </div>
          ) : state.groups.length === 0 ? (
            <div className="panel" data-testid="tracker-empty">
              <h2>
                <IconRadar size={16} stroke={1.75} aria-hidden="true" />
                Tracker
              </h2>
              <div className="k">
                {remote.hidden > 0
                  ? 'Alle Einträge stammen von Teammitgliedern und sind ausgeblendet (Schalter oben).'
                  : 'Für diesen Rust-Server ist noch niemand getrackt, weder von dir noch von deinen Teammitgliedern. Suche oben nach Name, Battlemetrics-ID oder SteamID oder wähle rechts einen Spieler aus der Online-Liste.'}
              </div>
            </div>
          ) : (
            state.groups.map((g) => (
              <Group
                key={g.key}
                group={g}
                groups={state.groups}
                now={now}
                selected={selected}
                onSelect={props.setSelected}
                run={run}
                editable={remote.groupEdit}
              />
            ))
          )}
        </div>
        <div className="stack wide">
          {selected ? (
            <History
              key={selected}
              playerId={selected}
              // nur ein neuer Stand des Servers lädt den Verlauf neu (nicht jeder Abruf der Liste)
              stamp={remote.serverAt}
              now={now}
              onClose={() => props.setSelected(undefined)}
              member={picked}
              groups={pickedGroups}
            />
          ) : null}
          <div className="panel" data-testid="tracker-remote">
            <h2 className="withbtn">
              <span>
                <IconServerBolt size={16} stroke={1.75} aria-hidden="true" />
                Companion-Server
              </span>
              <span className="badge acc" data-testid="tracker-remote-badge">
                vom Companion-Server
              </span>
            </h2>
            <div className="kv wide">
              <span>Adresse</span>
              <span className="sel" data-testid="tracker-remote-address">
                {remote.address}
              </span>
              <span>Rust-Server</span>
              <span className="sel" data-testid="tracker-remote-server">
                {remote.server ?? '—'}
              </span>
              <span>Battlemetrics</span>
              <span className="sel" data-testid="tracker-mapped">
                {state.mapping ? (
                  <>
                    {state.mapping.name} <span className="m">ID {state.mapping.bmId}</span>
                  </>
                ) : (
                  '—'
                )}
              </span>
              <span>Stand</span>
              <span className={state.stale || remote.problem ? 'warn' : undefined} data-testid="tracker-remote-stand">
                {state.at !== null
                  ? `${state.stale ? 'letzter Stand ' : ''}${age(state.at, now)}${state.reason ? ` · ${state.reason}` : ''}`
                  : loaded
                    ? `Keine Daten: ${state.reason ?? 'noch kein Abruf'}`
                    : '—'}
              </span>
            </div>
            {remote.missing.map((m) => (
              <div className="m warn" key={m} data-testid="tracker-remote-missing">
                {missingText(m, true)}
              </div>
            ))}
            {remote.truncated ? (
              <div className="m warn">Der Server schickt höchstens 500 Einträge; weitere fehlen hier.</div>
            ) : null}
            <div className="m">
              Die Liste gilt für den aktiven Rust-Server dieser App: deine Einträge und die deiner Teammitglieder, die
              den Companion-Server nutzen. Was du hier änderst, sehen sie auch.
            </div>
          </div>
          {loaded ? <Mapping key={state.relayId ?? ''} state={state} run={run} remote={remote} /> : null}
          {onlineState && loaded ? (
            <Online state={onlineState} now={now} run={run} />
          ) : (
            <div className="panel" data-testid="tracker-online">
              <h2>
                <IconUsersGroup size={16} stroke={1.75} aria-hidden="true" />
                Getrackte Spieler online
              </h2>
              {!loaded ? (
                remote.problem || waiting ? (
                  <div className="k">—</div>
                ) : (
                  <SkelLines rows={3} />
                )
              ) : state.online.length === 0 ? (
                <div className="k">Niemand aus der Liste online.</div>
              ) : (
                <div className="loglist">
                  {state.online.map((p) => (
                    <div className="line" key={p.id} data-testid="online-player" data-player={p.id}>
                      <div className="grow sel">
                        {p.name}{' '}
                        {p.groups.map((g) => (
                          <span className="badge bad" key={g}>
                            {g}
                          </span>
                        ))}
                      </div>
                      <span className="k">
                        {p.known ? '' : 'mind. '}
                        {duration(now - p.since)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
              <div className="m">
                Dieser Companion-Server liefert keine vollständige Online-Liste (ältere Version); hier stehen nur
                getrackte Spieler.
              </div>
            </div>
          )}
        </div>
      </div>
      <div className="m foot-note">
        Quelle: Companion-Server (offizielle Battlemetrics-API mit dem Token des Servers, Abruf einmal je Minute rund um
        die Uhr). Die App holt die Liste einmal je Minute und beim Öffnen dieser Ansicht, die Online-Liste höchstens
        einmal je Minute, solange die Ansicht offen ist.
        {remote.fetchedAt !== null ? ` Zuletzt abgerufen ${STAMP.format(remote.fetchedAt)}.` : ''}
      </div>
    </section>
  );
}
