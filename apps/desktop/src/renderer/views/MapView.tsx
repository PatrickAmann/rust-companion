import {
  IconInfoCircle,
  IconMap2,
  IconMapPin,
  IconPlus,
  IconRefresh,
  IconServer2,
  IconStack2,
} from '@tabler/icons-react';
import { useRef, useState } from 'react';
import {
  LAYER_NAMES,
  MAP_LAYERS,
  type MapInfo,
  type MapLayer,
  type MapState,
  type MapViewport,
} from '../../shared/api.js';
import { gridCount } from '../../shared/mapgeo.js';
import { ITEM_COLORS, ITEMS_MAX, KIND_NAMES } from '../../shared/mapitems.js';
import { MapCanvas, type MapCanvasHandle } from '../map/MapCanvas.js';
import { useMap } from '../map/useMap.js';
import { Notice, Skel, STAMP, type Notice as NoticeData } from '../ui.js';

/** Ausschnitt der zuletzt gezeigten Karte: ein Wechsel der Ansicht soll ihn nicht verlieren */
let remembered: { id: string; view: MapViewport } | undefined;

export function layerNote(layer: MapLayer, data: MapState & { map: MapInfo }): string {
  const n = gridCount(data.map.mapSize);
  if (layer === 'grid') return `${n} × ${n}`;
  if (layer === 'monuments') return String(data.map.monuments.length);
  if (layer === 'team') return data.connection.connected ? `${data.team.length} · live` : 'keine Verbindung';
  if (layer === 'deaths') return String(data.deaths.length);
  if (layer === 'markers') return data.connection.connected ? String(data.markers.length) : 'keine Verbindung';
  return `${data.items.length} von ${ITEMS_MAX}`;
}

export function MapView(props: { name: string | undefined; goServers: () => void; goMinimap: () => void }) {
  const handle = useMap();
  const { data, error } = handle;
  const canvas = useRef<MapCanvasHandle>(null);
  const [notice, setNotice] = useState<NoticeData>();
  const [reloading, setReloading] = useState(false);

  if (data && data.server === null) {
    return (
      <section data-testid="view-map">
        <div className="head">
          <div>
            <h1>Karte</h1>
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

  const map = data?.map;
  const connected = data?.connection.connected ?? false;
  const reloadImage = () => {
    setReloading(true);
    setNotice(undefined);
    window.rc
      .reloadMap()
      .then(
        (r) => setNotice(r.ok ? { ok: true, text: 'Kartenbild neu geladen.' } : { ok: false, text: r.text }),
        (e: unknown) => setNotice({ ok: false, text: e instanceof Error ? e.message : String(e) }),
      )
      .finally(() => {
        setReloading(false);
        void handle.reload();
      });
  };
  const toggle = (layer: MapLayer, on: boolean) => {
    window.rc.setMapLayers({ [layer]: on }).then(
      () => handle.reload(),
      () => undefined,
    );
  };

  return (
    <section data-testid="view-map" className="mapview">
      <div className="head">
        <div>
          <h1>Karte</h1>
          <div className="sub" data-testid="map-connection">
            {data?.server ?? props.name ?? ''}
            {data ? (
              <>
                {' · '}
                <span className={connected ? 'ok' : 'warn'}>● {data.connection.text}</span>
                {map && !map.current ? ` · Kartenbild vom ${STAMP.format(map.loadedAt)}, nicht abgeglichen` : ''}
              </>
            ) : null}
          </div>
        </div>
        <div className="acts">
          <button
            type="button"
            className="btn"
            disabled={!connected || reloading}
            title="Holt das Kartenbild neu von Rust+"
            data-testid="map-reload"
            onClick={reloadImage}
          >
            <IconRefresh size={15} stroke={1.75} aria-hidden="true" />
            Bild neu laden
          </button>
          <button type="button" className="btn" onClick={props.goMinimap}>
            Minimap
          </button>
        </div>
      </div>
      {error && (
        <div className="alertbar" role="alert">
          Die Karte konnte nicht gelesen werden: {error}
        </div>
      )}
      <Notice notice={notice} />
      <div className="mapwrap">
        {data && map ? (
          <MapCanvas
            key={map.id}
            ref={canvas}
            state={{ ...data, map }}
            imageUrl={handle.imageUrl}
            layers={data.layers}
            initialView={remembered?.id === map.id ? remembered.view : null}
            onView={(view) => (remembered = { id: map.id, view })}
            reload={handle.reload}
          />
        ) : (
          <div className="mapbox empty" data-testid="map-empty" data-status={data?.status ?? 'loading'}>
            {!data || data.status === 'loading' ? (
              <div className="maploading" data-testid="skeleton">
                Karte wird geladen …
              </div>
            ) : (
              <div className="mapnone">
                <IconMap2 size={28} stroke={1.5} aria-hidden="true" />
                <div className="newsrv-title">{data.status === 'error' ? 'Karte nicht geladen' : 'Keine Karte'}</div>
                <div className="k">{data.text}</div>
              </div>
            )}
          </div>
        )}
        <div className="mapside">
          <div className="panel">
            <h2>
              <IconStack2 size={15} stroke={1.75} aria-hidden="true" />
              Ebenen
            </h2>
            {MAP_LAYERS.map((layer) => (
              <label className="layer" key={layer}>
                <input
                  type="checkbox"
                  checked={data?.layers[layer] ?? true}
                  disabled={!data}
                  data-testid={`map-layer-${layer}`}
                  onChange={(e) => toggle(layer, e.target.checked)}
                />
                {LAYER_NAMES[layer]}
                <span className="m">
                  {data && map ? layerNote(layer, { ...data, map }) : data ? '' : <Skel w="xs" />}
                </span>
              </label>
            ))}
            <div className="mapinfo">
              <IconInfoCircle size={14} stroke={1.75} aria-hidden="true" />
              <span>
                Cargo, Heli, Chinook und Automaten liefert Rust+ seit August 2026 nicht mehr. Die Karte zeigt nur, was
                noch ankommt.
              </span>
            </div>
          </div>
          <div className="panel">
            <h2>
              <IconMapPin size={15} stroke={1.75} aria-hidden="true" />
              Eigene Marker &amp; Zonen
              <button
                type="button"
                className="btn sm r"
                disabled={!map}
                data-testid="map-new"
                onClick={() => canvas.current?.startTool('marker')}
              >
                <IconPlus size={13} stroke={1.75} aria-hidden="true" />
                Neu
              </button>
            </h2>
            {!data ? (
              <div data-testid="skeleton">
                <Skel w="lg" />
              </div>
            ) : data.items.length === 0 ? (
              <div className="k" data-testid="map-items-empty">
                {map
                  ? 'Noch keine. Rechtsklick auf die Karte oder „Neu“ setzt einen Marker; Zonen zeichnest du mit den Werkzeugen links auf der Karte.'
                  : 'Ohne Karte gibt es keine Marker.'}
              </div>
            ) : (
              <div className="mklist" data-testid="map-items">
                {data.items.map((i) => (
                  <button
                    type="button"
                    className="mkrow"
                    key={i.id}
                    title={i.note || undefined}
                    data-testid="map-item-row"
                    onClick={() => canvas.current?.focusItem(i.id)}
                  >
                    <span
                      className={`dotc${i.kind === 'marker' ? '' : ' zone'}`}
                      style={{ background: ITEM_COLORS[i.color] }}
                    />
                    <span className="nm">{i.name}</span>
                    <span className="m">{i.kind === 'marker' ? '' : KIND_NAMES[i.kind]}</span>
                    <span className="badge">{i.grid ?? '–'}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
