import Phaser from 'phaser';
import { CANVAS } from '../sim/config';
import type { Game } from '../sim/game';
import { ANIMAL_KINDS } from '../sim/recipes';
import { PAL } from './art';
import { ANIMAL_SHEETS } from './chars';
import { fmtMoney } from './hud';
import { ART, artImage, makeTexture, snap } from './pixel';
import { DIFFICULTIES, settings } from './settings';
import { COLORS, DEPTH, FONT, css } from './theme';

const CX = CANVAS.w / 2;
const CY = CANVAS.h / 2;
const INK = '#5a3a22';

function text(scene: Phaser.Scene, x: number, y: number, s: string, size: number, color = '#fff4dc', font = FONT.pixel) {
  return scene.add
    .text(snap(x), snap(y), s, { fontFamily: font, fontSize: `${size}px`, color, align: 'center' })
    .setOrigin(0.5)
    .setShadow(ART, ART, '#3b2a20', 0, false, true);
}

function plain(scene: Phaser.Scene, x: number, y: number, s: string, color = INK, size = 16, originX = 0.5) {
  return scene.add.text(snap(x), snap(y), s, { fontFamily: FONT.pixel, fontSize: `${size}px`, color }).setOrigin(originX, 0.5);
}

/** Wooden panel built at the exact size (pixel-perfect, no scaling seams). */
function panel(scene: Phaser.Scene, key: string, w: number, h: number): void {
  if (scene.textures.exists(key)) return;
  makeTexture(scene, key, w, h, (p) => {
    p.rrect(0, 0, w, h, 4, PAL.outline);
    p.rrect(1, 1, w - 2, h - 2, 4, PAL.woodDark);
    p.rrect(3, 3, w - 6, h - 6, 3, PAL.wood);
    p.rrect(5, 5, w - 10, h - 10, 2, '#f6e7c8');
    p.rect(6, 5, w - 12, 1, '#fffaf0');
    for (const [x, y] of [[2, 2], [w - 3, 2], [2, h - 3], [w - 3, h - 3]]) p.px(x, y, PAL.woodHi);
  });
}

function keycap(scene: Phaser.Scene, x: number, y: number, label: string): Phaser.GameObjects.GameObject[] {
  const img = artImage(scene, x, y, label.length > 1 ? 'keycap-wide' : 'keycap');
  const t = scene.add.text(snap(x), snap(y - 2), label, { fontFamily: FONT.pixel, fontSize: '16px', color: '#ffffff' }).setOrigin(0.5);
  return [img, t];
}

/** Key cards for the home screen and the pause menu. Solo play accepts both key sets for P1. */
function controls(scene: Phaser.Scene, y: number, solo: boolean): Phaser.GameObjects.GameObject[] {
  const parts: Phaser.GameObjects.GameObject[] = [];
  const rows: [string, string[], string[]][] = [
    ['aim', ['A', 'D'], ['←', '→']],
    ['hold, release: throw', ['W'], ['↑']],
    ['hook', ['S'], ['↓']],
    ['swap food', ['Q'], ['/']],
  ];
  const cols = solo
    ? [{ x: CX - 230, label: 'YOU  (either key set)' }]
    : [
        { x: CX - 340, label: 'P1' },
        { x: CX + 30, label: 'P2' },
      ];
  cols.forEach((col, ci) => {
    parts.push(plain(scene, col.x + 8, y, col.label, css(COLORS.playersDark[ci]), 16, 0));
    rows.forEach(([label, k1, k2], j) => {
      const yy = y + 28 + j * 26;
      const keys = solo ? [...k1, ...k2] : ci === 0 ? k1 : k2;
      keys.forEach((k, n) => parts.push(...keycap(scene, col.x + 20 + n * 30, yy, k)));
      parts.push(plain(scene, col.x + 20 + Math.max(2, keys.length) * 30 + 4, yy - 2, label, INK, 16, 0));
    });
  });
  return parts;
}

export type MenuAction = 'move' | 'start' | null;

