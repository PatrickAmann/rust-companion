import { IconServer2 } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import type { Overview } from '../../shared/api.js';
import { deviceState, Toggle, useDevices } from '../devices.js';
import { CLOCK, DATE, daysAgo, NUMBER, Skel, SkelLines } from '../ui.js';

const OVERVIEW_POLL_MS = 5_000;

/** Letzter Stand je Server, damit die Übersicht beim Zurückkehren sofort Werte zeigt */
const lastOverview = new Map<number, Overview>();

export function OverviewView(props: {
  serverId: number | undefined;
  relayId: string | undefined;
  name: string | undefined;
  goServers: () => void;
  goDevices: () => void;
}) {
  const { serverId } = props;
  const devices = useDevices(props.relayId);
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
            Geräte <span>{devices.data ? devices.data.devices.length : ''}</span>
          </div>
          {!devices.data ? (
            <SkelLines rows={2} />
          ) : devices.data.devices.length > 0 ? (
            devices.data.devices.map((d) => {
              const state = deviceState(d, Date.now());
              return (
                <div className="line" key={d.entityId} data-testid="device">
                  <div className="grow">
                    <div className="sel">{d.name}</div>
                    <div className="m">
                      {state ? <span className={state.tone}>{state.text}</span> : <Skel w="xs" />}
                    </div>
                  </div>
                  {d.kind === 'switch' ? (
                    <Toggle
                      device={d}
                      connected={devices.data?.connection.connected ?? false}
                      busy={devices.pending.has(d.entityId)}
                      onToggle={() => devices.toggle(d)}
                    />
                  ) : (
                    <span className="k">{d.type}</span>
                  )}
                </div>
              );
            })
          ) : (
            <div className="k empty">Noch keine Geräte gekoppelt. Im Spiel am Gerät „Pair“ wählen.</div>
          )}
          {devices.notice && !devices.notice.ok ? (
            <div className="m warn foot" role="status" data-testid="overview-device-notice">
              {devices.notice.text}
            </div>
          ) : null}
          {devices.data && devices.data.devices.length > 0 ? (
            <div className="foot">
              <button type="button" className="link" onClick={props.goDevices} data-testid="overview-all-devices">
                Alle Geräte
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
