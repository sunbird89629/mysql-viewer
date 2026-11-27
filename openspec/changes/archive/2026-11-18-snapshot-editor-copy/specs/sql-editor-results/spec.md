# Spec Delta

## ADDED Requirements

### Requirement: 快照文档可复制

双击单元格打开的值快照 SHALL 在页签关闭后仍保留其内容，使重新打开的编辑器 SHALL NOT 显示为空白文档。快照内容 SHALL 保存在有上限的缓存中，上限 SHALL 由条目数与字符总数两者共同约束，且 SHALL 至少保留最近一次打开的那份内容。快照 SHALL 以常驻页签打开，SHALL NOT 被下一次双击静默替换，打开后焦点 SHALL 落在该编辑器。扩展 SHALL 提供 `Copy Value` 命令，把当前快照的完整内容写入剪贴板，该命令 SHALL NOT 依赖编辑器焦点、选区或 `editor.emptySelectionClipboard` 的取值，并且 SHALL 只在快照文档的编辑器标题栏出现。

#### Scenario: 重开已关闭的快照
- **WHEN** 用户关闭快照页签，随后用 `Reopen Closed Editor` 恢复它
- **THEN** 编辑器显示原来的完整值，不是空白文档

#### Scenario: 连续打开多个快照
- **WHEN** 用户依次双击三个不同单元格
- **THEN** 三个快照各自保留在页签中，后一次打开不替换前一次，最后打开的那个拥有焦点

#### Scenario: 用命令复制
- **WHEN** 用户在快照页签的标题栏执行 `Copy Value`
- **THEN** 剪贴板得到该快照的完整内容，与编辑器里显示的文本一致，且与当前选区无关

#### Scenario: 缓存有上限
- **WHEN** 用户在一个会话里打开的快照超过缓存上限
- **THEN** 最早的那些内容被丢弃，最近打开的那些仍可读取

#### Scenario: 命令只在快照上出现
- **WHEN** 当前编辑器是一个普通文件或 SQL 文档
- **THEN** 标题栏不出现 `Copy Value`，执行该命令也不改写剪贴板
