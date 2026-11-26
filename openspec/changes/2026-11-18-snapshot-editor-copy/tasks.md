# Tasks

## 1. 快照存储

- [x] 1.1 新增 `vscode/snapshot-store.ts`：`createSnapshotStore({ entries?, chars? })`，插入顺序即淘汰顺序，`read()` 把条目移到队尾，`remember()` 后即使超预算也保留刚写入的那条；`forget()` 与 `size`/`chars` 暴露给调用方。验证：`npx tsc --noEmit` 无错误。
- [x] 1.2 新增 `vscode/snapshot-store-test.cjs`：读写与未知 key、条目数淘汰、`read()` 提升优先级、字符预算淘汰（含"单条超预算仍保留"）、同 key 覆盖不重复计数、`forget()` 释放字符数。验证：`node snapshot-store-test.cjs` 全部通过。

## 2. 快照页签

- [x] 2.1 `vscode/extension.ts`：`snapshots` 从 `Map` 换成 `createSnapshotStore()`，创建位置移到 `openSnapshot` 之前；provider 用 `snapshots.read()`；删除 `onDidCloseTextDocument` 里的 `delete`；打开失败时 `snapshots.forget()`。
- [x] 2.2 `vscode/extension.ts`：`showTextDocument` 改为 `preview: false, preserveFocus: false`，并注明"页签不被下一次双击替换"。
- [x] 2.3 `vscode/extension.ts` + `vscode/package.json`：新增命令 `sqlite3-editor.copyValue`（`MySQL Viewer: Copy Value`），handler 只在 `uri.scheme === "sqlite-editor-snapshot"` 时把 `editor.document.getText()` 写入 `vscode.env.clipboard`；`editor/title` 菜单用 `when: resourceScheme == 'sqlite-editor-snapshot'` 挂出；补 activation event。验证：打包后的 `extension.js` 含 `sqlite3-editor.copyValue`，包内 `package.json` 的 commands 与 menus 都含该项。
- [x] 2.4 `vscode/package.json` 的 `npm test` 加入 `snapshot-store.ts` 打包与 `snapshot-store-test.cjs`；`.vscodeignore` 排除这两个新文件。验证：`cd vscode && npm test` exit 0，全部断言通过。

## 3. 规格

- [x] 3.1 `openspec/changes/2026-11-18-snapshot-editor-copy/`：proposal、design、tasks 与 `sql-editor-results` 的 spec delta；`openspec validate --strict` 通过。
