# Proposal

## Why

双击单元格打开的值快照是一个 `sqlite-editor-snapshot` 文档：内容由 `TextDocumentContentProvider` 从内存 map 提供，没有 FileSystemProvider，因此是只读的；打开方式是 `preview: true`，所以下一次双击会把它替换掉。用户反馈"在这个编辑器里有时候复制不出来"。

代码里有三处会让这条路不可靠：

- `onDidCloseTextDocument` 一关页签就 `snapshots.delete()`。VS Code 在**重开已关闭的编辑器**（⌘⇧T、窗口恢复）时会重新向 provider 要内容，此时拿到的空串就是一个空白编辑器 —— 有页签、没内容、复制不出任何东西。
- `preview: true` 让快照页签被下一次双击静默顶掉。用户以为自己还在看刚才那个值，其实页签已经换人。
- 复制完全依赖 `⌘C`：需要有焦点在编辑器上、需要有选区（或依赖 `editor.emptySelectionClipboard`）。焦点还在 webview 里时按 `⌘C`，命令跑在 webview 里，剪贴板保持原样。

## What Changes

- 快照页签改成 `preview: false`，并显式 `preserveFocus: false`：页签不被顶掉，打开后焦点确实在编辑器。
- 快照内容不再随文档关闭删除，改成有上限的 LRU（20 条 / 1600 万字符），重开已关闭的编辑器仍能拿到内容；另存一份独立模块 `vscode/snapshot-store.ts`，可单测。
- 新增命令 `MySQL Viewer: Copy Value`，只挂在快照文档的编辑器标题栏（`when: resourceScheme == 'sqlite-editor-snapshot'`），把整篇快照写进剪贴板 —— 不依赖焦点与选区。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `sql-editor-results`: 新增「快照文档可复制」：快照内容 SHALL 在有上限的缓存里保留、页签 SHALL NOT 被下一次打开替换、SHALL 提供不依赖 ⌘C 与选区的复制入口。

## Impact

- 新增 `vscode/snapshot-store.ts`、`vscode/snapshot-store-test.cjs`。
- 修改 `vscode/extension.ts`（快照存储、`preview: false`、`copyValue` 命令、provider 读取）、`vscode/package.json`（命令、`editor/title` 菜单、activation event、测试脚本）、`vscode/.vscodeignore`。
- 无数据库与依赖变化。
