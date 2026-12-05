export type RawBase = 'grass' | 'banana' | 'potato';
export type MixBase = 'grassJuice' | 'bananaMash' | 'potatoMash' | 'greenShake' | 'grassPotato' | 'sweetMash';
export type Base = RawBase | MixBase | 'goop';
export type Temp = 'plain' | 'iced' | 'grilled';
export type Stars = 1 | 2 | 3;
export type AnimalKind = 'monkey' | 'penguin' | 'elephant';

export const RAW_BASES: readonly RawBase[] = ['grass', 'banana', 'potato'];

export const BASE_INFO: Record<Base, { name: string }> = {
  grass: { name: 'Grass' },
  banana: { name: 'Banana' },
  potato: { name: 'Potato' },
  grassJuice: { name: 'Grass Juice' },
  bananaMash: { name: 'Banana Mash' },
  potatoMash: { name: 'Mashed Potato' },
  greenShake: { name: 'Green Shake' },
  grassPotato: { name: 'Grassy Mash' },
  sweetMash: { name: 'Sweet Mash' },
  goop: { name: 'Goop' },
};

export function isRawBase(base: Base): base is RawBase {
  return (RAW_BASES as readonly Base[]).includes(base);
}

const BLEND_TABLE: Record<string, MixBase> = {
  'grass+grass': 'grassJuice',
  'banana+banana': 'bananaMash',
  'potato+potato': 'potatoMash',
  'banana+grass': 'greenShake',
  'grass+potato': 'grassPotato',
  'banana+potato': 'sweetMash',
};

/** Order-independent; temperature is ignored by design. Anything off-table becomes goop. */
export function blend(a: Base, b: Base): Base {
  const key = [a, b].sort().join('+');
  return BLEND_TABLE[key] ?? 'goop';
}

/** Raw ingredients that make a base (one for raw bases, the blend pair for mixes). */
export function ingredientsOf(base: Base): RawBase[] {
  if (isRawBase(base)) return [base];
  const key = Object.keys(BLEND_TABLE).find((k) => BLEND_TABLE[k] === base);
  return key ? (key.split('+') as RawBase[]) : [];
}

export interface Dish {
  name: string;
  base: Base;
  temp: Temp;
  stars: Stars;
}

export interface AnimalInfo {
  name: string;
  menu: Dish[];
}

export const ANIMALS: Record<AnimalKind, AnimalInfo> = {
  monkey: {
    name: 'Monkey',
    menu: [
      { name: 'Grilled Banana', base: 'banana', temp: 'grilled', stars: 1 },
      { name: 'Banana Slush', base: 'bananaMash', temp: 'iced', stars: 2 },
      { name: 'Toasted Sweet Cake', base: 'sweetMash', temp: 'grilled', stars: 3 },
    ],
  },
  penguin: {
    name: 'Penguin',
    menu: [
      { name: 'Frosty Grass', base: 'grass', temp: 'iced', stars: 1 },
      { name: 'Iced Grass Juice', base: 'grassJuice', temp: 'iced', stars: 2 },
      { name: 'Frozen Green Shake', base: 'greenShake', temp: 'iced', stars: 3 },
    ],
  },
  elephant: {
    name: 'Elephant',
    menu: [
      { name: 'Baked Potato', base: 'potato', temp: 'grilled', stars: 1 },
      { name: 'Potato Cake', base: 'potatoMash', temp: 'grilled', stars: 2 },
      { name: 'Grassy Potato Cake', base: 'grassPotato', temp: 'grilled', stars: 3 },
    ],
  },
};

export const ANIMAL_KINDS = Object.keys(ANIMALS) as AnimalKind[];

export function dishMatches(dish: Dish, base: Base, temp: Temp): boolean {
  return dish.base === base && dish.temp === temp;
}
