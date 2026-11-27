# Proposal

## Why

结果面板里右键 → `Copy`（以及 ⌘C）不起作用：`ui/results_style.scss` 给整个文档设了 `select-none`（否则拖动会选文字，与"单击选中单元格"的交互冲突），而单击单元格只是把 React 状态改成一圈 `outline`，不产生 DOM 选区。浏览器的 Copy 命令复制的是当前选区，选区为空就是复制空内容：剪贴板不变、没有报错，用户只看到"点了没反应"。而 `Cut`/`Paste` 在只读网格里本来也无意义，webview 无法把它们从菜单里去掉。

现在唯一能复制单值的路径是 `Copy CSV` / `Copy JSON`：拿到整页再自己挑，一个字段也要先落下全部结果。

## What Changes

- 结果面板接管 `copy` 事件：有选中单元格时，把该单元格的**完整值**写进 `clipboardData` 并 `preventDefault()`。⌘C / Ctrl+C 与右键菜单的 `Copy` 走同一条路径。
- 取值取自结果行（`tab.rows[row][column]`），而不是 DOM 文本：被截断的单元格 DOM 里只有前 512 个字符加一句 `… double-click for the full value`。
- 用户自己选中了文字（表头那条语句是 `user-select: text`）时，处理器直接返回，把复制交回浏览器，`Copy SQL` 的行为不变。
- 页脚提示补上复制方式。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `sql-editor-results`: 新增「复制选中单元格」，要求 ⌘C 与菜单 `Copy` 复制选中单元格的完整值，且不劫持用户自己的文字选区。

## Impact

- `ui/results.tsx`（`copy` 监听与页脚提示）、`ui/tests/results_panel.spec.ts`（新增用例）。
- 无数据库、扩展宿主或依赖变化；VSIX 需要重新打包才能生效。
