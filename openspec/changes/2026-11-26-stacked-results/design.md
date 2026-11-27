# Design

## Context

见 `proposal.md`。相关现状：

- `ui/results.tsx` 的页签条：`label = tab.summary ?? sql.slice(0,48)`、`max-w: 280px`、`overflow-x: auto`、末尾 `n / 5`；同一时刻只有 `active` 一个结果渲染表格。
- `vscode/results-tabs.ts`：`addTab` 追加并保留最近 5 条、`closeTab`、`replaceTab`、`tabLabel`（48 字）、`statementSummary`（去注释、72 字）。
- 宿主只发消息：`begin` 追加一个 `running` 块，`update` 用同 id 填数据，`activeId` 指向最新一条。
- 单元格选择、列过滤、`Copy` 事件此前都绑定在"当前页签"上（`active`）。

## Goals / Non-Goals

**Goals:**

- 五条同前缀结果在标题上一眼可分辨，不靠悬停、不靠行数。
- 不再有横向滚动的结果条；窄面板（500px 左右）也能用。
- 5 个结果不等于 5 张全量表格的 DOM。
- 不改消息协议，宿主侧零改动。

**Non-Goals:**

- 不做左右分栏、下拉选择器、卡片总览（已作为原型对比过，选的是堆叠）。
- 不改结果面板之外的表格浏览器。
- 不改按语句执行、历史、参数绑定的任何行为。

## Decisions

### D1. 堆叠，而不是把页签做窄/做圆

页签的空间预算与识别需求直接冲突：名字要能放下"变化的那个条件"，横向就必然溢出。堆叠把每个结果变成一整行标题，宽度就是面板宽度；再多结果也只是往下排，滚动是垂直的，和表格读法一致。

### D2. 差异片段从 `WHERE` 起、从右侧截断

```ts
resultFragment(sql, max = 64)
// SELECT * FROM turn_events WHERE conversation_id='chat-…' AND sequence BETWEEN 20 AND 27
// → … AND sequence BETWEEN 20 AND 27
```

三点都有原因：

- **从 `WHERE` 起**：前面部分（`SELECT *`、表名）在所有结果里都一样，占位置却没信息。
- **从右侧截断**：被改的通常是筛选条件的尾部（范围、id）。取头部会得到 5 个相同的 `SELECT * FROM turn_events WHERE conversation_id='chat-new-38b86…`。
- **对齐到条件边界，且不切开 `BETWEEN x AND y`**：`sequence BETWEEN 20 AND 27` 里的 `AND` 不是条件分隔符，按它切会得到 `… AND 27`，丢掉范围起点。

序列里没有 `WHERE` 的语句（`SELECT 1`、`SHOW TABLES`）退回语句头部；同一条语句再执行一次时片段相同，由 `#n` 序号兜底。

### D3. 只有展开的块渲染表格

默认展开最新一条，其余折叠。宿主连续执行五条语句时，结束时 DOM 里只有一张表；用户手动展开第二条用于对照，此时两张表，符合"手动叠加"。

- 备选：全部展开。5 × 500 行 = 2500 行 DOM，加上每行的 `title` 与事件处理器，面板开一次就卡。
- 备选：手风琴（永远只开一个）。对照两条结果要来回点，和"堆叠便于连续阅读"的目标相悖。

### D4. 展开状态与"当前块"分离

`expanded: string[]` 是唯一的展开状态；每次消息到达时：

- 有新 id → `setExpanded([新 id])`（新结果独占展开）；
- 只有已有 id 被更新（`running` → 填数据）→ 保持用户当前的展开集合。

不引入"当前块"这种第二状态，避免"展开了但不是当前"的矛盾。

### D5. 键盘与滚动

`⌘⌥←/→` 走堆叠：目标块独占展开、滚动到可见。监听器只注册一次，通过 ref 读 `{ tabs, expanded }` —— 用 `useEffect` 依赖数组会因为 Preact 的 effect 刷新时机（提交之后才跑，兜底 ~100ms）在"结果刚到就按键"时读到空数组，这一点在 Playwright 里稳定复现过。

不用裸方向键：表格里方向键用于移动光标，`Esc` 已经用于清选区。

### D6. 单元格选择与列过滤带上结果 id

原来状态是 `selected: { row, column }` 与"当前页签"绑定。堆叠里可能出现两张表，选择必须写成 `{ tabId, row, column }`，列过滤的浮层也需要 `pickerFor: tabId`（同一时刻只有一个浮层）。`⌘C` 的复制处理器仍从 ref 读 `{ tab, cell }`，折叠时清空选择。
