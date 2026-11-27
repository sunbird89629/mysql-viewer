## Decisions

以 database-explorer-prototype 为交互基准。独立 WebviewView 负责筛选和展开状态；宿主独占会话、配置和缓存，只允许枚举的操作。连接与打开历史页解耦。已有和新建的表浏览器均接收 schema 目标；复用结构组件，不取数据行。会话代次隔离刷新与断开前的请求。

## Non-goals

不改变结果布局、不写库、不跨 schema 枚举、不自动连接。
