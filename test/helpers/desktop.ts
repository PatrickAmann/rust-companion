// Hilfen für den Rauchtest der Desktop-App: verstecktes Display (Xvfb), Start von Electron, Chrome DevTools Protocol.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');
export const desktopDir = path.join(root, 'apps/desktop');
const LOCAL_XVFB = path.join(homedir(), '.local/xvfb');
const SYSTEM_XVFB = ['/usr/bin/Xvfb', '/usr/local/bin/Xvfb'].find((p) => existsSync(p));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Pfad der installierten Electron-Binärdatei; `undefined`, wenn sie fehlt.
 * Liest `path.txt` selbst: `require('electron')` würde die Binärdatei (rund 110 MB) bei Bedarf herunterladen.
 */
export function electronBinary(): string | undefined {
  try {
    const pkg = createRequire(path.join(desktopDir, 'package.json')).resolve('electron/package.json');
    const bin = path.join(path.dirname(pkg), 'dist', readFileSync(path.join(path.dirname(pkg), 'path.txt'), 'utf8'));
    return existsSync(bin) ? bin : undefined;
  } catch {
    return undefined;
  }
}

/** Gibt es ein Xvfb (System oder das entpackte unter ~/.local/xvfb)? Ohne öffnet der Test kein Fenster. */
export function hasHiddenDisplay(): boolean {
  return !!SYSTEM_XVFB || existsSync(path.join(LOCAL_XVFB, 'bin2/xkbcomp'));
}

/** Startet Xvfb auf einem freien Display (`-displayfd`). */
export async function startHiddenDisplay(): Promise<{ display: string; stop: () => void }> {
  const args = ['-displayfd', '3', '-screen', '0', '1600x1000x24', '-nolisten', 'tcp'];
  let child: ChildProcess;
  if (SYSTEM_XVFB) child = spawn(SYSTEM_XVFB, args, { stdio: ['ignore', 'ignore', 'pipe', 'pipe'] });
  else {
    const x = LOCAL_XVFB;
    // eigenes /tmp/.X11-unix; Clients erreichen das Display über den abstrakten Socket
    const script = `mount -t tmpfs tmpfs /tmp/.X11-unix && mount --bind ${x}/bin2 /usr/bin && exec ${x}/usr/bin/Xvfb ${args.join(' ')} -xkbdir ${x}/usr/share/X11/xkb`;
    child = spawn('unshare', ['-rm', `${x}/bin2/sh`, '-c', script], {
      stdio: ['ignore', 'ignore', 'pipe', 'pipe'],
      env: { ...process.env, LD_LIBRARY_PATH: path.join(x, 'usr/lib/x86_64-linux-gnu') },
    });
  }
  const errors: string[] = [];
  child.stderr!.on('data', (d) => errors.push(String(d)));
  const display = await new Promise<string | null>((resolve) => {
    const t = setTimeout(() => resolve(null), 10_000);
    (child.stdio[3] as NodeJS.ReadableStream).on('data', (d) => {
      clearTimeout(t);
      resolve(`:${String(d).trim()}`);
    });
    child.once('exit', () => resolve(null));
  });
  if (!display) {
    child.kill();
    throw new Error(`Xvfb startet nicht\n${errors.join('').slice(-1500)}`);
  }
  return { display, stop: () => child.kill() };
}

