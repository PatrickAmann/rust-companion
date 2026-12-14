// Eingabe im Feld „Spieler hinzufügen“ (RCP-0046): erkennt SteamID64, Steam-Profiladresse, Battlemetrics-ID,
// Battlemetrics-Adresse oder einen Namen. Adressen werden nur gelesen (die Ziffern darin), nie aufgerufen. Seit
// RCP-0061 geht das Ergebnis immer an den Companion-Server (`companion.ts`); die App fragt selbst weder Steam noch
// Battlemetrics.
import { parseBmPlayerRef } from '@rust-companion/core/battlemetrics/api.js';
import { printable } from '@rust-companion/core/rustplus/ports.js';

/** SteamID64 eines Spielers: 17 Ziffern, beginnt mit 7656119 */
export const STEAM_ID_RE = /^7656119\d{10}$/;
/** Battlemetrics-Spieler-ID, wie die App sie annimmt */
export const BM_ID_RE = /^\d{1,12}$/;
/**
 * Name einer Steam-Adresse …/id/<Name> (RCP-0047). Annahme, nicht belegt: Steam erlaubt Buchstaben, Ziffern, „_“ und
 * „-“; die App nimmt 2 bis 32 Zeichen an.
 */
export const VANITY_RE = /^[0-9A-Za-z_-]{2,32}$/;
export const NAME_MIN = 3;
export const NAME_MAX = 64;

export type TrackerInput =
  | { kind: 'steam'; steamId: string }
  | { kind: 'bm'; id: string }
  | { kind: 'name'; name: string }
  | { kind: 'bad'; text: string };

const NOT_STEAM =
  'Das ist keine SteamID64: Sie hat 17 Ziffern und beginnt mit 7656119 (steht im Steam-Profil und im Spiel in der Konsole).';
const VANITY =
  'Steam-Adressen mit eigenem Namen (…/id/<Name>) löst die App nicht auf. Bitte die 17-stellige SteamID64 eingeben; sie steht in der Adresse …/profiles/<ID> und in den Steam-Kontodetails.';

export function classifyInput(raw: string): TrackerInput {
  const text = printable(raw, 300);
  if (!text) return { kind: 'bad', text: 'Bitte eine SteamID, einen Namen oder eine Battlemetrics-ID eingeben.' };
  const bad = (t: string): TrackerInput => ({ kind: 'bad', text: t });
  const steam = /^(?:https?:\/\/)?(?:www\.)?steamcommunity\.com(?:\/(.*))?$/i.exec(text);
  if (steam) {
    const rest = steam[1] ?? '';
    const profile = /^profiles\/(\d+)\/?(?:[?#].*)?$/i.exec(rest);
    if (profile) return STEAM_ID_RE.test(profile[1]!) ? { kind: 'steam', steamId: profile[1]! } : bad(NOT_STEAM);
    if (/^id\//i.test(rest)) return bad(VANITY);
    return bad('Das ist keine Steam-Profiladresse der Form …/profiles/<SteamID64>.');
  }
  if (/^\d+$/.test(text)) {
    if (STEAM_ID_RE.test(text)) return { kind: 'steam', steamId: text };
    if (BM_ID_RE.test(text)) return { kind: 'bm', id: text };
    return bad(NOT_STEAM);
  }
  // ältere Schreibweisen der SteamID: nicht als Namen suchen
  if (/^STEAM_\d:\d:\d+$/i.test(text) || /^\[U:\d:\d+\]$/i.test(text)) return bad(NOT_STEAM);
  const bm = parseBmPlayerRef(text);
  if (bm) return BM_ID_RE.test(bm) ? { kind: 'bm', id: bm } : bad('Das ist keine Battlemetrics-Spieler-ID.');
  if (/^https?:\/\//i.test(text) || /^(?:www\.)?battlemetrics\.com\b/i.test(text)) {
    return bad(
      'Diese Adresse kennt die App nicht. Möglich sind …/profiles/<SteamID64> von Steam und …/players/<ID> von Battlemetrics.',
    );
  }
  const name = printable(text, NAME_MAX);
  if (name.length < NAME_MIN) return bad(`Für die Suche nach Namen bitte mindestens ${NAME_MIN} Zeichen eingeben.`);
  return { kind: 'name', name };
}

/**
 * Steam-Adresse mit eigenem Namen `steamcommunity.com/id/<Name>`: der Companion-Server löst sie mit seinem
 * Steam-Schlüssel auf (RCP-0053). `null`: keine solche Adresse; `name: null`: eine, aber der Name hat nicht die erwartete Form
 * (2 bis 32 Zeichen aus Buchstaben, Ziffern, „_“ und „-“) und geht deshalb in keine Anfrage.
 */
export function parseVanity(raw: string): { name: string | null } | null {
  const m = /^(?:https?:\/\/)?(?:www\.)?steamcommunity\.com\/id\/(.*)$/i.exec(printable(raw, 300));
  if (!m) return null;
  const name = /^([^/?#]*)\/?(?:[?#].*)?$/.exec(m[1]!)?.[1] ?? '';
  return { name: VANITY_RE.test(name) ? name : null };
}
