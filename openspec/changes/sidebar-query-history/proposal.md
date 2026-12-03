# Proposal

## Why

扩展同时提供内嵌查询框和 VS Code SQL 文档。用户确认移除内嵌查询框，并从 Database Explorer 打开历史。

## What Changes

- **BREAKING** 移除 VS Code 中的 `Custom query` 页签、输入框和专用结果网格。
- 在 Database Explorer 连接区下方添加 `SQL Editor` 和 `Query History`。两者使用当前所选连接。
- 在独立页签打开历史，保留已有的 Schema 页和历史记录。选中历史条目预览 SQL，使用 `Open in SQL Editor` 带入文档。
- 连接成功后显示 Database Explorer。用户随后选择要打开的页面。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `database-explorer`：增加当前连接的 SQL 编辑器与历史入口。
- `query-history`：历史从侧边栏打开，条目预览并可带入 SQL 编辑器。
- `viewer-query-mode`：移除扩展的内嵌查询视图。独立开发预览保留现有行为。
- `mysql-connection`：连接后显示资源管理器。区分 Schema、历史和 SQL 文档的生命周期。

## Impact

涉及扩展宿主、Database Explorer、Schema 页导航和历史视图。沿用历史存储、查询执行器和结果限额。
