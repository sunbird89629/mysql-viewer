# Spec Delta

## ADDED Requirements

### Requirement: 复制选中单元格

结果面板 SHALL 让 `Copy` 复制当前选中的单元格的值：`⌘C` / `Ctrl+C` 与 webview 右键菜单的 `Copy` SHALL 走同一条路径，且 SHALL 无需剪贴板权限。复制的 SHALL 是完整值，SHALL NOT 是被截断的显示文本或其后的提示文字。没有选中单元格时，面板 SHALL NOT 接管 `Copy`。用户存在自己的文字选区时（例如选中表头语句），面板 SHALL NOT 接管 `Copy`，复制 SHALL 仍由浏览器处理。选中单元格后 SHALL 立即可以复制，SHALL NOT 需要再点一次或等待渲染。

#### Scenario: 复制完整值
- **WHEN** 用户单击一个超出显示上限的单元格，随后按 `⌘C` 或选择右键菜单的 `Copy`
- **THEN** 剪贴板得到该单元格的完整值，长度与数据库中一致，不含 `… double-click for the full value`

#### Scenario: 未选中时不接管
- **WHEN** 用户没有选中任何单元格就按 `⌘C`
- **THEN** 面板不改写剪贴板，也不阻止默认复制行为

#### Scenario: 保留用户的文字选区
- **WHEN** 用户选中表头语句的一部分文字后按 `⌘C`
- **THEN** 复制的是选中的文字，不是单元格的值

#### Scenario: 点完就复制
- **WHEN** 用户单击单元格后立刻按 `⌘C`
- **THEN** 复制生效，不需要再点一次单元格
