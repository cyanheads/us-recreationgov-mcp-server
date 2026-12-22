/**
 * @fileoverview The one rule for trusting a time that was written earlier,
 * often by another process.
 * @module services/directory/recorded-time
 */

/**
 * Whether `recordedAt` lies in the last `durationMs`. All three are epoch
 * milliseconds. A time in the future was recorded while the clock ran ahead and
 * says nothing about when; trusting it would put work off until the clock
 * catches up, so it isn't recent.
 */
export function isRecent(recordedAt: number, durationMs: number, now: number): boolean {
  return recordedAt <= now && now < recordedAt + durationMs;
}
