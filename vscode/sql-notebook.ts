import vscode from "vscode"
import type { MySqlClient } from "./mysql-client"
import { headerSessionOf, isNotebookCellDocument, joinSqlCells, splitSqlSource } from "./notebook-source"
import { renderErrorHtml, renderErrorText, renderMessageHtml, renderResultHtml, renderResultText } from "./notebook-output"
import { recordingOf } from "./sql-executor"
import type { ExecutionOutcome, RerunPlan } from "./sql-executor"
import { globalParamsOf, paramsBlockAt } from "./sql-params"
import type { BindResult, ParamValue } from "./sql-params"
import { splitStatements } from "./sql-statements"

/** The notebook type contributed for `*.sql`; opening it is always the user's choice. */
export const SQL_NOTEBOOK_TYPE = "sqlite3-editor.sql-notebook"
export const SQL_NOTEBOOK_CONTROLLER = "sqlite3-editor.sql-notebook-controller"
export const SELECT_NOTEBOOK_CONNECTION = "sqlite3-editor.selectNotebookConnection"

/**
 * The connection a user chose for one open notebook. It is deliberately not persisted: a saved
 * `.sql` file has no notebook metadata, and silently reusing a connection later would run a query
 * against a database the user did not pick for that tab.
 */
const selectedSessions = new WeakMap<vscode.NotebookDocument, string>()
const connectionPicks = new WeakMap<vscode.NotebookDocument, Promise<SessionChoice | undefined>>()

type SessionChoice = { key: string, label: string }

type Deps = {
    getClient: (session: string) => MySqlClient | undefined
    sessions: () => SessionChoice[]
    execute: (session: string, plan: RerunPlan, options?: { progress?: boolean }) => Promise<ExecutionOutcome>
    prepare: (source: string, block: string | null, globals: ReadonlyMap<string, ParamValue>) => BindResult
    log: (message: string) => void
}

const sqlOfNotebook = (notebook: vscode.NotebookDocument): string => joinSqlCells(notebook.getCells()
    .filter((cell) => cell.kind === vscode.NotebookCellKind.Code)
    .map((cell) => cell.document.getText()))

const output = (html: string, text: string): vscode.NotebookCellOutput => new vscode.NotebookCellOutput([
    vscode.NotebookCellOutputItem.text(html, "text/html"),
    vscode.NotebookCellOutputItem.text(text, "text/plain"),
])

/** The connection behind a notebook: its header first, otherwise the explicit per-tab choice. */
const sessionOfNotebook = (notebook: vscode.NotebookDocument): { header?: string, selected?: string } => ({
    header: headerSessionOf(sqlOfNotebook(notebook)),
    selected: selectedSessions.get(notebook),
})

const promptForSession = async (notebook: vscode.NotebookDocument, deps: Deps): Promise<SessionChoice | undefined> => {
    const open = deps.sessions().filter((session) => deps.getClient(session.key) !== undefined)
    if (open.length === 0) {
        throw new Error("No MySQL session is open. Run 'MySQL Viewer: Connect to MySQL' first, then run the cell again.")
    }
    const picked = await vscode.window.showQuickPick(
        open.map((session) => ({ label: session.label, description: session.key, session })),
        { placeHolder: "MySQL connection for this SQL notebook" },
    )
    if (picked === undefined) { return undefined }
    selectedSessions.set(notebook, picked.session.key)
    deps.log(`notebook: selected ${picked.session.key}`)
    return picked.session
}

const pickSession = (notebook: vscode.NotebookDocument, deps: Deps): Promise<SessionChoice | undefined> => {
    const current = connectionPicks.get(notebook)
    if (current !== undefined) { return current }
    const pending = promptForSession(notebook, deps).finally(() => connectionPicks.delete(notebook))
    connectionPicks.set(notebook, pending)
    return pending
}

/**
 * Resolves the session for a run. A `-- database:` header always wins and is never replaced
 * silently; without one, the user picks an open session once per open notebook document.
 */
