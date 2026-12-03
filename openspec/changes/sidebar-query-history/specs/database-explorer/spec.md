# Spec Delta

## ADDED Requirements

### Requirement: 侧边栏查询入口

Database Explorer SHALL 在连接区下方、表筛选框上方提供 `SQL Editor` 和 `Query History`。两个入口 SHALL 使用侧边栏当前所选的已连接会话。

#### Scenario: 打开所选连接的编辑器
- **WHEN** 用户在 Database Explorer 选中已连接的数据库并点击 `SQL Editor`
- **THEN** 扩展打开或聚焦该连接的 SQL 文档

#### Scenario: 打开所选连接的历史
- **WHEN** 用户在 Database Explorer 点击已连接会话的 `Query History`
- **THEN** 扩展直接打开或聚焦该连接的历史页，已打开的 Schema 页签仍在

#### Scenario: 当前连接离线
- **WHEN** 当前所选连接离线
- **THEN** 两个入口都不可用
