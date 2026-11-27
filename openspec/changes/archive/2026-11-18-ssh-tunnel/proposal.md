# Proposal

## Why

只读会话要连的 MySQL 常常只开在内网：服务器只接受来自某台跳板的 3306 连接。`2026-11-12-mysql-only-viewer` 把 SSH 隧道列为 Non-Goal，所以现在每次连接前，用户都得在终端手动执行一次

```sh
ssh -f -N -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 -L 13306:10.0.0.12:3306 bastion
```

再把连接配置的 `host`/`port` 指向 `127.0.0.1:13306`。这条命令与连接配置是两份互相不知道的状态：隧道没起、端口变了、或转发进程残留，扩展都只能报一个 `ECONNREFUSED`，用户无从判断是密码错、网络不通还是隧道忘了开。

## What Changes

- 连接配置新增可选字段 `ssh`：`{ "host": "bastion", "port": 2222 }`。`ssh.host` 是 `~/.ssh/config` 的 `Host` 别名或 `user@host`；`ssh.port` 可省略。
- 连接时扩展在扩展宿主里启动 `ssh -N -L 127.0.0.1:<临时端口>:<host>:<port> <ssh.host>`，等本地端口可连后再建立 MySQL 连接；`Disconnect`、关闭窗口或连接失败时结束该进程。端口由操作系统分配，不再与用户手写的 13306 冲突。
- 设置了 `ssh` 的条目里，`host`/`port` 表示**从 SSH 服务器看**的数据库地址，与 `-L` 右侧的写法一致。
- 端口在 `15s` 内未就绪、`ssh` 以非零码退出、或 `ssh` 命令不存在时，扩展用 `ssh` 自己的 stderr 报错，而不是 `ECONNREFUSED`。
- 连接选择器在描述行标出 `via ssh <host>`。

## Impact

- 新增：`vscode/ssh-tunnel.ts`（端口分配、参数拼装、就绪等待、进程结束）、`vscode/ssh-tunnel-test.cjs`。
- 修改：`vscode/extension.ts`（读取与校验 `ssh`、连接前建隧道、断开时收尾）、`vscode/mysql-client.ts`（`connect(config, endpoint)` 与重连都走同一个 endpoint）、`vscode/package.json`（设置 schema 与测试脚本）、`README.md`。
- 依赖：不新增。隧道用系统 `ssh`，凭据、跳板机与密钥仍由用户的 SSH 配置管理。
- 非目标：不内置 `ssh2`、不在设置里存 SSH 私钥或口令、不支持 `ProxyCommand` 之外的端口转发变体（远端转发、`-D` SOCKS）、`node-http` 开发镜像不建隧道。
