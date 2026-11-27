import vscode from "vscode"
import type { MySqlClient } from "./mysql-client"
import { registerSqlLens, sessionOf } from "./sql-lens"
import { createResultsController } from "./results-panel"
import type { RerunPlan } from "./results-panel"
import { RESULT_CELL_LIMIT, RESULT_ROW_LIMIT, statementSummary, shortenCell } from "../shared/results-tabs"
import { globalParamsOf, literalOf, paramsBlockAt, parseParams, placeholderNames, prepareParams } from "./sql-params"
import type { BindResult, ParamValue } from "./sql-params"
import { splitStatements } from "./sql-statements"
import type { ResultTabData } from "../shared/results-tabs"

/** A query document is associated only with a session the user has explicitly opened. */
export function registerQueryEditor(context: vscode.ExtensionContext, options: {
    openSnapshot: (content: string, name: string) => void
    onExecuted?: (session: string, entry: { sql: string, executedAt: number, durationMs: number, rows: number }) => void
}) {
    const clients = new Map<string, MySqlClient>()

    // A click that produces nothing is impossible to diagnose from the UI, so every step of a run
    // is written to the "MySQL Viewer" output channel.
    const output = vscode.window.createOutputChannel("MySQL Viewer")
    context.subscriptions.push(output, {
        dispose: () => output.dispose(),
    })
    const log = (message: string) => output.appendLine(`[${new Date().toISOString()}] ${message}`)

    const results = createResultsController({
        extensionUri: context.extensionUri,
        openSnapshot: options.openSnapshot,
        rerun: (session, plan) => executeStatement(session, plan, false),
        log,
    })

    const database = sessionOf
    const lensChanged = new vscode.EventEmitter<void>()
    context.subscriptions.push(lensChanged)

    const display = (value: unknown): string => value === null
        ? "NULL"
        : value instanceof Uint8Array
            ? `BLOB (${value.length} bytes)`
            : String(value ?? "")

    /**
     * Applies the `-- global params:` values and then the statement's own `-- params:` block. A
     * placeholder without a value, an unused value or a `:name` with no value at all is reported
     * instead of being sent to the server.
     */
    const prepare = (sql: string, block: string | null, globals: ReadonlyMap<string, ParamValue>): BindResult => {
        // The block holds the values themselves, and an output channel is easy to paste into a
        // bug report: its size is what a failed run needs, not its contents.
        log(`prepare: block=${block === null ? "none" : `${block.length} chars`} globals=${globals.size} sql=${JSON.stringify(sql).slice(0, 200)}`)
        return prepareParams(sql, block, globals)
    }

    /** The document-wide values a statement can use, plus whatever is wrong with their declaration. */
    const globalsOf = (lines: readonly string[]) => globalParamsOf(lines)

    /** The Run lens hands the document-wide values over as JSON, so a click needs no re-parse. */
    const globalsFrom = (argument: unknown): Map<string, ParamValue> => {
        if (typeof argument !== "string" || argument === "") { return new Map() }
        try {
            const entries = JSON.parse(argument) as [string, ParamValue][]
            return new Map(Array.isArray(entries) ? entries : [])
        } catch {
            log(`runStatement: unusable global params ${JSON.stringify(argument).slice(0, 200)}`)
            return new Map()
        }
    }

    /** Runs one statement against an open session; a statement with rows lands in a results tab. */
    const executeStatement = async (db: string, plan: RerunPlan, addTab = true): Promise<ResultTabData | undefined> => {
        const { sql, params, display: executedSql, source } = plan
        log(`execute: session=${db} params=${params.length} addTab=${addTab} sql=${JSON.stringify(sql).slice(0, 200)}`)
        const client = clients.get(db)
        if (!client) {
            log(`execute: no open client for ${db} (open sessions: ${[...clients.keys()].join(", ") || "none"})`)
            void vscode.window.showErrorMessage("Open the MySQL connection in MySQL Viewer before running this query.")
            return undefined
        }
        const started = Date.now()
        // A tab appears before the query runs, so a slow statement does not look like a dead click.
        const tabId = addTab ? await results.begin(db, executedSql) : undefined
        if (tabId !== undefined) { log(`execute: running tab ${tabId}`) }
        try {
            const summary = sql.replace(/\s+/g, " ").trim().slice(0, 60)
            const result = await vscode.window.withProgress(
                { location: vscode.ProgressLocation.Notification, title: `Running ${summary}…` },
                () => client.query(sql, params),
            )
            // The client caps a statement that has no LIMIT of its own; the panel says so rather
            // than presenting a lower bound as the row count.
            const rowLimited = result.limited === true
            if (rowLimited) { log(`execute: the row cap applied after ${result.records?.length ?? 0} rows`) }
            log(`execute: rows=${result.records?.length ?? 0} columns=${result.columns?.length ?? 0} after ${Date.now() - started} ms`)
            if (!result.columns || !result.records) {
                if (tabId !== undefined) { results.close(db, tabId) }
                void vscode.window.showInformationMessage("SQL statement executed.")
                return undefined
            }
            const columns = result.columns
            let shortened = false
            const rows = result.records.slice(0, RESULT_ROW_LIMIT).map((record) => columns.map((column) => {
                const cell = shortenCell(display(record[column]))
                if (cell.shortened) { shortened = true }
                return cell.text
            }))
            if (shortened) { log(`execute: cut a cell at ${RESULT_CELL_LIMIT} characters`) }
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
            if (clients.get(db) === client) {
                options.onExecuted?.(db, { sql: source, executedAt: Date.now(), durationMs: data.durationMs, rows: data.total })
            }
            if (tabId !== undefined) {
                await results.update(db, tabId, data, plan)
                log(`execute: filled tab ${tabId}`)
            } else {
                await results.show(db, data, plan)
            }
            return data
        } catch (err) {
            if (tabId !== undefined) { results.close(db, tabId) }
            log(`execute: failed after ${Date.now() - started} ms ${err instanceof Error ? err.stack ?? err.message : String(err)}`)
            void vscode.window.showErrorMessage(`SQL query failed: ${err instanceof Error ? err.message : String(err)}`)
            return undefined
        }
    }

    /** The text kept in the history: self-contained, so reopening it runs the same statement. */
    const recordingOf = (source: string, block: string | null, globals: ReadonlyMap<string, ParamValue>): string => {
        const local = block === null ? new Map<string, ParamValue>() : parseParams(block).values
        const used = new Set(placeholderNames(source))
        const inherited = [...globals].filter(([name]) => used.has(name) && !local.has(name))
        const prefix = [
            inherited.length === 0 ? "" : `-- global params: ${inherited.map(([name, value]) => `${name} = ${literalOf(value)}`).join(", ")}`,
            block === null ? "" : `-- params: ${block.trim()}`,
        ].filter((line) => line !== "").join("\n")
        return prefix === "" ? source : `${prefix}\n${source}`
    }

    const runPrepared = async (db: string, source: string, block: string | null, globals: ReadonlyMap<string, ParamValue>) => {
        const prepared = prepare(source, block, globals)
        if ("error" in prepared) { void vscode.window.showErrorMessage(prepared.error); return }
        await executeStatement(db, { ...prepared, source: recordingOf(source, block, globals) })
    }

    /** Ctrl+Enter / the editor title button: run the selection, or the whole document. */
    const run = async () => {
        const editor = vscode.window.activeTextEditor
        const doc = editor?.document
        if (!editor || !doc || doc.languageId !== "sql") { vscode.window.showWarningMessage("Open a SQL document to run a query."); return }
        const db = database(doc)
        if (db === undefined) { vscode.window.showErrorMessage("This document has no `-- database:` header, so it is not linked to a session. Open the database with SQL Editor first."); return }
        const selection = editor.selection.isEmpty ? doc.getText().split(/\r?\n/).slice(1).join("\n") : doc.getText(editor.selection)
        const sql = selection.trim()
        if (sql === "") { vscode.window.showWarningMessage("The document does not contain a statement."); return }
        // Without a selection, use the statement around the caret so its -- params: line applies.
        const lines = doc.getText().split(/\r?\n/)
        const statement = editor.selection.isEmpty
            ? [...splitStatements(doc.getText())].reverse().find((candidate) => candidate.line <= editor.selection.active.line)
            : undefined
        const block = editor.selection.isEmpty
            ? paramsBlockAt(lines, statement?.line ?? editor.selection.active.line)
            : paramsBlockAt(lines, editor.selection.start.line)
        // The document-wide values apply to a selection too: they are not tied to one statement.
        const globals = globalsOf(lines)
        if (globals.errors.length > 0) { void vscode.window.showErrorMessage(globals.errors.join("\n")); return }
        await runPrepared(db, editor.selection.isEmpty && statement ? statement.sql : sql, block, globals.values)
    }

    context.subscriptions.push(
        vscode.commands.registerCommand("sqlite3-editor.runQuery", run),
        vscode.commands.registerCommand("sqlite3-editor.runStatement", async (db: unknown, sql: unknown, block: unknown, globals: unknown) => {
            log(`runStatement: session=${String(db)} block=${block === null ? "null" : typeof block} globals=${typeof globals} sql=${typeof sql === "string" ? JSON.stringify(sql).slice(0, 200) : typeof sql}`)
            if (typeof db !== "string" || typeof sql !== "string" || sql.trim() === "") {
                // Never fail silently: a click with no visible reaction is indistinguishable from a bug.
                void vscode.window.showWarningMessage("Run needs a session and a statement. Open the document with SQL Editor first.")
                return
            }
            try {
                await runPrepared(db, sql, typeof block === "string" ? block : null, globalsFrom(globals))
            } catch (err) {
                log(`runStatement: unexpected ${err instanceof Error ? err.stack ?? err.message : String(err)}`)
                void vscode.window.showErrorMessage(`Run failed: ${err instanceof Error ? err.message : String(err)}`)
            }
        }),
        registerSqlLens((session) => clients.has(session), lensChanged.event),
    )

    return {
        addConnection(db: string, client: MySqlClient) { clients.set(db, client); lensChanged.fire() },
        /** The session behind a `-- database:` header, used by the completion provider. */
        getClient(db: string): MySqlClient | undefined { return clients.get(db) },
        removeConnection(db: string, client: MySqlClient) { if (clients.get(db) === client) { clients.delete(db); lensChanged.fire() } },
        /** Closes the results panel of a session when its connection goes away. */
        disposeResults(db: string) { results.dispose(db) },
        async open(db: string, tableName?: string, prefill?: string) {
            if (/[\r\n]/.test(db)) { throw new Error("Session names containing line breaks cannot be used in query documents.") }
            // Reuse the document of this session instead of piling up one per click.
            const existing = vscode.workspace.textDocuments.find((doc) => doc.languageId === "sql" && database(doc) === db)
            if (existing !== undefined && prefill === undefined) {
                await vscode.window.showTextDocument(existing, { viewColumn: vscode.ViewColumn.Beside, preview: false })
                return
            }
            const body = prefill ?? (tableName ? `SELECT * FROM \`${tableName.replaceAll("`", "``")}\`;` : "")
            const doc = await vscode.workspace.openTextDocument({ language: "sql", content: `-- database: ${db}\n\n${body}${body ? "\n" : ""}` })
            await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Beside, preview: false })
        },
    }
}
