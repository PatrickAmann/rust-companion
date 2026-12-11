// Alarme, Timer und Ereignisse in der Oberfläche: Abruf und gemeinsame Bausteine (Übersicht und „Alarme & Timer“).
import { IconX } from '@tabler/icons-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { ActionResult, AlarmsState, EventEntry, EventKind, TimerSummary } from '../shared/api.js';
import { CLOCK, STAMP, type Notice } from './ui.js';
import { onChangedReload } from './changed.js';

const ALARMS_POLL_MS = 5_000;
const PAGE = 50;
const DAY_MS = 86_400_000;
export const QUICK_MINUTES = [5, 10, 15, 30];
const NAME_MAX = 40;

/** Timer, Wipe, ungelesene Alarme: liest bei `rc:changed` und alle 5 s (ein frischer Alarm altert ohne Meldung) */
export function useAlarms(): { data: AlarmsState | undefined; reload: () => void } {
  const [data, setData] = useState<AlarmsState>();
  const pull = useCallback(() => window.rc.alarms().then(setData, () => undefined), []);
  const load = useCallback(() => void pull(), [pull]);
  useEffect(() => {
    load();
    const off = onChangedReload(pull);
    const timer = setInterval(load, ALARMS_POLL_MS);
    return () => {
      off();
      clearInterval(timer);
    };
  }, [load, pull]);
  return { data, reload: load };
}

/** Aktuelle Zeit, die im Takt `ms` neu gezeichnet wird (Restzeiten ticken ohne Anfrage an den Hauptprozess) */
export function useNow(ms: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(timer);
  }, [ms]);
  return now;
}

