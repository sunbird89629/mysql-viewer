import mysql from "mysql2/promise"
import { assertReadOnly } from "./mysql-guard"
import type { SshTunnelConfig } from "./ssh-tunnel"
import { packr, unpackr } from "../shared/msgpack"
import { RESULT_ROW_LIMIT } from "../shared/results-tabs"
import { withRowLimit } from "../shared/sql-limit"

export type MySqlConnectionConfig = {
    id: string
    name?: string
    host: string
    port?: number
    user?: string
    password?: string
    database: string
    /** Present when the server address is only reachable through an SSH tunnel. */
    ssh?: SshTunnelConfig
}

export type QueryResult = {
    columns?: string[]
    records?: Record<string, unknown>[]
    /** True when the statement had no LIMIT and the read stopped at the row cap. */
    limited?: boolean
}

/** Where the driver connects. A tunnel replaces the configured host and port with a local one. */
export type MySqlEndpoint = { host: string, port: number }

const DISPLAY_NAME = (config: MySqlConnectionConfig) => config.name || `${config.host}/${config.database}`

/**
 * A read-only MySQL session. Values cross the webview boundary as msgpack, so the client keeps
 * the same `request(body, resolve, reject, key)` shape the file-based backend used to expose.
 */
type Queryable = {
    query: (sql: string, params?: unknown[]) => Promise<[unknown, unknown]>
    end: () => Promise<void>
}

const CONNECTION_LOST_CODES = new Set([
    "PROTOCOL_CONNECTION_LOST",
    "PROTOCOL_ENQUEUE_AFTER_FATAL_ERROR",
    "ECONNRESET",
    "EPIPE",
    "ETIMEDOUT",
    "ER_SERVER_SHUTDOWN",
    "ER_CONNECTION_KILLED",
])

const isConnectionLost = (err: unknown): boolean => {
    if (typeof err !== "object" || err === null) { return false }
    const { code, fatal, message } = err as { code?: unknown, fatal?: unknown, message?: unknown }
    if (typeof code === "string" && CONNECTION_LOST_CODES.has(code)) { return true }
    // The driver marks unrecoverable connection errors as fatal, sometimes without a code.
    if (fatal === true) { return true }
    return typeof message === "string" && /connection (is )?(lost|closed)|closed state|server has gone away/i.test(message)
}

export const connectionOptions = (config: MySqlConnectionConfig, endpoint?: MySqlEndpoint) => ({
    host: endpoint?.host ?? config.host,
    port: endpoint?.port ?? config.port ?? 3306,
    user: config.user || undefined,
    password: config.password || undefined,
    database: config.database,
    // Big numbers, decimals and dates arrive as strings: the webview grid can show them
    // without losing precision, and the msgpack payload stays simple.
    supportBigNumbers: true,
    bigNumberStrings: true,
    dateStrings: true,
    decimalNumbers: false,
    multipleStatements: false,
    connectTimeout: 10_000,
})

export class MySqlClient {
    #conn: Queryable
    readonly label: string
    readonly #config: MySqlConnectionConfig | undefined
    readonly #endpoint: MySqlEndpoint | undefined
    #closed = false
    #reconnecting: Promise<void> | undefined
    #queue: { run: () => void, key?: string, reject?: (err: Error) => void }[] = []

    private constructor(conn: Queryable, label: string, config?: MySqlConnectionConfig, endpoint?: MySqlEndpoint) {
        this.#conn = conn
        this.label = label
        this.#config = config
        this.#endpoint = endpoint
    }

    /** Builds a client around an existing connection. Used by tests; `connect()` is the normal path. */
    static forConnection(conn: Queryable, label = "test"): MySqlClient {
        return new MySqlClient(conn, label)
    }

    static async connect(config: MySqlConnectionConfig, endpoint?: MySqlEndpoint): Promise<MySqlClient> {
        const conn = await mysql.createConnection(connectionOptions(config, endpoint))
        try {
            await conn.query("SET SESSION TRANSACTION READ ONLY")
        } catch (err) {
            await conn.end().catch(() => undefined)
            throw err
        }
        return new MySqlClient(conn, DISPLAY_NAME(config), config, endpoint)
    }

