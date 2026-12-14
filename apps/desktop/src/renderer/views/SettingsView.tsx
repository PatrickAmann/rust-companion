import { IconRoute } from '@tabler/icons-react';
import { useEffect, useRef, useState } from 'react';
import type {
  AppInfo,
  AppState,
  AutoServerState,
  CompanionAccountState,
  CompanionState,
  NotifySettings,
  ServerSetupAuto,
  ServerSetupPiscord,
  ServerSetupState,
  UpdateState,
} from '../../shared/api.js';
import { DATE, duration, Notice, Skel, SkelLines, STAMP, type Actions } from '../ui.js';
import { onChangedReload } from '../changed.js';
import { missingText } from './TrackerView.js';

const SWITCHES: { key: keyof NotifySettings; label: string; hint?: string }[] = [
  { key: 'death', label: 'Tod eines Teammitglieds' },
  { key: 'teamOnline', label: 'Teammitglied kommt online oder geht offline' },
  { key: 'upkeep', label: 'Upkeep unter 24 Stunden' },
  { key: 'timer', label: 'Timer abgelaufen' },
  { key: 'tracker', label: 'Getrackter Spieler kommt online oder geht offline', hint: 'nur mit Battlemetrics-Token' },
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
              hint="Die App schreibt dann im Namen deines Accounts in den Teamchat, und zwar nur als Antwort auf „!time“, „!timer <Name> <Minuten>“ und „!timer“ (dazu die Ansage, wenn ein so angelegter Timer abläuft). Nutzen mehrere im Team die App, antwortet nur eine: jede wartet kurz und schweigt, wenn schon eine Antwort im Chat steht."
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

/** Battlemetrics-Token (RCP-0041): die Oberfläche erfährt nur, ob einer hinterlegt ist. Auch im Assistenten (RCP-0058) */
export function Battlemetrics() {
  const [has, setHas] = useState<boolean>();
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [note, setNote] = useState<Notice>();
  const load = () =>
    window.rc.tracker().then(
      (t) => setHas(t.token),
      () => undefined,
    );
  useEffect(() => {
    void load();
  }, []);
  const fail = (e: unknown) => setNote({ ok: false, text: e instanceof Error ? e.message : String(e) });
  const save = () => {
    setNote(undefined);
    setBusy(true);
    window.rc
      .setBmToken(token)
      .then((r) => {
        setNote({ ok: r.ok, text: r.text ?? 'Token hinterlegt.' });
        // das Feld leeren: der Token steht danach nur noch in der Datenbank
        if (r.ok) setToken('');
      }, fail)
      .finally(() => {
        setBusy(false);
        void load();
      });
  };
  const remove = () => {
    setConfirm(false);
    window.rc
      .removeBmToken()
      .then((r) => setNote({ ok: r.ok, text: r.text ?? 'Token entfernt.' }), fail)
      .finally(() => void load());
  };
  return (
    <div className="panel" data-testid="battlemetrics">
      <h2>Battlemetrics</h2>
      <div className="k">
        Freiwillig. Mit einem eigenen Token zeigt „Spieler &amp; Tracker“ die Online-Liste des aktiven Servers und
        getrackte Spieler. Die App fragt dann einmal in der Minute die offizielle API ab, sonst nie.
      </div>
      {has === undefined ? (
        <div className="skelcol top-gap" data-testid="skeleton">
          <Skel w="lg" />
          <Skel w="md" />
        </div>
      ) : (
        <>
          <div className="kv wide top-gap">
            <span>Token</span>
            <span className={has ? 'ok' : undefined} data-testid="bm-token-state">
              {has ? 'hinterlegt' : 'nicht hinterlegt'}
            </span>
          </div>
          <form
            className="tform"
            onSubmit={(e) => {
              e.preventDefault();
              save();
            }}
          >
            <input
              className="input"
              type="password"
              value={token}
              maxLength={4000}
              autoComplete="off"
              spellCheck={false}
              placeholder={has ? 'Neuen Token eintragen, um den alten zu ersetzen' : 'Battlemetrics-Token'}
              aria-label="Battlemetrics-Token"
              data-testid="bm-token"
              onChange={(e) => setToken(e.target.value)}
            />
            <button type="submit" className="btn sm pri" disabled={busy || !token.trim()} data-testid="bm-token-save">
              {busy ? 'Prüfe …' : has ? 'Ersetzen' : 'Prüfen und speichern'}
            </button>
          </form>
          <div className="acts">
            <button
              type="button"
              className="btn sm"
              data-testid="bm-token-page"
              onClick={() => void window.rc.openBmTokens().catch(() => undefined)}
            >
              Token-Seite bei Battlemetrics öffnen
            </button>
            {has && confirm ? (
              <>
                <button
                  type="button"
                  className="btn sm danger"
                  disabled={busy}
                  data-testid="bm-token-remove-confirm"
                  onClick={remove}
                >
                  Wirklich entfernen
                </button>
                <button type="button" className="btn sm" onClick={() => setConfirm(false)}>
                  Abbrechen
                </button>
              </>
            ) : has ? (
              <button
                type="button"
                className="btn sm"
                disabled={busy}
                data-testid="bm-token-remove"
                onClick={() => setConfirm(true)}
              >
                Token entfernen
              </button>
            ) : null}
          </div>
          {note ? (
            <div className={`m ${note.ok ? 'ok' : 'warn'}`} role="status" data-testid="bm-token-note">
              {note.text}
            </div>
          ) : null}
          <div className="m">
            Der Token liegt nur in der Datenbank im Datenordner, nie im Log, und wird hier nicht wieder angezeigt. Beim
            Speichern prüft ihn eine Anfrage an Battlemetrics. Entfernen schaltet das Modul ab; getrackte Spieler und
            ihr Verlauf bleiben, bis du sie in „Spieler &amp; Tracker“ entfernst.
          </div>
        </>
      )}
    </div>
  );
}

/** „vor 3 min“, „vor 2 h 5 min“ */
const ago = (at: number, now: number): string => {
  const s = Math.max(0, Math.round((now - at) / 1000));
  return s < 90 ? `vor ${s} s` : `vor ${duration(now - at)}`;
};

/**
 * Companion-Server (RCP-0051, RCP-0052): Anmeldung per Steam (RCP-0060: ohne Beitrittscode), eigene Geräte,
 * „Dein Team am Companion-Server“; das Geräte-Token von Hand bleibt unter „Erweitert“. Die Oberfläche sieht Adresse
 * und Stand, nie das Token, den Prüfwert der Anmeldung oder den Beitrittscode. `compact` (Einrichtungs-Assistent,
 * RCP-0058): ohne Geräte, Team, geteilte Basen und „Erweitert“; die stehen weiter in den Einstellungen.
 */
export function Companion(props: { compact?: boolean }) {
  const compact = props.compact ?? false;
  const [state, setState] = useState<CompanionState>();
  const [address, setAddress] = useState<string>();
  const [token, setToken] = useState('');
  const [device, setDevice] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<'remove' | 'logout' | 'bases' | number>();
  const [note, setNote] = useState<Notice>();
  const [now, setNow] = useState(Date.now());
  const load = () =>
    window.rc.companion().then(
      (s) => {
        setState(s);
        setNow(Date.now());
        // die Adresse steht im Feld, bis der Nutzer sie ändert (sie ist kein Geheimnis)
        setAddress((a) => a ?? s.address ?? '');
      },
      () => undefined,
    );
  useEffect(() => {
    void load();
    // Stand, Grund, Geräte und Team ändern sich mit jedem Abruf im Hintergrund
    return onChangedReload(load);
  }, []);
  const fail = (e: unknown) => setNote({ ok: false, text: e instanceof Error ? e.message : String(e) });
  /** Führt eine Aktion aus und lädt danach neu; `ok` räumt die Felder auf */
  const act = (
    run: () => Promise<{ ok: boolean; text?: string; refusal?: unknown }>,
    fallback: string,
    ok?: () => void,
  ) => {
    setNote(undefined);
    setConfirm(undefined);
    setBusy(true);
    run()
      .then((r) => {
        // eine abgelehnte Anmeldung (RCP-0060) zeigt ihre Erklärung selbst
        if (!r.refusal) setNote({ ok: r.ok, text: r.text ?? fallback });
        if (r.ok) ok?.();
      }, fail)
      .finally(() => {
        setBusy(false);
        void load();
      });
  };
  const save = () =>
    act(
      () => window.rc.setCompanion(address ?? '', token),
      'Server hinterlegt.',
      () => {
        // das Feld leeren: das Token steht danach nur noch in der Datenbank; die Adresse so, wie sie gespeichert ist
        setToken('');
        setAddress(undefined);
      },
    );
  /** RCP-0060: ohne Beitrittscode; `again`: „Erneut anmelden“ nach „Kein Zugang“ mit der Adresse von damals */
  const login = (again?: string) =>
    act(
      () => window.rc.companionLogin(again ?? address ?? '', device),
      'Angemeldet.',
      () => setAddress(undefined),
    );
  const has = state?.configured ?? false;
  const account = state?.account ?? null;
  const steam = account?.via === 'steam';
  const refusal = state?.login.refusal ?? null;
  const loginBusy = state?.login.busy ?? null;
  const removeButtons = (label: string) =>
    confirm === 'remove' ? (
      <>
        <button
          type="button"
          className="btn sm danger"
          disabled={busy}
          data-testid="companion-remove-confirm"
          onClick={() => {
            act(
              () => window.rc.removeCompanion(),
              'Server entfernt.',
              () => setAddress(''),
            );
          }}
        >
          Wirklich entfernen
        </button>
        <button type="button" className="btn sm" onClick={() => setConfirm(undefined)}>
          Abbrechen
        </button>
      </>
    ) : (
      <button
        type="button"
        className="btn sm"
        disabled={busy}
        data-testid="companion-remove"
        onClick={() => setConfirm('remove')}
      >
        {label}
      </button>
    );
  const tokenForm = (
    <form
      className="tform"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <input
        className="input"
        type="password"
        value={token}
        maxLength={400}
        autoComplete="off"
        spellCheck={false}
        placeholder={has ? 'Neues Geräte-Token, um das alte zu ersetzen' : 'Geräte-Token (rc_…)'}
        aria-label="Geräte-Token"
        data-testid="companion-token"
        onChange={(e) => setToken(e.target.value)}
      />
      <button
        type="submit"
        className="btn sm pri"
        disabled={busy || !token.trim() || !(address ?? '').trim()}
        data-testid="companion-save"
      >
        {busy ? 'Prüfe …' : has ? 'Ersetzen' : 'Prüfen und speichern'}
      </button>
    </form>
  );
  return (
    <div className="panel" data-testid="companion">
      <h2>Companion-Server</h2>
      <div className="k">
        Freiwillig. Ein eigener Companion-Server (der Bot von rust-companion mit eingeschalteter API) ist die zentrale
        Stelle für dein Team: er beobachtet getrackte Spieler rund um die Uhr, auch wenn diese App nicht läuft, und
        erkennt, wer aus deinem Team ihn ebenfalls nutzt. Die Adresse bekommst du von dem, der den Server betreibt.
      </div>
      {state === undefined ? (
        <div className="skelcol top-gap" data-testid="skeleton">
          <Skel w="lg" />
          <Skel w="md" />
          <Skel w="lg" />
        </div>
      ) : (
        <>
          <div className="kv wide top-gap">
            <span>Server</span>
            <span className={state.problem ? 'warn' : has ? 'ok' : undefined} data-testid="companion-state">
              {!has
                ? 'nicht hinterlegt'
                : state.rejected
                  ? 'Token abgelehnt'
                  : state.problem
                    ? 'nicht erreichbar'
                    : steam
                      ? 'angemeldet'
                      : 'hinterlegt'}
            </span>
            {has ? (
              <>
                <span>Adresse</span>
                <span className="sel" data-testid="companion-address">
                  {state.address}
                </span>
                <span>Angemeldet als</span>
                <span className="sel" data-testid="companion-steam">
                  {steam
                    ? account?.name
                      ? `${account.name} (SteamID ${account.steamId ?? '—'})`
                      : `SteamID ${account?.steamId ?? '—'}`
                    : 'Geräte-Token von Hand (ohne Steam-Account)'}
                </span>
                <span>Gerät</span>
                <span className="sel" data-testid="companion-device">
                  {state.device ?? '—'}
                </span>
                <span>Version</span>
                <span>{state.version ?? '—'}</span>
                <span>Rust-Server</span>
                <span className="sel">{state.server ?? '—'}</span>
                <span>Battlemetrics</span>
                <span className="sel">
                  {state.bm === null
                    ? '—'
                    : !state.bm.enabled
                      ? 'nicht eingerichtet'
                      : state.bm.server
                        ? `${state.bm.server.name} (ID ${state.bm.server.id})`
                        : 'kein Server zugeordnet'}
                </span>
                <span>Zuletzt erreicht</span>
                <span>{state.checkedAt !== null ? STAMP.format(state.checkedAt) : '—'}</span>
              </>
            ) : null}
          </div>
          {has && state.problem ? (
            <div className="m warn" role="status" data-testid="companion-problem">
              {state.problem}
            </div>
          ) : null}
          {has
            ? state.missing.map((m) => (
                <div className="m warn" key={m} data-testid="companion-missing">
                  {missingText(m)}
                </div>
              ))
            : null}
          {account?.wrongAccount ? (
            <div className="panel warnpanel inset" role="status" data-testid="companion-wrong-account">
              <div className="sel warn">Anderer Steam-Account angemeldet</div>
              <div className="k">
                Am Companion-Server bist du mit SteamID {account.steamId} angemeldet, in der App ist ein anderer
                Rust+-Account gekoppelt. Die App meldet deshalb kein Team, und der Server erkennt dein Team nicht. Melde
                dich ab und mit dem Steam-Account an, den du in der App gekoppelt hast, oder koppele in der App den
                passenden Rust+-Account.
              </div>
            </div>
          ) : null}
          {!steam ? (
            <>
              <h2 className="sub2">Mit Steam anmelden</h2>
              <form
                className="tform"
                data-testid="companion-login-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  login();
                }}
              >
                <input
                  className="input"
                  value={address ?? state.address ?? ''}
                  maxLength={300}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="Adresse, z. B. rc.example.org"
                  aria-label="Adresse des Companion-Servers"
                  data-testid="companion-address-input"
                  onChange={(e) => setAddress(e.target.value)}
                />
                <input
                  className="input"
                  value={device}
                  maxLength={32}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="Name dieses Geräts (sonst „Desktop-App“)"
                  aria-label="Name dieses Geräts"
                  data-testid="companion-device-input"
                  onChange={(e) => setDevice(e.target.value)}
                />
                <button
                  type="submit"
                  className="btn sm pri"
                  disabled={busy || loginBusy !== null || !(address ?? '').trim()}
                  data-testid="companion-login"
                >
                  {loginBusy === 'window'
                    ? 'Anmeldung im Fenster …'
                    : loginBusy === 'redeem'
                      ? 'Prüfe …'
                      : 'Mit Steam anmelden'}
                </button>
              </form>
              {refusal === 'no_access' ? (
                <div className="panel warnpanel inset" role="status" data-testid="companion-no-access">
                  <div className="sel warn">Kein Zugang</div>
                  <div className="k" data-testid="companion-no-access-text">
                    Du bist im Spiel nicht im Team eines Nutzers dieses Companion-Servers. Lass dich im Spiel ins Team
                    einladen und melde dich dann erneut an.
                  </div>
                  <div className="acts">
                    <button
                      type="button"
                      className="btn sm pri"
                      disabled={busy || loginBusy !== null}
                      data-testid="companion-no-access-retry"
                      onClick={() => login(state?.login.address ?? undefined)}
                    >
                      Erneut anmelden
                    </button>
                    <button
                      type="button"
                      className="btn sm"
                      disabled={busy || loginBusy !== null}
                      data-testid="companion-refusal-dismiss"
                      onClick={() => act(() => window.rc.companionCancel(), 'Hinweis verworfen.')}
                    >
                      Schließen
                    </button>
                  </div>
                </div>
              ) : refusal === 'old_server' ? (
                <div className="panel warnpanel inset" role="status" data-testid="companion-old-server">
                  <div className="sel warn">
                    Dieser Companion-Server ist älter und verlangt einen Beitrittscode; aktualisiere den Server.
                  </div>
                  <div className="k">
                    Die App fragt keinen Beitrittscode mehr ab. Wer den Server betreibt, aktualisiert ihn; danach geht
                    die Anmeldung über das Team im Spiel.
                  </div>
                </div>
              ) : null}
              <div className="m" data-testid="companion-login-hint">
                Ein eigenes Fenster zeigt die Anmeldung bei Steam (die App sieht dein Passwort nicht); bist du in diesem
                Lauf der App schon bei Steam angemeldet (etwa beim Koppeln), genügt dort ein Klick.{' '}
                <span data-testid="companion-login-access">
                  Zugang bekommst du, wenn du im Spiel im Team eines Nutzers dieses Companion-Servers bist; wer sich auf
                  einem neuen Server als Erster anmeldet, wird sein Betreiber.
                </span>{' '}
                <span data-testid="companion-login-phishing">
                  Dein Steam-Passwort gehört nur dorthin, wenn die Titelzeile des Fensters „Steam – …“ mit einem
                  Steam-Host zeigt (z. B. steamcommunity.com); auf einer „Seite des Companion-Servers“ nie.
                </span>{' '}
                Danach meldet die App dem Companion-Server den Namen und die Kennung des aktiven Rust-Servers und die
                SteamIDs und Namen der Mitglieder deines Teams aus Rust+, beim Anmelden, bei jeder Änderung des Teams
                und sonst alle 15 Minuten. Das ist neu: bisher verließ keine SteamID aus Rust+ die App. Nie gehen an den
                Server: dein Rust+-Token, Spieler-Token, Positionen und Spieler außerhalb deines Teams.
              </div>
            </>
          ) : null}
          {steam ? (
            <>
              <div className="acts">
                <button
                  type="button"
                  className="btn sm"
                  disabled={busy}
                  data-testid="companion-check"
                  onClick={() => act(() => window.rc.checkCompanion(), 'Abgefragt.')}
                >
                  Jetzt abfragen
                </button>
                {confirm === 'logout' ? (
                  <>
                    <button
                      type="button"
                      className="btn sm danger"
                      disabled={busy}
                      data-testid="companion-logout-confirm"
                      onClick={() =>
                        act(
                          () => window.rc.companionLogout(),
                          'Abgemeldet.',
                          () => setAddress(''),
                        )
                      }
                    >
                      Wirklich abmelden
                    </button>
                    <button type="button" className="btn sm" onClick={() => setConfirm(undefined)}>
                      Abbrechen
                    </button>
                    <span className="k" data-testid="companion-logout-hint">
                      Deine geteilten Basen und Codes bleiben am Companion-Server.
                    </span>
                  </>
                ) : (
                  <button
                    type="button"
                    className="btn sm"
                    disabled={busy}
                    data-testid="companion-logout"
                    onClick={() => setConfirm('logout')}
                  >
                    Abmelden
                  </button>
                )}
              </div>
              {compact ? null : (
                <>
                  <div className="fld" data-testid="companion-bases">
                    <span className="k">Geteilte Basen und Türcodes</span>
                    <span className="m">
                      „Abmelden“ und „Kopplung entfernen“ ändern nichts an deinen geteilten Basen und Codes am
                      Companion-Server; Teammitglieder sehen sie weiter. Hier löschst du sie dort (alle Rust-Server).
                      Basen mit privaten Codes bleiben dann als private Basen auf diesem PC.
                    </span>
                    <div className="acts flat">
                      {confirm === 'bases' ? (
                        <>
                          <button
                            type="button"
                            className="btn sm danger"
                            disabled={busy}
                            data-testid="companion-bases-delete-confirm"
                            onClick={() => act(() => window.rc.deleteMySharedBases(), 'Gelöscht.')}
                          >
                            Endgültig am Server löschen
                          </button>
                          <button type="button" className="btn sm" onClick={() => setConfirm(undefined)}>
                            Abbrechen
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="btn sm"
                          disabled={busy}
                          data-testid="companion-bases-delete"
                          onClick={() => setConfirm('bases')}
                        >
                          Meine geteilten Basen und Codes am Server löschen
                        </button>
                      )}
                    </div>
                  </div>
                  <CompanionDevices
                    account={account!}
                    now={now}
                    busy={busy}
                    confirm={typeof confirm === 'number' ? confirm : undefined}
                    setConfirm={setConfirm}
                    revoke={(id) => act(() => window.rc.revokeCompanionDevice(id), 'Gerät widerrufen.')}
                  />
                  <CompanionTeam account={account!} now={now} />
                </>
              )}
            </>
          ) : has ? (
            <div className="acts">
              <button
                type="button"
                className="btn sm"
                disabled={busy}
                data-testid="companion-check"
                onClick={() => act(() => window.rc.checkCompanion(), 'Abgefragt.')}
              >
                Jetzt abfragen
              </button>
              {removeButtons('Server entfernen')}
            </div>
          ) : null}
          {note ? (
            <div className={`m ${note.ok ? 'ok' : 'warn'}`} role="status" data-testid="companion-note">
              {note.text}
            </div>
          ) : null}
          {compact ? null : (
            <details className="adv" data-testid="companion-advanced" open={has && !steam ? true : undefined}>
              <summary>Erweitert: Geräte-Token von Hand</summary>
              {steam ? (
                <>
                  <div className="acts">{removeButtons('Nur in der App entfernen')}</div>
                  <div className="m">
                    Löscht Adresse und Token nur in der App, ohne das Gerät am Server zu widerrufen (wenn der Server
                    dauerhaft weg ist). Sonst „Abmelden“.
                  </div>
                </>
              ) : (
                <>
                  {tokenForm}
                  <div className="m">
                    Für Server ohne Anmeldung per Steam: das Geräte-Token legt, wer den Server betreibt, auf dem Host an
                    („node dist/main.js token add &lt;Name&gt;“); es wird dort nur einmal angezeigt. Es gilt ohne
                    Steam-Account und ohne Team-Meldung. In der App liegt es nur in der Datenbank im Datenordner, nie im
                    Log, und wird hier nicht wieder angezeigt. Beim Speichern prüft eine Anfrage, ob der Server das
                    Token annimmt.
                  </div>
                </>
              )}
            </details>
          )}
          <div className="m">
            Nur verschlüsselt über HTTPS (unverschlüsselt nur zu 127.0.0.1 und localhost), keine Weiterleitungen. Das
            Geräte-Token liegt nur in der Datenbank im Datenordner, nie im Log. Ohne Server arbeitet die App wie bisher
            mit ihrer eigenen Trackerliste; die bleibt auch mit Server gespeichert.
          </div>
        </>
      )}
    </div>
  );
}

