## Why

0.1.0 是一次功能冲刺的产物：侧边栏、结果栈、命名参数都是新写的，而扫描注释与字面量的代码在四处各存一份、只读白名单在前后端各写一遍、SQL 编辑器路径没有行数与单元格上限。这些问题不会立刻报错，但会在"用户等的越久越像卡死""一份 HTML 里少了个 CSP""两条语句被两个扫描器判成不同结果"这类地方咬人。

## What Changes

- **一个扫描器**：新建 `shared/sql-lexer.ts`，把注释、字面量、`/*! ... */` 的识别规则集中；只读守卫、语句切分、命名参数、结果标题四处改为复用它。顺带修掉两处分歧：`--` 现在要求后跟空白（MySQL 规则），`/*! */` 在所有调用方都按可执行 SQL 处理。
- **一份只读策略**：新建 `shared/readonly.ts`，宿主与 webview 用同一个函数判断，删掉 webview 里复制的正则。
- **一份结果模型**：`history-data.ts`、`results-tabs.ts` 移入 `shared/`；msgpack 的打包/解包选项集中到 `shared/msgpack.ts`。
- **有界结果**：`MySqlClient.query()` 对没有顶层 `LIMIT` 的 `SELECT`/`WITH` 追加 `LIMIT 501`；单元格超过 8,192 字符时截断。结果面板 SHALL 说明这两种情况，不得把下限当成总行数。
- **连接与面板的生命周期**：`close()` 排队中的请求立即失败；重连加互斥；结果面板的 `plans` 随页签淘汰与 `dispose` 释放；加载 html 失败时丢弃面板状态。
- **SSH 非交互**：`ssh` 增加 `-o BatchMode=yes`，密钥口令或首次主机密钥不再拖到 15 秒超时。
- **加固**：三个 webview 注入 `Content-Security-Policy`；`/setState` 只接受已知的键；输出通道不再记录 `-- params:` 的取值；删除 `ui/scrollbar.ts` 与若干未使用导出；`information_schema` 索引读取补上 `SUB_PART` 与 `INDEX_TYPE`。

## Capabilities

### Modified Capabilities
- `sql-editor-results`：结果的行数上限与单元格上限，以及面板必须说明它们。
- `mysql-connection`：只读判定与 SQL 扫描规则单一化。

### New Capabilities
- 无（均为已有能力的实现修正）。

## Impact

- 代码：`shared/` 新增 5 个模块，`vscode/` 与 `ui/` 各改动十余个文件。
- 行为变化：无 `LIMIT` 的查询最多返回 500 行；超过 8,192 字符的单元格不再整段进入面板；`SELECT 1--2` 现在被当作一条语句（原先在 `--` 处被截断）。
- 无数据迁移：设置键与命令 id 未变。
