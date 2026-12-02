# viewer-query-mode Specification

## Purpose

在会话面板提供独立的只读查询视图。用户可以在不修改数据库的前提下编写并执行查询、分页查看结果，并在切换视图时保留草稿。

## Requirements

### Requirement: 自定义查询入口

会话面板 SHALL 提供 `Custom query` 和 `History`。用户通过 Database Explorer 打开表或视图的结构和数据。会话面板 SHALL NOT 提供独立的 `Table` 页签。

#### Scenario: 进入查询模式
- **WHEN** 用户选择 `Custom query`
- **THEN** 面板显示只读查询框，不显示旧的表选择器或 Data/Schema 子页签

### Requirement: 查询只在显式请求时执行

查看器的查询 SHALL 仅在用户点击执行按钮或按下 Ctrl+Enter 时执行。编辑或失焦 SHALL NOT 触发查询。执行时 SHALL 接受末尾带分号的语句。选择示例 SHALL 只填入查询框，不执行查询。

#### Scenario: 编辑不触发执行
- **WHEN** 用户修改查询文本后把焦点移到别处
- **THEN** 不发送查询请求，数据区保持原有内容，模式开关标出草稿未执行

#### Scenario: 快捷键执行
- **WHEN** 用户在查询输入框中按下 Ctrl+Enter
- **THEN** 系统执行当前语句并显示结果

#### Scenario: 末尾分号
- **WHEN** 用户执行以分号结尾的 SELECT 语句
- **THEN** 系统正常返回结果，不报语法错误

#### Scenario: 选择示例填入语句
- **WHEN** 用户选择一个示例语句
- **THEN** 系统将语句填入查询框，等待用户执行

### Requirement: 查询视图只读

自定义查询模式 SHALL 以只读方式访问数据库。写入语句 SHALL 被拒绝，且不会改变数据库或已显示的结果。

#### Scenario: 提交写语句
- **WHEN** 用户在查询模式执行 INSERT、UPDATE、DELETE 或 DDL 语句
- **THEN** 系统显示只读限制的错误，已显示的结果保持不变

### Requirement: 查询失败时就近显示错误

查询失败时，系统 SHALL 在查询输入框下方显示错误信息，并 SHALL 保留上一次成功查询的结果。系统 SHALL NOT 用错误信息替换数据区内容。

#### Scenario: 无效查询
- **WHEN** 用户执行引用不存在表的查询
- **THEN** 错误显示在输入框下方，数据区仍显示上一次成功结果并标明该结果来自上次执行

#### Scenario: 空语句
- **WHEN** 用户在没有输入内容时请求执行
- **THEN** 系统提示先输入语句，不发送请求，也不清除已有结果

### Requirement: 空查询状态

查询模式在尚未成功执行过任何语句时 SHALL 显示空状态，说明结果会显示在这里，并提供可点击的示例查询。空字符串查询 SHALL NOT 显示为错误。

#### Scenario: 首次进入查询模式
- **WHEN** 用户进入查询模式，且当前没有查询语句
- **THEN** 数据区显示空状态与示例查询

### Requirement: 未执行草稿的保护与保留

离开查询模式时，如果输入内容与上次执行的语句不同，系统 SHALL 先征求确认。无论用户选择继续编辑还是离开，草稿 SHALL 保留，再次进入查询模式时可以继续编辑。

#### Scenario: 取消离开
- **WHEN** 存在未执行草稿，用户从 Database Explorer 打开对象并在确认中选择继续编辑
- **THEN** 系统停留在查询模式，输入内容不变

#### Scenario: 保草稿离开
- **WHEN** 用户确认保留草稿并打开对象
- **THEN** 系统显示对象的结构和数据。返回查询视图后仍可编辑草稿

### Requirement: 查询入口的职责区分

会话面板 SHALL 提供 `Custom query`。历史重放使用同一只读策略。

#### Scenario: 从历史重放
- **WHEN** 用户在 `History` 页签点击一条历史条目
- **THEN** 查看器切到 `Custom query` 模式并执行该只读语句，写入型语句仍然被拒绝

### Requirement: 结果标识只读

查询模式下，数据区 SHALL 标明结果为只读。

#### Scenario: 查询结果标记
- **WHEN** 用户执行查询并查看结果
- **THEN** 数据区显示只读标识和结果行数

### Requirement: 转到 SQL 编辑器

查询模式 SHALL 在 VS Code 环境提供 Open in SQL Editor，并以查询框中的文本作为 SQL 草稿。非 VS Code 环境 SHALL NOT 显示该操作。

#### Scenario: 带草稿打开
- **WHEN** 用户在查询框中写好语句并点击 Open in SQL Editor
- **THEN** 打开一个 SQL 文档，其正文为该草稿，数据库注释行指向当前会话

#### Scenario: 空草稿
- **WHEN** 查询框为空时点击 Open in SQL Editor
- **THEN** SQL 编辑器打开当前会话的 SQL 文档，不填入表名或查询草稿
