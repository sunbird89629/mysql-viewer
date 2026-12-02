# mysql-connection Specification

## Purpose
让用户在不离开编辑器的前提下，配置并打开一个只读 MySQL 会话，在其中浏览架构与数据、执行只读查询，并且任何写入都不会到达数据库。

## Requirements

### Requirement: 配置 MySQL 连接

扩展 SHALL 从设置 `sqlite3-editor.mysqlConnections` 读取连接列表。每个连接 SHALL 提供 `id`、`name`、`host`、`port`、`user`、`password`、`database`，并 MAY 提供 `ssh`。缺少 `id`、`host` 或 `database` 的条目 SHALL 被视为无效并在连接选择器中省略；提供了 `ssh` 但不是含非空 `host` 的对象时，该条目 SHALL 同样被省略。修改设置后 SHALL 不需重启扩展即生效。

#### Scenario: 列出配置的连接
- **WHEN** 用户执行连接命令，设置中有两个有效条目
- **THEN** 选择器显示这两个连接的 `name`，按设置中的顺序排列

#### Scenario: 条目无效
- **WHEN** 设置中某条目缺少 `host`
- **THEN** 该条目不出现在选择器中，其他条目仍可使用

#### Scenario: 隧道字段无效
- **WHEN** 某条目的 `ssh` 为 `{}` 或缺少 `host`
- **THEN** 该条目不出现在选择器中，扩展 SHALL NOT 退化为直连该条目

#### Scenario: 修改设置后立即生效
- **WHEN** 用户新增一个连接并保存设置，随后再次执行连接命令
- **THEN** 新连接出现在选择器中

### Requirement: 打开只读会话

选择连接后，扩展 SHALL 打开一个 MySQL 会话面板，并 SHALL 在面板中显示连接名与数据库名。连接成功后 SHALL 直接打开并聚焦该会话的 SQL 文档，让用户立即可以写语句；该会话的 SQL 文档 SHALL 复用同一个页签，SHALL NOT 每次连接或点击都新开文档。连接失败时 SHALL 在面板中显示错误信息，并 SHALL NOT 打开数据区。同一连接被再次选择时 SHALL 复用已打开的会话，并 SHALL 聚焦同一个 SQL 文档。

#### Scenario: 连接成功
- **WHEN** 用户选择一个可连通的连接
- **THEN** 会话面板显示查询历史。Database Explorer 显示该数据库的表和视图

#### Scenario: 凭据错误
- **WHEN** 密码错误，服务器拒绝认证
- **THEN** 面板显示认证失败的错误信息，不显示数据区

#### Scenario: 连上后进入 SQL 编辑器
- **WHEN** 连接成功
- **THEN** 编辑器焦点落在该会话的 SQL 文档上，浏览面板留在旁边的列

#### Scenario: 复用 SQL 文档
- **WHEN** 用户再次连接同一会话，或再次点 SQL Editor
- **THEN** 聚焦到已打开的那个 SQL 文档，不新建第二个

#### Scenario: 重复打开
- **WHEN** 用户对已打开的同一连接再次执行连接命令
- **THEN** 扩展聚焦到已有面板与同一个 SQL 文档，不建立第二条连接

### Requirement: 只读会话中的架构浏览

MySQL 会话 SHALL 从 `information_schema` 展示当前数据库的表与视图清单、每个表的列（名称、类型、是否可空、默认值）、主键与索引。会话 SHALL NOT 展示 SQLite 专有的表类型，例如 shadow 与 virtual。

#### Scenario: 表清单
- **WHEN** 会话连接到含 3 张表和 1 个视图的数据库
- **THEN** Database Explorer 列出这 4 个对象并区分表与视图

#### Scenario: 列定义
- **WHEN** 用户在 Database Explorer 选择一张表
- **THEN** Schema 页按列名、类型、可空性和默认值展示该表的列

### Requirement: 只读会话中的数据浏览

`Custom query` 的数据区 SHALL 支持分页、按列排序与关键字筛选。这些操作 SHALL 由数据库执行并作用于完整结果。Database Explorer 的 Schema 页 SHALL 提供独立的数据分页。

