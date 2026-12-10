import {
  IconAlarm,
  IconChartBar,
  IconChevronDown,
  IconLayoutDashboard,
  IconLinkPlus,
  IconMap2,
  IconPictureInPicture,
  IconPlugConnected,
  IconRadar,
  IconRefresh,
  IconServer2,
  IconSettings,
  IconTool,
  type Icon,
} from '@tabler/icons-react';
import { useCallback, useEffect, useState } from 'react';
import type { AppInfo, AppState, Overview } from '../shared/api.js';

const POLL_MS = 3_000;
const OVERVIEW_POLL_MS = 5_000;

type ViewId = 'servers' | 'overview' | 'map' | 'minimap' | 'devices' | 'alarms' | 'stats' | 'tracker' | 'settings';

interface NavItem {
  id: ViewId;
  label: string;
  icon: Icon;
}

const SERVER_NAV: NavItem = { id: 'servers', label: 'Server', icon: IconServer2 };
const ACTIVE_NAV: NavItem[] = [
  { id: 'overview', label: 'Übersicht', icon: IconLayoutDashboard },
  { id: 'map', label: 'Karte', icon: IconMap2 },
  { id: 'minimap', label: 'Minimap', icon: IconPictureInPicture },
  { id: 'devices', label: 'Geräte & Kameras', icon: IconPlugConnected },
  { id: 'alarms', label: 'Alarme & Timer', icon: IconAlarm },
  { id: 'stats', label: 'Session-Statistik', icon: IconChartBar },
  { id: 'tracker', label: 'Spieler & Tracker', icon: IconRadar },
];
const SETTINGS_NAV: NavItem = { id: 'settings', label: 'Einstellungen', icon: IconSettings };
const ALL_NAV = [SERVER_NAV, ...ACTIVE_NAV, SETTINGS_NAV];

function NavButton(props: { item: NavItem; current: ViewId; onSelect: (id: ViewId) => void }) {
  const { item, current, onSelect } = props;
  const Glyph = item.icon;
  return (
    <button
      type="button"
      className={item.id === current ? 'on' : undefined}
      aria-current={item.id === current ? 'page' : undefined}
      data-view={item.id}
      onClick={() => onSelect(item.id)}
    >
      <Glyph size={18} stroke={1.75} aria-hidden="true" />
      <span className="lbl">{item.label}</span>
    </button>
  );
}

