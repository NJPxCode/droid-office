export function onStopSignals(shutdown: (keepWorkers: boolean) => Promise<void>, exit: (code: number) => void = (code) => process.exit(code)) {
  let closing = false;
  const stop = (signal: NodeJS.Signals) => {
    if (closing) {
      if (signal !== 'SIGHUP') exit(1);
      return;
    }
    closing = true;
    const keep = signal !== 'SIGINT';
    for (const stream of [process.stdout, process.stderr]) stream.on('error', () => {});
    void (console.log(keep ? '\n  closing the office — workers keep running for the next one…' : '\n  closing the office…'), void shutdown(keep).finally(() => setTimeout(() => exit(0), 300)));
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, stop);
}
