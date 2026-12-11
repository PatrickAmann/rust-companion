import { useEffect, useRef, useState } from 'react';
import type { AppInfo, AppState, AutoServerState, NotifySettings, UpdateState } from '../../shared/api.js';
import { DATE, Notice, Skel, type Actions } from '../ui.js';
import { onChangedReload } from '../changed.js';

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

/** Battlemetrics-Token (RCP-0041): die Oberfläche erfährt nur, ob einer hinterlegt ist */
function Battlemetrics() {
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

/**
 * Eigener Steam-Web-API-Schlüssel (RCP-0047): freiwillig, nur für den Profilnamen zu einer SteamID und für Adressen
 * …/id/<Name> im Tracker. Die Oberfläche erfährt nur, ob einer hinterlegt ist. `focus` > 0: Sprung aus dem Tracker.
 */
function Steam(props: { focus: number }) {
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

/** Aktiven Server automatisch erkennen (RCP-0037) */
function RustClient() {
  const [auto, setAuto] = useState<AutoServerState>();
  const [dir, setDir] = useState('');
  const [note, setNote] = useState<Notice>();
  useEffect(() => {
    const load = () => window.rc.autoServer().then(setAuto, () => undefined);
    window.rc.autoServer().then(
      (a) => {
        setAuto(a);
        setDir(a.rustDir);
      },
      () => undefined,
    );
    // der Stand (Ordner gefunden, Log vorhanden) ändert sich im Hintergrund
    return onChangedReload(load);
  }, []);
  const fail = (e: unknown) => setNote({ ok: false, text: e instanceof Error ? e.message : String(e) });
  const apply = (patch: { enabled?: boolean; rustDir?: string }, done?: string) => {
    setNote(undefined);
    window.rc.setAutoServer(patch).then((r) => {
      if (!r.ok) return setNote({ ok: false, text: r.text });
      setAuto(r.state);
      setDir(r.state.rustDir);
      if (done) setNote({ ok: true, text: done });
    }, fail);
  };
  return (
    <div className="panel" data-testid="rustclient">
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
              label="Aktiven Server automatisch erkennen"
              hint="Die App liest dazu, und nur dazu, zwei Dateien des Rust-Clients: output_log.txt im Rust-Ordner (auf welchen Server das Spiel gerade verbindet) und menu_data.json (Namen deiner gespeicherten Server). Sie liest nur, speichert davon nichts und sendet nichts."
              on={auto.enabled}
              onChange={(on) => apply({ enabled: on })}
            />
          </div>
          {auto.enabled ? (
            <div className={`m ${auto.status === 'ok' ? 'ok' : 'warn'}`} role="status" data-testid="auto-status">
              {AUTO_STATUS[auto.status]}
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
          </form>
          <div className="m">
            Nur nötig, wenn die App den Ordner nicht findet, z. B. …\steamapps\common\Rust. Leer lassen: suchen.
          </div>
          {note ? (
            <div className={`m ${note.ok ? 'ok' : 'warn'}`} role="status" data-testid="rust-dir-note">
              {note.text}
            </div>
          ) : null}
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
                    <span className="k" data-testid="unlink-codes-hint">
                      Gespeicherte Türcodes der Basen werden dabei gelöscht.
                    </span>
                  </>
                ) : (
                  <button type="button" className="btn" data-testid="unlink" onClick={() => setConfirm(true)}>
                    Entfernen
                  </button>
                )}
              </div>
              <div className="m" data-testid="unlink-note">
                Entfernen löscht Token, Zugangsdaten und Türcodes von diesem PC und meldet den Push-Empfang bei
                Facepunch ab. Server, Geräte, Protokoll, Statistik, Marker, Basen, Kameralisten und der
                Battlemetrics-Token bleiben auf diesem PC. Auch ein hinterlegter Steam-Schlüssel bleibt.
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
        <Battlemetrics />
        <Steam focus={props.steamFocus ?? 0} />
        <RustClient />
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
