import {
  IconInfoCircle,
  IconMap2,
  IconMapPin,
  IconPlus,
  IconRefresh,
  IconServer2,
  IconStack2,
  IconUsers,
} from '@tabler/icons-react';
import { useRef, useState, type ReactNode } from 'react';
import {
  LAYER_NAMES,
  MAP_LAYERS,
  MEMBER_COLORS,
  PATH_HOURS,
  type MapInfo,
  type MapLayer,
  type MapPathOptions,
  type MapState,
  type MapViewport,
} from '../../shared/api.js';
import { gridCount } from '../../shared/mapgeo.js';
import { ITEM_COLORS, ITEMS_MAX, KIND_NAMES } from '../../shared/mapitems.js';
import { MapCanvas, type MapCanvasHandle } from '../map/MapCanvas.js';
import { useMap } from '../map/useMap.js';
import { useTracks } from '../map/useTracks.js';
import { Notice, Skel, STAMP, type Notice as NoticeData } from '../ui.js';

/** Ausschnitt der zuletzt gezeigten Karte: ein Wechsel der Ansicht soll ihn nicht verlieren */
let remembered: { id: string; view: MapViewport } | undefined;
/** Felder über der Karte ausgeblendet (RCP-0068); gilt für diesen Lauf der App */
let fieldsHidden = false;

const HOURS_NAMES: Record<MapPathOptions['hours'], string> = { 1: '1 h', 6: '6 h', 24: '24 h', 0: 'Wipe' };

/** Breite der schwebenden Felder links (Lage) und rechts (Ebenen) samt Abstand, wie in `styles.css` (RCP-0064) */
const STAGE_PAD = 294;
/** Höhe des schwebenden Kopfs samt Abstand */
const STAGE_TOP = 76;

export function layerNote(layer: MapLayer, data: MapState & { map: MapInfo }): string {
  const n = gridCount(data.map.mapSize);
  if (layer === 'grid') return `${n} × ${n}`;
  if (layer === 'monuments') return String(data.map.monuments.length);
  if (layer === 'team') return data.connection.connected ? `${data.team.length} · live` : 'keine Verbindung';
  if (layer === 'paths') return data.layers.paths ? HOURS_NAMES[data.paths.hours] : 'aus';
  if (layer === 'deaths')
    return `${data.deaths.length}${data.deaths.length >= 100 ? '+' : ''} · ${HOURS_NAMES[data.paths.hours]}`;
  if (layer === 'markers') return data.connection.connected ? String(data.markers.length) : 'keine Verbindung';
  const local = data.items.filter((i) => !i.team).length;
  if (layer === 'own') return `${local} von ${ITEMS_MAX}${data.shared ? ` · Team ${data.shared.own}` : ''}`;
  // RCP-0054: Einträge anderer Teammitglieder
  if (!data.shared) return 'nur per Steam';
  const foreign = data.items.filter((i) => i.team && i.team.owner !== null).length;
  return data.shared.live || data.shared.at === null
    ? String(foreign)
    : `${foreign} · Stand ${STAMP.format(data.shared.at)}`;
}

/** Stand der Team-Einträge, wenn sie nicht aktuell sind (RCP-0054) */
export function sharedNote(data: MapState): string | null {
  const s = data.shared;
  if (!s || (s.live && !s.text)) return null;
  if (s.at === null) return s.text ?? 'Team-Einträge werden geladen …';
  return `Team-Einträge: Stand von ${STAMP.format(s.at)}, ohne Verbindung zum Companion-Server nur lesen.${s.text ? ` ${s.text}` : ''}`;
}

/** Zoom (Bildschirmpixel je Meter) beim Sprung aus der Ansicht „Basen“ zu einem Marker */
const FOCUS_ZOOM = 0.3;

