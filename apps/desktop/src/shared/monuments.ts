// Lesbare Namen der Monumente. Rust+ liefert je Monument nur einen Token (`AppMap.Monument.token`); der Kern hat
// keine Zuordnung. Eigene Tabelle der bekannten Tokens mit den Namen aus dem Spiel (englisch, wie auf der Karte im
// Spiel); unbekannte Tokens erscheinen bereinigt. Am echten Server zu prüfen (siehe RCP-0033, „Offen“).

/** `minor`: viele kleine Einträge (Tunnel-Eingänge, Umspannwerke …), erst bei näherem Zoom beschriftet */
const KNOWN: Record<string, { name: string; minor?: boolean }> = {
  airfield_display_name: { name: 'Airfield' },
  arctic_base_a: { name: 'Arctic Research Base' },
  abandonedmilitarybase: { name: 'Abandoned Military Base' },
  bandit_camp: { name: 'Bandit Camp' },
  dome_monument_name: { name: 'The Dome' },
  excavator: { name: 'Giant Excavator Pit' },
  ferryterminal: { name: 'Ferry Terminal' },
  fishing_village_display_name: { name: 'Fishing Village' },
  large_fishing_village_display_name: { name: 'Large Fishing Village' },
  gas_station: { name: 'Oxum’s Gas Station' },
  harbor_display_name: { name: 'Harbor' },
  harbor_2_display_name: { name: 'Harbor' },
  junkyard_display_name: { name: 'Junkyard' },
  large_oil_rig: { name: 'Large Oil Rig' },
  oil_rig_small: { name: 'Oil Rig' },
  launchsite: { name: 'Launch Site' },
  lighthouse_display_name: { name: 'Lighthouse' },
  military_tunnels_display_name: { name: 'Military Tunnel' },
  mining_outpost_display_name: { name: 'Mining Outpost' },
  mining_quarry_hqm_display_name: { name: 'HQM Quarry' },
  mining_quarry_stone_display_name: { name: 'Stone Quarry' },
  mining_quarry_sulfur_display_name: { name: 'Sulfur Quarry' },
  missile_silo_monument: { name: 'Missile Silo' },
  outpost: { name: 'Outpost' },
  power_plant_display_name: { name: 'Power Plant' },
  radtown: { name: 'Radtown' },
  satellite_dish_display_name: { name: 'Satellite Dish' },
  sewer_display_name: { name: 'Sewer Branch' },
  stables_a: { name: 'Ranch' },
  stables_b: { name: 'Large Barn' },
  supermarket: { name: 'Abandoned Supermarket' },
  swamp_a: { name: 'Wild Swamp', minor: true },
  swamp_b: { name: 'Wild Swamp', minor: true },
  swamp_c: { name: 'Abandoned Cabins' },
  train_yard_display_name: { name: 'Train Yard' },
  train_tunnel_display_name: { name: 'Tunnel', minor: true },
  train_tunnel_link_display_name: { name: 'Tunnel', minor: true },
  underwater_lab: { name: 'Underwater Lab' },
  water_treatment_plant_display_name: { name: 'Water Treatment Plant' },
  water_well_a_display_name: { name: 'Water Well', minor: true },
  water_well_b_display_name: { name: 'Water Well', minor: true },
  water_well_c_display_name: { name: 'Water Well', minor: true },
  water_well_d_display_name: { name: 'Water Well', minor: true },
  water_well_e_display_name: { name: 'Water Well', minor: true },
  power_sub_small_1_display_name: { name: 'Substation', minor: true },
  power_sub_small_2_display_name: { name: 'Substation', minor: true },
  power_sub_big_1_display_name: { name: 'Substation', minor: true },
  power_sub_big_2_display_name: { name: 'Substation', minor: true },
  dungeonbase: { name: 'Dungeon', minor: true },
};

/** Name zum Token: aus der Tabelle, sonst der bereinigte Token (`some_place_display_name` → `Some Place`) */
export function monumentName(token: string): { name: string; minor: boolean } {
  const key = token.trim().toLowerCase();
  // `Object.hasOwn`: Tokens wie `constructor` treffen sonst geerbte Eigenschaften
  const known = Object.hasOwn(KNOWN, key) ? KNOWN[key] : undefined;
  if (known) return { name: known.name, minor: known.minor === true };
  const words = token
    .replace(/_(display|monument)_name$/i, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1));
  return { name: words.join(' ').slice(0, 40) || 'Monument', minor: false };
}