    /**
     * Reopens the connection after the server closed it, so the next request recovers. One attempt
     * at a time: two concurrent ones would each open a connection and then close the other's.
     */
    async #reconnect(): Promise<void> {
        if (!this.#config) { throw new Error("The connection was lost; reopen the session.") }
        this.#reconnecting ??= this.#replace().finally(() => { this.#reconnecting = undefined })
        await this.#reconnecting
    }

    async #replace(): Promise<void> {
        if (!this.#config) { throw new Error("The connection was lost; reopen the session.") }
        const conn = await mysql.createConnection(connectionOptions(this.#config, this.#endpoint))
        await conn.query("SET SESSION TRANSACTION READ ONLY").catch(() => undefined)
        const previous = this.#conn
        this.#conn = conn as unknown as Queryable
        await previous.end().catch(() => undefined)
    }

    async query(sql: string, params: unknown[]): Promise<QueryResult> {
        assertReadOnly(sql)
        // Every read goes through here, so this is the one place that bounds how much the host
        // holds: the driver buffers the whole result before anything can be displayed.
        const planned = withRowLimit(sql, RESULT_ROW_LIMIT + 1)
        const limited = planned !== sql
        let rows: unknown
        let fields: unknown
        try {
            [rows, fields] = await this.#conn.query(planned, params)
        } catch (err) {
            if (!isConnectionLost(err)) { throw err }
            await this.#reconnect()
            throw new Error(`The connection was lost (${(err as Error).message}). The next request reconnects.`)
        }
        if (!Array.isArray(rows) || !Array.isArray(fields)) { return limited ? { limited } : {} }
        const columns = (fields as { name: string }[]).map((field) => field.name)
        return { columns, records: rows as Record<string, unknown>[], ...(limited ? { limited } : {}) }
    }

    /** Entry point used by the webview op switch. Body is msgpack `{ query, params, mode }`. */
    request(body: Buffer | Uint8Array, resolve: (data: Buffer) => void, reject: (err: Error) => void, key?: string): void {
        if (this.#closed) { reject(new Error("Database connection closed")); return }
        let request: { query?: unknown, params?: unknown, mode?: unknown }
        try {
            request = unpackr.unpack(typeof body === "string" ? Buffer.from(body) : body as Buffer) as typeof request
        } catch (err) {
            reject(new Error(`Invalid request: ${(err as Error).message}`))
            return
        }
        const { query, params, mode } = request
        if (typeof query !== "string" || !Array.isArray(params)) { reject(new Error("Invalid arguments")); return }
        if (mode !== "r") { reject(new Error("Read-only session: writes are not supported.")); return }
        // Coalesce consecutive queued reads with the same key: superseded page requests are dropped.
        if (key) {
            for (let i = this.#queue.length - 1; i >= 1; i--) {
                const queued = this.#queue[i]!
                if (!queued.key) { break }
                if (queued.key === key) {
                    this.#queue.splice(i, 1)
                    queued.reject?.(new Error("Request superseded"))
                }
            }
        }
        const run = () => {
            this.query(query, params).then((result) => {
                resolve(packr.pack(result.columns ? result : undefined))
            }, (err: Error) => {
                reject(err)
            }).finally(() => {
                this.#queue.shift()
                this.#queue[0]?.run()
            })
        }
        this.#queue.push({ run, key, reject })
        if (this.#queue.length === 1) { run() }
    }

    async close(): Promise<void> {
        this.#closed = true
        // Everything that never started is answered here; the request at the head of the queue is
        // already running and cannot be cancelled, so it settles on its own.
        for (const queued of this.#queue.slice(1)) { queued.reject?.(new Error("Database connection closed")) }
        this.#queue = []
        try {
            await this.#conn.end()
        } catch (err) {
            console.error("Closing the MySQL connection failed", err)
        }
    }
}
