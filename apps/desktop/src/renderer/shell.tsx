// Rahmen „Leitstand“ (RCP-0063): Statusleiste, Lage-Spalte und Schnellzugriff im Dock.
// Nur Anzeige aus Ständen, die der Hauptprozess ohnehin führt (Übersicht, Alarme, Geräte, Protokoll);
// keine eigene Anfrage an Rust+ und keine eigenen Kanäle.
import { useEffect, useState } from 'react';
import type { AlarmsState, DeviceSummary, Overview, TeamMemberSummary, TrackerState } from '../shared/api.js';
import { ago, countdown, QUICK_MINUTES, teamOnlineText, useEvents, useNow, useTimerActions } from './alarms.js';
import { stepsText, useAutomation } from './automation.js';
import { onChangedReload } from './changed.js';
import { useDevices } from './devices.js';
import { CLOCK, duration, NUMBER } from './ui.js';

const OVERVIEW_POLL_MS = 5_000;
/** Höchstens so viele Schalter und Timer stehen im Dock */
const DOCK_SWITCHES = 4;
const DOCK_TIMERS = 4;
const LOG_ROWS = 5;
/** Getrackte Gegner in der Lage-Spalte: höchstens so viele Zeilen, gelesen in diesem Takt */
const TRACKED_ROWS = 5;
const TRACKED_POLL_MS = 15_000;
const DAY_MS = 24 * 3_600_000;

