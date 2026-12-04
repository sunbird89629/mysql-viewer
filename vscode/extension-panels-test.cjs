/**
 * Host-side panel ownership: connect selects the Explorer without opening a page, History, a
 * structure page and the schema diagram own separate editor tabs, and the webview bridge still
 * serves history, schema and diagram metadata.
 *
 * The extension bundle is built with esbuild (the same way `build-extension.cjs` does) and the
 * `vscode` and `mysql2/promise` modules are replaced with small fakes, so no VS Code or database is
 * needed. Run with `node extension-panels-test.cjs`.
 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('module')
const esbuild = require('esbuild')
const { Packr, Unpackr } = require('msgpackr')

const packr = new Packr({ useRecords: false, preserveNumericTypes: true })
const unpackr = new Unpackr({ largeBigIntToFloat: false, int64AsNumber: false, mapsAsObjects: true, useRecords: true, preserveNumericTypes: true })

const disposable = { dispose() { } }
const URI = { joinPath: (base, ...parts) => ({ base, parts }), from: value => value, file: fsPath => ({ fsPath, scheme: 'file' }) }

const commands = new Map()
const commandCalls = []
const warnings = []
const panels = []
const explorerPosts = []
let explorerProvider
let explorerReceive
let quickPick
let readFile

class EventEmitter {
    #listeners = new Set()
    get event() { return listener => { this.#listeners.add(listener); return { dispose: () => this.#listeners.delete(listener) } } }
    fire(value) { for (const listener of this.#listeners) { listener(value) } }
    dispose() { this.#listeners.clear() }
}

const vscode = {
    EventEmitter,
    ViewColumn: { Active: -1, Beside: -2, One: 1 },
    Uri: URI,
    Range: class { },
    CompletionItem: class { },
    CompletionItemKind: { Field: 1, Class: 2, Function: 3, Keyword: 4 },
    NotebookCellKind: { Code: 1, Markup: 2 },
    NotebookData: class { constructor(cells) { this.cells = cells } },
    NotebookCellData: class { constructor(kind, value, languageId) { this.kind = kind; this.value = value; this.languageId = languageId } },
    NotebookCellOutput: class { constructor(items) { this.items = items } },
    NotebookCellOutputItem: { text: (value, mime) => ({ value, mime }) },
    Disposable: class { constructor(fn) { this.fn = fn } dispose() { this.fn?.() } },
    window: {
        activeTextEditor: undefined,
        activeNotebookEditor: undefined,
        createOutputChannel: () => ({ appendLine() { }, dispose() { } }),
        showErrorMessage: async (...args) => { warnings.push(['error', ...args]); return undefined },
        showInformationMessage: async (...args) => { warnings.push(['info', ...args]); return undefined },
        showWarningMessage: async (...args) => { warnings.push(['warning', ...args]); return undefined },
        showQuickPick: async () => quickPick,
        showSaveDialog: async () => undefined,
        showOpenDialog: async () => undefined,
        showTextDocument: async () => undefined,
        registerWebviewViewProvider: (id, provider) => { explorerProvider = provider; return disposable },
        createWebviewPanel(type, title, column, options) {
            const listeners = []
            let disposeListener, visibilityListener
            const messages = []
            const panel = {
                type, title, column, options, messages, reveals: 0, disposed: false, visible: true,
                webview: {
                    cspSource: 'vscode-webview:',
                    html: '',
                    options: undefined,
                    asWebviewUri: uri => uri,
                    postMessage: async message => { messages.push(message); return true },
                    onDidReceiveMessage: fn => { listeners.push(fn); return disposable },
                },
                onDidDispose(fn) { disposeListener = fn; return disposable },
                onDidChangeViewState(fn) { visibilityListener = fn; return disposable },
                setVisible(visible) { panel.visible = visible; visibilityListener?.({ webviewPanel: panel }) },
                reveal() { panel.reveals++ },
                dispose() {
                    if (panel.disposed) { return }
                    panel.disposed = true
                    disposeListener?.()
                },
                receive: request => listeners[0](request),
            }
            panels.push(panel)
            return panel
        },
    },
    workspace: {
        workspaceFolders: [],
        textDocuments: [],
        notebookDocuments: [],
        getConfiguration: () => ({ get: key => key === 'mysqlConnections' ? connections : undefined }),
        onDidChangeConfiguration: () => disposable,
        onDidCloseTextDocument: () => disposable,
        onDidCloseNotebookDocument: () => disposable,
        registerTextDocumentContentProvider: () => disposable,
        registerNotebookSerializer: () => disposable,
        openTextDocument: async () => ({}),
        fs: { readFile: (...args) => readFile(...args) },
    },
    languages: {
        registerCodeLensProvider: () => disposable,
        registerCompletionItemProvider: () => disposable,
    },
    notebooks: {
        createNotebookController: () => ({ dispose() { }, createNotebookCellExecution: () => ({}) }),
    },
    commands: {
        registerCommand: (id, run) => { commands.set(id, run); return disposable },
        executeCommand: async (id, ...args) => { commandCalls.push([id, ...args]); return commands.get(id)?.(...args) },
    },
    env: { clipboard: { writeText: async () => { } } },
}

const connections = []
const created = []
const createConnection = async options => {
    created.push(options)
    const tables = [
        { name: 'users', type: 'BASE TABLE' },
        { name: 'orders', type: 'BASE TABLE' },
        { name: 'user_view', type: 'VIEW' },
    ]
    const rows = sql => {
        // The diagram column read joins TABLES, so test COLUMNS before the table-list branch.
        if (sql.includes('information_schema.COLUMNS')) { return [{ table_name: 'users', name: 'id', type: 'int', nullable: 'NO', dflt_value: null, column_key: 'PRI', extra: '' }] }
        if (sql.includes('information_schema.STATISTICS')) { return [] }
        if (sql.includes('information_schema.TABLES')) {
            return sql.includes("TABLE_TYPE = 'BASE TABLE'") ? tables.filter(table => table.type === 'BASE TABLE') : tables
        }
        if (sql.includes('information_schema.KEY_COLUMN_USAGE')) { return [] }
        return []
    }
    return {
        query: async (sql) => [rows(sql), [{ name: 'name' }, { name: 'type' }]],
        end: async () => { },
    }
}

const built = path.join(__dirname, '.tmp', 'extension-panels.cjs')
fs.mkdirSync(path.dirname(built), { recursive: true })
esbuild.buildSync({
    entryPoints: [path.join(__dirname, 'extension.ts')],
    outfile: built,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'esnext',
    external: ['vscode', 'mysql2/promise'],
    logLevel: 'silent',
})

const load = Module._load
Module._load = function (request, ...rest) {
    if (request === 'vscode') { return vscode }
    if (request === 'mysql2/promise') { return { createConnection } }
    return load.call(this, request, ...rest)
}
const { activate } = require(built)
Module._load = load

const workspaceState = new Map()
const context = {
    subscriptions: [],
    extensionUri: { path: '/extension' },
    workspaceState: {
        get: key => workspaceState.get(key),
        update: async (key, value) => { workspaceState.set(key, value) },
        keys: () => [...workspaceState.keys()],
    },
}

const livePanels = kind => panels.filter(panel => !panel.disposed && (kind === undefined || panel.title.includes(kind)))
const lastExplorerReply = id => explorerPosts.filter(message => message.type === 'reply' && message.id === id).at(-1)
const explorerRequest = request => explorerReceive(request)
const panelRequest = async (panel, requestId, url, payload) => {
    await panel.receive({ requestId, path: url, body: packr.pack(payload ?? null) })
    // Some handlers answer after a workspace-state write; wait for their reply instead of assuming
    // that the message listener has finished when it returns.
    for (let attempt = 0; attempt < 50; attempt++) {
        const message = panel.messages.find(m => m.type === 'sqlite3-editor-server' && m.requestId === requestId)
        if (message !== undefined) {
            return message.err !== undefined ? { error: message.err } : { data: unpackr.unpack(message.body) }
        }
        await new Promise(resolve => setTimeout(resolve, 1))
    }
    return undefined
}
const panelMessages = (panel, type) => panel.messages.filter(m => m.type === type)

async function run() {
    connections.push({ id: 'local', host: 'db.local', database: 'app', name: 'Local demo' })
    activate(context)

    readFile = async () => Buffer.from('<html><head></head><body></body></html>')
    const view = {
        visible: true,
        webview: {
            cspSource: 'vscode-webview:',
            options: undefined,
            asWebviewUri: uri => uri,
            postMessage: async message => { explorerPosts.push(message); return true },
            onDidReceiveMessage: fn => { explorerReceive = fn; return disposable },
        },
        onDidChangeVisibility: () => disposable,
        onDidDispose: () => disposable,
    }
    await explorerProvider.resolveWebviewView(view)
    await explorerRequest({ id: 1, action: 'ready' })
    assert.deepEqual(explorerPosts.filter(message => message.type === 'connections').at(-1).items, [{ key: 'local/app', label: 'Local demo', database: 'app', connected: false, generation: 0 }])

    // 1. Connect reveals/selects the Explorer and opens no page.
    quickPick = { label: 'Local demo', config: connections[0] }
    await commands.get('sqlite3-editor.connectMySql')()
    assert.equal(panels.length, 0, 'connect must not open a History tab')
    assert.deepEqual(warnings, [])
    assert.equal(created.length, 1)
    assert.equal(created[0].database, 'app')
    assert.ok(commandCalls.some(([id]) => id === 'sqlite3-editor.databaseExplorer.focus'), 'connect must reveal the sidebar')
    const connected = explorerPosts.filter(message => message.type === 'connections').at(-1)
    const entry = connected.items.find(item => item.key === 'local/app')
    assert.equal(entry.connected, true)
    assert.equal(connected.selectKey, 'local/app', 'connect must select the connected session')
    let generation = entry.generation

    // The sidebar's SQL Editor opens a text document, not another webview panel.
    await explorerRequest({ id: 22, action: 'openSqlEditor', key: 'local/app', generation })
    assert.equal(lastExplorerReply(22).error, undefined)
    assert.equal(panels.length, 0)

    // 2. History is a standalone tab and answers the shared bridge.
    await explorerRequest({ id: 2, action: 'openHistory', key: 'local/app', generation })
    assert.equal(lastExplorerReply(2).error, undefined)
    assert.equal(livePanels().length, 1)
    const history = livePanels()[0]
    assert.match(history.title, /^Query History · /)
    const session = await panelRequest(history, 10, '/session')
    assert.deepEqual(session.data, { database: 'app', tab: 'history', connectionLabel: 'Local demo' })
    await panelRequest(history, 11, '/viewerReady')
    assert.deepEqual(panelMessages(history, 'sqlite3-editor-viewer-tab').at(-1), { type: 'sqlite3-editor-viewer-tab', tab: 'history' })

    // 3. A structure page is a second tab; History stays open and untouched.
    await explorerRequest({ id: 3, action: 'open', key: 'local/app', generation, table: 'users' })
    assert.equal(lastExplorerReply(3).error, undefined)
    assert.equal(livePanels().length, 2)
    const schema = livePanels('Schema')[0]
    assert.match(schema.title, /^users · Schema · /)
    assert.equal((await panelRequest(schema, 12, '/session')).data.tableName, 'users')
    assert.equal((await panelRequest(schema, 13, '/session')).data.tab, 'schema')
    await panelRequest(schema, 14, '/viewerReady')
    assert.deepEqual(panelMessages(schema, 'sqlite3-editor-viewer-tab').at(-1), { type: 'sqlite3-editor-viewer-tab', tab: 'schema', tableName: 'users', canDiagram: true })

    // 4. Reopening History reveals the same tab; the Schema tab is preserved.
    const schemaReveals = schema.reveals
    const historyReveals = history.reveals
    await explorerRequest({ id: 4, action: 'openHistory', key: 'local/app', generation })
    assert.equal(livePanels().length, 2)
    assert.equal(history.reveals, historyReveals + 1)
    assert.equal(schema.reveals, schemaReveals)
    assert.equal(livePanels('Schema')[0], schema)

    // 5. Another object reuses the one structure tab and moves its target.
    await explorerRequest({ id: 5, action: 'open', key: 'local/app', generation, table: 'orders' })
    assert.equal(livePanels().length, 2)
    assert.match(schema.title, /^orders · Schema · /)
    assert.equal((await panelRequest(schema, 15, '/session')).data.tableName, 'orders')
    assert.deepEqual(panelMessages(schema, 'sqlite3-editor-viewer-tab').at(-1), { type: 'sqlite3-editor-viewer-tab', tab: 'schema', tableName: 'orders', canDiagram: true })

    // 6. The Schema Diagram is its own route per session. It starts on the overview and reuses its tab.
    await explorerRequest({ id: 30, action: 'openDiagram', key: 'local/app', generation })
    assert.equal(lastExplorerReply(30).error, undefined)
    assert.equal(livePanels().length, 3)
    const diagram = livePanels('Schema Diagram')[0]
    assert.match(diagram.title, /^Schema Diagram · /)
    assert.deepEqual((await panelRequest(diagram, 31, '/session')).data,
        { database: 'app', tab: 'diagram', connectionLabel: 'Local demo' })
    await panelRequest(diagram, 32, '/viewerReady')
    assert.deepEqual(panelMessages(diagram, 'sqlite3-editor-viewer-tab').at(-1),
        { type: 'sqlite3-editor-viewer-tab', tab: 'diagram' })
    assert.deepEqual((await panelRequest(diagram, 33, '/diagram')).data, {
        tables: [
            { name: 'users', columns: [{ name: 'id', type: 'int', nullable: false, default: null, primaryKey: true, autoIncrement: false }] },
            { name: 'orders', columns: [] },
        ],
        foreignKeys: [],
    })

    // 7. Opening the diagram again reveals the same tab; a table target focuses it.
    const diagramReveals = diagram.reveals
    await explorerRequest({ id: 34, action: 'openDiagram', key: 'local/app', generation })
    assert.equal(livePanels().length, 3)
    assert.equal(diagram.reveals, diagramReveals + 1)
    assert.equal(livePanels('Schema Diagram')[0], diagram)
    await explorerRequest({ id: 35, action: 'openDiagram', key: 'local/app', generation, table: 'users' })
    assert.deepEqual(panelMessages(diagram, 'sqlite3-editor-diagram').at(-1),
        { type: 'sqlite3-editor-diagram', focusTable: 'users' })

    // 8. Show in Diagram from a structure page reveals the same tab; a view cannot offer it.
    await explorerRequest({ id: 36, action: 'open', key: 'local/app', generation, table: 'users' })
    assert.equal(livePanels('Schema')[0], schema)
    assert.equal((await panelRequest(schema, 37, '/session')).data.canDiagram, true)
    assert.equal((await panelRequest(schema, 38, '/openDiagram', { table: 'users' })).error, undefined)
    assert.equal(diagram.reveals, diagramReveals + 3)
    await explorerRequest({ id: 39, action: 'open', key: 'local/app', generation, table: 'user_view' })
    assert.match(schema.title, /^user_view · Schema · /)
    assert.equal((await panelRequest(schema, 40, '/session')).data.canDiagram, false)
    assert.match((await panelRequest(schema, 41, '/openDiagram', { table: 'user_view' })).error, /Invalid diagram request/)

    // 9. Open Schema from the diagram reuses the session's one structure tab.
    assert.match((await panelRequest(history, 46, '/diagram')).error, /Invalid diagram request/)
    assert.match((await panelRequest(diagram, 47, '/openSchema', { table: 'no_such_table' })).error, /Unknown table/)
    assert.equal((await panelRequest(diagram, 42, '/openSchema', { table: 'orders' })).error, undefined)
    assert.match(schema.title, /^orders · Schema · /)
    assert.equal(livePanels('Schema')[0], schema)

    // 10. A graph refresh is a new catalog generation; Explorer Refresh also reloads the open diagram.
    const beforeGraphRefresh = explorerPosts.filter(message => message.type === 'connections').at(-1).items[0].generation
    assert.deepEqual((await panelRequest(diagram, 43, '/refreshDiagram')).data.tables.map(table => table.name), ['users', 'orders'])
    generation = explorerPosts.filter(message => message.type === 'connections').at(-1).items[0].generation
    assert.ok(generation > beforeGraphRefresh)
    await explorerRequest({ id: 44, action: 'refresh', key: 'local/app', generation })
    generation = explorerPosts.filter(message => message.type === 'connections').at(-1).items[0].generation
    assert.ok(generation > beforeGraphRefresh)
    assert.deepEqual(panelMessages(diagram, 'sqlite3-editor-diagram-refresh').at(-1), { type: 'sqlite3-editor-diagram-refresh' })

    // 11. The Explorer button opens the overview, even after a focused launch.
    await explorerRequest({ id: 45, action: 'openDiagram', key: 'local/app', generation })
    assert.deepEqual(panelMessages(diagram, 'sqlite3-editor-diagram').at(-1), { type: 'sqlite3-editor-diagram' })

    // 12. The removed Custom query cannot record history from a webview; the host still can.
    const record = await panelRequest(history, 16, '/mutateQueryHistory', {
        action: 'record',
        entry: { sql: 'SELECT 1', database: 'app', executedAt: 1, durationMs: 1, rows: 1, truncated: false },
    })
    assert.match(record.error, /Invalid history action/)
    assert.equal(workspaceState.get('queryHistory:local/app'), undefined)
    const clear = await panelRequest(history, 17, '/mutateQueryHistory', { action: 'clear' })
    assert.equal(clear.error, undefined)
    assert.deepEqual(workspaceState.get('queryHistory:local/app'), [])
    const saved = { sql: 'SELECT 2', database: 'app', executedAt: 2, durationMs: 1, rows: 1, truncated: false }
    history.setVisible(false)
    await context.workspaceState.update('queryHistory:local/app', [saved])
    history.setVisible(true)
    await Promise.resolve()
    assert.deepEqual(panelMessages(history, 'sqlite3-editor-query-history').at(-1).entries, [saved])

    // 7. Endpoints of the removed in-panel editor are gone, not forwarded to MySQL.
    for (const [id, url] of [[18, '/setState'], [19, '/saveQueryFile'], [20, '/openQueryFile'], [21, '/openRowInEditor']]) {
        const response = await panelRequest(history, id, url, {})
        assert.match(response.error, /Unknown request/, `${url} must be rejected`)
    }

    // 8. Two quick opens share one tab even while the HTML is still being read. Closing the
    // History tab first makes both clicks race on creating it.
    history.dispose()
    let release
    readFile = () => new Promise(resolve => { release = () => resolve(Buffer.from('<html><head></head><body></body></html>')) })
    const opened = explorerRequest({ id: 6, action: 'openHistory', key: 'local/app', generation })
    const duplicate = explorerRequest({ id: 7, action: 'openHistory', key: 'local/app', generation })
    await new Promise(resolve => setTimeout(resolve, 0))
    readFile = async () => Buffer.from('<html><head></head><body></body></html>')
    release()
    await Promise.all([opened, duplicate])
    assert.equal(livePanels('Query History').length, 1)
    assert.equal(livePanels().length, 3)
    const reopenedHistory = livePanels('Query History')[0]

    // 13. Disconnect closes every view and the session, not just one route.
    await explorerRequest({ id: 8, action: 'disconnect', key: 'local/app', generation })
    assert.equal(livePanels().length, 0)
    assert.ok(reopenedHistory.disposed && schema.disposed && diagram.disposed)
    const disconnected = explorerPosts.filter(message => message.type === 'connections').at(-1)
    assert.equal(disconnected.items.find(item => item.key === 'local/app').connected, false)

    // 14. A panel disposed while its HTML is being read does not come back.
    quickPick = { label: 'Local demo', config: connections[0] }
    await commands.get('sqlite3-editor.connectMySql')()
    const generation2 = explorerPosts.filter(message => message.type === 'connections').at(-1).items[0].generation
    readFile = () => new Promise(resolve => { release = () => resolve(Buffer.from('<html><head></head><body></body></html>')) })
    const pending = explorerRequest({ id: 9, action: 'openHistory', key: 'local/app', generation: generation2 })
    const pendingDuplicate = explorerRequest({ id: 11, action: 'openHistory', key: 'local/app', generation: generation2 })
    await explorerRequest({ id: 10, action: 'disconnect', key: 'local/app', generation: generation2 })
    const releasePrevious = release
    readFile = async () => Buffer.from('<html><head></head><body></body></html>')
    await commands.get('sqlite3-editor.connectMySql')()
    const generation3 = explorerPosts.filter(message => message.type === 'connections').at(-1).items[0].generation
    await explorerRequest({ id: 12, action: 'openHistory', key: 'local/app', generation: generation3 })
    releasePrevious()
    await Promise.all([pending, pendingDuplicate])
    assert.equal(livePanels('Query History').length, 1)
    await explorerRequest({ id: 13, action: 'disconnect', key: 'local/app', generation: generation3 })
    assert.equal(livePanels().length, 0)

    console.log('extension-panels: all assertions passed')
}

run().catch(err => { console.error(err); process.exitCode = 1 })
