import { monitorEventLoopDelay } from 'node:perf_hooks';
import { formatWithOptions } from 'node:util';
import type { EventInput, TelemetryStore } from './store.js';

export function observeDiagnostics(store: TelemetryStore, counts: () => { clients: number; workers: number }, record: (input: EventInput) => void) {
  const delay = monitorEventLoopDelay();
  delay.enable();
  const timer = setInterval(() => {
    const d = { ...counts(), eventLoopP99Ms: delay.percentile(99) / 1e6, rssMB: process.memoryUsage.rss() / 1024 ** 2, queueDepth: store.depth, dropped: store.dropped };
    delay.reset();
    store.record({ src: 'server', surface: 'office', type: 'perf.sample', d });
  }, 60_000).unref();
  const problem = (where: string, args: unknown[]): EventInput => {
    const error = args.find((v) => v instanceof Error) ?? new Error(where);
    const message = formatWithOptions({ depth: null, maxStringLength: null, maxArrayLength: null, customInspect: false }, ...args);
    return { src: 'server', surface: 'office', type: 'server.error', d: { where, name: error.name, message, stack: error.stack, args } };
  };
  const original = { error: console.error, warn: console.warn };
  for (const level of ['error', 'warn'] as const) {
    console[level] = (...args: unknown[]) => {
      original[level](...args);
      record(problem(args[0] === 'droid-office: unhandled rejection' ? 'unhandledRejection' : `console.${level}`, args));
    };
  }
  const fatal = (err: Error, origin: string) => store.fatal(problem(origin, [err]));
  const desktop = (value: unknown) => {
    if (!value || typeof value !== 'object') return;
    const { t, surface, kind, reason, stack } = value as Record<string, unknown>;
    if (t !== 'desktop.error' || (surface !== 'mac' && surface !== 'mac-companion') || typeof kind !== 'string' || typeof reason !== 'string') return;
    store.record({ src: 'desktop', surface, type: 'desktop.error', d: { kind, reason, stack } });
  };
  process.on('uncaughtExceptionMonitor', fatal);
  process.on('message', desktop);
  return () => {
    process.off('uncaughtExceptionMonitor', fatal);
    process.off('message', desktop);
    Object.assign(console, original);
    clearInterval(timer);
    delay.disable();
  };
}