const DATE = new Intl.DateTimeFormat('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });

interface Actions {
  link: () => void;
  unlink: () => void;
  /** Macht den Server aktiv und öffnet seine Übersicht */
  openServer: (id: number) => void;
  reload: () => void;
}

/** Platzhalter, solange ein Wert noch geladen wird */
function Skel(props: { w?: 'xs' | 'sm' | 'md' | 'lg'; tall?: boolean }) {
  return <span className={`skel ${props.w ?? 'md'}${props.tall ? ' tall' : ''}`} aria-hidden="true" />;
}

function SkelLines(props: { rows: number }) {
  return (
    <>
      {Array.from({ length: props.rows }, (_, i) => (
        <div className="line" key={i} data-testid="skeleton">
          <div className="grow">
            <Skel w={i % 2 ? 'md' : 'lg'} />
          </div>
          <Skel w="xs" />
        </div>
      ))}
    </>
  );
}

function Notice(props: { notice: Notice | undefined }) {
  if (!props.notice) return null;
  return (
    <div className={`alertbar${props.notice.ok ? ' ok' : ''}`} role="status" data-testid="notice">
      {props.notice.text}
    </div>
  );
}

interface Notice {
  ok: boolean;
  text: string;
}

function ServersView(props: {
  state: AppState | undefined;
  error: string | undefined;
  notice: Notice | undefined;
  actions: Actions;
}) {
  const { state, error, notice, actions } = props;
  const account = state?.account;
  const linking = state?.linking ?? false;
  return (
    <section data-testid="view-servers">
      <div className="head">
        <div>
          <h1>Deine Server</h1>
          <div className="sub">Alle Server, die du über Rust+ gekoppelt hast. Ein Klick öffnet den Server.</div>
        </div>
        <button type="button" className="btn" onClick={actions.reload}>
          <IconRefresh size={16} stroke={1.75} aria-hidden="true" />
          Aktualisieren
        </button>
      </div>
      {error && (
        <div className="alertbar" role="alert">
          Der Zustand konnte nicht gelesen werden: {error}
        </div>
      )}
      <Notice notice={notice} />
      {account && account.status === 'expired' && (
        <div className="alertbar" data-testid="expiry">
          <span>
            <b>Die Rust+-Kopplung von {account.steamName} ist abgelaufen.</b> Ohne sie kommen keine Daten und keine
            Pairings an.
          </span>
          <button type="button" className="btn sm" onClick={actions.link} disabled={linking}>
            Neu koppeln
          </button>
        </div>
      )}
      {account && account.expiresSoon && (
        <div className="alertbar" data-testid="expiry">
          <span>
            <b>
              Die Rust+-Kopplung von {account.steamName} läuft am {DATE.format(account.expiresAt)} ab.
            </b>{' '}
            Erneuern öffnet die Steam-Anmeldung im App-Fenster.
          </span>
          <button type="button" className="btn sm" onClick={actions.link} disabled={linking}>
            Erneuern
          </button>
        </div>
      )}
      <div className="srvgrid" aria-busy={!state && !error}>
        {!state && !error
          ? [0, 1].map((i) => (
              <div className="panel srv" key={i} data-testid="skeleton">
                <Skel w="lg" tall />
                <Skel w="md" />
                <Skel w="sm" />
              </div>
            ))
          : null}
        {state?.servers.map((s) => (
          <button
            type="button"
            key={s.id}
            className={`panel srv${s.active ? ' active' : ''}`}
            data-testid="server"
            aria-current={s.active ? 'true' : undefined}
            onClick={() => actions.openServer(s.id)}
          >
            <div className="name">{s.name}</div>
            <div className="kv">
              <span>Geräte</span>
              <span>{s.devices}</span>
              {s.active ? (
                <>
                  <span>Verbindung</span>
                  <span className={state.connection.connected ? 'ok' : 'warn'} data-testid="connection">
                    {state.connection.text}
                  </span>
                </>
              ) : null}
            </div>
            <div>
              {s.active ? <span className="badge acc">Aktiver Server</span> : <span className="badge">Öffnen</span>}
            </div>
          </button>
        ))}
        <div className="panel newsrv" data-testid="pair-hint" hidden={!state && !error}>
          <IconLinkPlus size={28} stroke={1.5} aria-hidden="true" />
          {account ? (
            <>
              <div className="newsrv-title">Server koppeln</div>
              <div className="k">
                Im Spiel: ESC → Rust+ → „Pair with server“.
                <br />
                Der Server erscheint hier automatisch.
              </div>
            </>
          ) : (
            <>
              <div className="newsrv-title">Rust+-Account koppeln</div>
              <div className="k">
                Melde dich einmal mit Steam an. Danach erscheinen deine Server hier, und neue Pairings aus dem Spiel
                kommen automatisch an.
              </div>
              <button type="button" className="btn pri" onClick={actions.link} disabled={linking} data-testid="link">
                {linking ? 'Anmeldung läuft …' : 'Mit Steam anmelden'}
              </button>
            </>
          )}
        </div>
      </div>
    </section>
  );
}

function SettingsView(props: {
  state: AppState | undefined;
  info: AppInfo | undefined;
  notice: Notice | undefined;
  actions: Actions;
}) {
  const { state, info, notice, actions } = props;
  const account = state?.account;
  const linking = state?.linking ?? false;
  const [confirm, setConfirm] = useState(false);
  return (
    <section data-testid="view-settings">
      <div className="head">
        <div>
          <h1>Einstellungen</h1>
          <div className="sub">Gelten für diesen PC. Die Daten liegen im Ordner neben der App.</div>
        </div>
      </div>
      <Notice notice={notice} />
      <div className="stack">
        <div className="panel" data-testid="account">
          <h2>Rust+-Account</h2>
          {!state ? (
            <div className="skelcol" data-testid="skeleton">
              <Skel w="lg" />
              <Skel w="md" />
              <Skel w="lg" />
            </div>
          ) : account ? (
            <>
              <div className="kv wide">
                <span>Steam-Name</span>
                <span data-testid="account-name">{account.steamName}</span>
                <span>SteamID</span>
                <span>{account.steamId}</span>
                <span>Kopplung</span>
                <span className={account.status === 'expired' || account.expiresSoon ? 'warn' : undefined}>
                  {account.status === 'expired' ? 'abgelaufen' : `gültig bis ${DATE.format(account.expiresAt)}`}
                </span>
              </div>
              <div className="acts">
                <button type="button" className="btn pri" onClick={actions.link} disabled={linking}>
                  {linking ? 'Anmeldung läuft …' : 'Erneuern'}
                </button>
                {confirm ? (
                  <>
                    <button
                      type="button"
                      className="btn danger"
                      data-testid="unlink-confirm"
                      onClick={() => {
                        setConfirm(false);
                        actions.unlink();
                      }}
                    >
                      Wirklich entfernen
                    </button>
                    <button type="button" className="btn" onClick={() => setConfirm(false)}>
                      Abbrechen
                    </button>
                  </>
                ) : (
                  <button type="button" className="btn" data-testid="unlink" onClick={() => setConfirm(true)}>
                    Entfernen
                  </button>
                )}
              </div>
              <div className="m">
                Entfernen löscht Token und Zugangsdaten von diesem PC und meldet den Push-Empfang bei Facepunch ab. Die
                Liste der Server bleibt.
              </div>
            </>
          ) : (
            <>
              <div className="k">Kein Account gekoppelt.</div>
              <div className="acts">
                <button type="button" className="btn pri" onClick={actions.link} disabled={linking}>
                  {linking ? 'Anmeldung läuft …' : 'Mit Steam anmelden'}
                </button>
              </div>
            </>
          )}
        </div>
        <div className="panel">
          <h2>Über</h2>
          <div className="kv wide">
            <span>Version</span>
            <span>{info?.version ?? <Skel w="xs" />}</span>
            <span>Datenordner</span>
            <span className="sel">{info?.dataDir ?? <Skel w="lg" />}</span>
            {info?.fake ? (
              <>
                <span>Modus</span>
                <span className="warn">Probe-Daten (kein Facepunch)</span>
              </>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
}

const CLOCK = new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit' });
const NUMBER = new Intl.NumberFormat('de-DE');

function daysAgo(at: number): string {
  const days = Math.floor((Date.now() - at) / 86_400_000);
  return days <= 0 ? 'heute' : days === 1 ? 'vor 1 Tag' : `vor ${days} Tagen`;
}

/** Letzter Stand je Server, damit die Übersicht beim Zurückkehren sofort Werte zeigt */
const lastOverview = new Map<number, Overview>();

function OverviewView(props: { serverId: number | undefined; name: string | undefined; goServers: () => void }) {
  const { serverId } = props;
  const [data, setData] = useState<Overview | undefined>(() =>
    serverId === undefined ? undefined : lastOverview.get(serverId),
  );
  const [error, setError] = useState<string>();

  useEffect(() => {
    let alive = true;
    const load = () =>
      window.rc.overview().then(
        (o) => {
          if (!alive) return;
          if (serverId !== undefined && o.server !== null) lastOverview.set(serverId, o);
          setData(o);
          setError(undefined);
        },
        (e: unknown) => alive && setError(e instanceof Error ? e.message : String(e)),
      );
    void load();
    const timer = setInterval(load, OVERVIEW_POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [serverId]);

  if (data && data.server === null) {
    return (
      <section data-testid="view-overview">
        <div className="head">
          <div>
            <h1>Übersicht</h1>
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

  const info = data?.info;
  // `14:22 – 31 Minuten bis Nacht` oder `14:22 (Tag-/Nacht-Länge wird noch gemessen)`
  const timeParts = /^(\d{2}:\d{2})\s*(?:–\s*)?\(?(.*?)\)?$/.exec(data?.time ?? '');
  const clock = timeParts?.[1];
  // Der Kern meldet „Tag-/Nacht-Länge wird noch gemessen“; für die Leiste kürzer
  const clockNote = timeParts?.[2]?.startsWith('Tag-/Nacht') ? 'Dauer wird noch gemessen' : timeParts?.[2];
  const online = data?.team?.filter((m) => m.online).length ?? 0;
  // Noch nichts gelesen und die Verbindung baut sich gerade auf: Platzhalter statt leerer Werte
  const pending =
    !error && (!data || (data.at === null && !data.connection.connected && /verbindet$/.test(data.connection.text)));
  return (
    <section data-testid="view-overview">
      <div className="head">
        <div>
          <h1>{data?.server ?? props.name ?? 'Übersicht'}</h1>
          <div className="sub" data-testid="overview-connection">
            {data ? (
              <span className={data.connection.connected ? 'ok' : 'warn'}>● {data.connection.text}</span>
            ) : (
              <Skel w="sm" />
            )}
            {data && !data.connection.connected && data.at ? ` · letzter Stand ${CLOCK.format(data.at)}` : ''}
          </div>
        </div>
      </div>
      {error && (
        <div className="alertbar" role="alert">
          Die Übersicht konnte nicht gelesen werden: {error}
        </div>
      )}
      {pending ? (
        <div className="status" data-testid="overview-status" aria-busy="true">
          {['Spieler', 'Im Spiel', 'Wipe', 'Karte'].map((label) => (
            <div key={label} data-testid="skeleton">
              <div className="l">{label}</div>
              <div className="v">
                <Skel w="sm" tall />
              </div>
              <div className="s">
                <Skel w="md" />
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="status" data-testid="overview-status">
          <div>
            <div className="l">Spieler</div>
            <div className="v">{info ? NUMBER.format(info.players) : '–'}</div>
            <div className="s">
              {info
                ? `von ${NUMBER.format(info.maxPlayers)} · ${info.queued > 0 ? `Queue ${info.queued}` : 'keine Queue'}`
                : ' '}
            </div>
          </div>
          <div>
            <div className="l">Im Spiel</div>
            <div className="v">{clock || '–'}</div>
            <div className="s" title={clockNote}>
              {clockNote || ' '}
            </div>
          </div>
          <div>
            <div className="l">Wipe</div>
            <div className="v">{info && info.wipeAt > 0 ? daysAgo(info.wipeAt) : '–'}</div>
            <div className="s">{info && info.wipeAt > 0 ? DATE.format(info.wipeAt) : ' '}</div>
          </div>
          <div>
            <div className="l">Karte</div>
            <div className="v">{info && info.mapSize > 0 ? info.mapSize : '–'}</div>
            <div className="s">{info && info.seed > 0 ? `Seed ${info.seed}` : ' '}</div>
          </div>
        </div>
      )}
      <div className="ovgrid">
        <div className="panel" data-testid="overview-team">
          <div className="ttl">
            Team <span>{data?.team ? `${online} von ${data.team.length} online` : ''}</span>
          </div>
          {pending ? (
            <SkelLines rows={3} />
          ) : data?.team && data.team.length > 0 ? (
            data.team.map((m) => (
              <div className="line" key={m.steamId} data-testid="member">
                <span className={`ava${m.online ? '' : ' off'}`}>{m.name.slice(0, 2)}</span>
                <div className="grow">
                  <div className="sel">{m.name}</div>
                  <div className="m">
                    {[m.leader ? 'Leader' : null, m.grid, m.online && !m.alive ? 'tot' : null]
                      .filter(Boolean)
                      .join(' · ') || ' '}
                  </div>
                </div>
                <span className={m.online ? 'ok' : 'k'}>{m.online ? 'online' : 'offline'}</span>
              </div>
            ))
          ) : (
            <div className="k empty">{data?.team ? 'Kein Team auf diesem Server.' : 'Noch keine Daten.'}</div>
          )}
        </div>
        <div className="panel" data-testid="overview-devices">
          <div className="ttl">
            Geräte <span>{data ? data.devices.length : ''}</span>
          </div>
          {!data ? (
            <SkelLines rows={2} />
          ) : data.devices.length > 0 ? (
            data.devices.map((d, i) => (
              <div className="line" key={i} data-testid="device">
                <div className="grow sel">{d.name}</div>
                <span className="k">{d.type}</span>
              </div>
            ))
          ) : (
            <div className="k empty">Noch keine Geräte gekoppelt. Im Spiel am Gerät „Pair“ wählen.</div>
          )}
          {data && data.devices.length > 0 ? <div className="m foot">Zustand und Schalten kommen noch.</div> : null}
        </div>
      </div>
    </section>
  );
}

function Placeholder(props: { title: string }) {
  return (
    <section data-testid="view-placeholder">
      <div className="head">
        <div>
          <h1>{props.title}</h1>
        </div>
      </div>
      <div className="panel soon">
        <IconTool size={28} stroke={1.5} aria-hidden="true" />
        <div className="newsrv-title">Kommt noch</div>
        <div className="k">Dieser Bereich ist im Gerüst der App noch leer.</div>
      </div>
    </section>
  );
}

export function App() {
  const [view, setView] = useState<ViewId>('servers');
  const [info, setInfo] = useState<AppInfo>();
  const [state, setState] = useState<AppState>();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<Notice>();
  /** Server, dessen Übersicht geöffnet wurde, bis der Zustand ihn als aktiv meldet */
  const [target, setTarget] = useState<number>();

  const reload = useCallback(() => {
    window.rc
      .state()
      .then((s) => {
        setState(s);
        setError(undefined);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  useEffect(() => {
    window.rc.info().then(setInfo, () => undefined);
    reload();
    const off = window.rc.onChanged(reload);
    // Der Stand der Verbindung ändert sich ohne Meldung (Abbruch, neuer Versuch): regelmäßig nachsehen
    const timer = setInterval(reload, POLL_MS);
    return () => {
      off();
      clearInterval(timer);
    };
  }, [reload]);

  const fail = (e: unknown) => setNotice({ ok: false, text: e instanceof Error ? e.message : String(e) });
  const actions: Actions = {
    reload,
    link: () => {
      setNotice(undefined);
      window.rc
        .link()
        .then((r) => {
          if (r.ok) setNotice({ ok: true, text: `Gekoppelt: ${r.steamName}, gültig bis ${DATE.format(r.expiresAt)}` });
          else if (r.reason !== 'cancelled') setNotice({ ok: false, text: r.text });
        }, fail)
        .finally(reload);
    },
    unlink: () => {
      window.rc
        .unlink()
        .then((removed) => setNotice(removed ? { ok: true, text: 'Kopplung entfernt.' } : undefined), fail)
        .finally(reload);
    },
    openServer: (id) => {
      setNotice(undefined);
      if (!state?.servers.find((s) => s.id === id)?.active) {
        setTarget(id);
        window.rc
          .useServer(id)
          .catch(fail)
          .finally(() => {
            setTarget(undefined);
            reload();
          });
      }
      setView('overview');
    },
  };

  const active = state?.servers.find((s) => s.active);
  const shown = state?.servers.find((s) => s.id === target) ?? active;
  const current = ALL_NAV.find((n) => n.id === view) ?? SERVER_NAV;
  const select = (id: ViewId) => {
    setNotice(undefined);
    setView(id);
  };

  return (
    <div className="win">
      <header className="titlebar">
        <div className="logo">
          <span className="dot">R</span>rust-companion
        </div>
        <button type="button" className="srvchip" onClick={() => select('servers')} data-testid="server-chip">
          <span className={`led${active && state?.connection.connected ? '' : ' off'}`} />
          <span className="n">{active ? active.name : 'Kein Server gekoppelt'}</span>
          <IconChevronDown size={14} stroke={1.75} aria-hidden="true" />
        </button>
      </header>
      <div className="app">
        <nav aria-label="Bereiche">
          <NavButton item={SERVER_NAV} current={view} onSelect={select} />
          <div className="grp">Aktiver Server</div>
          {ACTIVE_NAV.map((item) => (
            <NavButton key={item.id} item={item} current={view} onSelect={select} />
          ))}
          <div className="foot">
            <NavButton item={SETTINGS_NAV} current={view} onSelect={select} />
            {info && (
              <div className="version" title={info.dataDir} data-testid="version">
                Version {info.version}
              </div>
            )}
          </div>
        </nav>
        <main className="content">
          {view === 'servers' ? (
            <ServersView state={state} error={error} notice={notice} actions={actions} />
          ) : view === 'overview' ? (
            <OverviewView
              key={shown?.id ?? 0}
              serverId={shown?.id}
              name={shown?.name}
              goServers={() => select('servers')}
            />
          ) : view === 'settings' ? (
            <SettingsView state={state} info={info} notice={notice} actions={actions} />
          ) : (
            <Placeholder title={current.label} />
          )}
        </main>
      </div>
    </div>
  );
}
