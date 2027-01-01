// The arithmetic of merging pulled sync state into local statistic rows. Kept
// import-free so scripts/sync-reconcile-test.ts can pin it — every bug here
// silently inflates reading time, and it has done so twice.

/**
 * A local statistic row holds the cross-device sum, so this device's own share
 * is "local total minus what other devices had contributed at the last pull".
 * Only the other devices' share is replaced; ours is carried over untouched.
 *
 * The previous rule took our share from the "last pushed" cache and, for a day
 * never pushed, fell back to the local total — which after the first pull
 * already contained the other devices' time. Each 5-minute pull then added it
 * again (a day read 8 min on the PWA grew by 8 min per pull). It also undid a
 * manual edit of a synced day on the next pull.
 */
export function mergedTotal(localTotal: number, othersAtLastPull: number, othersNow: number) {
  return Math.max(0, localTotal - othersAtLastPull) + othersNow;
}

export interface DayShares {
  seconds: number;
  chars: number;
  ttsSeconds: number;
  typewriterSeconds: number;
}

/**
 * Builds before 1.28.2 pushed the cross-device sum as this device's own
 * number, and every pull added the other devices' time on top of it again, so
 * a day read for half an hour on the PWA could reach hundreds of hours here.
 *
 * Such a row is recognisable after the fact: it has more time than the other
 * devices sent, but none of the reading progress that this device records
 * whenever it really reads a text book (characters, TTS, typewriter). Its
 * correct value is the other devices' share alone.
 *
 * ponytail: heuristic. A day where this device read an image book or added a
 * manual record without characters, AND another device read the same title,
 * also matches and loses this device's part. Only run once, on old data.
 */
export function isInflatedByOldSync(row: DayShares, others: DayShares) {
  return (
    others.seconds > 0 &&
    row.seconds > others.seconds &&
    row.chars <= others.chars &&
    row.ttsSeconds <= others.ttsSeconds &&
    row.typewriterSeconds <= others.typewriterSeconds
  );
}

/** title → inclusive [from, to] date ranges deleted on this device. */
export type DeletedRanges = Record<string, [string, string][]>;

/**
 * The sync server only ever keeps the larger number per device, so a deletion
 * cannot be sent to it; the next pull would rebuild the deleted days from the
 * other devices' share. Deleted ranges are remembered and skipped instead.
 */
export function isDeleted(deleted: DeletedRanges, title: string, dateKey: string) {
  return (deleted[title] || []).some(([from, to]) => dateKey >= from && dateKey <= to);
}
