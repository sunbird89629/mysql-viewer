// Run with `npm test` in vscode/ (after build-extension.cjs): drives the notebook serializer and
// controller through a stubbed VS Code API. It uses the same query editor engine as the text
// editor, so a notebook run and a text-editor run are compared on the same fake connection.
const assert = require('assert')
const Module = require('module')

let serializer = undefined
let serializerOptions = undefined
let controllers = []
let executions = []
let panels = []
let posted = []
let registered = new Map()
let quickPickCalls = []
let quickPickResult = undefined
let errors = []
let informations = []
let history = []
const calls = []
let waitForQuery

const disposable = () => ({ dispose() {} })

class NotebookCellOutputItem {
    constructor(data, mime) { this.data = data; this.mime = mime }
    static text(value, mime = 'text/plain') { return new NotebookCellOutputItem(Buffer.from(value, 'utf8'), mime) }
    static json(value, mime = 'application/json') { return new NotebookCellOutputItem(Buffer.from(JSON.stringify(value), 'utf8'), mime) }
}
class NotebookCellOutput {
    constructor(items, metadata) { this.items = items; this.metadata = metadata }
}
class NotebookCellData {
    constructor(kind, value, languageId) { this.kind = kind; this.value = value; this.languageId = languageId }
}
class NotebookData {
    constructor(cells) { this.cells = cells }
}

const vscode = {
    EventEmitter: class { constructor() { this.event = () => disposable() } fire() {} dispose() {} },
    Disposable: class { dispose() {} },
    Uri: {
        joinPath: (_base, ...parts) => ({ fsPath: parts.join('/'), toString: () => parts.join('/') }),
        from: (parts) => ({ ...parts, toString: () => parts.scheme + ':' + parts.path }),
        file: (fsPath) => ({ scheme: 'file', fsPath, toString: () => 'file://' + fsPath }),
    },
    Range: class { constructor(...args) { this.args = args } },
    CodeLens: class { constructor(range, command) { this.range = range; this.command = command } },
    ViewColumn: { Beside: 2 },
    ProgressLocation: { Notification: 15 },
    CompletionList: class { constructor(items) { this.items = items } },
    CompletionItem: class { constructor(label, kind) { this.label = label; this.kind = kind } },
    CompletionItemKind: { Field: 1, Class: 2, Function: 3, Keyword: 4 },
    NotebookCellKind: { Markup: 1, Code: 2 },
    NotebookCellOutputItem,
    NotebookCellOutput,
    NotebookCellData,
    NotebookData,
    NotebookControllerAffinity: { Default: 1, Preferred: 2 },
    notebooks: {
        createNotebookController: (id, notebookType, label) => {
            const controller = {
                id, notebookType, label, supportedLanguages: undefined, supportsExecutionOrder: false,
                executeHandler: undefined,
                createNotebookCellExecution: (cell) => {
                    const execution = {
                        cell, executionOrder: undefined, outputs: [], token: { isCancellationRequested: false },
                        start() {},
                        end(success, endTime) { this.success = success; this.endTime = endTime },
                        async replaceOutput(out) { this.outputs = Array.isArray(out) ? out : [out] },
                        async clearOutput() { this.outputs = [] },
                    }
                    executions.push(execution)
                    return execution
                },
                updateNotebookAffinity() {},
                dispose() {},
            }
            controllers.push(controller)
            return controller
        },
    },
    window: {
        createWebviewPanel: (viewType, title, column, options) => {
            const panel = {
                viewType, title, column, options, disposed: false,
                webview: {
                    html: '',
                    cspSource: 'vscode-webview://unit-test',
                    postMessage: (message) => { posted.push(message); return Promise.resolve(true) },
                    onDidReceiveMessage: () => disposable(),
                    asWebviewUri: (uri) => uri,
                },
                onDidDispose: () => disposable(),
                reveal() {},
                dispose() { this.disposed = true },
            }
            panels.push(panel)
            return panel
        },
        showErrorMessage: (message) => { errors.push(message); return Promise.resolve(undefined) },
        showWarningMessage: () => Promise.resolve(undefined),
        showInformationMessage: (message) => { informations.push(message); return Promise.resolve(undefined) },
        showQuickPick: (items, options) => {
            quickPickCalls.push({ items, options })
            return Promise.resolve(quickPickResult)
        },
        createOutputChannel: () => ({ appendLine: () => {}, append: () => {}, dispose: () => {} }),
        showTextDocument: async () => ({}),
        withProgress: async (_options, task) => task(),
        activeTextEditor: undefined,
        activeNotebookEditor: undefined,
    },
    commands: { registerCommand: (id, handler) => { registered.set(id, handler); return disposable() } },
    languages: {
        registerCodeLensProvider: (_selector, provider) => { vscode.lensProvider = provider; return disposable() },
        registerCompletionItemProvider: () => disposable(),
    },
    workspace: {
        fs: { readFile: async () => Buffer.from('<html><script src="/assets/results.js"></script></html>') },
        openTextDocument: async (document) => document,
        onDidCloseTextDocument: () => disposable(),
        onDidCloseNotebookDocument: () => disposable(),
        notebookDocuments: [],
        textDocuments: [],
        workspaceFolders: [],
        getConfiguration: () => ({ get: () => undefined }),
        registerNotebookSerializer: (_type, value, options) => {
            serializer = value
            serializerOptions = options
            return disposable()
        },
    },
}
const originalLoad = Module._load
Module._load = function (request, ...args) { return request === 'vscode' ? vscode : originalLoad.call(this, request, ...args) }

