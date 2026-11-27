# Spec Delta

## ADDED Requirements

### Requirement: 只读结构页布局

表浏览器和 Database Explorer 的结构页 SHALL 显示表名和返回操作，并按字段、索引、原始 SQL 的顺序展示内容。字段和索引各用表格呈现。

#### Scenario: 查看字段和索引
- **WHEN** 用户从任一入口打开结构页
- **THEN** 字段标题和内容按列对齐，索引名称、列和类型在同一行，返回操作返回各自的来源页面

#### Scenario: 窄窗口
- **WHEN** 字段表宽于编辑器面板
- **THEN** 字段表内部可横向滚动，结构页其他内容保持在窗口范围内

### Requirement: 原始 SQL 的展开和复制

结构页 SHALL 默认折叠原始 SQL。存在原始定义时，用户可直接复制 SQL。展开时显示原始定义和换行操作。

#### Scenario: 直接复制原始 SQL
- **WHEN** 原始 SQL 折叠且用户选择 Copy SQL
- **THEN** 剪贴板收到完整的原始 SQL，SQL 区保持折叠

#### Scenario: 展开原始 SQL
- **WHEN** 用户展开 SQL 区并切换换行
- **THEN** 界面按所选方式显示原始定义，复制内容保持完整

#### Scenario: 定义不可用
- **WHEN** MySQL 未返回原始定义
- **THEN** 复制操作不可用，展开 SQL 区时显示缺失提示
