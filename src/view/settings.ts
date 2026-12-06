import type { Difficulty } from '../sim/ai';

/** Home-screen choices; module state so they survive scene restarts between rounds. */
export const settings: { mode: '1p' | '2p'; difficulty: Difficulty } = {
  mode: '1p',
  difficulty: 'normal',
};

export const DIFFICULTIES: Difficulty[] = ['easy', 'normal', 'hard'];