#### Scenario: 跨页浏览
- **WHEN** `Custom query` 返回 23 条记录，用户浏览到第 3 页
- **THEN** 第 3 页显示第 21 至 23 条记录，页码显示 3 / 3

#### Scenario: 跨页排序与筛选
- **WHEN** 用户按某列排序或输入筛选关键字
- **THEN** 结果按完整结果集重新计算并回到第 1 页

### Requirement: 无主键表的行标识

MySQL 表无隐含行号。会话 SHALL 用主键列标识行；表无主键时 SHALL 按结果顺序编号，并 SHALL 禁用依赖单列行键的锚点分页。行标识 SHALL NOT 被呈现为可编辑依据。

#### Scenario: 有主键
- **WHEN** 所选表有单列主键
- **THEN** 翻页与排序使用该主键保持行顺序稳定

#### Scenario: 无主键
- **WHEN** 所选表没有主键
- **THEN** 网格按偏移量分页并按结果顺序显示行，不显示锚点分页行为

### Requirement: 拒绝写入

MySQL 会话 SHALL 拒绝数据修改与结构修改语句（`INSERT`、`UPDATE`、`DELETE`、`REPLACE`、`CREATE`、`ALTER`、`DROP`、`TRUNCATE`、`RENAME`）以及写入型 `SET`。拒绝时 SHALL 显示只读限制错误，SHALL NOT 改变数据库，SHALL NOT 清除已显示的结果。会话 SHALL NOT 因服务端权限宽松而允许写语句通过。

判定 SHALL 只依赖一份实现：扩展宿主与 webview SHALL 使用同一个只读策略函数，webview SHALL NOT 另写一份关键字正则。注释、字符串字面量与版本化注释（`/*! ... */`）的识别 SHALL 只有一处实现，SHALL 遵循 MySQL 规则：版本化注释的正文按可执行 SQL 处理（因此隐藏其中的写语句 SHALL 被拒绝），`--` 仅在其后为空白或输入结尾时开始注释，`#` 开始行注释，反引号内不使用反斜杠转义。

#### Scenario: 提交写语句
- **WHEN** 用户在 MySQL 会话的查询框执行 `DELETE FROM t`
- **THEN** 显示只读限制错误，表中数据不变，数据区保留上一次结果

#### Scenario: 隐藏的写语句
- **WHEN** 用户执行以注释或多语句拼接形式包含写语句的输入
- **THEN** 写语句同样被拒绝，数据库不变

#### Scenario: 版本化注释里的写语句
- **WHEN** 用户执行 `/*!50000 DELETE FROM t */`
- **THEN** 该语句被拒绝，不会到达服务器

#### Scenario: 两条语句之间的连字符
- **WHEN** 用户执行 `SELECT 1--2`
- **THEN** 它是一条语句（MySQL 的 `--` 需要后跟空白），不被截断为 `SELECT 1`

#### Scenario: 前后端判定一致
- **WHEN** 用户在浏览器的自定义查询框输入只读策略拒绝的语句
- **THEN** 该语句在本地即被拒绝，提示与宿主拒绝时一致，不产生一次往返

#### Scenario: 只读会话隐藏写入入口
- **WHEN** 用户处于 MySQL 会话
- **THEN** 新增记录、表结构编辑、导入导出入口不出现

### Requirement: SQL 编辑器在只读会话中的行为

会话关联的 SQL 文档 SHALL 能通过 MySQL 会话执行语句并显示结果。该文档 SHALL 提供补全：候选 SHALL 包含语句中 `FROM`/`JOIN`/`UPDATE`/`INTO` 引用的表的列、当前数据库的表名、MySQL 内置函数名（如 `JSON_UNQUOTE`、`DATE_FORMAT`）与关键字，且列、表与函数 SHALL 排在关键字之前。列与表 SHALL 来自当前会话的 `information_schema`。该文档 SHALL NOT 提供 code lens 与语法诊断。

#### Scenario: 在 SQL 编辑器中执行
- **WHEN** 用户在 MySQL 会话的 SQL 文档中执行 `SELECT * FROM t`
- **THEN** 结果出现在数据区

