# Spec Delta

## MODIFIED Requirements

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

## ADDED Requirements

### Requirement: 非交互式 SSH 隧道

连接配置了 `ssh` 时，扩展 SHALL 以非交互方式启动 `ssh -N -L` 隧道：SHALL 使用 `-o BatchMode=yes`，SHALL NOT 等待无法在扩展宿主内输入的密钥口令或主机密钥确认。隧道无法建立时 SHALL 在就绪超时之前以 `ssh` 自身的错误退出，并把该消息呈现给用户。SSH 连接失败 SHALL 使对应的连接尝试失败，SHALL NOT 退化为直连配置中的 `host`/`port`。

#### Scenario: 需要口令的密钥
- **WHEN** `~/.ssh/config` 中的 Host 使用带口令的私钥，且本机没有可用 agent
- **THEN** 连接立即失败，错误信息来自 `ssh`（如 Permission denied），而不是等待 15 秒后报就绪超时

#### Scenario: 首次连接的主机
- **WHEN** 目标主机不在 `known_hosts` 中
- **THEN** 隧道以非零状态退出，连接失败并显示原因，不连接到错误的地址
