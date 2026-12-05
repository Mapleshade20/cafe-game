// Colors are 0xRRGGBB numbers for Phaser; `css()` converts for text styles and canvas drawing.

export const COLORS = {
  backdrop: 0x1f2a30,
  wall: 0x3d8f8a,
  wallDark: 0x2c6b67,
  wallLight: 0x5fb3ac,
  hud: 0x24474a,

  floorA: 0xf7f0e3,
  floorB: 0xefe4d0,
  planksA: 0xe8c592,
  planksB: 0xdcb37b,
  planksLine: 0xc49862,

  ink: 0x2b2a27,
  inkSoft: 0x6d6a62,
  white: 0xffffff,
  cream: 0xfffaf0,

  players: [0xf0506e, 0x3d82f5] as const,
  playersDark: [0xb8324c, 0x2557b8] as const,
  playersLight: [0xffd6de, 0xd4e4ff] as const,

  temp: { plain: 0xfffaf0, iced: 0xbfe6ff, grilled: 0xffb45e },
  tempEdge: { plain: 0xd9cfbd, iced: 0x5aaee8, grilled: 0xd9732a },

  ice: 0x7cc8ff,
  iceDeep: 0x2f7fe0,
  fire: 0xff7a2a,
  fireHot: 0xffd04a,
  grillIron: 0x3a302c,

  foam: 0xffb7c9,
  foamDark: 0xe98aa3,

  gold: 0xffc93c,
  good: 0x4fc265,
  mid: 0xf2b632,
  bad: 0xea4a3a,
  blend: 0x56d48a,
};

export function css(c: number): string {
  return `#${c.toString(16).padStart(6, '0')}`;
}

export const FONT = {
  /** Kenney Mini: 1 font pixel = 1 screen px at 16px; use 32px for art-scale (2×) text. */
  pixel: 'KenneyMini, monospace',
  /** Uppercase-only blocky face for headlines. */
  title: 'KenneyMiniSquare, monospace',
};

/** Depth layers, low to high. */
export const DEPTH = {
  floor: 0,
  zones: 10,
  stations: 20,
  shadows: 25,
  foams: 30,
  blender: 35,
  aim: 40,
  items: 50,
  customers: 60,
  bubbles: 65,
  walls: 70,
  players: 80,
  hook: 85,
  fx: 90,
  floats: 95,
  hud: 100,
  overlay: 200,
};
