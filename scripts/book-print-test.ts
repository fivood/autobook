import test from 'node:test';
import assert from 'node:assert/strict';
import { filePrint, planImport, suggestTitle, textPrint } from '../src/lib/functions/book-print.ts';

const words = (n: number) => `<p>${'正文'.repeat(n)}</p>`;

test('text prints ignore markup and spacing, not words or format', async () => {
  const base = await textPrint(words(200), 'epub');
  assert.ok(base);
  assert.equal(await textPrint(`<div class="x">\n ${words(200)} </div>`, 'epub'), base);
  assert.notEqual(await textPrint(words(201), 'epub'), base);
  assert.notEqual(await textPrint(words(200), 'mobi'), base);
});

test('no text print where the text would not tell books apart', async () => {
  assert.equal(await textPrint(words(200), 'pdf'), undefined);
  assert.equal(await textPrint(words(200), 'cbz'), undefined);
  assert.equal(await textPrint('<p>书名页</p>', 'epub'), undefined);
  assert.ok(await textPrint('<p>短笔记</p>', 'md'));
});

test('file prints of big files notice a change at the end', async () => {
  const bytes = new Uint8Array(9 * 1024 * 1024);
  const before = await filePrint(new Blob([bytes]));
  bytes[bytes.length - 1] = 1;
  assert.notEqual(await filePrint(new Blob([bytes])), before);
});

const old = { title: '旧名', prints: ['text:epub:a', 'file:1:x'], format: 'epub' };
const shelf = (...titles: string[]) =>
  new Map(titles.map((title) => [title, undefined as string | undefined]));

test('a renamed file of a book on the shelf is not imported twice', () => {
  assert.deepEqual(
    planImport({ title: '新名', prints: ['text:epub:a', 'file:2:y'], format: 'epub' }, [old], shelf('旧名')),
    { action: 'skip', title: '旧名' }
  );
});

test('a deleted book comes back under the title its record is kept under', () => {
  assert.deepEqual(
    planImport({ title: '新名', prints: ['text:epub:a'], format: 'epub' }, [old], shelf()),
    { action: 'save', title: '旧名' }
  );
});

test('importing the same book again refreshes it', () => {
  assert.deepEqual(
    planImport({ title: '旧名', prints: ['text:epub:a'], format: 'epub' }, [old], shelf('旧名')),
    { action: 'save', title: '旧名' }
  );
});

test('a different book with a taken title gets its own', () => {
  const book = { title: '旧名', prints: ['text:epub:b'], format: 'epub' };
  assert.deepEqual(planImport(book, [old], shelf('旧名')), { action: 'save', title: '旧名 (2)' });
  assert.deepEqual(planImport(book, [old], shelf('旧名', '旧名 (2)')), {
    action: 'save',
    title: '旧名 (3)'
  });
  assert.deepEqual(
    planImport(
      { title: '笔记.md', prints: ['text:md:b'], format: 'md' },
      [{ title: '笔记.md', prints: ['text:md:a'], format: 'md' }],
      shelf('笔记.md')
    ),
    { action: 'save', title: '笔记 (2).md' }
  );
});

test('the MOBI of an EPUB on the shelf is a book of its own, shown by the same name', () => {
  const mobi = { title: '旧名', prints: ['text:mobi:a'], format: 'mobi' };
  const saved = { action: 'save', title: '旧名 (MOBI)', displayTitle: '旧名' };
  assert.deepEqual(planImport(mobi, [old], shelf('旧名')), saved);
  // Known from the card alone: a disk book that was never opened here.
  assert.deepEqual(planImport(mobi, [], new Map([['旧名', 'epub']])), saved);
});

test('nothing known about the book on the shelf: refresh it, as before', () => {
  assert.deepEqual(
    planImport({ title: '旧名', prints: ['file:1:z'], format: 'pdf' }, [], shelf('旧名')),
    { action: 'save', title: '旧名' }
  );
});

test('a book whose format was lost is still recognised by its words', () => {
  const lost = { title: '旧名', prints: ['text:other:a'], format: 'other' };
  const again = { title: '旧名', prints: ['text:epub:a', 'file:1:x'], format: 'epub' };
  assert.deepEqual(planImport(again, [lost], shelf('旧名')), { action: 'save', title: '旧名' });
  assert.deepEqual(planImport({ ...again, title: '新名' }, [lost], shelf('旧名')), {
    action: 'skip',
    title: '旧名'
  });
  // An opened scan left only page labels behind; nothing to hold against a PDF.
  const scan = { title: '旧名', prints: ['file:1:z'], format: 'pdf' };
  assert.deepEqual(planImport(scan, [lost], shelf('旧名')), { action: 'save', title: '旧名' });
});

test('suggested titles drop what downloads add and keep the rest', () => {
  assert.equal(suggestTitle('[某某]_三体_(z-lib.org).epub'), '三体');
  assert.equal(suggestTitle('《三体》（精校版）作者：刘慈欣.txt'), '三体');
  assert.equal(suggestTitle('Dune (Frank Herbert) (Z-Library)'), 'Dune (Frank Herbert)');
  assert.equal(suggestTitle('Vol. 2 - The Return'), 'Vol. 2 - The Return');
  assert.equal(suggestTitle('[合集]'), '[合集]');
});