/** Stand der Verbindung des Companion-Servers zu Piscord als Text (RCP-0059) */
function piscordStatusText(l: ServerSetupPiscord): string {
  switch (l.status) {
    case 'unavailable':
      return 'keine Piscord-Adresse auf dem Host';
    case 'off':
      return 'aus';
    case 'connected':
      return l.since !== null ? `verbunden seit ${duration(Date.now() - l.since)}` : 'verbunden';
    case 'connecting':
      return 'verbindet …';
    case 'reconnecting':
      return 'Verbindung unterbrochen, verbindet neu …';
    case 'needs_code':
      return 'Bot-Code nötig: in Piscord unter Bots einen Bot anlegen und den Code unten eintragen';
    default:
      return l.error === 'code_invalid'
        ? 'Bot-Code abgelehnt (ungültig, abgelaufen oder benutzt): neuen Code eintragen'
        : l.error === 'bot_removed'
          ? 'Der Bot wurde in Piscord entfernt: neuen Bot anlegen und dessen Code eintragen'
          : l.error === 'banned'
            ? 'Der Bot ist in Piscord gebannt'
            : l.error === 'protocol'
              ? 'Piscord spricht eine andere Version (Bot-Paket aktualisieren)'
              : 'Piscord hat die Anmeldung des Bots abgelehnt';
  }
}

