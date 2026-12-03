# Spec Delta

## MODIFIED Requirements

### Requirement: 自定义查询入口

VS Code 扩展 SHALL 提供侧边栏 `SQL Editor`，并 SHALL NOT 提供 `Custom query` 页签、内嵌输入框、专用结果网格或旧 `Table` 页签。独立开发预览 SHALL 保留 `Custom query` 和 `History`。

#### Scenario: 打开扩展编辑页
- **WHEN** 用户打开 Schema 或 Query History
- **THEN** 编辑页只显示相应内容，不显示内嵌的 `Custom query` 页签或网格

#### Scenario: 进入查询模式
- **WHEN** 开发者在浏览器打开本地预览
- **THEN** 预览继续提供 `Custom query` 和 `History`

### Requirement: 查询入口的职责区分

VS Code 用户 SHALL 在 SQL 文档或 SQL Notebook 中执行查询，从 Database Explorer 浏览 Schema 与 Data，并从 `Query History` 查找已执行的 SQL。

#### Scenario: 从历史重放
- **WHEN** 用户从历史选择 `Open in SQL Editor`
- **THEN** SQL 文档显示所选语句。用户显式执行后才产生结果

### Requirement: 转到 SQL 编辑器

Database Explorer SHALL 提供所选连接的 `SQL Editor` 入口。`Query History` SHALL 为完整的当前历史记录提供 `Open in SQL Editor`。独立开发预览 SHALL NOT 显示这两个原生 SQL 编辑器入口。

#### Scenario: 空草稿
- **WHEN** 用户点击侧边栏的 `SQL Editor`
- **THEN** 扩展打开或聚焦该连接的 SQL 文档，并保留已有内容

#### Scenario: 带草稿打开
- **WHEN** 用户点击历史页的 `Open in SQL Editor`
- **THEN** 扩展在绑定原连接的 SQL 文档中显示该语句，不自动执行
