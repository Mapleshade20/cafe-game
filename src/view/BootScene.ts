import Phaser from 'phaser';
import { RAW_BASES } from '../sim/recipes';
import { buildMiniIcons, buildTextures } from './art';
import { preloadAudio } from './audio';
import { createAnims, preloadChars } from './chars';
import { FOOD_FILE, foodKey, miniFoodKey } from './items';
import type { Base } from '../sim/recipes';
import { COLORS } from './theme';

/** Loads every file, builds procedural textures and animations, then starts the round scene. */
export class BootScene extends Phaser.Scene {
  constructor() {
    super('boot');
  }

  preload(): void {
    const { width, height } = this.scale;
    const bar = this.add.rectangle(width / 2 - 200, height / 2, 0, 16, COLORS.gold).setOrigin(0, 0.5);
    this.add.rectangle(width / 2, height / 2, 404, 20).setStrokeStyle(2, 0xfff4dc);
    this.load.on('progress', (v: number) => (bar.width = 400 * v));

    this.load.font('KenneyMini', 'assets/pixel/fonts/KenneyMini.ttf', 'truetype');
    this.load.font('KenneyMiniSquare', 'assets/pixel/fonts/KenneyMiniSquare.ttf', 'truetype');
    for (const [base, file] of Object.entries(FOOD_FILE)) this.load.image(foodKey(base as Base), `assets/pixel/items/${file}.png`);
    for (const e of ['bang', 'heart', 'angry']) this.load.image(`emote-${e}`, `assets/pixel/ui/emote-${e}.png`);
    preloadChars(this.load);
    preloadAudio(this.load);
  }

  create(): void {
    buildTextures(this);
    buildMiniIcons(this, RAW_BASES.map((b) => ({ from: foodKey(b), to: miniFoodKey(b) })));
    createAnims(this.anims);
    this.scene.start('play');
  }
}
