import type { Op } from '../../../shared/whiteboard';
export type ApplyBoardOps = (ops: Op[], what?: string) => Promise<boolean>;