export class Overlays {
  private title: Phaser.GameObjects.Container;
  private results: Phaser.GameObjects.Container | null = null;
  private pause: Phaser.GameObjects.Container;
  private dim: Phaser.GameObjects.Rectangle;
  private countdownText: Phaser.GameObjects.Text;
  private titleAnimals: Phaser.GameObjects.Sprite[] = [];
  private prompt: Phaser.GameObjects.Text;
  private menuRows: { t: Phaser.GameObjects.Text; mode: '1p' | '2p' }[] = [];
  private diffText!: Phaser.GameObjects.Text;
  private selection!: Phaser.GameObjects.Rectangle;
  private hint: Phaser.GameObjects.Text;
  private paused = false;

  constructor(
    private scene: Phaser.Scene,
    private game: Game,
    private solo: boolean,
  ) {
    this.dim = scene.add.rectangle(CX, CY, CANVAS.w, CANVAS.h, 0x1a1210, 0.6).setDepth(DEPTH.overlay);
    this.title = this.buildTitle();
    this.prompt = text(scene, CX, 580, 'SPACE / ENTER TO START', 32, '#fff4dc', FONT.title).setDepth(DEPTH.overlay + 2);
    this.countdownText = text(scene, CX, CY - 20, '', 128, '#fff4dc', FONT.pixel).setDepth(DEPTH.overlay + 2).setVisible(false);
    this.pause = this.buildPause();
    // Always-visible reminder on the bottom wall.
    this.hint = plain(scene, CX, CANVAS.h - 8, 'P / ESC: pause & controls    M: mute', '#e8d2a8').setDepth(DEPTH.hud);
  }

  private buildTitle(): Phaser.GameObjects.Container {
    const s = this.scene;
    const parts: Phaser.GameObjects.GameObject[] = [];
    panel(s, 'title-panel', 400, 284);
    parts.push(artImage(s, CX, 336, 'title-panel'));
    parts.push(text(s, CX, 100, 'ZOO CAFE', 64, '#613519', FONT.title).setShadow(ART, ART, '#dfb878'));
    parts.push(text(s, CX, 146, 'THROW KITCHEN', 32, '#31534c', FONT.title).setShadow(0, 0));
    parts.push(s.add.rectangle(CX, 580, 460, 48, 0x24474a));

    // Animals hopping around the menu.
    const spots = [CX - 300, CX + 300, CX + 230];
    ANIMAL_KINDS.forEach((kind, i) => {
      const a = s.add.sprite(snap(spots[i]), 262, ANIMAL_SHEETS[kind].key, 0).setScale(ART).setOrigin(0.5, 1);
      a.play(`${kind}-idle`);
      if (i > 0) a.setFlipX(true);
      this.titleAnimals.push(a);
      parts.push(a);
    });

    this.selection = s.add.rectangle(CX, 204, 362, 40, 0x613519);
    parts.push(this.selection);
    const solo = text(s, CX, 200, '', 32, INK, FONT.title).setShadow(0, 0);
    this.diffText = plain(s, CX, 236, '');
    const duo = text(s, CX, 276, '', 32, INK, FONT.title).setShadow(0, 0);
    this.menuRows = [
      { t: solo, mode: '1p' },
      { t: duo, mode: '2p' },
    ];
    parts.push(solo, this.diffText, duo);
    parts.push(plain(s, CX, 312, 'W/S ↑/↓ choose    A/D ←/→ bot difficulty', '#a0522d'));

    const how = [
      'Throw food through FREEZE / GRILL, or blend two in a BLENDER.',
      'Land the dish in the garden: the animal that ordered it walks over and pays.',
      'Your rim color = your tip. Shared dishes split it. Grumpy animals cost both.',
    ];
    how.forEach((line, i) => parts.push(plain(s, CX, 344 + i * 22, line)));
    parts.push(...controls(s, 428, false));
    return s.add.container(0, 0, parts).setDepth(DEPTH.overlay + 1);
  }

  private buildPause(): Phaser.GameObjects.Container {
    const s = this.scene;
    panel(s, 'pause-panel', 400, 220);
    const parts: Phaser.GameObjects.GameObject[] = [artImage(s, CX, CY, 'pause-panel')];
    parts.push(text(s, CX, 180, 'PAUSED', 64, '#ffcc3a', FONT.title));
    parts.push(...controls(s, 262, this.solo));
    parts.push(plain(s, CX, 410, 'Throw → FREEZE / GRILL / BLENDER → land it in the garden → the animal pays.'));
    parts.push(plain(s, CX, 434, 'Pink cushions fly, hay bales slide, iron crates barely move, clay blocks shatter.'));
    parts.push(text(s, CX, 500, 'P / ESC  resume      R  restart      H  home', 16, '#ffcc3a'));
    return s.add.container(0, 0, parts).setDepth(DEPTH.overlay + 3).setVisible(false);
  }

