import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyOcrCorrections, ocrPlainText } from '../src/lib/functions/file-loaders/pdf/ocr-correct.ts';
import { readingOrder } from '../src/lib/functions/file-loaders/pdf/ocr-reading-order.ts';
import { nearestLine } from '../src/lib/functions/pdf-page-shell.ts';
import { movePos } from '../src/lib/functions/move-pos.ts';

const span = (top: number, size: number, text: string) =>
  `<span style="left:10px;top:${top}px;width:300px;font-size:${size}px;white-space:nowrap">${text}</span>`;
const layer = (spans: string) =>
  `<div class="pdf-page-shell" data-page-w="1240" data-page-h="1754"><img data-pdf-page="1" />` +
  `<div class="pdf-text-layer" data-page-w="1240" data-page-h="1754">${spans}</div></div>`;

test('TXT export: a line per printed line, a blank line between pages', () => {
  const html =
    layer(span(100, 60, '二十世纪的文学园丁') + span(300, 38, '天下之治乱，') + span(366, 38, '候于洛阳之盛衰')) +
    layer('') + // a page OCR found nothing on adds no blank block
    layer(span(160, 38, 'A &amp; B &lt;C&gt;'));
  assert.equal(ocrPlainText(html), '二十世纪的文学园丁\n天下之治乱，\n候于洛阳之盛衰\n\nA & B <C>');
});

test('TXT export: spans on one baseline join into one line', () => {
  // A text-mode PDF emits a span per text run; Paddle splits wide titles.
  const html = layer(span(100, 40, '第一章') + span(101.5, 40, ' 园丁') + span(160, 40, '正文'));
  assert.equal(ocrPlainText(html), '第一章 园丁\n正文');
});

const column = (left: number, top: number, text: string) =>
  `<span style="left:${left}px;top:${top}px;height:300px;font-size:30px;writing-mode:vertical-rl;white-space:nowrap">${text}</span>`;

test('TXT export: a vertical column is a line, even though every column starts at the top', () => {
  // The second span is the lower half of the first column, split by Paddle.
  const html = layer(column(800, 100, '天下之治乱，') + column(801, 420, '候于洛阳') + column(750, 100, '之盛衰'));
  assert.equal(ocrPlainText(html), '天下之治乱，候于洛阳\n之盛衰');
});

test('AI correction: a vertical column is stretched along its height', () => {
  const { html } = applyOcrCorrections(layer(column(800, 100, '天下之治')), new Map([[0, '天下之治乱']]));
  // (300 - 5 × 30) / 4
  assert.match(html, /height:300px;[^"]*letter-spacing:37\.50px">天下之治乱</);
});

const line = (text: string, x1: number, y1: number, x2: number, y2: number) => ({
  text,
  score: 1,
  poly: [[x1, y1], [x2, y1], [x2, y2], [x1, y2]] as [number, number][]
});

test('reading order: vertical columns read right to left, a spread right page first', () => {
  // 古代神秘学院 pp.192-193 as PaddleOCR returned it (long lines masked).
  const pages: { page: string; items: [string, number, number, number, number][] }[] = JSON.parse(
    readFileSync(new URL('./ocr-furniture-pages.json', import.meta.url), 'utf8')
  );
  const spread = pages.find((p) => p.page.startsWith('古代神秘学院'))!.items.map((r) => line(...r));
  const columns = readingOrder(spread)
    .map((it) => ({ x1: it.poly[0][0], x2: it.poly[1][0], h: it.poly[2][1] - it.poly[0][1] }))
    .filter((c) => c.h > 1.5 * (c.x2 - c.x1));
  for (let i = 1; i < columns.length; i++) assert.ok(columns[i].x2 <= columns[i - 1].x2, `column ${i}`);
  const gutter = 450; // the 900px-wide spread's middle
  const firstLeft = columns.findIndex((c) => c.x2 < gutter);
  assert.ok(firstLeft > 0 && columns.slice(firstLeft).every((c) => c.x2 < gutter));
});

test('reading order: a split column top first; a title before its columns, a caption after', () => {
  const title = line('標題標題', 50, 0, 130, 20);
  const lower = line('下半下半', 100, 300, 120, 500);
  const upper = line('上半上半', 101, 30, 121, 290);
  const left = line('左列左列左列', 60, 30, 80, 500);
  const caption = line('圖說圖說', 50, 520, 90, 540);
  assert.deepEqual(
    readingOrder([lower, caption, left, upper, title]).map((it) => it.text),
    ['標題標題', '上半上半', '下半下半', '左列左列左列', '圖說圖說']
  );
});

test('reading order: a horizontal page is left as it is', () => {
  const items = [line('第二行', 10, 60, 300, 90), line('第一行', 10, 10, 300, 40)];
  assert.equal(readingOrder(items), items);
});

const box = (left: number, top: number, right: number, bottom: number) => ({
  left, top, right, bottom, width: right - left, height: bottom - top
});

test('selection from a gap: the line at the pointer, nearest across before along', () => {
  // 炼金术士 p.10's first lines: the second is a paragraph's short last line.
  const lines = [box(480, 394, 784, 408), box(453, 418, 544, 432), box(454, 442, 684, 456)];
  assert.equal(nearestLine(lines, 420, 425), 1, 'left margin');
  assert.equal(nearestLine(lines, 650, 425), 1, 'beside the short line, not the long one above it');
  assert.equal(nearestLine(lines, 600, 438), 2, 'between lines, the nearer one');
  assert.equal(nearestLine(lines, 880, 790), 2, 'below the text, the last line');
  // Vertical columns, right to left.
  const columns = [box(800, 100, 820, 500), box(760, 100, 780, 300)];
  assert.equal(nearestLine(columns, 770, 450), 1, 'under a short column, that column');
  assert.equal(nearestLine(columns, 795, 90), 0, 'between columns, the nearer one');
  assert.equal(nearestLine([], 0, 0), -1);
});

test('TXT export: no text layer, no text', () => {
  assert.equal(ocrPlainText('<img data-pdf-page="1" />'), '');
});

// Before OCR an image-only book counts one unit per page; after, its characters.
const before = { starts: [0, 1, 2, 3], total: 4 };
const after = { starts: [0, 120, 400, 650], total: 900 };

test('position: a page before OCR lands on the same page after', () => {
  assert.equal(movePos(0, before, after), 0);
  assert.equal(movePos(2, before, after), 400);
  assert.equal(movePos(3, before, after), 650);
  assert.equal(movePos(4, before, after), 900);
});

test('position: the fraction into a section is kept', () => {
  assert.equal(movePos(260, after, before), 2);
  assert.equal(movePos(525, after, { starts: [0, 100, 200, 300], total: 400 }), 250);
});

test('position: a page with no text after OCR', () => {
  assert.equal(movePos(1, before, { starts: [0, 120, 120, 300], total: 500 }), 120);
});

test('position: nothing to map', () => {
  assert.equal(movePos(7, { starts: [], total: 0 }, after), 7);
});