export class Cdp {
  private id = 0;
  private pending = new Map<number, (r: { result?: unknown; error?: unknown }) => void>();
  constructor(private ws: WebSocket) {
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(String(ev.data)) as { id?: number; result?: unknown; error?: unknown };
      if (m.id && this.pending.has(m.id)) {
        this.pending.get(m.id)!(m);
        this.pending.delete(m.id);
      }
    });
  }
  private send(method: string, params: object = {}): Promise<{ result?: unknown; error?: unknown }> {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((r) => this.pending.set(id, r));
  }
  async eval<T = unknown>(expression: string): Promise<T> {
    const r = (await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })) as {
      result?: { result?: { value?: T }; exceptionDetails?: { text: string; exception?: { description?: string } } };
    };
    if (r.result?.exceptionDetails)
      throw new Error(r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text);
    return r.result?.result?.value as T;
  }
  async waitFor(expression: string, what: string, ms = 15_000): Promise<void> {
    const t0 = Date.now();
    while (!(await this.eval<boolean>(expression).catch(() => false))) {
      if (Date.now() - t0 > ms) throw new Error(`Zeitüberschreitung: ${what}`);
      await sleep(100);
    }
  }
  /** Mausereignis an einer Stelle des Fensterinhalts (echte Eingabe, nicht nur ein Ereignis im DOM) */
  async mouse(
    type: 'mousePressed' | 'mouseReleased' | 'mouseMoved' | 'mouseWheel',
    x: number,
    y: number,
    opts: { button?: 'left' | 'right' | 'none'; deltaY?: number; clickCount?: number } = {},
  ): Promise<void> {
    const button = opts.button ?? (type === 'mouseMoved' || type === 'mouseWheel' ? 'none' : 'left');
    await this.send('Input.dispatchMouseEvent', {
      type,
      x,
      y,
      button,
      buttons: type === 'mousePressed' || (type === 'mouseMoved' && opts.button === 'left') ? 1 : 0,
      clickCount: opts.clickCount ?? (type === 'mousePressed' || type === 'mouseReleased' ? 1 : 0),
      deltaX: 0,
      deltaY: opts.deltaY ?? 0,
    });
  }
  async click(x: number, y: number, button: 'left' | 'right' = 'left'): Promise<void> {
    await this.mouse('mouseMoved', x, y);
    await this.mouse('mousePressed', x, y, { button });
    await this.mouse('mouseReleased', x, y, { button });
  }
  /** Zieht mit gedrückter linker Taste von `from` nach `to` */
  async drag(from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
    await this.mouse('mouseMoved', from.x, from.y);
    await this.mouse('mousePressed', from.x, from.y);
    for (let i = 1; i <= 4; i++) {
      await this.mouse('mouseMoved', from.x + ((to.x - from.x) * i) / 4, from.y + ((to.y - from.y) * i) / 4, {
        button: 'left',
      });
    }
    await this.mouse('mouseReleased', to.x, to.y);
  }
  /** Drückt eine Taste (z. B. `Escape`) */
  async key(key: string, code: number): Promise<void> {
    const params = { key, code: key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code };
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', ...params });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...params });
  }
  /** PNG des Fensterinhalts */
  async screenshot(): Promise<Buffer> {
    const r = (await this.send('Page.captureScreenshot', { format: 'png' })) as { result?: { data?: string } };
    return Buffer.from(r.result?.data ?? '', 'base64');
  }
  /** Stellt die Oberfläche auf dunkel oder hell (`prefers-color-scheme`), für Bildschirmfotos */
  async dark(on: boolean): Promise<void> {
    await this.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value: on ? 'dark' : 'light' }],
    });
  }
  close(): void {
    this.ws.close();
  }
}

export interface Launched {
  cdp: Cdp;
  child: ChildProcess;
  output: () => string;
  /** Verbindet sich mit einem weiteren Fenster, dessen Adresse `urlPart` enthält (z. B. das Login-Fenster) */
  attach: (urlPart: string) => Promise<Cdp>;
  /** Beendet die App und wartet auf das Prozessende */
  stop: () => Promise<void>;
}

