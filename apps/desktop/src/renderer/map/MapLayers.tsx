// Ebenen der Karte über dem Bild: Raster und Zonen als SVG, Beschriftungen und Marker als HTML. Alles liegt in
// Koordinaten des skalierten Bilds und bewegt sich mit ihm; gezeichnet wird nur, was im Fenster `win` liegt
// (sichtbarer Ausschnitt plus Rand, in Stufen), damit auch große Karten bei starkem Zoom wenige Knoten haben.
import { IconHome2, IconSkull } from '@tabler/icons-react';
import { memo, useMemo, type CSSProperties } from 'react';
import {
  MEMBER_COLORS,
  type MapDeath,
  type MapHeatCell,
  type MapLayers as LayerFlags,
  type MapRustMarker,
  type MapTeamMember,
  type MapTrack,
} from '../../shared/api.js';
import { columnName, gridCell, gridCount, pixelsPerMeter, worldToPixel, type MapGeo } from '../../shared/mapgeo.js';
import { ITEM_COLORS, itemCenter, type MapItemInput, type MapItemTeam } from '../../shared/mapitems.js';
import { STAMP } from '../ui.js';
import { ITEM_GLYPHS } from './icons.js';

/** Ab diesem Zoom (Bildschirmpixel je Meter) sind auch kleine Monumente beschriftet */
const MINOR_PX_PER_M = 0.35;
/** Ab dieser Zellgröße auf dem Bildschirm trägt jedes Planquadrat seinen Namen */
const CELL_LABEL_PX = 72;
/** Beschriftungen ragen über ihren Bezugspunkt hinaus: so weit außerhalb des Fensters bleiben sie stehen */
const LABEL_MARGIN = 240;
/** Todes-Heatmap: Radius eines einzelnen Todes in Metern, wächst mit der Zahl der Tode in der Zelle */
const HEAT_RADIUS_M = 80;
/** Kleiner wird ein Fleck der Heatmap auf dem Bildschirm nicht (Pixel) */
const HEAT_MIN_PX = 9;
/** Ab diesem Zoom (Bildschirmpixel je Meter) steht auf jedem Todesort ein Schädel; darunter zeigt nur die Heatmap */
const SKULL_PX_PER_M = 0.3;
const NO_TRACKS: MapTrack[] = [];
const NO_HEAT: MapHeatCell[] = [];

export interface ShownItem extends MapItemInput {
  /** `null`: Entwurf, noch nicht gespeichert */
  id: number | null;
  /** Name der verknüpften Basis (RCP-0043): der Marker trägt dann ein kleines Kennzeichen */
  base?: string;
  /** Team-Eintrag (RCP-0054): Einträge anderer zeigt die Ebene „Einträge von Teammitgliedern“, die eigenen „own“ */
  team?: MapItemTeam;
}

/** Hinweis im Tooltip: Team-Eintrag, von wem */
const owner = (i: ShownItem): string =>
  i.team ? (i.team.owner === null ? 'Team (von dir)' : `Team, von ${i.team.owner}`) : '';

/** Klassen eines Eintrags nach Herkunft (RCP-0054) */
const teamClass = (i: ShownItem) => (i.team ? (i.team.owner === null ? ' shared' : ' shared foreign') : '');

