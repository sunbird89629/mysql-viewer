# Tasks

## 1. 隧道模块

- [x] 1.1 新增 `vscode/ssh-tunnel.ts`：`tunnelArgs()`（`-N`、`ControlMaster=no`、`ControlPath=none`、`ExitOnForwardFailure=yes`、`ServerAliveInterval=30`、`-L 127.0.0.1:<local>:<host>:<port>`、可选 `-p`、目标主机）、`freePort()`（绑定 `127.0.0.1:0` 取系统分配端口）、`openTunnel()`（spawn、收集 stderr、轮询就绪、超时/非零退出失败、失败时杀掉进程）、`close()`（`SIGTERM`，2s 后 `SIGKILL`）。验证：`npx tsc --noEmit` 无错误。
- [x] 1.2 新增 `vscode/ssh-tunnel-test.cjs`，用桩子进程覆盖：参数拼装（含 `-p`）、`freePort()` 返回可绑定的端口、端口就绪后 `close()` 发送 `SIGTERM`、`Permission denied (publickey)` 原样出现在错误里且不残留进程、永不就绪时按 `readyTimeoutMs` 失败、`spawn ssh ENOENT` 报「could not be started」。验证：`node ssh-tunnel-test.cjs` 全部通过。
- [x] 1.3 真实链路验证：`openTunnel({host:"bastion"}, {host:"10.0.0.12", port:3306})` 连上后读到 MySQL 握手包 `8.0.43-34`，`close()` 之后本地端口不可再连，且 `lsof` 里不残留 ssh 进程。

## 2. 客户端与配置

- [x] 2.1 `vscode/mysql-client.ts`：新增 `MySqlEndpoint`，`optionsFor` 改为导出的 `connectionOptions(config, endpoint?)`；`connect(config, endpoint?)` 与 `#reconnect()` 都使用同一 `endpoint`，`label` 仍取配置里的 host。验证：`mysql-client-test.cjs` 中断言 `endpoint` 覆盖 `host`/`port`、其余选项不变、缺 `port` 时回落到 3306。
- [x] 2.2 `vscode/package.json` 的 `sqlite3-editor.mysqlConnections` 增加 `ssh` 对象（必需 `host`，可选 `port`），并说明 `host`/`port` 在有 `ssh` 时是「从 SSH 服务器看」的地址；`npm test` 脚本加入 `ssh-tunnel.ts` 打包与 `ssh-tunnel-test.cjs`。
- [x] 2.3 `vscode/extension.ts`：`readConnections()` 校验 `ssh` 形状，无效条目被省略；`connect()` 先建隧道再 `MySqlClient.connect(config, {host:"127.0.0.1", port:tunnel.localPort})`，隧道失败或 MySQL 连接失败时关闭隧道并报错；`endSession()` 在 `client.close()` 之后关闭隧道；选择器描述行追加 `via ssh <host>`。验证：`npm test` 全部通过（含 `build-extension.cjs` 与 `lens-run-test.cjs`）。

## 3. 文档

- [x] 3.1 `README.md`：从「不支持 SSH 隧道」的列表里移除该项，新增「Reach the server through SSH」小节（示例配置、`host`/`port` 语义、`ssh.port` 何时需要、密钥与 known_hosts 的前置条件）。
