/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { isOPFType, type EpubContent, type EpubOPFContent } from './types';
import type { Section } from '../../../data/database/books-db/versions/v3/books-db-v3';
import buildDummyBookImage from '../utils/build-dummy-book-image';
import clearAllBadImageRef from '../utils/clear-all-bad-image-ref';
import fixXHtmlHref from '../utils/fix-xhtml-href';
import { indexBookFiles, renameRepeatedIds, resolveBookHref, type BookFile } from './book-links';
import { importHTMLFixMode$, restrictImportFixToAnchor$ } from '$lib/data/store';
import { ImportHTMLFixMode } from '$lib/data/import-html-fix-mode';
import { getCharacterCount } from '$lib/functions/get-character-count';
import { getParagraphNodes } from '../../../components/book-reader/get-paragraph-nodes';
import { leadingFrontMatter, probeElement } from '../front-matter';
import path from 'path-browserify';

export const prependValue = 'ttu-';

const controlCharactersRegex = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/gim;
const htmlHexEntitiesRegex = /&#x([0-9A-Fa-f]+);/gim;
const htmlDecEntitiesRegex = /&#(\d+);/gim;
const selfClosingTagsRegex = /><\/(meta|link)>/gim;
const selfClosingContentTags = [
  'a',
  'body',
  'code',
  'div',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'ol',
  'ops:default',
  'p',
  'rb',
  'rt',
  'ruby',
  'script',
  'span',
  'td',
  'th',
  'title'
];