#### Scenario: 补全候选
- **WHEN** 用户在 `SELECT * FROM orders WHERE ` 后输入 `st`
- **THEN** 列表以 `orders` 的列 `status` 开头，随后是与该前缀匹配的关键字

#### Scenario: 函数补全
- **WHEN** 用户在 `SELECT ` 后输入 `json_unq`
- **THEN** 列表出现 `JSON_UNQUOTE`，标记为函数

#### Scenario: 元数据不可用
- **WHEN** 会话已断开，用户仍然请求补全
- **THEN** 列表只包含函数与关键字，不报错、不阻塞输入

#### Scenario: 写语句仍被拒绝
- **WHEN** 用户在 SQL 文档中执行 `UPDATE t SET a = 1`
- **THEN** 显示只读限制错误，数据库不变

### Requirement: SQL 文档中的执行入口

会话关联的 SQL 文档 SHALL 为每条语句提供一个可见的 `Run` 操作，SHALL 在编辑器标题栏提供 `Run Query` 按钮，并 SHALL 支持 `Ctrl+Enter` 执行选区或整篇文档。当该文档的会话未打开时 SHALL NOT 显示 `Run` 操作，执行请求 SHALL 提示先打开连接。

#### Scenario: 每条语句都有 Run
- **WHEN** 文档中有两条以分号分隔的语句
- **THEN** 每条语句上方各有一个 `Run` 操作，点击其中一条只执行该语句

#### Scenario: 会话未打开
- **WHEN** 用户打开一个带 `-- database:` 头的 SQL 文档，但该会话未连接
- **THEN** 不显示 `Run` 操作；按 Ctrl+Enter 时提示先打开连接

#### Scenario: Ctrl+Enter 执行选区
- **WHEN** 用户选中一段语句并按 Ctrl+Enter
- **THEN** 只执行选中的部分，结果照常显示

### Requirement: SQL 文档中的命名参数

SQL 文档 SHALL 支持两层命名参数声明：`-- global params:` 声明整个文档的取值，`-- params:` 声明紧邻其下那条语句的取值，两者使用同一套取值语法。语句自己的取值 SHALL 覆盖同名全局取值。合并后的取值 SHALL 把语句中的 `:name` 绑定为 MySQL 的位置参数，SHALL NOT 原样发送。注释与字符串字面量里的 `:name` SHALL NOT 被替换。缺值、非法取值、同一名字重复声明、以及语句自己的 `-- params:` 声明了却未被该语句使用，都 SHALL 在发送前报错并指出位置；全局取值未被某条语句使用 SHALL NOT 报错。`Run` 操作 SHALL 标明该语句绑定的占位符个数。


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

### Requirement: 会话与面板分离

会话（数据库连接）SHALL NOT 依赖浏览面板的存在：关闭浏览面板 SHALL 只关闭该视图，连接、该会话的 SQL 文档与结果面板 SHALL 继续可用。扩展 SHALL 允许用户从命令面板重新打开会话的查询历史，并 SHALL 提供 `Disconnect` 命令显式结束会话；只有 `Disconnect` 或窗口关闭 SHALL 关闭连接。

#### Scenario: 关掉浏览面板后继续用 SQL
- **WHEN** 用户关闭浏览面板，然后在同一会话的 SQL 文档里点 Run
- **THEN** 语句照常执行，结果出现在结果面板

#### Scenario: 重新打开浏览面板
- **WHEN** 用户通过命令面板打开已连接会话的查询历史
- **THEN** 会话面板显示 `History`，仍然使用原来的连接，无需重新认证

#### Scenario: 显式断开
- **WHEN** 用户执行 `Disconnect` 并选择该会话
- **THEN** 连接关闭，浏览面板与结果面板一并关闭，SQL 文档中的 Run 操作消失

### Requirement: 能力降级提示

MySQL 会话 SHALL 提示该会话不支持 SQL 补全、code lens、语法诊断与参数绑定，使这些功能缺失可被用户预期。

