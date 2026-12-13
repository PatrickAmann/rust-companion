// Formular für einen eigenen Marker oder eine Zone (anlegen und bearbeiten), als kleines Fenster auf der Karte.
// RCP-0054: Sichtbarkeit „Nur ich“ oder „Team“ (nur per Steam am Companion-Server angemeldet); Team-Einträge anderer
// tragen den Namen des Besitzers, ohne Verbindung oder frische Team-Beziehung sind sie nur zu lesen.
import { IconTrash, IconUsers, IconX } from '@tabler/icons-react';
import { useState, type CSSProperties, type FormEvent } from 'react';
import {
  COLOR_NAMES,
  ICON_NAMES,
  ITEM_COLORS,
  ITEM_ICONS,
  KIND_NAMES,
  NAME_MAX,
  NOTE_MAX,
  RADIUS_MAX,
  RADIUS_MIN,
  SIDE_MIN,
  type ItemColor,
  type MapItemInput,
  type MapItemTeam,
} from '../../shared/mapitems.js';
import { ITEM_GLYPHS } from './icons.js';

const COLORS = Object.keys(ITEM_COLORS) as ItemColor[];

export function ItemEditor(props: {
  /** `null`: neuer Eintrag */
  id: number | null;
  input: MapItemInput;
  /** Planquadrat des Bezugspunkts */
  grid: string | null;
  mapSize: number;
  style: CSSProperties;
  busy: boolean;
  error: string | undefined;
  onChange: (next: MapItemInput) => void;
  onSave: () => void;
  onDelete: () => void;
  onClose: () => void;
  /** Team-Einträge möglich (per Steam am Companion-Server angemeldet, RCP-0054) */
  teamAvailable: boolean;
  /** Angaben zum Team-Eintrag; fehlt bei eigenen und neuen Einträgen */
  team?: MapItemTeam;
}) {
  const { id, input, onChange, team } = props;
  const readOnly = team?.readOnly ?? null;
  const foreign = team !== undefined && team.owner !== null;
  const [confirm, setConfirm] = useState(false);
  const set = (patch: Partial<MapItemInput>) => onChange({ ...input, ...patch });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    props.onSave();
  };
  const width = input.x2 === null ? 0 : Math.round(input.x2 - input.x);
  const height = input.y2 === null ? 0 : Math.round(input.y2 - input.y);
  /** Rechteck: Größe ändern um die Mitte, in den Grenzen der Karte; halb getippte Zahlen bleiben ohne Wirkung */
  const resize = (w: number, h: number) => {
    if (input.x2 === null || input.y2 === null || !(w > 0) || !(h > 0)) return;
    const cx = (input.x + input.x2) / 2;
    const cy = (input.y + input.y2) / 2;
    const clamp = (v: number) => Math.min(props.mapSize, Math.max(0, v));
    set({ x: clamp(cx - w / 2), x2: clamp(cx + w / 2), y: clamp(cy - h / 2), y2: clamp(cy + h / 2) });
  };

  return (
    <form
      className="mappopup"
      style={props.style}
      onSubmit={submit}
      data-testid="map-editor"
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
    >
      <div className="ph">
        <span>{id === null ? `${KIND_NAMES[input.kind]} anlegen` : KIND_NAMES[input.kind]}</span>
        {foreign ? (
          <span className="badge" data-testid="map-item-owner" title="Gehört diesem Teammitglied">
            von {team.owner}
          </span>
        ) : null}
        <span className="m pg">{props.grid ?? 'außerhalb des Rasters'}</span>
        <button type="button" className="iconbtn" aria-label="Schließen" onClick={props.onClose}>
          <IconX size={14} stroke={1.75} aria-hidden="true" />
        </button>
      </div>
      <fieldset className="plain" disabled={readOnly !== null}>
        <label htmlFor="map-item-name">Name</label>
        <input
          id="map-item-name"
          className="input"
          value={input.name}
          maxLength={NAME_MAX}
          autoFocus
          data-testid="map-item-name"
          onChange={(e) => set({ name: e.target.value })}
        />
        <label htmlFor="map-item-note">Notiz</label>
        <textarea
          id="map-item-note"
          className="input"
          value={input.note}
          maxLength={NOTE_MAX}
          rows={2}
          data-testid="map-item-note"
          onChange={(e) => set({ note: e.target.value })}
        />
        <label>Farbe</label>
        <div className="swatches" role="radiogroup" aria-label="Farbe">
          {COLORS.map((c) => (
            <button
              type="button"
              key={c}
              role="radio"
              aria-checked={input.color === c}
              aria-label={COLOR_NAMES[c]}
              title={COLOR_NAMES[c]}
              className={input.color === c ? 'sel' : undefined}
              style={{ background: ITEM_COLORS[c] }}
              data-color={c}
              onClick={() => set({ color: c })}
            />
          ))}
        </div>
        {input.kind === 'marker' ? (
          <>
            <label>Symbol</label>
            <div className="glyphs" role="radiogroup" aria-label="Symbol">
              {ITEM_ICONS.map((key) => {
                const Glyph = ITEM_GLYPHS[key];
                return (
                  <button
                    type="button"
                    key={key}
                    role="radio"
                    aria-checked={input.icon === key}
                    aria-label={ICON_NAMES[key]}
                    title={ICON_NAMES[key]}
                    className={input.icon === key ? 'sel' : undefined}
                    data-icon={key}
                    onClick={() => set({ icon: key })}
                  >
                    <Glyph size={15} stroke={1.75} aria-hidden="true" />
                  </button>
                );
              })}
            </div>
          </>
        ) : input.kind === 'circle' ? (
          <>
            <label htmlFor="map-item-radius">Radius in Metern</label>
            <input
              id="map-item-radius"
              className="input"
              type="number"
              min={RADIUS_MIN}
              max={RADIUS_MAX}
              step={1}
              defaultValue={Math.round(input.radius ?? RADIUS_MIN)}
              data-testid="map-item-radius"
              onChange={(e) => set({ radius: e.target.valueAsNumber })}
            />
          </>
        ) : (
          <div className="pair">
            <div>
              <label htmlFor="map-item-width">Breite (m)</label>
              <input
                id="map-item-width"
                className="input"
                type="number"
                min={SIDE_MIN}
                step={1}
                defaultValue={width}
                onChange={(e) => resize(e.target.valueAsNumber, height)}
              />
            </div>
            <div>
              <label htmlFor="map-item-height">Höhe (m)</label>
              <input
                id="map-item-height"
                className="input"
                type="number"
                min={SIDE_MIN}
                step={1}
                defaultValue={height}
                onChange={(e) => resize(width, e.target.valueAsNumber)}
              />
            </div>
          </div>
        )}
        {props.teamAvailable || team ? (
          <>
            <label>Sichtbar für</label>
            <div className="chips" role="radiogroup" aria-label="Sichtbar für" data-testid="map-item-visibility">
              <button
                type="button"
                role="radio"
                aria-checked={input.visibility === 'own'}
                className={`chip${input.visibility === 'own' ? ' on' : ''}`}
                disabled={foreign}
                data-testid="map-item-vis-own"
                onClick={() => set({ visibility: 'own' })}
              >
                Nur ich
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={input.visibility === 'team'}
                className={`chip${input.visibility === 'team' ? ' on' : ''}`}
                disabled={!props.teamAvailable}
                data-testid="map-item-vis-team"
                onClick={() => set({ visibility: 'team' })}
              >
                <IconUsers size={12} stroke={1.75} aria-hidden="true" />
                Team
              </button>
            </div>
            <div className="m vis" data-testid="map-item-vis-text">
              {foreign
                ? `Gehört ${team.owner}. Nur ${team.owner} kann den Eintrag auf „Nur ich“ stellen.`
                : input.visibility === 'team'
                  ? 'Liegt am Companion-Server: dein Team sieht und ändert ihn.'
                  : 'Nur in dieser App gespeichert.'}
              {team?.updatedBy && team.updatedBy !== team.owner ? ` Zuletzt geändert von ${team.updatedBy}.` : ''}
            </div>
          </>
        ) : (
          <div className="m vis">
            Nur für dich sichtbar. Teilen mit dem Team geht per Steam am Companion-Server angemeldet.
          </div>
        )}
      </fieldset>
      {readOnly ? (
        <div className="m warn" role="note" data-testid="map-item-readonly">
          {readOnly}
        </div>
      ) : null}
      {props.error ? (
        <div className="bad" role="alert" data-testid="map-editor-error">
          {props.error}
        </div>
      ) : null}
      {confirm ? (
        <div className="btns">
          <span className="k grow">Wirklich löschen?</span>
          <button
            type="button"
            className="btn sm danger"
            disabled={props.busy}
            data-testid="map-item-delete-confirm"
            onClick={props.onDelete}
          >
            Löschen
          </button>
          <button type="button" className="btn sm" onClick={() => setConfirm(false)}>
            Abbrechen
          </button>
        </div>
      ) : (
        <div className="btns">
          <button
            type="submit"
            className="btn sm pri"
            disabled={props.busy || !input.name.trim() || readOnly !== null}
            data-testid="map-item-save"
          >
            Speichern
          </button>
          <button type="button" className="btn sm" onClick={props.onClose}>
            Abbrechen
          </button>
          {id !== null && readOnly === null ? (
            <button
              type="button"
              className="link del"
              data-testid="map-item-delete"
              onClick={() => setConfirm(true)}
              aria-label="Löschen"
            >
              <IconTrash size={14} stroke={1.75} aria-hidden="true" />
              Löschen
            </button>
          ) : null}
        </div>
      )}
    </form>
  );
}
