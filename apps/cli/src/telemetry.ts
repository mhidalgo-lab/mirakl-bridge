// SPDX-License-Identifier: Apache-2.0
// Telemetry of a long-running Node process, stdio or `serve` (ADR-0029): one exporter, sent on a timer that never
// keeps the process alive, and once more when it stops. Nothing is written to stdout.
import {
  createOtlpExporter,
  type FetchLike,
  type Logger,
  outboundFetch,
  systemClock,
  type TelemetryObserver,
  type TelemetrySettings,
  type TelemetrySource,
  webCryptoRandom,
} from '@mirakl-bridge/core';

export interface ProcessTelemetry extends TelemetrySource {
  readonly observer: TelemetryObserver;
  /** Sends what is waiting and stops the timer; gives up after the export timeout. Never rejects. */
  shutdown(): Promise<void>;
}

export function startProcessTelemetry(
  settings: TelemetrySettings,
  options: { readonly host: 'stdio' | 'serve'; readonly logger: Logger; readonly fetch?: FetchLike },
): ProcessTelemetry {
  const exporter = createOtlpExporter({
    settings,
    host: options.host,
    logger: options.logger,
    fetch: options.fetch ?? outboundFetch,
    clock: systemClock,
    random: webCryptoRandom,
    temporality: 'cumulative',
    onBatchReady: () => void setTimeout(() => void exporter.flush(), 0),
  });
  const timer = setInterval(() => void exporter.flush(), settings.intervalMs);
  timer.unref();
  // At once, so that the count of dropped items is there as zero before anything can be dropped.
  void exporter.flush();
  let stopping: Promise<void> | undefined;
  return {
    observer: exporter.observer,
    scope: () => ({ observer: exporter.observer, done: () => undefined }),
    shutdown() {
      stopping ??= (async () => {
        clearInterval(timer);
        let deadline: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          // The second export takes what arrived while the first one ran.
          exporter.flush().then(() => (exporter.pending() ? exporter.flush() : undefined)),
          new Promise<void>((resolve) => {
            deadline = setTimeout(resolve, settings.timeoutMs);
          }),
        ]);
        clearTimeout(deadline);
      })();
      return stopping;
    },
  };
}

/** The stdio server ends when the client closes stdin or signals it: export once more on the way out. */
export function exportOnExit(telemetry: ProcessTelemetry): () => void {
  const onIdle = (): void => void telemetry.shutdown();
  const signals = ['SIGINT', 'SIGTERM'] as const;
  const onSignal = (signal: NodeJS.Signals): void => {
    // `once` has removed this listener, so sending the signal again has its usual effect.
    void telemetry.shutdown().then(() => process.kill(process.pid, signal));
  };
  process.once('beforeExit', onIdle);
  for (const signal of signals) process.once(signal, onSignal);
  return () => {
    process.removeListener('beforeExit', onIdle);
    for (const signal of signals) process.removeListener(signal, onSignal);
  };
}