  setPaused(on: boolean): void {
    this.paused = on;
    this.pause.setVisible(on);
    if (on) {
      this.pause.setScale(0.9).setAlpha(0);
      this.pause.setPosition(CX * 0.1, CY * 0.1);
      this.scene.tweens.add({ targets: this.pause, scale: 1, x: 0, y: 0, alpha: 1, duration: 140, ease: 'Back.out' });
    }
  }

  /** Home-screen navigation. */
  menuKey(code: string): MenuAction {
    const up = code === 'KeyW' || code === 'ArrowUp';
    const down = code === 'KeyS' || code === 'ArrowDown';
    const left = code === 'KeyA' || code === 'ArrowLeft';
    const right = code === 'KeyD' || code === 'ArrowRight';
    if (up || down) {
      settings.mode = settings.mode === '1p' ? '2p' : '1p';
      return 'move';
    }
    if ((left || right) && settings.mode === '1p') {
      const i = DIFFICULTIES.indexOf(settings.difficulty);
      settings.difficulty = DIFFICULTIES[(i + (right ? 1 : DIFFICULTIES.length - 1)) % DIFFICULTIES.length];
      return 'move';
    }
    if (code === 'Space' || code === 'Enter') return 'start';
    return null;
  }

  /** Countdown number: big punchy pop per beat. */
  beat(label: string): void {
    const t = this.countdownText.setText(label).setVisible(true).setScale(2.2).setAlpha(1).setAngle(label === 'GO!' ? -6 : 0);
    t.setColor(label === 'GO!' ? '#ffcc3a' : '#fff4dc');
    this.scene.tweens.killTweensOf(t);
    this.scene.tweens.add({ targets: t, scale: 1, duration: 260, ease: 'Back.out' });
    this.scene.tweens.add({ targets: t, alpha: 0, delay: label === 'GO!' ? 500 : 700, duration: 250 });
  }