/** Startet die gebaute App (`apps/desktop/out`) mit eigenem Datenordner und verbindet sich mit ihrem Fenster. */
export async function launchDesktop(opts: {
  /** X-Display; unter Windows und macOS ohne Bedeutung */
  display?: string;
  /** Setzt `RC_DESKTOP_DATA`; ohne Angabe gilt der Ordner der App (gepackt: `data` neben der Exe) */
  dataDir?: string;
  /** Gepackte App (Exe) statt `apps/desktop/out` mit dem installierten Electron */
  packagedApp?: string;
  env?: Record<string, string>;
  /** Einrichtungs-Assistent (RCP-0058) von selbst zeigen lassen; sonst nie (die übrigen Tests starten ohne Kopplung) */
  onboarding?: boolean;
}): Promise<Launched> {
  const bin = opts.packagedApp ?? electronBinary();
  if (!bin) throw new Error('Electron ist nicht installiert');
  const env: Record<string, string | undefined> = {
    ...process.env,
    ELECTRON_OZONE_PLATFORM_HINT: 'x11',
  };
  delete env.RC_DESKTOP_FAKE;
  // nichts aus der Umgebung des Entwicklers: weder Dateien des Rust-Clients noch ein gestelltes Release
  delete env.RC_DESKTOP_RUST_DIR;
  delete env.RC_DESKTOP_RUST_MENU;
  delete env.RC_DESKTOP_FAKE_RELEASE;
  // ... und nichts, was Electron selbst umlenkt (ein Test setzt es gezielt über `opts.env`, RCP-0045)
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  Object.assign(env, opts.env);
  // Tests fragen nie bei GitHub nach einer neuen Version (RCP-0038); der Probe-Modus hat eine unechte Quelle
  env.RC_DESKTOP_NO_UPDATE_CHECK = '1';
  // ... und ohne Kopplung zeigt sich sonst der Einrichtungs-Assistent über der Ansicht (RCP-0058)
  if (opts.onboarding) delete env.RC_DESKTOP_NO_ONBOARDING;
  else env.RC_DESKTOP_NO_ONBOARDING = '1';
  if (opts.display) env.DISPLAY = opts.display;
  if (opts.dataDir) env.RC_DESKTOP_DATA = opts.dataDir;
  else delete env.RC_DESKTOP_DATA;
  delete env.WAYLAND_DISPLAY;
  const flags = ['--no-sandbox', '--disable-gpu', '--remote-debugging-port=0'];
  const child = spawn(bin, opts.packagedApp ? flags : [desktopDir, ...flags], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout!.on('data', (d) => (out += String(d)));
  child.stderr!.on('data', (d) => (out += String(d)));
  const exited = new Promise<void>((r) => child.once('exit', () => r()));
  const stop = async () => {
    if (child.exitCode === null) child.kill();
    await Promise.race([exited, sleep(5_000)]);
    if (child.exitCode === null) child.kill('SIGKILL');
  };
  try {
    const t0 = Date.now();
    let port: string | undefined;
    while (!port) {
      port = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(out)?.[1];
      if (port) break;
      if (child.exitCode !== null) throw new Error(`App beendet (${child.exitCode})\n${out.slice(-2000)}`);
      if (Date.now() - t0 > 20_000) throw new Error(`kein DevTools-Port\n${out.slice(-2000)}`);
      await sleep(100);
    }
    let target: string | undefined;
    while (!target) {
      const list = await fetch(`http://127.0.0.1:${port}/json/list`)
        .then((r) => r.json() as Promise<{ type: string; url: string; webSocketDebuggerUrl: string }[]>)
        .catch(() => []);
      // das Hauptfenster; die Minimap (RCP-0034) kann beim Start schon offen sein
      target = list.find((t) => t.type === 'page' && !t.url.includes('view=minimap'))?.webSocketDebuggerUrl;
      if (target) break;
      if (child.exitCode !== null) throw new Error(`App beendet (${child.exitCode})\n${out.slice(-2000)}`);
      if (Date.now() - t0 > 30_000) throw new Error(`kein Fenster\n${out.slice(-2000)}`);
      await sleep(200);
    }
    const open = async (url: string) => {
      const ws = new WebSocket(url);
      await new Promise<void>((resolve, reject) => {
        ws.addEventListener('open', () => resolve());
        ws.addEventListener('error', () => reject(new Error('CDP-Verbindung fehlgeschlagen')));
      });
      return new Cdp(ws);
    };
    const cdp = await open(target);
    const others: Cdp[] = [];
    const attach = async (urlPart: string) => {
      const t1 = Date.now();
      for (;;) {
        const list = await fetch(`http://127.0.0.1:${port}/json/list`)
          .then((r) => r.json() as Promise<{ type: string; url: string; webSocketDebuggerUrl: string }[]>)
          .catch(() => []);
        const found = list.find((t) => t.type === 'page' && t.url.includes(urlPart));
        if (found) {
          const other = await open(found.webSocketDebuggerUrl);
          others.push(other);
          return other;
        }
        if (Date.now() - t1 > 15_000) throw new Error(`kein Fenster mit ${urlPart}`);
        await sleep(100);
      }
    };
    return {
      cdp,
      child,
      output: () => out,
      attach,
      stop: async () => {
        for (const o of others) o.close();
        cdp.close();
        await stop();
      },
    };
  } catch (e) {
    await stop();
    throw e;
  }
}
