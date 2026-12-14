import type { VtContinuation } from './vt-scanner.js';
export const TERMINAL_CHECKPOINT_FORMAT = 'ghostty-v1';
export type TerminalSnapshotPayload = { format: typeof TERMINAL_CHECKPOINT_FORMAT; data: string; graphics?: string; continuation?: VtContinuation } | { format?: 'text'; data: string; graphics?: never; continuation?: never };
export type TerminalSnapshot = TerminalSnapshotPayload & { cols: number; rows: number; shared?: boolean };
export type TerminalCheckpoint = Extract<TerminalSnapshot, { format: typeof TERMINAL_CHECKPOINT_FORMAT }>;
