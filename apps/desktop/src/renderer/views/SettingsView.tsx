import { useState } from 'react';
import type { AppInfo, AppState } from '../../shared/api.js';
import { DATE, Notice, Skel, type Actions } from '../ui.js';

export function SettingsView(props: {
  state: AppState | undefined;
  info: AppInfo | undefined;
  notice: Notice | undefined;
  actions: Actions;
}) {
  const { state, info, notice, actions } = props;
  const account = state?.account;
  const linking = state?.linking ?? false;
  const [confirm, setConfirm] = useState(false);
  return (
    <section data-testid="view-settings">
      <div className="head">
        <div>
          <h1>Einstellungen</h1>
          <div className="sub">Gelten für diesen PC. Die Daten liegen im Ordner neben der App.</div>
        </div>
      </div>
      <Notice notice={notice} />
      <div className="stack">
        <div className="panel" data-testid="account">
          <h2>Rust+-Account</h2>
          {!state ? (
            <div className="skelcol" data-testid="skeleton">
              <Skel w="lg" />
              <Skel w="md" />
              <Skel w="lg" />
            </div>
          ) : account ? (
            <>
              <div className="kv wide">
                <span>Steam-Name</span>
                <span data-testid="account-name">{account.steamName}</span>
                <span>SteamID</span>
                <span>{account.steamId}</span>
                <span>Kopplung</span>
                <span className={account.status === 'expired' || account.expiresSoon ? 'warn' : undefined}>
                  {account.status === 'expired' ? 'abgelaufen' : `gültig bis ${DATE.format(account.expiresAt)}`}
                </span>
              </div>
              <div className="acts">
                <button type="button" className="btn pri" onClick={actions.link} disabled={linking}>
                  {linking ? 'Anmeldung läuft …' : 'Erneuern'}
                </button>
                {confirm ? (
                  <>
                    <button
                      type="button"
                      className="btn danger"
                      data-testid="unlink-confirm"
                      onClick={() => {
                        setConfirm(false);
                        actions.unlink();
                      }}
                    >
                      Wirklich entfernen
                    </button>
                    <button type="button" className="btn" onClick={() => setConfirm(false)}>
                      Abbrechen
                    </button>
                  </>
                ) : (
                  <button type="button" className="btn" data-testid="unlink" onClick={() => setConfirm(true)}>
                    Entfernen
                  </button>
                )}
              </div>
              <div className="m">
                Entfernen löscht Token und Zugangsdaten von diesem PC und meldet den Push-Empfang bei Facepunch ab. Die
                Liste der Server bleibt.
              </div>
            </>
          ) : (
            <>
              <div className="k">Kein Account gekoppelt.</div>
              <div className="acts">
                <button type="button" className="btn pri" onClick={actions.link} disabled={linking}>
                  {linking ? 'Anmeldung läuft …' : 'Mit Steam anmelden'}
                </button>
              </div>
            </>
          )}
        </div>
        <div className="panel">
          <h2>Über</h2>
          <div className="kv wide">
            <span>Version</span>
            <span>{info?.version ?? <Skel w="xs" />}</span>
            <span>Datenordner</span>
            <span className="sel">{info?.dataDir ?? <Skel w="lg" />}</span>
            {info?.fake ? (
              <>
                <span>Modus</span>
                <span className="warn">Probe-Daten (kein Facepunch)</span>
              </>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
}