const resolveSession = async (notebook: vscode.NotebookDocument, deps: Deps): Promise<string | undefined> => {
    const { header, selected } = sessionOfNotebook(notebook)
    if (header !== undefined) {
        if (deps.getClient(header) !== undefined) { return header }
        throw new Error(`This notebook uses the connection "${header}" from its -- database: header, but that connection is not open. Connect to it in MySQL Viewer, then run the cell again.`)
    }
    if (selected !== undefined) {
        if (deps.getClient(selected) !== undefined) { return selected }
        throw new Error(`The connection selected for this notebook ("${selected}") is not open. Connect to it in MySQL Viewer, or choose another notebook connection.`)
    }
    return (await pickSession(notebook, deps))?.key
}

/** The notebook-aware session lookup used by schema completion inside cells. */
export const notebookSessionForDocument = (document: vscode.TextDocument): string | undefined => {
    if (!isNotebookCellDocument(document)) { return undefined }
    const uri = document.uri.toString()
    const notebook = vscode.workspace.notebookDocuments.find((candidate) =>
        candidate.notebookType === SQL_NOTEBOOK_TYPE
        && candidate.getCells().some((cell) => cell.document.uri.toString() === uri))
    if (notebook === undefined) { return undefined }
    return headerSessionOf(sqlOfNotebook(notebook)) ?? selectedSessions.get(notebook)
}

/**
 * Registers the plain-SQL serializer and the one-statement-per-cell controller. The controller uses
 * the same executor as the text editor; the only difference is that the result goes into the cell
 * output instead of a side panel.
 */
