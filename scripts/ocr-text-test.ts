import test from 'node:test';
import assert from 'node:assert/strict';
import { ocrPlainText } from '../src/lib/functions/file-loaders/pdf/ocr-correct.ts';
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
