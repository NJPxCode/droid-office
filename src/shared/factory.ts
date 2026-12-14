import type { FactoryCiState } from './factory-ci.js';
import { emptyCi } from './factory-ci.js';
import type { FactoryCloudState } from './factory-cloud.js';
import { emptyCloud } from './factory-cloud.js';
import type { FactoryComputersState } from './factory-computers.js';
import { emptyComputers } from './factory-computers.js';
import type { FactoryEnvironmentsState } from './factory-environments.js';
import { emptyEnvironments } from './factory-environments.js';
import type { FactorySessionsState } from './factory-sessions.js';
import { emptySessions } from './factory-sessions.js';
import type { FactoryWikiState } from './factory-wiki.js';
import { emptyWiki } from './factory-wiki.js';
import { emptyLimits, type FactoryLimitsState } from './factory-limits.js';
export const FACTORY_KEYS_URL = 'https://app.factory.ai/settings/api-keys';
export type FactoryFeatureId = 'computers' | 'environments' | 'sessions' | 'ci' | 'wiki' | 'cloud' | 'limits';
const FACTORY_FEATURES: readonly FactoryFeatureId[] = ['computers', 'environments', 'sessions', 'ci', 'wiki', 'cloud', 'limits'];
export const isFactoryFeature = (v: unknown): v is FactoryFeatureId => typeof v === 'string' && (FACTORY_FEATURES as readonly string[]).includes(v);
export type FactoryGroup = 'computers' | 'environments' | 'sessions' | 'ci' | 'wiki' | 'organization' | 'serviceAccounts';
export const FACTORY_GROUPS: readonly { id: FactoryGroup; label: string }[] = [
  { id: 'computers', label: 'Droid Computers' },
  { id: 'environments', label: 'Environments' },
  { id: 'sessions', label: 'Droid sessions' },
  { id: 'ci', label: 'CI automations' },
  { id: 'wiki', label: 'AutoWiki' },
  { id: 'organization', label: 'Organization' },
  { id: 'serviceAccounts', label: 'Service accounts' },
];
export type FactoryCapabilityStatus = 'ok' | 'denied' | 'checking' | 'error';
export type FactoryCapability = { group: FactoryGroup; status: FactoryCapabilityStatus; reason?: string; detail?: string; httpStatus?: number; checkedAt?: number };
export type FactoryAccount = { id?: string; name: string; email?: string };
export type FactoryConnection = {
  connected: boolean;
  fingerprint?: string;
  account?: FactoryAccount;
  members?: number;
  membersMore?: boolean;
  by?: string;
  at?: number;
  capabilities: FactoryCapability[];
  checkedAt?: number;
  checking?: boolean;
  rejected?: string;
};
export type FactoryState = {
  connection: FactoryConnection;
  computers: FactoryComputersState;
  environments: FactoryEnvironmentsState;
  sessions: FactorySessionsState;
  ci: FactoryCiState;
  wiki: FactoryWikiState;
  cloud: FactoryCloudState;
  limits: FactoryLimitsState;
};
export const emptyFactoryState = (): FactoryState => ({
  connection: { connected: false, capabilities: [] },
  computers: emptyComputers(),
  environments: emptyEnvironments(),
  sessions: emptySessions(),
  ci: emptyCi(),
  wiki: emptyWiki(),
  cloud: emptyCloud(),
  limits: emptyLimits(),
});
export const capabilityOf = (conn: FactoryConnection, group: FactoryGroup): FactoryCapability | undefined => conn.capabilities.find((c) => c.group === group);
export const factoryCan = (conn: FactoryConnection, group: FactoryGroup): boolean => (!conn.connected || conn.rejected ? false : capabilityOf(conn, group)?.status !== 'denied');
