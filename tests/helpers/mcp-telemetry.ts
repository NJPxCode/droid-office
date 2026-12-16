import { AsyncLocalStorage } from 'node:async_hooks';
import type { OfficeMcpDeps } from '../../src/server/office-mcp/index.js';

type Recorder = NonNullable<OfficeMcpDeps['telemetry']>;
type Scope = Parameters<Recorder['run']>[0];
type Input = Parameters<Recorder['record']>[0];

// Observe what Office MCP hands off, before the shared recorder redacts secrets.
export function mcpTelemetry() {
  const events: Input[] = [];
  const context = new AsyncLocalStorage<Scope>();
  const telemetry = {
    enabled: true,
    record: (event: Input) => void events.push(event),
    run: <T>(scope: Scope, fn: () => T) => context.run(scope, fn),
  };
  return { telemetry, events, context };
}
