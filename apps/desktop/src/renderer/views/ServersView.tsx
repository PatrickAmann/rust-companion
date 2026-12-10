import { IconLinkPlus, IconRefresh } from '@tabler/icons-react';
import type { AppState } from '../../shared/api.js';
import { DATE, daysAgo, Notice, Skel, type Actions } from '../ui.js';

export function ServersView(props: {
  state: AppState | undefined;
  error: string | undefined;
  notice: Notice | undefined;
  actions: Actions;
}) {
  const { state, error, notice, actions } = props;
  const account = state?.account;
  const linking = state?.linking ?? false;
  return (
    <section data-testid="view-servers">
      <div className="head">
        <div>
          <h1>Deine Server</h1>
          <div className="sub">Alle Server, die du über Rust+ gekoppelt hast. Ein Klick öffnet den Server.</div>
        </div>
        <button type="button" className="btn" onClick={actions.reload}>
          <IconRefresh size={16} stroke={1.75} aria-hidden="true" />
          Aktualisieren
        </button>
      </div>
      {error && (
        <div className="alertbar" role="alert">
          Der Zustand konnte nicht gelesen werden: {error}
        </div>
      )}
      <Notice notice={notice} />
      {account && account.status === 'expired' && (
        <div className="alertbar" data-testid="expiry">
          <span>
            <b>Die Rust+-Kopplung von {account.steamName} ist abgelaufen.</b> Ohne sie kommen keine Daten und keine
            Pairings an.
          </span>
          <button type="button" className="btn sm" onClick={actions.link} disabled={linking}>
            Neu koppeln
          </button>
        </div>
      )}
      {account && account.expiresSoon && (
        <div className="alertbar" data-testid="expiry">
          <span>
            <b>
              Die Rust+-Kopplung von {account.steamName} läuft am {DATE.format(account.expiresAt)} ab.
            </b>{' '}
            Erneuern öffnet die Steam-Anmeldung im App-Fenster.
          </span>
          <button type="button" className="btn sm" onClick={actions.link} disabled={linking}>
            Erneuern
          </button>
        </div>
      )}
      <div className="srvgrid" aria-busy={!state && !error}>
        {!state && !error
          ? [0, 1].map((i) => (
              <div className="panel srv" key={i} data-testid="skeleton">
                <Skel w="lg" tall />
                <Skel w="md" />
                <Skel w="sm" />
              </div>
            ))
          : null}
        {state?.servers.map((s) => (
          <button
            type="button"
            key={s.id}
            className={`panel srv${s.active ? ' active' : ''}`}
            data-testid="server"
            aria-current={s.active ? 'true' : undefined}
            onClick={() => actions.openServer(s.id)}
          >
            <div className="name">{s.name}</div>
            <div className="kv">
              <span>Geräte</span>
              <span>{s.devices}</span>
              {s.lastPlayed !== undefined ? (
                <>
                  <span>Zuletzt gespielt</span>
                  <span data-testid="last-played" title={DATE.format(s.lastPlayed)}>
                    {daysAgo(s.lastPlayed)}
                  </span>
                </>
              ) : null}
              {s.active ? (
                <>
                  <span>Verbindung</span>
                  <span className={state.connection.connected ? 'ok' : 'warn'} data-testid="connection">
                    {state.connection.text}
                  </span>
                </>
              ) : null}
            </div>
            <div>
              {s.active ? <span className="badge acc">Aktiver Server</span> : <span className="badge">Öffnen</span>}
            </div>
          </button>
        ))}
        <div className="panel newsrv" data-testid="pair-hint" hidden={!state && !error}>
          <IconLinkPlus size={28} stroke={1.5} aria-hidden="true" />
          {account ? (
            <>
              <div className="newsrv-title">Server koppeln</div>
              <div className="k">
                Im Spiel: ESC → Rust+ → „Pair with server“.
                <br />
                Der Server erscheint hier automatisch.
              </div>
            </>
          ) : (
            <>
              <div className="newsrv-title">Rust+-Account koppeln</div>
              <div className="k">
                Melde dich einmal mit Steam an. Danach erscheinen deine Server hier, und neue Pairings aus dem Spiel
                kommen automatisch an.
              </div>
              <button type="button" className="btn pri" onClick={actions.link} disabled={linking} data-testid="link">
                {linking ? 'Anmeldung läuft …' : 'Mit Steam anmelden'}
              </button>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
