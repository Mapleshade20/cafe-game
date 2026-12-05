import Phaser from 'phaser';
import { CANVAS } from './sim/config';
import { onKey } from './input';
import { createTuningPanel } from './tuning';
import { BootScene } from './view/BootScene';
import { PlayScene } from './view/PlayScene';
import { COLORS } from './view/theme';

const game = new Phaser.Game({
  type: Phaser.WEBGL,
  parent: 'app',
  width: CANVAS.w,
  height: CANVAS.h,
  backgroundColor: COLORS.backdrop,
  pixelArt: true,
  // We size the canvas ourselves (see fitCanvas) so art pixels land on whole device pixels.
  scale: { mode: Phaser.Scale.NONE },
  audio: { disableWebAudio: false },
  scene: [BootScene, PlayScene],
});

/**
 * Pixel art only stays crisp when every art pixel (2 canvas px) covers a whole number of device
 * pixels, so the canvas scale snaps to half-steps of device pixels instead of filling the window.
 */
function fitCanvas(): void {
  const dpr = window.devicePixelRatio || 1;
  const fit = Math.min((window.innerWidth * dpr) / CANVAS.w, (window.innerHeight * dpr) / CANVAS.h);
  const snapped = fit >= 1 ? Math.floor(fit * 2) / 2 : fit;
  game.scale.setZoom(snapped / dpr);
}
window.addEventListener('resize', fitCanvas);
game.events.once(Phaser.Core.Events.READY, fitCanvas);

const play = () => game.scene.getScene('play') as PlayScene;
const tuning = createTuningPanel(() => play().sim);
onKey((code) => code === 'Backquote' && tuning.toggle());

if (import.meta.env.DEV) {
  // Handle for driving the game from DevTools / CDP during development.
  (window as unknown as { __zoo: unknown }).__zoo = {
    get game() {
      return play().sim;
    },
    phaser: game,
  };
}
