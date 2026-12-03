# Spec Delta

## MODIFIED Requirements

### Requirement: 记录成功执行的查询

在 VS Code 中，`SQL Editor` 和 `SQL Notebook` 成功执行的查询 SHALL 记入当前连接的历史，包含语句、数据库、时间、耗时与返回行数。独立开发预览 SHALL 记录成功执行的 `Custom query` 查询。失败或仅带入文档的语句 SHALL NOT 产生记录。

#### Scenario: 执行成功
- **WHEN** 用户在 `SQL Editor` 执行 `SELECT * FROM orders` 并成功返回 23 行
- **THEN** 当前连接的历史记录该语句、行数、时间和数据库

#### Scenario: 执行失败
- **WHEN** 查询失败
- **THEN** 历史条目不增加

#### Scenario: 只填入不执行
- **WHEN** 用户只将历史语句打开到 SQL 文档
- **THEN** 历史条目不增加

### Requirement: 保留上限与存储上限

历史 SHALL 最多保留 100 条，超出时丢弃最旧的条目。单条语句 SHALL 最多保存 8,000 字符，并标记截断。历史总大小超过 256KB 时 SHALL 从最旧的条目开始丢弃，直到回到上限以内。历史 SHALL NOT 因超出上限而丢弃最新的一条。

#### Scenario: 超过条数上限
- **WHEN** 历史已有 100 条，用户执行一条新 SQL
- **THEN** 历史仍为 100 条，最旧的一条消失，新语句在最前

#### Scenario: 超长语句
- **WHEN** 成功执行的语句超过 8,000 字符
- **THEN** 记录标记为已截断，VS Code 历史页允许查看和复制所保存的文本

### Requirement: 按工作区持久化

VS Code 历史 SHALL 按工作区和连接保存。扩展 SHALL 保留现有记录，并在 Previous history 中提供旧的无连接标识记录。历史 SHALL NOT 写入数据库或受版本控制的文件。

#### Scenario: 重开窗口
- **WHEN** 用户重新打开同一工作区并查看同一连接的历史
- **THEN** 此连接的记录仍可查看

#### Scenario: 另一个工作区
- **WHEN** 用户打开其他工作区或连接的当前历史
- **THEN** 当前列表不含原工作区或连接的记录

### Requirement: History 页签浏览

`Query History` SHALL 从侧边栏打开独立页签，按时间倒序列出当前连接的查询。每条显示 SQL 摘要、数据库、时间、耗时、行数和截断状态。历史页 SHALL 支持文本筛选、键盘操作和空状态。

#### Scenario: 查看列表
- **WHEN** 用户点击 `Query History`
- **THEN** 查询历史在独立页签打开，最新条目排在最前，已有的 Schema 页签仍在

#### Scenario: 进入历史时不被数据状态干扰
- **WHEN** 用户在 Schema Data 或 SQL 结果处于打开状态时查看历史
- **THEN** 历史页显示自己的列表和预览，不替换 Schema 或 SQL 结果

#### Scenario: 筛选
- **WHEN** 用户在筛选框输入 `orders`
- **THEN** 列表只显示 SQL 包含 `orders` 的条目

#### Scenario: 空历史
- **WHEN** 当前连接没有记录
- **THEN** 历史页显示空状态

#### Scenario: 键盘操作
- **WHEN** 用户对聚焦的历史列表按上下键
- **THEN** 预览随所选条目更新

### Requirement: 重放历史条目

VS Code 历史条目 SHALL 在选择时预览所保存的 SQL。完整的当前历史条目 SHALL 提供 `Open in SQL Editor`，带入绑定原连接的 SQL 文档。打开文档 SHALL NOT 自动执行 SQL。旧工作区条目和已截断条目 SHALL 提供复制。独立开发预览保留当前重放功能。

#### Scenario: 选择保存的语句
- **WHEN** 用户点击历史列表中的一条记录
- **THEN** 历史页显示所保存的 SQL，不执行查询

#### Scenario: 重放成功
- **WHEN** 用户选择完整的当前历史条目并点击 `Open in SQL Editor`
- **THEN** SQL 文档显示查询文本并绑定其原连接。用户可编辑，并自行决定何时执行

#### Scenario: 重放的语句被拒
- **WHEN** 用户在 SQL Editor 手动执行历史语句且执行失败
- **THEN** SQL Editor 显示错误，原历史条目保留

#### Scenario: 跨数据库的条目
- **WHEN** 用户切换到另一连接后从侧边栏打开历史
- **THEN** 历史显示新连接的条目。已打开的原连接历史页继续使用原连接
