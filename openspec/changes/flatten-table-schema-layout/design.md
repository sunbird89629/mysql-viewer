# Design

## Context

`SchemaView` 和 `ExplorerSchema` 共用 `StructureView`。两个入口提供自己的返回操作。结构页现有 SQL 文本、字段和索引来自 MySQL 元数据。

## Goals / Non-Goals

**Goals:** 两个入口共用扁平布局。宽窗口可直接扫读字段和索引，窄窗口可单独滚动宽表。

**Non-Goals:** 新的数据库请求和数据网格改动。

## Decisions

- 在 `StructureView` 中调整页头、字段表和索引表。用结构页专用的主题样式，复用 VS Code 颜色。
- 将 `Copy SQL` 放在展开控制旁边。复制读取原始定义，展开状态只控制代码块和 `Wrap` 的可见性。
- 用独立容器处理宽表和未换行的 SQL。索引名称和索引列可换行，字段表整行对齐。

## Risks / Trade-offs

- 窄窗口下，字段表右侧需要横向滚动。使滚动区域可用键盘聚焦，并保持整页宽度在窗口内。
- 缺少原始定义时，禁用复制。展开后显示原有的缺失提示。
