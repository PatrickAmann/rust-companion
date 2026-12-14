import {
  IconAlarm,
  IconBox,
  IconBulb,
  IconPencil,
  IconPlugConnected,
  IconServer2,
  IconTrash,
  type Icon,
} from '@tabler/icons-react';
import { useCallback, useState, type FormEvent } from 'react';
import type { DeviceKind, DeviceSummary } from '../../shared/api.js';
import { itemLabel, knownItem, orderItems, unknownItems } from '../../shared/items.js';
import { useAutomation } from '../automation.js';
import { useCameras } from '../cameras.js';
import { deviceState, Toggle, upkeep, useDevices, type DevicesHandle } from '../devices.js';
import { CLOCK, Notice, NUMBER, Skel, STAMP } from '../ui.js';
import { RulesSection, ScenesSection } from './AutomationSection.js';
import { CameraList, CameraStage } from './CamerasSection.js';

const NAME_MAX = 50;
const GROUPS: { kind: DeviceKind; title: string; icon: Icon }[] = [
  { kind: 'switch', title: 'Schalter', icon: IconBulb },
  { kind: 'alarm', title: 'Alarme', icon: IconAlarm },
  { kind: 'storage', title: 'Storage Monitor', icon: IconBox },
  { kind: 'other', title: 'Andere Geräte', icon: IconPlugConnected },
];

function DeviceCard(props: { device: DeviceSummary; icon: Icon; connected: boolean; handle: DevicesHandle }) {
  const { device: d, connected, handle } = props;
  const [mode, setMode] = useState<'view' | 'rename' | 'remove'>('view');
  const [name, setName] = useState('');
  const now = Date.now();
  const state = deviceState(d, now);
  const busy = handle.pending.has(d.entityId);
  const Glyph = props.icon;
  const lit = d.state === 'ok' && d.on === true;
  const storage = d.state === 'unreachable' ? null : d.storage;
  const cupboard = storage ? upkeep(storage, now) : null;
  const unknown = storage ? unknownItems(storage.items) : 0;

  const save = (e: FormEvent) => {
    e.preventDefault();
    void handle.rename(d, name).then((ok) => ok && setMode('view'));
  };

  return (
    <div className="panel dev" data-testid="device-card" data-entity={d.entityId} data-state={d.state}>
      <div className="top">
        <span className={`ic${lit ? (d.kind === 'alarm' ? ' alarm' : ' on') : ''}`}>
          <Glyph size={17} stroke={1.75} aria-hidden="true" />
        </span>
        <div className="grow">
          <div className="sel devname" data-testid="device-name">
            {d.name}
          </div>
          <div className="m" data-testid="device-state">
            {d.type} · {state ? <span className={state.tone}>{state.text}</span> : <Skel w="xs" />}
          </div>
        </div>
        {d.kind === 'switch' ? (
          <Toggle device={d} connected={connected} busy={busy} onToggle={() => handle.toggle(d)} />
        ) : null}
      </div>
      {d.kind === 'alarm' ? (
        <div className="k">
          Zuletzt ausgelöst: {d.lastTriggered === null ? 'noch nie' : STAMP.format(d.lastTriggered)}
        </div>
      ) : null}
      {storage ? (
        <>
          {storage.items.length > 0 ? (
            <div className="items" data-testid="device-items">
              {orderItems(storage.items, storage.cupboard).map((i) => {
                const known = knownItem(i.itemId);
                return (
                  <span
                    key={`${i.itemId}:${i.blueprint}`}
                    className={known ? undefined : 'unknown'}
                    title={known ? `${known.shortname} · ID ${i.itemId}` : 'Diesen Gegenstand kennt die App nicht'}
                    data-testid="device-item"
                  >
                    <em>{itemLabel(i)}</em>
                    <b>{NUMBER.format(i.quantity)}</b>
                  </span>
                );
              })}
            </div>
          ) : (
            <div className="k">Der Behälter ist leer.</div>
          )}
          <div className="m" data-testid="device-items-note">
            {[
              cupboard ? `${storage.slots} von ${storage.capacity} Plätzen belegt` : '',
              d.at ? `Stand ${CLOCK.format(d.at)}` : '',
              unknown === 1 ? '1 unbekannter Gegenstand' : unknown > 1 ? `${unknown} unbekannte Gegenstände` : '',
            ]
              .filter(Boolean)
              .join(' · ')}
          </div>
        </>
      ) : null}
      {mode === 'rename' ? (
        <form className="devform" onSubmit={save}>
          <input
            className="input"
            value={name}
            maxLength={NAME_MAX}
            placeholder={d.pairedName}
            aria-label="Neuer Name"
            data-testid="device-name-input"
            autoFocus
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && setMode('view')}
          />
          <button type="submit" className="btn sm pri" disabled={busy || !name.trim()} data-testid="device-rename-save">
            Speichern
          </button>
          <button type="button" className="btn sm" onClick={() => setMode('view')}>
            Abbrechen
          </button>
        </form>
      ) : mode === 'remove' ? (
        <div className="devform">
          <span className="k grow">Aus der App entfernen? Im Spiel bleibt das Gerät bestehen.</span>
          <button
            type="button"
            className="btn sm danger"
            disabled={busy}
            data-testid="device-remove-confirm"
            onClick={() => handle.remove(d)}
          >
            Entfernen
          </button>
          <button type="button" className="btn sm" onClick={() => setMode('view')}>
            Abbrechen
          </button>
        </div>
      ) : (
        <div className="devacts">
          <button
            type="button"
            className="link"
            data-testid="device-rename"
            onClick={() => {
              setName(d.name);
              setMode('rename');
            }}
          >
            <IconPencil size={14} stroke={1.75} aria-hidden="true" />
            Umbenennen
          </button>
          <button type="button" className="link" data-testid="device-remove" onClick={() => setMode('remove')}>
            <IconTrash size={14} stroke={1.75} aria-hidden="true" />
            Entfernen
          </button>
        </div>
      )}
    </div>
  );
}

