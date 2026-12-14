import { isAgentEffort } from '../shared/protocol.js';
export const DROID_MODEL_MAX = 256;
export const isValidDroidModel = (value: unknown): value is string => (typeof value !== 'string' || value.length === 0 || value.length > DROID_MODEL_MAX ? false : /[\s\p{Cc}\p{Cf}]/u.test(value) ? false : true);
export const validateWorkerModel = (kind: 'agent' | 'shell', model: unknown): string | undefined =>
  model === undefined ? undefined : kind === 'shell' ? 'Shell workers do not have an agent model' : isValidDroidModel(model) ? undefined : 'Invalid Droid model (expected a model id without whitespace)';
export const validateWorkerEffort = (kind: 'agent' | 'shell', effort: unknown): string | undefined =>
  effort === undefined ? undefined : kind === 'shell' ? 'Shell workers do not have a reasoning effort' : isAgentEffort(effort) ? undefined : 'Invalid effort (expected low, medium, high, xhigh or max)';
