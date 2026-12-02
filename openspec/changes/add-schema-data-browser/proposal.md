# Proposal

## Why

从 Database Explorer 打开结构页后，用户可以查看字段和索引。要查看实际记录，还需切换到表浏览器或执行 SQL。

## What Changes

- 在结构页标题下方、字段列表上方加入只读 Data 网格。打开页面时自动显示前 10 条记录。
- 提供上一页、下一页和当前行范围。紧凑的网格沿用查询结果的单元格选择、复制和打开操作。
- 长文本和 JSON 在网格中显示预览。复制或打开单元格时读取完整值。

## Capabilities

### New Capabilities

### Modified Capabilities

- `database-explorer` — 从侧边栏打开的表和视图结构页支持浏览记录。

## Impact

影响 Database Explorer 打开的结构页、前端只读取数和数据网格测试。复用当前连接的查询及快照接口。
