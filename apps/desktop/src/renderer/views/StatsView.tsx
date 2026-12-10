// Ansicht „Session-Statistik“: je Teammitglied und Wipe Online-Zeit, Strecke, Zeit ohne Bewegung, Tode und
// Überlebenszeit (RCP-0035). Die App erfasst nur, solange sie läuft und verbunden ist; die Ansicht sagt das.
import {
  IconChartBar,
  IconInfoCircle,
  IconMap2,
  IconServer2,
  IconSkull,
  IconTrash,
  IconUsers,
} from '@tabler/icons-react';
import { useCallback, useEffect, useState } from 'react';
import { MEMBER_COLORS, type StatsMember, type StatsRange, type StatsState, type StatsWipe } from '../../shared/api.js';
import { CLOCK, DATE, duration, Notice, NUMBER, Skel, STAMP, type Notice as NoticeData } from '../ui.js';

const STATS_POLL_MS = 10_000;
const STATS_MIN_MS = 5_000;
const RANGES: { id: StatsRange; label: string; title: string }[] = [
  { id: 'wipe', label: 'Dieser Wipe', title: 'Alles, was die App in diesem Wipe erfasst hat' },
  { id: 'today', label: 'Heute', title: 'Seit Mitternacht' },
  { id: 'day', label: 'Letzte 24 h', title: 'Die letzten 24 Stunden, auf volle Stunden gerechnet' },
];
const DAY_LABEL = new Intl.DateTimeFormat('de-DE', { day: '2-digit', month: '2-digit' });
const KM = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export function meters(m: number): string {
  return m < 1000 ? `${NUMBER.format(Math.round(m))} m` : `${KM.format(m / 1000)} km`;
}
const span = (ms: number | null): string => (ms === null ? '–' : duration(ms));
const percent = (part: number, whole: number): string =>
  whole <= 0 ? '–' : `${Math.min(100, Math.round((part / whole) * 100))} %`;

type SortKey = 'name' | 'onlineMs' | 'meters' | 'afk' | 'deaths' | 'lifeNow' | 'lifeLongest' | 'lifeAvg';
const COLUMNS: { id: SortKey; label: string; title?: string }[] = [
  { id: 'name', label: 'Spieler' },
  { id: 'onlineMs', label: 'Online' },
  { id: 'meters', label: 'Strecke' },
  { id: 'afk', label: 'AFK', title: 'Anteil der Online-Zeit ohne Bewegung' },
  { id: 'deaths', label: 'Tode' },
  { id: 'lifeNow', label: 'Lebt seit', title: 'Laufendes Leben seit dem letzten Spawn' },
  { id: 'lifeLongest', label: 'Längstes', title: 'Längstes Leben: beendete im Zeitraum und das laufende' },
  { id: 'lifeAvg', label: 'Ø Leben', title: 'Mittel der im Zeitraum beendeten Leben' },
];
const sortValue = (m: StatsMember, key: SortKey): number | string =>
  key === 'name'
    ? m.name.toLocaleLowerCase('de')
    : key === 'afk'
      ? m.onlineMs > 0
        ? m.afkMs / m.onlineMs
        : -1
      : (m[key] ?? -1);

function wipeLabel(w: StatsWipe, confirmed: boolean): string {
  const start = w.wipeAt > 0 ? w.wipeAt : w.firstAt;
  return `${!w.latest ? 'Wipe' : confirmed ? 'Aktueller Wipe' : 'Letzter bekannter Wipe'} vom ${DATE.format(start)}`;
}