export function DevicesView(props: { relayId: string | undefined; name: string | undefined; goServers: () => void }) {
  const handle = useDevices(props.relayId);
  const { data, error } = handle;
  const cameras = useCameras(props.relayId);
  /** Kamera der Live-Ansicht; `undefined`: keine offen */
  const [liveId, setLiveId] = useState<string>();
  const select = useCallback((id: string | undefined) => setLiveId(id), []);
  const automation = useAutomation(props.relayId);
  /** Unteransicht: Geräte samt Szenen und Kameras oder „Regeln & Zeitpläne“ (RCP-0042) */
  const [tab, setTab] = useState<'devices' | 'rules'>('devices');

  if (data && data.server === null) {
    return (
      <section data-testid="view-devices">
        <div className="head">
          <div>
            <h1>Geräte &amp; Kameras</h1>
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

  const connected = data?.connection.connected ?? false;
  return (
    <section data-testid="view-devices">
      <div className="head">
        <div>
          <h1>Geräte &amp; Kameras</h1>
          <div className="sub" data-testid="devices-connection">
            {data?.server ?? props.name ?? ''}
            {data ? (
              <>
                {' · '}
                <span className={connected ? 'ok' : 'warn'}>● {data.connection.text}</span>
                {connected ? '' : ' · Schalten geht nur mit Verbindung'}
              </>
            ) : null}
          </div>
        </div>
        <div className="chips" role="tablist" aria-label="Unteransicht">
          {(
            [
              ['devices', 'Geräte & Szenen'],
              ['rules', 'Regeln & Zeitpläne'],
            ] as const
          ).map(([id, label]) => (
            <button
              type="button"
              key={id}
              role="tab"
              className={`chip${tab === id ? ' on' : ''}`}
              aria-selected={tab === id}
              data-testid={`devices-tab-${id}`}
              onClick={() => {
                automation.clearNotice();
                setTab(id);
              }}
            >
              {label}
              {id === 'rules' && automation.data && automation.data.rules.length > 0
                ? ` (${automation.data.rules.filter((r) => r.enabled).length})`
                : ''}
            </button>
          ))}
        </div>
      </div>
      {error && (
        <div className="alertbar" role="alert">
          Die Geräte konnten nicht gelesen werden: {error}
        </div>
      )}
      <Notice notice={handle.notice} />
      {automation.error && (
        <div className="alertbar" role="alert">
          Szenen und Regeln konnten nicht gelesen werden: {automation.error}
        </div>
      )}
      {automation.notice ? (
        <div className={`alertbar${automation.notice.ok ? ' ok' : ''}`} role="status" data-testid="automation-notice">
          {automation.notice.text}
        </div>
      ) : null}
      {tab === 'rules' ? <RulesSection handle={automation} devices={data?.devices} /> : null}
      {tab === 'devices' ? (
        <>
          {cameras.error && (
            <div className="alertbar" role="alert">
              Die Kameras konnten nicht gelesen werden: {cameras.error}
            </div>
          )}
          {liveId !== undefined && props.relayId !== undefined && cameras.data ? (
            <CameraStage
              relayId={props.relayId}
              cameras={cameras.data.cameras}
              id={liveId}
              onSelect={select}
              view={cameras.data.view}
            />
          ) : null}
          {/* Mockup 07 (RCP-0068): Szenen und Geräte links, Kameras daneben */}
          <div className="devcols">
            <div className="devmain">
              <ScenesSection handle={automation} devices={data?.devices} />
              {!data ? (
                <div className="devgrid" aria-busy="true">
                  {[0, 1, 2].map((i) => (
                    <div className="panel dev" key={i} data-testid="skeleton">
                      <Skel w="lg" tall />
                      <Skel w="md" />
                    </div>
                  ))}
                </div>
              ) : data.devices.length === 0 ? (
                <div className="panel soon" data-testid="devices-empty">
                  <IconPlugConnected size={28} stroke={1.5} aria-hidden="true" />
                  <div className="newsrv-title">Noch keine Geräte gekoppelt</div>
                  <div className="k">
                    Im Spiel das Gerät ansehen, E halten und „Pair“ wählen.
                    <br />
                    Es erscheint hier automatisch.
                  </div>
                </div>
              ) : (
                GROUPS.map((g) => {
                  const list = data.devices.filter((d) => d.kind === g.kind);
                  if (list.length === 0) return null;
                  return (
                    <div className="devgroup" key={g.kind} data-testid={`devices-${g.kind}`}>
                      <div className="ttl">
                        {g.title} <span>{list.length}</span>
                      </div>
                      <div className="devgrid">
                        {list.map((d) => (
                          <DeviceCard key={d.entityId} device={d} icon={g.icon} connected={connected} handle={handle} />
                        ))}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
            <div className="devside">
              {props.relayId !== undefined ? (
                <CameraList relayId={props.relayId} data={cameras.data} handle={cameras} onOpen={select} />
              ) : null}
            </div>
          </div>
        </>
      ) : null}
    </section>
  );
}
