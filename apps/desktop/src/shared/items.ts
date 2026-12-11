// Namen der Gegenstände (RCP-0044). Rust+ nennt im Storage Monitor je Gegenstand nur `itemId` (int32) und Menge.
//
// Herkunft, Stand 2026-12-11 (Einzelheiten und Belege in docs/specs/RCP-0044-desktop-gegenstaende.md):
// - ID: Die `itemId` ist der Hash des Kurznamens (`shortname`), wie ihn `String.GetHashCode()` von Mono und dem
//   .NET Framework (64 Bit, ohne Zufall) rechnet. `itemHash` unten ist eine eigene Umsetzung dieser Rechnung;
//   beschrieben in microsoft/referencesource, `mscorlib/system/string.cs` (MIT, Commit 3b1eaf5). Gegen zwei
//   voneinander unabhängige Listen geprüft: 1300 von 1307 bzw. 1320 von 1329 Gegenständen passen; die Ausnahmen
//   (umbenannte Gegenstände) stehen nicht in dieser Tabelle.
// - Kurzname: Bezeichner aus dem Spiel (Tatsache, kein Text). Jeder Kurzname unten steht mit derselben ID in beiden
//   Prüflisten (Spielstand Build 25824447 vom 2026-10-10 und Stand 2026-11-05) und passt zum Hash.
// - Anzeigename: eigene deutsche Benennung für diese App, keine Übernahme der Texte aus dem Spiel oder aus einer
//   fremden Liste. Nichts hier ist aus einer fremden Datenbank kopiert; es liegt deshalb keine Lizenzdatei bei.
//
// Die Tabelle ist bewusst klein (Upkeep, Raid-Vorbereitung, Bauteile, gängige Waffen); alles andere bleibt „ID <nr>“.
// Neue Zeile: Kurzname gegen zwei Quellen prüfen, ID mit `itemHash` rechnen, Test `rcp-0044` laufen lassen.

/** `String.GetHashCode()` (Mono/.NET Framework, 64 Bit) über die UTF-16-Zeichen, als int32 */
export function itemHash(shortname: string): number {
  let h1 = 5381;
  let h2 = 5381;
  for (let i = 0; i < shortname.length; i += 2) {
    h1 = (((h1 << 5) + h1) ^ shortname.charCodeAt(i)) | 0;
    if (i + 1 < shortname.length) h2 = (((h2 << 5) + h2) ^ shortname.charCodeAt(i + 1)) | 0;
  }
  return (h1 + Math.imul(h2, 1566083941)) | 0;
}

