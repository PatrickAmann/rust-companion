import {
  IconAlarm,
  IconBuildingCastle,
  IconChartBar,
  IconChevronDown,
  IconLayoutDashboard,
  IconMap2,
  IconPictureInPicture,
  IconPlugConnected,
  IconRadar,
  IconServer2,
  IconSettings,
  IconSwords,
  type Icon,
} from '@tabler/icons-react';
import { useCallback, useEffect, useState } from 'react';
import type { AppInfo, AppState, UpdateState } from '../shared/api.js';
import { useAlarms } from './alarms.js';
import { DATE, type Actions, type Notice } from './ui.js';
import { AlarmsView } from './views/AlarmsView.js';
import { BasesView } from './views/BasesView.js';
import { DevicesView } from './views/DevicesView.js';
import { FightsView } from './views/FightsView.js';
import { MapView } from './views/MapView.js';
import { MinimapView } from './views/MinimapView.js';
import { OnboardingWizard } from './views/OnboardingWizard.js';
import { OverviewView } from './views/OverviewView.js';
import { Placeholder } from './views/Placeholder.js';
import { ServersView } from './views/ServersView.js';
import { SettingsView } from './views/SettingsView.js';
import { StatsView } from './views/StatsView.js';
import { TrackerView } from './views/TrackerView.js';
import { onChangedReload } from './changed.js';
import { useStageImage } from './map/useMap.js';
import { DockQuick, Lage, LageAlarm, LageLog, LageTeam, StatusStrip, useShellOverview } from './shell.js';

const POLL_MS = 3_000;

type ViewId =
  | 'servers'
  | 'overview'
  | 'map'
  | 'minimap'
  | 'devices'
  | 'alarms'
  | 'stats'
  | 'fights'
  | 'tracker'
  | 'bases'
  | 'settings';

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
  { id: 'fights', label: 'Kämpfe', icon: IconSwords },
  { id: 'tracker', label: 'Spieler & Tracker', icon: IconRadar },
  { id: 'bases', label: 'Basen', icon: IconBuildingCastle },
];
const SETTINGS_NAV: NavItem = { id: 'settings', label: 'Einstellungen', icon: IconSettings };
const ALL_NAV = [SERVER_NAV, ...ACTIVE_NAV, SETTINGS_NAV];
/** Ansichten ohne Lage-Spalte: ohne Bezug zum aktiven Server oder mit demselben Inhalt (RCP-0063) */
const NO_LAGE: ReadonlySet<ViewId> = new Set(['servers', 'overview', 'settings']);

