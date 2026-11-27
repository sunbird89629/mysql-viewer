# Proposal

## Why

字段表的列标题和内容挤在一起。长建表语句把索引推到页面下方。

## What Changes

- 用一行显示表名、结构页标题和返回入口。
- 用细分隔线组织字段、索引和原始 SQL。字段表在窄窗口内可单独横向滚动。
- 索引改为每条一行，排在原始 SQL 前面。
- 原始 SQL 默认折叠。折叠时可复制 SQL，展开后可切换换行。

## Capabilities

### New Capabilities

### Modified Capabilities

- `mysql-connection` — 补充只读结构页布局与原始 SQL 的交互要求。

## Impact

影响表浏览器和 Database Explorer 共用的结构页、样式和浏览器测试。
