import { BLENDER } from './config';
import { makeItem, mergeOwners, type Item } from './items';
import { blend } from './recipes';

export type BlenderState = 'idle' | 'waiting' | 'blending';

export class Blender {
  contents: Item[] = [];
  /** Seconds left in the current waiting/blending phase. */
  timer = 0;

  get state(): BlenderState {
    if (this.contents.length >= BLENDER.capacity) return 'blending';
    return this.contents.length === 0 ? 'idle' : 'waiting';
  }

  get canAccept(): boolean {
    return this.contents.length < BLENDER.capacity;
  }

  /** 0..1 blending progress, null when not blending. */
  get progress(): number | null {
    return this.state === 'blending' ? 1 - this.timer / BLENDER.blendSeconds : null;
  }

  insert(item: Item): void {
    this.contents.push(item);
    this.timer = this.contents.length >= BLENDER.capacity ? BLENDER.blendSeconds : BLENDER.singleWaitSeconds;
  }

  /** Returns the item to spit out this tick, if any. */
  update(dt: number): Item | null {
    if (this.state === 'idle') return null;
    this.timer -= dt;
    if (this.timer > 0) return null;

    if (this.state === 'waiting') {
      return this.contents.pop()!; // gave up waiting for a partner: spit it back unchanged
    }
    const [a, b] = this.contents;
    this.contents = [];
    return makeItem(blend(a.base, b.base), 'plain', mergeOwners(a.owner, b.owner));
  }

  reset(): void {
    this.contents = [];
    this.timer = 0;
  }
}
