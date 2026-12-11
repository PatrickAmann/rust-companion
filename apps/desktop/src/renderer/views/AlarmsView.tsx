import { IconCalendarEvent, IconHourglass, IconList, IconServer2, IconTimeline } from '@tabler/icons-react';
import { useEffect, useState, type FormEvent } from 'react';
import type { AlarmsState, EventEntry, EventKind } from '../../shared/api.js';
import { ago, TimerForm, TimerRows, teamOnlineText, useEvents, useNow, useTimerActions, when } from '../alarms.js';
import { CLOCK, duration, Notice, Skel, SkelLines } from '../ui.js';

const TIMELINE_PAGE = 10;
const FILTERS: { id: EventKind | 'all'; label: string }[] = [
  { id: 'all', label: 'Alle' },
  { id: 'alarm', label: 'Alarme' },
  { id: 'team', label: 'Team' },
  { id: 'device', label: 'Geräte' },
  { id: 'connection', label: 'Verbindung' },
  { id: 'timer', label: 'Timer' },
  { id: 'tracker', label: 'Tracker' },
];
const WIPE_STAMP = new Intl.DateTimeFormat('de-DE', {
  weekday: 'short',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

/** Wert für `<input type="datetime-local">` in Ortszeit */
function localInput(at: number): string {
  const d = new Date(at);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

function Wipe(props: { state: AlarmsState; now: number; reload: () => void }) {
  const { state, now } = props;
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState('');
  const [error, setError] = useState<string>();
  const relayId = state.relayId;
  const save = (at: number | null) => {
    if (relayId === null) return;
    window.rc
      .setWipe(relayId, at)
      .then(
        (r) => {
          setError(r.ok ? undefined : r.text);
          if (r.ok) setEditing(false);
        },
        (e: unknown) => setError(e instanceof Error ? e.message : String(e)),
      )
      .finally(props.reload);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const at = new Date(value).getTime();
    if (Number.isFinite(at)) save(at);
    else setError('Bitte Datum und Uhrzeit angeben.');
  };
  const left = state.wipeAt === null ? null : state.wipeAt - now;
  return (
    <div className="panel" data-testid="wipe">
      <h2>
        <IconCalendarEvent size={16} stroke={1.75} aria-hidden="true" />
        Nächster Wipe
      </h2>
      {left === null ? (
        <div className="k">Kein Zeitpunkt eingetragen. Rust+ nennt nur den letzten Wipe, nicht den nächsten.</div>
      ) : (
        <>
          <div className={`big${left <= 0 ? ' warn' : ''}`} data-testid="wipe-left">
            {left > 0 ? `Wipe in ${duration(left)}` : 'Der eingetragene Wipe ist vorbei'}
          </div>
          <div className="k">{WIPE_STAMP.format(state.wipeAt ?? 0)}</div>
        </>
      )}
      {editing ? (
        <form className="tform" onSubmit={submit}>
          <input
            className="input"
            type="datetime-local"
            value={value}
            aria-label="Datum und Uhrzeit des nächsten Wipes"
            data-testid="wipe-input"
            onChange={(e) => setValue(e.target.value)}
          />
          <button type="submit" className="btn sm pri" disabled={!value} data-testid="wipe-save">
            Speichern
          </button>
          <button type="button" className="btn sm" onClick={() => setEditing(false)}>
            Abbrechen
          </button>
        </form>
      ) : (
        <div className="devacts top-gap">
          <button
            type="button"
            className="link"
            data-testid="wipe-edit"
            onClick={() => {
              setValue(state.wipeAt === null ? '' : localInput(state.wipeAt));
              setError(undefined);
              setEditing(true);
            }}
          >
            {state.wipeAt === null ? 'Zeitpunkt eintragen' : 'Ändern'}
          </button>
          {state.wipeAt !== null ? (
            <button type="button" className="link" data-testid="wipe-clear" onClick={() => save(null)}>
              Löschen
            </button>
          ) : null}
        </div>
      )}
      {error ? (
        <div className="m warn" role="status">
          {error}
        </div>
      ) : null}
    </div>
  );
}

function TimelineItem(props: { event: EventEntry; now: number }) {
  const { event: e, now } = props;
  const alarm = e.alarm;
  const online = alarm ? teamOnlineText(alarm) : null;
  return (
    <div className="tli" data-testid="timeline-item">
      <div className="when">
        {when(e.at, now)}
        {now - e.at < 3_600_000 ? ` · ${ago(e.at, now)}` : ''}
        {e.server ? ` · ${e.server}` : ''}
      </div>
      <div className="what bad sel">{e.text}</div>
      {alarm ? (
        <div className="kv ctx">
          <span>Team online</span>
          <span className={online === 'niemand' ? 'warn' : undefined} data-testid="timeline-team">
            {online === null ? <Skel w="sm" /> : online}
            {online !== null && alarm.teamTotal !== null
              ? ` (${alarm.teamOnline?.length ?? 0} von ${alarm.teamTotal})`
              : ''}
          </span>
          {alarm.enemies.map((line) => {
            // Zeilen des Battlemetrics-Moduls: „Getrackte Gegner online: …“, „Zuletzt eingeloggt: …“
            const cut = line.indexOf(': ');
            return (
              <span className="pair" key={line} data-testid="timeline-enemies">
                <span>{cut > 0 ? line.slice(0, cut) : 'Battlemetrics'}</span>
                <span className="sel">{cut > 0 ? line.slice(cut + 2) : line}</span>
              </span>
            );
          })}
          {alarm.message ? (
            <>
              <span>Meldung</span>
              <span className="sel">{alarm.message}</span>
            </>
          ) : null}
          {alarm.count > 1 ? (
            <>
              <span>Ausgelöst</span>
              <span>
                {alarm.count}×, zuletzt {CLOCK.format(alarm.last)}
              </span>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function AlarmsView(props: {
  state: AlarmsState | undefined;
  reload: () => void;
  name: string | undefined;
  goServers: () => void;
}) {
  const { state } = props;
  const now = useNow(1000);
  const actions = useTimerActions(props.reload);
  const [filter, setFilter] = useState<EventKind | 'all'>('all');
  const timeline = useEvents(['alarm'], 'all', TIMELINE_PAGE);
  const log = useEvents(filter === 'all' ? undefined : [filter], 'active');

  // Öffnen der Ansicht (und jeder Alarm, der dabei eintrifft) setzt den Zähler zurück, aber nur, wenn das Fenster
  // sichtbar ist; bei minimiertem Fenster holt es das Sichtbarwerden nach
  const unread = state?.unread ?? 0;
  useEffect(() => {
    if (unread === 0) return;
    const mark = () => {
      if (document.visibilityState === 'visible') void window.rc.markAlarmsRead().catch(() => undefined);
    };
    mark();
    document.addEventListener('visibilitychange', mark);
    return () => document.removeEventListener('visibilitychange', mark);
  }, [unread]);

  if (state && state.relayId === null) {
    return (
      <section data-testid="view-alarms">
        <div className="head">
          <div>
            <h1>Alarme &amp; Timer</h1>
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

  return (
    <section data-testid="view-alarms">
      <div className="head">
        <div>
          <h1>Alarme &amp; Timer</h1>
          <div className="sub">
            {state?.server ?? props.name ?? ''} · Raid-Zeitleiste aus allen Smart Alarms, eigene Timer, Ereignisse
          </div>
        </div>
      </div>
      <div className="cols2">
        <div className="stack wide">
          <div className="panel" data-testid="timeline">
            <h2>
              <IconTimeline size={16} stroke={1.75} aria-hidden="true" />
              Raid-Zeitleiste
            </h2>
            {!timeline.items ? (
              <SkelLines rows={2} />
            ) : timeline.items.length === 0 ? (
              <div className="k">Noch kein Alarm. Smart Alarms im Spiel koppeln, dann erscheinen Auslösungen hier.</div>
            ) : (
              <div className="tl">
                {timeline.items.map((e) => (
                  <TimelineItem key={e.id} event={e} now={now} />
                ))}
              </div>
            )}
            {timeline.more ? (
              <button type="button" className="link" disabled={timeline.loading} onClick={timeline.loadMore}>
                Ältere Alarme laden
              </button>
            ) : null}
          </div>
          <div className="panel" data-testid="eventlog">
            <h2>
              <IconList size={16} stroke={1.75} aria-hidden="true" />
              Ereignisse
            </h2>
            <div className="chips" role="group" aria-label="Filter nach Art">
              {FILTERS.map((f) => (
                <button
                  type="button"
                  key={f.id}
                  className={`chip${filter === f.id ? ' on' : ''}`}
                  aria-pressed={filter === f.id}
                  data-filter={f.id}
                  onClick={() => setFilter(f.id)}
                >
                  {f.label}
                </button>
              ))}
            </div>
            <div className="loglist">
              {!log.items ? (
                <SkelLines rows={4} />
              ) : log.items.length === 0 ? (
                <div className="k empty">Keine Ereignisse.</div>
              ) : (
                log.items.map((e) => (
                  <div className="line ev" key={e.id} data-testid="event" data-kind={e.kind}>
                    <span className="t wide" title={when(e.at, now)}>
                      {when(e.at, now)}
                    </span>
                    <div className={`grow sel${e.kind === 'alarm' ? ' bad' : ''}`}>{e.text}</div>
                  </div>
                ))
              )}
            </div>
            {log.more ? (
              <div className="foot">
                <button
                  type="button"
                  className="link"
                  disabled={log.loading}
                  data-testid="events-more"
                  onClick={log.loadMore}
                >
                  Mehr laden
                </button>
              </div>
            ) : null}
          </div>
        </div>
        <div className="stack wide">
          <div className="panel" data-testid="timers">
            <h2>
              <IconHourglass size={16} stroke={1.75} aria-hidden="true" />
              Timer
            </h2>
            {!state ? (
              <SkelLines rows={2} />
            ) : state.timers.length === 0 ? (
              <div className="k timers-empty">Kein Timer läuft.</div>
            ) : (
              <div className="timerlist">
                <TimerRows timers={state.timers} now={now} onCancel={actions.cancel} />
              </div>
            )}
            <TimerForm disabled={!state} onCreate={actions.create} />
            <Notice notice={actions.notice} />
            <div className="m">
              Bei Ablauf: Eintrag im Protokoll und Benachrichtigung. Im Teamchat des Spiels mit „!timer Recycler 10“,
              wenn das in den Einstellungen eingeschaltet ist.
            </div>
          </div>
          {state ? <Wipe state={state} now={now} reload={props.reload} /> : null}
        </div>
      </div>
    </section>
  );
}
