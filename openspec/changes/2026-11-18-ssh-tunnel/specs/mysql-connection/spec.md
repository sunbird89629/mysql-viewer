# Spec Delta

## MODIFIED Requirements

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

## ADDED Requirements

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
