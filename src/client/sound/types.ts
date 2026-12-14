export type Pos = { x: number; y: number; z: number };
export type JukeboxPlay = { track: string; url?: string; startedAt: number; since: number };
export type Listener = Pos & { fx: number; fz: number };
export type AlertKind = 'needs_input' | 'done' | 'error';
export type Typist = { x: number; z: number; on: boolean; panner: PannerNode | null; next: number; left: number; word: number };
export type Buffers = { keys: AudioBuffer[]; spaces: AudioBuffer[]; mouse: AudioBuffer; steps: AudioBuffer[]; rustle: AudioBuffer; brown: AudioBuffer; white: AudioBuffer };
export type SynthKit = { ctx: AudioContext; ambience: AudioNode; buf: Buffers; count(what: string): void };