/** Restzeit wie `9:41` oder `1:05:00` */
export function countdown(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(s % 60).padStart(2, '0')}`;
}

/** `heute 10:41`, `gestern 03:12`, sonst `05.12., 19:30` */
export function when(at: number, now: number): string {
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  if (at >= midnight) return `heute ${CLOCK.format(at)}`;
  if (at >= midnight - DAY_MS) return `gestern ${CLOCK.format(at)}`;
  return STAMP.format(at);
}

export function ago(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  return minutes < 1 ? 'gerade eben' : `vor ${minutes} min`;
}

/** „Wer online war“ als Text; `null`, solange der Stand noch gelesen wird */
export function teamOnlineText(alarm: NonNullable<EventEntry['alarm']>): string | null {
  if (alarm.teamOnline === null) return null;
  return alarm.teamOnline.length > 0 ? alarm.teamOnline.join(', ') : 'niemand';
}

/** Aktionen rund um Timer mit Meldung des letzten Fehlers */
export function useTimerActions(reload: () => void): {
  notice: Notice | undefined;
  create: (name: string, minutes: number) => Promise<boolean>;
  cancel: (id: number) => void;
} {
  const [notice, setNotice] = useState<Notice>();
  const run = async (action: Promise<ActionResult>): Promise<boolean> => {
    try {
      const result = await action;
      setNotice(result.ok ? undefined : { ok: false, text: result.text });
      return result.ok;
    } catch (e) {
      setNotice({ ok: false, text: e instanceof Error ? e.message : String(e) });
      return false;
    } finally {
      reload();
    }
  };
  return {
    notice,
    create: (name, minutes) => run(window.rc.createTimer(name, minutes)),
    cancel: (id) => void run(window.rc.cancelTimer(id)),
  };
}

export function TimerRows(props: { timers: TimerSummary[]; now: number; onCancel: (id: number) => void }) {
  return (
    <>
      {props.timers.map((t) => {
        const left = t.endsAt - props.now;
        return (
          <div className="line timer" key={t.id} data-testid="timer">
            <div className="grow">
              <div className="sel">{t.name}</div>
              <div className="m">
                bis {CLOCK.format(t.endsAt)}
                {t.by ? ` · von ${t.by}` : ''}
              </div>
            </div>
            <span className={`cd${left <= 0 ? ' done' : left < 120_000 ? ' soon' : ''}`} data-testid="timer-left">
              {left <= 0 ? 'fertig' : countdown(left)}
            </span>
            <button
              type="button"
              className="link"
              aria-label={`Timer ${t.name} abbrechen`}
              title="Abbrechen"
              data-testid="timer-cancel"
              onClick={() => props.onCancel(t.id)}
            >
              <IconX size={15} stroke={1.75} aria-hidden="true" />
            </button>
          </div>
        );
      })}
    </>
  );
}

/** Schnellwahl: ein Klick legt einen Timer mit dieser Dauer an */
export function QuickTimers(props: {
  name?: string;
  disabled: boolean;
  onCreate: (name: string, minutes: number) => void;
}) {
  return (
    <div className="chips" data-testid="timer-quick">
      {QUICK_MINUTES.map((m) => (
        <button
          type="button"
          className="chip"
          key={m}
          disabled={props.disabled}
          onClick={() => props.onCreate(props.name?.trim() || `${m} Minuten`, m)}
        >
          {m} min
        </button>
      ))}
    </div>
  );
}

export function TimerForm(props: { disabled: boolean; onCreate: (name: string, minutes: number) => Promise<boolean> }) {
  const [name, setName] = useState('');
  const [minutes, setMinutes] = useState('10');
  const value = Number(minutes);
  const valid = Number.isInteger(value) && value >= 1 && value <= 1440;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!valid) return;
    void props.onCreate(name.trim() || 'Timer', value).then((ok) => ok && setName(''));
  };
  return (
    <>
      <form className="tform" onSubmit={submit}>
        <input
          className="input"
          value={name}
          maxLength={NAME_MAX}
          placeholder="Name, z. B. Recycler"
          aria-label="Name des Timers"
          data-testid="timer-name"
          onChange={(e) => setName(e.target.value)}
        />
        <input
          className="input num"
          type="number"
          min={1}
          max={1440}
          value={minutes}
          aria-label="Minuten"
          data-testid="timer-minutes"
          onChange={(e) => setMinutes(e.target.value)}
        />
        <button type="submit" className="btn sm pri" disabled={props.disabled || !valid} data-testid="timer-add">
          Timer starten
        </button>
      </form>
      <QuickTimers name={name} disabled={props.disabled} onCreate={(n, m) => void props.onCreate(n, m)} />
    </>
  );
}

export interface EventsHandle {
  /** `undefined`, solange die erste Seite geladen wird */
  items: EventEntry[] | undefined;
  more: boolean;
  loading: boolean;
  loadMore: () => void;
}

/** Ereignisse, neueste zuerst: die erste Seite folgt `rc:changed`, ältere kommen mit „mehr laden“ dazu */
export function useEvents(kinds: EventKind[] | undefined, scope: 'active' | 'all', pageSize = PAGE): EventsHandle {
  /** `extended`: es wurden ältere Einträge nachgeladen */
  const [state, setState] = useState<{ key: string; items: EventEntry[]; more: boolean; extended: boolean }>();
  const [loading, setLoading] = useState(false);
  const key = `${scope}:${kinds?.join(',') ?? ''}:${pageSize}`;
  const current = useRef(key);
  current.current = key;

  const refresh = useCallback(
    () =>
      window.rc.events({ kinds, scope, limit: pageSize }).then(
        (page) => {
          if (current.current !== key) return;
          setState((prev) => {
            // ohne „mehr laden“ bleibt es bei der ersten Seite; die Liste wächst nicht mit jedem neuen Ereignis
            if (!prev || prev.key !== key || !prev.extended) {
              return { key, items: page.events, more: page.more, extended: false };
            }
            // nachgeladene ältere Einträge bleiben hinter der frischen ersten Seite stehen
            const last = page.events.at(-1);
            const tail = last ? prev.items.filter((e) => e.at < last.at || (e.at === last.at && e.id < last.id)) : [];
            return {
              key,
              items: [...page.events, ...tail],
              more: tail.length > 0 ? prev.more : page.more,
              extended: true,
            };
          });
        },
        () => undefined,
      ),
    [key],
  );

  useEffect(() => {
    void refresh();
    return onChangedReload(refresh);
  }, [refresh]);

  const shown = state?.key === key ? state : undefined;
  return {
    items: shown?.items,
    more: shown?.more ?? false,
    loading,
    loadMore: () => {
      const before = shown?.items.at(-1)?.id;
      if (before === undefined || loading) return;
      setLoading(true);
      window.rc
        .events({ kinds, scope, limit: pageSize, before })
        .then(
          (page) => {
            setState((prev) =>
              prev && prev.key === key && prev.items.at(-1)?.id === before
                ? { key, items: [...prev.items, ...page.events], more: page.more, extended: true }
                : prev,
            );
          },
          () => undefined,
        )
        .finally(() => setLoading(false));
    },
  };
}
