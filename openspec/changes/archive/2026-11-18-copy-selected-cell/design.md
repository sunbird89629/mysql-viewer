# Design

## Context

见 `proposal.md`。相关现状：

- `ui/results_style.scss:24` 的 `body { … select-none }` 关掉了整个结果面板的文本选择，只有 `.head .sql` 恢复了 `user-select: text`。
- `ui/results.tsx` 的单元格只有 `onClick`（写 `selected` 状态，用 `td.selected` 的 `outline` 表示）与 `onDblClick`（把值交给宿主打开快照）。没有任何 `copy`／键盘监听。
- 结果行是 `string[][]`，截断只发生在渲染时（`value.slice(0, 512)` 加提示），原始值一直留在 `tab.rows` 里。

## Goals / Non-Goals

**Goals:**

- 右键菜单的 `Copy` 与 ⌘C 复制选中单元格的完整值，不需要剪贴板权限、不经过扩展宿主。
- 点了就生效：不依赖下一次渲染或绘制之后才挂上的监听。
- 不破坏「选中表头语句再复制」这条既有路径。

**Non-Goals:**

- 不恢复单元格的文本选择，也不复制多选、整行或整列。
- 不改 `Copy CSV` / `Copy JSON` / `Copy SQL` 的行为，也不给菜单加自定义项（webview 的右键菜单不可定制）。

## Decisions

### D1. 接管 `copy` 事件，写 `clipboardData`

```ts
const onCopy = (event: ClipboardEvent) => {
    if (selection !== null && !selection.isCollapsed) { return }   // 用户自己选的文字优先
    const value = tab.rows[cell.row]?.[cell.column]
    if (value === undefined) { return }
    event.clipboardData?.setData("text/plain", value)
    event.preventDefault()
}
document.addEventListener("copy", onCopy)
```

`clipboardData` 在 `copy` 事件里是同步可写、无需权限的，所以这条路在 webview 里没有 `navigator.clipboard` 的授权与异步问题。监听挂在 `document` 上，⌘C 与右键菜单 `Copy` 都会经过它。

- 备选：只加一个「Copy Cell」按钮。多一个 UI 元素，且用户刚才按的就是菜单里的 `Copy`。
- 备选：`navigator.clipboard.writeText` + 键盘监听。要自己判断 ⌘C/Ctrl+C（平台差异）与焦点，且右键菜单的 `Copy` 不会经过它。

### D2. 值与选中状态放在 ref 里，监听只注册一次

第一版把 `active` 与 `selected` 放进 `useEffect` 的依赖数组。Preact 在提交之后才刷新 effect（最多等一帧，兜底 100ms），于是在「刚点完单元格就按 ⌘C」时，处理器闭包里读到的还是 `selected === null`，复制静默失败——Playwright 用例稳定复现了这一点。

改成 `useRef` + 渲染期赋值：

```ts
copyTarget.current = { tab: active, cell: selected }   // 渲染期写，提交后立即是最新值
useEffect(() => { /* 只读 copyTarget.current */ }, [])
```

ref 的赋值与 DOM 提交同步，因此点完就能复制。

### D3. 取行数据，不取单元格文本

被截断的单元格 DOM 里是 `value.slice(0, 512)` 加 `… double-click for the full value`。用 `td.textContent` 会把这些提示文字一起复制、并丢掉后半段值。`tab.rows[row][column]` 是原始值，`Copy CSV` 也用同一份数据。
