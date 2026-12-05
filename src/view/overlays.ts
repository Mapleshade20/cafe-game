import Phaser from 'phaser';
import { CANVAS } from '../sim/config';
import type { Game } from '../sim/game';
import { ANIMALS, ANIMAL_KINDS } from '../sim/recipes';
import { PAL } from './art';
import { ANIMAL_SHEETS, CHAR, charFrame } from './chars';
import { fmtMoney } from './hud';
import { foodKey } from './items';
import { ART, artImage, makeTexture, snap } from './pixel';
import { COLORS, DEPTH, FONT, css } from './theme';

const CX = CANVAS.w / 2;
const CY = CANVAS.h / 2;

function text(scene: Phaser.Scene, x: number, y: number, s: string, size: number, color = '#fff4dc', font = FONT.pixel) {
  return scene.add
    .text(snap(x), snap(y), s, { fontFamily: font, fontSize: `${size}px`, color, align: 'center' })
    .setOrigin(0.5)
    .setShadow(ART, ART, '#3b2a20', 0, false, true);
}

/** Wooden 9-slice-ish panel built at the exact size (pixel-perfect, no scaling seams). */
function panel(scene: Phaser.Scene, key: string, w: number, h: number): void {
  if (scene.textures.exists(key)) return;
  makeTexture(scene, key, w, h, (p) => {
    p.rrect(0, 0, w, h, 4, PAL.outline);
    p.rrect(1, 1, w - 2, h - 2, 4, PAL.woodDark);
    p.rrect(3, 3, w - 6, h - 6, 3, PAL.wood);
    p.rrect(5, 5, w - 10, h - 10, 2, '#f6e7c8');
    p.rect(6, 5, w - 12, 1, '#fffaf0');
    // Corner nails.
    for (const [x, y] of [[2, 2], [w - 3, 2], [2, h - 3], [w - 3, h - 3]]) p.px(x, y, PAL.woodHi);
  });
}

function keycap(scene: Phaser.Scene, x: number, y: number, label: string): Phaser.GameObjects.GameObject[] {
  const wide = label.length > 1;
  const img = artImage(scene, x, y, wide ? 'keycap-wide' : 'keycap');
  const t = scene.add.text(snap(x), snap(y - 2), label, { fontFamily: FONT.pixel, fontSize: '16px', color: '#3b2a20' }).setOrigin(0.5);
  return [img, t];
}

export class Overlays {
  private title: Phaser.GameObjects.Container;
  private results: Phaser.GameObjects.Container | null = null;
  private dim: Phaser.GameObjects.Rectangle;
  private countdownText: Phaser.GameObjects.Text;
  private titleAnimals: Phaser.GameObjects.Sprite[] = [];
  private prompt: Phaser.GameObjects.Text;

  constructor(
    private scene: Phaser.Scene,
    private game: Game,
  ) {
    this.dim = scene.add.rectangle(CX, CY, CANVAS.w, CANVAS.h, 0x1a1210, 0.55).setDepth(DEPTH.overlay);
    this.title = this.buildTitle();
    this.prompt = text(scene, CX, 556, 'PRESS SPACE TO OPEN THE CAFE!', 32, css(COLORS.gold), FONT.title).setDepth(DEPTH.overlay + 2);
    this.countdownText = text(scene, CX, CY - 20, '', 128, '#fff4dc', FONT.pixel).setDepth(DEPTH.overlay + 2).setVisible(false);
  }

  private buildTitle(): Phaser.GameObjects.Container {
    const s = this.scene;
    const parts: Phaser.GameObjects.GameObject[] = [];
    panel(s, 'title-panel', 380, 254);
    parts.push(artImage(s, CX, 334, 'title-panel'));
    parts.push(text(s, CX, 116, 'ZOO CAFE', 64, '#ffcc3a', FONT.title));
    parts.push(text(s, CX, 164, 'THROW KITCHEN', 32, '#fff4dc', FONT.title));

    // Menu strip: each animal with its 1-star dish.
    ANIMAL_KINDS.forEach((kind, i) => {
      const x = CX - 220 + i * 220;
      const sheet = ANIMAL_SHEETS[kind];
      const a = s.add.sprite(snap(x - 30), 262, sheet.key, 0).setScale(ART).setOrigin(0.5, 1);
      a.play(`${kind}-idle`);
      this.titleAnimals.push(a);
      parts.push(a);
      const dish = ANIMALS[kind].menu[0];
      parts.push(artImage(s, x + 34, 234, `plate-${dish.temp}`));
      parts.push(artImage(s, x + 34, 232, foodKey(dish.base)));
      parts.push(artImage(s, x + 48, 220, `badge-${dish.temp}`));
      parts.push(s.add.text(snap(x), 280, ANIMALS[kind].name, { fontFamily: FONT.pixel, fontSize: '16px', color: '#a0522d' }).setOrigin(0.5));
      parts.push(s.add.text(snap(x), 298, `wants ${dish.name}`, { fontFamily: FONT.pixel, fontSize: '16px', color: '#5a3a22' }).setOrigin(0.5));
    });

    const how = [
      'Throw food through FREEZE or GRILL, or blend two in the BLENDER.',
      'Land the dish in the garden: the animal that ordered it walks over and pays you.',
      'Your rim color = your tip. Shared dishes split the tip. Grumpy animals cost both.',
    ];
    how.forEach((line, i) => parts.push(s.add.text(CX, snap(326 + i * 22), line, { fontFamily: FONT.pixel, fontSize: '16px', color: '#5a3a22' }).setOrigin(0.5)));

    // Controls, one card per player.
    const controls: [string[], string][] = [
      [['A', 'D'], 'aim'],
      [['W'], 'hold: charge, release: throw'],
      [['S'], 'hook'],
      [['Q'], 'swap food'],
    ];
    const controls2: [string[], string][] = [
      [['←', '→'], 'aim'],
      [['↑'], 'hold: charge, release: throw'],
      [['↓'], 'hook'],
      [['/'], 'swap food'],
    ];
    [controls, controls2].forEach((rows, id) => {
      const x0 = id === 0 ? CX - 340 : CX + 40;
      parts.push(
        s.add.image(snap(x0 + 22), 404, CHAR.key(id), charFrame('down', 0)).setScale(ART * CHAR.scale),
        text(s, x0 + 60, 404, `P${id + 1}`, 16, css(COLORS.players[id])),
      );
      rows.forEach(([keys, label], j) => {
        const y = 434 + j * 26;
        keys.forEach((k, n) => parts.push(...keycap(s, x0 + 22 + n * 30, y, k)));
        parts.push(s.add.text(snap(x0 + 80), snap(y - 2), label, { fontFamily: FONT.pixel, fontSize: '16px', color: '#5a3a22' }).setOrigin(0, 0.5));
      });
    });
    return s.add.container(0, 0, parts).setDepth(DEPTH.overlay + 1);
  }

