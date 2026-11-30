import vscode from "vscode"
import type { MySqlClient } from "./mysql-client"
import { RESULT_CELL_LIMIT, RESULT_ROW_LIMIT, shortenCell, statementSummary } from "../shared/results-tabs"
import type { ResultTabData } from "../shared/results-tabs"
import { globalParamsOf, literalOf, parseParams, placeholderNames, prepareParams } from "./sql-params"
import type { BindResult, ParamValue } from "./sql-params"

/**
 * What Re-run needs: the statement as written plus its bound parameter values. Both the text
 * editor's results panel and the notebook controller build this same plan, so one execution path
 * serves both surfaces.
 */
export type RerunPlan = { sql: string, params: ParamValue[], display: string, source: string }

/** The engine's answer. The caller decides where the rows are rendered. */
export type ExecutionOutcome =
    | { kind: "rows", data: ResultTabData }
    | { kind: "noRows" }
    | { kind: "error", message: string }

type Deps = {
    getClient: (session: string) => MySqlClient | undefined
    onExecuted?: (session: string, entry: { sql: string, executedAt: number, durationMs: number, rows: number }) => void
    /** Diagnostic sink, shared with the editor's output channel. */
    log: (message: string) => void
}

const display = (value: unknown): string => value === null
    ? "NULL"
    : value instanceof Uint8Array
        ? `BLOB (${value.length} bytes)`
        : String(value ?? "")

/**
 * The text kept in the history: self-contained, so reopening it runs the same statement. The
 * notebook and the text editor both record a run through this function, which is why a history
 * entry made in either place opens correctly in the other.
 */
export const recordingOf = (source: string, block: string | null, globals: ReadonlyMap<string, ParamValue>): string => {
    const local = block === null ? new Map<string, ParamValue>() : parseParams(block).values
    const used = new Set(placeholderNames(source))
    const inherited = [...globals].filter(([name]) => used.has(name) && !local.has(name))
    const prefix = [
        inherited.length === 0 ? "" : `-- global params: ${inherited.map(([name, value]) => `${name} = ${literalOf(value)}`).join(", ")}`,
        block === null ? "" : `-- params: ${block.trim()}`,
    ].filter((line) => line !== "").join("\n")
    return prefix === "" ? source : `${prefix}\n${source}`
}

/**
 * The single SQL execution engine. It owns the read-only client call, the row/cell caps, result
 * shaping and the history event. A text editor's results panel and a notebook cell are two sinks
 * for the same outcome, not two query paths.
 */
export const createSqlExecutor = (deps: Deps) => {
    /**
     * Applies the `-- global params:` values and then the statement's own `-- params:` block. A
     * placeholder without a value, an unused value or a `:name` with no value at all is reported
     * instead of being sent to the server.
     */
    const prepare = (sql: string, block: string | null, globals: ReadonlyMap<string, ParamValue>): BindResult => {
        // The block holds the values themselves, and an output channel is easy to paste into a
        // bug report: its size is what a failed run needs, not its contents.
        deps.log(`prepare: block=${block === null ? "none" : `${block.length} chars`} globals=${globals.size} sql=${JSON.stringify(sql).slice(0, 200)}`)
        return prepareParams(sql, block, globals)
    }

    /** The document-wide values a statement can use, plus whatever is wrong with their declaration. */
    const globalsOf = (lines: readonly string[]) => globalParamsOf(lines)

    const execute = async (session: string, plan: RerunPlan, options: { progress?: boolean } = { progress: true }): Promise<ExecutionOutcome> => {
        const { sql, params, display: executedSql, source } = plan
        deps.log(`execute: session=${session} params=${params.length} sql=${JSON.stringify(sql).slice(0, 200)}`)
        const client = deps.getClient(session)
        if (!client) {
            deps.log(`execute: no open client for ${session}`)
            return { kind: "error", message: "Open the MySQL connection in MySQL Viewer before running this query." }
        }
        const started = Date.now()
        try {
            const summary = sql.replace(/\s+/g, " ").trim().slice(0, 60)
            const query = () => client.query(sql, params)
            const result = options.progress === false
                ? await query()
                : await vscode.window.withProgress(
                    { location: vscode.ProgressLocation.Notification, title: `Running ${summary}…` },
                    query,
                )
            // The client caps a statement that has no LIMIT of its own; the sink says so rather
            // than presenting a lower bound as the row count.
            const rowLimited = result.limited === true
            if (rowLimited) { deps.log(`execute: the row cap applied after ${result.records?.length ?? 0} rows`) }
            deps.log(`execute: rows=${result.records?.length ?? 0} columns=${result.columns?.length ?? 0} after ${Date.now() - started} ms`)
            if (!result.columns || !result.records) {
                return { kind: "noRows" }
            }
            const columns = result.columns
            let shortened = false
            const rows = result.records.slice(0, RESULT_ROW_LIMIT).map((record) => columns.map((column) => {
                const cell = shortenCell(display(record[column]))
                if (cell.shortened) { shortened = true }
                return cell.text
            }))
            if (shortened) { deps.log(`execute: cut a cell at ${RESULT_CELL_LIMIT} characters`) }
            const data: ResultTabData = {
                sql: executedSql,
                summary: statementSummary(executedSql),
                columns,
                rows,
                total: result.records.length,
                durationMs: Date.now() - started,
                shortened: shortened || undefined,
                rowLimited: rowLimited || undefined,
            }
            // A connection that was replaced while the query ran must not write into the new
            // session's history.
            if (deps.getClient(session) === client) {
                deps.onExecuted?.(session, { sql: source, executedAt: Date.now(), durationMs: data.durationMs, rows: data.total })
            }
            return { kind: "rows", data }
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err)
            deps.log(`execute: failed after ${Date.now() - started} ms ${err instanceof Error ? err.stack ?? err.message : String(err)}`)
            return { kind: "error", message: `SQL query failed: ${message}` }
        }
    }

    return { execute, prepare, globalsOf }
}
