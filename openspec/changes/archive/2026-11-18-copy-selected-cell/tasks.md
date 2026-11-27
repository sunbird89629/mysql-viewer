# Tasks

## 1. 结果面板复制选中单元格

- [x] 1.1 `ui/results.tsx`：新增 `copyTarget` ref（`{ tab, cell }`，渲染期赋值）与只注册一次的 `document` `copy` 监听；有选中单元格时把 `tab.rows[row][column]` 写入 `clipboardData` 并 `preventDefault()`；用户存在非折叠选区时直接返回。验证：`cd ui && npx tsc --noEmit` 无错误。
- [x] 1.2 `ui/results.tsx`：页脚提示改为「单击选中、双击打开、⌘C 或 Ctrl+C 复制、Esc 清除」。
- [x] 1.3 `ui/tests/results_panel.spec.ts`：新增用例断言三件事——无选中时处理器不接管（`defaultPrevented === false`）；单击一个 608 字符的截断单元格后，`copy` 事件写出的是完整值且被接管，而单元格仍显示 `… double-click for the full value`；用 Range 选中表头语句后处理器不接管。验证：`npx playwright test tests/results_panel.spec.ts` 6 个用例通过。
- [x] 1.4 真实按键验证：在浏览器里单击单元格后按 ⌘C，`navigator.clipboard.readText()` 得到 608 个字符的完整值（不是前 512 字符的预览）。

## 2. 规格

- [x] 2.1 `openspec/changes/2026-11-18-copy-selected-cell/`：proposal、design、tasks 与 `sql-editor-results` 的 spec delta；`openspec validate --strict` 通过。
