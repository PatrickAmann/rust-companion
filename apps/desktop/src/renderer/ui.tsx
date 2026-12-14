// Gemeinsame Bausteine der Oberfläche: Platzhalter, Meldungen, Formatierer.

export const DATE = new Intl.DateTimeFormat('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });
export const CLOCK = new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit' });
/** Tag und Uhrzeit, z. B. `10.12., 10:41` */
export const STAMP = new Intl.DateTimeFormat('de-DE', {
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});
export const NUMBER = new Intl.NumberFormat('de-DE');

export function daysAgo(at: number): string {
  const days = Math.floor((Date.now() - at) / 86_400_000);
  return days <= 0 ? 'heute' : days === 1 ? 'vor 1 Tag' : `vor ${days} Tagen`;
}

/** Dauer in zwei Einheiten, z. B. `3 d 4 h`, `7 h 40 min`, `25 min` */
export function duration(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  const d = Math.floor(minutes / 1440);
  const h = Math.floor((minutes % 1440) / 60);
  const m = minutes % 60;
  if (d > 0) return h > 0 ? `${d} d ${h} h` : `${d} d`;
  if (h > 0) return m > 0 ? `${h} h ${m} min` : `${h} h`;
  return `${m} min`;
}

export interface Actions {
  link: () => void;
  unlink: () => void;
  /** Macht den Server aktiv und öffnet seine Karte (RCP-0064) */
  openServer: (id: number) => void;
  reload: () => void;
}

export interface Notice {
  ok: boolean;
  text: string;
}

/** Platzhalter, solange ein Wert noch geladen wird */
export function Skel(props: { w?: 'xs' | 'sm' | 'md' | 'lg'; tall?: boolean }) {
  return <span className={`skel ${props.w ?? 'md'}${props.tall ? ' tall' : ''}`} aria-hidden="true" />;
}

export function SkelLines(props: { rows: number }) {
  return (
    <>
      {Array.from({ length: props.rows }, (_, i) => (
        <div className="line" key={i} data-testid="skeleton">
          <div className="grow">
            <Skel w={i % 2 ? 'md' : 'lg'} />
          </div>
          <Skel w="xs" />
        </div>
      ))}
    </>
  );
}

export function Notice(props: { notice: Notice | undefined }) {
  if (!props.notice) return null;
  return (
    <div className={`alertbar${props.notice.ok ? ' ok' : ''}`} role="status" data-testid="notice">
      {props.notice.text}
    </div>
  );
}