/** Hinweis der Automatik (RCP-0059) */
function autoHintText(h: NonNullable<ServerSetupAuto['hint']>): string {
  switch (h.code) {
    case 'not_linked':
      return `Der Haupt-Account spielt auf „${h.server}“, ist dort aber nicht gekoppelt: im Spiel auf diesem Server „Pair with Server“ wählen, dann folgt der Companion-Server.`;
    case 'unknown_server':
      return `Der Haupt-Account spielt auf „${h.server}“; diesen Server kennt der Companion-Server noch nicht: im Spiel „Pair with Server“ wählen.`;
    default:
      return `Der Haupt-Account spielt auf „${h.server}“, seine Kopplung ist aber abgelaufen: oben neu koppeln.`;
  }
}

/**
 * „Piscord“ (RCP-0059; ältere Server ohne Schalter: „Server einrichten“, RCP-0057): nur für Betreiber des
 * Companion-Servers. Piscord an/aus und Bot-Code; Rust+-Account für die Anzeige (eigene Anmeldung im
 * Facepunch-Fenster, das Ergebnis geht einmal an den Server), erneuern, entkoppeln, Haupt-Account (nur bei mehreren
 * Accounts); aktiver Rust-Server automatisch oder von Hand. Die Oberfläche sieht nur Namen, gekürzte SteamIDs und
 * Zeitpunkte; Rücksprung und Code des Fensters bleiben im Hauptprozess, der Bot-Code geht nur hinein. Auch im
 * Assistenten (RCP-0058).
 */
/**
 * RCP-0060: Angebot „Rust+-Account für Piscord koppeln“ (Betreiber, Piscord verfügbar, kein gültiger Account am
 * Server). Die Erklärung steht hier; ein Klick öffnet direkt das Facepunch-Fenster, ohne weiteren Hinweis-Dialog.
 */
