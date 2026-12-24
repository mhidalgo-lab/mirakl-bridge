// SPDX-License-Identifier: Apache-2.0
// One log line per key and minute, in bounded memory. What it holds back is counted and said on the key's next line,
// so that a throttled line does not hide how often something happened.
import type { Clock } from '@mirakl-bridge/core';

const WINDOW_MS = 60_000;
/** Keys kept at most; the one whose line is oldest goes first, and its count with it. */
const MAX_KEYS = 5_000;

/** `undefined`: say nothing. A number: write the line; that many were held back since the key's last one. */
export type LineThrottle = (key: string) => number | undefined;

export function createLineThrottle(clock: Clock, max = MAX_KEYS): LineThrottle {
  const keys = new Map<string, { until: number; held: number }>();
  return (key) => {
    const now = clock.now();
    const seen = keys.get(key);
    // A held-back line does not move the window: a steady flood still gets one line a minute.
    if (seen !== undefined && now < seen.until) {
      seen.held += 1;
      return undefined;
    }
    // Deleted first, so that the map stays in the order of the last line.
    keys.delete(key);
    const oldest = keys.size >= max ? keys.keys().next().value : undefined;
    if (oldest !== undefined) keys.delete(oldest);
    keys.set(key, { until: now + WINDOW_MS, held: 0 });
    return seen?.held ?? 0;
  };
}

/** The field of a line that says how many were held back; nothing when none were. */
export const suppressedField = (held: number): { suppressed?: number } =>
  held > 0 ? { suppressed: held } : {};
