import Phaser from 'phaser';
import { onKey, readInputs } from '../input';
import { Bot } from '../sim/ai';
import { PHYSICS } from '../sim/config';
import { generateLevel, mulberry32 } from '../sim/level';
import type { Customer } from '../sim/customers';
import type { GameEvent } from '../sim/events';
import { Game, type Screen } from '../sim/game';
import type { Item, PlayerId } from '../sim/items';
import type { RawBase } from '../sim/recipes';
import { BASE_INFO, dishMatches, isRawBase } from '../sim/recipes';
import { Audio, BGM } from './audio';
import { CustomerViews } from './customers';
import { Fx } from './fx';
import { Hud } from './hud';
import { ItemSprites } from './items';
import { Overlays } from './overlays';
import { artImage, snap } from './pixel';
import { PlayerView } from './players';
import { LIQUID, Stage } from './stage';
import { settings } from './settings';
import { COLORS, DEPTH } from './theme';

const STEP = PHYSICS.stepMs / 1000;
const TEMP_TRAIL = { plain: 0xfff4dc, iced: 0xbfe6ff, grilled: 0xffb45e };

interface Snap {
  x: number;
  y: number;
}

let audio: Audio | null = null;

/** One round on screen. `scene.restart` builds a fresh Game + view for every round. */
export class PlayScene extends Phaser.Scene {
  sim!: Game;
  private fx!: Fx;
  private items!: ItemSprites;
  private stage!: Stage;
  private playerViews!: PlayerView[];
  private customers!: CustomerViews;
  private hud!: Hud;
  private overlays!: Overlays;

  private acc = 0;
  /** Seconds of hit-stop left: the simulation pauses, effects keep animating. */
  private hitStop = 0;
  private prevItems = new Map<Item, Snap>();
  private prevFoams = new Map<number, Snap>();
  private prevCustomers = new Map<Customer, Snap>();
  private prevAim: number[] = [];
  private prevHook: (number | null)[] = [];
  /** Last rendered charge per player, to fire the charge-start / fully-charged sounds. */
  private lastCharge: (number | null)[] = [null, null];
  private unsubscribe: (() => void) | null = null;
  private bot: Bot | null = null;
  private demoPilot: Bot | null = null;
  private seed = 0;
  /** Pause freezes the simulation; overlays and music keep running. */
  paused = false;

  constructor() {
    super('play');
  }

  init(data: { round?: number; screen?: Screen; seed?: number }): void {
    // A fresh random level every round; a mid-round restart (R) passes the same seed back.
    const screen = data.screen ?? 'title';
    const demo = screen === 'title';
    this.seed = data.seed ?? (demo ? 32 : Math.floor(Math.random() * 2 ** 31));
    this.sim = new Game(data.round ?? 0, demo ? 'play' : screen, generateLevel(this.seed), demo ? mulberry32(32) : Math.random);
    this.demoPilot = demo ? new Bot(this.sim, 0, 'normal', mulberry32(1)) : null;
    this.bot = demo ? new Bot(this.sim, 1, 'hard', mulberry32(2)) : settings.mode === '1p' ? new Bot(this.sim, 1, settings.difficulty) : null;
    this.paused = false;
    this.acc = 0;
    this.hitStop = 0;
    this.prevItems.clear();
    this.prevFoams.clear();
    this.prevCustomers.clear();
    this.prevAim = [];
    this.prevHook = [];
    this.lastCharge = [null, null];
  }

