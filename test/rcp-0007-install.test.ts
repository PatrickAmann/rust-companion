import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const installSh = resolve('deploy/install.sh');
const template = readFileSync(resolve('deploy/rust-companion@.service'), 'utf8');

let work: string;
let root: string;
let fakeNode: string;
let fakeSystemctl: string;
let running: string;
let calls: string;

function script(path: string, body: string): string {
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

/** Baut einen kleinen Tarball `rust-companion-<version>-linux-x64.tar.gz` samt `.sha256` in `dir`. */
function buildTarball(dir: string, version: string, nodeMajor = '22'): string {
  const name = `rust-companion-${version}`;
  const pkg = join(dir, 'src', name);
  mkdirSync(join(pkg, 'dist'), { recursive: true });
  mkdirSync(join(pkg, 'deploy'), { recursive: true });
  writeFileSync(join(pkg, 'VERSION'), `${version}\n`);
  writeFileSync(join(pkg, 'NODE_MAJOR'), `${nodeMajor}\n`);
  writeFileSync(join(pkg, 'dist', 'main.js'), `// ${version}\n`);
  writeFileSync(join(pkg, 'deploy', 'rust-companion@.service'), template);
  writeFileSync(join(pkg, `only-${version}.txt`), 'x');
  const file = join(dir, `${name}-linux-x64.tar.gz`);
  execFileSync('tar', ['-czf', file, '-C', join(dir, 'src'), name]);
  writeFileSync(`${file}.sha256`, `${sha256(file)}  ${name}-linux-x64.tar.gz\n`);
  return file;
}

function sha256(file: string): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

type Result = { code: number; stdout: string; stderr: string };

function install(args: string[], env: Record<string, string> = {}): Promise<Result> {
  return new Promise((done) => {
    execFile(
      'bash',
      [installSh, ...args],
      {
        env: {
          PATH: process.env.PATH,
          RC_INSTALL_ROOT: root,
          RC_SYSTEMCTL: fakeSystemctl,
          RC_NODE: fakeNode,
          ...env,
        },
      },
      (err, stdout, stderr) => {
        const code = err ? (typeof err.code === 'number' ? err.code : -1) : 0;
        done({ code, stdout, stderr });
      },
    );
  });
}

const app = () => join(root, 'opt/rust-companion');

beforeAll(() => {
  // /dev/shm: the installer rejects Node under /tmp, /var/tmp and /home
  work = mkdtempSync('/dev/shm/rcp-0007-');
});
afterAll(() => rmSync(work, { recursive: true, force: true }));

beforeEach(() => {
  const dir = mkdtempSync(join(work, 'case-'));
  root = join(dir, 'root');
  mkdirSync(root);
  running = join(dir, 'running');
  calls = join(dir, 'calls');
  writeFileSync(running, '');
  writeFileSync(calls, '');
  fakeNode = script(join(dir, 'node'), 'echo 22.5.0');
  fakeSystemctl = script(
    join(dir, 'systemctl'),
    `echo "$*" >> '${calls}'
if [ "$1" = list-units ]; then
  case "$*" in *--state=running*) grep ' running ' '${running}' ;; *) cat '${running}' ;; esac
fi
[ "$1" = restart ] && [ -f '${running}.failing' ] && grep -q "$2" '${running}.failing' && exit 1
exit 0`,
  );
});

describe('deploy/install.sh mit lokalem Tarball', () => {
  it('erstinstallation: Programm, Unit mit Node-Pfad, Verzeichnisse mit 0700', async () => {
    const tarball = buildTarball(join(work, `t-${Date.now()}`), '1.0.0');
    const r = await install([tarball]);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toContain('1.0.0');
    expect(readFileSync(join(app(), 'dist/main.js'), 'utf8')).toBe('// 1.0.0\n');
    const unit = readFileSync(join(root, 'etc/systemd/system/rust-companion@.service'), 'utf8');
    expect(unit).toContain(`ExecStart=${fakeNode} /opt/rust-companion/dist/main.js\n`);
    expect(unit).not.toContain('@NODE@');
    expect(statSync(join(root, 'etc/rust-companion')).mode & 0o777).toBe(0o700);
    expect(statSync(join(root, 'var/lib/rust-companion')).mode & 0o777).toBe(0o700);
    expect(readFileSync(calls, 'utf8')).toContain('daemon-reload');
  });

  it('update ersetzt das Programm vollständig, lässt env-Datei und Daten unverändert', async () => {
    const dir = join(work, `u-${Date.now()}`);
    const v1 = buildTarball(join(dir, 'a'), '1.0.0');
    const v2 = buildTarball(join(dir, 'b'), '1.1.0');
    expect((await install([v1])).code).toBe(0);
    writeFileSync(join(root, 'etc/rust-companion/test.env'), 'RC_BOT_CODE=geheim\n');
    mkdirSync(join(root, 'var/lib/rust-companion/test'));
    writeFileSync(join(root, 'var/lib/rust-companion/test/bot.key'), 'schluessel');

    const r = await install([v2]);
    expect(r.code, r.stderr).toBe(0);
    expect(readFileSync(join(app(), 'VERSION'), 'utf8')).toBe('1.1.0\n');
    expect(existsSync(join(app(), 'only-1.0.0.txt'))).toBe(false);
    expect(existsSync(join(app(), 'only-1.1.0.txt'))).toBe(true);
    expect(readFileSync(join(root, 'etc/rust-companion/test.env'), 'utf8')).toBe('RC_BOT_CODE=geheim\n');
    expect(readFileSync(join(root, 'var/lib/rust-companion/test/bot.key'), 'utf8')).toBe('schluessel');
  });

  it('startet nur laufende Instanzen neu und nennt sie', async () => {
    const tarball = buildTarball(join(work, `r-${Date.now()}`), '1.0.0');
    writeFileSync(
      running,
      'rust-companion@test.service loaded active running rust-companion test\n' +
        'rust-companion@old.service loaded inactive dead rust-companion old\n',
    );
    const r = await install([tarball]);
    expect(r.code, r.stderr).toBe(0);
    const log = readFileSync(calls, 'utf8');
    expect(log.match(/^restart .*$/gm)).toEqual(['restart rust-companion@test.service']);
    expect(r.stdout).toContain('test');

    writeFileSync(calls, '');
    writeFileSync(running, '');
    expect((await install([tarball])).code).toBe(0);
    expect(readFileSync(calls, 'utf8')).not.toContain('restart');
  });

  it('ein fehlgeschlagener Neustart bricht die übrigen nicht ab, Exit 1 nennt die Instanz', async () => {
    const tarball = buildTarball(join(work, `f-${Date.now()}`), '1.0.0');
    writeFileSync(
      running,
      'rust-companion@a.service loaded active running x\nrust-companion@b.service loaded active running x\n',
    );
    writeFileSync(`${running}.failing`, 'rust-companion@a.service');
    const r = await install([tarball]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('restart failed for: a');
    expect(readFileSync(calls, 'utf8')).toContain('restart rust-companion@b.service');
    expect(readFileSync(join(app(), 'VERSION'), 'utf8')).toBe('1.0.0\n');
  });

  it('weist auf ein Drop-in mit ExecStart hin, ohne es zu löschen', async () => {
    const tarball = buildTarball(join(work, `o-${Date.now()}`), '1.0.0');
    const dir = join(root, 'etc/systemd/system/rust-companion@test.service.d');
    mkdirSync(dir, { recursive: true });
    const conf = join(dir, 'override.conf');
    writeFileSync(conf, '[Service]\nExecStart=\nExecStart=/opt/piscord/current/bin/node x.js\n');
    const harmless = join(dir, 'env.conf');
    writeFileSync(harmless, '[Service]\nEnvironment=A=b\n');
    const r = await install([tarball]);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stderr).toContain(`${conf} overrides ExecStart; remove it to use ${fakeNode}`);
    expect(r.stderr).not.toContain(harmless);
    expect(existsSync(conf)).toBe(true);
  });

  it('lehnt Node-Pfade mit Sonderzeichen ab', async () => {
    const tarball = buildTarball(join(work, `q-${Date.now()}`), '1.0.0');
    const odd = script(join(work, `no de-${Date.now()}`), 'echo 22.5.0');
    const r = await install([tarball], { RC_NODE: odd });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('Node path must be absolute');
    expect(existsSync(app())).toBe(false);
  });

  it('lehnt Node unter /tmp ab (PrivateTmp), Installation bleibt', async () => {
    const dir = mkdtempSync('/tmp/rcp-0007-node-');
    try {
      const tmpNode = script(join(dir, 'node'), 'echo 22.5.0');
      const tarball = buildTarball(join(work, `tp-${Date.now()}`), '1.0.0');
      const r = await install([tarball], { RC_NODE: tmpNode });
      expect(r.code).toBe(1);
      expect(r.stderr).toContain('PrivateTmp');
      expect(existsSync(app())).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(!realpathSync(homedir()).startsWith('/home/'))(
    'lehnt Node unter /home ab (ProtectHome), Installation bleibt',
    async () => {
      const home = homedir();
      const dir = mkdtempSync(join(home, '.rcp-0007-'));
      try {
        const homeNode = script(join(dir, 'node'), 'echo 22.5.0');
        const v1 = buildTarball(join(work, `h1-${Date.now()}`), '1.0.0');
        expect((await install([v1])).code).toBe(0);
        const v2 = buildTarball(join(work, `h2-${Date.now()}`), '1.1.0');
        const r = await install([v2], { RC_NODE: homeNode });
        expect(r.code).toBe(1);
        expect(r.stderr).toContain('ProtectHome');
        expect(readFileSync(join(app(), 'VERSION'), 'utf8')).toBe('1.0.0\n');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it('hinterlässt nach einem Abbruch keine Reste', async () => {
    const dir = join(work, `z-${Date.now()}`);
    const v1 = buildTarball(join(dir, 'a'), '1.0.0');
    const v2 = buildTarball(join(dir, 'b'), '1.1.0');
    expect((await install([v1])).code).toBe(0);
    // daemon-reload fails after the swap: the new version stays, nothing else is left behind
    const failing = script(join(dir, 'systemctl'), 'exit 1');
    const r = await install([v2], { RC_SYSTEMCTL: failing });
    expect(r.code).toBe(1);
    expect(readdirSync(join(root, 'opt')).filter((n) => n !== '.rust-companion.lock')).toEqual(['rust-companion']);
    expect(existsSync(join(root, 'etc/systemd/system/rust-companion@.service.new'))).toBe(false);
  });

  it('stellt nach einem Kill mitten im Tausch die alte Version wieder her', async () => {
    const dir = join(work, `k-${Date.now()}`);
    const v2 = buildTarball(join(dir, 'b'), '1.1.0');
    writeFileSync(`${v2}.sha256`, `${'0'.repeat(64)}  x\n`);
    mkdirSync(join(root, 'opt/rust-companion.old'), { recursive: true });
    writeFileSync(join(root, 'opt/rust-companion.old/VERSION'), '1.0.0\n');
    mkdirSync(join(root, 'opt/rust-companion.new'));
    const r = await install([v2]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('SHA-256');
    expect(readFileSync(join(app(), 'VERSION'), 'utf8')).toBe('1.0.0\n');
    expect(readdirSync(join(root, 'opt')).filter((n) => n !== '.rust-companion.lock')).toEqual(['rust-companion']);
  });

  it('legt den Temp-Ordner nicht unter TMPDIR an', async () => {
    const tarball = buildTarball(join(work, `td-${Date.now()}`), '1.0.0');
    const r = await install([tarball], { TMPDIR: join(work, 'gibt-es-nicht') });
    expect(r.code, r.stderr).toBe(0);
  });

  it('entfernt einen liegengebliebenen Temp-Ordner', async () => {
    const tarball = buildTarball(join(work, `lo-${Date.now()}`), '1.0.0');
    mkdirSync(join(root, 'opt/.rust-companion.AbC123'), { recursive: true });
    writeFileSync(join(root, 'opt/.rust-companion.AbC123/x'), 'x');
    const r = await install([tarball]);
    expect(r.code, r.stderr).toBe(0);
    expect(existsSync(join(root, 'opt/.rust-companion.AbC123'))).toBe(false);
  });

  it.skipIf(!existsSync('/usr/bin/flock'))('ein gehaltener Lock führt zu Exit 1, ohne etwas zu löschen', async () => {
    const tarball = buildTarball(join(work, `lk-${Date.now()}`), '1.0.0');
    mkdirSync(join(root, 'opt/rust-companion.new'), { recursive: true });
    const holder = execFile('flock', ['-n', join(root, 'opt/.rust-companion.lock'), 'sleep', '30']);
    try {
      await new Promise((ok) => setTimeout(ok, 300));
      const r = await install([tarball]);
      expect(r.code).toBe(1);
      expect(r.stderr).toContain('another install is running');
      expect(existsSync(join(root, 'opt/rust-companion.new'))).toBe(true);
    } finally {
      holder.kill();
    }
  });

  it('prüft eine daneben liegende .sha256: Abweichung bricht ab, Installation bleibt', async () => {
    const dir = join(work, `s-${Date.now()}`);
    const v1 = buildTarball(join(dir, 'a'), '1.0.0');
    const v2 = buildTarball(join(dir, 'b'), '1.1.0');
    expect((await install([v1])).code).toBe(0);
    writeFileSync(`${v2}.sha256`, `${'0'.repeat(64)}  x\n`);
    writeFileSync(calls, '');
    const r = await install([v2]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('SHA-256');
    expect(readFileSync(join(app(), 'VERSION'), 'utf8')).toBe('1.0.0\n');
    expect(readFileSync(calls, 'utf8')).toBe('');
  });

  it('falsche Node-Hauptversion bricht mit Verweis auf die README ab, Installation bleibt', async () => {
    const dir = join(work, `n-${Date.now()}`);
    const v1 = buildTarball(join(dir, 'a'), '1.0.0');
    const v2 = buildTarball(join(dir, 'b'), '1.1.0', '24');
    expect((await install([v1])).code).toBe(0);
    const r = await install([v2]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('deploy/README.md');
    expect(readFileSync(join(app(), 'VERSION'), 'utf8')).toBe('1.0.0\n');
  });

  it('fehlendes Node bricht mit Verweis auf die README ab, ohne etwas anzulegen', async () => {
    const tarball = buildTarball(join(work, `m-${Date.now()}`), '1.0.0');
    const r = await install([tarball], { RC_NODE: join(root, 'gibt-es-nicht') });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('deploy/README.md');
    expect(existsSync(app())).toBe(false);
    expect(existsSync(join(root, 'etc'))).toBe(false);
  });

  it('falsche Aufrufe enden mit Exit 2', async () => {
    expect((await install(['--version'])).code).toBe(2);
    expect((await install(['--unbekannt'])).code).toBe(2);
    expect((await install(['--version', '../x'])).code).toBe(2);
    expect((await install(['a.tar.gz', 'b.tar.gz'])).code).toBe(2);
  });

  it('fehlende Datei endet mit Exit 1', async () => {
    expect((await install([join(root, 'fehlt.tar.gz')])).code).toBe(1);
  });
});

describe('deploy/install.sh mit Download', () => {
  let server: Server;
  let base: string;
  let files: Map<string, Buffer>;

  beforeAll(async () => {
    files = new Map();
    server = createServer((req, res) => {
      const url = req.url ?? '';
      if (url === '/latest') {
        res.writeHead(302, { Location: '/tag/v1.2.0' }).end();
      } else if (url === '/tag/v1.2.0') {
        res.writeHead(200).end('release page');
      } else if (files.has(url)) {
        res.writeHead(200).end(files.get(url));
      } else {
        res.writeHead(404).end();
      }
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((ok) => server.close(() => ok())));

  function publish(version: string, opts: { badSha?: boolean } = {}): void {
    const file = buildTarball(join(work, `d-${version}-${Date.now()}`), version);
    const name = `rust-companion-${version}-linux-x64.tar.gz`;
    files.set(`/download/v${version}/${name}`, readFileSync(file));
    const sha = opts.badSha ? `${'f'.repeat(64)}  ${name}\n` : readFileSync(`${file}.sha256`);
    files.set(`/download/v${version}/${name}.sha256`, Buffer.from(sha));
  }

  it('ohne Argumente: neueste Version über /latest', async () => {
    publish('1.2.0');
    const r = await install([], { RC_RELEASE_URL: base });
    expect(r.code, r.stderr).toBe(0);
    expect(readFileSync(join(app(), 'VERSION'), 'utf8')).toBe('1.2.0\n');
  });

  it('--version lädt genau diese Version', async () => {
    publish('1.3.0');
    const r = await install(['--version', '1.3.0'], { RC_RELEASE_URL: base });
    expect(r.code, r.stderr).toBe(0);
    expect(readFileSync(join(app(), 'VERSION'), 'utf8')).toBe('1.3.0\n');
  });

  it('Prüfsummen-Abweichung beim Download bricht ab, Installation bleibt', async () => {
    publish('1.4.0', { badSha: true });
    const local = buildTarball(join(work, `p-${Date.now()}`), '1.0.0');
    expect((await install([local])).code).toBe(0);
    const r = await install(['--version', '1.4.0'], { RC_RELEASE_URL: base });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('SHA-256');
    expect(readFileSync(join(app(), 'VERSION'), 'utf8')).toBe('1.0.0\n');
  });

  it('fehlende .sha256 beim Download bricht ab: Installation bleibt, kein systemctl', async () => {
    const file = buildTarball(join(work, `ns-${Date.now()}`), '1.5.0');
    files.set('/download/v1.5.0/rust-companion-1.5.0-linux-x64.tar.gz', readFileSync(file));
    const local = buildTarball(join(work, `ns0-${Date.now()}`), '1.0.0');
    expect((await install([local])).code).toBe(0);
    writeFileSync(calls, '');
    const r = await install(['--version', '1.5.0'], { RC_RELEASE_URL: base });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('download failed');
    expect(readFileSync(join(app(), 'VERSION'), 'utf8')).toBe('1.0.0\n');
    expect(readFileSync(calls, 'utf8')).toBe('');
  });

  it('unbekannte Version (404) endet mit Exit 1', async () => {
    const r = await install(['--version', '9.9.9'], { RC_RELEASE_URL: base });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('download failed');
    expect(existsSync(app())).toBe(false);
  });
});
