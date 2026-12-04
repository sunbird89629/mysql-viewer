import { useTableStore } from "./table"
import { packr, unpackr } from "../shared/msgpack"
import type { SchemaDiagram } from "../shared/mysql-metadata"

export type MySqlValue = string | number | bigint | Uint8Array | null

/** The API the extension host injects into every webview. */
export type VSCodeAPI = {
    postMessage(data: unknown): void
    getState(): unknown
    setState(value: unknown): void
}

declare global {
    interface Window {
        acquireVsCodeApi?: () => VSCodeAPI
    }
}

export type Message = { data: { /* preact debugger also uses message events */ type: "sqlite3-editor-server" } & ({ requestId: undefined } | { requestId: number } & ({ err: string } | { body: Uint8Array })) }

const vscode = window.acquireVsCodeApi?.()
export const isVSCode = vscode !== undefined
/** The route and database the extension opened this Webview for. */
export type SessionInfo = {
    database: string
    tab?: "history" | "schema" | "diagram"
    tableName?: string
    /** The table a diagram starts on; absent means the whole schema. */
    focusTable?: string
    /** False for a view, which has a structure page but no diagram node. */
    canDiagram?: boolean
    connectionLabel?: string
}
/** The database this session is connected to; recorded with every history entry. */
export const session = () => post("/session", {}) as Promise<SessionInfo | undefined>
export const openNativeQuery = (tableName: string | undefined, prefill?: string) => post("/openNativeQuery", { tableName, prefill })
/** Reads the read-only schema graph of this session's current catalog generation. */
export const diagram = () => post("/diagram", {}, { withoutLogging: true }) as Promise<SchemaDiagram | undefined>
/** Rebuilds the catalog generation and reads its diagram, like Explorer Refresh. */
export const refreshDiagram = () => post("/refreshDiagram", {}, { withoutLogging: true }) as Promise<SchemaDiagram | undefined>
/** Reuses the session's structure tab for a table selected in the diagram. */
export const openSchema = (table: string) => post("/openSchema", { table }, { withoutLogging: true })
/** Reveals the session's diagram focused on the table whose structure page is open. */
export const showInDiagram = (table: string) => post("/openDiagram", { table }, { withoutLogging: true })
/** Opens a read-only snapshot of one row in the VS Code editor. */
export const openRowInEditor = (content: string, table: string | undefined, row: string) => post("/openRowInEditor", { content, column: "record", table, row })
/** Opens a read-only snapshot of one cell value in the VS Code editor. */
export const openCellInEditor = (content: string, column: string, table: string | undefined, row: string) => post("/openCellInEditor", { content, column, table, row })
export const copyCellText = (text: string) => isVSCode ? post("/copyCellText", { text }) : navigator.clipboard.writeText(text)

const queue: { start: number }[] = []
/** True while the activity loop is scheduled, so it stops as soon as the last request settles. */
let watching = false

/**
 * Marks the body as busy once a request has been pending for a second, which is what animates the
 * progress bar. It used to run an animation frame loop for the whole life of the panel.
 */