  create(): void {
    audio ??= new Audio(this.sound);
    audio.demo = !!this.demoPilot;
    audio.setMusicRate(1);
    this.cameras.main.setBackgroundColor(COLORS.backdrop);
    this.fx = new Fx(this);
    this.items = new ItemSprites(this);
    this.stage = new Stage(this, this.sim, audio.loop('blender-run', this.demoPilot ? 0 : 0.25));
    this.playerViews = this.sim.players.map((p) => new PlayerView(this, p));
    this.customers = new CustomerViews(this);
    this.hud = new Hud(this, this.sim, (s) => audio!.play('countdown-beep', { volume: 0.25, rate: s <= 3 ? 1.5 : 1.2 }), this.demoPilot ? 'demo' : this.bot ? 'solo' : 'duo');
    this.overlays = new Overlays(this, this.sim, this.bot !== null, (key) => this.onKey(key));

    if (this.demoPilot) audio.playMusic(BGM, 0.3);

    this.unsubscribe = onKey((code) => this.onKey(code));
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.unsubscribe?.();
      audio?.stopSpeech();
      this.stage.destroy();
    });
  }

  private onKey(code: string): void {
    const g = this.sim;
    if (code === 'KeyM') audio?.toggleMute();
    if (this.demoPilot) {
      const action = this.overlays.menuKey(code);
      if (action) audio?.play('ui-click', { rate: action === 'start' ? 0.8 : 1.2 });
      // The bot (or not) is chosen on the home screen, so start a fresh scene with that mode.
      if (action === 'start') this.scene.restart({ round: 0, screen: 'countdown' });
      return;
    }
    const inRound = g.screen === 'play' || g.screen === 'countdown';
    if (inRound && (code === 'KeyP' || code === 'Escape')) {
      this.paused = !this.paused;
      this.overlays.setPaused(this.paused);
      audio?.play('ui-click');
      return;
    }
    if (code === 'KeyR' && g.screen === 'results') {
      this.scene.restart({ round: g.round + 1, screen: 'countdown' });
    } else if (code === 'KeyR' && inRound) {
      // Mid-round restart for when the field gets jammed: same sides, same level.
      this.scene.restart({ round: g.round, screen: 'countdown', seed: this.seed });
    } else if ((code === 'KeyH' && (this.paused || g.screen === 'results')) || (code === 'Escape' && g.screen === 'results')) {
      audio?.playMusic(BGM, 0.3);
      this.scene.restart({ screen: 'title' });
    }
  }

  private inputs(): ReturnType<typeof readInputs> {
    const [a, b] = readInputs();
    if (this.demoPilot) return [this.demoPilot.input(STEP), this.bot!.input(STEP)];
    if (!this.bot) return [a, b];
    // Solo: either key set drives P1, the bot drives P2.
    const p1 = { turn: Math.sign(a.turn + b.turn), throwHeld: a.throwHeld || b.throwHeld, hook: a.hook || b.hook, cycle: a.cycle || b.cycle };
    return [p1, this.bot.input(STEP)];
  }

  update(_time: number, deltaMs: number): void {
    const dt = Math.min(0.1, deltaMs / 1000);
    const time = this.time.now / 1000;
    const g = this.sim;

    if (this.paused) {
      readInputs(); // swallow presses made while paused
    } else if (this.hitStop > 0) {
      this.hitStop -= dt;
    } else {
      this.acc += Math.min(0.25, dt);
      while (this.acc >= STEP) {
        this.capture();
        g.tick(STEP, this.inputs());
        this.acc -= STEP;
      }
    }
    for (const e of g.drainEvents()) this.handle(e);
    const alpha = this.hitStop > 0 ? 1 : this.acc / STEP;

    this.items.beginFrame();
    this.stage.update(dt, time, Math.max(0, g.now - (1 - alpha) * STEP), (id, x, y) => lerp(this.prevFoams.get(id), x, y, alpha));

    // Field items.
    const queued = g.customers.list.filter((c) => c.state === 'queue');
    for (const item of g.items.list) {
      const b = item.body!;
      const p = lerp(this.prevItems.get(item), b.position.x, b.position.y, alpha);
      const s = this.items.place(item, p.x, p.y, DEPTH.items + p.y / 1000);
      s.lift = 0;
      s.wanted = queued.some((c) => dishMatches(c.dish, item.base, item.temp));
      s.blink = g.items.blinkPhase(item, g.now);
      const speed = Math.hypot(b.velocity.x, b.velocity.y) * PHYSICS.substeps;
      if (speed > 7 && Math.random() < 0.8) {
        this.fx.trail.setParticleTint(TEMP_TRAIL[item.temp]);
        this.fx.trail.emitParticleAt(snap(p.x), snap(p.y));
      }
    }

    // Blender contents orbit inside the jar.
    g.blenders.forEach((blender, b) => {
      const c = this.stage.blenderCenters[b];
      blender.contents.forEach((item, i) => {
        const a = time * (blender.state === 'blending' ? 14 : 2) + i * Math.PI;
        this.items.place(item, c.x + Math.cos(a) * 8, c.y + Math.sin(a) * 8, DEPTH.blender + 2, 0.5);
      });
    });

    this.playerViews.forEach((v, i) => {
      const p = g.players[i];
      const before = this.lastCharge[i];
      if (p.charge !== null && before === null) audio?.play('charge', { volume: 0.25, rate: 0.9 });
      if (p.charge === 1 && before !== null && before < 1) audio?.play('pickup', { volume: 0.35, rate: 1.8 });
      this.lastCharge[i] = p.charge;
      const aim = this.prevAim[i] === undefined ? p.angle : lerpAngle(this.prevAim[i], p.angle, alpha);
      const prevHook = this.prevHook[i];
      const hookLen = p.hook ? (prevHook === null || prevHook === undefined ? p.hook.length : prevHook + (p.hook.length - prevHook) * alpha) : null;
      v.update(dt, time, g, this.items, aim, hookLen);
    });

    this.customers.update(dt, time, g, this.items, (c) => lerp(this.prevCustomers.get(c), c.x, c.y, alpha));
    this.items.endFrame(dt, time);
    this.hud.update(dt, time);
    this.overlays.update(!!this.demoPilot);

    if (!this.demoPilot && g.screen === 'play') audio?.setMusicRate(g.rushHour ? 1.12 : 1);
  }

  /** Remember pre-tick positions so rendering can interpolate between fixed steps. */
  private capture(): void {
    const g = this.sim;
    this.prevItems.clear();
    for (const item of g.items.list) this.prevItems.set(item, { x: item.body!.position.x, y: item.body!.position.y });
    for (const f of g.world.foams) this.prevFoams.set(f.id, { x: f.position.x, y: f.position.y });
    this.prevCustomers.clear();
    for (const c of g.customers.list) this.prevCustomers.set(c, { x: c.x, y: c.y });
    this.prevAim = g.players.map((p) => p.angle);
    this.prevHook = g.players.map((p) => p.hook?.length ?? null);
  }

  private handle(e: GameEvent): void {
    const a = audio!;
    const fx = this.fx;
    switch (e.type) {
      case 'countdown':
        a.play('countdown-beep', { volume: 0.5 });
        if (e.n === 3) a.play('voice-3', { volume: 0.8 });
        else if (e.n === 2) a.play('voice-2', { volume: 0.8 });
        else if (e.n === 1) a.play('voice-1', { volume: 0.8 });
        this.overlays.beat(String(e.n));
        break;
      case 'go':
        a.play('go', { volume: 0.7 });
        a.play('voice-go', { volume: 0.8 });
        this.overlays.beat('GO!');
        fx.flash(0xfff4dc, 0.25);
        a.playMusic(BGM, 0.32);
        break;
      case 'rushHour':
        a.say('Rush hour! Double tips!');
        this.stage.setRush();
        break;
      case 'timeUp': {
        if (this.demoPilot) {
          this.scene.restart({ screen: 'title' });
          break;
        }
        a.setMusicRate(1);
        a.play('time-up', { volume: 0.7 });
        a.play('voice-time-over', { volume: 0.8 });
        const w = this.sim.winner;
        const tint = w === null ? [0xffcc3a, 0xffffff] : [COLORS.players[w], 0xffcc3a, 0xffffff];
        this.overlays.showResults(() => {
          a.play('win-jingle', { volume: 0.7 });
          a.play('voice-you-win', { volume: 0.8 });
          fx.shake(10, 260);
          fx.flash(0xffffff, 0.5, 220);
          for (let i = 0; i < 6; i++) {
            this.time.delayedCall(i * 180, () => fx.burst(fx.confetti, { x: 160 + i * 192, y: 120 }, 36, tint));
          }
        });
        a.playMusic(BGM, 0.3);
        break;
      }
      case 'throw': {
        a.play('throw', { rate: 0.85 + e.power * 0.5, jitter: 0.05, volume: 0.4 + e.power * 0.3 });
        this.playerViews[e.player].onThrow(e.power);
        fx.burst(fx.dust, e.at, 3 + Math.round(e.power * 5));
        if (e.power > 0.85) fx.shake(3, 80);
        break;
      }
      case 'restock': {
        a.play('pickup', { volume: 0.2, jitter: 0.08 });
        const hand = this.sim.players[e.player].hand;
        if (hand) this.items.get(hand).pop = 1;
        break;
      }
      case 'cycle': {
        if (!this.demoPilot) a.play('ui-click', { volume: 0.4, jitter: 0.05 });
        this.playerViews[e.player].onCycle();
        const hand = this.sim.players[e.player].hand;
        if (hand) this.items.get(hand).pop = 1;
        break;
      }
      case 'hit': {
        const k = Math.min(1, e.speed / 14);
        if (e.speed < 0.8) break;
        this.items.peek(e.item)?.hit(e.normal.x, e.normal.y, k);
        if (e.surface === 'foam' && e.obstacle !== 'heavy') {
          a.play(e.obstacle === 'brittle' ? 'bounce-wall' : 'bounce-foam', { volume: 0.2 + k * 0.4, jitter: 0.1, minGapMs: 60 });
          this.stage.kickHay(e.bodyId, 0.4 + k * 0.6);
          fx.burst(fx.dust, e.at, 2 + Math.round(k * 5), [0xf5d673, 0xe0b245]);
        } else {
          a.play('bounce-wall', { volume: 0.1 + k * 0.4, jitter: 0.12, minGapMs: 45, rate: e.surface === 'item' ? 1.3 : 1 });
          fx.burst(fx.dust, e.at, 1 + Math.round(k * 4), [0xf3e6cc, 0xffffff]);
          if (e.surface === 'blender') {
            const i = this.sim.world.blenderBodies.findIndex((b) => b.id === e.bodyId);
            this.stage.kickBlender(i, 0.3 + k * 0.5);
          }
        }
        if (k > 0.8) fx.shake(2, 60);
        break;
      }
      case 'temp': {
        const s = this.items.peek(e.item);
        if (s) s.pop = 1;
        if (e.temp === 'iced') {
          a.play('freeze', { volume: 0.45, jitter: 0.08, minGapMs: 40 });
          fx.burst(fx.snow, e.at, 12);
        } else {
          a.play('grill', { volume: 0.5, jitter: 0.08, minGapMs: 40 });
          fx.burst(fx.sparks, e.at, 14);
          fx.burst(fx.flames, e.at, 6);
        }
        break;
      }
      case 'absorb':
        a.play('blender-in', { volume: 0.6, jitter: 0.08 });
        fx.burst(fx.juice, e.at, 10, isRawBase(e.item.base) ? LIQUID[e.item.base as RawBase] : 0x9c8b6a);
        this.stage.kickBlender(e.blender, 1);
        break;
      case 'eject': {
        a.play('blender-out', { volume: 0.7 });
        const s = this.items.peek(e.item) ?? this.items.get(e.item);
        s.pop = 1;
        fx.burst(fx.juice, e.at, 12, 0xffffff);
        this.stage.kickBlender(e.blender, 1);
        if (e.blended) {
          fx.burst(fx.sparkle, e.at, 8);
          if (e.item.base === 'goop') fx.callout('KITCHEN WAR CRIME!', '#ffe684');
          else if (e.item.owner === 'shared') fx.callout('UNEXPECTED TEAMWORK?!', '#ffdaec');
          else fx.float(e.at.x, e.at.y - 30, BASE_INFO[e.item.base].name, 0xfff4dc);
        }
        break;
      }
      case 'shatter':
        a.play('despawn', { volume: 0.7, rate: 0.6 });
        a.play('bounce-wall', { volume: 0.6, rate: 0.7 });
        this.stage.shatter(e.bodyId);
        fx.callout('WALL? WHAT WALL?', '#ffd097');
        fx.burst(fx.juice, e.at, 22, [0xd9774a, 0xa8502a, 0xf29a6a]);
        fx.burst(fx.dust, e.at, 10);
        fx.shake(4, 120);
        break;
      case 'despawn':
        a.play('despawn', { volume: 0.2 });
        fx.burst(fx.dust, e.at, 6);
        break;
      case 'hookFire':
        a.play('hook-fire', { volume: 0.4, jitter: 0.05 });
        break;
      case 'hookCatch': {
        a.play('hook-catch', { volume: 0.6 });
        if (e.stolen) {
          this.hitStop = Math.max(this.hitStop, 0.03);
          fx.shake(4, 90);
          fx.callout('YOINK! STOLEN!', '#ffdf77');
          a.say('Yoink!');
        }
        fx.burst(fx.sparkle, e.at, 5);
        const s = this.items.peek(e.item);
        if (s) s.pop = 1;
        break;
      }
      case 'hookBlocked':
        a.play('bounce-wall', { volume: 0.25, rate: 1.6 });
        fx.burst(fx.dust, e.at, 3);
        break;
      case 'hookReturn':
        if (e.caught) a.play('pickup', { volume: 0.4, rate: 1.2 });
        break;
      case 'claim':
        a.play(e.customer.animal === 'penguin' ? 'animal-chirp' : 'animal-squeak', { volume: 0.4, jitter: 0.1 });
        this.customers.onClaim(e.customer);
        break;
      case 'serve':
        this.onServe(e);
        break;
      case 'angry': {
        const c = e.customer;
        a.play('angry', { volume: 0.6 });
        fx.burst(fx.steam, { x: c.x, y: c.y - 40 }, 14);
        fx.float(c.x, c.y - 60, '-$3 each', COLORS.bad);
        this.hud.hurt(0);
        this.hud.hurt(1);
        fx.shake(5, 160);
        break;
      }
    }
  }

  private onServe(e: Extract<GameEvent, { type: 'serve' }>): void {
    const a = audio!;
    const fx = this.fx;
    const c = e.customer;
    a.play('serve', { volume: 0.7 });
    a.play(c.animal === 'penguin' ? 'animal-chirp' : 'animal-squeak', { volume: 0.5, rate: 1.2 });
    fx.burst(fx.confetti, e.at, 26);
    fx.burst(fx.hearts, { x: c.x, y: c.y - 50 }, 6);
    fx.burst(fx.sparkle, e.at, 8);
    fx.shake(4, 120);
    this.hitStop = 0.07;

    const shared = e.item.owner === 'shared';
    e.tip.split.forEach((amount, idx) => {
      if (amount <= 0) return;
      const id = idx as PlayerId;
      const dx = shared ? (id === 0 ? -40 : 40) : 0;
      fx.float(c.x + dx, c.y - 70, `+$${amount % 1 ? amount.toFixed(1) : amount}`, COLORS.players[id], { size: 32 });
      this.flyCoins(id, amount, { x: c.x + dx, y: c.y - 60 });
    });
    if (e.tip.fast) fx.float(c.x, c.y - 112, 'SPEEDY +50%', COLORS.gold, { delay: 200 });
  }

  /** Coins arc from the animal to the player's money counter; each landing ticks the counter. */
  private flyCoins(id: PlayerId, amount: number, from: Snap): void {
    const n = Phaser.Math.Clamp(Math.round(amount / 2), 2, 7);
    const to = this.hud.coinTarget(id);
    this.hud.addInFlight(id, amount);
    for (let i = 0; i < n; i++) {
      const coin = artImage(this, from.x, from.y, 'p-coin').setDepth(DEPTH.hud + 5);
      const spreadX = from.x + Phaser.Math.Between(-40, 40);
      const spreadY = from.y - Phaser.Math.Between(20, 60);
      this.tweens.chain({
        targets: coin,
        tweens: [
          { x: spreadX, y: spreadY, duration: 200, ease: 'Quad.out' },
          { x: to.x, y: to.y, duration: 380 + i * 40, ease: 'Cubic.in' },
        ],
        delay: i * 45,
        onComplete: () => {
          coin.destroy();
          this.hud.landCoin(id, amount / n);
          audio!.play('coin', { volume: 0.25, rate: 1 + i * 0.06 });
        },
      });
    }
  }
}

function lerp(prev: Snap | undefined, x: number, y: number, t: number): Snap {
  if (!prev) return { x, y };
  return { x: prev.x + (x - prev.x) * t, y: prev.y + (y - prev.y) * t };
}

function lerpAngle(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

