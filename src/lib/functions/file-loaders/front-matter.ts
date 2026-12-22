/**
 * The pages a book puts before its text that nobody reads through: the cover
 * image, the copyright page, the printed contents page. Left in the flow,
 * the book opens on them, the typewriter and the voice spend their first
 * minutes on them, and they count towards the reading position. The cover is
 * already the library thumbnail and the contents page is the TOC panel, so
 * the loaders drop them at import.
 *
 * Only the run at the head of the spine is considered: a contents page in the
 * middle of an omnibus, or a page that merely looks like one, is left alone.
 */
export interface SpineProbe {
  /** Role the book declares for the page: OPF guide type, landmark, epub:type. */
  role?: string;
  /** The TOC's label for the page, else its first heading. */
  label?: string;
  /** Non-whitespace characters. */
  text: number;
  /** Of `text`, the ones inside links. */
  linkText: number;
  links: number;
}

// `frontmatter` is deliberately absent: prefaces and forewords carry it, and
// they are reading. Roles are space-separated token lists in epub:type.
const ROLES = /(^|\s)(cover|toc|copyright-page|title-?page)(\s|$)/i;
const COPYRIGHT = /^\s*(版权|版權|copyright|著作権)/i;
// A copyright page is a handful of lines. A long page that happens to carry
// the label is something else.
const COPYRIGHT_MAX_TEXT = 2000;
const TOC_MIN_LINKS = 3;
const TOC_MIN_LINK_SHARE = 0.6;

function isFrontMatter(probe: (i: number) => SpineProbe, i: number, count: number): boolean {
  const p = probe(i);
  if (p.role && ROLES.test(p.role)) return true;
  // A cover image page (Calibre's titlepage.xhtml). Only in first place and
  // only with text after it: a fixed-layout book is image pages from the
  // start, and there the first one is page one.
  if (p.text === 0) return i === 0 && count > 1 && probe(1).text > 0;
  if (p.links >= TOC_MIN_LINKS && p.linkText >= p.text * TOC_MIN_LINK_SHARE) return true;
  return COPYRIGHT.test(p.label ?? '') && p.text < COPYRIGHT_MAX_TEXT;
}

/** How many spine items at the head of the book are front matter. */
export function leadingFrontMatter(count: number, probeAt: (i: number) => SpineProbe): number {
  const memo: SpineProbe[] = [];
  const probe = (i: number) => (memo[i] ??= probeAt(i));
  let n = 0;
  while (n < count && isFrontMatter(probe, n, count)) n += 1;
  // Nothing but such pages: that is the book, not its wrapping.
  return n === count ? 0 : n;
}

const visible = (s: string | null | undefined) => (s ?? '').replace(/\s/g, '').length;

export function probeElement(root: Element, label?: string, role?: string): SpineProbe {
  const links = Array.from(root.querySelectorAll('a[href]'));
  return {
    role:
      role ||
      root.getAttribute('epub:type') ||
      root.firstElementChild?.getAttribute('epub:type') ||
      undefined,
    label: label || root.querySelector('h1,h2,h3,h4,h5,h6')?.textContent?.trim(),
    text: visible(root.textContent),
    linkText: links.reduce((n, a) => n + visible(a.textContent), 0),
    links: links.length
  };
}
