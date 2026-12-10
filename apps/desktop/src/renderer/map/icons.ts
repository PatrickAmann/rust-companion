// Symbole eigener Marker: Schlüssel aus `shared/mapitems.ts` → Tabler-Icon.
import {
  IconBox,
  IconEye,
  IconFlag,
  IconHome,
  IconMapPin,
  IconPick,
  IconSkull,
  IconStar,
  IconSwords,
  IconTarget,
  type Icon,
} from '@tabler/icons-react';
import type { ItemIcon } from '../../shared/mapitems.js';

export const ITEM_GLYPHS: Record<ItemIcon, Icon> = {
  pin: IconMapPin,
  home: IconHome,
  flag: IconFlag,
  star: IconStar,
  skull: IconSkull,
  box: IconBox,
  eye: IconEye,
  swords: IconSwords,
  target: IconTarget,
  pick: IconPick,
};