/** „Online über die Zeit“: je Mitglied eine Zeile Balken auf gemeinsamer Skala; hinterlegt ist, wann die App erfasst hat */
function OnlineChart(props: { data: StatsState }) {
  const { chart, members } = props.data;
  const n = chart.starts.length;
  const max = Math.max(0, ...chart.series.flatMap((s) => s.online));
  if (n === 0 || max <= 0) {
    return (
      <div className="k" data-testid="stats-chart-empty">
        Für diesen Zeitraum liegt noch keine Online-Zeit vor.
      </div>
    );
  }
  const label = (at: number) => (chart.unit === 'day' ? DAY_LABEL.format(at) : `${CLOCK.format(at)} Uhr`);
  const ticks = n < 3 ? [0, n - 1] : [0, Math.floor((n - 1) / 2), n - 1];
  return (
    <div className="onchart" data-testid="stats-chart" data-unit={chart.unit}>
      {chart.series.map((s) => {
        const m = members.find((x) => x.steamId === s.steamId);
        return (
          <div className="onrow" key={s.steamId} data-testid="stats-chart-row">
            <span className="nm">{m?.name ?? ''}</span>
            <svg
              viewBox={`0 0 ${n} 1`}
              preserveAspectRatio="none"
              role="img"
              aria-label={`Online-Zeit von ${m?.name ?? ''}`}
            >
              {chart.starts.map((at, i) => {
                const v = s.online[i] ?? 0;
                const h = v / max;
                return (
                  <g key={at}>
                    {(chart.observed[i] ?? 0) > 0 ? <rect className="cov" x={i} y={0} width={1} height={1} /> : null}
                    {v > 0 ? <rect className="bar" x={i + 0.12} y={1 - h} width={0.76} height={h} /> : null}
                    <rect className="hit" x={i} y={0} width={1} height={1}>
                      <title>{`${label(at)}: ${v > 0 ? duration(v) : 'nicht online'}`}</title>
                    </rect>
                  </g>
                );
              })}
            </svg>
            <span className="v">{duration(s.online.reduce((a, b) => a + b, 0))}</span>
          </div>
        );
      })}
      <div className="onrow axis" aria-hidden="true">
        <span className="nm" />
        <span className="ticks">
          {ticks.map((i, k) => (
            <span key={k}>{label(chart.starts[i]!)}</span>
          ))}
        </span>
        <span className="v" />
      </div>
      <div className="m">
        {chart.unit === 'day' ? 'Je Tag' : 'Je Stunde'}; der höchste Balken steht für {duration(max)}. Grau hinterlegt:
        Die App hat in diesem Abschnitt erfasst.
      </div>
    </div>
  );
}