/** Stand der Übersicht für den Rahmen; `key` ist der gezeigte Server (bei einem Wechsel beginnt der Stand neu) */
export function useShellOverview(key: number | undefined): Overview | undefined {
  const [data, setData] = useState<Overview>();
  useEffect(() => {
    let alive = true;
    setData(undefined);
    const load = () =>
      window.rc.overview().then(
        (o) => {
          if (alive) setData(o);
        },
        () => undefined,
      );
    void load();
    const timer = setInterval(load, OVERVIEW_POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [key]);
  return data;
}

function Stat(props: { label: string; value: string; note?: string; tone?: 'acc' | 'bad'; title?: string }) {
  return (
    <span className="stat" title={props.title}>
      <span className="l">{props.label}</span> <b className={props.tone}>{props.value}</b>
      {props.note ? ` · ${props.note}` : ''}
    </span>
  );
}

/** Upkeep des ersten Tool Cupboards des Servers für die Statusleiste; ohne Tool Cupboard nichts */
function UpkeepStat(props: { relayId: string | undefined }) {
  const devices = useDevices(props.relayId);
  const now = useNow(60_000);
  const cupboard = devices.data?.devices.find((d) => d.storage?.cupboard);
  if (!cupboard?.storage) return null;
  const left = cupboard.storage.protectionExpiry - now;
  const gone = cupboard.storage.protectionExpiry === 0 || left <= 0;
  return (
    <Stat
      label="Upkeep"
      value={gone ? 'verfällt' : duration(left)}
      tone={gone ? 'bad' : left < DAY_MS ? 'acc' : undefined}
      title={cupboard.name}
    />
  );
}

/** Kennzahlen des aktiven Servers in der Titelleiste; ohne Serverinfo nichts */
export function StatusStrip(props: { relayId: string | undefined; overview: Overview | undefined }) {
  const now = useNow(60_000);
  const info = props.overview?.info;
  if (!props.overview || props.overview.server === null || !info) return null;
  // `14:22 – 31 Minuten bis Nacht`; solange die Dauer noch gemessen wird, steht nur die Uhrzeit da
  const time = props.overview.time ?? '';
  const clock = /^\d{1,2}:\d{2}/.exec(time)?.[0];
  const rest = time.includes(' – ') ? time.slice(time.indexOf(' – ') + 3) : undefined;
  return (
    <div className="statusstrip" data-testid="status-strip">
      <Stat label="Spieler" value={`${NUMBER.format(info.players)}/${NUMBER.format(info.maxPlayers)}`} />
      <Stat label="Warteschlange" value={NUMBER.format(info.queued)} />
      {clock ? <Stat label="Spielzeit" value={clock} note={rest} tone="acc" /> : null}
      {info.wipeAt > 0 && info.wipeAt <= now ? (
        <Stat label="Wipe" value={`vor ${duration(now - info.wipeAt)}`} />
      ) : null}
      <UpkeepStat relayId={props.relayId} />
    </div>
  );
}

function memberState(m: TeamMemberSummary, now: number): { text: string; tone: 'ok' | 'bad' | 'off' } {
  if (!m.online) return { text: 'offline', tone: 'off' };
  if (!m.alive) return { text: m.deathAt > 0 ? `tot seit ${duration(now - m.deathAt)}` : 'tot', tone: 'bad' };
  return { text: m.spawnAt > 0 ? `lebt seit ${duration(now - m.spawnAt)}` : 'lebt', tone: 'ok' };
}

/**
 * Jüngster ungelesener Alarm der letzten 10 Minuten mit dem, was beim Alarm bekannt war (wer vom Team online war,
 * wie oft er auslöste); „Zeitleiste“ führt zu „Alarme & Timer“, „Gelesen“ nimmt ihn weg. Ohne Alarm nichts.
 */
export function LageAlarm(props: { alarms: AlarmsState | undefined; goAlarms: () => void; reloadAlarms: () => void }) {
  const now = useNow(15_000);
  const alarm = props.alarms?.alarm ?? null;
  if (!alarm) return null;
  const team = alarm.alarm ? teamOnlineText(alarm.alarm) : undefined;
  const lines = [
    alarm.server,
    team === undefined ? null : `Team online: ${team ?? '…'}`,
    alarm.alarm && alarm.alarm.count > 1 ? `${alarm.alarm.count}× ausgelöst` : null,
  ].filter(Boolean);
  return (
    <div className="lagealarm" role="alert" data-testid="alarm-bar">
      <span className="cap">
        <span>Raid-Alarm</span>
        <span>{ago(alarm.alarm?.last ?? alarm.at, now)}</span>
      </span>
      <span className="atext">{alarm.text}</span>
      {lines.map((l) => (
        <span className="sub" key={l}>
          {l}
        </span>
      ))}
      <span className="acts">
        <button type="button" onClick={props.goAlarms} data-testid="alarm-bar-open">
          Zeitleiste
        </button>
        <button
          type="button"
          data-testid="alarm-bar-read"
          onClick={() => void window.rc.markAlarmsRead().finally(props.reloadAlarms)}
        >
          Gelesen
        </button>
      </span>
    </div>
  );
}

/** Team des aktiven Servers mit Zustand und Planquadrat */
export function LageTeam(props: { overview: Overview | undefined }) {
  const now = useNow(15_000);
  const team = props.overview?.team ?? null;
  const online = team?.filter((m) => m.online).length ?? 0;
  return (
    <div className="lagebox">
      <div className="cap">
        <span>Team</span>
        <span>{team ? `${online} von ${team.length} online` : ''}</span>
      </div>
      {!team ? (
        <div className="sub">{props.overview?.connection.text ?? 'Noch kein Stand'}</div>
      ) : team.length === 0 ? (
        <div className="sub">Kein Team</div>
      ) : (
        team.map((m) => {
          const s = memberState(m, now);
          return (
            <div className="lagemember" key={m.steamId} data-testid="lage-member">
              <span className={`mdot ${s.tone}`} aria-hidden="true" />
              <span className="who">
                <span className="nm">
                  {m.name}
                  {m.leader ? <span className="lead"> · Leader</span> : null}
                </span>
                <span className={`sub ${s.tone}`}>{s.text}</span>
              </span>
              <span className="grid">{m.grid ?? '–'}</span>
            </div>
          );
        })
      )}
    </div>
  );
}

/** Die letzten Ereignisse des aktiven Servers */
export function LageLog() {
  const events = useEvents(undefined, 'active', LOG_ROWS);
  return (
    <div className="lagebox">
      <div className="cap">
        <span>Protokoll</span>
      </div>
      {!events.items ? null : events.items.length === 0 ? (
        <div className="sub">Noch keine Ereignisse</div>
      ) : (
        events.items.slice(0, LOG_ROWS).map((e) => (
          <div className={`lagelog${e.kind === 'alarm' ? ' bad' : ''}`} key={e.id}>
            <span className="at">{CLOCK.format(e.at)}</span>
            <span>{e.text}</span>
          </div>
        ))
      )}
    </div>
  );
}

/**
 * Getrackte Gegner, die online sind (RCP-0068): liest nur den Stand, den der Hauptprozess ohnehin führt
 * (`tracker()` ohne `open`: kein Abruf am Companion-Server). Ohne Anmeldung oder ohne getrackte Spieler kein Feld.
 */
export function LageTracked(props: { relayId: string | undefined; goTracker: () => void }) {
  const [data, setData] = useState<TrackerState>();
  const now = useNow(30_000);
  useEffect(() => {
    let alive = true;
    setData(undefined);
    const load = () =>
      window.rc.tracker().then(
        (t) => {
          if (alive) setData(t);
        },
        () => undefined,
      );
    void load();
    const timer = setInterval(load, TRACKED_POLL_MS);
    // An- und Abmelden und neue Listen meldet der Hauptprozess: dann sofort (gebremst) neu lesen
    const off = onChangedReload(() => (alive ? load() : undefined));
    return () => {
      alive = false;
      clearInterval(timer);
      off();
    };
  }, [props.relayId]);
  if (!data || data.remote === null || data.tracked === 0 || data.relayId !== (props.relayId ?? null)) return null;
  const rest = data.online.length - TRACKED_ROWS;
  return (
    <div className="lagebox" data-testid="lage-tracked">
      <div className="cap">
        <span>Getrackte Gegner</span>
        <span>
          {data.online.length} von {data.tracked} online
        </span>
      </div>
      {data.online.length === 0 ? <div className="sub">Niemand online</div> : null}
      {data.online.slice(0, TRACKED_ROWS).map((p) => (
        <div className="lagemember" key={p.id} data-testid="lage-tracked-row">
          <span className="mdot foe" aria-hidden="true" />
          <span className="who">
            <span className="nm">{p.name}</span>
            <span className="sub">
              {p.known ? 'seit' : 'mindestens seit'} {duration(Math.max(0, now - p.since))}
              {p.groups.length > 0 ? ` · ${p.groups.join(', ')}` : ''}
            </span>
          </span>
        </div>
      ))}
      {rest > 0 ? <div className="sub">… und {rest} weitere</div> : null}
      {data.stale || data.reason !== null ? (
        <div className="sub" data-testid="lage-tracked-stale">
          {data.reason ?? 'Letzter Stand, älter als 5 min'}
        </div>
      ) : null}
      <button type="button" className="link" data-testid="lage-tracked-open" onClick={props.goTracker}>
        Spieler &amp; Tracker
      </button>
    </div>
  );
}

/** Linke Spalte: jüngster Alarm, Team und die letzten Ereignisse des aktiven Servers */
export function Lage(props: {
  overview: Overview | undefined;
  alarms: AlarmsState | undefined;
  goAlarms: () => void;
  reloadAlarms: () => void;
  relayId: string | undefined;
  goTracker: () => void;
}) {
  return (
    <aside className="lage" aria-label="Lage" data-testid="lage">
      <LageAlarm alarms={props.alarms} goAlarms={props.goAlarms} reloadAlarms={props.reloadAlarms} />
      <LageTeam overview={props.overview} />
      <LageTracked relayId={props.relayId} goTracker={props.goTracker} />
      <LageLog />
    </aside>
  );
}

function DockSwitch(props: { device: DeviceSummary; connected: boolean; busy: boolean; onToggle: () => void }) {
  const { device: d } = props;
  const working = props.busy || d.busy;
  const on = d.state === 'ok' && d.on === true;
  return (
    <button
      type="button"
      role="switch"
      className={`dockswitch${on ? ' on' : ''}`}
      aria-checked={on}
      aria-busy={working}
      disabled={working || !props.connected || d.state !== 'ok'}
      data-testid="dock-switch"
      onClick={props.onToggle}
    >
      <span className="knob" aria-hidden="true" />
      {d.name}
    </button>
  );
}

/**
 * Schnellzugriff am unteren Rand: die ersten Schalter, die Szenen, Timer mit einem Klick und die nächsten laufenden
 * Timer. Szenen und Schnell-Timer standen früher in der „Übersicht“ (RCP-0067).
 */
export function DockQuick(props: {
  relayId: string | undefined;
  alarms: AlarmsState | undefined;
  reloadAlarms: () => void;
}) {
  const devices = useDevices(props.relayId);
  const automation = useAutomation(props.relayId);
  const timerActions = useTimerActions(props.reloadAlarms);
  const now = useNow(1000);
  const list = devices.data?.devices ?? [];
  const switches = list.filter((d) => d.kind === 'switch' && !d.foreign).slice(0, DOCK_SWITCHES);
  const scenes = automation.data?.scenes ?? [];
  const sceneBusy = automation.pending.size > 0 || scenes.some((s) => s.running);
  const timers = (props.alarms?.timers ?? []).slice(0, DOCK_TIMERS);
  const notice =
    devices.notice && !devices.notice.ok ? devices.notice : (automation.notice ?? timerActions.notice ?? undefined);
  return (
    <div className="dockquick" data-testid="dock-quick">
      {switches.map((d) => (
        <DockSwitch
          key={d.entityId}
          device={d}
          connected={devices.data?.connection.connected ?? false}
          busy={devices.pending.has(d.entityId)}
          onToggle={() => devices.toggle(d)}
        />
      ))}
      {scenes.length > 0 ? (
        <span className="dockgroup" data-testid="dock-scenes">
          <span className="cap">Szenen</span>
          {scenes.map((s) => (
            <button
              type="button"
              className="chip"
              key={s.id}
              title={stepsText(s)}
              aria-busy={automation.pending.has(s.id) || s.running}
              disabled={sceneBusy || !automation.data?.connection.connected}
              data-testid="dock-scene"
              data-scene={s.name}
              onClick={() => automation.run(s)}
            >
              {s.name}
            </button>
          ))}
        </span>
      ) : null}
      <span className="dockgroup" data-testid="dock-timers">
        <span className="cap">Timer</span>
        {QUICK_MINUTES.map((m) => (
          <button
            type="button"
            className="chip"
            key={m}
            disabled={!props.alarms}
            data-testid="dock-timer"
            onClick={() => void timerActions.create(`${m} Minuten`, m)}
          >
            {m} min
          </button>
        ))}
      </span>
      {timers.map((t) => (
        <div className="dockinfo timer" key={t.id} data-testid="dock-running">
          <span className="cap">
            Timer · <span className="nm">{t.name}</span>
          </span>
          <span className="val mono">{countdown(t.endsAt - now)}</span>
        </div>
      ))}
      {notice ? (
        <span className={notice.ok ? 'docknote' : 'dockerr'} role="status" data-testid="dock-notice">
          {notice.text}
        </span>
      ) : null}
    </div>
  );
}
