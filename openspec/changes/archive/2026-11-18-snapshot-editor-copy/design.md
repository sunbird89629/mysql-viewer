# Design

## Context

见 `proposal.md`。相关现状（`vscode/extension.ts`）：

```ts
const snapshots = new Map<string, string>()
snapshots.set(uri.toString(), text)
void vscode.workspace.openTextDocument(uri)
    .then((doc) => vscode.window.showTextDocument(doc, { viewColumn: Beside, preview: true }))
vscode.workspace.registerTextDocumentContentProvider("sqlite-editor-snapshot", {
    provideTextDocumentContent: (uri) => snapshots.get(uri.toString()) ?? "",
})
vscode.workspace.onDidCloseTextDocument((doc) => { if (doc.uri.scheme === "sqlite-editor-snapshot") { snapshots.delete(...) } })
```

## Goals / Non-Goals

**Goals:**

- 快照页签里的内容在任何时刻都能被复制，包括重开已关闭的页签之后。
- 复制不依赖焦点位置与选区。
- 内存有上限：值可能是几百 KB 的 JSON。

**Non-Goals:**

- 不改快照的只读性质（它不该被写回数据库）。
- 不接管编辑器里的 `⌘C`：那属于 VS Code，扩展没有这个钩子。
- 不改双击打开快照的交互本身。

## Decisions

### D1. `preview: false`

预览页签会被下一次 `showTextDocument(..., { preview: true })` 替换，替换即关闭旧文档。用户正在复制那个值时页签消失，看起来就像"复制失效"。改成常驻页签后，值只有在用户显式关闭时才消失。

代价：连续双击多个单元格会积累页签。可接受 —— 页签上写着来源（`cell · <session>`），关掉也是用户决定的事。同时显式写 `preserveFocus: false`，把"打开后焦点在编辑器"变成明确契约，而不是依赖默认值。

### D2. 有上限的 LRU 代替"关闭即删"

`onDidCloseTextDocument` 删除内容的前提是"文档关了就不会再被问"。这个前提不成立：VS Code 重开已关闭的编辑器时会重新调用 provider，拿不到内容就是一个空白编辑器 —— 用户有机会得到一个"有页签、无内容、复制不出东西"的文档。

`createSnapshotStore()` 保留最近 20 条 / 最多 1600 万字符，插入顺序即淘汰顺序，`read()` 把条目移到队尾（正在看的最后才淘汰）。`remember()` 之后即使超预算也保留刚写入的那条：把它自己淘汰掉等于制造同一个空白编辑器。

- 备选：继续关闭即删，`provideTextDocumentContent` 改成返回一句"内容已释放，请重新双击"。多一次往返，用户仍然拿不到值。
- 备选：不限量保留。一次会话里双击几十个大 payload 就能吃掉几百 MB 扩展宿主内存。

### D3. 增加一个不依赖 ⌘C 的复制入口

`MySQL Viewer: Copy Value` 注册到 `editor/title`，`when: resourceScheme == 'sqlite-editor-snapshot'`，把 `editor.document.getText()` 写进剪贴板。它绕开三个变量：焦点在哪、有没有选区、`editor.emptySelectionClipboard` 的取值。

之所以不是"接管编辑器里的 copy 事件"：扩展只能拿到 `TextEditor`，没有 DOM，无从拦截编辑器的复制命令。

### D4. 不改成 untitled 文档

`openTextDocument({ language, content })` 得到的未命名文档可写、复制行为与普通文件一致，能顺手绕过只读。代价是标题变成 `Untitled-1`，丢掉"这个值来自哪张表、哪一行"的信息，也丢掉 `sqlite-editor-snapshot` 这个可用来挂菜单的 scheme。只读本身并不是复制的障碍（`editor.action.clipboardCopyAction` 没有 `when` 限制，只有 `cut` 是 `when: writable`），所以为了复制放弃命名不划算。
