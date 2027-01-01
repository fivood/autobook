/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, AutoBook Authors
 * All rights reserved.
 *
 * Keeps the `--pdf-scale-factor` CSS variable on every `.pdf-page-shell`
 * in sync with the shell's actual rendered width. The shell carries
 * `data-page-w` (the page's intrinsic pixel width at scale 1); we divide
 * the live bounding-rect width by that, and the text layer's
 * `transform: scale(var(--pdf-scale-factor))` snaps to match the image.
 *
 * Used as a Svelte action on the reader's content container — call it on
 * the same element that owns the rendered book HTML and it'll observe any
 * `.pdf-page-shell` that ever lands inside, plus new ones added later.
 */

const SCALE_PROP = '--pdf-scale-factor';

function applyScale(shell: HTMLElement) {
  const intrinsic = Number(shell.dataset.pageW) || 0;
  if (!intrinsic) return;
  const actual = shell.getBoundingClientRect().width;
  if (!actual) return;
  shell.style.setProperty(SCALE_PROP, String(actual / intrinsic));
}

type Box = Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom' | 'width' | 'height'>;

/**
 * The line nearest a point: nearest across its direction, then along it.
 * Beside a paragraph's short last line the pointer is on that line, not on the
 * longer one above it that is nearer as the crow flies.
 */
export function nearestLine(boxes: Box[], x: number, y: number): number {
  let best = -1;
  let bestDistance = Infinity;
  boxes.forEach((r, i) => {
    const dx = Math.max(r.left - x, 0, x - r.right);
    const dy = Math.max(r.top - y, 0, y - r.bottom);
    const distance = r.width >= r.height ? dy * 1e6 + dx : dx * 1e6 + dy;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = i;
    }
  });
  return best;
}

/**
 * A line's first or last position, in a text node: highlights, 从这里读 and
 * the rest count characters from the text node a selection ends in, and found
 * nothing for one that ended on the line element itself.
 */
function lineEdge(line: Element, end: boolean): { node: Node; offset: number } {
  const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
  let text = walker.nextNode();
  for (let next = text; end && next; next = walker.nextNode()) text = next;
  if (!text) return { node: line, offset: 0 };
  return { node: text, offset: end ? (text.textContent?.length ?? 0) : 0 };
}

/** The glyph position in one of the layer's lines nearest a point on screen. */
function caretNear(layer: Element, x: number, y: number): { node: Node; offset: number } | undefined {
  const lines = [...layer.children];
  const boxes = lines.map((l) => l.getBoundingClientRect());
  const i = nearestLine(boxes, x, y);
  const best = lines[i];
  const box = boxes[i];
  if (!best || !box) return;
  // Past either end, the end itself: OCR boxes run short of their glyphs, which
  // overflow them, so the box's last pixel is not on the last glyph.
  const horizontal = box.width >= box.height;
  const along = horizontal ? x : y;
  if (along <= (horizontal ? box.left : box.top)) return lineEdge(best, false);
  if (along >= (horizontal ? box.right : box.bottom)) return lineEdge(best, true);
  // Across the line, half a pixel inside it, so the browser maps the point onto one of its glyphs.
  const cx = horizontal ? x : Math.min(Math.max(x, box.left + 0.5), box.right - 0.5);
  const cy = horizontal ? Math.min(Math.max(y, box.top + 0.5), box.bottom - 0.5) : y;
  const range = document.caretRangeFromPoint(cx, cy);
  if (range?.startContainer.nodeType === Node.TEXT_NODE && best.contains(range.startContainer)) {
    return { node: range.startContainer, offset: range.startOffset };
  }
  return lineEdge(best, false);
}

/**
 * A press between lines or in the margin of an OCR'd page lands on the text
 * layer, not a glyph. Left to the browser, the selection starts at the top of
 * the page: the layer's lines are all positioned, so it has no nearer place.
 * pdf.js's answer for the same layer, an end-of-content block moved behind
 * the selection, gave empty or jumping selections here. So the selection runs
 * from the glyph nearest the press to the glyph nearest the pointer; a press
 * on a glyph is left to the browser, which gets that right.
 *
 * ponytail: no auto-scroll while dragging past the window's edge, as a native
 * selection does; add it if selections across a page break are wanted.
 */
function onLayerPress(e: MouseEvent) {
  const layer = e.target as Element;
  if (e.button !== 0 || !layer.classList?.contains('pdf-text-layer')) return;
  e.preventDefault();
  const sel = getSelection();
  const from = e.detail === 1 ? caretNear(layer, e.clientX, e.clientY) : undefined;
  if (!sel || !from) return;
  if (e.shiftKey && sel.rangeCount) sel.extend(from.node, from.offset);
  else sel.collapse(from.node, from.offset);
  const move = (ev: MouseEvent) => {
    const over = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.pdf-text-layer') ?? layer;
    const to = caretNear(over, ev.clientX, ev.clientY);
    if (to) sel.extend(to.node, to.offset);
  };
  const up = () => {
    document.removeEventListener('mousemove', move);
    document.removeEventListener('mouseup', up);
  };
  document.addEventListener('mousemove', move);
  document.addEventListener('mouseup', up);
}

export function pdfPageShell(root: HTMLElement) {
  const observed = new WeakSet<HTMLElement>();
  const ro = new ResizeObserver((entries) => {
    for (const entry of entries) {
      applyScale(entry.target as HTMLElement);
    }
  });

  function attach(shell: HTMLElement) {
    if (observed.has(shell)) return;
    observed.add(shell);
    // For CSS that has to size the shell by height (the paginated reader);
    // its inline aspect-ratio cannot be read back as a number there.
    const w = Number(shell.dataset.pageW);
    const h = Number(shell.dataset.pageH);
    if (w && h) shell.style.setProperty('--pdf-page-ratio', String(w / h));
    ro.observe(shell);
    applyScale(shell);
  }

  function scan() {
    const shells = root.querySelectorAll<HTMLElement>('.pdf-page-shell');
    for (const shell of shells) attach(shell);
  }

  scan();

  // The reader rebuilds its DOM when the book / view-mode / blur changes;
  // pdf-page-shell elements show up after that swap, so we listen for new
  // children appearing under root.
  const mo = new MutationObserver(() => scan());
  mo.observe(root, { childList: true, subtree: true });
  root.addEventListener('mousedown', onLayerPress);

  return {
    destroy() {
      root.removeEventListener('mousedown', onLayerPress);
      mo.disconnect();
      ro.disconnect();
    }
  };
}
