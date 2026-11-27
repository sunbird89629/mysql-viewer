## Context

0.1.0 的代码在一次冲刺里写完，几处横切的判断被就地实现：扫描 SQL 注释与字面量的逻辑在 `mysql-guard.ts`、`sql-statements.ts`、`sql-params.ts`、`results-tabs.ts` 各有一份；只读白名单在 `mysql-guard.ts` 与 `ui/main.tsx` 各写一遍；msgpack 的八个选项在四个文件里逐字复制。这些副本已经出现了行为差异。

同时，SQL 编辑器路径没有结果上限：`RESULT_ROW_LIMIT` 只截断显示，`client.query` 仍把整张表读进扩展宿主内存，再把 500 行 × 全长的 msgpack 消息推给 webview。

## Goals

- 一处规则、一处策略：任何"这段 SQL 里哪些是代码"的判断只有一个实现。
- 面板上出现的行数、单元格内容都有明确上限，并且面板自己说明何时生效。
- 会话关闭、面板加载失败、请求排队这些边界不再出现"请求永远等不到回答"或"坏面板被反复复用"。

## Non-Goals

- 不改命令 id、设置键、视图 id（配置迁移的成本高于收益）。
- 不引入流式读取或服务器端游标（改动会波及驱动封装与队列，超出本次范围）。
- 不改结果面板的信息架构。

## Decisions

### 词法器输出 span，而不是输出字符串

`spans(sql)` 返回覆盖整个输入的 `{ kind, from, to, bodyFrom, bodyTo }` 数组，`kind` 为 `code | comment | literal | executable`。调用方各自决定怎么处理：

- 守卫把注释换成空格、字面量换成 `''`、`/*! ... */` 展开成递归剥离后的正文；
- 语句切分只在 `code` 里找 `;`，并把 `/*! */` 整体算作语句内容；
- 命名参数在 `code` 与 `/*! */` 正文里找 `:name`；
- 结果标题只丢掉注释。

另一个方案是让词法器直接返回"剥好的 SQL"，但那会逼着四个调用方接受同一种替换（例如标题需要保留字面量、守卫需要抹掉字面量），等于把分歧搬进词法器。

`--` 之后必须有空白或控制字符才算注释（MySQL 规则）。此前只有守卫这样判断，切分与参数认为 `SELECT 1--2` 里 `--2` 是注释，会把语句从中间截断。

### 只读策略放在 `shared/readonly.ts`

`violation(sql)` 返回违规标签或 `null`。webview 用它决定是否在本地就报错（避免一次无意义往返），宿主用它抛出 `ReadOnlyViolation`。策略不是安全边界的一部分实现细节，而是被两处共享的同一份判断；真正的强制仍在宿主，因为 webview 的代码可以被替换。

### 行数上限放在 `MySqlClient.query()`

放在这里而不是编辑器，是因为它是所有读取的必经之路：编辑器、重跑、资源管理器元数据、补全探测。放在编辑器里，下一个调用方就会忘。`withRowLimit` 用词法器判断是否已有**顶层** `LIMIT`（子查询里的不算），只在 `SELECT`/`WITH` 上追加，并把上限放在新的一行，避免语句以 `-- 注释` 结尾时把 `LIMIT` 吞进注释。

代价是"总行数"变成下限。因此 `QueryResult.limited` 一路传到 `ResultTab.rowLimited`，面板据此说"语句没有 LIMIT，本次只取到 N 行"，而不是伪装成完整计数。

### 单元格上限 8,192 字符，面板明说

一次 500 行 × 全长的消息足以冻结 webview。上限放在构建显示行时（`shortenCell`），面板在被截断时说明"更长的值被截断，请用 SUBSTRING() 或表浏览器读取"。这样复制出来的内容与屏幕一致，不会出现"看起来完整、其实是前缀"的情况。

### 失败的面板不留状态

`ensure()` 里 `states.set()` 早于读取 html。读取失败时如果只抛出异常，后续每次运行都会命中这条状态并 `reveal()` 一个空白面板。现在失败即 `states.delete()` 加 `panel.dispose()`，并把消息监听器挂到面板自身的 dispose 上，而不是无限的 `context.subscriptions`。

### `plans` 跟随页签

重跑所需的信息（语句、参数、展示文本）以页签 id 为键存在宿主。页签被 5 条上限淘汰、被关闭、或会话被断开时都必须删除，否则一次会话的生命周期内只增不减。

### CSP 用 `script-src <cspSource>`

三个 webview 的脚本都是打包后的本地模块，没有内联脚本；`style-src` 保留 `'unsafe-inline'`，因为弹层位置与列宽用内联 style 表达。开发服务器（vite + node-http）不经过注入逻辑，因此不受影响。

### SSH 用 `BatchMode=yes`

扩展宿主没有 tty，口令或主机密钥提示无处可答。此前只能等到 15 秒超时，报"forward did not become ready"。`BatchMode` 让 ssh 立刻以自身错误退出，消息是"Permission denied (publickey)"这类可诊断的内容。

## Risks

- 追加 `LIMIT` 改变了用户语句的语义（只取前 501 行）。缓解：只在没有顶层 `LIMIT` 时追加，面板明确说明，且用户可用自己的 `LIMIT` 覆盖。
- `BatchMode=yes` 让需要在终端里输入口令的 `ssh` 场景彻底不可用（原本也只能靠超时失败）。缓解：README 说明使用 `~/.ssh/config` 与免交互密钥。
- CSP 上线后若某个 webview 依赖内联脚本会白屏。缓解：三个 html 的脚本都是外部模块；打包后核对。

## Migration

无。设置键、命令 id、视图 id 与快照 scheme 均未改动。