function ServerLinkOfferPanel(props: { busy: boolean; state: ServerSetupState; run: () => void }) {
  const { state } = props;
  return (
    <div className="panel warnpanel inset" role="status" data-testid="server-setup-offer">
      <div className="sel">Rust+-Account für Piscord koppeln</div>
      <div className="m">
        Am Companion-Server ist noch kein gültiger Rust+-Account gekoppelt; ohne ihn zeigt Piscord nichts an. Ein Klick
        öffnet das Facepunch-Fenster (bist du in diesem Lauf der App schon bei Steam angemeldet, genügt dort ein Klick).
        Die Anmeldung gilt nur für den Companion-Server: die App gibt ihr Ergebnis einmal an den Server weiter und
        speichert es nicht; ihre eigene Kopplung verwendet sie dafür nie. Der Server kann danach für diesen Account über
        Rust+ lesen (Team, Alarme, Geräte, Karte) und zeigt das in Piscord an; er schaltet nichts.
      </div>
      <div className="acts">
        <button
          type="button"
          className="btn sm pri"
          disabled={props.busy || !state.canLink}
          data-testid="server-setup-offer-go"
          onClick={props.run}
        >
          {state.busy === 'window' ? 'Anmeldung läuft …' : state.busy === 'link' ? 'Server koppelt …' : 'Jetzt koppeln'}
        </button>
      </div>
    </div>
  );
}

/**
 * RCP-0060: dasselbe Angebot unter „Rust+-Account“, direkt nach der eigenen Kopplung; lädt den Stand „Server
 * einrichten“ selbst und zeigt nur etwas, wenn das Angebot gilt
 */
function ServerLinkOffer() {
  const [state, setState] = useState<ServerSetupState>();
  const [note, setNote] = useState<Notice>();
  const [busy, setBusy] = useState(false);
  const load = () => window.rc.serverSetup().then(setState, () => undefined);
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 5000);
    const off = onChangedReload(load);
    return () => {
      clearInterval(timer);
      off();
    };
  }, []);
  const run = () => {
    setBusy(true);
    setNote(undefined);
    window.rc
      .serverSetupLink(false)
      .then(
        (r) => setNote({ ok: r.ok, text: r.text ?? (r.ok ? 'Erledigt.' : 'Fehlgeschlagen.') }),
        (e: unknown) => setNote({ ok: false, text: e instanceof Error ? e.message : String(e) }),
      )
      .finally(() => {
        setBusy(false);
        void load();
      });
  };
  return (
    <>
      {state?.offer ? (
        <div data-testid="account-server-offer">
          <ServerLinkOfferPanel busy={busy || state.busy !== null} state={state} run={run} />
        </div>
      ) : null}
      {note ? (
        <div className={`m ${note.ok ? 'ok' : 'warn'}`} role="status" data-testid="account-server-offer-note">
          {note.text}
        </div>
      ) : null}
    </>
  );
}

