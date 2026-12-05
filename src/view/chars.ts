import Phaser from 'phaser';
import type { PlayerId } from '../sim/items';
import type { AnimalKind } from '../sim/recipes';

export type Facing = 'down' | 'up' | 'left' | 'right';

/**
 * Ninja Adventure character sheets: 64×112, 16×16 frames, frame = row * 4 + col.
 * Columns are facings; rows 0–3 are the walk cycle (row 0 doubles as idle), row 4 is the
 * attack/action pose.
 */
export const CHAR = {
  key: (id: PlayerId | number) => (id === 0 ? 'char-boy' : 'char-woman'),
  files: ['boy', 'woman'],
  frame: 16,
  scale: 1,
  /** Staff on the field are drawn chunkier so they read at a glance. */
  worldScale: 2,
  walkFrames: 4,
};

const COL: Record<Facing, number> = { down: 0, up: 1, left: 2, right: 3 };

export function charFrame(facing: Facing, step: number | 'action'): number {
  const row = step === 'action' ? 4 : step % CHAR.walkFrames;
  return row * 4 + COL[facing];
}

/** Side-view idle strips (32×32 frames, facing right). Customer (x, y) is the body center. */
export const ANIMAL_SHEETS: Record<AnimalKind, { key: string; frames: number; height: number; facesRight: boolean; fps: number }> = {
  monkey: { key: 'animal-monkey', frames: 9, height: 32, facesRight: true, fps: 8 },
  penguin: { key: 'animal-penguin', frames: 6, height: 32, facesRight: true, fps: 6 },
  elephant: { key: 'animal-elephant', frames: 6, height: 32, facesRight: true, fps: 5 },
};

/** Screen px from an animal's body center down to its feet. */
export const ANIMAL_FEET = 24;

export function preloadChars(load: Phaser.Loader.LoaderPlugin): void {
  CHAR.files.forEach((f, id) => load.spritesheet(CHAR.key(id), `assets/pixel/chars/${f}.png`, { frameWidth: 16, frameHeight: 16 }));
  CHAR.files.forEach((f, id) => load.image(`face-${id}`, `assets/pixel/chars/${f}_face.png`));
  for (const [kind, s] of Object.entries(ANIMAL_SHEETS)) {
    load.spritesheet(s.key, `assets/pixel/animals/${kind}.png`, { frameWidth: 32, frameHeight: 32 });
  }
}

export function createAnims(anims: Phaser.Animations.AnimationManager): void {
  for (const [kind, s] of Object.entries(ANIMAL_SHEETS)) {
    if (anims.exists(`${kind}-idle`)) continue;
    anims.create({
      key: `${kind}-idle`,
      frames: anims.generateFrameNumbers(s.key, { start: 0, end: s.frames - 1 }),
      frameRate: s.fps,
      repeat: -1,
    });
  }
}