export function StatsView(props: { name: string | undefined; goServers: () => void; goMap: () => void }) {
  const [data, setData] = useState<StatsState>();
  const [error, setError] = useState<string>();
  const [wipeId, setWipeId] = useState<number | null>(null);
  const [range, setRange] = useState<StatsRange>('wipe');
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'onlineMs', desc: true });
  const [confirm, setConfirm] = useState(false);
  const [notice, setNotice] = useState<NoticeData>();

  const load = useCallback(
    () =>
      window.rc.stats({ wipeId, range }).then(
        (s) => {
          setData(s);
          setError(undefined);
        },
        (e: unknown) => setError(e instanceof Error ? e.message : String(e)),
      ),
    [wipeId, range],
  );
  useEffect(() => {
    let last = Date.now();
    let waiting: ReturnType<typeof setTimeout> | undefined;
    const run = () => {
      last = Date.now();
      void load();
    };
    // Meldungen des Hauptprozesses kommen oft (Geräte, Marker): höchstens alle 5 s neu lesen
    const soon = () => {
      waiting ??= setTimeout(
        () => {
          waiting = undefined;
          run();
        },
        Math.max(0, STATS_MIN_MS - (Date.now() - last)),
      );
    };
    run();
    const off = window.rc.onChanged(soon);
    const timer = setInterval(run, STATS_POLL_MS);
    return () => {
      off();
      clearInterval(timer);
      clearTimeout(waiting);
    };
  }, [load]);

  if (data && data.server === null) {
    return (
      <section data-testid="view-stats">
        <div className="head">
          <div>
            <h1>Session-Statistik</h1>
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

  const wipe = data?.wipe ?? null;
  const members = data ? [...data.members] : [];
  members.sort((a, b) => {
    const va = sortValue(a, sort.key);
    const vb = sortValue(b, sort.key);
    const c = typeof va === 'string' || typeof vb === 'string' ? String(va).localeCompare(String(vb), 'de') : va - vb;
    return (sort.desc ? -c : c) || a.name.localeCompare(b.name, 'de');
  });
  const total = {
    online: members.reduce((n, m) => n + m.onlineMs, 0),
    meters: members.reduce((n, m) => n + m.meters, 0),
    deaths: members.reduce((n, m) => n + m.deaths, 0),
  };
  const longest = members.reduce<StatsMember | undefined>(
    (best, m) => ((m.lifeLongest ?? 0) > (best?.lifeLongest ?? 0) ? m : best),
    undefined,
  );
  const cov = data?.coverage;
  const reset = () => {
    if (!wipe) return;
    setConfirm(false);
    window.rc
      .resetStats(wipe.id)
      .then(
        (r) => setNotice(r.ok ? { ok: true, text: 'Statistik zurückgesetzt.' } : { ok: false, text: r.text }),
        (e: unknown) => setNotice({ ok: false, text: e instanceof Error ? e.message : String(e) }),
      )
      .finally(() => {
        setWipeId(null);
        void load();
      });
  };
  const showDeaths = () => {
    // die Ebene der Todesorte einschalten, dann zur Karte
    window.rc.setMapLayers({ deaths: true }).then(props.goMap, props.goMap);
  };
  const tile = (key: string, label: string, value: string, note: string) => (
    <div className="panel tile" data-testid={`stats-tile-${key}`}>
      <div className="k">{label}</div>
      <div className="v">{data ? value : <Skel w="sm" tall />}</div>
      <div className="m">{data ? note : <Skel w="md" />}</div>
    </div>
  );

  return (
    <section data-testid="view-stats" className="statsview">
      <div className="head">
        <div>
          <h1>Session-Statistik</h1>
          <div className="sub" data-testid="stats-connection">
            {data?.server ?? props.name ?? ''}
            {data ? (
              <>
                {' · '}
                {data.recording ? (
                  <span className="ok">● erfasst gerade</span>
                ) : (
                  <span className="warn">● erfasst gerade nicht ({data.connection.text})</span>
                )}
              </>
            ) : null}
          </div>
        </div>
        <div className="acts">
          {data && data.wipes.length > 1 ? (
            <select
              className="input"
              aria-label="Wipe"
              value={wipe?.id ?? ''}
              data-testid="stats-wipe"
              onChange={(e) => {
                const id = Number(e.target.value);
                const latest = data.wipes.find((w) => w.id === id)?.latest ?? true;
                setWipeId(latest ? null : id);
                if (!latest) setRange('wipe');
              }}
            >
              {data.wipes.map((w) => (
                <option key={w.id} value={w.id}>
                  {wipeLabel(w, data.confirmed)}
                </option>
              ))}
            </select>
          ) : null}
          <div className="chips" role="group" aria-label="Zeitraum">
            {RANGES.map((r) => (
              <button
                type="button"
                key={r.id}
                className={`chip${(data?.range ?? range) === r.id ? ' on' : ''}`}
                aria-pressed={(data?.range ?? range) === r.id}
                title={r.title}
                disabled={!!wipe && !wipe.latest && r.id !== 'wipe'}
                data-testid={`stats-range-${r.id}`}
                onClick={() => setRange(r.id)}
              >
                {r.id === 'wipe' && wipe && !wipe.latest ? 'Ganzer Wipe' : r.label}
              </button>
            ))}
          </div>
        </div>
      </div>
      {error && (
        <div className="alertbar" role="alert">
          Die Statistik konnte nicht gelesen werden: {error}
        </div>
      )}
      <Notice notice={notice} />
      <div className="statnote" data-testid="stats-coverage">
        <IconInfoCircle size={15} stroke={1.75} aria-hidden="true" />
        {!data ? (
          <span data-testid="skeleton">
            <Skel w="lg" />
          </span>
        ) : !wipe ? (
          <span>
            Noch nichts erfasst. Die App zählt nur, solange sie läuft und mit dem Server verbunden ist; was davor war,
            kennt sie nicht.
          </span>
        ) : (
          <span>
            {data.confirmed || !wipe.latest
              ? ''
              : 'Letzter bekannter Wipe: Ob der Server inzwischen gewipt hat, zeigt sich erst mit der Verbindung. '}
            Die App zählt nur, solange sie läuft und verbunden ist. Erfasst seit <b>{STAMP.format(wipe.firstAt)}</b>
            {wipe.latest ? '' : ` bis ${STAMP.format(wipe.lastAt)}`}
            {' · '}
            {cov && cov.spanMs !== null ? (
              <>
                Abdeckung <b>{percent(cov.observedMs, cov.spanMs)}</b> ({duration(cov.observedMs)} von{' '}
                {duration(cov.spanMs)}
                {data.range === 'wipe' ? ' seit dem Wipe' : ''})
              </>
            ) : (
              <>
                erfasste Zeit <b>{duration(cov?.observedMs ?? 0)}</b>
              </>
            )}
          </span>
        )}
      </div>
      <div className="tiles">
        {tile('online', 'Online (Team)', duration(total.online), `${members.length} Mitglieder, zusammengezählt`)}
        {tile('meters', 'Strecke', meters(total.meters), 'zu Fuß und gefahren')}
        {tile('deaths', 'Tode', NUMBER.format(total.deaths), 'im Zeitraum beobachtet')}
        {tile('longest', 'Längstes Leben', span(longest?.lifeLongest ?? null), longest?.name ?? 'noch keines bekannt')}
      </div>
      <div className="statmain">
        <div className="panel">
          <h2>
            <IconUsers size={15} stroke={1.75} aria-hidden="true" /> Je Spieler
          </h2>
          {!data ? (
            <div data-testid="skeleton">
              <Skel w="lg" />
            </div>
          ) : members.length === 0 ? (
            <div className="k" data-testid="stats-empty">
              {wipe ? 'In diesem Zeitraum wurde niemand erfasst.' : 'Noch keine Daten.'}
            </div>
          ) : (
            <div className="tblwrap">
              <table className="tbl" data-testid="stats-table">
                <thead>
                  <tr>
                    {COLUMNS.map((c) => (
                      <th
                        key={c.id}
                        className={c.id === 'name' ? undefined : 'n'}
                        aria-sort={sort.key === c.id ? (sort.desc ? 'descending' : 'ascending') : undefined}
                      >
                        <button
                          type="button"
                          title={c.title}
                          data-testid={`stats-sort-${c.id}`}
                          onClick={() =>
                            setSort((s) => ({ key: c.id, desc: s.key === c.id ? !s.desc : c.id !== 'name' }))
                          }
                        >
                          {c.label}
                          <span className="arrow" aria-hidden="true">
                            {sort.key === c.id ? (sort.desc ? '▾' : '▴') : ''}
                          </span>
                        </button>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {members.map((m) => (
                    <tr key={m.steamId} data-testid="stats-row">
                      <td>
                        <span className="pname">
                          <i style={{ background: MEMBER_COLORS[m.color] }} aria-hidden="true" />
                          <span className="nm">{m.name}</span>
                          {m.self ? <span className="badge acc">du</span> : null}
                          {m.online === true ? <span className="badge on">online</span> : null}
                        </span>
                      </td>
                      <td className="n">{duration(m.onlineMs)}</td>
                      <td className="n">{meters(m.meters)}</td>
                      <td className="n" title={m.afkMs > 0 ? duration(m.afkMs) : undefined}>
                        {percent(m.afkMs, m.onlineMs)}
                      </td>
                      <td className="n">{m.deaths}</td>
                      <td className="n">{span(m.lifeNow)}</td>
                      <td className="n">{span(m.lifeLongest)}</td>
                      <td className="n">{span(m.lifeAvg)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="m">
            AFK: online, am Leben und länger als 3 min höchstens 3 m bewegt. Strecke aus den Positionen alle 15 s;
            Sprünge (Tod, Respawn, Teleport) und Lücken zählen nicht. Kills liefert Rust+ nicht.
          </div>
        </div>
        <div className="statcols">
          <div className="panel">
            <h2>
              <IconChartBar size={15} stroke={1.75} aria-hidden="true" /> Online über die Zeit
            </h2>
            {data ? (
              <OnlineChart data={data} />
            ) : (
              <div data-testid="skeleton">
                <Skel w="lg" />
              </div>
            )}
          </div>
          <div className="stack wide">
            <div className="panel">
              <h2 className="withbtn">
                <span>
                  <IconSkull size={15} stroke={1.75} aria-hidden="true" /> Letzte Tode
                </span>
                <button type="button" className="btn sm" data-testid="stats-to-map" onClick={showDeaths}>
                  <IconMap2 size={13} stroke={1.75} aria-hidden="true" />
                  Auf der Karte
                </button>
              </h2>
              {!data ? (
                <div data-testid="skeleton">
                  <Skel w="lg" />
                </div>
              ) : data.deaths.length === 0 ? (
                <div className="k">Keine Tode in diesem Zeitraum.</div>
              ) : (
                <table className="tbl" data-testid="stats-deaths">
                  <thead>
                    <tr>
                      <th>Wann</th>
                      <th>Wer</th>
                      <th>Wo</th>
                      <th className="n" title="Dauer des beendeten Lebens">
                        überlebt
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.deaths.map((d) => (
                      <tr key={d.id}>
                        <td>{STAMP.format(d.at)}</td>
                        <td className="who">{d.name}</td>
                        <td>{d.grid ?? '–'}</td>
                        <td className="n">{span(d.lifeMs)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <div className="m">Wege und Todes-Heatmap liegen als Ebenen auf der Karte und der Minimap.</div>
            </div>
            <div className="panel">
              <h2>
                <IconTrash size={15} stroke={1.75} aria-hidden="true" /> Zurücksetzen
              </h2>
              <div className="k">
                Löscht Zeiten, Strecken, Wege und Todesorte {wipe && !wipe.latest ? 'des gewählten' : 'dieses'} Wipes.
                Die Zählung beginnt danach neu.
              </div>
              <div className="acts">
                {confirm ? (
                  <>
                    <button type="button" className="btn danger" data-testid="stats-reset-confirm" onClick={reset}>
                      Wirklich zurücksetzen
                    </button>
                    <button type="button" className="btn" onClick={() => setConfirm(false)}>
                      Abbrechen
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="btn"
                    disabled={!wipe}
                    data-testid="stats-reset"
                    onClick={() => setConfirm(true)}
                  >
                    Statistik {wipe && !wipe.latest ? 'des gewählten' : 'dieses'} Wipes zurücksetzen
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
