/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, AutoBook Authors
 * All rights reserved.
 */

/** Where each section starts on the reader's position basis, and where the book ends. */
export interface SectionLayout {
  starts: number[];
  total: number;
}

/**
 * A reader position carried from one layout of the same sections to another:
 * same section, same fraction into it. OCR changes what a scanned page counts
 * as — one unit per page image before, its recognised characters after — so
 * a position saved before the run points pages too early afterwards.
 */
export function movePos(pos: number, from: SectionLayout, to: SectionLayout): number {
  const n = Math.min(from.starts.length, to.starts.length);
  if (!n) return pos;
  let i = 0;
  while (i + 1 < n && from.starts[i + 1] <= pos) i += 1;
  const len = (l: SectionLayout, k: number) => (k + 1 < l.starts.length ? l.starts[k + 1] : l.total) - l.starts[k];
  const fromLen = len(from, i);
  const frac = fromLen > 0 ? Math.min(1, Math.max(0, (pos - from.starts[i]) / fromLen)) : 0;
  return Math.round(to.starts[i] + frac * len(to, i));
}