/** `[itemId, Kurzname, Anzeigename]` */
export const ITEMS: readonly (readonly [id: number, shortname: string, name: string])[] = [
  // Ressourcen
  [-151838493, 'wood', 'Holz'],
  [-2099697608, 'stones', 'Steine'],
  [69511070, 'metal.fragments', 'Metallfragmente'],
  [317398316, 'metal.refined', 'Hochwertiges Metall'],
  [-4031221, 'metal.ore', 'Metallerz'],
  [-1982036270, 'hq.metal.ore', 'Hochwertiges Metallerz'],
  [-1581843485, 'sulfur', 'Schwefel'],
  [-1157596551, 'sulfur.ore', 'Schwefelerz'],
  [-1938052175, 'charcoal', 'Holzkohle'],
  [-265876753, 'gunpowder', 'Schießpulver'],
  [-592016202, 'explosives', 'Sprengstoff'],
  [-946369541, 'lowgradefuel', 'Treibstoff (Low Grade)'],
  [-321733511, 'crude.oil', 'Rohöl'],
  [1568388703, 'diesel_barrel', 'Diesel'],
  [-858312878, 'cloth', 'Stoff'],
  [1381010055, 'leather', 'Leder'],
  [-1018587433, 'fat.animal', 'Tierfett'],
  [1719978075, 'bone.fragments', 'Knochensplitter'],
  [-932201673, 'scrap', 'Schrott'],
  [-804769727, 'plantfiber', 'Pflanzenfasern'],
  [-930193596, 'fertilizer', 'Dünger'],
  [-1579932985, 'horsedung', 'Pferdemist'],
  [-1779183908, 'paper', 'Papier'],
  [609049394, 'battery.small', 'Kleine Batterie'],
  [634478325, 'cctv.camera', 'Überwachungskamera'],
  [1523195708, 'targeting.computer', 'Zielcomputer'],
  [996293980, 'skull.human', 'Menschenschädel'],
  [2048317869, 'skull.wolf', 'Wolfsschädel'],
  [-1779180711, 'water', 'Wasser'],
  [-277057363, 'water.salt', 'Salzwasser'],
  // Komponenten
  [479143914, 'gears', 'Zahnräder'],
  [95950017, 'metalpipe', 'Metallrohr'],
  [-1021495308, 'metalspring', 'Metallfeder'],
  [1882709339, 'metalblade', 'Metallklinge'],
  [-1994909036, 'sheetmetal', 'Blech'],
  [1199391518, 'roadsigns', 'Straßenschilder'],
  [1414245522, 'rope', 'Seil'],
  [1234880403, 'sewingkit', 'Nähset'],
  [2019042823, 'tarp', 'Plane'],
  [73681876, 'techparts', 'Elektroschrott (Tech Trash)'],
  [-1673693549, 'propanetank', 'Leere Propangasflasche'],
  [176787552, 'riflebody', 'Gewehrkörper'],
  [573926264, 'semibody', 'Halbautomatik-Körper'],
  [1230323789, 'smgbody', 'MP-Körper'],
  [-629028935, 'fuse', 'Sicherung'],
  [1401987718, 'ducttape', 'Klebeband'],
  [-1899491405, 'glue', 'Kleber'],
  [1553078977, 'bleach', 'Bleichmittel'],
  [642482233, 'sticks', 'Stöcke'],
  // Sprengmittel und Raketen
  [1248356124, 'explosive.timed', 'C4 (Zeitbombe)'],
  [-1878475007, 'explosive.satchel', 'Satchel (Sprengtasche)'],
  [1840822026, 'grenade.beancan', 'Bohnendosen-Granate'],
  [143803535, 'grenade.f1', 'F1-Granate'],
  [1556365900, 'grenade.molotov', 'Molotowcocktail'],
  [-936921910, 'grenade.flashbang', 'Blendgranate'],
  [1263920163, 'grenade.smoke', 'Rauchgranate'],
  [1975934948, 'surveycharge', 'Sondierladung'],
  [1397052267, 'supply.signal', 'Versorgungssignal'],
  [596469572, 'rf.detonator', 'Funksender (RF)'],
  [304481038, 'flare', 'Leuchtfackel'],
  [-742865266, 'ammo.rocket.basic', 'Rakete'],
  [-1841918730, 'ammo.rocket.hv', 'HV-Rakete'],
  [1638322904, 'ammo.rocket.fire', 'Brandrakete'],
  [-1843426638, 'ammo.rocket.mlrs', 'MLRS-Rakete'],
  [-384243979, 'ammo.rocket.sam', 'SAM-Munition'],
  [1296788329, 'ammo.rocket.seeker', 'Lenkrakete'],
  [343045591, 'aiming.module.mlrs', 'MLRS-Zielmodul'],
  [349762871, 'ammo.grenadelauncher.he', '40-mm-Sprenggranate'],
  [1055319033, 'ammo.grenadelauncher.buckshot', '40-mm-Schrotpatrone'],
  [915408809, 'ammo.grenadelauncher.smoke', '40-mm-Rauchgranate'],
  // Munition
  [-1211166256, 'ammo.rifle', '5,56-mm-Gewehrmunition'],
  [-1321651331, 'ammo.rifle.explosive', '5,56-mm-Explosivmunition'],
  [1712070256, 'ammo.rifle.hv', '5,56-mm-HV-Munition'],
  [605467368, 'ammo.rifle.incendiary', '5,56-mm-Brandmunition'],
  [785728077, 'ammo.pistol', 'Pistolenmunition'],
  [-1691396643, 'ammo.pistol.hv', 'Pistolen-HV-Munition'],
  [51984655, 'ammo.pistol.fire', 'Pistolen-Brandmunition'],
  [-1685290200, 'ammo.shotgun', 'Schrotpatrone (Kaliber 12)'],
  [-727717969, 'ammo.shotgun.slug', 'Flintenlaufgeschoss (Kaliber 12)'],
  [-1036635990, 'ammo.shotgun.fire', 'Brand-Schrotpatrone (Kaliber 12)'],
  [588596902, 'ammo.handmade.shell', 'Selbstgebaute Schrotpatrone'],
  [-2097376851, 'ammo.nailgun.nails', 'Nägel (Nagelpistole)'],
  [-1234735557, 'arrow.wooden', 'Holzpfeil'],
  [-1023065463, 'arrow.hv', 'HV-Pfeil'],
  [14241751, 'arrow.fire', 'Brandpfeil'],
  [215754713, 'arrow.bone', 'Knochenpfeil'],
  [-1800345240, 'speargun.spear', 'Harpunenspeer'],
  // Medizin
  [1079279582, 'syringe.medical', 'Medizinische Spritze'],
  [254522515, 'largemedkit', 'Großes Medkit'],
  [-2072273936, 'bandage', 'Verband'],
  [-1432674913, 'antiradpills', 'Strahlenschutztabletten'],
  // Waffen
  [1545779598, 'rifle.ak', 'Sturmgewehr (AK)'],
  [-1812555177, 'rifle.lr300', 'LR-300'],
  [1588298435, 'rifle.bolt', 'Repetiergewehr (Bolt)'],
  [-778367295, 'rifle.l96', 'L96'],
  [28201841, 'rifle.m39', 'M39'],
  [-904863145, 'rifle.semiauto', 'Halbautomatisches Gewehr'],
  [-348232115, 'rifle.sks', 'SKS'],
  [-2069578888, 'lmg.m249', 'M249'],
  [-1214542497, 'hmlmg', 'HMLMG'],
  [1796682209, 'smg.2', 'Custom-MP'],
  [1318558775, 'smg.mp5', 'MP5'],
  [-1758372725, 'smg.thompson', 'Thompson'],
  [818877484, 'pistol.semiauto', 'Halbautomatische Pistole'],
  [649912614, 'pistol.revolver', 'Revolver'],
  [1373971859, 'pistol.python', 'Python-Revolver'],
  [-852563019, 'pistol.m92', 'M92'],
  [-75944661, 'pistol.eoka', 'Eoka'],
  [1953903201, 'pistol.nailgun', 'Nagelpistole'],
  [795371088, 'shotgun.pump', 'Pumpgun'],
  [-765183617, 'shotgun.double', 'Doppelläufige Schrotflinte'],
  [-41440462, 'shotgun.spas12', 'Spas-12'],
  [678698219, 'shotgun.m4', 'M4-Schrotflinte'],
  [-1367281941, 'shotgun.waterpipe', 'Wasserrohr-Schrotflinte'],
  [442886268, 'rocket.launcher', 'Raketenwerfer'],
  [-1123473824, 'multiplegrenadelauncher', 'Granatwerfer (MGL)'],
  [-218009552, 'homingmissile.launcher', 'Lenkraketenwerfer'],
  [-1215753368, 'flamethrower', 'Flammenwerfer'],
  [1965232394, 'crossbow', 'Armbrust'],
  [1443579727, 'bow.hunting', 'Jagdbogen'],
  [884424049, 'bow.compound', 'Compoundbogen'],
  // Werkzeug
  [-1252059217, 'hatchet', 'Beil'],
  [-1302129395, 'pickaxe', 'Spitzhacke'],
  [-262590403, 'axe.salvaged', 'Schrott-Axt'],
  [-1780802565, 'icepick.salvaged', 'Schrott-Eispickel'],
  [1488979457, 'jackhammer', 'Presslufthammer'],
  [1104520648, 'chainsaw', 'Kettensäge'],
  [200773292, 'hammer', 'Hammer'],
  [-1583967946, 'stonehatchet', 'Steinbeil'],
  [171931394, 'stone.pickaxe', 'Steinspitzhacke'],
  [963906841, 'rock', 'Stein (Faustkeil)'],
  [795236088, 'torch', 'Fackel'],
  [1525520776, 'building.planner', 'Bauplan'],
  // Fallen und Verteidigung
  [-2139580305, 'autoturret', 'Automatischer Geschützturm'],
  [352499047, 'guntrap', 'Schrotfalle'],
  [528668503, 'flameturret', 'Flammenturm'],
  [-1009359066, 'samsite', 'SAM-Stellung'],
  [-1663759755, 'trap.landmine', 'Landmine'],
  [-582782051, 'trap.bear', 'Bärenfalle'],
  [-92759291, 'spikes.floor', 'Bodenstacheln'],
  // Bau und Basis
  [-97956382, 'cupboard.tool', 'Tool Cupboard'],
  [-2067472972, 'door.hinged.metal', 'Blechtür'],
  [1353298668, 'door.hinged.toptier', 'Gepanzerte Tür'],
  [1390353317, 'door.double.hinged.metal', 'Blech-Doppeltür'],
  [1221063409, 'door.double.hinged.toptier', 'Gepanzerte Doppeltür'],
  [-148794216, 'wall.frame.garagedoor', 'Garagentor'],
  [99588025, 'wall.external.high', 'Hohe Holzmauer'],
  [-967648160, 'wall.external.high.stone', 'Hohe Steinmauer'],
  [1159991980, 'lock.code', 'Codeschloss'],
  [-850982208, 'lock.key', 'Schlüsselschloss'],
  [-316250604, 'ladder.wooden.wall', 'Holzleiter'],
  [833533164, 'box.wooden.large', 'Große Holzkiste'],
  [-180129657, 'box.wooden', 'Kleine Holzkiste'],
  [-1999722522, 'furnace', 'Ofen'],
  [-1992717673, 'furnace.large', 'Großer Ofen'],
  [-1196547867, 'electric.furnace', 'Elektroofen'],
  [-1293296287, 'small.oil.refinery', 'Kleine Ölraffinerie'],
  [1524187186, 'workbench1', 'Werkbank Stufe 1'],
  [-41896755, 'workbench2', 'Werkbank Stufe 2'],
  [-1607980696, 'workbench3', 'Werkbank Stufe 3'],
  [-1754948969, 'sleepingbag', 'Schlafsack'],
  [-1273339005, 'bed', 'Bett'],
  [37122747, 'keycard_green', 'Grüne Schlüsselkarte'],
  [-484206264, 'keycard_blue', 'Blaue Schlüsselkarte'],
  [-1880870149, 'keycard_red', 'Rote Schlüsselkarte'],
  [1149964039, 'storage.monitor', 'Storage Monitor'],
  [988652725, 'smart.switch', 'Smart Switch'],
  [-695978112, 'smart.alarm', 'Smart Alarm'],
];

