# Design

## Context

见 `proposal.md`。相关现状：

- `paramsBlockAt(lines, startLine)` 从语句往上走，空行与注释行跳过，遇到第一个非注释行就 `return null`。对第二条语句来说，往上第一个非注释行就是第一条语句的 `SELECT`，所以它必须自带一块。
- `bindParams(sql, values)` 做三项检查：占位符都有值、声明的值都被用到、没有占位符时不允许声明。后两项在"全局值 + 多条语句"下会误报 —— 一个全局值不可能被每条语句都用到。
- `sql-lens.ts` 的 `Run (N params)` 数的是**声明项数**（`parseParams(block).values.size`），不是语句绑定的个数。
- `native-query-editor.ts` 把"绑定后的语句 + 取值"交给结果面板；`source`（带 `-- params:` 前缀的原文）进入查询历史，历史条目可以被重新打开成一份文档。

## Goals / Non-Goals

**Goals:**

- 一个值只写一次，对整篇文档生效。
- 语句级仍能覆盖，同一个文档里不同语句可以用不同的 limit。
- 语法错误、重复声明、缺值都在发送前报出来，并指到具体位置。
- 历史条目自包含：从历史重新打开的文档能独立运行。

**Non-Goals:**

- 不做参数组/命名空间（`-- use:` 之类）、不做跨文件、不做环境变量注入。
- 不改 `:name` 到 `?` 的绑定规则，也不改注释与字面量的跳过逻辑。
- 不让全局值互相引用。

## Decisions

### D1. 复用 `-- params:` 的语法，只加一个前缀词

`-- global params: chat_id = "x", limit = 10` 与 `-- params:` 共用 `parseParams()`：同样的引号、数字、`NULL`/`true`/`false`、同样的逗号切分规则。正则 `^--\s*global\s+params\s*:` 与 `^--\s*params\s*:` 不会互相误匹配（`global` 让第二个不成立）。

- 备选：`-- globals:`。更短，但和 `-- params:` 看不出关系，读文档的人要记两套写法。
- 备选：独立语法（`SET @x`）。MySQL 用户变量在 `multipleStatements: false` 的连接里不跨语句保留，做不到。

### D2. 写在任意行，整篇生效

`globalParamsOf(lines)` 扫完整篇文档，所以写在开头、写在某条语句旁边、甚至写在文件末尾都一样生效。这让"写语句时顺手加一个全局值"不需要回到文件顶部。

重复声明同名是错误而不是"后者生效"：两个地方写同一个名字，多半是复制粘贴时的疏忽，静默取一个会让另一处永远不生效。

### D3. 语句块覆盖全局值，且只检查语句块

```ts
const merged = new Map(globals)
for (const [name, value] of local.values) { merged.set(name, value) }
bindParams(sql, merged, { mustBeUsed: new Set(local.values.keys()) })
```

`mustBeUsed` 是这层的全部关键：没有它，"全局声明了 `chat_id`，但这句语句只用 `limit`"会被判成"声明了未使用的参数"。语句自己那块仍然严格检查，因为它是写在这条语句旁边、只服务这条语句的，里面的错字应该被抓住。

### D4. `Run` 按实际绑定数计数

`(N params)` 改成 `new Set(placeholderNames(statement.sql)).size`。原来的实现数声明项，在全局值出现后必然偏大（比如两条语句共用一个全局值，其中一条不用它，也会显示 2）。今天这个数字还多了一层用途：它提示这条语句会向服务器发几个 `?`。

提示文本也随取值来源变：`from its -- params: line` / `from the document-wide -- global params:`；有占位符没有任何取值时，提示里直接点名 `:name`。

### D5. 全局值随点击传给宿主

`Run` 的 command 参数从 `[session, sql, block]` 变成 `[session, sql, block, globalsJson]`，`globalsJson` 是 `[[name, value], ...]` 的 JSON（值只有 string/number/boolean/null，JSON 安全）。宿主不再重新解析文档：lens 已经解析过，点到哪一行就该按当时看到的那份值执行。

`Ctrl+Enter` 这条路本来就有文档，直接从 `doc` 里解析全局值。

### D6. 历史条目自包含

历史存的是 `source`（原文 + 参数块前缀）。若只存 `-- params:` 而丢掉了全局值，从历史重新打开的那份文档就会缺值、跑不起来。所以 `recordingOf()` 把**这条语句用到、且没有被本地块覆盖**的全局值拼回前缀：

```
-- global params: chat_id = 'chat-42'
SELECT * FROM turn_events WHERE conversation_id = :chat_id AND kind = 'chunk'
```

用 `literalOf()` 还原成 SQL 字面量，和结果面板里"显示的语句"用同一套转义。
