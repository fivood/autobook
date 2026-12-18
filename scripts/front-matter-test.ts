import test from 'node:test';
import assert from 'node:assert/strict';
import { leadingFrontMatter, type SpineProbe } from '../src/lib/functions/file-loaders/front-matter.ts';

const count = (items: SpineProbe[]) => leadingFrontMatter(items.length, (i) => items[i]);
const page = (text: number, extra: Partial<SpineProbe> = {}): SpineProbe => ({
  text,
  linkText: 0,
  links: 0,
  ...extra
});
const contents = page(300, { links: 19, linkText: 290 });
const chapter = (label: string) => page(8000, { label });

// The AZW3 that prompted this, as Calibre converts it: cover image page,
// 版权信息, the printed contents page, then 前言.
test('cover, copyright and contents pages ahead of the text are dropped', () => {
  assert.equal(count([page(0), page(60, { label: '版权信息' }), contents, chapter('前言')]), 3);
});

test('the same book through the native KF8 parser, which has no cover page', () => {
  assert.equal(count([page(60, { label: '版权信息' }), contents, chapter('前言')]), 2);
});

test('a declared role is enough, whatever the page looks like', () => {
  assert.equal(count([page(500, { role: 'cover' }), page(900, { role: 'frontmatter toc' }), chapter('一')]), 2);
});

test('prefaces carry epub:type frontmatter and are still reading', () => {
  assert.equal(count([page(0), page(3000, { role: 'frontmatter preface', label: '序' }), chapter('一')]), 1);
});

test('only the head of the book: a contents page later on stays', () => {
  assert.equal(count([chapter('前言'), contents, chapter('一')]), 0);
});

test('a long page that happens to be labelled 版权 is not a copyright page', () => {
  assert.equal(count([page(5000, { label: '版权的历史' }), chapter('一')]), 0);
});

test('image-only books keep their first page', () => {
  assert.equal(count([page(0), page(0), page(0)]), 0);
  assert.equal(count([page(0), page(0), page(40)]), 0);
});

test('a book that is nothing but front matter is left whole', () => {
  assert.equal(count([page(0), page(60, { label: 'Copyright' })]), 0);
});
