// Tausch der Programmdateien unter Windows (RCP-0062). Die laufende Exe kann sich nicht selbst ersetzen: nach der
// Prüfung startet die App ein Hilfsskript mit festem Inhalt (PowerShell) als eigenständigen Prozess (über einen kurzen
// Starter, siehe `swapStart`), wartet, bis es sich gemeldet hat, und beendet sich dann regulär. Das Skript
// wartet auf das Ende des Prozesses, entpackt, verschiebt die alten Programmdateien nach `update\alt`, setzt die neuen
// ein und startet die Exe; scheitert ein Schritt, stellt es den alten Stand wieder her und startet die alte Exe.
// Beim nächsten Start liest die App das Ergebnis (`outcome`) und räumt `update\` erst nach dem gelungenen Start auf.
import { spawn as nodeSpawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { mkdir, open, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { compareVersions, ownVersion, parseVersion } from './update.js';
import type { UpdateSwap } from './updater.js';

/** Ordner im Programmordner für Download, Skript, Merker und die alte Fassung */
export const UPDATE_DIR = 'update';
/** Ein Merker ohne Ergebnis gilt so lange als „Skript läuft vielleicht noch“ */
const PENDING_GRACE_MS = 10 * 60_000;

/**
 * Hilfsskript mit festem Inhalt. Argumente nur PID, Programmordner und Pfad des geprüften ZIP; es enthält keine
 * Zeichenkette aus dem Netz. Pfade nur über .NET (`[System.IO.…]`), nie über Cmdlets mit Platzhaltern, damit Ordner
 * mit `[`, `]`, `$`, `'` oder Leerzeichen literal bleiben. Reines ASCII (PowerShell 5.1 liest Dateien ohne BOM als ANSI).
 */
export const SWAP_SCRIPT = `# rust-companion: swap program files after a verified update (RCP-0062). Fixed content written by the app.
param(
  [Parameter(Mandatory = $true)][int]$ParentPid,
  [Parameter(Mandatory = $true)][string]$AppDir,
  [Parameter(Mandatory = $true)][string]$Zip
)
$ErrorActionPreference = 'Stop'
$UpdateDir = [System.IO.Path]::Combine($AppDir, 'update')
$Status = [System.IO.Path]::Combine($UpdateDir, 'status.txt')
# tells the app that this script really runs; only then does the app quit
try { [System.IO.File]::WriteAllText([System.IO.Path]::Combine($UpdateDir, 'started.txt'), 'started') } catch { }
$New = [System.IO.Path]::Combine($UpdateDir, 'new')
$Old = [System.IO.Path]::Combine($UpdateDir, 'alt')
$Exe = [System.IO.Path]::Combine($AppDir, 'rust-companion.exe')

function Write-Status([string]$Text) {
  try { [System.IO.File]::WriteAllText($Status, $Text) } catch { }
}

function Move-Entry([string]$From, [string]$To) {
  for ($i = 0; $i -lt 60; $i++) {
    try {
      if ([System.IO.Directory]::Exists($From)) { [System.IO.Directory]::Move($From, $To) }
      else { [System.IO.File]::Move($From, $To) }
      return
    } catch {
      Start-Sleep -Milliseconds 500
    }
  }
  throw 'move'
}

function Remove-Entry([string]$Target) {
  if ([System.IO.Directory]::Exists($Target)) { [System.IO.Directory]::Delete($Target, $true) }
  elseif ([System.IO.File]::Exists($Target)) { [System.IO.File]::Delete($Target) }
}

function Start-App {
  try {
    $info = New-Object System.Diagnostics.ProcessStartInfo
    $info.FileName = $Exe
    $info.WorkingDirectory = $AppDir
    $info.UseShellExecute = $true
    [void][System.Diagnostics.Process]::Start($info)
  } catch { }
}

# wait for the app to end (it quits on its own right after starting this script)
try {
  $parent = Get-Process -Id $ParentPid -ErrorAction Stop
  if (-not $parent.WaitForExit(120000)) {
    Write-Status 'failed:wait'
    exit 1
  }
} catch { }

$step = 'unzip'
$moved = New-Object System.Collections.ArrayList
$placed = New-Object System.Collections.ArrayList
try {
  if (-not [System.IO.File]::Exists($Zip)) { throw 'zip' }
  Remove-Entry $New
  Remove-Entry $Old
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [System.IO.Compression.ZipFile]::ExtractToDirectory($Zip, $New)
  $src = $New
  if (-not [System.IO.File]::Exists([System.IO.Path]::Combine($src, 'rust-companion.exe'))) {
    $dirs = [System.IO.Directory]::GetDirectories($New)
    $files = [System.IO.Directory]::GetFiles($New)
    if ($dirs.Count -eq 1 -and $files.Count -eq 0) { $src = $dirs[0] }
  }
  if (-not [System.IO.File]::Exists([System.IO.Path]::Combine($src, 'rust-companion.exe'))) { throw 'content' }
  foreach ($entry in [System.IO.Directory]::GetFileSystemEntries($src)) {
    $name = [System.IO.Path]::GetFileName($entry)
    if ($name -ieq 'data' -or $name -ieq 'update') { throw 'content' }
  }

  $step = 'old'
  [void][System.IO.Directory]::CreateDirectory($Old)
  foreach ($entry in [System.IO.Directory]::GetFileSystemEntries($AppDir)) {
    $name = [System.IO.Path]::GetFileName($entry)
    if ($name -ieq 'data' -or $name -ieq 'update') { continue }
    Move-Entry $entry ([System.IO.Path]::Combine($Old, $name))
    [void]$moved.Add($name)
  }

  $step = 'new'
  foreach ($entry in [System.IO.Directory]::GetFileSystemEntries($src)) {
    $name = [System.IO.Path]::GetFileName($entry)
    Move-Entry $entry ([System.IO.Path]::Combine($AppDir, $name))
    [void]$placed.Add($name)
  }
  Write-Status 'ok'
} catch {
  # restore the previous state: remove what was placed, move the old files back
  foreach ($name in $placed) {
    try { Remove-Entry ([System.IO.Path]::Combine($AppDir, $name)) } catch { }
  }
  foreach ($name in $moved) {
    try { Move-Entry ([System.IO.Path]::Combine($Old, $name)) ([System.IO.Path]::Combine($AppDir, $name)) } catch { }
  }
  Write-Status ('failed:' + $step)
}
Start-App
`;

/** Merker, den die App vor dem Start des Skripts schreibt (nur geprüfte Versionen) */
interface Pending {
  from: string;
  to: string;
  at: number;
}

function readPending(file: string): Pending | undefined {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    if (!parseVersion(raw.from) || !parseVersion(raw.to) || typeof raw.at !== 'number') return undefined;
    return { from: raw.from as string, to: raw.to as string, at: raw.at };
  } catch {
    return undefined;
  }
}

function readStatus(file: string): string | undefined {
  try {
    return readFileSync(file, 'utf8').trim().slice(0, 40);
  } catch {
    return undefined;
  }
}

/** Liegt `inner` in `outer` (oder ist es)? Unter Windows ohne Rücksicht auf Groß- und Kleinschreibung */
export function isInside(outer: string, inner: string, win = true): boolean {
  const norm = (p: string) => {
    const r = path.resolve(p);
    return win ? r.toLowerCase() : r;
  };
  const o = norm(outer);
  const i = norm(inner);
  return i === o || i.startsWith(o.endsWith(path.sep) ? o : o + path.sep);
}

export interface SwapSpawn {
  (
    command: string,
    args: string[],
    options: { detached: boolean; stdio: 'ignore'; windowsHide: boolean; cwd: string },
  ): { once(event: 'exit' | 'error', fn: (e?: unknown) => void): unknown; unref(): void };
}

/** Der Starter muss in dieser Zeit fertig sein … */
const STARTER_TIMEOUT_MS = 20_000;
/** … und das Hilfsskript sich danach in dieser Zeit gemeldet haben (`update\started.txt`) */
const STARTED_TIMEOUT_MS = 15_000;

/**
 * Aufruf, der das Hilfsskript als eigenständigen Prozess startet (RCP-0071). Zwei Wege gehen unter Windows nicht:
 * `detached: true` startet PowerShell ohne Konsole, und es beendet sich dann sofort, ohne das Skript auszuführen
 * (so ausgeliefert in 0.7.0 bis 0.7.2: die App schloss sich, getauscht wurde nichts). Ohne `detached` hängt das Kind
 * an Nodes Job-Objekt und endet mit der App. Deshalb ein kurzer Starter: PowerShell (nicht losgelöst, versteckt)
 * ruft `Start-Process`; der so gestartete Prozess hat ein eigenes, verstecktes Fenster und überlebt die App.
 * Pfade stehen als einfache PowerShell-Literale (`'` verdoppelt) und für die Befehlszeile des Skripts in
 * Anführungszeichen; ein Pfad mit `"`, Zeilenumbruch oder `\` am Ende lässt sich so nicht sicher übergeben: wirft.
 */
export function swapStart(
  powershell: string,
  script: string,
  pid: number,
  appDir: string,
  zip: string,
): { command: string; args: string[] } {
  const literal = (text: string) => `'${text.replace(/'/g, "''")}'`;
  const scriptArgs = [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-WindowStyle',
    'Hidden',
    '-File',
    script,
    '-ParentPid',
    String(pid),
    '-AppDir',
    appDir,
    '-Zip',
    zip,
  ];
  for (const a of [powershell, ...scriptArgs]) {
    if (/["\r\n\0]/.test(a) || a.endsWith('\\')) throw new Error('Pfad nicht übergebbar');
  }
  const list = scriptArgs.map((a) => literal(`"${a}"`)).join(',');
  return {
    command: powershell,
    args: [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      `Start-Process -FilePath ${literal(powershell)} -WindowStyle Hidden -ArgumentList ${list}`,
    ],
  };
}

/**
 * Echter Tausch unter Windows (nur gepackt). `exePath`: laufende Exe; `dataDir`: Datenordner der App (er muss
 * `<Programmordner>\\data` sein oder außerhalb des Programmordners liegen); `quit`: reguläres Beenden der App.
 */
export function windowsSwap(opts: {
  exePath: string;
  dataDir: string;
  version: string;
  pid: number;
  systemRoot: string | undefined;
  quit: () => void;
  now?: () => number;
  spawn?: SwapSpawn;
  /** Fristen für Starter und Meldung des Skripts (Tests) */
  starterTimeoutMs?: number;
  startedTimeoutMs?: number;
}): UpdateSwap {
  const now = opts.now ?? Date.now;
  const appDir = path.dirname(opts.exePath);
  const dir = path.join(appDir, UPDATE_DIR);
  const pendingFile = path.join(dir, 'pending.json');
  const statusFile = path.join(dir, 'status.txt');
  const startedFile = path.join(dir, 'started.txt');
  const spawn = opts.spawn ?? (nodeSpawn as unknown as SwapSpawn);
  const powershell = path.join(
    opts.systemRoot || 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  );

  return {
    supported: true,
    async prepare() {
      // Laufwerkswurzel: zu den Programmdateien gehört dann alles auf dem Laufwerk
      if (path.dirname(appDir) === appDir) return { ok: false, code: 'location' };
      const data = path.resolve(opts.dataDir);
      if (isInside(appDir, data) && data.toLowerCase() !== path.resolve(appDir, 'data').toLowerCase()) {
        return { ok: false, code: 'location' };
      }
      try {
        await mkdir(dir, { recursive: true });
        const probe = path.join(appDir, '.rc-update-probe');
        const fh = await open(probe, 'w');
        await fh.close();
        await rm(probe, { force: true });
        return { ok: true, dir };
      } catch {
        return { ok: false, code: 'not_writable' };
      }
    },
    async launch(zip, from, to) {
      const script = path.join(dir, 'swap.ps1');
      await writeFile(script, SWAP_SCRIPT, { encoding: 'ascii' });
      await rm(statusFile, { force: true });
      const pending: Pending = { from, to, at: now() };
      await writeFile(pendingFile, JSON.stringify(pending));
      await rm(startedFile, { force: true });
      try {
        const start = swapStart(powershell, script, opts.pid, appDir, zip);
        const child = spawn(start.command, start.args, {
          detached: false,
          stdio: 'ignore',
          windowsHide: true,
          cwd: dir,
        });
        // erst wenn der Starter fertig ist und das Skript sich gemeldet hat, beendet sich die App: sonst schlösse sie
        // sich, ohne dass etwas getauscht wird
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(
            () => reject(new Error('Starter antwortet nicht')),
            opts.starterTimeoutMs ?? STARTER_TIMEOUT_MS,
          );
          const done = (e?: Error) => {
            clearTimeout(timer);
            if (e) reject(e);
            else resolve();
          };
          child.once('exit', (code) => done(code === 0 ? undefined : new Error('Starter gescheitert')));
          child.once('error', (e) => done(e instanceof Error ? e : new Error('spawn')));
        });
        child.unref();
        const until = Date.now() + (opts.startedTimeoutMs ?? STARTED_TIMEOUT_MS);
        while (!existsSync(startedFile)) {
          if (Date.now() > until) throw new Error('Hilfsskript hat sich nicht gemeldet');
          await new Promise((r) => setTimeout(r, 100));
        }
      } catch (e) {
        // nicht gestartet: kein Merker, sonst meldete der nächste Start ein gescheitertes Update
        await rm(pendingFile, { force: true }).catch(() => undefined);
        throw e;
      }
      opts.quit();
    },
    outcome() {
      const pending = readPending(pendingFile);
      if (!pending) return undefined;
      const status = readStatus(statusFile);
      if (status === undefined) {
        // ohne Ergebnis: entweder läuft das Skript noch (dann nichts sagen) oder es ist nie gelaufen
        return now() - pending.at < PENDING_GRACE_MS ? undefined : { ok: false, to: pending.to };
      }
      const own = ownVersion(opts.version);
      const target = parseVersion(pending.to)!;
      return { ok: status === 'ok' && !!own && compareVersions(own, target) === 0, to: pending.to };
    },
    async cleanup() {
      let exists = false;
      try {
        exists = statSync(dir).isDirectory();
      } catch {
        exists = false;
      }
      if (!exists) return;
      const pending = readPending(pendingFile);
      // das Skript läuft womöglich noch (die App wurde während des Wartens erneut gestartet): nichts anfassen
      if (pending && readStatus(statusFile) === undefined && now() - pending.at < PENDING_GRACE_MS) return;
      // gescheitert und die alte Fassung nicht ganz zurückgeholt: `update\alt` bleibt für den Nutzer liegen
      const status = readStatus(statusFile);
      let keepOld = false;
      if (status !== undefined && status !== 'ok') {
        try {
          keepOld = readdirSync(path.join(dir, 'alt')).length > 0;
        } catch {
          keepOld = false;
        }
      }
      if (!keepOld) return void (await rm(dir, { recursive: true, force: true, maxRetries: 3 }));
      for (const name of readdirSync(dir)) {
        if (name !== 'alt') await rm(path.join(dir, name), { recursive: true, force: true, maxRetries: 3 });
      }
    },
  };
}