  /** Big winner reveal: sunburst, slammed headline, crown drop, money count-up. `onSlam` = impact juice. */
  showResults(onSlam: () => void): void {
    if (this.results) return;
    const s = this.scene;
    const g = this.game;
    const w = g.winner;
    const name = (id: number) => (this.solo ? (id === 0 ? 'YOU' : `BOT (${settings.difficulty.toUpperCase()})`) : `P${id + 1}`);
    const winColor = w === null ? COLORS.gold : COLORS.players[w];
    const parts: Phaser.GameObjects.GameObject[] = [];

    buildRays(s);
    const rays = artImage(s, CX, 300, 'rays').setTint(winColor).setAlpha(0).setScale(0.2);
    parts.push(rays);
    s.tweens.add({ targets: rays, alpha: 0.5, scale: ART * 1.3, duration: 700, ease: 'Cubic.out' });
    s.tweens.add({ targets: rays, angle: 360, duration: 18000, repeat: -1 });

    const ids = w === null ? [0, 1] : [w, 1 - w];
    ids.forEach((id, n) => {
      const tie = w === null;
      const isWinner = w === id;
      const x = tie ? CX + (n === 0 ? -180 : 180) : isWinner ? CX : CX + (g.players[0] === g.players[id] ? -400 : 400);
      const y = isWinner || tie ? 300 : 440;
      const scale = isWinner ? ART * 2 : tie ? ART * 1.5 : ART;
      const face = artImage(s, x, y, `face-${id}`).setScale(0);
      s.tweens.add({ targets: face, scale, duration: 450, delay: isWinner ? 450 : 200, ease: 'Back.out' });
      if (!isWinner && !tie) face.setTint(0x8a8a8a);
      parts.push(face);
      const dy = isWinner ? 104 : tie ? 80 : 60;
      parts.push(text(s, x, y + dy, name(id), isWinner ? 32 : 16, css(COLORS.players[id])));
      const money = text(s, x, y + dy + (isWinner ? 40 : 30), '$0', isWinner ? 64 : 32, '#fff4dc');
      parts.push(money);
      parts.push(plain(s, x, y + dy + (isWinner ? 84 : 58), `${g.players[id].serves} dishes served`, '#e8d2a8'));
      const counter = { v: 0 };
      s.tweens.add({ targets: counter, v: g.players[id].money, duration: 1400, delay: 600, ease: 'Cubic.out', onUpdate: () => money.setText(fmtMoney(counter.v)) });
      if (isWinner) {
        const crown = artImage(s, x, -80, 'crown').setScale(ART * 3);
        parts.push(crown);
        s.tweens.add({ targets: crown, y: y - 96, duration: 700, delay: 1000, ease: 'Bounce.out' });
        s.tweens.add({ targets: crown, angle: { from: -6, to: 6 }, duration: 700, yoyo: true, repeat: -1, delay: 1700, ease: 'Sine.inOut' });
      } else if (!tie) {
        parts.push(artImage(s, x + 48, y - 44, 'emote-angry'));
      }
    });

    const headline = w === null ? "IT'S A TIE!" : this.solo ? (w === 0 ? 'YOU WIN!' : 'BOT WINS!') : `P${w + 1} WINS!`;
    const head = text(s, CX, 110, headline, 64, css(winColor), FONT.title).setScale(5).setAlpha(0);
    parts.push(head);
    s.tweens.add({
      targets: head,
      scale: 1.3,
      alpha: 1,
      duration: 280,
      delay: 250,
      ease: 'Quad.in',
      onComplete: () => {
        onSlam();
        s.tweens.add({ targets: head, scale: 1.4, duration: 480, yoyo: true, repeat: -1, ease: 'Sine.inOut' });
      },
    });
    parts.push(text(s, CX, 604, 'R  next round (sides swap)        H  home', 16, '#ffcc3a'));
    this.results = s.add.container(0, 0, parts).setDepth(DEPTH.overlay + 2);
  }

  update(time: number): void {
    const screen = this.game.screen;
    const onTitle = screen === 'title';
    this.title.setVisible(onTitle);
    this.prompt.setVisible(onTitle);
    this.dim.setVisible(onTitle || screen === 'results' || screen === 'countdown' || this.paused);
    this.dim.setAlpha(this.paused ? 1 : screen === 'countdown' ? 0.25 : 1);
    this.dim.fillAlpha = screen === 'results' ? 0.82 : 0.6;
    this.hint.setVisible(screen === 'play' || screen === 'countdown');
    if (!onTitle) return;
    this.titleAnimals.forEach((a, i) => a.setY(snap(262 - Math.abs(Math.sin(time * 5 + i)) * 10)));
    for (const row of this.menuRows) {
      const sel = row.mode === settings.mode;
      const label = row.mode === '1p' ? '1 PLAYER  vs  BOT' : '2 PLAYERS';
      row.t.setText(sel ? `▶ ${label} ◀` : label).setColor(sel ? '#fff1bb' : INK);
      if (sel) this.selection.setY(row.t.y + 4);
    }
    const d = settings.difficulty;
    this.diffText.setVisible(settings.mode === '1p').setText(`◀  BOT: ${d.toUpperCase()}  ▶`);
    this.diffText.setColor(d === 'hard' ? '#8a3227' : d === 'easy' ? '#315f31' : INK);
  }
}

function buildRays(scene: Phaser.Scene): void {
  if (scene.textures.exists('rays')) return;
  const n = 240;
  makeTexture(scene, 'rays', n, n, (p) => {
    const c = n / 2;
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const dx = x + 0.5 - c;
        const dy = y + 0.5 - c;
        const r = Math.hypot(dx, dy);
        if (r > c || r < 14) continue;
        const a = Math.atan2(dy, dx);
        if (Math.floor(((a + Math.PI) / (Math.PI * 2)) * 24) % 2) continue;
        // Stepped fade toward the rim (pixel-art friendly).
        p.px(x, y, r < c * 0.5 ? '#ffffffff' : r < c * 0.75 ? '#ffffffaa' : '#ffffff55');
      }
    }
  });
}
