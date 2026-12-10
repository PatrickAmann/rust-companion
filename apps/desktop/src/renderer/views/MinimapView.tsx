// Ansicht „Minimap“ im Hauptfenster: öffnet und schließt das Fenster der Minimap und trägt dessen Einstellungen.
import { IconDeviceDesktop, IconExternalLink, IconInfoCircle, IconStack2, IconX } from '@tabler/icons-react';
import { LAYER_NAMES, MAP_LAYERS } from '../../shared/api.js';
import { useMinimap } from '../map/useMinimap.js';
import { Skel } from '../ui.js';

const OPACITY_MIN = 40;

export function MinimapView(props: { goMap: () => void }) {
  const mini = useMinimap();
  const { data } = mini;
  const percent = Math.round((data?.opacity ?? 1) * 100);

  return (
    <section data-testid="view-minimap">
      <div className="head">
        <div>
          <h1>Minimap</h1>
          <div className="sub">
            Eigenes Fenster, z. B. auf dem zweiten Monitor. Dieselbe Karte wie im Hauptfenster: Marker und Zonen auch
            dort anlegen und bearbeiten.
          </div>
        </div>
        <div className="acts">
          <button
            type="button"
            className={`btn${data?.open ? '' : ' pri'}`}
            disabled={!data}
            data-testid="minimap-toggle"
            onClick={() => mini.set({ open: !data?.open })}
          >
            {data?.open ? (
              <IconX size={15} stroke={1.75} aria-hidden="true" />
            ) : (
              <IconExternalLink size={15} stroke={1.75} aria-hidden="true" />
            )}
            {data?.open ? 'Minimap schließen' : 'Minimap öffnen'}
          </button>
        </div>
      </div>
      {mini.error && (
        <div className="alertbar" role="alert">
          Die Minimap konnte nicht gelesen werden: {mini.error}
        </div>
      )}
      <div className="minilayout">
        <div className="panel">
          <h2>
            <IconDeviceDesktop size={15} stroke={1.75} aria-hidden="true" />
            Fenster
          </h2>
          <div className="row">
            <span>Zustand</span>
            <span data-testid="minimap-state">
              {!data ? <Skel w="xs" /> : data.open ? <span className="ok">● offen</span> : 'geschlossen'}
            </span>
          </div>
          <div className="range">
            <label htmlFor="minimap-opacity">Deckkraft</label>
            <input
              id="minimap-opacity"
              type="range"
              min={OPACITY_MIN}
              max={100}
              step={5}
              value={percent}
              disabled={!data}
              data-testid="minimap-opacity"
              onChange={(e) => mini.set({ opacity: e.target.valueAsNumber / 100 })}
            />
            <span data-testid="minimap-opacity-value">{data ? `${percent} %` : <Skel w="xs" />}</span>
          </div>
          {data && !data.opacitySupported ? (
            <div className="m">Die Deckkraft wirkt unter Windows; auf diesem System wird der Wert nur gemerkt.</div>
          ) : null}
          <div className="sw">
            <span>
              Mitlaufen <span className="m">Ausschnitt folgt dir</span>
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={data?.follow ?? false}
              aria-label="Mitlaufen"
              className={`toggle${data?.follow ? ' on' : ''}`}
              disabled={!data}
              data-testid="minimap-follow-setting"
              onClick={() => mini.set({ follow: !data?.follow })}
            />
          </div>
          <div className="sw">
            <span>
              Lage und Größe <span className="m">merkt sich die App beim Verschieben</span>
            </span>
            <button type="button" className="btn sm" disabled={!data} data-testid="minimap-reset" onClick={mini.reset}>
              Zurücksetzen
            </button>
          </div>
          <div className="mapinfo">
            <IconInfoCircle size={14} stroke={1.75} aria-hidden="true" />
            <span>
              Ein normales Fenster: Bei Rust im Vollbild liegt es dahinter, auf dem zweiten Monitor bleibt es sichtbar.
              Die App legt nichts über das Spiel; Facepunch hat das bei anderen Tools beanstandet.
            </span>
          </div>
        </div>
        <div className="panel">
          <h2>
            <IconStack2 size={15} stroke={1.75} aria-hidden="true" />
            Ebenen der Minimap
          </h2>
          {MAP_LAYERS.map((layer) => (
            <label className="layer" key={layer}>
              <input
                type="checkbox"
                checked={data?.layers[layer] ?? true}
                disabled={!data}
                data-testid={`minimap-layer-${layer}`}
                onChange={(e) => mini.set({ layers: { [layer]: e.target.checked } })}
              />
              {LAYER_NAMES[layer]}
            </label>
          ))}
          <div className="mapinfo">
            <IconInfoCircle size={14} stroke={1.75} aria-hidden="true" />
            <span>
              Die Ebenen der Karte im Hauptfenster stellst du{' '}
              <button type="button" className="link inline" onClick={props.goMap}>
                dort
              </button>{' '}
              getrennt ein. Eigene Marker und Zonen sind in beiden Fenstern dieselben, ebenso Zeitraum und Auswahl der
              Wege.
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}
