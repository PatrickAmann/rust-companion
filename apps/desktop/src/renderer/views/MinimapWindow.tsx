// Inhalt des Fensters „Minimap“: dieselbe Karte wie im Hauptfenster, kompakt und ohne Seitenleiste.
import { IconCurrentLocation } from '@tabler/icons-react';
import { useCallback, useEffect } from 'react';
import type { MapViewport } from '../../shared/api.js';
import { MapCanvas } from '../map/MapCanvas.js';
import { useMap } from '../map/useMap.js';
import { useMinimap } from '../map/useMinimap.js';
import { useTracks } from '../map/useTracks.js';

export function MinimapWindow() {
  const handle = useMap();
  const mini = useMinimap();
  const { data } = handle;
  const map = data?.map;
  const server = data?.server;

  useEffect(() => {
    document.title = server ? `Minimap – ${server}` : 'Minimap – rust-companion';
  }, [server]);

  const setMini = mini.set;
  const onView = useCallback((view: MapViewport) => setMini({ view }), [setMini]);
  const me = data?.team.find((m) => m.steamId === data.self);
  const follow = mini.data?.follow ?? false;
  // Wege und Heatmap nur bei eingeschalteter Ebene; Zeitraum und Auswahl sind die der Karte im Hauptfenster
  const tracks = useTracks(
    data?.relayId,
    map?.wipe,
    mini.data?.layers.paths ?? false,
    mini.data?.layers.deaths ?? false,
    JSON.stringify(data?.paths ?? null),
  );

  return (
    <div className="miniwin" data-testid="minimap-window">
      {data && map && mini.data ? (
        <MapCanvas
          // nach „Zurücksetzen“ beginnt die Karte neu mit der ganzen Karte
          key={`${map.id}:${mini.data.resets}`}
          state={{ ...data, map }}
          imageUrl={handle.imageUrl}
          layers={mini.data.layers}
          compact
          initialView={mini.data.view}
          onView={onView}
          follow={follow}
          reload={handle.reload}
          tracks={tracks}
        />
      ) : (
        <div className="mapbox empty" data-testid="map-empty" data-status={data?.status ?? 'loading'}>
          {!data || !mini.data || data.status === 'loading' ? (
            <div className="maploading" data-testid="skeleton">
              Karte wird geladen …
            </div>
          ) : (
            <div className="mapnone">
              <div className="newsrv-title">{data.server === null ? 'Kein aktiver Server' : 'Keine Karte'}</div>
              <div className="k">{data.text}</div>
            </div>
          )}
        </div>
      )}
      <div className="ministrip" data-testid="minimap-strip">
        <span className="n">{server ?? 'Kein Server'}</span>
        {data ? <span className={data.connection.connected ? 'ok' : 'warn'}>● {data.connection.text}</span> : null}
        {me ? (
          <span>
            du: <b>{me.grid ?? '–'}</b>
          </span>
        ) : null}
        <button
          type="button"
          className={`btn sm${follow ? ' pri' : ''}`}
          aria-pressed={follow}
          disabled={!mini.data}
          title="Der Ausschnitt folgt dem eigenen Spieler"
          data-testid="minimap-follow"
          onClick={() => setMini({ follow: !follow })}
        >
          <IconCurrentLocation size={13} stroke={1.75} aria-hidden="true" />
          Mitlaufen
        </button>
      </div>
    </div>
  );
}