export default function generateEpubHtml(
  data: Record<string, string | Blob>,
  contents: EpubContent | EpubOPFContent,
  document: Document,
  contentsDirectory: string
) {
  // Book markup is untrusted, and every chapter goes through `innerHTML` below.
  // In the live document that arms it on the spot — an `<img onerror>` fires at
  // import, before the render-time sanitizer (format-book-data-html) ever sees
  // it. A document with no browsing context loads no images and runs no
  // handlers; callers only read `textContent` / `innerHTML` off the result.
  document = document.implementation.createHTMLDocument('');
  const fallbackData = new Map<string, string>();
  const importHTMLFixMode = importHTMLFixMode$.getValue();
  const restrictImportFixToAnchor = restrictImportFixToAnchor$.getValue();
  const applyImportFixes = importHTMLFixMode !== ImportHTMLFixMode.OFF;
  const selfClosingContentTagsToFix =
    applyImportFixes && !restrictImportFixToAnchor ? selfClosingContentTags : [];

  let tocData = { type: 3, content: '' };
  let navKey = '';

  const itemIdToHtmlRef = (
    isOPFType(contents)
      ? contents['opf:package']['opf:manifest']['opf:item']
      : contents.package.manifest.item
  ).reduce<Record<string, string>>((acc, item) => {
    if (item['@_fallback']) {
      fallbackData.set(item['@_id'], item['@_fallback']);
    }

    if (item['@_media-type'] === 'application/xhtml+xml' || item['@_media-type'] === 'text/html') {
      acc[item['@_id']] = item['@_href'];

      if (item['@_properties'] === 'nav') {
        navKey = item['@_href'];
      }
    }
    return acc;
  }, {});

  const blobLocations = Object.entries(data).reduce<string[]>((acc, [key, value]) => {
    const isV2Toc = key.endsWith('.ncx') && !tocData.content;

    if (isV2Toc || navKey === key) {
      tocData = {
        type: isV2Toc ? 2 : 3,
        content: value as string
      };
    }

    if (value instanceof Blob) {
      acc.push(key);
    }
    return acc;
  }, []);

  // Pre-build a single alternation regex for blob path → dummy URL so the
  // per-section rewrite below is one pass instead of one replaceAll per blob
  // (chapters × images full-walks, quadratic on image-heavy books).
  const blobRelativeToKey = new Map<string, string>();
  for (const blobLocation of blobLocations) {
    blobRelativeToKey.set(relative(contentsDirectory, blobLocation), blobLocation);
  }
  // Longest path first so a more specific `ab.jpg` matches before `a.jpg`.
  const blobRelativePaths = [...blobRelativeToKey.keys()].sort((a, b) => b.length - a.length);
  const blobRelativeRe = blobRelativePaths.length
    ? new RegExp(blobRelativePaths.map(reEscape).join('|'), 'g')
    : null;

  const parser = new DOMParser();
  const spineItemRef = isOPFType(contents)
    ? contents['opf:package']['opf:spine']['opf:itemref']
    : contents.package.spine.itemref;
  let itemRefs = Array.isArray(spineItemRef) ? spineItemRef : [spineItemRef];
  const sectionData: Section[] = [];
  const result = document.createElement('div');

  let mainChapters: Section[] = [];
  let firstChapterMatchIndex = -1;

  if (applyImportFixes && restrictImportFixToAnchor) {
    selfClosingContentTagsToFix.push('a');
  }

  // Manifest href → declared role. OPF 2 guide here, EPUB 3 landmarks below.
  const roles = new Map<string, string>();
  const guideRefs = isOPFType(contents)
    ? contents['opf:package']['opf:guide']?.['opf:reference']
    : contents.package.guide?.reference;
  for (const ref of [guideRefs ?? []].flat()) {
    if (ref['@_type'] && ref['@_href']) roles.set(fileOf(ref['@_href']), ref['@_type']);
  }

  if (tocData.type && tocData.content) {
    let parsedToc = parser.parseFromString(tocData.content, 'text/html');

    if (tocData.type === 3) {
      let navTocElement = parsedToc.querySelector('nav[epub\\:type="toc"],nav#toc');

      if (!navTocElement) {
        parsedToc = parser.parseFromString(tocData.content, 'text/xml');
      }

      navTocElement = parsedToc.querySelector('nav[epub\\:type="toc"],nav#toc');

      if (navTocElement) {
        mainChapters = [...navTocElement.querySelectorAll('a')].map((elm) => {
          const anchor = elm as HTMLAnchorElement;

          return { reference: anchor.href, charactersWeight: 1, label: anchor.innerText };
        });
      }

      parsedToc.querySelectorAll('nav[epub\\:type="landmarks"] a[href]').forEach((a) => {
        const role = a.getAttribute('epub:type');
        const href = path.join(path.dirname(navKey), fileOf(a.getAttribute('href')!));
        if (role && !roles.has(href)) roles.set(href, role);
      });
    } else {
      mainChapters = [...parsedToc.querySelectorAll('navPoint')].map((elm) => {
        const navLabel = elm.querySelector('navLabel text') as HTMLElement;
        const contentElm = elm.querySelector('content') as HTMLElement;

        return {
          reference: contentElm.getAttribute('src') as string,
          charactersWeight: 1,
          label: navLabel.innerText
        };
      });
    }
  }

  const hrefOf = (ref: { '@_idref': string }) =>
    itemIdToHtmlRef[ref['@_idref']] ||
    itemIdToHtmlRef[fallbackData.get(ref['@_idref']) || ''] ||
    '';
  const baseName = (href: string) => fileOf(href).split('/').pop() || '';
  const front = leadingFrontMatter(itemRefs.length, (i) => {
    const href = hrefOf(itemRefs[i]);
    const name = baseName(href);
    const body = parser.parseFromString((data[href] as string) || '', 'text/html').body;
    const label = mainChapters.find((ch) => baseName(ch.reference) === name)?.label;
    return probeElement(body, label, roles.get(href));
  });

  if (front) {
    const dropped = new Set(itemRefs.slice(0, front).map((ref) => baseName(hrefOf(ref))));
    itemRefs = itemRefs.slice(front);
    mainChapters = mainChapters.filter((ch) => !dropped.has(baseName(ch.reference)));
  }

  if (mainChapters.length) {
    firstChapterMatchIndex = itemRefs.findIndex((ref) =>
      mainChapters[0].reference.includes(itemIdToHtmlRef[ref['@_idref'].split('/').pop() || ''])
    );

    if (firstChapterMatchIndex !== 0) {
      const firstRef = itemRefs[0]['@_idref'];
      const firstHTMLRef = itemIdToHtmlRef[firstRef];
      const fallbackRef = fallbackData.get(firstRef);
      const reference = firstHTMLRef || (fallbackRef ? itemIdToHtmlRef[fallbackRef] : firstHTMLRef);

      mainChapters.unshift({
        reference,
        charactersWeight: 1,
        label: 'Preface',
        startCharacter: 0
      });
    }
  }

  let currentMainChapter = mainChapters[0];
  let currentMainChapterId = currentMainChapter ? `${prependValue}${itemRefs[0]['@_idref']}` : '';
  let currentMainChapterIndex = 0;
  let previousCharacterCount = 0;
  let currentCharCount = 0;
  const bookFiles: (BookFile & { el: HTMLElement })[] = [];

  itemRefs.forEach((item) => {
    let itemIdRef = item['@_idref'];
    let htmlHref = itemIdToHtmlRef[itemIdRef];

    if (!htmlHref && fallbackData.has(itemIdRef)) {
      itemIdRef = fallbackData.get(itemIdRef) as string;
      htmlHref = itemIdToHtmlRef[itemIdRef];
    }

    let contentToParse = (data[htmlHref] as string) || '';

    for (const tagMatch of selfClosingContentTagsToFix) {
      const matches = contentToParse.match(new RegExp(`<${tagMatch}[^>]+?>`, 'gim')) || [];

      for (const match of matches) {
        if (match.endsWith('/>')) {
          contentToParse = contentToParse.replace(match, `${match.slice(0, -2)}></${tagMatch}>`);
        }
      }
    }

    if (importHTMLFixMode === ImportHTMLFixMode.EXTENDED) {
      contentToParse = contentToParse
        .replace(controlCharactersRegex, '')
        .replace(selfClosingTagsRegex, '>')
        .replace(htmlHexEntitiesRegex, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
        .replace(htmlDecEntitiesRegex, (_, dec) => String.fromCharCode(parseInt(dec, 10)))
        .replace('<!DOCTYPE html []>', '<!DOCTYPE html>')
        .trim();
    }

    let parsedContent = parser.parseFromString(contentToParse, 'text/html');
    let body = parsedContent.body;

    if (!body?.childNodes?.length) {
      parsedContent = parser.parseFromString(contentToParse, 'text/xml');
      body = parsedContent.querySelector('body')!;

      if (!body?.childNodes?.length) {
        throw new Error('解析 EPUB 时无法找到有效的正文内容');
      }
    }

    const htmlClass = parsedContent.querySelector('html')?.className || '';
    const bodyId = body.id || '';
    const bodyClass = body.className || '';

    for (const elm of [...body.querySelectorAll('image,img')]) {
      const attributes =
        elm.tagName.toLowerCase() === 'image'
          ? elm.getAttributeNames().filter((attr) => attr.endsWith('href'))
          : ['src'];

      for (const attr of attributes) {
        const value = elm.getAttribute(attr);

        if (value) {
          elm.setAttribute(attr, path.join(path.dirname(htmlHref), value));
        }
      }
    }

    let innerHtml = body.innerHTML || '';

    if (blobRelativeRe) {
      innerHtml = innerHtml.replace(blobRelativeRe, (match) => {
        const key = blobRelativeToKey.get(match);
        return key ? buildDummyBookImage(key) : match;
      });
    }

    const childBodyDiv = document.createElement('div');
    childBodyDiv.className = `ttu-book-body-wrapper ${bodyClass}`;
    if (bodyId) {
      childBodyDiv.id = bodyId;
    }
    childBodyDiv.innerHTML = innerHtml;

    const childHtmlDiv = document.createElement('div');
    childHtmlDiv.className = `ttu-book-html-wrapper ${htmlClass}`;
    childHtmlDiv.appendChild(childBodyDiv);

    const childWrapperDiv = document.createElement('div');
    childWrapperDiv.id = `${prependValue}${itemIdRef}`;
    childWrapperDiv.appendChild(childHtmlDiv);

    result.appendChild(childWrapperDiv);
    bookFiles.push({ href: htmlHref, wrapperId: childWrapperDiv.id, el: childWrapperDiv });

    const elementCharCount = countForElement(childWrapperDiv);

    currentCharCount += elementCharCount;

    // Image-only sections (fixed-layout / scanned EPUBs): strip the
    // page-margin via .ttu-no-text and tag their <img> / SVG <image> as
    // .book-page-image so BookImageZoom's `--book-image-scale` CSS var
    // applies (same rail the PDF/CBZ readers use). Detected by "no text
    // content but at least one image node" — a truly empty page (0 text,
    // 0 images) still gets .ttu-no-text like before.
    const hasText = !!childBodyDiv.textContent?.replace(/\s/g, '').length;
    const pageImages = childBodyDiv.querySelectorAll('img, image');

    if (!hasText) {
      childHtmlDiv.classList.add('ttu-no-text');
      childBodyDiv.classList.add('ttu-no-text');
      if (pageImages.length) {
        pageImages.forEach((img) => img.classList.add('book-page-image'));
      }
    }

    const mainChapterIndex = mainChapters.findIndex((chapter) =>
      chapter.reference.includes(htmlHref.split('/').pop() || '')
    );
    const mainChapter = mainChapterIndex > -1 ? mainChapters[mainChapterIndex] : undefined;
    const characters = currentCharCount - previousCharacterCount;

    if (mainChapter) {
      const oldMainChapterIndex = currentMainChapterIndex;

      currentMainChapter = mainChapter;
      currentMainChapterIndex = sectionData.length;
      currentMainChapterId = `${prependValue}${itemIdRef}`;

      sectionData.push({
        reference: currentMainChapterId,
        charactersWeight: characters || 1,
        label: currentMainChapter.label,
        startCharacter: currentMainChapterIndex
          ? (sectionData[oldMainChapterIndex].startCharacter as number) +
            (sectionData[oldMainChapterIndex].characters as number)
          : 0,
        characters
      });
    } else if (currentMainChapter) {
      (sectionData[currentMainChapterIndex].characters as number) += characters;

      sectionData.push({
        reference: `${prependValue}${itemIdRef}`,
        charactersWeight: characters || 1,
        parentChapter: currentMainChapterId
      });
    }

    previousCharacterCount = currentCharCount;
  });

  clearAllBadImageRef(result);
  fixXHtmlHref(result);
  linkBookFiles(bookFiles);

  return {
    element: result,
    characters: currentCharCount,
    sections: sectionData.filter((item: Section) => item.reference.startsWith(prependValue))
  };
}

function countForElement(containerEl: Node) {
  const paragraphs = getParagraphNodes(containerEl);

  let characterCount = 0;

  paragraphs.forEach((node) => {
    characterCount += getCharacterCount(node);
  });

  return characterCount;
}

function linkBookFiles(files: (BookFile & { el: HTMLElement })[]) {
  const idEls = files.map((f) => Array.from(f.el.querySelectorAll<HTMLElement>('[id]')));
  const renamed = renameRepeatedIds(idEls.map((els) => els.map((el) => el.id)));
  idEls.forEach((els, i) =>
    els.forEach((el) => {
      const next = renamed[i].get(el.id);
      if (next) el.id = next;
    })
  );
  const byHref = indexBookFiles(files);
  files.forEach((f, i) => {
    Array.from(f.el.getElementsByTagName('a')).forEach((tag) => {
      const oldHref = tag.getAttribute('href');
      if (!oldHref) return;
      tag.setAttribute('href', resolveBookHref(oldHref, i, files, byHref, renamed));
    });
  });
}

const fileOf = (href: string) => href.split('#')[0];

// Escape regex metacharacters in a literal path string. Book blob keys/paths
// can contain periods, hyphens, brackets.
function reEscape(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Replicates https://nodejs.org/api/path.html#path_path_relative_from_to
 */
function relative(fromPath: string, toPath: string): string {
  const fromDirName = path.dirname(fromPath);
  const toDirName = path.dirname(toPath);
  const toFilename = path.basename(toPath);

  if (fromDirName === toDirName) {
    return toFilename;
  }

  const fromParts = fromDirName === '.' ? [] : fromDirName.split('/');
  const toParts = toDirName === '.' ? [] : toDirName.split('/');

  if (fromParts.length >= toParts.length) {
    for (let i = 0; i < fromParts.length; i += 1) {
      if (fromParts[i] !== toParts[i]) {
        return path.join(
          '../'.repeat(fromParts.length - i) + toParts.slice(i).join('/'),
          toFilename
        );
      }
    }
  }
  for (let i = 0; i < fromParts.length; i += 1) {
    if (fromParts[i] !== toParts[i]) {
      return path.join('../'.repeat(fromParts.length - i) + toParts.slice(i).join('/'), toFilename);
    }
  }

  return path.join(toParts.slice(fromParts.length - toParts.length).join('/'), toFilename);
}
