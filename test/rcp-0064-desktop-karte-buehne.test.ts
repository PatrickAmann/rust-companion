// RCP-0064: Karte als Bühne der Desktop-App, geprüft am Quelltext.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '..');
const read = (file: string) => readFileSync(path.join(root, 'apps/desktop/src', file), 'utf8');

describe('RCP-0064 Karte als Bühne', () => {
  const app = read('renderer/App.tsx');
  const useMap = read('renderer/map/useMap.ts');
  const css = read('renderer/styles.css');

  it('[AK C] das Bild hinter den Ansichten fragt nichts ab: es kommt aus dem gemerkten Bild der Karte', () => {
    const hook = useMap.slice(
      useMap.indexOf('export function useStageImage'),
      useMap.indexOf('export interface MapHandle'),
    );
    expect(hook).not.toContain('window.rc');
    // der Rahmen selbst liest die Karte nicht
    expect(app).not.toMatch(/window\.rc\.(map|mapImage)\(/);
    // in der Kartenansicht gibt es das Bild nicht (die Karte zeichnet sich selbst)
    expect(app).toContain("useStageImage(view === 'map' ? undefined : shown?.relayId)");
  });

  it('[AK C] nach einem neuen Bild gilt es erst wieder, wenn der Server dazu bekannt ist', () => {
    const load = useMap.slice(useMap.indexOf('cached = { id, url };'));
    expect(load.slice(0, 80)).toContain('cachedFor = undefined;');
  });

  it('[AK B] ein Server öffnet mit seiner Karte', () => {
    const open = app.slice(app.indexOf('openServer: (id) => {'), app.indexOf('const active ='));
    expect(open).toContain("setView('map');");
    expect(open).not.toContain("setView('overview')");
  });

  it('[Festlegung 2] die Breite der schwebenden Felder steht in Stylesheet und Kartenansicht gleich', () => {
    expect(read('renderer/views/MapView.tsx')).toContain('const STAGE_PAD = 294;');
    const stage = css.slice(css.indexOf('Karte als Bühne (RCP-0064)'));
    expect(stage).toMatch(/\.mapview \.mapleft,\s*\.mapview \.mapside \{[^}]*width: 280px;/);
    expect(stage).toMatch(/\.mapview \.mapleft \{\s*left: 14px;/);
    expect(stage).toMatch(/\.mapview \.mapside \{\s*right: 14px;/);
    expect(stage).toMatch(/\.mapview \.maptools \{[^}]*left: 304px;/);
  });
});