export const registerSqlNotebook = (context: vscode.ExtensionContext, deps: Deps) => {
    let executionOrder = 0
    const runningCells = new Set<string>()

    const serializer: vscode.NotebookSerializer = {
        deserializeNotebook(content) {
            let source: string
            try {
                source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(content)
            } catch {
                throw new Error("SQL Notebook requires a UTF-8 .sql file. Use the text editor to open the file with its original encoding.")
            }
            const utf8BOM = source.startsWith("\uFEFF")
            const data = new vscode.NotebookData(splitSqlSource(utf8BOM ? source.slice(1) : source).map((text) =>
                new vscode.NotebookCellData(vscode.NotebookCellKind.Code, text, "sql")))
            if (utf8BOM) { data.metadata = { utf8BOM } }
            return data
        },
        serializeNotebook(data) {
            if (data.cells.some((cell) => cell.kind !== vscode.NotebookCellKind.Code || cell.languageId !== "sql")) {
                throw new Error("SQL Notebook saves only SQL code cells. Convert other cells to SQL or remove them before you save.")
            }
            const prefix = data.metadata?.utf8BOM === true ? "\uFEFF" : ""
            return Buffer.from(prefix + joinSqlCells(data.cells.map((cell) => cell.value)), "utf8")
        },
    }

    const controller = vscode.notebooks.createNotebookController(SQL_NOTEBOOK_CONTROLLER, SQL_NOTEBOOK_TYPE, "MySQL SQL")
    controller.supportedLanguages = ["sql"]
    controller.supportsExecutionOrder = true

    const runCell = async (cell: vscode.NotebookCell, notebook: vscode.NotebookDocument): Promise<boolean> => {
        const cellKey = cell.document.uri.toString()
        const isClosed = () => notebook.isClosed || cell.document.isClosed
        if (isClosed()) { return false }
        if (runningCells.has(cellKey)) { return true }
        runningCells.add(cellKey)
        let execution: vscode.NotebookCellExecution | undefined
        let success = false
        try {
            execution = controller.createNotebookCellExecution(cell)
            execution.executionOrder = ++executionOrder
            execution.start(Date.now())
            await execution.replaceOutput(output(renderMessageHtml("Running…"), "Running…"))
            const text = cell.document.getText()
            const statements = splitStatements(text)
            if (statements.length === 0) {
                throw new Error("This cell has no SQL statement. Put one statement in each cell.")
            }
            if (statements.length > 1) {
                throw new Error(`This cell has ${statements.length} SQL statements. Put one statement in each cell.`)
            }
            const statement = statements[0]!
            const block = paramsBlockAt(text.split(/\r?\n/), statement.line)
            const globals = globalParamsOf(sqlOfNotebook(notebook).split(/\r?\n/))
            if (globals.errors.length > 0) { throw new Error(globals.errors.join("\n")) }
            if (isClosed() || execution.token.isCancellationRequested) { return false }
            const session = await resolveSession(notebook, deps)
            if (isClosed() || execution.token.isCancellationRequested) { return false }
            if (session === undefined) {
                await execution.replaceOutput(output(renderMessageHtml("No MySQL connection selected."), "No MySQL connection selected."))
                return false
            }
            const prepared = deps.prepare(statement.sql, block, globals.values)
            if ("error" in prepared) { throw new Error(prepared.error) }
            const outcome = await deps.execute(session, { ...prepared, source: recordingOf(statement.sql, block, globals.values) }, { progress: false })
            if (isClosed() || execution.token.isCancellationRequested) { return false }
            if (outcome.kind === "error") { throw new Error(outcome.message) }
            if (outcome.kind === "noRows") {
                await execution.replaceOutput(output(renderMessageHtml("Statement executed."), "Statement executed."))
            } else {
                await execution.replaceOutput(output(renderResultHtml(outcome.data), renderResultText(outcome.data)))
            }
            success = true
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err)
            deps.log(`notebook: ${message}`)
            if (!isClosed() && execution !== undefined && !execution.token.isCancellationRequested) {
                await execution.replaceOutput(output(renderErrorHtml(message), renderErrorText(message))).then(undefined, () => undefined)
            }
        } finally {
            if (execution !== undefined && !isClosed() && execution.token.isCancellationRequested) {
                await execution.replaceOutput(output(renderMessageHtml("Cancelled."), "Cancelled.")).then(undefined, () => undefined)
            }
            try { execution?.end(success, Date.now()) }
            catch (err) { deps.log(`notebook: could not finish the cell: ${String(err)}`) }
            finally { runningCells.delete(cellKey) }
        }
        return !isClosed() && execution?.token.isCancellationRequested !== true
    }

    controller.executeHandler = async (cells, notebook) => {
        for (const cell of cells) {
            if (cell.kind !== vscode.NotebookCellKind.Code) { continue }
            if (!(await runCell(cell, notebook))) { return }
        }
    }

    const selectConnection = async () => {
        const notebook = vscode.window.activeNotebookEditor?.notebook
        if (notebook === undefined || notebook.notebookType !== SQL_NOTEBOOK_TYPE) {
            void vscode.window.showInformationMessage("Open a .sql file as a SQL Notebook first.")
            return
        }
        const { header } = sessionOfNotebook(notebook)
        if (header !== undefined) {
            void vscode.window.showInformationMessage(`This notebook uses the connection "${header}" from its -- database: header. Remove the header to choose another connection.`)
            return
        }
        try {
            const picked = await pickSession(notebook, deps)
            if (picked !== undefined) {
                void vscode.window.showInformationMessage(`This SQL Notebook will use ${picked.label}.`)
            }
        } catch (err) {
            void vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err))
        }
    }

    context.subscriptions.push(
        vscode.workspace.registerNotebookSerializer(SQL_NOTEBOOK_TYPE, serializer, { transientOutputs: true }),
        vscode.commands.registerCommand(SELECT_NOTEBOOK_CONNECTION, selectConnection),
        controller,
        vscode.workspace.onDidCloseNotebookDocument((notebook) => { selectedSessions.delete(notebook) }),
    )

    return { controller, serializer, selectConnection, runCell }
}
