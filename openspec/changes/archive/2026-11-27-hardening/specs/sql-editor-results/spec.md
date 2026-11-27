# Spec Delta

## MODIFIED Requirements

### Requirement: 结果内容与复制

结果面板 SHALL 完整显示当前页签**实际执行**的语句：命名参数 SHALL 替换为其字面值，注释 SHALL 移除，其余换行与缩进 SHALL 保留。该语句 SHALL 自动折行，SHALL NOT 截断、遮挡或需要单独滚动才能看全。该区域 SHALL 提供复制 SQL 的操作，复制的 SHALL 是同一份已填充的语句。结果面板 SHALL 标明行数、耗时与所属会话，并 SHALL 提供复制为 CSV、复制为 JSON 与关闭操作。

一次结果 SHALL 有上限：语句没有顶层 `LIMIT` 时 SHALL 最多读取 500 行，单个单元格 SHALL 最多保留 8,192 字符。任一上限生效时页脚 SHALL 说明是哪一条、生效值是多少，并 SHALL NOT 把已读取行数当作完整行数呈现。被截断的单元格 SHALL 提示改用 `SUBSTRING()` 或表浏览器读取完整值。语句自带 `LIMIT` 时 SHALL NOT 追加或改写上限。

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
- **THEN** 该单元格最多保留 8,192 字符，页脚说明更长的值被截断并给出读取方式
