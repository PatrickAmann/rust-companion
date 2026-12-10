import path from 'node:path';

export interface PathInput {
  /** `app.isPackaged` */
  packaged: boolean;
  /** `app.getPath('exe')` */
  exePath: string;
  /** Paketordner im Entwicklungsmodus (`app.getAppPath()`) */
  appPath: string;
  env: Record<string, string | undefined>;
}

/**
 * Datenordner der App (portabel): `RC_DESKTOP_DATA`, sonst gepackt `data` neben der Exe,
 * im Entwicklungsmodus `.data` im Paketordner.
 */
export function dataDir(input: PathInput): string {
  const override = input.env.RC_DESKTOP_DATA?.trim();
  if (override) return path.resolve(override);
  if (input.packaged) return path.join(path.dirname(input.exePath), 'data');
  return path.join(input.appPath, '.data');
}

/** Dateien und Unterordner im Datenordner */
export function dataPaths(dir: string): {
  db: string;
  log: string;
  profile: string;
  maps: string;
  cameras: string;
  cameraRecordings: string;
} {
  return {
    db: path.join(dir, 'rust-companion.sqlite'),
    log: path.join(dir, 'rust-companion.log'),
    profile: path.join(dir, 'electron'),
    // Kartenbilder aus Rust+ (je Server eines)
    maps: path.join(dir, 'maps'),
    // letztes Vorschaubild je Kamera (RCP-0036)
    cameras: path.join(dir, 'cameras'),
    // nur Entwicklung: mitgeschriebene Kamera-Broadcasts (`RC_DESKTOP_CAMERA_RECORD=1`)
    cameraRecordings: path.join(dir, 'camera-recordings'),
  };
}
