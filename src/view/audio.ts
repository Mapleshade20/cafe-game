import Phaser from 'phaser';

export const SFX = [
  'throw',
  'bounce-wall',
  'bounce-foam',
  'hook-fire',
  'hook-catch',
  'freeze',
  'grill',
  'blender-in',
  'blender-run',
  'blender-out',
  'serve',
  'coin',
  'angry',
  'countdown-beep',
  'go',
  'time-up',
  'win-jingle',
  'charge',
  'ui-click',
  'pickup',
  'despawn',
  'animal-squeak',
  'animal-chirp',
] as const;
export type SfxName = (typeof SFX)[number];

export const MUSIC = ['game-loop', 'title-loop'] as const;
export type MusicName = (typeof MUSIC)[number];

export function preloadAudio(load: Phaser.Loader.LoaderPlugin): void {
  for (const name of SFX) load.audio(`sfx-${name}`, `assets/audio/sfx/${name}.mp3`);
  for (const name of MUSIC) load.audio(`music-${name}`, `assets/audio/music/${name}.mp3`);
}

interface PlayOpts {
  volume?: number;
  /** Playback rate; 1 = original pitch. */
  rate?: number;
  /** Random ± spread added to the rate so repeated sounds don't feel robotic. */
  jitter?: number;
  /** Skip if the same sound played less than this many ms ago (bounce spam). */
  minGapMs?: number;
}

/**
 * Thin wrapper over the global Phaser sound manager. It lives across scene restarts, so the music
 * keeps playing between rounds.
 */
export class Audio {
  private last = new Map<SfxName, number>();
  private music: Phaser.Sound.BaseSound | null = null;
  private musicName: MusicName | null = null;
  muted = false;

  constructor(private sound: Phaser.Sound.BaseSoundManager) {}

  play(name: SfxName, opts: PlayOpts = {}): void {
    const now = performance.now();
    if (opts.minGapMs && now - (this.last.get(name) ?? -Infinity) < opts.minGapMs) return;
    this.last.set(name, now);
    const rate = (opts.rate ?? 1) + (opts.jitter ? (Math.random() * 2 - 1) * opts.jitter : 0);
    this.sound.play(`sfx-${name}`, { volume: opts.volume ?? 0.6, rate });
  }

  /** A looping effect owned by the caller (e.g. the blender motor). */
  loop(name: SfxName, volume: number): Phaser.Sound.BaseSound {
    return this.sound.add(`sfx-${name}`, { loop: true, volume });
  }

  playMusic(name: MusicName, volume = 0.35): void {
    if (this.musicName === name && this.music?.isPlaying) return;
    this.music?.stop();
    this.music?.destroy();
    this.musicName = name;
    this.music = this.sound.add(`music-${name}`, { loop: true, volume });
    this.music.play();
  }

  setMusicRate(rate: number): void {
    if (this.music && 'setRate' in this.music) (this.music as Phaser.Sound.WebAudioSound).setRate(rate);
  }

  toggleMute(): void {
    this.muted = !this.muted;
    this.sound.mute = this.muted;
  }
}
