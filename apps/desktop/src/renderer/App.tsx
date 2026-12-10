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
import type { AppInfo, ServerSummary } from '../shared/api.js';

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

function ServersView(props: { servers: ServerSummary[] | undefined; error: string | undefined; reload: () => void }) {
  const { servers, error, reload } = props;
  return (
    <section data-testid="view-servers">
      <div className="head">
        <div>
          <h1>Deine Server</h1>
          <div className="sub">Alle Server, die du über Rust+ gekoppelt hast.</div>
        </div>
        <button type="button" className="btn" onClick={reload}>
          <IconRefresh size={16} stroke={1.75} aria-hidden="true" />
          Aktualisieren
        </button>
      </div>
      {error && (
        <div className="alertbar" role="alert">
          Die Serverliste konnte nicht gelesen werden: {error}
        </div>
      )}
      <div className="srvgrid">
        {servers?.map((s) => (
          <div key={s.id} className={`panel srv${s.active ? ' active' : ''}`} data-testid="server">
            <div className="name">{s.name}</div>
            <div className="kv">
              <span>Geräte</span>
              <span>{s.devices}</span>
              <span>Accounts</span>
              <span>{s.accounts}</span>
            </div>
            {s.active ? (
              <div>
                <span className="badge acc">Aktiver Server</span>
              </div>
            ) : null}
          </div>
        ))}
        <div className="panel newsrv" data-testid="pair-hint">
          <IconLinkPlus size={28} stroke={1.5} aria-hidden="true" />
          <div className="newsrv-title">Server koppeln</div>
          <div className="k">
            Im Spiel: ESC → Rust+ → „Pair with server“.
            <br />
            Der Server erscheint hier automatisch.
          </div>
          <div className="m">Die Kopplung in der App kommt mit dem nächsten Schritt.</div>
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
  const [servers, setServers] = useState<ServerSummary[]>();
  const [error, setError] = useState<string>();

  const reload = useCallback(() => {
    window.rc
      .servers()
      .then((list) => {
        setServers(list);
        setError(undefined);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  useEffect(() => {
    window.rc.info().then(setInfo, () => undefined);
    reload();
  }, [reload]);

  const active = servers?.find((s) => s.active);
  const current = ALL_NAV.find((n) => n.id === view) ?? SERVER_NAV;

  return (
    <div className="win">
      <header className="titlebar">
        <div className="logo">
          <span className="dot">R</span>rust-companion
        </div>
        <button type="button" className="srvchip" onClick={() => setView('servers')} data-testid="server-chip">
          <span className={`led${active ? '' : ' off'}`} />
          <span className="n">{active ? active.name : 'Kein Server gekoppelt'}</span>
          <IconChevronDown size={14} stroke={1.75} aria-hidden="true" />
        </button>
      </header>
      <div className="app">
        <nav aria-label="Bereiche">
          <NavButton item={SERVER_NAV} current={view} onSelect={setView} />
          <div className="grp">Aktiver Server</div>
          {ACTIVE_NAV.map((item) => (
            <NavButton key={item.id} item={item} current={view} onSelect={setView} />
          ))}
          <div className="foot">
            <NavButton item={SETTINGS_NAV} current={view} onSelect={setView} />
            {info && (
              <div className="version" title={info.dataDir} data-testid="version">
                Version {info.version}
              </div>
            )}
          </div>
        </nav>
        <main className="content">
          {view === 'servers' ? (
            <ServersView servers={servers} error={error} reload={reload} />
          ) : (
            <Placeholder title={current.label} />
          )}
        </main>
      </div>
    </div>
  );
}
