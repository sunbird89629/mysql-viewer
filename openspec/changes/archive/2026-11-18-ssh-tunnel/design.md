# Design

## Context

见 `proposal.md`。相关现状：

- `vscode/extension.ts` 的 `readConnections()` 校验 `id`/`host`/`database`，`connect()` 里 `MySqlClient.connect(config)` 直接连 `config.host:config.port`。
- `vscode/mysql-client.ts` 的 `optionsFor()` 从配置生成 `mysql2` 选项，`#reconnect()` 重新调用同一份选项。
- 用户的 `~/.ssh/config` 已有 `bastion` 条目（`ControlMaster auto`、`ControlPersist 10m`），密钥在 agent 或磁盘上，因此「复用系统 ssh」比重建一份 SSH 凭据配置更省事。

## Goals / Non-Goals

**Goals:**

- 隧道与连接同生同死：一个会话一个隧道，`Disconnect` 之后本地端口立刻释放。
- 隧道失败时报 `ssh` 的原始信息（`Permission denied (publickey)`、`bind: Address already in use`、`Host key verification failed`），不报 `ECONNREFUSED`。
- 用户的 SSH 配置保持唯一事实源：别名、密钥、跳板机、端口都不进设置。

**Non-Goals:**

- 不引入 `ssh2`：那会要求把私钥路径与口令放进设置，且不读 `~/.ssh/config`。
- 不做 `-D`（SOCKS）与远端转发；只做与本需求对应的 `-L`。
- 不在 `node-http`（开发镜像）里建隧道：它按 `MYSQL_URL` 直连。

## Decisions

### D1. 用系统 `ssh -N -L`，端口由操作系统分配

`freePort()` 绑定 `127.0.0.1:0` 读出系统分配的端口后释放，把该端口交给 `ssh -L`。因此不需要「本地端口」设置项，也不会与用户手写的 `13306` 冲突。端口在释放与 `ssh` 绑定之间有一个理论竞态：真发生时 `ssh` 会以 `bind: Address already in use` 退出（`ExitOnForwardFailure=yes`），错误原样上报。

- 备选：固定端口 + 设置项。多一个要用户维护的值，且并发两个会话时必然撞车。
- 备选：`mysql2` 的 `stream` 选项 + 进程内 `ssh2`。少一层本地监听，但要自带 SSH 认证配置，并把 `mysql2` 的重连逻辑改成重建 stream。

### D2. 转发必须由本进程独占：`ControlMaster=no`、`ControlPath=none`

实测用户配置里的 `ControlMaster auto` 会让 `ssh -N -L` 把转发登记到已有的 master 连接上然后立刻以 `0` 退出，本地监听留在 master 进程里。此时「杀掉子进程」不会释放端口，会话与转发就脱钩了。关掉连接复用后，`ssh` 子进程自己持有监听，`SIGTERM` 立即释放。

代价：每次连接多一次 SSH 握手（实测约 0.5s），不复用已认证连接。

### D3. 就绪判定以本地端口为准，退出码只用于提前失败

`openTunnel()` 轮询 `127.0.0.1:<port>`（每 100ms，上限 15s）：

- 端口可连 → 成功。
- 在此之前 `ssh` 以非零码退出或收到信号 → 立刻失败，附 stderr 尾部（上限 4KB）。
- 超时 → 杀掉进程并报「未在 15s 内就绪」。

先看端口再看退出码，是因为「退出码 0」不等于「转发不可用」（见 D2 的复用场景）；只要端口通了就是通了。

### D4. 隧道只替换驱动的 endpoint，不替换显示名

`MySqlClient.connect(config, endpoint?)`：`endpoint` 只影响 `mysql2` 的 `host`/`port`，`label` 与 `DISPLAY_NAME` 仍取 `config.host`，重连也用同一个 `endpoint`。这样面板标题、会话 key、补全与结果面板都不用知道隧道的存在。

```ts
connectionOptions(config, endpoint) // host: endpoint?.host ?? config.host, port: endpoint?.port ?? config.port ?? 3306
```

- 备选：连接前改写 `config.host` 为 `127.0.0.1`。会让会话 key、面板标题和 `ssh` 目标一起漂移，重连时也容易把 `host` 当隧道目标再套一层。

### D5. `ssh` 字段无效时整条连接被忽略

`readConnections()` 对 `ssh` 做形状校验：出现但不是「含非空 `host` 的对象」时，该条目与缺少 `host` 的条目一样被省略。静默降级为直连会把请求发到错误的地方，比不出现更危险。
