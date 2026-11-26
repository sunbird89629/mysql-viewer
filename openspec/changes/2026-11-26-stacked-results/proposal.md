# Proposal

## Why

结果面板是一排页签，页签名取自语句前缀（`tabLabel` 取语句前 48 字）。同一条语句换 `WHERE` 参数执行四次，得到四个完全同名的页签：`SELECT * FROM turn_events…`，只能靠 `4 rows / 8 rows` 区分，而两个 4 行又完全一样。页签还会横向滚出可视区 —— 第 5 个结果在屏幕外，横向滚动条是结果面板里最不该出现的东西。

根因不是样式，是**作用域**：页签把"名字"压进 120 像素，而识别一条结果需要的是序号、变化的那段条件、行数与耗时。

## What Changes

- 页签换成**纵向堆叠的结果块**：一次执行追加一块，最新的在最后并自动展开；标题行是 `#3  … AND sequence BETWEEN 20 AND 27   8 rows · 193 ms`。
- **差异片段**代替语句前缀：从第一个 `WHERE` 起截取，超长时从右侧截断（并对齐到 ` AND ` / ` OR ` 条件边界，且不切开 `BETWEEN x AND y`），因为被改的通常是筛选条件的尾部。
- **懒渲染**：只有展开的块渲染表格。新结果到达时展开它并折叠其它块，手动展开可以叠加；工具栏提供「全部折叠 / 全部展开」。
- 键盘 `⌘⌥←/→`（Windows `Ctrl+Alt+←/→`）在结果之间切换，目标块独占展开并滚动到可见。
- 结果块数量上限仍是 5，超出移除最旧的；关闭一块只影响该块，关掉最后一块关闭面板。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `sql-editor-results`：删除「一个语句一个页签」，由「一次执行一个结果块」与「结果块展开与切换」两条要求替代。

## Impact

- `ui/results.tsx`（页签 → 堆叠、展开状态、键盘、每块独立的工具栏与列过滤、单元格选择带 tabId）、`ui/results_style.scss`（`.tabstrip/.tab` → `.stack*`）、`vscode/results-tabs.ts`（新增 `resultFragment`）、`vscode/results-tabs-test.cjs`、`ui/tests/results_panel.spec.ts`。
- 协议与宿主不变：消息仍是 `{ tabs, activeId, session, error }`，命令仍是 `close` / `rerun` / `openValue`。
- 无数据库与依赖变化。
