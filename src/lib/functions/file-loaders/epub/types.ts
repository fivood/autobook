/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

export interface EpubMetadataMeta {
  '@_name': string;
  '@_content': string;
}

export interface EpubManifestItem {
  '@_href': string;
  '@_id': string;
  '@_media-type': string;
  '@_properties'?: string;
  '@_fallback'?: string;
}

export interface EpubSpineItemRef {
  '@_idref': string;
}

export interface EpubGuideReference {
  '@_type'?: string;
  '@_href'?: string;
}

export interface EpubContent {
  package: {
    metadata: {
      'dc:title':
        | string
        | {
            '#text': string;
          };
      'dc:language':
        | string
        | {
            '#text': string;
          };
      meta?: EpubMetadataMeta | EpubMetadataMeta[];
    };
    manifest: {
      item: EpubManifestItem[];
    };
    spine: {
      itemref: EpubSpineItemRef[];
    };
    guide?: { reference?: EpubGuideReference | EpubGuideReference[] };
  };
}

export interface EpubOPFContent {
  'opf:package': {
    'opf:metadata': {
      'dc:title':
        | string
        | {
            '#text': string;
          };
      'dc:language':
        | string
        | {
            '#text': string;
          };
      'opf:meta'?: EpubMetadataMeta | EpubMetadataMeta[];
    };
    'opf:manifest': {
      'opf:item': EpubManifestItem[];
    };
    'opf:spine': {
      'opf:itemref': EpubSpineItemRef[];
    };
    'opf:guide'?: { 'opf:reference'?: EpubGuideReference | EpubGuideReference[] };
  };
}

export function isOPFType(contents: EpubContent | EpubOPFContent): contents is EpubOPFContent {
  return (contents as EpubOPFContent)['opf:package'] !== undefined;
}