const { registerQueryEditor } = require('./extension.js')
const { registerSqlNotebook, SQL_NOTEBOOK_TYPE } = require('./.tmp/sql-notebook.cjs')

const context = {
    subscriptions: [],
    workspaceState: { keys: () => [], get: () => undefined, update: async () => {} },
    extensionUri: { path: '/ext', scheme: 'file' },
}

const client = {
    query: async (sql, params) => {
        calls.push({ sql, params })
        if (sql.includes('fail')) { throw new Error('boom <b>') }
        if (sql.includes('slow')) { await waitForQuery() }
        if (sql.includes('no_limit')) {
            return { columns: ['id'], records: Array.from({ length: 501 }, (_, id) => ({ id })), limited: true }
        }
        return {
            columns: ['id', 'name'],
            records: [{ id: 1, name: 'a<script>' }, { id: 2, name: 'b' }],
        }
    },
    request() {}, close: async () => {}, label: 'test',
}

const queryEditor = registerQueryEditor(context, {
    openSnapshot: () => {},
    onExecuted: (session, entry) => history.push({ session, ...entry }),
})
queryEditor.addConnection('local/evaluation', client)
const notebookApi = registerSqlNotebook(context, {
    getClient: (session) => queryEditor.getClient(session),
    sessions: () => [{ key: 'local/evaluation', label: 'Local · evaluation' }],
    execute: (session, plan, options) => queryEditor.execute(session, plan, options),
    prepare: (source, block, globals) => queryEditor.prepare(source, block, globals),
    log: queryEditor.log,
})

const token = { isCancellationRequested: false, onCancellationRequested: () => disposable() }
const makeNotebook = (texts) => {
    const notebook = {
        notebookType: SQL_NOTEBOOK_TYPE,
        uri: { scheme: 'file', toString: () => 'file:///query.sql' },
        getCells: () => cells,
    }
    const cells = texts.map((text, index) => ({
        index,
        kind: vscode.NotebookCellKind.Code,
        notebook,
        outputs: [],
        document: {
            getText: () => text,
            uri: { scheme: 'vscode-notebook-cell', toString: () => `vscode-notebook-cell://${index}` },
        },
    }))
    return { notebook, cells }
}
const htmlOf = (execution) => {
    const output = execution.outputs[0]
    const item = output.items.find((candidate) => candidate.mime === 'text/html')
    return item === undefined ? '' : Buffer.from(item.data).toString('utf8')
}
const textOf = (execution) => {
    const output = execution.outputs[0]
    const item = output.items.find((candidate) => candidate.mime === 'text/plain')
    return item === undefined ? '' : Buffer.from(item.data).toString('utf8')
}
const run = async (cells, notebook) => {
    await notebookApi.controller.executeHandler(cells, notebook, notebookApi.controller)
}