function NavButton(props: {
  item: NavItem;
  current: ViewId;
  onSelect: (id: ViewId) => void;
  count?: number;
  /** Kleiner Punkt mit diesem Hinweis (neue Version) */
  dot?: string;
}) {
  const { item, current, onSelect, count, dot } = props;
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
      {count ? (
        <span className="cnt" data-testid="nav-count" aria-label={`${count} ungelesen`}>
          {count > 99 ? '99+' : count}
        </span>
      ) : null}
      {dot ? <span className="navdot" data-testid="nav-dot" role="img" aria-label={dot} title={dot} /> : null}
    </button>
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
  const alarms = useAlarms();
  const [update, setUpdate] = useState<UpdateState>();
  /** Stelle, auf der die Karte öffnet (Sprung von einer Basis zu ihrem Marker); jede andere Wahl der Ansicht verwirft sie */
  const [mapFocus, setMapFocus] = useState<{ x: number; y: number }>();
  /** Zählt Sprünge aus „Kämpfe“ zum Abschnitt „Rust-Client auf diesem PC“ der Einstellungen (RCP-0048) */
  const [clientFocus, setClientFocus] = useState(0);
  /** Eingabe, mit der „Spieler hinzufügen“ im Tracker öffnet (Sprung von „Tracken“ an einem Gegner, RCP-0048) */
  const [trackerInput, setTrackerInput] = useState<{ text: string; n: number }>();
  /** Einrichtungs-Assistent (RCP-0058): offen oder geschlossen */
  const [wizard, setWizard] = useState(false);
  const loadUpdate = useCallback(() => window.rc.update().then(setUpdate, () => undefined), []);
  const reloadUpdate = useCallback(() => void loadUpdate(), [loadUpdate]);
  useEffect(() => {
    void loadUpdate();
    // ein neuer Hinweis meldet sich über `rc:changed`
    return onChangedReload(loadUpdate);
  }, [loadUpdate]);

  useEffect(() => {
    // Klick auf eine Benachrichtigung
    const offNavigate = window.rc.onNavigate((id) => {
      if (ALL_NAV.some((n) => n.id === id)) setView(id as ViewId);
    });
    // Sprachausgabe des Systems; fehlt sie (oder eine Stimme), bleibt es still
    const offSpeak = window.rc.onSpeak((text) => {
      try {
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.lang = 'de-DE';
        window.speechSynthesis.speak(utterance);
      } catch {
        // keine Sprachausgabe verfügbar
      }
    });
    return () => {
      offNavigate();
      offSpeak();
    };
  }, []);

  const loadState = useCallback(
    () =>
      window.rc
        .state()
        .then((s) => {
          setState(s);
          setError(undefined);
        })
        .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e))),
    [],
  );
  const reload = useCallback(() => void loadState(), [loadState]);

  useEffect(() => {
    window.rc.info().then(setInfo, () => undefined);
    // von selbst höchstens einmal je Start: nur ohne Rust+-Kopplung und solange weder beendet noch übersprungen
    window.rc.onboarding().then(
      (o) => {
        if (o.auto) setWizard(true);
      },
      () => undefined,
    );
    reload();
    const off = onChangedReload(loadState);
    // Der Stand der Verbindung ändert sich ohne Meldung (Abbruch, neuer Versuch): regelmäßig nachsehen
    const timer = setInterval(reload, POLL_MS);
    return () => {
      off();
      clearInterval(timer);
    };
  }, [reload, loadState]);

  const fail = (e: unknown) => setNotice({ ok: false, text: e instanceof Error ? e.message : String(e) });
  const actions: Actions = {
    reload,
    link: () => {
      setNotice(undefined);
      window.rc
        .link()
        .then((r) => {
          if (r.ok) {
            const own = `Gekoppelt: ${r.steamName}, gültig bis ${DATE.format(r.expiresAt)}`;
            // RCP-0060: als Betreiber im selben Zug auch der Account am Companion-Server; scheitert das, gilt die
            // eigene Kopplung trotzdem
            setNotice(
              r.server
                ? r.server.ok
                  ? { ok: true, text: `${own}. ${r.server.text}` }
                  : { ok: false, text: `${own}. Am Companion-Server nicht erneuert: ${r.server.text}` }
                : { ok: true, text: own },
            );
          } else if (r.reason !== 'cancelled') setNotice({ ok: false, text: r.text });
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
      // RCP-0064: die Karte ist die Startansicht eines Servers
      setView('map');
    },
  };

  const active = state?.servers.find((s) => s.active);
  const shown = state?.servers.find((s) => s.id === target) ?? active;
  const current = ALL_NAV.find((n) => n.id === view) ?? SERVER_NAV;
  const overview = useShellOverview(shown?.id);
  /** Kartenbild hinter den Feldern; die Kartenansicht zeichnet die Karte selbst */
  const stageImage = useStageImage(view === 'map' ? undefined : shown?.relayId);
  const select = (id: ViewId) => {
    setNotice(undefined);
    setMapFocus(undefined);
    setClientFocus(0);
    setTrackerInput(undefined);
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
        {shown ? <StatusStrip key={shown.id} relayId={shown.relayId} overview={overview} /> : null}
      </header>
      <nav aria-label="Bereiche" className="topnav">
        <NavButton item={SERVER_NAV} current={view} onSelect={select} />
        <span className="grp" aria-hidden="true" />
        {ACTIVE_NAV.map((item) => (
          <NavButton
            key={item.id}
            item={item}
            current={view}
            onSelect={select}
            count={item.id === 'alarms' && view !== 'alarms' ? alarms.data?.unread : undefined}
          />
        ))}
      </nav>
      <div className="app">
        {stageImage ? (
          <div
            className="stagebg"
            style={{ backgroundImage: `url(${stageImage})` }}
            aria-hidden="true"
            data-testid="stage-image"
          />
        ) : null}
        {/* in der Karte liegen Team, Alarm und Protokoll in deren eigenen Feldern (RCP-0065) */}
        {shown && view !== 'map' && !NO_LAGE.has(view) ? (
          <Lage overview={overview} alarms={alarms.data} goAlarms={() => select('alarms')} />
        ) : null}
        <main className="content">
          {info?.startError && (
            <div className="alertbar" role="alert" data-testid="start-error">
              {info.startError}
            </div>
          )}
          {view === 'servers' ? (
            <ServersView state={state} error={error} notice={notice} actions={actions} />
          ) : view === 'overview' ? (
            <OverviewView
              key={shown?.id ?? 0}
              serverId={shown?.id}
              relayId={shown?.relayId}
              name={shown?.name}
              alarms={alarms.data}
              reloadAlarms={alarms.reload}
              goServers={() => select('servers')}
              goDevices={() => select('devices')}
              goAlarms={() => select('alarms')}
            />
          ) : view === 'devices' ? (
            <DevicesView
              key={shown?.id ?? 0}
              relayId={shown?.relayId}
              name={shown?.name}
              goServers={() => select('servers')}
            />
          ) : view === 'map' ? (
            <MapView
              key={shown?.id ?? 0}
              name={shown?.name}
              goServers={() => select('servers')}
              goMinimap={() => select('minimap')}
              focus={mapFocus}
              left={shown ? <LageTeam overview={overview} /> : null}
              rightTop={shown ? <LageAlarm alarms={alarms.data} goAlarms={() => select('alarms')} /> : null}
              rightBottom={shown ? <LageLog /> : null}
            />
          ) : view === 'minimap' ? (
            <MinimapView goMap={() => select('map')} />
          ) : view === 'alarms' ? (
            <AlarmsView
              key={shown?.id ?? 0}
              state={alarms.data}
              reload={alarms.reload}
              name={shown?.name}
              goServers={() => select('servers')}
            />
          ) : view === 'stats' ? (
            <StatsView
              key={shown?.id ?? 0}
              name={shown?.name}
              goServers={() => select('servers')}
              goMap={() => select('map')}
            />
          ) : view === 'fights' ? (
            <FightsView
              key={shown?.id ?? 0}
              name={shown?.name}
              goServers={() => select('servers')}
              goSettings={() => {
                select('settings');
                setClientFocus((n) => n + 1);
              }}
              goMap={(at) => {
                select('map');
                setMapFocus(at);
              }}
              goTracker={(text) => {
                select('tracker');
                setTrackerInput((cur) => ({ text, n: (cur?.n ?? 0) + 1 }));
              }}
            />
          ) : view === 'tracker' ? (
            <TrackerView
              key={shown?.id ?? 0}
              prefill={trackerInput}
              name={shown?.name}
              goServers={() => select('servers')}
              goSettings={() => select('settings')}
              startOnboarding={() => {
                setNotice(undefined);
                setWizard(true);
              }}
            />
          ) : view === 'bases' ? (
            <BasesView
              key={shown?.id ?? 0}
              name={shown?.name}
              goServers={() => select('servers')}
              goMap={(at) => {
                select('map');
                setMapFocus(at);
              }}
            />
          ) : view === 'settings' ? (
            <SettingsView
              state={state}
              info={info}
              update={update}
              reloadUpdate={reloadUpdate}
              notice={notice}
              actions={actions}
              clientFocus={clientFocus}
              startOnboarding={() => {
                setNotice(undefined);
                setWizard(true);
              }}
            />
          ) : (
            <Placeholder title={current.label} />
          )}
        </main>
      </div>
      <footer className="dock">
        {shown ? <DockQuick key={shown.id} relayId={shown.relayId} alarms={alarms.data} /> : null}
        <div className="footbar">
          <nav aria-label="App">
            <NavButton
              item={SETTINGS_NAV}
              current={view}
              onSelect={select}
              dot={update?.available ? `Version ${update.available.version} ist verfügbar` : undefined}
            />
          </nav>
          {info && (
            <div className="version" title={info.dataDir} data-testid="version">
              Version {info.version}
            </div>
          )}
        </div>
      </footer>
      {wizard ? (
        <OnboardingWizard
          state={state}
          notice={notice}
          actions={actions}
          onClose={() => {
            setWizard(false);
            setNotice(undefined);
          }}
        />
      ) : null}
    </div>
  );
}
