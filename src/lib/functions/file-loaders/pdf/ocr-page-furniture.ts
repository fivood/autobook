import type { OcrLineItem } from './pdf-ocr';

/**
 * Drop the running header and page number from one page's OCR lines.
 *
 * Every OCR line becomes text-layer text, and that text is the book's reading
 * text: what TXT export, search, read-aloud and the AI index see. Left in, the
 * header lands in the middle of a sentence (「东金术士“真想再多睡一会儿.”」,
 * 「…5我需要卖一些羊毛」 in 炼金术士). Dropped here they're also no longer
 * selectable; nobody needs to select a page number, and keeping them in the
 * layer but out of the text would mean teaching every reader of that text to
 * skip them.
 *
 * What's furniture, from real scans (炼金术士, 杀人不难, 符号学原理, 特仑特,
 * 中华全国风俗志, 数理逻辑基础, and 古代神秘学院's vertical two-page spreads):
 * a small group of lines lying entirely outside the box the body lines span —
 * the outermost row above or below it, or a cluster in a side margin — that
 * carries a page number. The number is the deciding signal. Everything else
 * outside that box is body text that only looks like furniture: a chapter's
 * last lines on an otherwise empty page, a short line carried over to the top,
 * a centred chapter title (also set larger), a footnote (in 炼金术士 a six-line
 * note sits in the same margin as the header), a truth table's lone 0s and 1s
 * (in rows of several, and above the page number). A running header with no
 * number on its page stays; telling it from body text needs the neighbouring
 * pages, which single-page re-OCR doesn't have.
 */
export function dropPageFurniture(items: OcrLineItem[]): OcrLineItem[] {
  const boxes = items.map(toBox).filter((b): b is Box => !!b);
  if (boxes.length < 3) return items;

  const tall = (b: Box) => b.h > 1.5 * b.w && b.chars > 1;
  const vertical =
    sum(boxes.filter(tall), (b) => b.chars) > sum(boxes.filter((b) => !tall(b)), (b) => b.chars);
  const along = (b: Box) => (vertical ? b.h : b.w);
  const longest = Math.max(...boxes.map(along));
  const body = boxes.filter((b) => tall(b) === vertical && along(b) >= 0.5 * longest);
  if (body.length < 2) return items;

  const size = median(body.map(typeSize));
  const area = {
    x1: Math.min(...body.map((b) => b.x1)),
    y1: Math.min(...body.map((b) => b.y1)),
    x2: Math.max(...body.map((b) => b.x2)),
    y2: Math.max(...body.map((b) => b.y2))
  };
  const tol = 0.3 * size;
  // A header with its number run into the text (「4符号学原理」) reads like a
  // line carried over from the last page (「1945年…」); the space under it is
  // what tells them apart. Measured against this page's own line spacing:
  // 符号学原理 leaves 0.7 of a line between lines, 杀人不难 0.4.
  // The next line is any line, short ones too: between two long lines there's
  // often a paragraph's short last line.
  const gaps = body.flatMap((b) => {
    const next = boxes.filter((o) =>
      vertical
        ? o !== b && o.y1 < b.y2 && o.y2 > b.y1 && o.x1 >= b.x2 - tol
        : o !== b && o.x1 < b.x2 && o.x2 > b.x1 && o.y1 >= b.y2 - tol
    );
    return next.length ? [Math.max(0, Math.min(...next.map((o) => (vertical ? o.x1 - b.x2 : o.y1 - b.y2))))] : [];
  });
  const clear = Math.max(1.5 * (gaps.length ? median(gaps) : 0), 0.5 * size);

  const numbers = (group: Box[]) => group.filter((b) => PAGE_NUMBER.test(b.text)).length;
  const isFurniture = (group: Box[], gap: number) => {
    if (group.length > 4 || sum(group, (b) => b.chars) > 30) return false;
    if (group.some((b) => typeSize(b) > 1.3 * size)) return false;
    // A two-page spread's header row has two numbers; more is a table's row.
    const n = numbers(group);
    if (n > 2) return false;
    if (n) return true;
    return gap >= clear && group.some((b) => NUMBERED_HEADER.test(b.text));
  };

  const drop = new Set<Box>();
  // Side margins first: 炼金术士's margin header shares its row with the first
  // body line, which the top row would otherwise take with it.
  for (const left of [true, false]) {
    const side = boxes
      .filter((b) => (left ? b.x2 <= area.x1 + tol : b.x1 >= area.x2 - tol))
      .sort((a, b) => a.y1 - b.y1);
    // A margin with a number on every other line is a table of contents' page
    // column (杀人不难's 「(112)」「(125)」) or line numbering.
    if (numbers(side) > 2) continue;
    // Lines stacked within a line of each other are one block: the header and
    // its number, or the margin footnote's six lines.
    let cluster: Box[] = [];
    const flush = () => {
      const gap = left
        ? area.x1 - Math.max(...cluster.map((b) => b.x2))
        : Math.min(...cluster.map((b) => b.x1)) - area.x2;
      if (cluster.length && isFurniture(cluster, gap)) cluster.forEach((b) => drop.add(b));
      cluster = [];
    };
    for (const b of side) {
      if (cluster.length && b.y1 - Math.max(...cluster.map((c) => c.y2)) > size) flush();
      cluster.push(b);
    }
    flush();
  }

  for (const top of [true, false]) {
    const out = boxes.filter((b) => !drop.has(b) && (top ? b.y2 <= area.y1 + tol : b.y1 >= area.y2 - tol));
    if (!out.length) continue;
    const row = outermostRow(out, top ? 'top' : 'bottom');
    const x1 = Math.min(...row.map((b) => b.x1));
    const x2 = Math.max(...row.map((b) => b.x2));
    // The gap to the text under it, not to the area's edge: on a two-page
    // spread the other page's text can start a line higher (古代神秘学院).
    const under = body.filter((b) => b.x1 < x2 && b.x2 > x1);
    const near = under.length ? under : body;
    const gap = top
      ? Math.min(...near.map((b) => b.y1)) - Math.max(...row.map((b) => b.y2))
      : Math.min(...row.map((b) => b.y1)) - Math.max(...near.map((b) => b.y2));
    if (isFurniture(row, gap)) row.forEach((b) => drop.add(b));
  }

  const dropped = new Set([...drop].map((b) => b.item));
  return items.filter((it) => !dropped.has(it));
}

