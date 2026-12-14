// RCP-0047: Steam-Profilname über die Steam Web API mit eigenem Schlüssel. RCP-0061: Schlüssel, Abruf
// (`steamweb.ts`, `steamkey.ts`), Reihenfolge im Tracker, Brücke und Probe-Fakes der App sind entfallen; hier bleibt
// das Erkennen von Adressen `…/id/<Name>` (`parseVanity`), die die App an den Companion-Server gibt. Kein Netz.
import { describe, expect, it } from 'vitest';
import { parseVanity } from '../apps/desktop/src/main/trackerinput.js';

const STEAM_A = '76561190000000201';

describe('RCP-0047 Eingabe', () => {
  it('[AK Eingabe] Adresse …/id/<Name> erkennen; Name nur in erwarteter Form', () => {
    expect(parseVanity('https://steamcommunity.com/id/irgendwer')).toEqual({ name: 'irgendwer' });
    expect(parseVanity('steamcommunity.com/id/Irgend_wer-1/')).toEqual({ name: 'Irgend_wer-1' });
    expect(parseVanity('  http://www.steamcommunity.com/ID/abc/?l=german#x ')).toEqual({ name: 'abc' });
    for (const bad of ['a', 'x'.repeat(33), 'mit%20leer', 'a/b', 'ä-name', '']) {
      expect(parseVanity(`https://steamcommunity.com/id/${bad}`), bad).toEqual({ name: null });
    }
    for (const other of [
      'irgendwer',
      `https://steamcommunity.com/profiles/${STEAM_A}`,
      'https://steamcommunity.com.evil.example/id/irgendwer',
      'https://example.org/id/irgendwer',
      'https://steamcommunity.com/groups/x',
    ]) {
      expect(parseVanity(other), other).toBeNull();
    }
  });
});
