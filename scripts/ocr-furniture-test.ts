import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dropPageFurniture } from '../src/lib/functions/file-loaders/pdf/ocr-page-furniture.ts';

// Real pages: the boxes PaddleOCR returned for 900px-wide renders of seven
// scanned books, with long body lines masked (the filter reads only geometry,
// length and digits).
type Row = [text: string, x1: number, y1: number, x2: number, y2: number];
const pages: { page: string; items: Row[] }[] = JSON.parse(
  readFileSync(new URL('./ocr-furniture-pages.json', import.meta.url), 'utf8')
);

function dropped(title: string, edit?: (rows: Row[]) => void): string[] {
  const rows = structuredClone(pages.find((p) => p.page.split(':')[0] === title)!.items);
  edit?.(rows);
  const items = rows.map(([text, x1, y1, x2, y2]) => ({
    text,
    score: 1,
    poly: [[x1, y1], [x2, y1], [x2, y2], [x1, y2]] as [number, number][]
  }));
  const kept = new Set(dropPageFurniture(items));
  return items.filter((it) => !kept.has(it)).map((it) => it.text);
}

const cases: [string, string[]][] = [
  ['炼金术士 p.11', ['O ALOCIAISTA', '11']],
  ['炼金术士 p.1', ['O HLOCIATSTF', '1']],
  ['杀人不难 p.66', ['66', '杀人不难']],
  ['杀人不难 contents', []],
  ['杀人不难 p.67', ['第七章作案的嫌疑人', '67']],
  ['数理逻辑基础 p.22', ['22']],
  ['符号学原理 p.4', ['4符号学原理', '21']],
  ['特仑特的最后一案 p.23', ['· 23·']],
  ['古代神秘学院 pp.192-193', ['193 第八章●與你的天使·指導盛合作']]
];
for (const [page, expected] of cases) {
  const note = pages.find((p) => p.page.split(':')[0] === page)!.page;
  test(`OCR furniture: ${note}`, () => assert.deepEqual(dropped(page), expected));
}

test('OCR furniture: a carried-over line that starts with a number stays', () => {
  // Same place and spacing as 特仑特's short first line, which sits above the
  // body's long lines just like a header does.
  const gone = dropped('特仑特的最后一案 p.23', (rows) => {
    rows[0][0] = '1945年才回到故乡。';
  });
  assert.deepEqual(gone, ['· 23·']);
});

test('OCR furniture: a header without its page number stays', () => {
  const gone = dropped('杀人不难 p.66', (rows) => {
    rows.splice(rows.findIndex((r) => r[0] === '66'), 1);
  });
  assert.deepEqual(gone, []);
});

test('OCR furniture: a three-column table row at the foot of a page stays', () => {
  // The truth table without its two right columns and the page number: its
  // last row, all numbers, is now the page's bottom row.
  const gone = dropped('数理逻辑基础 p.22', (rows) => {
    for (const i of [40, 39, 38, 34, 33, 29, 28]) rows.splice(i, 1);
  });
  assert.deepEqual(gone, []);
});