/** Ausschnitt in Pixeln des skalierten Bilds */
export interface LayerWindow {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Radius fürs Zeichnen: nie negativ oder unbestimmt (halb getippte Zahl im Formular) */
const size = (v: number | null): number => (v !== null && Number.isFinite(v) && v > 0 ? v : 0);

export const MapLayers = memo(function MapLayers(props: {
  geo: MapGeo;
  monuments: { name: string; minor: boolean; x: number; y: number }[];
  s: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  layers: LayerFlags;
  team: MapTeamMember[];
  deaths: MapDeath[];
  markers: MapRustMarker[];
  items: ShownItem[];
  self: string | null;
  activeId: number | null | undefined;
  /** Wege je Mitglied (nur bei eingeschalteter Ebene geladen) */
  tracks?: MapTrack[];
  /** Todesorte gerastert, für die Heatmap */
  heat?: MapHeatCell[];
}) {
  const { geo, s, layers, x0, y0, x1, y1 } = props;
  /** Eigene Einträge auf der Ebene „own“, Team-Einträge anderer auf „shared“ (RCP-0054) */
  const show = (i: ShownItem) => (i.team && i.team.owner !== null ? layers.shared : layers.own);
  const tracks = props.tracks ?? NO_TRACKS;
  const heat = props.heat ?? NO_HEAT;
  const k = pixelsPerMeter(geo);
  // Wege in Bildpixeln, ein Pfad je Mitglied: unabhängig vom Zoom, also nur bei neuen Daten neu gerechnet
  const { width, height, oceanMargin, mapSize } = geo;
  const paths = useMemo(() => {
    const g = { width, height, oceanMargin, mapSize };
    return tracks.map((t) => {
      let d = '';
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const seg of t.segments) {
        for (let i = 0; i + 1 < seg.length; i += 2) {
          const p = worldToPixel(g, seg[i]!, seg[i + 1]!);
          d += `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
          minX = Math.min(minX, p.x);
          minY = Math.min(minY, p.y);
          maxX = Math.max(maxX, p.x);
          maxY = Math.max(maxY, p.y);
        }
      }
      return { steamId: t.steamId, color: MEMBER_COLORS[t.color % MEMBER_COLORS.length]!, d, minX, minY, maxX, maxY };
    });
  }, [tracks, width, height, oceanMargin, mapSize]);
  /** Lage im skalierten Bild */
  const px = (x: number, y: number) => {
    const p = worldToPixel(geo, x, y);
    return { x: p.x * s, y: p.y * s };
  };
  const near = (p: { x: number; y: number }, margin = LABEL_MARGIN) =>
    p.x >= x0 - margin && p.x <= x1 + margin && p.y >= y0 - margin && p.y <= y1 + margin;
  const at = (p: { x: number; y: number }): CSSProperties => ({ left: p.x, top: p.y });
  const n = gridCount(geo.mapSize);
  const cell = gridCell(geo.mapSize);
  const cellW = cell * k.x * s;
  const cellH = cell * k.y * s;
  const zoom = k.x * s;
  const origin = px(0, geo.mapSize);
  const end = px(geo.mapSize, 0);
  const all: number[] = Array.from({ length: n + 1 }, (_, i) => i);
  // Spalten und Zeilen, die das Fenster berühren
  const cols = all.filter((i) => origin.x + i * cellW >= x0 - cellW && origin.x + i * cellW <= x1);
  const rows = all.filter((j) => origin.y + j * cellH >= y0 - cellH && origin.y + j * cellH <= y1);

  return (
    <div className="maplayers">
      <svg
        style={{ left: x0, top: y0 }}
        width={x1 - x0}
        height={y1 - y0}
        viewBox={`${x0} ${y0} ${x1 - x0} ${y1 - y0}`}
        aria-hidden="true"
        data-testid="map-svg"
      >
        {layers.grid && n > 0 ? (
          <g className="mapgrid" data-testid="map-grid">
            {cols.map((i) => {
              const x = origin.x + i * cellW;
              return <line key={`x${i}`} x1={x} y1={Math.max(origin.y, y0)} x2={x} y2={Math.min(end.y, y1)} />;
            })}
            {rows.map((j) => {
              const y = origin.y + j * cellH;
              return <line key={`y${j}`} x1={Math.max(origin.x, x0)} y1={y} x2={Math.min(end.x, x1)} y2={y} />;
            })}
          </g>
        ) : null}
        {layers.deaths && heat.length > 0 ? (
          <g className="mapheat" transform={`scale(${s})`} data-testid="map-heat">
            <defs>
              <radialGradient id="mapheat-fill">
                <stop offset="0" stopColor="#ff3b30" stopOpacity="0.85" />
                <stop offset="0.5" stopColor="#ff3b30" stopOpacity="0.4" />
                <stop offset="1" stopColor="#ff3b30" stopOpacity="0" />
              </radialGradient>
            </defs>
            {heat.map((c, i) => {
              // in Bildpixeln (die Gruppe skaliert); mehr Tode: größer und kräftiger
              const p = worldToPixel(geo, c.x, c.y);
              const weight = Math.min(c.n - 1, 4);
              const r = Math.max(HEAT_RADIUS_M * (1 + 0.25 * weight) * k.x, HEAT_MIN_PX / s);
              if (!near({ x: p.x * s, y: p.y * s }, r * s)) return null;
              return (
                <circle
                  // gerundete Mittelpunkte zweier Zellen können gleich sein
                  key={`${c.x}:${c.y}:${i}`}
                  cx={p.x}
                  cy={p.y}
                  r={r}
                  fill="url(#mapheat-fill)"
                  opacity={0.6 + 0.1 * weight}
                  data-n={c.n}
                />
              );
            })}
          </g>
        ) : null}
        {layers.paths && paths.length > 0 ? (
          <g className="mappaths" transform={`scale(${s})`} data-testid="map-paths">
            {paths.map((t) =>
              // nur Wege, die den Ausschnitt berühren
              t.maxX * s < x0 || t.minX * s > x1 || t.maxY * s < y0 || t.minY * s > y1 ? null : (
                <g key={t.steamId} data-testid="map-path" data-member={t.steamId}>
                  <path className="halo" d={t.d} />
                  <path d={t.d} stroke={t.color} />
                </g>
              ),
            )}
          </g>
        ) : null}
        {layers.markers
          ? props.markers.map((m, i) => {
              if (m.radius === null) return null;
              const p = px(m.x, m.y);
              const r = m.radius * k.x * s;
              return near(p, r) ? <circle key={`${m.id}:${i}`} className="rustzone" cx={p.x} cy={p.y} r={r} /> : null;
            })
          : null}
        {layers.own || layers.shared
          ? props.items.map((i) => {
              if (i.kind === 'marker' || !show(i)) return null;
              const color = ITEM_COLORS[i.color];
              const common = {
                className: `zone${i.id === props.activeId ? ' sel' : ''}${teamClass(i)}`,
                stroke: color,
                fill: color,
                'data-item': i.id ?? 'draft',
                'data-testid': 'map-zone',
              };
              if (i.kind === 'circle') {
                const p = px(i.x, i.y);
                const rx = size(i.radius) * k.x * s;
                if (!near(p, rx)) return null;
                return (
                  <ellipse key={i.id ?? 'draft'} {...common} cx={p.x} cy={p.y} rx={rx} ry={size(i.radius) * k.y * s} />
                );
              }
              const a = px(i.x, i.y2 ?? i.y);
              const b = px(i.x2 ?? i.x, i.y);
              if (b.x < x0 || a.x > x1 || b.y < y0 || a.y > y1) return null;
              return <rect key={i.id ?? 'draft'} {...common} x={a.x} y={a.y} width={b.x - a.x} height={b.y - a.y} />;
            })
          : null}
      </svg>
      {layers.grid && n > 0 ? (
        <div className="gridnames" aria-hidden="true">
          {cols
            .filter((i) => i < n)
            .map((i) => (
              <span key={`c${i}`} className="top" style={{ left: origin.x + (i + 0.5) * cellW, top: origin.y }}>
                {columnName(i)}
              </span>
            ))}
          {rows
            .filter((j) => j < n)
            .map((j) => (
              <span key={`r${j}`} className="side" style={{ left: origin.x, top: origin.y + (j + 0.5) * cellH }}>
                {j}
              </span>
            ))}
          {cellW >= CELL_LABEL_PX
            ? cols
                .filter((i) => i < n)
                .flatMap((i) =>
                  rows
                    .filter((j) => j < n)
                    .map((j) => (
                      <span
                        key={`${i}:${j}`}
                        className="cell"
                        data-testid="map-cell"
                        style={{ left: origin.x + i * cellW, top: origin.y + j * cellH }}
                      >
                        {columnName(i)}
                        {j}
                      </span>
                    )),
                )
            : null}
        </div>
      ) : null}
      {layers.monuments
        ? props.monuments.map((m, i) => {
            const p = px(m.x, m.y);
            if ((m.minor && zoom < MINOR_PX_PER_M) || !near(p)) return null;
            return (
              <span key={i} className={`mk mon${m.minor ? ' minor' : ''}`} style={at(p)} data-testid="map-monument">
                {m.name}
              </span>
            );
          })
        : null}
      {layers.markers
        ? props.markers.map((m, i) => {
            const p = px(m.x, m.y);
            if (!near(p)) return null;
            return (
              // Rust+ vergibt nicht jedem Marker eine eigene Nummer: die Stelle in der Liste gehört zum Schlüssel
              <span
                key={`${m.id}:${i}`}
                className="mk rust"
                style={at(p)}
                data-testid="map-rust-marker"
                data-type={m.type}
              >
                <i />
                {m.name ? `${m.label}: ${m.name}` : m.label}
              </span>
            );
          })
        : null}
      {layers.deaths && zoom >= SKULL_PX_PER_M
        ? props.deaths.map((d) => {
            const p = px(d.x, d.y);
            if (!near(p)) return null;
            return (
              <span
                key={d.id}
                className="mk death"
                style={at(p)}
                title={`${d.name} · ${STAMP.format(d.at)}${d.grid ? ` · ${d.grid}` : ''}`}
                data-testid="map-death"
              >
                <IconSkull size={14} stroke={2} aria-hidden="true" />
              </span>
            );
          })
        : null}
      {layers.own || layers.shared
        ? props.items.map((i) => {
            if (!show(i)) return null;
            const c = itemCenter(i);
            const p = px(c.x, c.y);
            // der Eintrag im Formular bleibt immer stehen (sonst verlöre das Formular beim Verschieben seinen Bezug)
            if (!near(p) && i.id !== props.activeId) return null;
            const color = ITEM_COLORS[i.color];
            const sel = i.id === props.activeId ? ' sel' : '';
            if (i.kind !== 'marker') {
              // Zonen fasst man an ihrem Namen an (die Fläche bleibt frei zum Verschieben der Karte)
              return (
                <button
                  type="button"
                  key={i.id ?? 'draft'}
                  className={`mk zonename${sel}${teamClass(i)}`}
                  style={{ ...at(p), borderColor: color }}
                  data-item={i.id ?? 'draft'}
                  data-testid="map-item"
                  data-owner={i.team ? (i.team.owner ?? 'self') : undefined}
                  title={[owner(i), i.note].filter(Boolean).join(' · ') || undefined}
                >
                  {i.name || 'Neue Zone'}
                  {i.team?.owner ? <span className="by"> · {i.team.owner}</span> : null}
                </button>
              );
            }
            const Glyph = ITEM_GLYPHS[i.icon];
            return (
              <button
                type="button"
                key={i.id ?? 'draft'}
                className={`mk own${sel}${teamClass(i)}`}
                style={at(p)}
                data-item={i.id ?? 'draft'}
                data-testid="map-item"
                data-owner={i.team ? (i.team.owner ?? 'self') : undefined}
                title={
                  [owner(i), i.base !== undefined ? `Basis „${i.base}“` : '', i.note].filter(Boolean).join(' · ') ||
                  undefined
                }
              >
                <span className="pin" style={{ background: color }}>
                  <Glyph size={14} stroke={2} aria-hidden="true" />
                  {i.base !== undefined ? (
                    <span className="basebadge" data-testid="map-base-badge" aria-label="Basis">
                      <IconHome2 size={9} stroke={2.5} aria-hidden="true" />
                    </span>
                  ) : null}
                </span>
                <span className="nm">{i.name || 'Neuer Marker'}</span>
                {i.team?.owner ? <span className="by">{i.team.owner}</span> : null}
              </button>
            );
          })
        : null}
      {layers.team
        ? props.team.map((m) => {
            const p = px(m.x, m.y);
            if (!near(p)) return null;
            return (
              <span
                key={m.steamId}
                className={`mk team${m.online ? '' : ' off'}${m.alive ? '' : ' dead'}${m.steamId === props.self ? ' me' : ''}`}
                style={at(p)}
                data-testid="map-team"
                title={`${m.name}${m.grid ? ` · ${m.grid}` : ''}${m.alive ? '' : ' · tot'}${m.online ? '' : ' · offline'}`}
              >
                <i>{m.alive ? null : <IconSkull size={11} stroke={2.25} aria-hidden="true" />}</i>
                <span className="nm">{m.name}</span>
              </span>
            );
          })
        : null}
    </div>
  );
});
