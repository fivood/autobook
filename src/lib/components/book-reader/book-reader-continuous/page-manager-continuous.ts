/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import type { PageManager } from '../types';

export class PageManagerContinuous implements PageManager {
  constructor(
    private verticalMode: boolean,
    private firstDimensionMargin: number,
    private window: Window
  ) {}

  nextPage() {
    this.scrollByPercent(0.95);
  }

  prevPage() {
    this.scrollByPercent(-0.95);
  }

  updateSectionDataByOffset() {
    // no-op
  }

  scrollTo(pos: number) {
    this.window.scrollTo({
      [this.verticalMode ? 'left' : 'top']: pos
    });
  }

  private scrollByPercent(value: number) {
    let windowSize = this.window.innerHeight;
    let scrollSide: 'left' | 'top' = 'top';
    let scale = 1;

    if (this.verticalMode) {
      windowSize = this.window.innerWidth;
      scrollSide = 'left';
      scale = -1;
    }
    // Lines under the footer have not been read yet; a step that ignores it
    // pushes the last one off the top half-seen.
    const footer = this.verticalMode
      ? 0
      : (this.window.document.getElementById('ttu-page-footer')?.offsetHeight ?? 0);
    const pageSize =
      windowSize - this.firstDimensionMargin - Math.max(this.firstDimensionMargin, footer);
    this.window.scrollBy({
      [scrollSide]: pageSize * value * scale,
      behavior: 'smooth'
    });
  }
}
