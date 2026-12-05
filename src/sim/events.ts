import type { Customer, Tip } from './customers';
import type { Item, PlayerId } from './items';
import type { Vec } from './world';

export type Surface = 'wall' | 'foam' | 'blender' | 'item';

/**
 * One-shot things that happened during a tick. The simulation never draws or plays sounds itself;
 * the view drains `Game.events` every frame and turns them into particles, tweens and audio.
 */
export type GameEvent =
  | { type: 'countdown'; n: number }
  | { type: 'go' }
  | { type: 'timeUp' }
  | { type: 'throw'; player: PlayerId; item: Item; at: Vec; power: number }
  | { type: 'restock'; player: PlayerId }
  | { type: 'cycle'; player: PlayerId }
  | { type: 'hit'; item: Item; at: Vec; normal: Vec; speed: number; surface: Surface; bodyId: number }
  | { type: 'temp'; item: Item; temp: 'iced' | 'grilled'; at: Vec }
  | { type: 'absorb'; item: Item; at: Vec }
  | { type: 'eject'; item: Item; at: Vec; blended: boolean }
  | { type: 'despawn'; item: Item; at: Vec }
  | { type: 'hookFire'; player: PlayerId }
  | { type: 'hookCatch'; player: PlayerId; item: Item; at: Vec }
  | { type: 'hookBlocked'; player: PlayerId; at: Vec }
  | { type: 'hookReturn'; player: PlayerId; caught: boolean }
  | { type: 'claim'; customer: Customer; item: Item }
  | { type: 'serve'; customer: Customer; item: Item; tip: Tip; at: Vec }
  | { type: 'angry'; customer: Customer };
