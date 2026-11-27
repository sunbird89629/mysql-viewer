import { spawn, type ChildProcess } from "child_process"
import net from "net"

/**
 * The `ssh` half of a connection. `host` is a `Host` alias from `~/.ssh/config` or a
 * `user@host` string, so keys, ports and jump hosts stay in the user's own SSH config.
 */
export type SshTunnelConfig = { host: string, port?: number }

/** The database address as seen from the SSH server. */
export type TunnelTarget = { host: string, port: number }

/** A local port that forwards to `target` through `ssh`, plus the way to stop it. */
export type Tunnel = { localPort: number, close: () => Promise<void> }

export const TUNNEL_START_TIMEOUT_MS = 15_000
const READY_POLL_MS = 100
const STDERR_LIMIT = 4_096
const STOP_GRACE_MS = 2_000

/** The `ssh` arguments for a local forward; exported so the tests can pin the shape. */
export const tunnelArgs = (ssh: SshTunnelConfig, target: TunnelTarget, localPort: number): string[] => {
    const args = [
        "-N",
        // The forward must live and die with this process: a multiplexed `ssh` hands the
        // forward to a shared master and exits, leaving nothing to stop on Disconnect.
        "-o", "ControlMaster=no",
        "-o", "ControlPath=none",
        "-o", "ExitOnForwardFailure=yes",
        // No terminal is attached, so a passphrase or host-key question cannot be answered: fail
        // with ssh's own message instead of waiting for the ready timeout.
        "-o", "BatchMode=yes",
        "-o", "ServerAliveInterval=30",
        "-L", `127.0.0.1:${localPort}:${target.host}:${target.port}`,
    ]
    if (ssh.port !== undefined) { args.push("-p", String(ssh.port)) }
    args.push(ssh.host)
    return args
}

/** A port the next `ssh` can bind: bind port 0, read the assigned port, release it. */
export const freePort = (): Promise<number> => new Promise((resolve, reject) => {
    const server = net.createServer()
    server.on("error", reject)
    server.listen(0, "127.0.0.1", () => {
        const address = server.address()
        if (typeof address !== "object" || address === null) {
            server.close(() => reject(new Error("The operating system assigned no local port")))
            return
        }
        const port = address.port
        server.close(() => resolve(port))
    })
})

const canConnect = (port: number): Promise<boolean> => new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port })
    const settle = (open: boolean) => { socket.destroy(); resolve(open) }
    socket.once("connect", () => settle(true))
    socket.once("error", () => settle(false))
    socket.setTimeout(1_000, () => settle(false))
})

const delay = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms) })

/** Forward processes owned by this extension host, killed synchronously if the host exits. */
const running = new Set<ChildProcess>()
process.on("exit", () => {
    for (const child of running) {
        try { child.kill("SIGTERM") } catch { /* The process is already gone. */ }
    }
})

const stop = (child: ChildProcess): Promise<void> => new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) { resolve(); return }
    let settled = false
    const finish = () => { if (!settled) { settled = true; resolve() } }
    child.once("exit", finish)
    child.kill("SIGTERM")
    const timer = setTimeout(() => { child.kill("SIGKILL"); finish() }, STOP_GRACE_MS)
    timer.unref()
})

export type TunnelDeps = {
    spawn?: typeof spawn
    freePort?: () => Promise<number>
    readyTimeoutMs?: number
}

/**
 * Starts `ssh -N -L 127.0.0.1:<local port>:<target>` and waits until the local port accepts
 * connections. Rejects with the `ssh` message when the forward cannot be established.
 */
export const openTunnel = async (ssh: SshTunnelConfig, target: TunnelTarget, deps: TunnelDeps = {}): Promise<Tunnel> => {
    const allocate = deps.freePort ?? freePort
    const localPort = await allocate()
    const child = (deps.spawn ?? spawn)("ssh", tunnelArgs(ssh, target, localPort), { stdio: ["ignore", "ignore", "pipe"] })
    running.add(child)
    child.on("exit", () => { running.delete(child) })
    child.on("error", () => { running.delete(child) })
    let stderr = ""
    child.stderr?.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString("utf8")).slice(-STDERR_LIMIT) })
    let exit: { code: number | null, signal: string | null } | undefined
    let spawnError: string | undefined
    child.on("exit", (code, signal) => { exit = { code, signal } })
    child.on("error", (err) => { spawnError = err.message })

    const failure = (detail: string) => {
        const parts = [detail]
        if (exit !== undefined) { parts.push(`ssh exited (${exit.signal ?? `code ${exit.code}`}).`) }
        const message = stderr.trim()
        if (message !== "") { parts.push(message) }
        return new Error(`Could not start the SSH tunnel through ${ssh.host}: ${parts.join(" ")}`)
    }

    const timeout = deps.readyTimeoutMs ?? TUNNEL_START_TIMEOUT_MS
    const startedAt = Date.now()
    try {
        for (;;) {
            if (spawnError !== undefined) { throw failure(`the ssh command could not be started: ${spawnError}`) }
            // Check the port first: a successful exit can still leave the forward in place.
            if (await canConnect(localPort)) {
                return { localPort, close: () => stop(child) }
            }
            if (exit !== undefined && (exit.code !== 0 || exit.signal !== null)) { throw failure("") }
            if (Date.now() - startedAt >= timeout) { throw failure(`the forward did not become ready within ${timeout} ms.`) }
            await delay(READY_POLL_MS)
        }
    } catch (err) {
        await stop(child)
        throw err
    }
}
