import type { AgentChoice } from './protocol.js';
export type HireSession = AgentChoice & {
  id: string;
  cwd: string;
  onFloor?: boolean;
  title: string;
  updatedAt: number;
  request: string;
  reply: string;
};