const watch = () => {
    if (watching) { return }
    watching = true
    const tick = () => {
        const busy = queue.length > 0 && Date.now() - queue[0]!.start > 1000
        document.body.classList.toggle("querying", busy)
        if (queue.length === 0) {
            document.body.classList.remove("querying")
            watching = false
            return
        }
        requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
}

export type PostOptions = { withoutLogging?: boolean, coalesceKey?: string }

/**
 * How long a reply is awaited. The host cannot cancel a statement, so this bounds the wait, not the
 * query: after it the panel stops listening and says that the result was not read.
 */
const TIMEOUT_MS = 120_000

/** Send the data to the server with fetch(), or to the extension host with vscode.postMessage(). */
export const post = async (url: string, body: unknown, opts: PostOptions = {}) => {
    const id = { start: Date.now() }
    queue.push(id)
    watch()
    if (vscode !== undefined) {
        return new Promise<unknown>((resolve, reject) => {
            const requestId = Math.floor(Math.random() * Number.MAX_SAFE_INTEGER)
            const timeout = window.setTimeout(() => {
                window.removeEventListener("message", callback)
                const message = "No answer within " + TIMEOUT_MS / 1000 + " s; the result was not read. The statement may still be running on the server."
                if (!opts.withoutLogging) { useTableStore.getState().addErrorMessage(message) }
                reject(new Error(message))
            }, TIMEOUT_MS)
            const callback = ({ data }: Message) => {
                if (data.type !== "sqlite3-editor-server" || data.requestId !== requestId) { return }
                window.clearTimeout(timeout)
                window.removeEventListener("message", callback)
                if ("err" in data) {
                    if (!opts.withoutLogging) { useTableStore.getState().addErrorMessage(data.err) }
                    reject(new Error(data.err))
                    return
                }
                resolve(unpackr.unpack(data.body))
            }
            window.addEventListener("message", callback)
            vscode.postMessage({ requestId, path: url, body: packr.pack(body), coalesceKey: opts.coalesceKey })
        }).finally(() => {
            queue.splice(queue.indexOf(id)!, 1)
        })
    } else {
        try {
            let res: Response
            try {
                res = await fetch("http://localhost:8080" + url, { method: "POST", body: packr.pack(body), headers: { "Content-Type": "application/octet-stream" } })
            } catch (err) {
                if (!opts.withoutLogging) { useTableStore.getState().addErrorMessage(typeof err === "object" && err !== null && "message" in err ? err.message + "" : err + "") }
                throw err
            }
            if (!res.ok) {
                const message = await res.text()
                if (!opts.withoutLogging) { useTableStore.getState().addErrorMessage(message) }
                throw new Error(message)
            }
            return unpackr.unpack(new Uint8Array(await res.arrayBuffer()))
        } finally {
            queue.splice(queue.indexOf(id)!, 1)
        }
    }
}

/** A local copy of the persisted data in the server. */
let state: Record<string, unknown> = {}

/** Retrieves and stores the persisted data in the server. */
export const downloadState = (opts: PostOptions = {}): Promise<void> => post("/downloadState", {}, opts).then((value) => { state = value })

/** Stores the value with the given key to the server. */
export const setState = async <T>(key: string, value: T, opts: PostOptions = {} = {}) => {
    state[key] = value
    await post("/setState", { key, value }, opts)
}

/** Returns the value associated with the given key from local copy of the persisted data in the server. `downloadState()` have be called beforehand. */
export const getState = <T>(key: string): T | undefined => {
    return state[key] as T | undefined
}

export type QueryResult = { columns: string[], records: Record<string, MySqlValue>[] }

/** Runs a read-only statement through the session. */
export const query = (query: string, params: readonly MySqlValue[] = [], opts: PostOptions = {}): Promise<QueryResult | undefined> =>
    post(`/query`, { query, params, mode: "r" }, opts) as Promise<QueryResult | undefined>

export const openQueryFile = async (): Promise<{ name: string, content: string } | null> => {
    if (vscode) { return post("/openQueryFile", {}) as Promise<{ name: string, content: string } | null> }
    return new Promise((resolve) => {
        const input = document.createElement("input")
        input.type = "file"; input.accept = ".sql,text/plain"
        input.onchange = async () => { const file = input.files?.[0]; resolve(file ? { name: file.name, content: await file.text() } : null) }
        input.oncancel = () => resolve(null)
        input.click()
    })
}
export const saveQueryFile = async (content: string): Promise<string | null> => {
    if (vscode) { return post("/saveQueryFile", { content }) as Promise<string | null> }
    const url = URL.createObjectURL(new Blob([content], { type: "text/sql" }))
    const link = document.createElement("a"); link.href = url; link.download = "query.sql"; link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    return "query.sql"
}