export function MapView(props: {
  name: string | undefined;
  goServers: () => void;
  goMinimap: () => void;
  /** Die Karte öffnet auf dieser Stelle (Sprung von einer Basis zu ihrem Marker, RCP-0043) */
  focus?: { x: number; y: number };
  /** Felder des Rahmens in der Karte (RCP-0065): links über den Ebenen, rechts über und unter „Marker & Zonen“ */
  left?: ReactNode;
  rightTop?: ReactNode;
  rightBottom?: ReactNode;
  /** Ein Alarm steht an: die Felder bleiben sichtbar, auch wenn sie ausgeblendet wurden (RCP-0068) */
  alert?: boolean;
}) {
  const [hidden, setHidden] = useState(fieldsHidden);
  const fields = !hidden || props.alert === true;
  const handle = useMap();
  const { data, error } = handle;
  const canvas = useRef<MapCanvasHandle>(null);
  const [notice, setNotice] = useState<NoticeData>();
  const [reloading, setReloading] = useState(false);
  const tracks = useTracks(
    data?.relayId,
    data?.map?.wipe,
    data?.layers.paths ?? false,
    data?.layers.deaths ?? false,
    JSON.stringify(data?.paths ?? null),
  );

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
  const setPaths = (patch: Partial<MapPathOptions>) => {
    window.rc.setMapPaths(patch).then(
      () => handle.reload(),
      () => undefined,
    );
  };
  const toggle = (layer: MapLayer, on: boolean) => {
    window.rc.setMapLayers({ [layer]: on }).then(
      () => handle.reload(),
      () => undefined,
    );
  };

  return (
    <section data-testid="view-map" className={`mapview${fields ? '' : ' nofields'}`}>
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
            aria-pressed={!hidden}
            disabled={hidden && props.alert === true}
            title={
              hidden && props.alert === true
                ? 'Solange ein Alarm ansteht, bleiben die Felder sichtbar'
                : 'Team, Ebenen, Marker und Protokoll über der Karte ein- oder ausblenden'
            }
            data-testid="map-fields"
            onClick={() => {
              fieldsHidden = !hidden;
              setHidden(fieldsHidden);
            }}
          >
            {hidden ? 'Felder einblenden' : 'Felder ausblenden'}
          </button>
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
            pad={fields ? STAGE_PAD : 0}
            padTop={STAGE_TOP}
            initialView={
              props.focus ? { ...props.focus, zoom: FOCUS_ZOOM } : remembered?.id === map.id ? remembered.view : null
            }
            onView={(view) => (remembered = { id: map.id, view })}
            reload={handle.reload}
            tracks={tracks}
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
        <div className="mapleft" data-testid="map-left">
          {props.left}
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
            {data && (data.layers.paths || data.layers.deaths) ? (
              <div className="pathopts" data-testid="map-paths-options">
                <div className="m">Zeitraum für Wege und Todesorte</div>
                <div className="chips" role="group" aria-label="Zeitraum für Wege und Todesorte">
                  {PATH_HOURS.map((h) => (
                    <button
                      type="button"
                      key={h}
                      className={`chip${data.paths.hours === h ? ' on' : ''}`}
                      aria-pressed={data.paths.hours === h}
                      data-testid={`map-paths-hours-${h}`}
                      onClick={() => setPaths({ hours: h })}
                    >
                      {h === 0 ? 'Ganzer Wipe' : `Letzte ${h} h`}
                    </button>
                  ))}
                </div>
                {!data.layers.paths ? null : !tracks ? (
                  <div data-testid="skeleton">
                    <Skel w="lg" />
                  </div>
                ) : tracks.members.length === 0 ? (
                  <div className="m">Noch keine Wege erfasst. Die App zeichnet nur auf, solange sie läuft.</div>
                ) : (
                  tracks.members.map((m) => {
                    const hidden = data.paths.hidden.includes(m.steamId);
                    return (
                      <label className="layer" key={m.steamId}>
                        <input
                          type="checkbox"
                          checked={!hidden}
                          data-testid="map-paths-member"
                          onChange={(e) =>
                            setPaths({
                              hidden: e.target.checked
                                ? data.paths.hidden.filter((id) => id !== m.steamId)
                                : [...data.paths.hidden, m.steamId],
                            })
                          }
                        />
                        <i className="pathdot" style={{ background: MEMBER_COLORS[m.color] }} aria-hidden="true" />
                        <span className="nm">{m.name}</span>
                        <span className="m">
                          {hidden
                            ? ''
                            : tracks.tracks.some((t) => t.steamId === m.steamId)
                              ? ''
                              : 'kein Weg im Zeitraum'}
                        </span>
                      </label>
                    );
                  })
                )}
              </div>
            ) : null}
            <div className="mapinfo">
              <IconInfoCircle size={14} stroke={1.75} aria-hidden="true" />
              <span>
                Schädel stehen erst ab näherem Zoom auf den Todesorten, weiter weg zeigt nur die Heatmap. Cargo, Heli,
                Chinook und Automaten liefert Rust+ seit August 2026 nicht mehr. Die Karte zeigt nur, was noch ankommt.
              </span>
            </div>
          </div>
        </div>
        <div className="mapside">
          {props.rightTop}
          <div className="panel">
            <h2>
              <IconMapPin size={15} stroke={1.75} aria-hidden="true" />
              Marker &amp; Zonen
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
            {data && sharedNote(data) ? (
              <div className="m warn" role="note" data-testid="map-shared-status">
                {sharedNote(data)}
              </div>
            ) : null}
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
                {data.items
                  .filter((i) => (i.team && i.team.owner !== null ? data.layers.shared : true))
                  .map((i) => (
                    <button
                      type="button"
                      className="mkrow"
                      key={i.id}
                      title={i.note || undefined}
                      data-testid="map-item-row"
                      data-owner={i.team ? (i.team.owner ?? 'self') : undefined}
                      onClick={() => canvas.current?.focusItem(i.id)}
                    >
                      <span
                        className={`dotc${i.kind === 'marker' ? '' : ' zone'}`}
                        style={{ background: ITEM_COLORS[i.color] }}
                      />
                      <span className="nm">{i.name}</span>
                      {i.team ? (
                        <span className="who" title="Team-Eintrag am Companion-Server">
                          <IconUsers size={11} stroke={1.75} aria-hidden="true" /> {i.team.owner ?? 'Team'}
                        </span>
                      ) : null}
                      <span className="m">{i.kind === 'marker' ? '' : KIND_NAMES[i.kind]}</span>
                      <span className="badge">{i.grid ?? '–'}</span>
                    </button>
                  ))}
              </div>
            )}
          </div>
          {props.rightBottom}
        </div>
      </div>
    </section>
  );
}
