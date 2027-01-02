// PWA-only dictionary. Different feature set than desktop — no
// keyboard-shortcuts panel, no notebook, no AI, no dictionary popup.
// Structure by feature area; alphabetical within each namespace.
export default {
  // Language picker (inside sync-settings sheet since PWA has no top nav)
  'locale.label': '界面语言',
  'locale.zh': '中文',
  'locale.en': 'English',
  'locale.ja': '日本語',

  // Duration formatter (formatDuration in +page.svelte)
  'duration.seconds': '{n} 秒',
  'duration.minutes': '{n} 分',
  'duration.hours': '{h} 时 {m} 分',

  // Landing page (before opening a book)
  'landing.dropHint': '松开导入',
  'landing.lead': '逐字浮现 + 扫描 PDF 滑屏。支持 .txt / .epub / .md / .pdf。',
  'landing.leadSub': '桌面端可以直接把文件拖进这里。',
  'landing.dropAria': '文件拖放区',
  'landing.pickFile': '选择文件',
  'landing.loading': '读取中…',
  'landing.recentTitle': '最近读过',
  'landing.recentPagesPdf': '第 {page} / {total} 页 · PDF',
  'landing.recentPct': '{pct}% · {preview}…',
  'landing.recentDelete': '删除记录',
  'landing.recentHint': '点条目从上次的位置继续；打不开时会让你重新选同一个文件。',
  'landing.syncOpen': '跨设备同步阅读时长',
  'landing.desktopFullLink':
    '桌面完整版（高亮 / 笔记本 / AI / 离线词典 / Obsidian 同步）：{link}',

  // Ingest / load progress
  'ingest.pdfProgress': '渲染第 {loaded} / {total} 页…',
  'ingest.readFail': '读取失败：{err}',
  'ingest.noReadableContent': '这个文件好像没有可读内容',
  'ingest.hashMismatch': '这不是同一本书：哈希不对。换个文件再试。',
  'ingest.pdfPreview': '共 {n} 页',

  // Footnote sheet (EPUB notes lifted out of the text)
  'note.title': '注释',
  'note.close': '关闭',

  // Reader top bar
  'reader.close': '‹ 关闭',
  'reader.immersiveOn': '沉浸模式',
  'reader.immersiveOff': '退出沉浸',
  'reader.showBar': '展开控制栏',
  'reader.progressAria': '今日累计 (含其它设备)',
  'reader.pdfProgress': '{cur}/{total} 页 · {duration}',
  'reader.textProgress': '{pct}% · {duration}',

  // PDF viewer bottom bar
  'pdf.prevPage': '上一页',
  'pdf.nextPage': '下一页',
  'pdf.pageOf': '第 {cur} / {total} 页',
  'pdf.resumeTooltip': '切回 App 时回到原位置',
  'pdf.resume': '续读',
  'pdf.alt': '第 {n} 页',

  // Reading-mode switch (typewriter / scroll)
  'mode.auto': '自动播放',
  'mode.label': '阅读方式',

  // Typewriter bottom bar + controls
  'mode.manual': '手动滑屏',
  'typewriter.speedUnit': '{n} 字/秒',
  'typewriter.play': '播放',
  'typewriter.pause': '暂停',
  'typewriter.resumeTooltip': '切回 App 时若之前在播则继续',
  'typewriter.resume': '续读',
  'typewriter.chapterStop': '章止',
  'typewriter.epubStyle': '原书样式',
  'typewriter.epubStyleTooltip': '显示书里的粗体、斜体、居中和引用缩进',
  'typewriter.tocSummary': '目录 · {n} 章',
  'typewriter.untitledChapter': '（无标题段 {n}）',
  'typewriter.restart': '从头开始',

  // Statistics page (stats-sheet.svelte)
  'stats.title': '阅读统计',
  'stats.close': '关闭',
  'stats.syncFail': '没连上同步服务，其它设备的数据可能不是最新的：{err}',
  'stats.localOnly': '现在只有这台设备的数据。',
  'stats.setupSync': '设置同步',
  'stats.empty': '还没有阅读记录',
  'stats.emptyRange': '这段时间没有阅读记录',
  'stats.range.week': '本周',
  'stats.range.month': '本月',
  'stats.range.year': '今年',
  'stats.range.all': '全部',
  'stats.time': '阅读时长',
  'stats.chars': '字数',
  'stats.days': '阅读天数',
  'stats.streak': '连续天数',
  'stats.streakLongest': '最长 {n}',
  'stats.trend.day': '每天',
  'stats.trend.month': '每月',
  'stats.trend.year': '每年',
  'stats.peak': '最多：{label} · {duration}',
  'stats.calendar': '近一年',
  'stats.calendarHint': '点一格看那天读了多久',
  'stats.less': '少',
  'stats.more': '多',
  'stats.modes': '阅读方式',
  'stats.mode.tts': '朗读',
  'stats.mode.typewriter': '打字机',
  'stats.mode.manual': '手动',
  'stats.modesNote': '旧版本没有记录打字机时长，那部分算在手动里。',
  'stats.books': '书籍',
  'stats.charCount': '{n}字',
  'stats.daily': '每日明细',
  'stats.showAll': '显示全部（{n}）',

  // Sync settings sheet (opens from the ⇅ fab)
  'sync.title': '跨设备同步',
  'sync.close': '关闭',
  'sync.description':
    '32 字符 token 是认证。先在桌面端「设置 → 数据 → 同步」生成，把同一串粘进下方；或直接在这里生成、复制到桌面端。',
  'sync.enable': '启用同步',
  'sync.tokenPlaceholder': '粘贴 32 字符 token（自动保存）',
  'sync.generate': '生成',
  'sync.copy': '复制',
  'sync.deviceIdLabel': '本机 device-id：',
  'sync.deviceIdUnset': '（未生成）',
  'sync.pushNow': '立刻推送',
  'sync.pullNow': '立刻拉取',
  'sync.lastSync': '上次：{time}',
  'sync.never': '从未',
  'sync.tokenInvalid': 'token 必须是 32 字符 hex',
  'sync.saved': '已保存，同步已开启',
  'sync.tokenCleared': 'token 已清除',
  'sync.generated': '已生成。把它粘到桌面端「设置 → 数据 → 同步」即可对接',
  'sync.copyFail': '复制失败：{err}',
  'sync.enabled': '同步已启用',
  'sync.disabled': '同步已关闭',
  'sync.pushing': '推送中…',
  'sync.pushed': '已推送 {n} 条',
  'sync.notEnabled': '未启用同步',
  'sync.pushFail': '推送失败：{err}',
  'sync.pulling': '拉取中…',
  'sync.pulled': '已拉取，云端共 {n} 本书',
  'sync.pullFail': '拉取失败：{err}',

  // Install prompt chip (+layout.svelte)
  'install.prompt': '安装到主屏幕',
  'install.dismiss': '关闭'
};
