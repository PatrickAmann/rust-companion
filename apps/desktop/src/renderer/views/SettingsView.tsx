import { useEffect, useState } from 'react';
import type { AppInfo, AppState, NotifySettings } from '../../shared/api.js';
import { DATE, Notice, Skel, type Actions } from '../ui.js';

const SWITCHES: { key: keyof NotifySettings; label: string; hint?: string }[] = [
  { key: 'death', label: 'Tod eines Teammitglieds' },
  { key: 'teamOnline', label: 'Teammitglied kommt online oder geht offline' },
  { key: 'upkeep', label: 'Upkeep unter 24 Stunden' },
  { key: 'timer', label: 'Timer abgelaufen' },
  { key: 'speech', label: 'Sprachausgabe bei Alarm und abgelaufenem Timer', hint: 'z. B. „Raid-Alarm Hauptbase“' },
  { key: 'silent', label: 'Benachrichtigungen ohne Ton' },
];

function Switch(props: { on: boolean; label: string; hint?: string; name: string; onChange: (on: boolean) => void }) {
  return (
    <div className="sw">
      <div>
        {props.label}
        {props.hint ? <div className="m">{props.hint}</div> : null}
      </div>
      <button
        type="button"
        role="switch"
        className={`toggle${props.on ? ' on' : ''}`}
        aria-checked={props.on}
        aria-label={props.label}
        data-testid={`setting-${props.name}`}
        onClick={() => props.onChange(!props.on)}
      />
    </div>
  );
}

function Notifications(props: { fake: boolean }) {
  const [settings, setSettings] = useState<NotifySettings>();
  const [note, setNote] = useState<Notice>();
  useEffect(() => {
    window.rc.settings().then(setSettings, () => undefined);
  }, []);
  const fail = (e: unknown) => setNote({ ok: false, text: e instanceof Error ? e.message : String(e) });
  const change = (key: keyof NotifySettings, on: boolean) => {
    setNote(undefined);
    window.rc.setSettings({ [key]: on }).then(setSettings, fail);
  };
  const test = () => {
    window.rc
      .testNotification()
      .then(
        (r) => setNote(r.ok ? { ok: true, text: 'Test-Benachrichtigung gesendet.' } : { ok: false, text: r.text }),
        fail,
      );
  };
  return (
    <div className="panel" data-testid="notifications">
      <h2>Benachrichtigungen</h2>
      <div className="k">
        Raid-Alarme meldet die App immer als Benachrichtigung des Systems. Ein Klick darauf öffnet „Alarme &amp; Timer“.
      </div>
      {!settings ? (
        <div className="skelcol top-gap" data-testid="skeleton">
          <Skel w="lg" />
          <Skel w="md" />
          <Skel w="lg" />
        </div>
      ) : (
        <>
          <div className="swlist">
            {SWITCHES.map((s) => (
              <Switch
                key={s.key}
                name={s.key}
                label={s.label}
                hint={s.hint}
                on={settings[s.key]}
                onChange={(on) => change(s.key, on)}
              />
            ))}
          </div>
          <div className="acts">
            <button type="button" className="btn" onClick={test} data-testid="notify-test">
              Test-Benachrichtigung
            </button>
          </div>
          {note ? (
            <div className={`m ${note.ok ? 'ok' : 'warn'}`} role="status" data-testid="notify-note">
              {note.text}
            </div>
          ) : null}
          <h2 className="sub2">Teamchat im Spiel</h2>
          <div className="swlist">
            <Switch
              name="teamChat"
              label="Befehle im Teamchat beantworten"
              hint="„!time“, „!timer <Name> <Minuten>“ und „!timer“; abgelaufene Timer werden dort angesagt. Nur einschalten, wenn kein Bot und keine zweite App im selben Team antwortet, sonst kommen die Antworten doppelt."
              on={settings.teamChat}
              onChange={(on) => change('teamChat', on)}
            />
          </div>
          {props.fake ? (
            <div className="acts">
              <button type="button" className="btn sm" onClick={() => void window.rc.probe('alarm')}>
                Probe: Alarm
              </button>
              <button type="button" className="btn sm" onClick={() => void window.rc.probe('team')}>
                Probe: Team ändern
              </button>
              <button type="button" className="btn sm" onClick={() => void window.rc.probe('chat', '!timer Probe 1')}>
                Probe: !timer im Teamchat
              </button>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}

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
        <Notifications fake={info?.fake ?? false} />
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
