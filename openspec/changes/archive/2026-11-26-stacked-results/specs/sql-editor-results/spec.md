# Spec Delta

## REMOVED Requirements

### Requirement: 一个语句一个页签

**Reason**: 页签名取自语句前缀，同一条语句换 `WHERE` 参数执行多次时页签完全同名，只能靠行数区分，且页签会横向滚出可视区。本变更用纵向堆叠的结果块替代页签。

**Migration**: 无。用户不再点击页签即可看到全部结果的标题行；每条结果作为一个可折叠的结果块排在同一个纵向列表里，最新的一条自动展开。`sqlite3-editor.runStatement`、`close`、`rerun`、`openValue` 协议不变。

## ADDED Requirements

### Requirement: 一次执行一个结果块

结果面板 SHALL 为每次执行在同一个纵向列表里追加一个结果块，最新的 SHALL 在最后。结果块标题 SHALL 包含序号 `#n`、语句的差异片段与行数、耗时。差异片段 SHALL 去掉注释后从第一个 `WHERE` 起截取；超长时 SHALL 从右侧截断，并 SHALL 对齐到 ` AND ` / ` OR ` 条件边界，SHALL NOT 在 `BETWEEN x AND y` 的 `AND` 处截断；语句没有 `WHERE` 时 SHALL 使用语句开头。结果块数量 SHALL 最多保留 5 个，超出时 SHALL 移除最旧的。关闭一个结果块 SHALL 只影响该块；最后一个结果块关闭后 SHALL 关闭整个面板。

#### Scenario: 多个结果
- **WHEN** 用户依次执行三条语句
- **THEN** 列表里出现三个结果块，最新的在最后并处于展开状态

#### Scenario: 同前缀结果可区分
- **WHEN** 同一条语句以 `sequence BETWEEN 1 AND 4`、`5 AND 8`、`20 AND 27` 分别执行三次
- **THEN** 三个标题分别显示 `#1 … AND sequence BETWEEN 1 AND 4`、`#2 …`、`#3 …`，互不相同，且都不以 `AND 27` 这类片段开头

#### Scenario: 超过上限
- **WHEN** 已有 5 个结果块，用户再执行一条语句
- **THEN** 总数仍为 5，最旧的块消失

#### Scenario: 关闭最后一个结果
- **WHEN** 用户关闭唯一的结果块
- **THEN** 结果面板关闭

### Requirement: 结果块展开与切换

只有展开的结果块 SHALL 渲染表格与操作区；折叠的块 SHALL 只渲染标题行。新结果到达时 SHALL 展开该块并折叠其它块；用户手动展开 SHALL 叠加，SHALL NOT 折叠已展开的块。面板 SHALL 提供「全部折叠」与「全部展开」。面板 SHALL 支持 `⌘⌥←/→`（Windows 为 `Ctrl+Alt+←/→`）切换到上一条或下一条结果，切换后 SHALL 只有目标块展开并 SHALL 滚动到可见。折叠一个结果块时 SHALL 清除该块的单元格选择。

#### Scenario: 懒渲染
- **WHEN** 面板里有 5 个结果块且只展开了最新一条
- **THEN** 页面上只有一张表格

#### Scenario: 手动展开叠加
- **WHEN** 用户点击第 1 个结果块的标题
- **THEN** 第 1 块与原本展开的那一块同时展开，页面上出现两张表格

#### Scenario: 新结果折叠旧的
- **WHEN** 已展开第 1 块，此时执行一条新语句
- **THEN** 新结果块展开、第 1 块折叠，两块都仍在列表里

#### Scenario: 全部折叠
- **WHEN** 用户点击「全部折叠」
- **THEN** 所有块只显示标题行，页面没有表格；「全部展开」把它们全部打开

#### Scenario: 键盘切换
- **WHEN** 焦点在页面上、用户按 `⌘⌥←`
- **THEN** 展开上一条结果并折叠其它块，滚动到它可见
