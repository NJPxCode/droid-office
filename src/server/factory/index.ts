import type { FactoryState } from '../../shared/factory.js';
import type { FactoryLimitsState } from '../../shared/factory-limits.js';
import { isFactoryFeature } from '../../shared/factory.js';
import type { ClientMsg, ServerMsg } from '../../shared/protocol.js';
import { CiFeature } from './ci.js';
import { mountCloud } from './cloud.js';
import { ComputersFeature } from './computers.js';
import { EnvironmentsFeature } from './environments.js';
import { LIMITS_RECHECK_MS, LimitsFeature } from './limits.js';
import { FactoryOffice } from './office.js';
import { FactoryRegistry } from './registry.js';
import { SessionsFeature, type OfficeSessionRef } from './sessions.js';
import { WikiFeature, type WikiOptions } from './wiki.js';
export { sendDownload } from './feature.js';
export type FactoryMsg = Extract<ClientMsg, { t: `factory.${string}` }>;
export type MountOptions = {
  dataDir: string;
  broadcast(state: FactoryState): void;
  toast(text: string, level?: 'info' | 'warn' | 'error'): void;
  fetchImpl?: typeof fetch;
  base?: string;
  cloud?: Parameters<typeof mountCloud>[1];
  officeSessions?: () => OfficeSessionRef[];
  hostedWorkers?: () => boolean;
  onLimits?: (limits: FactoryLimitsState) => void;
  wiki?: Pick<WikiOptions, 'floors' | 'runner'>;
};
export function mountFactory(opts: MountOptions) {
  const office = new FactoryOffice(opts.dataDir, { fetchImpl: opts.fetchImpl, base: opts.base });
  const registry = new FactoryRegistry({ link: office, broadcast: opts.broadcast, toast: opts.toast });
  void (registry.register((h) => new ComputersFeature(h)), registry.register((h) => new EnvironmentsFeature(h)));
  void (registry.register((h) => new SessionsFeature(h, { dataDir: opts.dataDir, officeSessions: opts.officeSessions })), registry.register((h) => new CiFeature(h)));
  registry.register((h) => new LimitsFeature(h, { hostedWorkers: opts.hostedWorkers, onLimits: opts.onLimits }));
  const wiki = registry.register((h) => new WikiFeature(h, { ...opts.wiki, key: () => office.key(), fetchImpl: opts.fetchImpl, base: opts.base })) as WikiFeature;
  const cloud = opts.cloud && mountCloud(registry, { ...opts.cloud, key: () => office.key() });
  void ((office.onChange = () => (registry.connectionChanged(), cloud?.feature.connectionChanged())), registry.start(), void office.check());
  let rechecking: Promise<void> | undefined;
  let recheckedAt: number | undefined;
  const recheckLimits = (force = false): Promise<void> => {
    if (!office.client()) return Promise.resolve();
    if (rechecking) return rechecking;
    const now = Date.now();
    return !force && recheckedAt !== undefined && now - recheckedAt < LIMITS_RECHECK_MS ? Promise.resolve() : ((recheckedAt = now), (rechecking = registry.recheck('limits').finally(() => (rechecking = undefined))));
  };
  const message = (client: string, who: string, msg: FactoryMsg, reply: (msg: ServerMsg) => void) => {
    if (msg.t === 'factory.connect') {
      const was = office.connection().fingerprint;
      void office.connect(typeof msg.key === 'string' ? msg.key.slice(0, 600) : '', who).then((error) => {
        reply({ t: 'factory.setup', ok: !error, ...(error ? { error } : {}) });
        if (error) return;
        const conn = office.connection();
        if (was && was !== conn.fingerprint) registry.keyReplaced();
        void (console.log(`  ${who} connected the office to Factory (${conn.account?.email ?? conn.fingerprint})`), opts.toast(`🏭 ${who} connected the office to Factory`));
      });
    } else if (msg.t === 'factory.disconnect' && office.connection().connected) void (office.disconnect(), console.log(`  ${who} disconnected the office from Factory`), opts.toast(`${who} disconnected the office from Factory`));
    else if (msg.t === 'factory.refresh') {
      if (msg.feature === undefined) void (void office.check(), registry.refresh());
      else if (isFactoryFeature(msg.feature)) registry.refresh(msg.feature);
    } else if (msg.t === 'factory.watch' && isFactoryFeature(msg.feature)) registry.watch(client, msg.feature, msg.on === true);
  };
  return { office, registry, cloud, state: () => registry.state(), recheckLimits, message, drop: (c: string) => registry.drop(c), stop: () => (wiki.stop(), cloud?.feature.stop(), registry.stop()) };
}