;(async () => {
    assert.ok(notebookApi.controller, 'the notebook controller is registered')
    assert.ok(serializer, 'the notebook serializer is registered')
    assert.strictEqual(notebookApi.controller.supportedLanguages[0], 'sql')
    assert.strictEqual(notebookApi.controller.supportsExecutionOrder, true)
    assert.deepStrictEqual(serializerOptions, { transientOutputs: true }, 'outputs are never saved')

    // Plain SQL round trip through the serializer.
    {
        const source = '-- database: local/evaluation\n-- global params: id = 7\n\nSELECT * FROM turn_events WHERE id = :id;\n\nSELECT 1;'
        const data = await serializer.deserializeNotebook(Buffer.from(source), token)
        assert.strictEqual(data.cells.length, 2, 'one cell per statement')
        assert.ok(data.cells.every((cell) => cell.languageId === 'sql'))
        assert.strictEqual(Buffer.from(await serializer.serializeNotebook(data, token)).toString('utf8'), source)

        const withBOM = Buffer.from('\uFEFF' + source)
        const withMetadata = serializer.deserializeNotebook(withBOM, token)
        assert.strictEqual(withMetadata.cells[0].value[0], '-')
        assert.deepStrictEqual(serializer.serializeNotebook(withMetadata, token), withBOM)
        assert.throws(() => serializer.deserializeNotebook(Buffer.from([0xff]), token), /requires a UTF-8 .sql file/)
        data.cells.push(new NotebookCellData(vscode.NotebookCellKind.Markup, '# Notes', 'markdown'))
        assert.throws(() => serializer.serializeNotebook(data, token), /saves only SQL code cells/)
    }

    // Notebook run: header resolves the session, local params bind, the result is a cell output.
    {
        const source = '-- database: local/evaluation\n-- global params: id = 7\n\nSELECT * FROM turn_events WHERE id = :id;'
        const data = await serializer.deserializeNotebook(Buffer.from(source), token)
        const { notebook, cells } = makeNotebook(data.cells.map((cell) => cell.value))
        await run([cells[0]], notebook)
        assert.strictEqual(quickPickCalls.length, 0, 'a header needs no connection prompt')
        assert.deepStrictEqual(calls[0], { sql: 'SELECT * FROM turn_events WHERE id = ?', params: [7] })
        assert.strictEqual(executions.length, 1)
        assert.strictEqual(executions[0].success, true)
        assert.strictEqual(executions[0].executionOrder, 1)
        const html = htmlOf(executions[0])
        assert.match(html, /2 rows/)
        assert.match(html, /id/)
        assert.match(html, /&lt;script&gt;/, 'values are escaped, never inserted as markup')
        assert.match(textOf(executions[0]), /1\ta<script>/)
        assert.strictEqual(panels.length, 0, 'a notebook run does not open the results panel')
        assert.strictEqual(history.length, 1)
        assert.strictEqual(history[0].sql, '-- global params: id = 7\nSELECT * FROM turn_events WHERE id = :id')

        // The same statement through the existing text-editor path uses one engine and one result shape.
        const runStatement = registered.get('sqlite3-editor.runStatement')
        await runStatement('local/evaluation', 'SELECT * FROM turn_events WHERE id = :id', null, JSON.stringify([['id', 7]]))
        assert.deepStrictEqual(calls[1], calls[0], 'the notebook and the text editor send the same SQL and params')
        assert.strictEqual(panels.length, 1, 'only the text-editor path opens the results panel')
        const payload = posted.find((message) => message.type === 'sqlite3-editor-results' && message.tabs.some((tab) => tab.rows.length > 0))
        assert.deepStrictEqual(payload.tabs[0].rows, [['1', 'a<script>'], ['2', 'b']])
        assert.match(html, /a&lt;script&gt;/)
        assert.strictEqual(history.length, 2)
        assert.strictEqual(history[1].sql, history[0].sql, 'history records the same self-contained statement')
    }

    // A capped run says so, like the results panel does.
    {
        const { notebook, cells } = makeNotebook(['-- database: local/evaluation\nSELECT * FROM t_no_limit;'])
        const before = calls.length
        await run([cells[0]], notebook)
        assert.strictEqual(calls.length, before + 1)
        const html = htmlOf(executions[executions.length - 1])
        assert.match(html, /No LIMIT in the statement; showing the first 500 rows\./)
        assert.doesNotMatch(html, /501 rows/)
    }

    // No header: the user explicitly picks an open session, and the choice lasts for this notebook only.
    {
        quickPickResult = {
            label: 'Local · evaluation', description: 'local/evaluation',
            session: { key: 'local/evaluation', label: 'Local · evaluation' },
        }
        const { notebook, cells } = makeNotebook(['SELECT * FROM turn_events;', 'SELECT 1;'])
        await run([cells[0], cells[1]], notebook)
        assert.strictEqual(quickPickCalls.length, 1, 'one explicit choice for the whole open notebook')
        assert.strictEqual(calls[calls.length - 2].sql.replace(/\nLIMIT \d+$/, ''), 'SELECT * FROM turn_events')
        assert.strictEqual(errors.length, 0)
    }

    // Cancelled selection stops a multi-cell run after the first prompt.
    {
        quickPickResult = undefined
        const before = { calls: calls.length, picks: quickPickCalls.length }
        const { notebook, cells } = makeNotebook(['SELECT 1;', 'SELECT 2;'])
        await run(cells, notebook)
        assert.strictEqual(calls.length, before.calls)
        assert.strictEqual(quickPickCalls.length, before.picks + 1)
        assert.match(textOf(executions.at(-1)), /No MySQL connection selected/)
    }

    // Duplicate execution does not hit MySQL twice. Cancellation stops the remaining cells.
    {
        const { notebook, cells } = makeNotebook(['-- database: local/evaluation\nSELECT 1 AS slow;', 'SELECT 2;'])
        let release
        const reachedQuery = new Promise((resolve) => {
            waitForQuery = () => new Promise((resume) => { release = resume; resolve() })
        })
        const before = calls.length
        const pending = run(cells, notebook)
        await reachedQuery
        await run([cells[0]], notebook)
        executions.at(-1).token.isCancellationRequested = true
        release()
        await pending
        assert.strictEqual(calls.length, before + 1)
        assert.match(textOf(executions.at(-1)), /Cancelled/)
    }

    // A header that names an offline connection is reported instead of guessing another session.
    {
        const { notebook, cells } = makeNotebook(['-- database: offline/db\nSELECT 1;'])
        const before = calls.length
        await run([cells[0]], notebook)
        assert.strictEqual(calls.length, before, 'nothing runs against the wrong connection')
        assert.match(textOf(executions[executions.length - 1]), /offline\/db/)
        assert.match(textOf(executions[executions.length - 1]), /not open/)
        assert.strictEqual(executions[executions.length - 1].success, false)
    }

    // A cell with two statements is refused before it reaches the read-only client.
    {
        const { notebook, cells } = makeNotebook(['-- database: local/evaluation\nSELECT 1; SELECT 2;'])
        const before = calls.length
        await run([cells[0]], notebook)
        assert.strictEqual(calls.length, before)
        assert.match(textOf(executions[executions.length - 1]), /2 SQL statements/)
        assert.strictEqual(executions[executions.length - 1].success, false)
    }

    // A cell with only comments has nothing to run.
    {
        const { notebook, cells } = makeNotebook(['-- database: local/evaluation\n-- only a note'])
        const before = calls.length
        await run([cells[0]], notebook)
        assert.strictEqual(calls.length, before)
        assert.match(textOf(executions[executions.length - 1]), /no SQL statement/)
    }

    // A server error becomes the cell's error output, not a second results panel.
    {
        const { notebook, cells } = makeNotebook(['-- database: local/evaluation\nSELECT * FROM fail;'])
        await run([cells[0]], notebook)
        assert.match(textOf(executions[executions.length - 1]), /SQL query failed: boom <b>/)
        assert.match(htmlOf(executions[executions.length - 1]), /boom &lt;b&gt;/)
        assert.strictEqual(executions[executions.length - 1].success, false)
        assert.strictEqual(panels.length, 1, 'the notebook never created another panel')
    }

    // Selecting a connection in a notebook with a header explains that the header wins.
    {
        const { notebook } = makeNotebook(['-- database: local/evaluation\nSELECT 1;'])
        vscode.window.activeNotebookEditor = { notebook }
        const pick = registered.get('sqlite3-editor.selectNotebookConnection')
        assert.ok(pick, 'the connection command is registered')
        await pick()
        assert.match(informations[informations.length - 1], /-- database: header/)
        vscode.window.activeNotebookEditor = undefined
    }

    console.log('sql-notebook: all assertions passed')
    process.exit(0)
})().catch((err) => { console.error('FAILED:', err); process.exit(1) })