export interface KnownItem {
  itemId: number;
  shortname: string;
  name: string;
}

const BY_ID = new Map<number, KnownItem>(
  ITEMS.map(([itemId, shortname, name]) => [itemId, { itemId, shortname, name }]),
);

/** Bekannter Gegenstand zur ID; `undefined`, wenn die Tabelle ihn nicht kennt (dann wird nichts geraten) */
export function knownItem(itemId: number): KnownItem | undefined {
  return BY_ID.get(itemId);
}

/** Anzeige eines Gegenstands: Name oder ehrlich „ID <nr>“, Blaupausen als „Blaupause: …“ */
export function itemLabel(item: { itemId: number; blueprint?: boolean }): string {
  const base = BY_ID.get(item.itemId)?.name ?? `ID ${item.itemId}`;
  return item.blueprint ? `Blaupause: ${base}` : base;
}

/** Womit ein Tool Cupboard den Upkeep bezahlt, in fester Reihenfolge: Holz, Steine, Metallfragmente, hochwertiges Metall */
export const UPKEEP_ITEMS: readonly number[] = ['wood', 'stones', 'metal.fragments', 'metal.refined'].map(itemHash);

/**
 * Reihenfolge für die Anzeige. Die Eingabe bleibt, wie sie ist (größte Menge zuerst, RCP-0031); nur bei einem Tool
 * Cupboard stehen die Upkeep-Ressourcen in fester Reihenfolge vorn (Blaupausen nie), damit die Zeile zwischen zwei
 * Abrufen nicht springt.
 */
export function orderItems<T extends { itemId: number; blueprint: boolean }>(
  items: readonly T[],
  cupboard: boolean,
): T[] {
  if (!cupboard) return [...items];
  const rank = (i: T): number => {
    const at = i.blueprint ? -1 : UPKEEP_ITEMS.indexOf(i.itemId);
    return at < 0 ? UPKEEP_ITEMS.length : at;
  };
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => rank(a.item) - rank(b.item) || a.index - b.index)
    .map((e) => e.item);
}

/** Anzahl der Einträge, deren Namen die Tabelle nicht kennt */
export function unknownItems(items: readonly { itemId: number }[]): number {
  return items.filter((i) => !BY_ID.has(i.itemId)).length;
}
