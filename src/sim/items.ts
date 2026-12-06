import Matter from 'matter-js';
import { ITEM } from './config';
import { isRawBase, type Base, type Temp } from './recipes';
import { CATEGORY, MASK, type Vec } from './world';

const { Bodies, Body, Composite } = Matter;

export type PlayerId = 0 | 1;
export type Owner = PlayerId | 'shared';

export interface Item {
  id: number;
  base: Base;
  temp: Temp;
  owner: Owner;
  /** Present only while the item is a rigid body in the world (not in a hand, hook or blender). */
  body: Matter.Body | null;
  /** Game time when the item came to rest, null while moving or out of the world. */
  stoppedAt: number | null;
  /** Blender that just spat this item out; it can't swallow it again until it rests or leaves the field. */
  ejectedBy: number | null;
}

export function isRawPlain(item: Item): boolean {
  return isRawBase(item.base) && item.temp === 'plain';
}

export function mergeOwners(a: Owner, b: Owner): Owner {
  return a === b ? a : 'shared';
}

let nextId = 1;

export function makeItem(base: Base, temp: Temp, owner: Owner): Item {
  return { id: nextId++, base, temp, owner, body: null, stoppedAt: null, ejectedBy: null };
}

/** Owns every item that is currently a rigid body, plus the rest/despawn rules. */
export class ItemField {
  readonly list: Item[] = [];
  private byBody = new Map<number, Item>();

  constructor(private engine: Matter.Engine) {}

  add(item: Item, pos: Vec, vel: Vec): void {
    const body = Bodies.circle(pos.x, pos.y, ITEM.radius, {
      restitution: ITEM.restitution,
      frictionAir: ITEM.frictionAir,
      friction: ITEM.friction,
      frictionStatic: 0,
      density: ITEM.density,
      collisionFilter: { category: CATEGORY.item, mask: MASK.item },
    });
    Body.setVelocity(body, vel);
    item.body = body;
    item.stoppedAt = null;
    this.list.push(item);
    this.byBody.set(body.id, item);
    Composite.add(this.engine.world, body);
  }

  remove(item: Item): void {
    if (!item.body) return;
    Composite.remove(this.engine.world, item.body);
    this.byBody.delete(item.body.id);
    item.body = null;
    item.stoppedAt = null;
    item.ejectedBy = null;
    const i = this.list.indexOf(item);
    if (i >= 0) this.list.splice(i, 1);
  }

  fromBody(body: Matter.Body): Item | undefined {
    return this.byBody.get(body.id);
  }

  clear(): void {
    for (const item of [...this.list]) this.remove(item);
  }

  /**
   * Call once per tick after physics: clamps speed, tracks resting items and despawns stale ones.
   * Returns the despawned items with their last positions.
   */
  update(now: number): { item: Item; at: Vec }[] {
    const gone: { item: Item; at: Vec }[] = [];
    const drop = (item: Item) => {
      gone.push({ item, at: { ...item.body!.position } });
      this.remove(item);
    };
    for (const item of [...this.list]) {
      const body = item.body!;
      const speed = Body.getSpeed(body);
      if (speed > ITEM.maxSpeed) {
        Body.setSpeed(body, ITEM.maxSpeed);
      } else if (speed < ITEM.stopSpeed) {
        if (speed > 0) Body.setVelocity(body, { x: 0, y: 0 });
        item.stoppedAt ??= now;
      } else {
        item.stoppedAt = null;
      }
      if (item.stoppedAt !== null && now - item.stoppedAt > ITEM.restSeconds + ITEM.blinkSeconds) {
        drop(item);
      }
    }
    while (this.list.length > ITEM.maxCount) {
      const oldest = this.list
        .filter((i) => i.stoppedAt !== null)
        .sort((a, b) => a.stoppedAt! - b.stoppedAt!)[0];
      if (!oldest) break;
      drop(oldest);
    }
    return gone;
  }

  /** 0..1 progress through the blink phase, or null when not blinking. */
  blinkPhase(item: Item, now: number): number | null {
    if (item.stoppedAt === null) return null;
    const t = now - item.stoppedAt - ITEM.restSeconds;
    return t >= 0 ? Math.min(1, t / ITEM.blinkSeconds) : null;
  }
}