  /** Countdown number: big punchy pop per beat. */
  beat(label: string): void {
    const t = this.countdownText.setText(label).setVisible(true).setScale(2.2).setAlpha(1).setAngle(label === 'GO!' ? -6 : 0);
    t.setColor(label === 'GO!' ? '#ffcc3a' : '#fff4dc');
    this.scene.tweens.killTweensOf(t);
    this.scene.tweens.add({ targets: t, scale: 1, duration: 260, ease: 'Back.out' });
    this.scene.tweens.add({ targets: t, alpha: 0, delay: label === 'GO!' ? 500 : 700, duration: 250 });
  }

  showResults(): void {
    if (this.results) return;
    const s = this.scene;
    const g = this.game;
    const parts: Phaser.GameObjects.GameObject[] = [];
    panel(s, 'results-panel', 320, 220);
    parts.push(artImage(s, CX, CY, 'results-panel'));
    const w = g.winner;
    const headline = w === null ? "IT'S A TIE!" : `P${w + 1} WINS!`;
    parts.push(text(s, CX, 172, "TIME'S UP!", 32, '#fff4dc', FONT.title));
    const head = text(s, CX, 230, headline, 64, w === null ? '#ffcc3a' : css(COLORS.players[w]), FONT.title);
    parts.push(head);
    g.players.forEach((p, id) => {
      const x = CX + (id === 0 ? -150 : 150);
      const winner = w === id;
      parts.push(artImage(s, x, 320, `face-${id}`));
      if (winner) parts.push(artImage(s, x, 268, 'crown').setScale(ART * 2));
      parts.push(text(s, x, 388, `P${id + 1}`, 16, css(COLORS.players[id])));
      const money = text(s, x, 420, '$0', 32, '#5a3a22').setShadow(0, 0, '#000', 0);
      parts.push(money);
      parts.push(s.add.text(snap(x), 452, `${p.serves} dishes served`, { fontFamily: FONT.pixel, fontSize: '16px', color: '#7a5a3a' }).setOrigin(0.5));
      const counter = { v: 0 };
      s.tweens.add({
        targets: counter,
        v: p.money,
        duration: 1200,
        delay: 400,
        ease: 'Cubic.out',
        onUpdate: () => money.setText(fmtMoney(counter.v)),
      });
    });
    parts.push(text(s, CX, 532, 'Press R for the next round (sides swap)', 16, '#a0522d').setShadow(0, 0, '#000', 0));
    this.results = s.add.container(0, 0, parts).setDepth(DEPTH.overlay + 1);
    this.results.setScale(0.6).setAlpha(0);
    this.results.setPosition(CX * 0.4, CY * 0.4);
    s.tweens.add({ targets: this.results, scale: 1, x: 0, y: 0, alpha: 1, duration: 420, ease: 'Back.out' });
    s.tweens.add({ targets: head, angle: { from: -4, to: 4 }, duration: 600, yoyo: true, repeat: -1, ease: 'Sine.inOut' });
  }

  update(time: number): void {
    const screen = this.game.screen;
    const onTitle = screen === 'title';
    this.title.setVisible(onTitle);
    this.prompt.setVisible(onTitle).setAlpha(Math.sin(time * 4) > -0.3 ? 1 : 0.4);
    this.dim.setVisible(onTitle || screen === 'results' || screen === 'countdown');
    this.dim.setAlpha(screen === 'countdown' ? 0.25 : 1);
    if (onTitle) {
      this.titleAnimals.forEach((a, i) => a.setY(snap(262 - Math.abs(Math.sin(time * 5 + i)) * 10)));
    }
  }
}
