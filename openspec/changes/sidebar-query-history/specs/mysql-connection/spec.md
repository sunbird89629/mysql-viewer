# Spec Delta

## MODIFIED Requirements

### Requirement: 打开只读会话

连接成功后，`Connect to MySQL` SHALL 显示 Database Explorer 并选择该连接，不打开历史页。再次选择同一连接 SHALL 复用现有会话。连接失败 SHALL 显示错误。

#### Scenario: 连接成功
- **WHEN** 用户通过连接命令选择可连通的配置
- **THEN** Database Explorer 显示连接及其表和视图。Schema、SQL 文档和历史页由用户主动打开

#### Scenario: 凭据错误
- **WHEN** 服务器拒绝认证
- **THEN** 扩展显示错误，不打开编辑页

#### Scenario: 重复打开
- **WHEN** 用户再次连接同一配置
- **THEN** 扩展复用会话，并在 Database Explorer 选中该连接

#### Scenario: 连上后进入 SQL 编辑器
- **WHEN** 用户连接后点击侧边栏 `SQL Editor`
- **THEN** 扩展聚焦该会话的 SQL 文档

#### Scenario: 复用 SQL 文档
- **WHEN** 用户再次点击同一连接的 `SQL Editor`
- **THEN** 扩展聚焦已有 SQL 文档，保留其中的内容

### Requirement: 只读会话中的数据浏览

从 Database Explorer 打开的 Schema 页 SHALL 每页显示最多 10 条只读数据。SQL 文档查询的结果 SHALL 继续显示在 SQL 结果面板。

#### Scenario: 跨页浏览
- **WHEN** 表有 23 行，用户在 Schema Data 进入第 3 页
- **THEN** Data 显示第 21 至 23 行

#### Scenario: 跨页排序与筛选
- **WHEN** 用户需要自定义排序或筛选条件
- **THEN** 可从 SQL Editor 用 `ORDER BY` 或 `WHERE` 对完整结果集执行查询

### Requirement: 会话与面板分离

关闭 Schema、Query History 或结果面板 SHALL 保持会话和其他视图可用。用户 SHALL 可以从 Database Explorer 或命令面板打开历史，并用 `Disconnect` 命令结束会话。

#### Scenario: 关掉浏览面板后继续用 SQL
- **WHEN** 用户关闭 Schema，然后从同一会话的 SQL 文档执行查询
- **THEN** 查询结果显示在结果面板

#### Scenario: 重新打开浏览面板
- **WHEN** 用户请求打开已连接会话的历史
- **THEN** 扩展打开或聚焦独立的 Query History 页，其他编辑页仍可用

#### Scenario: 显式断开
- **WHEN** 用户断开该会话
- **THEN** Schema、历史和结果面板关闭，SQL 文档中的 Run 操作消失

## REMOVED Requirements

### Requirement: 能力降级提示

**Reason**: VS Code 扩展移除 `Custom query`，相关提示随输入框移除。

**Migration**: 从侧边栏打开 SQL Editor，使用 SQL 文档提供的查询功能。
