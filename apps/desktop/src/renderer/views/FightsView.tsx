// Ansicht „Kämpfe“ (RCP-0048): Tode, Treffer und Kills aus dem Log des Rust-Clients, nach Mockup 06. Die App liest
// das Log nur; `combatlog` tippt oder bindet der Nutzer selbst. Namen von Spielern sind fremde Eingaben und stehen
// hier immer als Text.
import {
  IconBolt,
  IconHelpCircle,
  IconInfoCircle,
  IconMap2,
  IconRadar,
  IconRobot,
  IconServer2,
  IconSwords,
  IconUserEdit,
} from '@tabler/icons-react';
import { Fragment, useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type {
  FightAssignChoice,
  FightAssignInfo,
  FightEnvCategory,
  FightHits,
  FightIdsInfo,
  FightOpponent,
  FightsPeriod,
  FightsScope,
  FightsState,
  FightSourceRow,
  FightSummary,
  FightZoneId,
} from '../../shared/api.js';
import {
  ammoLabel,
  areaLabel,
  causeLabel,
  ENV_CATEGORY_LABELS,
  weaponLabel,
  ZONE_LABELS,
} from '../../shared/fights.js';
import { onChangedReload } from '../changed.js';
import { CLOCK, duration, NUMBER, Skel, SkelLines, STAMP, type Notice as NoticeData, Notice } from '../ui.js';

const POLL_MS = 5_000;
const STEP = 20;
const PERIODS: { id: FightsPeriod; label: string; title: string }[] = [
  { id: 'wipe', label: 'Dieser Wipe', title: 'Seit dem letzten Wipe des Servers' },
  { id: 'today', label: 'Heute', title: 'Seit Mitternacht' },
  { id: 'session', label: 'Diese Sitzung', title: 'Seit dem Start des Rust-Clients' },
];
const SCOPES: { id: FightsScope; label: string; title: string }[] = [
  { id: 'players', label: 'Spieler', title: 'Kämpfe mit anderen Spielern' },
  { id: 'env', label: 'Umwelt', title: 'Fallen, Geschütze und NPCs' },
  { id: 'all', label: 'Alle', title: 'Spieler und Umwelt zusammen' },
];
/** Länge eines frei eingegebenen Namens (wie `ASSIGN_NAME_MAX` im Hauptprozess) */
const NAME_MAX = 32;
const ONE = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

const whole = (n: number) => NUMBER.format(Math.round(n));
const percent = (part: number, all: number) => (all <= 0 ? '–' : `${Math.round((part / all) * 100)} %`);
const meters = (m: number | null) => (m === null ? '' : `${whole(m)} m`);
/** `13:58`, an anderen Tagen mit Datum */
const when = (at: number) =>
  new Date(at).toDateString() === new Date().toDateString() ? CLOCK.format(at) : STAMP.format(at);

function seconds(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

function ago(at: number, now: number): string {
  const min = Math.floor(Math.max(0, now - at) / 60_000);
  if (min < 1) return 'gerade eben';
  if (min < 60) return `vor ${min} min`;
  const h = Math.floor(min / 60);
  return h < 24 ? `vor ${h} h` : `vor ${Math.floor(h / 24)} d`;
}

/** Zeile „· Waffe · Distanz · Zone“ */
function facts(f: FightSummary): string {
  return [weaponLabel(f.weapon ?? ''), meters(f.distance), f.death || f.kills > 0 ? areaLabel(f.area ?? '') : '']
    .filter(Boolean)
    .map((t) => `· ${t}`)
    .join(' ');
}

function Hits(props: { fight: FightSummary; data: FightHits | null | undefined }) {
  const { fight, data } = props;
  if (data === undefined) {
    return (
      <div className="fopen" data-testid="fight-hits">
        <SkelLines rows={2} />
      </div>
    );
  }
  if (data === null || data.hits.length === 0) {
    return (
      <div className="fopen m" data-testid="fight-hits">
        Zu diesem Kampf liegen keine Treffer mehr vor.
      </div>
    );
  }
  const who = data.opponent || 'Gegner';
  const zones = new Map<string, number>();
  for (const h of data.hits) if (h.out) zones.set(areaLabel(h.area), (zones.get(areaLabel(h.area)) ?? 0) + 1);
  return (
    <div className="fopen" data-testid="fight-hits">
      <table className="fhits">
        <tbody>
          {data.hits.map((h, i) => (
            <tr key={i} data-testid="fight-hit">
              <td className="m">{h.at >= data.end ? '0 s' : `−${ONE.format((data.end - h.at) / 1000)} s`}</td>
              <td>{h.out ? `du → ${who}` : `${who} → du`}</td>
              <td>{[weaponLabel(h.weapon), ammoLabel(h.ammo)].filter(Boolean).join(' · ')}</td>
              <td>{areaLabel(h.area)}</td>
              <td className="r">{meters(h.distance)}</td>
              <td className={`r ${h.out ? 'ok' : 'dng'}`}>
                {whole(h.oldHp)} → {whole(h.newHp)}
                {h.info === 'killed' ? (h.out ? ' · Kill' : ' · Tod') : h.info === 'wounded' ? ' · am Boden' : ''}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="m">
        {data.total > data.hits.length
          ? `${data.hits.length} von ${data.total} Treffern gezeigt`
          : `${data.total} Treffer`}
        {zones.size > 0
          ? ` · deine Treffer: ${[...zones.entries()].map(([z, n]) => `${z || 'unbestimmt'} ${n}`).join(', ')}`
          : ''}
        {fight.cover > 0 ? ` · „durch Deckung“ ${fight.cover}` : ''}
      </div>
    </div>
  );
}

const CATEGORY_ICONS: Record<FightEnvCategory, typeof IconBolt> = {
  trap: IconBolt,
  npc: IconRobot,
  other: IconHelpCircle,
};

/** Abzeichen der Kategorie einer Umweltquelle, mit Icon */
function CategoryBadge(props: { category: FightEnvCategory }) {
  const Icon = CATEGORY_ICONS[props.category];
  return (
    <span className={`badge cat ${props.category}`} data-testid="fight-category">
      <Icon size={12} stroke={1.75} aria-hidden="true" />
      {ENV_CATEGORY_LABELS[props.category]}
    </span>
  );
}

/** Woher der Name stammt, als Abzeichen (nur wenn nicht aus dem eigenen Tod des Kampfes) */
function NameBadge(props: { fight: FightSummary }) {
  const f = props.fight;
  if (f.named === 'earlier') {
    return (
      <span className="badge acc" title="Der Name stammt aus einer Todesmeldung derselben Verbindung">
        Name aus früherem Tod
      </span>
    );
  }
  if (f.named === 'stable') {
    return (
      <span
        className="badge acc"
        data-testid="fight-stable"
        title="Diese Kennung war in diesem Wipe bei jeder belegten Todesmeldung derselbe Spieler, über mehrere Verbindungen des Spiels hinweg. Deshalb gilt der Name hier im ganzen Wipe."
      >
        Kennung bisher stabil
      </span>
    );
  }
  if (f.named === 'assigned') {
    const unsure = f.assignment?.state === 'uncertain';
    return (
      <span
        className={`badge ${unsure ? 'warnb' : 'mine'}`}
        data-testid="fight-assigned"
        title={
          unsure
            ? 'Unsicher: Laut Todesmeldung gehörte diese Kennung zu einer anderen Zeit jemand anderem.'
            : 'Diesen Namen hast du der Kennung zugewiesen.'
        }
      >
        von dir zugewiesen{unsure ? ' · unsicher' : ''}
      </span>
    );
  }
  return null;
}

/** Hinweis, wenn eine Zuweisung hier nicht gilt oder bestätigt ist */
function AssignNote(props: { fight: FightSummary }) {
  const a = props.fight.assignment;
  if (!a || props.fight.named === 'assigned') return null;
  const text =
    a.state === 'overridden'
      ? `Deine Zuweisung „${a.name}“ gilt hier nicht: eine Todesmeldung nennt einen anderen Spieler.`
      : a.state === 'confirmed'
        ? `Die Todesmeldung bestätigt deine Zuweisung „${a.name}“.`
        : `Deine Zuweisung „${a.name}“ ist hier ausgesetzt: die Kennung gehörte laut Todesmeldung zwischendurch jemand anderem.`;
  return (
    <div className={`m fnote${a.state === 'confirmed' ? '' : ' warn'}`} data-testid="fight-assign-note">
      {text}
    </div>
  );
}

function FightRow(props: {
  fight: FightSummary;
  max: number;
  open: boolean;
  hits: FightHits | null | undefined;
  toggle: () => void;
  track: (key: string) => void;
  assign: (key: string, label: string) => void;
  goMap: (at: { x: number; y: number }) => void;
}) {
  const f = props.fight;
  const bar = (v: number) => `${props.max <= 0 ? 0 : Math.min(100, Math.round((v / props.max) * 100))}%`;
  const title =
    f.kind === 'env' && f.source
      ? f.source.label
      : f.opponent
        ? `gegen ${f.opponent}`
        : f.cause
          ? `Tod: ${causeLabel(f.cause)}`
          : 'ohne Gegner';
  return (
    <div className="fight" data-testid="fight" data-id={f.id} data-kind={f.kind}>
      <div className="ft">
        {when(f.start)}
        <br />
        {f.hasHits ? seconds(f.durationMs) : ''}
      </div>
      <div className="fmain">
        <button
          type="button"
          className="fhead"
          aria-expanded={props.open}
          disabled={!f.hasHits}
          data-testid="fight-toggle"
          title={f.hasHits ? 'Treffer zeigen' : 'Nur die Todesmeldung, kein Kampf-Log'}
          onClick={props.toggle}
        >
          {f.death ? <span className="badge bad">Tod</span> : null}
          {f.kills > 0 ? (
            <span className="badge on">{f.kind === 'env' ? 'erlegt' : f.kills > 1 ? `${f.kills} Kills` : 'Kill'}</span>
          ) : null}
          {!f.death && f.kills === 0 ? <span className="badge">überlebt</span> : null}{' '}
          {f.kind === 'env' && f.source ? (
            <>
              <CategoryBadge category={f.source.category} />{' '}
            </>
          ) : null}
          <span className={`who${f.kind === 'player' && f.named === null ? ' anon' : ''}`} data-testid="fight-who">
            {title}
          </span>{' '}
          <NameBadge fight={f} /> <span className="m">{facts(f)}</span>
        </button>
        <AssignNote fight={f} />
        {f.hasHits ? (
          <div className="fbars" data-testid="fight-bars">
            <span>ausgeteilt</span>
            <div className="fbar">
              <i style={{ width: bar(f.dealt) }} />
            </div>
            <span className="n">{whole(f.dealt)}</span>
            <span>kassiert</span>
            <div className="fbar in">
              <i style={{ width: bar(f.taken) }} />
            </div>
            <span className="n">{whole(f.taken)}</span>
          </div>
        ) : null}
      </div>
      <div className="fact">
        {f.canAssign ? (
          <button
            type="button"
            className="btn sm"
            data-testid="fight-assign"
            title="Dieser Kennung einen Spieler zuweisen"
            onClick={() => props.assign(f.id, f.opponent)}
          >
            <IconUserEdit size={14} stroke={1.75} aria-hidden="true" />
            Zuweisen …
          </button>
        ) : null}
        {f.canTrack && f.opponentKey ? (
          <button
            type="button"
            className="btn sm"
            data-testid="fight-track"
            onClick={() => props.track(f.opponentKey!)}
          >
            Tracken
          </button>
        ) : null}
        {f.place ? (
          <button type="button" className="btn sm" data-testid="fight-map" onClick={() => props.goMap(f.place!)}>
            <IconMap2 size={14} stroke={1.75} aria-hidden="true" />
            Auf der Karte
          </button>
        ) : null}
      </div>
      {props.open ? <Hits fight={f} data={props.hits} /> : null}
    </div>
  );
}

function Opponents(props: {
  list: FightOpponent[];
  track: (key: string) => void;
  assign: (key: string, label: string) => void;
}) {
  return (
    <table className="tbl ftbl" data-testid="fight-opponents">
      <thead>
        <tr>
          <th>Spieler</th>
          <th className="n">Kills</th>
          <th className="n">Tode</th>
          <th className="n" title="ausgeteilt / kassiert">
            Schaden
          </th>
          <th />
        </tr>
      </thead>
      <tbody>
        {props.list.map((o) => (
          <tr key={o.key} data-testid="fight-opponent" data-key={o.key}>
            <td>
              {o.anon ? o.name : <b>{o.name}</b>}
              {o.assigned ? (
                <>
                  {' '}
                  <span
                    className={`badge ${o.uncertain ? 'warnb' : 'mine'}`}
                    data-testid="opponent-assigned"
                    title={
                      o.uncertain
                        ? 'Unsicher: Eine Kennung dieser Zeile gehörte laut Todesmeldung zu einer anderen Zeit jemand anderem.'
                        : 'Diesen Namen hast du zugewiesen.'
                    }
                  >
                    von dir zugewiesen{o.uncertain ? ' · unsicher' : ''}
                  </span>
                </>
              ) : o.stable ? (
                <>
                  {' '}
                  <span className="badge acc" title="Kennung über mehrere Verbindungen derselbe Spieler">
                    Kennung stabil
                  </span>
                </>
              ) : null}
              <div className="m">
                zuletzt {when(o.lastAt)} ·{' '}
                {o.weapons.length > 0
                  ? o.weapons.map(weaponLabel).filter(Boolean).join(', ')
                  : o.anon
                    ? 'kein Name im Log'
                    : 'keine Treffer im Log'}
              </div>
            </td>
            <td className={`n${o.kills > 0 ? ' ok' : ''}`}>{o.kills}</td>
            <td className={`n${o.deaths > 0 ? ' dng' : ''}`}>{o.deaths}</td>
            <td className="n">
              {whole(o.dealt)} / {whole(o.taken)}
            </td>
            <td className="n">
              <div className="fact">
                {o.canAssign ? (
                  <button
                    type="button"
                    className="btn sm"
                    data-testid="opponent-assign"
                    title="Dieser Kennung einen Spieler zuweisen"
                    onClick={() => props.assign(o.key, o.name)}
                  >
                    Zuweisen …
                  </button>
                ) : null}
                {o.canTrack ? (
                  <button
                    type="button"
                    className="btn sm"
                    data-testid="opponent-track"
                    onClick={() => props.track(o.key)}
                  >
                    Tracken
                  </button>
                ) : null}
              </div>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Sources(props: { list: FightSourceRow[] }) {
  if (props.list.length === 0) return <div className="k">Noch keine Fallen, Geschütze oder NPCs im Log.</div>;
  return (
    <table className="tbl ftbl" data-testid="fight-sources">
      <thead>
        <tr>
          <th>Quelle</th>
          <th className="n" title="Tode durch die Quelle">
            Tode
          </th>
          <th className="n" title="Von dir erlegt">
            Erlegt
          </th>
          <th className="n" title="ausgeteilt / kassiert">
            Schaden
          </th>
        </tr>
      </thead>
      <tbody>
        {props.list.map((r) => (
          <tr key={r.id} data-testid="fight-source">
            <td>
              <b>{r.label}</b> <CategoryBadge category={r.category} />
              <div className="m">zuletzt {when(r.lastAt)}</div>
            </td>
            <td className={`n${r.deaths > 0 ? ' dng' : ''}`}>{r.deaths}</td>
            <td className={`n${r.kills > 0 ? ' ok' : ''}`}>{r.kills}</td>
            <td className="n">
              {whole(r.dealt)} / {whole(r.taken)}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Ein Satz über das, was die App bisher über die Kennungen dieses Servers weiß */
function idsText(ids: FightIdsInfo): string {
  const parts = [
    `${ids.pairings} ${ids.pairings === 1 ? 'Todesmeldung ordnet' : 'Todesmeldungen ordnen'} eine Kennung einem Spieler zu`,
    `${ids.repeated} ${ids.repeated === 1 ? 'Kennung' : 'Kennungen'} mit mehreren Belegen`,
    `${ids.stable} stabil`,
    `${ids.contradictions} ${ids.contradictions === 1 ? 'Widerspruch' : 'Widersprüche'}`,
  ];
  return `Auf diesem Server in diesem Wipe: ${parts.join(', ')}.`;
}

/** „Zuweisen …“: Auswahl, Auskunft, Zuweisen, Aufheben */
function AssignPanel(props: {
  target: { key: string; label: string };
  period: FightsPeriod;
  onDone: (text: string | undefined) => void;
}) {
  const [info, setInfo] = useState<FightAssignInfo | null>();
  const [choice, setChoice] = useState('name');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const nameRef = useRef<HTMLInputElement>(null);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    let live = true;
    setInfo(undefined);
    setError(undefined);
    window.rc.fightAssignInfo(props.target.key, props.period).then(
      (i) => live && setInfo(i),
      () => live && setInfo(null),
    );
    return () => {
      live = false;
    };
  }, [props.target.key, props.period]);
  useEffect(() => {
    ref.current?.scrollIntoView({ block: 'nearest' });
  }, []);
  const run = (p: Promise<{ ok: boolean; text?: string }>) => {
    setBusy(true);
    setError(undefined);
    p.then(
      (r) => {
        setBusy(false);
        if (r.ok) props.onDone(r.text);
        else setError(r.text ?? 'Das ging nicht.');
      },
      (e: unknown) => {
        setBusy(false);
        setError(e instanceof Error ? e.message : String(e));
      },
    );
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    let c: FightAssignChoice;
    if (choice.startsWith('o:')) c = { kind: 'opponent', key: choice.slice(2) };
    else if (choice.startsWith('t:')) c = { kind: 'tracked', id: choice.slice(2) };
    else c = { kind: 'name', name: nameRef.current?.value ?? '' };
    run(window.rc.fightAssign(props.target.key, props.period, c));
  };
  const ev = info?.evidence;
  return (
    <form className="panel assignform" ref={ref} onSubmit={submit} data-testid="assign-panel">
      <div className="ttl">
        Spieler zuweisen <span>{props.target.label}</span>
      </div>
      {info === undefined ? (
        <SkelLines rows={3} />
      ) : info === null ? (
        <div className="k">Diesen Gegner gibt es in der Ansicht nicht mehr.</div>
      ) : (
        <>
          <div className="m" data-testid="assign-info">
            Das Kampf-Log nennt andere Spieler nur mit einer Kennung (<code>player_…</code>), ohne Namen. Wie lange das
            Spiel eine Kennung demselben Spieler lässt, weiß die App nicht sicher. Deine Zuweisung gilt für{' '}
            {info.kennungen > 1 ? `diese ${info.kennungen} Kennungen` : 'diese Kennung'} auf diesem Server in diesem
            Wipe, bis du sie aufhebst oder eine Todesmeldung zeigt, dass die Kennung jemand anderem gehört. Ein Name aus
            einer Todesmeldung geht immer vor.
          </div>
          <div className="m" data-testid="assign-evidence">
            {ev && ev.pairings > 0
              ? `Für ${info.kennungen > 1 ? 'diese Kennungen' : 'diese Kennung'}: ${ev.pairings} ${ev.pairings === 1 ? 'Todesmeldung' : 'Todesmeldungen'} aus ${ev.connections} ${ev.connections === 1 ? 'Verbindung' : 'Verbindungen'}${ev.pairings > 1 ? ` über ${duration(ev.spanMs)}` : ''}, zuletzt „${ev.name ?? 'ohne Namen'}“.`
              : `Für ${info.kennungen > 1 ? 'diese Kennungen' : 'diese Kennung'} gibt es noch keine Todesmeldung.`}{' '}
            {idsText(info.server)}
          </div>
          {ev?.contradiction ? (
            <div className="m warn" data-testid="assign-contradiction">
              Diese Kennung gehörte laut Todesmeldungen verschiedenen Spielern: Kennungen werden auf diesem Server
              offenbar neu vergeben. Eine Zuweisung gilt deshalb nur bis zum nächsten Widerspruch.
            </div>
          ) : null}
          {info.current ? (
            <div className="k" data-testid="assign-current">
              Derzeit: <b>{info.current.name}</b> (von dir zugewiesen
              {info.current.state === 'uncertain' ? ', unsicher' : ''})
            </div>
          ) : null}
          <div className="assignrow">
            <select
              className="input"
              value={choice}
              data-testid="assign-select"
              aria-label="Spieler"
              onChange={(e) => setChoice(e.target.value)}
            >
              <option value="name">Freier Name …</option>
              {info.opponents.length > 0 ? (
                <optgroup label="Bekannte Gegner (aus Todesmeldungen)">
                  {info.opponents.map((o) => (
                    <option key={o.key} value={`o:${o.key}`}>
                      {o.name}
                    </option>
                  ))}
                </optgroup>
              ) : null}
              {info.tracked && info.tracked.length > 0 ? (
                <optgroup label="Getrackte Spieler">
                  {info.tracked.map((t) => (
                    <option key={t.id} value={`t:${t.id}`}>
                      {t.name}
                    </option>
                  ))}
                </optgroup>
              ) : null}
            </select>
            {choice === 'name' ? (
              <input
                ref={nameRef}
                className="input"
                maxLength={NAME_MAX}
                placeholder="Name im Spiel"
                aria-label="Name"
                data-testid="assign-name"
                defaultValue={info.current?.via === 'name' ? info.current.name : ''}
                autoFocus
              />
            ) : null}
          </div>
          {error ? (
            <div className="m warn" role="alert" data-testid="assign-error">
              {error}
            </div>
          ) : null}
          <div className="fact left">
            <button type="submit" className="btn sm pri" disabled={busy} data-testid="assign-submit">
              Zuweisen
            </button>
            {info.current ? (
              <button
                type="button"
                className="btn sm"
                disabled={busy}
                data-testid="assign-remove"
                onClick={() => run(window.rc.fightUnassign(props.target.key, props.period))}
              >
                Zuweisung aufheben
              </button>
            ) : null}
            <button
              type="button"
              className="btn sm"
              data-testid="assign-cancel"
              onClick={() => props.onDone(undefined)}
            >
              Abbrechen
            </button>
          </div>
        </>
      )}
      {info === null ? (
        <div className="fact left">
          <button type="button" className="btn sm" data-testid="assign-cancel" onClick={() => props.onDone(undefined)}>
            Schließen
          </button>
        </div>
      ) : null}
    </form>
  );
}

export function FightsView(props: {
  name: string | undefined;
  goServers: () => void;
  goSettings: () => void;
  goMap: (at: { x: number; y: number }) => void;
  /** Öffnet „Spieler & Tracker“ mit vorausgefüllter Zeile „Spieler hinzufügen“ */
  goTracker: (input: string) => void;
}) {
  const [data, setData] = useState<FightsState>();
  const [error, setError] = useState<string>();
  const [period, setPeriod] = useState<FightsPeriod>('wipe');
  const [scope, setScope] = useState<FightsScope>('players');
  const [limit, setLimit] = useState(STEP);
  const [assigning, setAssigning] = useState<{ key: string; label: string }>();
  const [open, setOpen] = useState<string>();
  const [hits, setHits] = useState<FightHits | null>();
  const [notice, setNotice] = useState<NoticeData>();
  const [now, setNow] = useState(Date.now());

  const load = useCallback(
    () =>
      window.rc.fights({ period, limit, scope }).then(
        (s) => {
          setData(s);
          setError(undefined);
          setNow(Date.now());
        },
        (e: unknown) => setError(e instanceof Error ? e.message : String(e)),
      ),
    [period, limit, scope],
  );
  useEffect(() => {
    void load();
    const off = onChangedReload(load);
    // der Zustand der Quelle und „vor … min“ ändern sich ohne Meldung
    const timer = setInterval(() => void load(), POLL_MS);
    return () => {
      off();
      clearInterval(timer);
    };
  }, [load]);
  // Treffer des aufgeklappten Kampfes; neu, wenn sich der Kampf ändert (ein weiteres Kampf-Log)
  const opened = data?.fights.find((f) => f.id === open);
  const stamp = opened ? `${opened.id}|${opened.hitsOut}|${opened.hitsIn}` : undefined;
  useEffect(() => {
    if (!stamp || !open) return;
    let live = true;
    window.rc.fightHits(open, period).then(
      (h) => live && setHits(h),
      () => live && setHits(null),
    );
    return () => {
      live = false;
    };
  }, [stamp, open, period]);

  const track = (key: string) => {
    setNotice(undefined);
    window.rc.fightTrack(key).then(
      (r) => (r.ok ? props.goTracker(r.input) : setNotice({ ok: false, text: r.text })),
      (e: unknown) => setNotice({ ok: false, text: e instanceof Error ? e.message : String(e) }),
    );
  };
  const assign = (key: string, label: string) => {
    setNotice(undefined);
    setAssigning({ key, label });
  };

  if (data && data.server === null) {
    return (
      <section data-testid="view-fights">
        <div className="head">
          <div>
            <h1>Kämpfe</h1>
          </div>
        </div>
        <div className="panel soon">
          <IconServer2 size={28} stroke={1.5} aria-hidden="true" />
          <div className="newsrv-title">Kein aktiver Server</div>
          <div className="k">Kopple einen Server oder wähle einen aus.</div>
          <button type="button" className="btn" onClick={props.goServers}>
            Zu den Servern
          </button>
        </div>
      </section>
    );
  }

  const t = data?.totals;
  const max = Math.max(1, ...(data?.fights ?? []).flatMap((f) => [f.dealt, f.taken]));
  const zoneOut = data?.zones.reduce((n, z) => n + z.out, 0) ?? 0;
  const zoneIn = data?.zones.reduce((n, z) => n + z.in, 0) ?? 0;
  const zones = (data?.zones ?? []).filter((z) => z.zone !== 'other' || z.out + z.in > 0);
  const empty = !!data && data.fightCount === 0;
  const tile = (key: string, label: string, value: string, note: string) => (
    <div className="panel tile" data-testid={`fights-tile-${key}`}>
      <div className="k">{label}</div>
      <div className="v">{data ? value : <Skel w="sm" tall />}</div>
      <div className="m">{data ? note : <Skel w="md" />}</div>
    </div>
  );
  const source = !data ? null : data.source === 'reading' ? (
    <span className="ok">● liest das Rust-Log mit</span>
  ) : (
    <>
      <span className="warn">
        ●{' '}
        {data.source === 'off'
          ? 'Auswertung ist aus'
          : data.source === 'no-folder'
            ? 'Rust-Ordner nicht gefunden'
            : data.source === 'no-menu'
              ? 'Serverliste des Rust-Clients fehlt: Kämpfe lassen sich keinem Server zuordnen'
              : 'noch kein Log des Spiels (entsteht beim Start von Rust)'}
      </span>
      {data.source !== 'no-log' ? (
        <>
          {' · '}
          <button type="button" className="link inline" data-testid="fights-settings" onClick={props.goSettings}>
            {data.source === 'off'
              ? 'In den Einstellungen einschalten'
              : data.source === 'no-menu'
                ? 'Einstellungen (Erkennung)'
                : 'Ordner in den Einstellungen wählen'}
          </button>
        </>
      ) : null}
    </>
  );

  return (
    <section data-testid="view-fights" className="fightsview">
      <div className="head">
        <div>
          <h1>Kämpfe</h1>
          <div className="sub" data-testid="fights-source" data-source={data?.source}>
            {data?.server ?? props.name ?? ''}
            {source ? <> · {source}</> : null}
            {data?.source === 'reading'
              ? data.lastLogAt
                ? ` · letzter Kampf-Log ${ago(data.lastLogAt, now)}`
                : ' · noch kein Kampf-Log seit dem Start der App'
              : ''}
            {data?.source === 'reading' && data.droppedAt && data.droppedAt > (data.lastLogAt ?? 0) ? (
              <>
                {' · '}
                <span className="warn" data-testid="fights-dropped">
                  ● Kampf-Log {ago(data.droppedAt, now)} nicht gezählt: die Verbindung des Spiels gehört zu keinem
                  gekoppelten Server
                </span>
              </>
            ) : null}
          </div>
        </div>
        <div className="fswitch">
          <div className="chips" role="group" aria-label="Gegenseite">
            {SCOPES.map((sc) => (
              <button
                type="button"
                key={sc.id}
                className={`chip${scope === sc.id ? ' on' : ''}`}
                aria-pressed={scope === sc.id}
                title={sc.title}
                data-testid={`fights-scope-${sc.id}`}
                onClick={() => {
                  setScope(sc.id);
                  setLimit(STEP);
                  setOpen(undefined);
                }}
              >
                {sc.label}
                {data ? <span className="cnt">{data.scopeCounts[sc.id]}</span> : null}
              </button>
            ))}
          </div>
          <div className="chips" role="group" aria-label="Zeitraum">
            {PERIODS.map((p) => (
              <button
                type="button"
                key={p.id}
                className={`chip${period === p.id ? ' on' : ''}`}
                aria-pressed={period === p.id}
                title={p.title}
                data-testid={`fights-period-${p.id}`}
                onClick={() => {
                  setPeriod(p.id);
                  setLimit(STEP);
                  setOpen(undefined);
                }}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>
      </div>
      {error && (
        <div className="alertbar" role="alert">
          Die Kämpfe konnten nicht gelesen werden: {error}
        </div>
      )}
      <Notice notice={notice} />
      <div className="statnote" data-testid="fights-note">
        <IconInfoCircle size={15} stroke={1.75} aria-hidden="true" />
        <span>
          <b>Tode erkennt die App von selbst</b>, mit Name des Gegners. <b>Treffer, Schaden und eigene Kills</b> stehen
          nur im Log, wenn du im Spiel <code>combatlog</code> in die Konsole (F1) tippst. Tipp: einmalig{' '}
          <code>bind f6 combatlog</code> eingeben, dann genügt nach einem Kampf ein Tastendruck. Das Spiel zeigt je
          Aufruf die letzten 30 Einträge, frühestens rund 15 s nach dem Treffer. Die App liest nur mit und gibt nichts
          ins Spiel ein. Fallen, Geschütze und NPCs zählt sie ebenfalls mit; sie stehen unter <b>„Umwelt“</b>, damit sie
          K/D und Kopftreffer unter „Spieler“ nicht verfälschen.
          {data && data.from === null && data.period === 'wipe'
            ? ' Die Wipe-Zeit des Servers kennt die App noch nicht (sie kommt mit der Verbindung): gezeigt wird alles Gespeicherte.'
            : ''}
          {data && data.from === null && data.period === 'session'
            ? ' Der Start des Rust-Clients ist nicht bekannt, solange die App das Log nicht liest.'
            : ''}
        </span>
      </div>
      {scope === 'env' ? (
        <div className="tiles five">
          {tile(
            'deaths',
            'Tode',
            t ? String(t.deaths) : '',
            t ? (t.deaths === 0 ? 'keine erfasst' : 'durch Fallen, Geschütze, NPCs') : '',
          )}
          {tile('kills', 'Erlegt', t ? String(t.kills) : '', 'nur nach combatlog')}
          {tile('taken', 'Schaden kassiert', t ? whole(t.taken) : '', t ? `${t.hitsIn} Treffer auf dich` : '')}
          {tile('damage', 'Schaden ausgeteilt', t ? whole(t.dealt) : '', t ? `${t.hitsOut} Treffer von dir` : '')}
          {tile(
            'sources',
            'Quellen',
            data ? String(data.sources.length) : '',
            data ? (data.sources.length > 0 ? 'Fallen, Geschütze, NPCs' : 'noch keine') : '',
          )}
        </div>
      ) : (
        <div className="tiles five">
          {tile(
            'kills',
            'Kills',
            t ? String(t.kills) : '',
            t ? (t.kills > 0 ? `${t.killsNamed} mit Namen zugeordnet` : 'nur nach combatlog') : '',
          )}
          {tile(
            'deaths',
            'Tode',
            t ? String(t.deaths) : '',
            t
              ? t.deaths === 0
                ? 'keine erfasst'
                : t.deathsNamed === t.deaths
                  ? 'alle mit Gegner'
                  : `${t.deathsNamed} mit Gegner`
              : '',
          )}
          {tile(
            'kd',
            'K/D',
            t ? (t.deaths > 0 ? ONE.format(t.kills / t.deaths) : '–') : '',
            scope === 'all' ? 'mit Fallen, Geschützen, NPCs' : 'nur erfasste Kämpfe',
          )}
          {tile('damage', 'Schaden', t ? whole(t.dealt) : '', t ? `kassiert ${whole(t.taken)}` : '')}
          {tile(
            'head',
            'Kopftreffer',
            t ? percent(t.headOut, t.hitsOut) : '',
            t ? `${t.headOut} von ${t.hitsOut} Treffern` : '',
          )}
        </div>
      )}
      {assigning ? (
        <AssignPanel
          key={assigning.key}
          target={assigning}
          period={period}
          onDone={(text) => {
            setAssigning(undefined);
            if (text) setNotice({ ok: true, text });
            void load();
          }}
        />
      ) : null}

      {empty ? (
        <div className="panel soon" data-testid="fights-empty">
          <IconSwords size={28} stroke={1.5} aria-hidden="true" />
          <div className="newsrv-title">
            {data.source === 'off'
              ? 'Die Auswertung ist aus'
              : scope === 'env'
                ? 'Noch keine Begegnungen mit Fallen, Geschützen oder NPCs in diesem Zeitraum'
                : 'Noch keine Kämpfe in diesem Zeitraum'}
          </div>
          <div className="k">
            {data.source === 'off'
              ? 'Die App liest das Log des Rust-Clients erst, wenn du es in den Einstellungen unter „Rust-Client auf diesem PC“ einschaltest. Sie liest nur, und nur auf diesem PC.'
              : scope === 'env'
                ? 'Treffer von Geschütztürmen, Selbstschussanlagen und NPCs stehen im Log, sobald du im Spiel combatlog in die Konsole tippst. Ein Tod durch eine Falle erscheint von selbst.'
                : 'Ein Tod erscheint hier von selbst. Für Treffer und Kills nach einem Kampf im Spiel combatlog in die Konsole tippen.'}
          </div>
          {data.source === 'off' ? (
            <button type="button" className="btn" data-testid="fights-enable" onClick={props.goSettings}>
              Zu den Einstellungen
            </button>
          ) : null}
        </div>
      ) : (
        <div className="fgrid">
          <div className="panel" data-testid="fights-list">
            <div className="ttl">
              {scope === 'env' ? 'Letzte Begegnungen' : 'Letzte Kämpfe'}{' '}
              <span>{data ? `${data.fightCount} erfasst · neueste zuerst` : ''}</span>
            </div>
            {!data ? (
              <SkelLines rows={5} />
            ) : (
              data.fights.map((f) => (
                <FightRow
                  key={f.id}
                  fight={f}
                  max={max}
                  open={open === f.id}
                  hits={open === f.id ? hits : undefined}
                  toggle={() => {
                    setHits(undefined);
                    setOpen(open === f.id ? undefined : f.id);
                  }}
                  track={track}
                  assign={assign}
                  goMap={props.goMap}
                />
              ))
            )}
            {data ? (
              <div className="m more">
                {data.fightCount > data.fights.length ? (
                  <>
                    <button
                      type="button"
                      className="link inline"
                      data-testid="fights-more"
                      onClick={() => setLimit((n) => n + STEP)}
                    >
                      Mehr laden
                    </button>
                    {' · '}
                  </>
                ) : null}
                Ein Tod ohne Kampf-Log erscheint als Zeile ohne Balken.
              </div>
            ) : null}
          </div>
          <div className="stack">
            {scope !== 'env' ? (
              <div className="panel">
                <div className="ttl">
                  Gegner <span>{data ? `${data.opponents.length} · nach letzter Begegnung` : ''}</span>
                </div>
                {!data ? <SkelLines rows={3} /> : <Opponents list={data.opponents} track={track} assign={assign} />}
                {data && data.ids.contradictions > 0 ? (
                  <div className="m warn" data-testid="fights-ids-warning">
                    Eine Kennung gehörte laut Todesmeldungen verschiedenen Spielern: Kennungen werden auf diesem Server
                    offenbar neu vergeben. Zuweisungen gelten deshalb nur bis zum nächsten Widerspruch.
                  </div>
                ) : null}
                <div className="m" data-testid="fights-ids">
                  Einen Namen kennt die App nur von Spielern, die dich getötet haben. Deren Treffer davor und danach
                  ordnet sie ihnen zu, solange das Spiel ihnen in derselben Verbindung dieselbe Kennung gibt (höchstens
                  sechs Stunden), im ganzen Wipe erst, wenn die Kennung über mehrere Verbindungen derselbe Spieler war.
                  Unbekannten kannst du mit „Zuweisen …“ selbst einen Namen geben.
                  {data && data.ids.pairings > 0 ? ` ${idsText(data.ids)}` : ''}
                  {data && !data.opponents.some((o) => o.canTrack) && data.opponents.some((o) => !o.anon) ? (
                    <>
                      {' '}
                      <IconRadar size={13} stroke={1.75} aria-hidden="true" /> „Tracken“ gibt es mit eingerichtetem
                      Battlemetrics-Modul.
                    </>
                  ) : null}
                </div>
              </div>
            ) : null}
            {scope !== 'players' ? (
              <div className="panel">
                <div className="ttl">
                  Fallen, Geschütze, NPCs <span>{data ? `${data.sources.length} · nach letzter Begegnung` : ''}</span>
                </div>
                {!data ? <SkelLines rows={3} /> : <Sources list={data.sources} />}
                <div className="m">
                  Gezählt werden NPCs (Bradley, Hubschrauber, Wissenschaftler), Selbstschussanlagen, Geschütztürme,
                  SAM-Stellungen und die Geschütze der Monumente. Tiere, Feuer, Bauteile und Kisten zählen nicht.
                </div>
              </div>
            ) : null}
            {scope !== 'env' ? (
              <>
                <div className="panel">
                  <div className="ttl">
                    Deine Waffen <span>nach Schaden</span>
                  </div>
                  {!data ? (
                    <SkelLines rows={2} />
                  ) : data.weapons.length === 0 ? (
                    <div className="k">Noch keine eigenen Treffer im Log.</div>
                  ) : (
                    <table className="tbl ftbl" data-testid="fight-weapons">
                      <thead>
                        <tr>
                          <th>Waffe</th>
                          <th className="n">Treffer</th>
                          <th className="n">Schaden</th>
                          <th className="n">Kopf</th>
                          <th className="n">Ø Distanz</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.weapons.map((w) => (
                          <tr key={w.weapon} data-testid="fight-weapon">
                            <td>{weaponLabel(w.weapon) || 'ohne Waffe'}</td>
                            <td className="n">{w.hits}</td>
                            <td className="n">{whole(w.damage)}</td>
                            <td className="n">{percent(w.headHits, w.hits)}</td>
                            <td className="n">{meters(w.avgDistance) || '–'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
                <div className="panel">
                  <div className="ttl">Wo du triffst und getroffen wirst</div>
                  {!data ? (
                    <SkelLines rows={3} />
                  ) : zoneOut + zoneIn === 0 ? (
                    <div className="k">Noch keine Treffer im Log.</div>
                  ) : (
                    <div className="fzones" data-testid="fight-zones">
                      {zones.map((z) => (
                        <Fragment key={z.zone}>
                          <span>{ZONE_LABELS[z.zone as FightZoneId]}</span>
                          <div className="fbar">
                            <i style={{ width: percent(z.out, zoneOut).replace(' ', '').replace('–', '0%') }} />
                          </div>
                          <span className="n">{percent(z.out, zoneOut)}</span>
                          <span />
                          <div className="fbar in">
                            <i style={{ width: percent(z.in, zoneIn).replace(' ', '').replace('–', '0%') }} />
                          </div>
                          <span className="n">{percent(z.in, zoneIn)}</span>
                        </Fragment>
                      ))}
                    </div>
                  )}
                  <div className="m">
                    Blau: deine Treffer · Rot: Treffer auf dich · Fehlschüsse stehen nicht im Log, eine Trefferquote
                    gibt es deshalb nicht.
                  </div>
                </div>
              </>
            ) : null}
          </div>
        </div>
      )}
    </section>
  );
}
