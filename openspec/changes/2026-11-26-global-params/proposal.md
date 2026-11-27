# Proposal

## Why

命名参数现在只能按语句声明：`-- params:` 必须紧邻语句上方（`paramsBlockAt()` 向上跳过空行与注释，遇到第一个非注释行就返回 `null`）。同一个值出现在三句里，就得把同一个 UUID 抄三遍；值一变，三处都要改，漏一处就是一个静默的错误结果。

`-- params:` 是语句级作用域，这本身没错 —— 错在没有文件级作用域，于是"这个文档里所有语句都在看同一行数据"这种常见用法只能靠复制。

## What Changes

- 新语法 `-- global params: name = value, name2 = value2`，声明**文件级全局参数**：整篇文档的任意一行都可以写，对文档里的每条语句生效。
- 语句自己的 `-- params:` 块覆盖同名全局值。合并后绑定；"声明了但没用"只检查语句自己的块，因为全局值可能是给别的语句用的。
- 同一个名字声明两次报错（第二行不会静默覆盖第一行），语法错误的全局行带上行号。
- `Run` 链接按**语句实际绑定的占位符个数**计数（不再数声明了几项），并根据取值来自 `-- params:` 还是 `-- global params:` 给出不同提示；没有任何取值的占位符在提示里点名。
- 查询历史里保存的语句带上它用到的全局取值（`-- global params: chat_id = '...'`），所以从历史重新打开的那份文档可以独立运行。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `mysql-connection`: 「SQL 文档中的命名参数」从"语句级声明"扩展为"文件级 + 语句级两层作用域"，并规定优先级、重复声明与计数规则。

## Impact

- `vscode/sql-params.ts`（`globalParamsOf()`、`prepareParams()`、`bindParams()` 的可选 `mustBeUsed`）、`vscode/sql-lens.ts`（计数、提示、把全局值随点击传给宿主）、`vscode/native-query-editor.ts`（`run()` 与 `runStatement` 合并全局值；历史记录自包含）。
- 测试：`vscode/sql-params-test.cjs` 新增全局参数用例，`vscode/lens-run-test.cjs` 覆盖"一个全局值、两条语句、点击第二条"的完整链路。
- 无数据库、依赖与设置变化。
