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
  // Voice lines from the Toss Zoo audio pack (Kenney Voiceover Pack, CC0).
  'voice-ready',
  'voice-3',
  'voice-2',
  'voice-1',
  'voice-go',
  'voice-time-over',
  'voice-you-win',
] as const;
export type SfxName = (typeof SFX)[number];

export const MUSIC = ['game-loop', 'title-loop', 'main-bgm', 'bgm-2', 'bgm-3'] as const;
export type MusicName = (typeof MUSIC)[number];

/** The background playlist on every screen. `BGM` starts it; the tracks then play in turn and loop. */
export const BGM: MusicName = 'main-bgm';
const PLAYLIST: MusicName[] = ['main-bgm', 'bgm-2', 'bgm-3'];

/**
 * SFX taken from the Toss Zoo audio pack (`assets/audio/pack/sfx/`). A name that is not listed here
 * keeps its original file in `assets/audio/sfx/`. Delete a line to go back to the original sound.
 */
const PACK_SFX: Partial<Record<SfxName, string>> = {
  throw: 'throw',
  'bounce-wall': 'bounce',
  'bounce-foam': 'bounce_crate',
  'hook-fire': 'claw_shoot',
  'hook-catch': 'claw_snap',
  freeze: 'ice',
  grill: 'fire',
  'blender-out': 'pop_land',
  serve: 'good_right_dish',
  coin: 'tip_coins',
  angry: 'angry_leave',
  'countdown-beep': 'tick',
  go: 'jingle_go',
  'time-up': 'jingle_time_up',
  'win-jingle': 'jingle_win',
  'ui-click': 'ui_click',
  pickup: 'ui_select',
  despawn: 'deny',
  'animal-squeak': 'monkey',
  'voice-ready': 'voice_ready',
  'voice-3': 'voice_3',
  'voice-2': 'voice_2',
  'voice-1': 'voice_1',
  'voice-go': 'voice_go',
  'voice-time-over': 'voice_time_over',
  'voice-you-win': 'voice_you_win',
};
const PACK_MUSIC: Partial<Record<MusicName, string>> = {
  'main-bgm': 'main-bgm', // MintoDog, "8bit Action Ending"
  'bgm-2': 'bgm-2', // MintoDog, "8bit Action Final Boss Battle"
  'bgm-3': 'bgm-3', // IndieDevs, "Pixel Paradise"
};

export function preloadAudio(load: Phaser.Loader.LoaderPlugin): void {
  for (const name of SFX) {
    const pack = PACK_SFX[name];
    load.audio(`sfx-${name}`, pack ? `assets/audio/pack/sfx/${pack}.mp3` : `assets/audio/sfx/${name}.mp3`);
  }
  for (const name of MUSIC) {
    const pack = PACK_MUSIC[name];
    load.audio(`music-${name}`, pack ? `assets/audio/pack/music/${pack}.mp3` : `assets/audio/music/${name}.mp3`);
  }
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
  demo = false;

  constructor(private sound: Phaser.Sound.BaseSoundManager) {}

  play(name: SfxName, opts: PlayOpts = {}): void {
    if (this.demo && name !== 'ui-click') return;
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
    if (name === BGM && this.musicName !== null && PLAYLIST.includes(this.musicName) && this.music?.isPlaying) return;
    this.music?.stop();
    this.music?.destroy();
    this.musicName = name;
    const inPlaylist = PLAYLIST.includes(name);
    this.music = this.sound.add(`music-${name}`, { loop: !inPlaylist, volume });
    if (inPlaylist) {
      const next = PLAYLIST[(PLAYLIST.indexOf(name) + 1) % PLAYLIST.length];
      this.music.once('complete', () => this.playMusic(next, volume));
    }
    this.music.play();
  }

  setMusicRate(rate: number): void {
    if (this.music && 'setRate' in this.music) (this.music as Phaser.Sound.WebAudioSound).setRate(rate);
  }

  say(line: string): void {
    const synth = window.speechSynthesis;
    if (this.demo || this.muted || !synth || !window.SpeechSynthesisUtterance || synth.speaking || synth.pending) return;
    const voice = new SpeechSynthesisUtterance(line);
    voice.lang = 'en-US';
    voice.rate = 1.22;
    voice.volume = 0.65;
    synth.speak(voice);
  }

  stopSpeech(): void {
    window.speechSynthesis?.cancel();
  }

  toggleMute(): void {
    this.muted = !this.muted;
    this.sound.mute = this.muted;
    if (this.muted) this.stopSpeech();
  }
}
