/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

// `label` doubles as the dispatch identity across the header components
// (`switch (detail)`, `find((it) => it.label === target)`). Translating it
// would break every callback. Instead each entry carries sidecar
// `labelKey` / `titleKey` fields that MergedHeaderIcon feeds through
// `$t()` at render time — untranslated identity is preserved on the
// wire, only the visible strings switch locale.
import {
  faArrowLeft,
  faBug,
  faChartLine,
  faClockRotateLeft,
  faCog,
  faEllipsisVertical,
  faFileArrowDown,
  faFileZipper,
  faFolderPlus,
  faHouse,
  faImages,
  faNoteSticky,
  faPercent,
  faScroll,
  faTabletScreenButton,
  faTriangleExclamation
} from '@fortawesome/free-solid-svg-icons';

export const mergeEntries = {
  MANAGE: {
    routeId: '/manage',
    label: '书库',
    labelKey: 'menu.manage.label',
    /**
     * A place, not a direction. It used to be the same leave-arrow the reader
     * uses, which put two near-identical arrows side by side in the page
     * header — 返回上一页 next to 返回书库 — and every other entry in that group
     * is a destination icon. Not faBook either: the statistics bar already
     * has a 书籍 tab with that icon.
     */
    icon: faHouse,
    title: '返回书库',
    titleKey: 'menu.manage.title'
  },
  SETTINGS: {
    routeId: '/settings',
    label: '设置',
    labelKey: 'menu.settings.label',
    icon: faCog,
    title: '阅读器设置',
    titleKey: 'menu.settings.title'
  },
  STATISTICS: {
    routeId: '/statistics',
    label: '统计',
    labelKey: 'menu.statistics.label',
    icon: faChartLine,
    title: '阅读统计',
    titleKey: 'menu.statistics.title'
  },
  NOTEBOOK: {
    routeId: '/notebook',
    label: '笔记本',
    labelKey: 'menu.notebook.label',
    icon: faNoteSticky,
    title: '高亮笔记本（跨书）',
    titleKey: 'menu.notebook.title'
  },
  TRANSLATE: {
    routeId: '/translate',
    label: '翻译',
    labelKey: 'menu.translate.label',
    // Not faLanguage — that's the locale picker's icon (switching the app
    // language). A scroll reads as "the translation workbench handles a
    // document" more clearly than the old bidirectional arrow.
    icon: faScroll,
    title: '打开翻译工作台',
    titleKey: 'menu.translate.title'
  },
  JUMP_TO_POSITION: {
    routeId: '',
    label: '跳转',
    labelKey: 'menu.jump.label',
    icon: faPercent,
    title: '跳转到进度（百分比）',
    titleKey: 'menu.jump.title'
  },
  READER_IMAGE_GALLERY: {
    routeId: '',
    label: '图片',
    labelKey: 'menu.imageGallery.label',
    icon: faImages,
    title: '打开图片库',
    titleKey: 'menu.imageGallery.title'
  },
  DOMAIN_HINT: {
    routeId: '',
    label: '域名提示',
    labelKey: 'menu.domainHint.label',
    icon: faTriangleExclamation,
    title: '正在使用旧域名',
    titleKey: 'menu.domainHint.title'
  },
  BUG_REPORT: {
    routeId: '',
    label: '问题反馈',
    labelKey: 'menu.bugReport.label',
    icon: faBug,
    title: '报告问题',
    titleKey: 'menu.bugReport.title'
  },
  FOLDER_IMPORT: {
    routeId: '',
    label: '导入文件夹',
    labelKey: 'menu.folderImport.label',
    icon: faFolderPlus,
    title: '从文件夹导入',
    titleKey: 'menu.folderImport.title'
  },
  FILE_IMPORT: {
    routeId: '',
    label: '导入文件',
    labelKey: 'menu.fileImport.label',
    icon: faFileArrowDown,
    title: '导入书籍文件',
    titleKey: 'menu.fileImport.title'
  },
  BACKUP_IMPORT: {
    routeId: '',
    label: '导入备份',
    labelKey: 'menu.backupImport.label',
    icon: faFileZipper,
    title: '从备份导入',
    titleKey: 'menu.backupImport.title'
  },
  KINDLE_IMPORT: {
    routeId: '',
    label: '从 Kindle 导入',
    labelKey: 'menu.kindleImport.label',
    icon: faTabletScreenButton,
    title: '导入 USB 连接的 Kindle 上还没导入过的书',
    titleKey: 'menu.kindleImport.title'
  },
  /** Trigger for the library's import dropdown; dispatches nothing itself. */
  IMPORT: {
    routeId: '',
    label: '导入',
    labelKey: 'menu.import.label',
    icon: faFileArrowDown,
    title: '导入',
    titleKey: 'menu.import.label'
  },
  /** Catch-all trigger for a collapsed icon group — the reader's overflow
   * menu, and the library / page headers below `lg`. Only ever used as a
   * `mergeTo` icon; it dispatches nothing itself, so its wording has to stay
   * generic (it used to name the reader's three items and then showed up on
   * the library bar listing something else entirely). */
  MORE: {
    routeId: '',
    label: '更多',
    labelKey: 'menu.more.label',
    icon: faEllipsisVertical,
    title: '更多操作',
    titleKey: 'menu.more.title'
  },
  /** Back to wherever you came from — the book you were reading, usually.
   *  Distinct from MANAGE, which always goes to the library. */
  BACK: {
    routeId: '',
    label: '返回',
    labelKey: 'menu.back.label',
    icon: faArrowLeft,
    title: '返回上一页',
    titleKey: 'menu.back.title'
  },
  CHANGELOG: {
    routeId: '/changelog',
    label: '更新历史',
    labelKey: 'menu.changelog.label',
    icon: faClockRotateLeft,
    title: '查看版本更新记录',
    titleKey: 'menu.changelog.title'
  }
};

/**
 * The main pages, in the one order every header shows them (NavStrip). 书库
 * last, so the way home is the rightmost thing in the window everywhere.
 */
export const NAV_DESTINATIONS = [
  mergeEntries.STATISTICS,
  mergeEntries.NOTEBOOK,
  mergeEntries.TRANSLATE,
  mergeEntries.SETTINGS,
  mergeEntries.MANAGE
];
