# sql-editor-results Specification

## Purpose

呈现在原生 SQL 编辑器中执行语句后返回的结果：每个结果在编辑器旁的独立面板里各占一个页签，用户可以看行数与列、复制、重跑和关闭，而不干扰正在浏览的数据库表格。

## Requirements

### Requirement: 结果出现在独立面板

在 SQL 编辑器执行返回行的语句后，结果 SHALL 显示在与该文档并排的独立结果面板中，SHALL NOT 显示在数据库浏览器的数据区。同一条语句的重复执行 SHALL NOT 在浏览器里留下残留内容。

#### Scenario: 显示查询结果
- **WHEN** 用户在 SQL 编辑器中执行返回行的语句
- **THEN** 编辑器旁出现结果面板，显示该语句的结果；数据库浏览器保持不变

#### Scenario: 非返回行的语句
- **WHEN** 用户执行 UPDATE 之类的语句
- **THEN** 不产生结果页签，只显示一条“语句已执行”的提示

### Requirement: 执行中的反馈

执行语句后，结果面板 SHALL 在服务器返回之前就出现一个处于运行中状态的页签，SHALL 显示该语句正在等待服务器。查询返回后 SHALL 由同一个页签填入结果，SHALL NOT 另开页签。执行失败时该页签 SHALL 被移除并 SHALL 显示错误。执行期间编辑器 SHALL 显示进度提示。

#### Scenario: 慢查询有反馈
- **WHEN** 用户执行一条需要数秒的语句
- **THEN** 结果面板立即出现该语句的页签并标注运行中，返回后同一页签显示行与列

#### Scenario: 执行失败
- **WHEN** 语句执行报错
- **THEN** 运行中的页签消失，并显示错误信息

### Requirement: 结果内容与复制

结果面板 SHALL 完整显示当前页签**实际执行**的语句：命名参数 SHALL 替换为其字面值，注释 SHALL 移除，其余换行与缩进 SHALL 保留。该语句 SHALL 自动折行，SHALL NOT 截断、遮挡或需要单独滚动才能看全。该区域 SHALL 提供复制 SQL 的操作，复制的 SHALL 是同一份已填充的语句。结果面板 SHALL 标明行数、耗时与所属会话，并 SHALL 提供复制为 CSV、复制为 JSON 与关闭操作。

一次结果 SHALL 有上限：语句没有顶层 `LIMIT` 时 SHALL 最多读取 500 行，单个单元格 SHALL 最多保留 655,360 字符。任一上限生效时页脚 SHALL 说明是哪一条、生效值是多少，并 SHALL NOT 把已读取行数当作完整行数呈现。被截断的单元格 SHALL 提示改用 `SUBSTRING()` 或表浏览器读取完整值。语句自带 `LIMIT` 时 SHALL NOT 追加或改写上限。

#### Scenario: 复制结果
- **WHEN** 用户在结果面板选择复制为 CSV 或 JSON
- **THEN** 结果按所选格式写入剪贴板，内容与该页签显示的列一致

#### Scenario: 完整语句
- **WHEN** 结果页签对应的语句有 20 行且含注释
- **THEN** 结果面板顶部完整显示去掉注释后的语句并自动折行，不出现省略号或内部滚动条

#### Scenario: 参数已填充
- **WHEN** 语句使用 `-- params:` 里的 `:run_id`
- **THEN** 面板显示的是 `WHERE id = 'run_9d18'` 这样的字面值，而不是 `:run_id` 或 `?`

#### Scenario: 复制语句
- **WHEN** 用户点击复制 SQL
- **THEN** 剪贴板得到该页签对应的完整语句原文

#### Scenario: 行数上限
- **WHEN** 结果行数超过面板展示上限
- **THEN** 页脚说明只显示前若干行；语句自带 `LIMIT` 时行数是完整结果的行数，没有顶层 `LIMIT` 时页脚说明本次只取到上限值而不宣称完整行数

#### Scenario: 无 LIMIT 的语句被限行
- **WHEN** 用户执行 `SELECT * FROM turn_events`（表里有 20 万行）
- **THEN** 面板最多显示 500 行，页脚说明语句没有 `LIMIT` 因而只取到 500 行，不显示"20 万行"

#### Scenario: 自带 LIMIT 不被改写
- **WHEN** 用户执行 `SELECT * FROM turn_events LIMIT 5`
- **THEN** 实际执行的语句仍是原文，页脚不出现限行说明

#### Scenario: 超长单元格
- **WHEN** 结果中某单元格有 1 MB 文本
- **THEN** 该单元格最多保留 655,360 字符，页脚说明更长的值被截断并给出读取方式

### Requirement: 重跑与长值

页签 SHALL 提供重跑操作，重跑 SHALL 用新结果替换当前页签内容并 SHALL NOT 新建页签。结果中的长值 SHALL 截断显示。单击单元格 SHALL 只选中它并以边框颜色标出当前选中，SHALL NOT 打开任何内容、SHALL NOT 重新取数；双击任意单元格 SHALL 在编辑器区打开该值的只读快照。NULL 单元格 SHALL NOT 提供打开操作。Esc SHALL 清除选中。

#### Scenario: 重跑
- **WHEN** 用户点击某个页签的重跑
- **THEN** 该页签显示最新一次执行的结果，页签数量不变

#### Scenario: 单击选中
- **WHEN** 用户单击一个单元格
- **THEN** 该单元格出现边框颜色标识，同一时刻只有一个单元格被选中，不打开任何页签

#### Scenario: 双击打开
- **WHEN** 用户双击一个单元格
- **THEN** 编辑器区打开该值的只读快照，不写回数据库

#### Scenario: 清除选中
- **WHEN** 用户按 Esc
- **THEN** 单元格不再显示选中边框

#### Scenario: NULL 单元格
- **WHEN** 用户双击一个 NULL 单元格
- **THEN** 不打开快照

### Requirement: 前端列过滤

结果表格 SHALL 提供列过滤：用户可隐藏或显示任意列，并可按列名搜索候选。列过滤 SHALL 只影响前端展示，SHALL NOT 重新执行语句。表格 SHALL 至少保留一列可见。复制 CSV / JSON SHALL 只包含当前可见的列。

#### Scenario: 隐藏一列
- **WHEN** 用户在不重新执行语句的情况下隐藏 `payload` 列
- **THEN** 表格不再显示该列，语句没有再次发送到服务器

#### Scenario: 保持至少一列
- **WHEN** 只剩一列可见，用户尝试隐藏它
- **THEN** 该列保持可见

#### Scenario: 复制遵循可见列
- **WHEN** 用户隐藏某列后复制为 CSV
- **THEN** 剪贴板中只有当前可见的列

### Requirement: 与会话同生命周期

结果面板 SHALL 属于某个会话；该会话关闭时，它的结果面板 SHALL 一并关闭。

#### Scenario: 关闭连接
- **WHEN** 用户关闭某个 MySQL 会话面板
- **THEN** 该会话的结果面板与其页签一并关闭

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