export function ServerSetup() {
  const [state, setState] = useState<ServerSetupState>();
  const [busy, setBusy] = useState(false);
  const [intro, setIntro] = useState(false);
  const [other, setOther] = useState(false);
  const [confirm, setConfirm] = useState<number>();
  const [note, setNote] = useState<Notice & { other?: boolean }>();
  /** Bot-Code: unkontrolliert, der Wert steht nur im Feld und wird nach dem Absenden geleert */
  const botCode = useRef<HTMLInputElement>(null);
  const load = () => window.rc.serverSetup().then(setState, () => undefined);
  useEffect(() => {
    void load();
    // der Hauptprozess fragt den Server höchstens alle 30 s; hier nur den Stand neu lesen
    const timer = setInterval(() => void load(), 5000);
    const off = onChangedReload(load);
    return () => {
      clearInterval(timer);
      off();
    };
  }, []);
  if (!state || state.role === 'off') return null;
  const act = (run: () => Promise<{ ok: boolean; text?: string; other?: boolean }>) => {
    setBusy(true);
    setNote(undefined);
    run()
      .then(
        (r) => {
          setNote({ ok: r.ok, text: r.text ?? (r.ok ? 'Erledigt.' : 'Fehlgeschlagen.'), other: r.other });
          if (r.ok) {
            setIntro(false);
            setOther(false);
            setConfirm(undefined);
          }
        },
        (e: unknown) => setNote({ ok: false, text: e instanceof Error ? e.message : String(e) }),
      )
      .finally(() => {
        setBusy(false);
        void load();
      });
  };
  const sendCode = () => {
    const field = botCode.current;
    const code = field?.value.trim() ?? '';
    if (field) field.value = '';
    if (!code) {
      setNote({ ok: false, text: 'Bitte einen Bot-Code eintragen.' });
      return;
    }
    act(() => window.rc.serverSetupPiscord(true, code));
  };
  const linking = state.busy !== null;
  const conn = state.connection;
  const soon = state.accounts.filter((a) => a.expiresSoon);
  const link = state.piscordLink;
  /** RCP-0059: der Server kennt den Schalter; sonst wie RCP-0057 */
  const withPiscord = state.role === 'operator' && link !== null;
  // RCP-0059: der Haupt-Account erscheint nur, wenn mehr als ein Account gekoppelt ist
  const showMain = !withPiscord || state.accounts.length > 1;
  const auto = state.autoServer;
  return (
    <div
      className="panel"
      data-testid="server-setup"
      data-role={state.role}
      data-piscord={state.role !== 'operator' ? undefined : withPiscord ? 'yes' : 'old'}
    >
      <h2>{state.role === 'operator' && !withPiscord ? 'Server einrichten' : 'Piscord'}</h2>
      {state.role === 'unknown' ? (
        <SkelLines rows={2} />
      ) : state.role === 'notOperator' ? (
        <div className="m" data-testid="server-setup-not-operator">
          Die Anbindung dieses Companion-Servers an Piscord richtet ein Betreiber ein (Bot-Code, Rust+-Account für die
          Anzeige). Du nutzt den Server mit deinem eigenen Gerät; den aktiven Rust-Server siehst du oben, sobald du mit
          dem Bot des Servers im Team bist.
        </div>
      ) : state.role === 'unsupported' ? (
        <div className="m" data-testid="server-setup-unsupported">
          Dieser Companion-Server lässt sich nicht über die App einrichten (ältere Version). Der Betreiber richtet ihn
          auf dem Host ein.
        </div>
      ) : (
        <>
          {state.problem ? (
            <div className="m warn" role="status" data-testid="server-setup-problem">
              {state.problem}
            </div>
          ) : null}
          {state.offer && !intro ? (
            <ServerLinkOfferPanel
              busy={busy || linking}
              state={state}
              run={() => act(() => window.rc.serverSetupLink(false))}
            />
          ) : null}
          {withPiscord && link ? (
            <div data-testid="piscord-link" data-status={link.status}>
              <div className="sw">
                <div>
                  Mit Piscord verbinden
                  <div className="m">
                    Aus: der Companion-Server ist nicht mit Piscord verbunden; App, Tracker und Team laufen weiter.
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  className={`toggle${link.enabled ? ' on' : ''}${state.busy === 'piscord' ? ' busy' : ''}`}
                  aria-checked={link.enabled}
                  aria-label="Mit Piscord verbinden"
                  data-testid="piscord-toggle"
                  disabled={!link.available || busy || linking}
                  onClick={() => act(() => window.rc.serverSetupPiscord(!link.enabled))}
                />
              </div>
              <div className="kv wide">
                <span>Piscord</span>
                <span
                  className={link.status === 'connected' ? 'ok' : link.status === 'off' ? '' : 'warn'}
                  data-testid="piscord-status"
                >
                  {piscordStatusText(link)}
                </span>
              </div>
              {!link.available ? (
                <div className="m warn" data-testid="piscord-unavailable">
                  Auf dem Host des Companion-Servers ist keine Piscord-Adresse gesetzt. Die setzt der Betreiber dort
                  (RC_PISCORD_URL in der env-Datei, danach den Dienst neu starten); erst dann lassen sich Schalter und
                  Bot-Code bedienen.
                </div>
              ) : (
                <form
                  className="tform"
                  data-testid="piscord-code-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    sendCode();
                  }}
                >
                  <input
                    ref={botCode}
                    className="input"
                    type="password"
                    maxLength={128}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={link.identity ? 'Neuer Bot-Code (ersetzt die bisherige Identität)' : 'Bot-Code'}
                    aria-label="Bot-Code"
                    data-testid="piscord-code"
                    disabled={busy || linking}
                  />
                  <button
                    type="submit"
                    className="btn sm pri"
                    disabled={busy || linking}
                    data-testid="piscord-code-save"
                  >
                    {state.busy === 'piscord' ? 'Löst ein …' : 'Einlösen'}
                  </button>
                </form>
              )}
              {link.available ? (
                <div className="m" data-testid="piscord-code-hint">
                  Den Bot-Code erzeugt ein Admin in Piscord unter Bots; er gilt 24 Stunden und nur einmal. Der
                  Companion-Server löst ihn ein und merkt sich danach die Identität des Bots; die App speichert den Code
                  nicht.
                  {link.identity
                    ? ' Einen neuen Code brauchst du nur, wenn der Bot in Piscord entfernt wurde oder neu angelegt werden soll.'
                    : ''}
                </div>
              ) : null}
            </div>
          ) : null}
          {soon.map((a) => (
            <div className="panel warnpanel inset" role="status" key={a.id} data-testid="server-setup-expiry">
              <div className="sel warn">
                {a.status === 'expired'
                  ? `Die Kopplung von ${a.steamName} am Companion-Server ist abgelaufen.`
                  : `Die Kopplung von ${a.steamName} am Companion-Server läuft am ${DATE.format(a.expiresAt)} ab.`}
              </div>
              <div className="m">
                Erneuern: „Rust+-Account koppeln“ und im Facepunch-Fenster mit diesem Steam-Account anmelden.
              </div>
            </div>
          ))}
          {withPiscord ? null : (
            <div className="kv wide">
              <span>Verbindung zu Rust+</span>
              <span className={conn?.connected ? 'ok' : 'warn'} data-testid="server-setup-connection">
                {conn === null
                  ? '—'
                  : conn.connected
                    ? `verbunden mit ${conn.server ?? '?'}${conn.since !== null ? ` seit ${duration(Date.now() - conn.since)}` : ''}`
                    : (conn.reason ?? 'nicht verbunden')}
              </span>
              <span>Piscord</span>
              <span>{state.piscord ? 'angebunden' : 'ohne Piscord'}</span>
            </div>
          )}
          <h2 className="sub2">{withPiscord ? 'Rust+-Account für die Anzeige' : 'Gekoppelte Rust+-Accounts'}</h2>
          {withPiscord ? (
            <div className="m" data-testid="server-setup-account-why">
              Nur für die Anzeige in Piscord nötig: über diesen Account liest der Companion-Server Team, Alarme, Geräte
              und Karte des aktiven Rust-Servers und zeigt sie in Piscord. Tracker, Team-Meldungen, geteilte Karte und
              Basen der App brauchen ihn nicht.
            </div>
          ) : null}
          {state.accounts.length === 0 ? (
            <div className="k" data-testid="server-setup-no-accounts">
              Noch kein Rust+-Account am Companion-Server gekoppelt.
            </div>
          ) : (
            <div className="loglist" data-testid="server-setup-accounts">
              {state.accounts.map((a) => (
                <div className="line" key={a.id} data-testid="server-setup-account" data-account={a.id}>
                  <div className="grow">
                    <span className="sel">{a.steamName}</span> <span className="k">{a.steamId}</span>{' '}
                    {a.main && showMain ? <span className="badge acc">Haupt-Account</span> : null}{' '}
                    <span className="badge">{a.via === 'app' ? 'über die App' : 'aus Piscord'}</span>
                    <div className={`m ${a.status === 'expired' || a.expiresSoon ? 'warn' : ''}`}>
                      {a.status === 'expired' ? 'abgelaufen' : `gültig bis ${DATE.format(a.expiresAt)}`} ·{' '}
                      {a.servers === 1 ? '1 Server' : `${a.servers} Server`}
                    </div>
                  </div>
                  {a.main || a.status === 'expired' || !showMain ? null : (
                    <button
                      type="button"
                      className="btn sm"
                      disabled={busy || linking}
                      data-testid="server-setup-main"
                      onClick={() => act(() => window.rc.serverSetupMain(a.id))}
                    >
                      Als Haupt-Account
                    </button>
                  )}
                  {confirm === a.id ? (
                    <>
                      <button
                        type="button"
                        className="btn sm danger"
                        disabled={busy || linking}
                        data-testid="server-setup-unlink-confirm"
                        onClick={() => act(() => window.rc.serverSetupUnlink(a.id))}
                      >
                        Wirklich entkoppeln
                      </button>
                      <button type="button" className="btn sm" onClick={() => setConfirm(undefined)}>
                        Abbrechen
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="btn sm"
                      disabled={busy || linking}
                      data-testid="server-setup-unlink"
                      onClick={() => setConfirm(a.id)}
                    >
                      Entkoppeln
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
          {withPiscord && showMain ? (
            <div className="m" data-testid="server-setup-main-hint">
              Der Haupt-Account bestimmt, über welchen Account der Companion-Server liest und welchem Spieler der aktive
              Server folgt.
            </div>
          ) : null}
          {confirm !== undefined ? (
            <div className="m warn" data-testid="server-setup-unlink-hint">
              Entkoppeln löscht am Companion-Server Token und Spieler-Token dieses Accounts und meldet seinen
              Push-Empfang bei Facepunch ab. Server und Geräte bleiben bekannt.
            </div>
          ) : null}
          {intro ? (
            <div className="panel warnpanel inset" data-testid="server-setup-intro">
              <div className="sel">Eigene Anmeldung für den Companion-Server</div>
              <div className="m">
                Es öffnet sich das Facepunch-Fenster (dasselbe wie beim Koppeln der App). Die Anmeldung dort gilt nur
                für den Companion-Server: die App gibt ihr Ergebnis einmal an den Server weiter und speichert es nicht.
                Ihre eigene Kopplung verwendet die App dafür nie.
              </div>
              <div className="m">
                Der Companion-Server kann danach für diesen Account über Rust+ lesen (Team, Alarme, Geräte, Karte) und
                zeigt das in Piscord an. Er schaltet nichts.
              </div>
              <label className="m" data-testid="server-setup-other-label">
                <input
                  type="checkbox"
                  checked={other}
                  data-testid="server-setup-other"
                  onChange={(e) => setOther(e.target.checked)}
                />{' '}
                Anderen Account koppeln (nicht meinen eigenen Steam-Account, z. B. einen Zweit-Account für den Server)
              </label>
              <div className="acts">
                <button
                  type="button"
                  className="btn primary sm"
                  disabled={busy || linking || !state.canLink}
                  data-testid="server-setup-link-go"
                  onClick={() => act(() => window.rc.serverSetupLink(other))}
                >
                  {state.busy === 'window'
                    ? 'Anmeldung läuft …'
                    : state.busy === 'link'
                      ? 'Server koppelt …'
                      : 'Facepunch-Fenster öffnen'}
                </button>
                <button type="button" className="btn sm" disabled={linking} onClick={() => setIntro(false)}>
                  Abbrechen
                </button>
              </div>
            </div>
          ) : (
            <div className="acts">
              <button
                type="button"
                className="btn sm"
                disabled={busy || linking || !state.canLink}
                data-testid="server-setup-link"
                onClick={() => setIntro(true)}
              >
                Rust+-Account koppeln
              </button>
            </div>
          )}
          <h2 className="sub2">{withPiscord ? 'Aktiver Rust-Server' : 'Rust-Server'}</h2>
          {withPiscord && auto ? (
            <div data-testid="server-setup-auto" data-enabled={auto.enabled}>
              <div className="sw">
                <div>
                  Automatisch: folgt dem Haupt-Account
                  <div className="m">
                    Spielt der Haupt-Account auf einem anderen gekoppelten Server, wechselt der Companion-Server dorthin
                    (höchstens einmal je Minute). Aus: es gilt deine Wahl unten.
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  className={`toggle${auto.enabled ? ' on' : ''}`}
                  aria-checked={auto.enabled}
                  aria-label="Aktiven Server automatisch wählen"
                  data-testid="server-setup-auto-toggle"
                  disabled={busy || linking}
                  onClick={() => act(() => window.rc.serverSetupAuto(!auto.enabled))}
                />
              </div>
              {auto.enabled && auto.hint ? (
                <div className="m warn" role="status" data-testid="server-setup-auto-hint">
                  {autoHintText(auto.hint)}
                </div>
              ) : null}
              {auto.last ? (
                <div className="k" data-testid="server-setup-auto-last">
                  Zuletzt automatisch gewechselt: {auto.last.server}, {STAMP.format(auto.last.at)}
                </div>
              ) : null}
            </div>
          ) : null}
          {withPiscord ? (
            <div className="kv wide">
              <span>Verbindung zu Rust+</span>
              <span className={conn?.connected ? 'ok' : 'warn'} data-testid="server-setup-connection">
                {conn === null
                  ? '—'
                  : conn.connected
                    ? `verbunden mit ${conn.server ?? '?'}${conn.since !== null ? ` seit ${duration(Date.now() - conn.since)}` : ''}`
                    : (conn.reason ?? 'nicht verbunden')}
              </span>
            </div>
          ) : null}
          {state.servers.length === 0 ? (
            <div className="k" data-testid="server-setup-no-servers">
              Noch kein Rust-Server gekoppelt: im Spiel mit einem gekoppelten Account „Pair with Server“ wählen.
            </div>
          ) : (
            <div className="loglist" data-testid="server-setup-servers">
              {state.servers.map((s) => (
                <div
                  className={`line ${s.active ? 'active' : ''}`}
                  key={s.id}
                  data-testid="server-setup-server"
                  data-active={s.active}
                >
                  <div className="grow">
                    <span className="sel">{s.name}</span> {s.active ? <span className="badge on">aktiv</span> : null}
                    <div className="m">
                      {s.pairedAt !== null ? `zuletzt gekoppelt ${DATE.format(s.pairedAt)}` : 'zuletzt gekoppelt: —'} ·{' '}
                      {s.accounts === 1 ? '1 Account' : `${s.accounts} Accounts`}
                    </div>
                  </div>
                  {s.active ? null : (
                    <button
                      type="button"
                      className="btn sm"
                      disabled={busy || linking}
                      data-testid="server-setup-activate"
                      onClick={() => act(() => window.rc.serverSetupServer(s.id))}
                    >
                      Aktiv setzen
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
          <div className="m">
            {withPiscord
              ? 'Der aktive Rust-Server bestimmt, was Piscord anzeigt und welches Team als das Team des Companion-Servers gilt. „Aktiv setzen“ ist die Wahl von Hand; mit der Automatik gilt sie, bis der Haupt-Account auf einem anderen Server spielt.'
              : 'Der aktive Rust-Server bestimmt, was Piscord anzeigt und welches Team als das Team des Companion-Servers gilt (das Team seines Haupt-Accounts).'}
          </div>
          {note ? (
            <div className={`m ${note.ok ? 'ok' : 'warn'}`} role="status" data-testid="server-setup-note">
              {note.text}
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}

/** Eigene Geräte am Server (RCP-0052): dieses Gerät, andere mit „Widerrufen“ */
function CompanionDevices(props: {
  account: CompanionAccountState;
  now: number;
  busy: boolean;
  confirm: number | undefined;
  setConfirm: (c: number | undefined) => void;
  revoke: (id: number) => void;
}) {
  const { account, now, busy, confirm } = props;
  return (
    <>
      <h2 className="sub2">Deine Geräte am Server</h2>
      {account.devices === null ? (
        <SkelLines rows={2} />
      ) : (
        <div className="loglist" data-testid="companion-devices">
          {account.devices.map((d) => (
            <div className="line" key={d.id} data-testid="companion-device-row" data-device={d.id}>
              <div className="grow">
                <span className="sel">{d.name}</span>{' '}
                {d.current ? <span className="badge acc">dieses Gerät</span> : null}
                <div className="m">
                  angemeldet {DATE.format(d.createdAt)}
                  {d.lastUsed !== null ? ` · zuletzt benutzt ${ago(d.lastUsed, now)}` : ' · noch nicht benutzt'}
                </div>
              </div>
              {d.current ? null : confirm === d.id ? (
                <>
                  <button
                    type="button"
                    className="btn sm danger"
                    disabled={busy}
                    data-testid="companion-device-revoke-confirm"
                    onClick={() => props.revoke(d.id)}
                  >
                    Wirklich widerrufen
                  </button>
                  <button type="button" className="btn sm" onClick={() => props.setConfirm(undefined)}>
                    Abbrechen
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="btn sm"
                  disabled={busy}
                  data-testid="companion-device-revoke"
                  onClick={() => props.setConfirm(d.id)}
                >
                  Widerrufen
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </>
  );
}

/** „Dein Team am Companion-Server“ (RCP-0052): wer aus der eigenen Rust+-Teamliste den Server nutzt */
function CompanionTeam(props: { account: CompanionAccountState; now: number }) {
  const { account, now } = props;
  const team = account.team;
  return (
    <div data-testid="companion-team">
      <h2 className="sub2">Dein Team am Companion-Server</h2>
      {team === null ? null : (
        <>
          <div className="kv wide">
            <span>Rust-Server</span>
            <span className="sel">{team.server ?? '—'}</span>
            <span>Deine Meldung</span>
            <span
              className={team.reportedAt !== null && team.valid ? undefined : 'warn'}
              data-testid="companion-report"
            >
              {team.reportedAt !== null
                ? `${ago(team.reportedAt, now)}${team.valid ? '' : ' (über 30 Tage alt, gilt nicht mehr)'}`
                : 'noch keine'}
            </span>
            <span>Trackerliste</span>
            <span className={account.trackerAllowed === false ? 'warn' : undefined} data-testid="companion-tracker">
              {account.trackerAllowed === null
                ? '—'
                : account.trackerAllowed
                  ? 'freigegeben (deine Einträge und die deines Teams auf diesem Rust-Server)'
                  : 'noch nicht freigegeben (der Server kennt deine Team-Meldung für diesen Rust-Server noch nicht)'}
            </span>
          </div>
          {team.problem ? (
            <div className="m warn" role="status" data-testid="companion-team-problem">
              {team.problem}
            </div>
          ) : null}
          {team.members.length === 0 ? (
            <div className="k top-gap" data-testid="companion-team-empty">
              Noch kein Team-Stand aus Rust+ (die App braucht eine Verbindung zum aktiven Server).
            </div>
          ) : (
            <div className="loglist">
              {team.members.map((m, i) => (
                <div className="line" key={i} data-testid="companion-team-member" data-uses={m.uses}>
                  <div className="grow">
                    <span className="sel">{m.name}</span> {m.self ? <span className="badge acc">du</span> : null}{' '}
                    {m.leader ? <span className="badge">Leader</span> : null}{' '}
                    {m.bot ? <span className="badge acc">Bot des Servers</span> : null}
                    {m.lastSeen !== null && !m.self ? (
                      <div className="m">zuletzt gesehen {ago(m.lastSeen, now)}</div>
                    ) : null}
                  </div>
                  <span className={`badge ${m.uses ? 'on' : ''}`} data-testid="companion-team-uses">
                    {m.uses ? 'nutzt den Companion-Server' : 'nutzt den Companion-Server nicht'}
                  </span>
                </div>
              ))}
            </div>
          )}
          {team.others.length > 0 ? (
            <div className="m top-gap" data-testid="companion-team-others">
              Laut Server noch im Team, aber nicht mehr in deiner Teamliste:{' '}
              {team.others.map((o) => `${o.name}${o.bot ? ' (Bot des Servers)' : ''}`).join(', ')}. Das endet mit deren
              nächster Meldung.
            </div>
          ) : null}
          <div className="m">
            „Nutzt den Companion-Server“ heißt: dieses Mitglied ist am Server angemeldet, und ihr meldet euch
            gegenseitig als Team (eine einseitige Meldung genügt nie). Der Bot des Servers ist sein eigener
            Rust+-Account; er meldet sein Team selbst.
          </div>
        </>
      )}
    </div>
  );
}

/**
 * Eigener Steam-Web-API-Schlüssel (RCP-0047): freiwillig, nur für den Profilnamen zu einer SteamID und für Adressen
 * …/id/<Name> im Tracker. Die Oberfläche erfährt nur, ob einer hinterlegt ist. `focus` > 0: Sprung aus dem Tracker.
 */
export function Steam(props: { focus: number }) {
  const [state, setState] = useState<{ key: boolean; rejected: boolean }>();
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [note, setNote] = useState<Notice>();
  const panel = useRef<HTMLDivElement>(null);
  const loaded = state !== undefined;
  const load = () =>
    window.rc.steamKey().then(
      (s) => setState({ key: s.key, rejected: s.rejected }),
      () => undefined,
    );
  useEffect(() => {
    void load();
    // „abgelehnt“ stellt sich erst bei einer Anfrage aus dem Tracker heraus
    return onChangedReload(load);
  }, []);
  useEffect(() => {
    if (props.focus > 0 && loaded) panel.current?.scrollIntoView({ block: 'center' });
  }, [props.focus, loaded]);
  const fail = (e: unknown) => setNote({ ok: false, text: e instanceof Error ? e.message : String(e) });
  const save = () => {
    setNote(undefined);
    setBusy(true);
    window.rc
      .setSteamKey(key)
      .then((r) => {
        setNote({ ok: r.ok, text: r.text ?? 'Schlüssel hinterlegt.' });
        // das Feld leeren: der Schlüssel steht danach nur noch in der Datenbank
        if (r.ok) setKey('');
      }, fail)
      .finally(() => {
        setBusy(false);
        void load();
      });
  };
  const remove = () => {
    setConfirm(false);
    window.rc
      .removeSteamKey()
      .then((r) => setNote({ ok: r.ok, text: r.text ?? 'Schlüssel entfernt.' }), fail)
      .finally(() => void load());
  };
  const has = state?.key ?? false;
  return (
    <div className={`panel${props.focus > 0 ? ' focused' : ''}`} data-testid="steam" ref={panel}>
      <h2>Steam</h2>
      <div className="k">
        Freiwillig. Mit einem eigenen Steam-Web-API-Schlüssel findet „Spieler &amp; Tracker“ zu einer eingegebenen
        SteamID zuverlässig den Profilnamen und löst Steam-Adressen mit eigenem Namen (…/id/&lt;Name&gt;) auf. Ohne
        Schlüssel fragt die App dafür die öffentliche Profilseite, die Steam je Anschluss schnell begrenzt.
      </div>
      {state === undefined ? (
        <div className="skelcol top-gap" data-testid="skeleton">
          <Skel w="lg" />
          <Skel w="md" />
        </div>
      ) : (
        <>
          <div className="kv wide top-gap">
            <span>Schlüssel</span>
            <span className={state.rejected ? 'warn' : has ? 'ok' : undefined} data-testid="steam-key-state">
              {state.rejected ? 'hinterlegt, von Steam abgelehnt' : has ? 'hinterlegt' : 'nicht hinterlegt'}
            </span>
          </div>
          <form
            className="tform"
            onSubmit={(e) => {
              e.preventDefault();
              save();
            }}
          >
            <input
              className="input"
              type="password"
              value={key}
              maxLength={64}
              autoComplete="off"
              spellCheck={false}
              placeholder={has ? 'Neuen Schlüssel eintragen, um den alten zu ersetzen' : 'Steam-Web-API-Schlüssel'}
              aria-label="Steam-Web-API-Schlüssel"
              data-testid="steam-key"
              onChange={(e) => setKey(e.target.value)}
            />
            <button type="submit" className="btn sm pri" disabled={busy || !key.trim()} data-testid="steam-key-save">
              {busy ? 'Prüfe …' : has ? 'Ersetzen' : 'Prüfen und speichern'}
            </button>
          </form>
          <div className="acts">
            <button
              type="button"
              className="btn sm"
              data-testid="steam-key-page"
              onClick={() => void window.rc.openSteamKeys().catch(() => undefined)}
            >
              Schlüssel-Seite bei Steam öffnen
            </button>
            {has && confirm ? (
              <>
                <button
                  type="button"
                  className="btn sm danger"
                  disabled={busy}
                  data-testid="steam-key-remove-confirm"
                  onClick={remove}
                >
                  Wirklich entfernen
                </button>
                <button type="button" className="btn sm" onClick={() => setConfirm(false)}>
                  Abbrechen
                </button>
              </>
            ) : has ? (
              <button
                type="button"
                className="btn sm"
                disabled={busy}
                data-testid="steam-key-remove"
                onClick={() => setConfirm(true)}
              >
                Schlüssel entfernen
              </button>
            ) : null}
          </div>
          {note ? (
            <div className={`m ${note.ok ? 'ok' : 'warn'}`} role="status" data-testid="steam-key-note">
              {note.text}
            </div>
          ) : null}
          <div className="m">
            Den Schlüssel stellt Steam auf der Seite „Web-API-Schlüssel“ aus (steamcommunity.com/dev/apikey, mit dem
            eigenen Steam-Konto; Steam fragt dabei nach einem Domainnamen). Er liegt nur in der Datenbank im
            Datenordner, nie im Log, und wird hier nicht wieder angezeigt. Beim Speichern prüft ihn eine Anfrage an
            Steam. Die App nutzt ihn nur, wenn du im Tracker eine SteamID oder Steam-Adresse eingibst, und für nichts
            anderes.
          </div>
        </>
      )}
    </div>
  );
}

const AUTO_STATUS: Record<AutoServerState['status'], string> = {
  off: '',
  ok: 'Die App beobachtet das Log des Rust-Clients.',
  'no-folder': 'Der Ordner des Rust-Clients wurde nicht gefunden. Trage ihn unten ein.',
  'no-log': 'Im Rust-Ordner liegt noch keine output_log.txt. Sie entsteht beim Start des Spiels.',
  'no-menu':
    'Die Serverliste des Rust-Clients (menu_data.json) wurde nicht gefunden; ohne sie ist keine Zuordnung möglich.',
};

/**
 * Dateien des Rust-Clients lesen (RCP-0037, RCP-0048): ein Hauptschalter, darunter die beiden Zwecke. `focus` > 0:
 * Sprung aus der Ansicht „Kämpfe“.
 */
export function RustClient(props: { focus: number }) {
  const [auto, setAuto] = useState<AutoServerState>();
  const [dir, setDir] = useState('');
  const [note, setNote] = useState<Notice>();
  const [picking, setPicking] = useState(false);
  /** Gespeicherte Kampf-Daten; `undefined`: noch nicht geladen */
  const [stored, setStored] = useState<{ hits: number; deaths: number }>();
  const [confirm, setConfirm] = useState(false);
  const [cleared, setCleared] = useState<Notice>();
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const load = () =>
      Promise.all([
        window.rc.autoServer().then(setAuto, () => undefined),
        window.rc.fights({ limit: 1 }).then(
          (f) => setStored(f.stored),
          () => undefined,
        ),
      ]);
    window.rc.autoServer().then(
      (a) => {
        setAuto(a);
        setDir(a.rustDir);
      },
      () => undefined,
    );
    void load();
    // der Stand (Ordner gefunden, Log vorhanden) ändert sich im Hintergrund
    return onChangedReload(load);
  }, []);
  useEffect(() => {
    if (props.focus > 0) panel.current?.scrollIntoView({ block: 'start' });
  }, [props.focus]);
  const fail = (e: unknown) => setNote({ ok: false, text: e instanceof Error ? e.message : String(e) });
  const apply = (patch: { enabled?: boolean; detect?: boolean; fights?: boolean; rustDir?: string }, done?: string) => {
    setNote(undefined);
    window.rc.setAutoServer(patch).then((r) => {
      if (!r.ok) return setNote({ ok: false, text: r.text });
      setAuto(r.state);
      setDir(r.state.rustDir);
      if (done) setNote({ ok: true, text: done });
    }, fail);
  };
  const pick = () => {
    setNote(undefined);
    setPicking(true);
    window.rc
      .pickRustDir()
      .then((r) => {
        if (r.ok) {
          setAuto(r.state);
          setDir(r.state.rustDir);
          setNote({ ok: true, text: r.text });
        } else if (!r.cancelled) setNote({ ok: false, text: r.text });
      }, fail)
      .finally(() => setPicking(false));
  };
  const clear = () => {
    setConfirm(false);
    window.rc.clearFights().then(
      (r) => {
        setCleared({ ok: r.ok, text: r.text ?? 'Kampf-Daten gelöscht.' });
        if (r.ok) setStored({ hits: 0, deaths: 0 });
      },
      (e: unknown) => setCleared({ ok: false, text: e instanceof Error ? e.message : String(e) }),
    );
  };
  const has = !!stored && stored.hits + stored.deaths > 0;
  return (
    <div className={`panel${props.focus > 0 ? ' focused' : ''}`} data-testid="rustclient" ref={panel}>
      <h2>Rust-Client auf diesem PC</h2>
      {!auto ? (
        <div className="skelcol" data-testid="skeleton">
          <Skel w="lg" />
          <Skel w="md" />
        </div>
      ) : (
        <>
          <div className="swlist">
            <Switch
              name="autoServer"
              label="Log des Rust-Clients lesen"
              hint="Hauptschalter. Aus: Die App fasst keine Datei des Spiels an. An: Die App folgt output_log.txt im Rust-Ordner, nur für die Zwecke darunter. Sie liest nur, gibt nichts ins Spiel ein und sendet nichts davon weiter."
              on={auto.enabled}
              onChange={(on) => apply({ enabled: on })}
            />
            <div className={`sw sub${auto.enabled ? '' : ' dim'}`}>
              <div>
                Aktiven Server automatisch erkennen
                <div className="m">
                  Liest aus dem Log, auf welchen Server das Spiel gerade verbindet, und dazu menu_data.json (Namen
                  deiner gespeicherten Server). Davon speichert die App nichts.
                </div>
              </div>
              <button
                type="button"
                role="switch"
                className={`toggle${auto.detect ? ' on' : ''}`}
                aria-checked={auto.detect}
                aria-label="Aktiven Server automatisch erkennen"
                data-testid="setting-autoDetect"
                onClick={() => apply({ detect: !auto.detect })}
              />
            </div>
            <div className={`sw sub${auto.enabled ? '' : ' dim'}`}>
              <div>
                Kämpfe auswerten
                <div className="m">
                  Liest aus dem Log deine Tode (mit Name und SteamID des Spielers, der dich getötet hat) und, wenn du im
                  Spiel combatlog eingibst, Treffer und Schaden. Das speichert die App in ihrer Datenbank auf diesem PC,
                  für die Ansicht „Kämpfe“; nichts davon verlässt den PC.
                </div>
              </div>
              <button
                type="button"
                role="switch"
                className={`toggle${auto.fights ? ' on' : ''}`}
                aria-checked={auto.fights}
                aria-label="Kämpfe auswerten"
                data-testid="setting-fights"
                onClick={() => apply({ fights: !auto.fights })}
              />
            </div>
          </div>
          {auto.status !== 'off' ? (
            <div className={`m ${auto.status === 'ok' ? 'ok' : 'warn'}`} role="status" data-testid="auto-status">
              {AUTO_STATUS[auto.status]}
            </div>
          ) : auto.enabled ? (
            <div className="m warn" role="status" data-testid="auto-status">
              Beide Zwecke sind aus: Die App liest das Log nicht.
            </div>
          ) : null}
          <form
            className="tform"
            onSubmit={(e) => {
              e.preventDefault();
              apply({ rustDir: dir }, dir.trim() ? 'Rust-Ordner übernommen.' : 'Die App sucht den Rust-Ordner selbst.');
            }}
          >
            <input
              className="input"
              type="text"
              value={dir}
              maxLength={400}
              spellCheck={false}
              placeholder={auto.found && !auto.rustDir ? auto.found : 'Rust-Ordner: wird über Steam gesucht'}
              aria-label="Ordner des Rust-Clients"
              data-testid="rust-dir"
              onChange={(e) => setDir(e.target.value)}
            />
            <button type="submit" className="btn sm" disabled={dir === auto.rustDir} data-testid="rust-dir-save">
              Übernehmen
            </button>
            <button type="button" className="btn sm" disabled={picking} data-testid="rust-dir-pick" onClick={pick}>
              Ordner wählen …
            </button>
          </form>
          <div className="m">
            Nur nötig, wenn die App den Ordner nicht findet, z. B. …\steamapps\common\Rust. Leer lassen: suchen.
          </div>
          {note ? (
            <div className={`m ${note.ok ? 'ok' : 'warn'}`} role="status" data-testid="rust-dir-note">
              {note.text}
            </div>
          ) : null}
          <div className="kv wide top-gap">
            <span>Kampf-Daten</span>
            <span data-testid="fights-stored">
              {!stored
                ? '…'
                : has
                  ? `${stored.deaths} Tode und ${stored.hits} Treffer gespeichert (höchstens 90 Tage)`
                  : 'keine gespeichert'}
            </span>
          </div>
          {has ? (
            <div className="acts">
              {confirm ? (
                <>
                  <button type="button" className="btn danger" data-testid="fights-clear-confirm" onClick={clear}>
                    Wirklich löschen
                  </button>
                  <button type="button" className="btn" onClick={() => setConfirm(false)}>
                    Abbrechen
                  </button>
                </>
              ) : (
                <button type="button" className="btn" data-testid="fights-clear" onClick={() => setConfirm(true)}>
                  Kampf-Daten löschen
                </button>
              )}
            </div>
          ) : null}
          {cleared ? (
            <div className={`m ${cleared.ok ? 'ok' : 'warn'}`} role="status" data-testid="fights-clear-note">
              {cleared.text}
            </div>
          ) : null}
          <div className="m">
            Ausschalten beendet das Lesen; schon gespeicherte Kampf-Daten bleiben, bis du sie hier löschst. Löschen
            betrifft alle Server.
          </div>
        </>
      )}
    </div>
  );
}

/**
 * Eigene Rust+-Kopplung der App (RCP-0029): Steam-Name, Gültigkeit, Erneuern, Entfernen. Auch im Assistenten
 * (RCP-0058); `compact` lässt dort „Entfernen“ weg.
 */
export function RustAccount(props: { state: AppState | undefined; actions: Actions; compact?: boolean }) {
  const { state, actions } = props;
  const account = state?.account;
  const linking = state?.linking ?? false;
  const [confirm, setConfirm] = useState(false);
  return (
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
            <button
              type="button"
              className="btn pri"
              onClick={actions.link}
              disabled={linking}
              data-testid="account-link"
            >
              {linking ? 'Anmeldung läuft …' : 'Erneuern'}
            </button>
            {props.compact ? null : confirm ? (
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
                <span className="k" data-testid="unlink-codes-hint">
                  Gespeicherte Türcodes der Basen werden dabei gelöscht. Geteilte Basen und Codes am Companion-Server
                  bleiben dort; löschen lassen sie sich unter „Companion-Server“.
                </span>
              </>
            ) : (
              <button type="button" className="btn" data-testid="unlink" onClick={() => setConfirm(true)}>
                Entfernen
              </button>
            )}
          </div>
          {props.compact ? null : (
            <div className="m" data-testid="unlink-note">
              Entfernen löscht Token, Zugangsdaten und Türcodes von diesem PC, meldet den Push-Empfang bei Facepunch ab
              und beendet die Anmeldung bei Steam in den Anmeldefenstern. Server, Geräte, Protokoll, Statistik, Marker,
              Basen, Kameralisten und der Battlemetrics-Token bleiben auf diesem PC. Auch ein hinterlegter
              Steam-Schlüssel und ein hinterlegter Companion-Server (Adresse, Geräte-Token, Anmeldung per Steam)
              bleiben, er bekommt dann aber keine Team-Meldung mehr; ebenso bleiben die Kampf-Daten aus dem Log des
              Rust-Clients (Tode mit Name und SteamID der Gegner, Treffer); die löschst du unten unter „Rust-Client auf
              diesem PC“.
            </div>
          )}
          {props.compact ? null : <ServerLinkOffer />}
        </>
      ) : (
        <>
          <div className="k">Kein Account gekoppelt.</div>
          <div className="acts">
            <button
              type="button"
              className="btn pri"
              onClick={actions.link}
              disabled={linking}
              data-testid="account-link"
            >
              {linking ? 'Anmeldung läuft …' : 'Mit Steam anmelden'}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/** Suche nach einer neuen Version und der Hinweis darauf (RCP-0038) */
function Update(props: { update: UpdateState | undefined; reload: () => void }) {
  const { update, reload } = props;
  if (!update) return null;
  const done = () => reload();
  return (
    <>
      {update.available ? (
        <div className="upd" role="status" data-testid="update-hint">
          <span>
            <b>Version {update.available.version} ist verfügbar.</b> Die App aktualisiert sich nicht selbst.
          </span>
          <button
            type="button"
            className="btn sm"
            data-testid="update-open"
            onClick={() => void window.rc.openRelease().catch(() => undefined)}
          >
            Release-Seite öffnen
          </button>
          <button
            type="button"
            className="link"
            data-testid="update-dismiss"
            onClick={() => void window.rc.dismissUpdate().then(done, done)}
          >
            Für diese Version nicht mehr anzeigen
          </button>
        </div>
      ) : null}
      <div className="swlist">
        <Switch
          name="updateCheck"
          label="Nach neuer Version suchen"
          hint="Höchstens einmal am Tag eine anonyme Anfrage an GitHub (ohne Konto, ohne Daten von dir). Es wird nichts heruntergeladen oder installiert."
          on={update.enabled}
          onChange={(on) => void window.rc.setUpdateCheck(on).then(done, done)}
        />
      </div>
    </>
  );
}

export function SettingsView(props: {
  state: AppState | undefined;
  info: AppInfo | undefined;
  update: UpdateState | undefined;
  reloadUpdate: () => void;
  notice: Notice | undefined;
  actions: Actions;
  /** Zählt Sprünge aus dem Tracker zum Abschnitt „Steam“; 0 oder ohne Angabe: kein Sprung */
  steamFocus?: number;
  /** Zählt Sprünge aus „Kämpfe“ zum Abschnitt „Rust-Client auf diesem PC“ (RCP-0048) */
  clientFocus?: number;
  /** „Einrichtung erneut durchgehen“ (RCP-0058): öffnet den Assistenten, ohne etwas zurückzusetzen */
  startOnboarding?: () => void;
}) {
  const { state, info, notice, actions } = props;
  return (
    <section data-testid="view-settings">
      <div className="head">
        <div>
          <h1>Einstellungen</h1>
          <div className="sub">Gelten für diesen PC. Die Daten liegen im Ordner neben der App.</div>
        </div>
        {props.startOnboarding ? (
          <button type="button" className="btn" onClick={props.startOnboarding} data-testid="onboarding-restart">
            <IconRoute size={16} stroke={1.75} aria-hidden="true" />
            Einrichtung erneut durchgehen
          </button>
        ) : null}
      </div>
      <Notice notice={notice} />
      <div className="stack">
        <RustAccount state={state} actions={actions} />
        <Notifications fake={info?.fake ?? false} />
        <Battlemetrics />
        <Companion />
        <ServerSetup />
        <Steam focus={props.steamFocus ?? 0} />
        <RustClient focus={props.clientFocus ?? 0} />
        <div className="panel" data-testid="about">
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
          <Update update={props.update} reload={props.reloadUpdate} />
        </div>
      </div>
    </section>
  );
}