#### Scenario: 打开会话时的提示
- **WHEN** 用户打开 MySQL 会话
- **THEN** 面板显示一条说明，指出补全与诊断在 MySQL 会话中不可用

### Requirement: 非交互式 SSH 隧道

连接配置了 `ssh` 时，扩展 SHALL 以非交互方式启动 `ssh -N -L` 隧道：SHALL 使用 `-o BatchMode=yes`，SHALL NOT 等待无法在扩展宿主内输入的密钥口令或主机密钥确认。隧道无法建立时 SHALL 在就绪超时之前以 `ssh` 自身的错误退出，并把该消息呈现给用户。SSH 连接失败 SHALL 使对应的连接尝试失败，SHALL NOT 退化为直连配置中的 `host`/`port`。

#### Scenario: 需要口令的密钥
- **WHEN** `~/.ssh/config` 中的 Host 使用带口令的私钥，且本机没有可用 agent
- **THEN** 连接立即失败，错误信息来自 `ssh`（如 Permission denied），而不是等待 15 秒后报就绪超时

#### Scenario: 首次连接的主机
- **WHEN** 目标主机不在 `known_hosts` 中
- **THEN** 隧道以非零状态退出，连接失败并显示原因，不连接到错误的地址

### Requirement: 建立 SSH 隧道

条目提供 `ssh` 时，扩展 SHALL 在建立数据库连接之前启动本地转发 `ssh -N -L 127.0.0.1:<本地端口>:<host>:<port> <ssh.host>`，并 SHALL 等本地端口可连之后才连接数据库。本地端口 SHALL 由操作系统分配，SHALL NOT 要求用户配置。`ssh.host` SHALL 作为 `~/.ssh/config` 的 `Host` 别名或 `user@host` 传给 `ssh`，扩展 SHALL NOT 在设置中要求 SSH 私钥、口令或跳板机配置。`ssh.port` 存在时 SHALL 作为 SSH 端口传入。设置 `ssh` 后，`host` 与 `port` SHALL 表示从 SSH 服务器看到的数据库地址。

#### Scenario: 隧道连接成功
- **WHEN** 条目配置 `host` 为内网地址并设置 `ssh.host`，且该 SSH 主机可登录
- **THEN** 扩展启动转发、连上数据库并打开会话，面板标题仍显示配置里的 `host` 与 `database`，不显示 `127.0.0.1`

#### Scenario: 选择器标注隧道
- **WHEN** 设置中某个条目提供 `ssh`
- **THEN** 连接选择器在该条目的描述中标出它经过的 SSH 主机

#### Scenario: 未设置 ssh 的连接不受影响
- **WHEN** 条目没有 `ssh`
- **THEN** 扩展按配置的 `host` 与 `port` 直连，不启动任何进程

### Requirement: 隧道的生命周期与失败上报

转发进程 SHALL 由扩展独占，SHALL NOT 把转发交给已有的 SSH 连接复用进程。会话结束（`Disconnect`、关闭窗口）或建立数据库连接失败时，扩展 SHALL 结束转发进程并释放本地端口。本地端口在 15 秒内未就绪、`ssh` 以非零状态退出或收到信号、或 `ssh` 命令无法启动时，扩展 SHALL 报错并在错误信息中包含 `ssh` 的 stderr，SHALL NOT 只报连接被拒绝。

#### Scenario: 认证失败
- **WHEN** SSH 因 `Permission denied (publickey)` 退出
- **THEN** 扩展显示包含该 `ssh` 输出的错误，不建立数据库连接，不残留转发进程

#### Scenario: 转发未就绪
- **WHEN** `ssh` 在 15 秒内没有让本地端口可连，也没有退出
- **THEN** 扩展结束该进程并报错说明转发未就绪

#### Scenario: 断开释放隧道
- **WHEN** 用户对经过隧道的会话执行 `Disconnect`
- **THEN** 数据库连接与转发进程一并结束，本地端口不再监听

#### Scenario: 会话重连复用隧道
- **WHEN** 服务器断开连接后用户在 SQL 文档中再次执行语句
- **THEN** 重连仍通过同一个本地转发端口，不新起第二个 `ssh` 进程
