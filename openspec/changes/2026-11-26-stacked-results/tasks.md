# Tasks

## 1. 差异片段

- [x] 1.1 `vscode/results-tabs.ts`：新增 `resultFragment(sql, max = 64)` —— 去掉注释后取第一个 `WHERE` 起的部分；超长从右侧截断、对齐到 ` AND `/` OR ` 条件边界，且按 `BETWEEN x AND y` 规则跳过范围内部的 `AND`；没有 `WHERE` 时退回语句开头。验证：`npx tsc --noEmit` 无错误。
- [x] 1.2 `vscode/results-tabs-test.cjs`：四个不同范围得到四个不同片段、每个以对应范围结尾并以 `… ` 开头、`#3` 片段以 `… AND sequence BETWEEN` 开头（不是 `… AND 27`）、短筛选整段显示、没有 `WHERE` 时用语句开头、注释不进片段。验证：`results-tabs: all assertions passed`。

## 2. 堆叠布局

- [x] 2.1 `ui/results.tsx`：页签条换成 `stack-toolbar`（`n / 5` + 全部折叠/全部展开）+ `.stack`；每块标题为 `▸ #n 差异片段  行数 · 耗时`，右侧独立关闭按钮；展开块内保留语句、列过滤、Copy SQL/CSV/JSON、Re-run、表格与页脚。验证：`cd ui && npx tsc --noEmit` 通过。
- [x] 2.2 `ui/results.tsx`：`expanded: string[]` 为唯一展开状态；新 id 到达时独占展开，`running → 填充` 的同 id 更新不动展开集合；消失的 id 从展开集合里移除。折叠时清除该块的单元格选择。
- [x] 2.3 `ui/results.tsx`：单元格选择改为 `{ tabId, row, column }`，列过滤浮层改为 `pickerFor: string | null`；`⌘C` 处理器仍从 ref 读 `{ tab, cell }`。
- [x] 2.4 `ui/results.tsx`：`⌘⌥←/→`（`Ctrl+Alt` 亦可）切换结果，目标块独占展开并 `scrollIntoView`；监听器只注册一次，用 ref 读展开状态（依赖数组会在 Preact 刷新 effect 前读到空数组）。
- [x] 2.5 `ui/results_style.scss`：删除 `.tabstrip`/`.tab*` 与 `.result`，新增 `.stack-toolbar`/`.stack*`；`.body` 不再 `flex-1`，表格随行数增长，滚动交给 `.stack`。

## 3. 测试

- [x] 3.1 `ui/tests/results_panel.spec.ts`：新增 `openPanel()` —— 通过 `acquireVsCodeApi` 捕获 `sqlite3-editor-results-ready` 握手后再投递结果，消除"空状态已渲染但监听器未注册"导致的丢消息（此前 `the running tab hides the table` 会偶发失败）。所有用例改用 `openPanel()`。
- [x] 3.2 新增 4 个用例：5 个结果只渲染 1 张表且标题片段互不相同；手动展开叠加 + 全部折叠/全部展开 + 关闭发送 `{command:"close", id}`；新结果折叠旧的但两条都保留；`Ctrl+Alt+←/→` 切换结果。验证：`npx playwright test tests/results_panel.spec.ts` 10 passed。

## 4. 规格

- [x] 4.1 `openspec/changes/2026-11-26-stacked-results/`：proposal、design、tasks 与 `sql-editor-results` 的 spec delta（移除「一个语句一个页签」，新增「一次执行一个结果块」「结果块展开与切换」）；`openspec validate --strict` 通过。
