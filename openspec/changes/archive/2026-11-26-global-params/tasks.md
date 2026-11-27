# Tasks

## 1. 参数解析

- [x] 1.1 `vscode/sql-params.ts`：新增 `globalParamsOf(lines)` —— 扫描整篇文档的所有 `-- global params:` 行并合并，语法错误带行号，同名重复声明报错且保留第一次的取值。验证：`npx tsc --noEmit` 无错误。
- [x] 1.2 `vscode/sql-params.ts`：`bindParams()` 增加可选 `mustBeUsed`，只对给定名字做"声明了但未使用"检查；缺值消息同时指出 `-- params:` 与 `-- global params:` 两个来源。默认行为不变（`mustBeUsed` 缺省为全部取值），既有测试不改。
- [x] 1.3 `vscode/sql-params.ts`：新增 `prepareParams(sql, block, globals)` —— 全局值打底、语句块覆盖、只把语句块的键传成 `mustBeUsed`。
- [x] 1.4 `vscode/sql-params-test.cjs`：覆盖多条 `-- global params:` 合并、重复声明报错（行号）、语法错误行号、`-- params:` 不被当成全局行；以及全局独用、与语句块并存、覆盖、语句块未使用报错、缺值、无占位符时全局值不报错。验证：`node sql-params-test.cjs` 全部通过。

## 2. 运行路径

- [x] 2.1 `vscode/native-query-editor.ts`：`prepare()` 改为调用 `prepareParams()`；`Ctrl+Enter` 路径从文档解析全局值，全局声明有语法错误时先报错、不执行。
- [x] 2.2 `vscode/native-query-editor.ts`：`runStatement` 接受第四个参数 `globals`（`[[name, value], ...]` 的 JSON），解析失败时记日志并退化为空表。
- [x] 2.3 `vscode/native-query-editor.ts`：新增 `recordingOf()` —— 历史里保存"这条语句用到、且未被本地块覆盖"的全局值，使历史条目自包含。既有历史用例的期望文本不变。
- [x] 2.4 `vscode/sql-lens.ts`：`Run (N params)` 改用语句实际绑定的占位符个数；提示按取值来源区分 `-- params:` / `-- global params:`；缺值时点名 `:name`；command 参数追加全局值 JSON。
- [x] 2.5 `vscode/lens-run-test.cjs`：捕获 code lens provider，断言两条语句各一个 `Run (1 param)`、参数含全局值、点击第二条语句按 `chat-42` 执行、历史条目带 `-- global params:` 前缀；另一份文档断言缺值提示点名 `:nobody`。验证：`cd vscode && npm test` exit 0。

## 3. 文档与规格

- [x] 3.1 `README.md`：新增 "Named parameters" 一节（示例、覆盖规则、任意行、重复声明报错）；顺手修掉 "Not supported" 里已经过时的 "parameter binding"。
- [x] 3.2 `openspec/changes/2026-11-26-global-params/`：proposal、design、tasks 与 `mysql-connection` 的 spec delta；`openspec validate --strict` 通过。
