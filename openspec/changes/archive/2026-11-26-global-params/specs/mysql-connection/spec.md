# Spec Delta

## MODIFIED Requirements

### Requirement: SQL 文档中的命名参数

SQL 文档 SHALL 支持两层命名参数声明：`-- global params:` 声明**整个文档**的取值，`-- params:` 声明**紧邻其下那条语句**的取值。两者 SHALL 使用同一套取值语法（引号字符串、数字、`NULL`、`true`、`false`，逗号分隔）。语句自己的 `-- params:` SHALL 覆盖同名全局取值。`-- global params:` SHALL 可以出现在文档任意一行，并对文档内每条语句生效；同一名字被重复声明时 SHALL 报错并指出行号，SHALL NOT 静默采用其中之一。合并后的取值 SHALL 把语句中的 `:name` 绑定为 MySQL 的位置参数，SHALL NOT 把 `:name` 原样发送到服务器。注释与字符串字面量里的 `:name` SHALL NOT 被替换。占位符在两层声明里都找不到取值时 SHALL 在发送前报错；语句自己的 `-- params:` 声明了却未被该语句使用 SHALL 报错；全局取值未被某条语句使用 SHALL NOT 报错。`Run` 操作 SHALL 标明该语句实际绑定的占位符个数，并 SHALL 在缺少取值时点名缺失的 `:name`。

#### Scenario: 绑定命名参数
- **WHEN** 语句上方有 `-- params: run_id = 'run_9d18'`，语句为 `SELECT * FROM runs WHERE id = :run_id`
- **THEN** 实际执行的是 `SELECT * FROM runs WHERE id = ?`，值 `run_9d18` 作为参数绑定，不再出现语法错误

#### Scenario: 一个全局值供多条语句使用
- **WHEN** 文档里有 `-- global params: chat_id = 'chat-42'`，下面两条语句都用 `:chat_id`
- **THEN** 两条语句都绑定 `chat-42`，无需各自的 `-- params:` 行

#### Scenario: 全局值写在任意位置
- **WHEN** `-- global params:` 写在文档最后一行，前面的语句使用其中的名字
- **THEN** 那些语句照常绑定取值，不报缺值

#### Scenario: 语句块覆盖全局值
- **WHEN** 全局声明 `limit = 10`，某条语句上方声明 `-- params: limit = 5`
- **THEN** 该语句按 5 执行，其它语句仍按 10 执行

#### Scenario: 全局值未被使用
- **WHEN** 全局声明 `chat_id`，某条语句只使用 `:limit`
- **THEN** 该语句正常执行，不因未使用 `chat_id` 报错

#### Scenario: 重复声明
- **WHEN** 两行 `-- global params:` 都声明 `chat_id`
- **THEN** 报错并指出后一行的行号与前一行的位置，不发送任何语句

#### Scenario: 全局行语法错误
- **WHEN** 某行写成 `-- global params: chat_id = bare`
- **THEN** 报错并指出该行行号

#### Scenario: 重复占位符
- **WHEN** 同一 `:name` 在语句中出现两次
- **THEN** 两次都替换为 `?`，该值按位置绑定两次

#### Scenario: 没有 params 行
- **WHEN** 语句含 `:name` 且上方没有 `-- params:` 行
- **THEN** 取 `-- global params:` 里的同名取值执行；两者都没有时提示缺值，不发送语句

#### Scenario: 缺值
- **WHEN** 语句使用 `:cid`，`-- params:` 与 `-- global params:` 都没有 `cid`
- **THEN** 提示缺少 `:cid` 的取值，不发送语句

#### Scenario: 参数个数
- **WHEN** 语句实际绑定两个占位符，其中一个是全局取值
- **THEN** 该语句上方的 `Run` 操作显示 `(2 params)`

#### Scenario: 历史条目可独立运行
- **WHEN** 一条使用全局取值的语句进入查询历史，用户从历史重新打开它
- **THEN** 该文档带有 `-- global params:` 行与其取值，可以直接运行