interface Box {
  item: OcrLineItem;
  text: string;
  chars: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  w: number;
  h: number;
}

// 「23」「- 23 -」「· 23·」「第23页」「xiv」. Roman numerals lower-case only: a
// figure's A/B/C/D labels can sit under the text too.
const PAGE_NUMBER =
  /^[\s·•・.\-–—_()（）[\]〔〕〈〉第]*(?:\d{1,4}|(?=[ivxl])(?:xl|l?x{0,3})(?:ix|iv|v?i{0,3}))[\s·•・.\-–—_()（）[\]〔〕〈〉页頁]*$/;
// 「4符号学原理」「013 第一章●古代神秘學院與宗教簡史」「第一章同行者 5」
const NUMBERED_HEADER = /^\d{1,4}(?!\d)|(?<!\d)\d{1,4}$/;

function toBox(item: OcrLineItem): Box | undefined {
  const text = item.text?.trim();
  if (!text || !item.poly || item.poly.length < 3) return undefined;
  // Paddle poly points are [x, y] tuples.
  const xs = item.poly.map((p) => p[0]);
  const ys = item.poly.map((p) => p[1]);
  const x1 = Math.min(...xs);
  const y1 = Math.min(...ys);
  const x2 = Math.max(...xs);
  const y2 = Math.max(...ys);
  if (x2 <= x1 || y2 <= y1) return undefined;
  return { item, text, chars: [...text].length, x1, y1, x2, y2, w: x2 - x1, h: y2 - y1 };
}

/** The line's type size: its short side, whichever way it runs. */
function typeSize(b: Box): number {
  return Math.min(b.w, b.h);
}

/** The line nearest the page edge, plus every line sharing its row (a header
 * is often two items: 「66」 and 「杀人不难」). */
function outermostRow(boxes: Box[], edge: 'top' | 'bottom'): Box[] {
  const first = boxes.reduce((a, b) => (edge === 'top' ? (b.y1 < a.y1 ? b : a) : b.y2 > a.y2 ? b : a));
  const row = [first];
  let y1 = first.y1;
  let y2 = first.y2;
  for (let grew = true; grew; ) {
    grew = false;
    for (const b of boxes) {
      if (row.includes(b) || b.y1 >= y2 || b.y2 <= y1) continue;
      row.push(b);
      y1 = Math.min(y1, b.y1);
      y2 = Math.max(y2, b.y2);
      grew = true;
    }
  }
  return row;
}

function sum<T>(xs: T[], f: (x: T) => number): number {
  return xs.reduce((n, x) => n + f(x), 0);
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
