## 1. 共享层

- [x] 1.1 新增 `shared/sql-lexer.ts`（span 词法器）、`shared/readonly.ts`（只读策略）、`shared/msgpack.ts`（打包选项）、`shared/sql-limit.ts`（行数上限）。
- [x] 1.2 把 `history-data.ts`、`results-tabs.ts` 移入 `shared/`，更新宿主与 webview 的导入。
- [x] 1.3 守卫、语句切分、命名参数、结果标题四处改为复用词法器；补 `vscode/sql-lexer-test.cjs`。

## 2. 有界结果

- [x] 2.1 `MySqlClient.query()` 对无顶层 `LIMIT` 的 `SELECT`/`WITH` 追加 `LIMIT 501`，并回传 `limited`。
- [x] 2.2 单元格超过 8,192 字符截断，结果页签带 `shortened`；面板页脚说明两种情况。

## 3. 生命周期与加固

- [x] 3.1 `close()` 让排队请求立即失败；`#reconnect()` 加互斥。
- [x] 3.2 结果面板：html 加载失败即丢弃状态；监听器随面板释放；`plans` 随淘汰与 `dispose` 清理。
- [x] 3.3 SSH 增加 `-o BatchMode=yes`；三个 webview 注入 CSP；`/setState` 只接受已知键。
- [x] 3.4 输出通道不再记录 `-- params:` 取值；单元格与页脚的无障碍标记；索引读取补 `SUB_PART`/`INDEX_TYPE`。
- [x] 3.5 删除死代码（`ui/scrollbar.ts`、未使用导出、`@tippyjs/react` 依赖）。

## 4. 验证

- [x] 4.1 `tsc --noEmit`（ui、vscode）与 `vscode/npm test`。
- [x] 4.2 私有 mysqld 上跑完整 Playwright 套件。
- [x] 4.3 `openspec validate 2026-11-27-hardening --strict`；打包 0.1.1 并安装到 VimMode。
