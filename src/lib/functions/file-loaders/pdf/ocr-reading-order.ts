import type { OcrLineItem } from './pdf-ocr';

/** A column of vertical text: a tall box with more than one glyph. */
export function isVerticalLine(w: number, h: number, text: string): boolean {
  return h > 1.5 * w && [...text.trim()].length > 1;
}

/**
 * Put a page's OCR lines in reading order.
 *
 * Span order is the reading text's order: TTS, search, TXT export and the AI
 * index all read the layer front to back. Paddle hands lines back roughly top
 * to bottom, which is right for horizontal text and scrambles vertical text:
 * every column starts near the top, so 古代神秘学院's columns came out in no
 * order at all, both pages of a spread mixed together.
 *
 * Horizontal pages are left as Paddle returns them. On a vertical page (most
 * glyphs in columns) columns read right to left, which also reads a two-page
 * spread's right page before its left one, as a right-bound book's spread
 * goes. A column Paddle split in two reads top to bottom. Horizontal lines on
 * a vertical page — captions, figure labels — read where they sit: before
 * the columns under them when they're a title over them, after the columns
 * to their right otherwise.
 */
export function readingOrder(items: OcrLineItem[]): OcrLineItem[] {
  const lines = items.flatMap((item) => {
    if (!item.text?.trim() || !item.poly || item.poly.length < 3) return [];
    // Paddle poly points are [x, y] tuples.
    const xs = item.poly.map((p) => p[0]);
    const ys = item.poly.map((p) => p[1]);
    const x1 = Math.min(...xs);
    const y1 = Math.min(...ys);
    const x2 = Math.max(...xs);
    const y2 = Math.max(...ys);
    const vertical = isVerticalLine(x2 - x1, y2 - y1, item.text);
    return [{ item, x1, y1, x2, y2, vertical, chars: [...item.text.trim()].length }];
  });
  const chars = (vertical: boolean) =>
    lines.filter((l) => l.vertical === vertical).reduce((n, l) => n + l.chars, 0);
  if (chars(true) <= chars(false)) return items;

  type Line = (typeof lines)[number];
  const columns = lines.filter((l) => l.vertical);
  const position = (l: Line) => {
    if (l.vertical) return l.x2;
    const overColumns = columns.some((c) => c.x1 < l.x2 && c.x2 > l.x1 && l.y2 <= c.y1);
    return overColumns ? l.x2 + 0.5 : l.x1;
  };
  const sorted = [...lines].sort((a, b) => position(b) - position(a));

  const groups: Line[][] = [];
  for (const l of sorted) {
    const group = groups[groups.length - 1];
    const last = group?.[group.length - 1];
    const across = last ? Math.min(last.x2, l.x2) - Math.max(last.x1, l.x1) : 0;
    if (last && last.vertical === l.vertical && across > 0.5 * Math.min(last.x2 - last.x1, l.x2 - l.x1)) {
      group.push(l);
    } else {
      groups.push([l]);
    }
  }
  const ordered = groups.flatMap((g) => g.sort((a, b) => a.y1 - b.y1).map((l) => l.item));
  const placed = new Set(ordered);
  return [...ordered, ...items.filter((it) => !placed.has(it))];
}
