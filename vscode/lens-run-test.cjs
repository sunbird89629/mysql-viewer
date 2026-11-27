// Run with `npm test` in vscode/ (after build-extension.cjs): drives the built extension through
// the Run link with a stubbed vscode API, so a silent path in that chain fails the suite.
const assert = require('assert')
const Module = require('module')

let lensProvider = undefined
let panels = []
let posted = []
let registered = new Map()
let warned = []
let errors = []
let logs = []
const openedDocuments = []
const history = []
const executed = []

const disposable = () => ({ dispose() {} })
const vscode = {
    EventEmitter: class { constructor() { this.event = () => disposable() } fire() {} dispose() {} },
    Disposable: class { dispose() {} },
    Uri: { joinPath: (_base, ...parts) => ({ fsPath: parts.join('/'), toString: () => parts.join('/') }), from: (parts) => ({ ...parts, toString: () => parts.scheme + ':' + parts.path }) },
    Range: class { constructor(...args) { this.args = args } },
    CodeLens: class { constructor(range, command) { this.range = range; this.command = command } },
    ViewColumn: { Beside: 2 },
    ProgressLocation: { Notification: 15 },
    CompletionList: class { constructor(items) { this.items = items } },
    CompletionItem: class { constructor(label, kind) { this.label = label; this.kind = kind } },
    CompletionItemKind: { Field: 1, Class: 2, Keyword: 3 },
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
        showWarningMessage: (message) => { warned.push(message); return Promise.resolve(undefined) },
        showInformationMessage: () => Promise.resolve(undefined),
        createOutputChannel: () => ({ appendLine: (line) => logs.push(line), append: () => {}, dispose: () => {} }),
        showTextDocument: async () => ({}),
        withProgress: async (_options, task) => task(),
        activeTextEditor: undefined,
    },
    commands: { registerCommand: (id, handler) => { registered.set(id, handler); return disposable() } },
    languages: {
        registerCodeLensProvider: (_selector, provider) => { lensProvider = provider; return disposable() },
        registerCompletionItemProvider: () => disposable(),
    },
    workspace: {
        fs: { readFile: async () => Buffer.from('<html><script src="/assets/results.js"></script></html>') },
        openTextDocument: async (document) => { openedDocuments.push(document); return document },
        onDidCloseTextDocument: () => disposable(),
        textDocuments: [],
        workspaceFolders: [],
        getConfiguration: () => ({ get: () => undefined }),
    },
}
const originalLoad = Module._load
Module._load = function (request, ...args) { return request === 'vscode' ? vscode : originalLoad.call(this, request, ...args) }

const { registerQueryEditor } = require('./extension.js')

const context = { subscriptions: [], workspaceState: { keys: () => [], get: () => undefined, update: async () => {} }, extensionUri: { path: '/ext', scheme: 'file' } }
const controller = registerQueryEditor(context, { openSnapshot: () => {}, onExecuted: (session, entry) => history.push({ session, ...entry }) })

const client = {
    query: async (sql, params) => {
        executed.push({ sql, params })
        if (sql.includes('missing_table')) { throw new Error('Missing table') }
        return { columns: ['conversation_id', 'kind'], records: [{ conversation_id: params[0], kind: 'chunk' }] }
    },
    request() {}, close: async () => {}, label: 'test',
}
controller.addConnection('local/evaluation', client)

;(async () => {
    const run = registered.get('sqlite3-editor.runStatement')
    assert.ok(run, 'runStatement is registered')
    await run('local/evaluation', 'SELECT * FROM turn_events WHERE conversation_id=:conversation_id', "conversation_id='abc'")
    console.log('panels created:', panels.length, panels.map((panel) => panel.title))
    console.log('messages posted:', posted.map((message) => message.type ?? message.command))
    console.log('errors:', errors, 'warnings:', warned)
    const message = posted.find((entry) => entry.type === 'sqlite3-editor-results')
    console.log('tabs in payload:', message?.tabs?.length, JSON.stringify(message?.tabs?.[0]?.columns))
    // The panel page carries the policy that keeps a value from becoming executable markup.
    const page = panels[0].webview.html
    assert.match(page, /Content-Security-Policy/, 'the page has a CSP meta tag')
    assert.match(page, /script-src vscode-webview:\/\/unit-test/, 'scripts only from the extension')
    assert.match(page, /default-src 'none'/, 'nothing loads from the network')
    const messages = posted.filter((entry) => entry.type === 'sqlite3-editor-results')
    assert.strictEqual(messages.length, 2, 'a running tab and then the filled tab are posted')
    assert.strictEqual(messages[0].tabs[0].running, true, 'the first post is the running tab')
    assert.deepStrictEqual(messages[1].tabs[0].rows, [['abc', 'chunk']], 'the second post carries the rows')
    assert.ok(!messages[1].tabs[0].running, 'the filled tab is no longer running')
    assert.strictEqual(history.length, 1)
    assert.strictEqual(history[0].session, 'local/evaluation')
    assert.strictEqual(history[0].rows, 1)
    assert.strictEqual(history[0].sql, "-- params: conversation_id='abc'\nSELECT * FROM turn_events WHERE conversation_id=:conversation_id")
    await controller.open('local/evaluation', undefined, history[0].sql)
    assert.strictEqual(openedDocuments[0].content, `-- database: local/evaluation\n\n${history[0].sql}\n`)
    await controller.open('local/evaluation', undefined, '')
    assert.strictEqual(openedDocuments[1].content, '-- database: local/evaluation\n\n')
    assert.strictEqual(executed.length, 1)
    await run('local/evaluation', 'SELECT * FROM missing_table', null)
    assert.strictEqual(history.length, 1)

    // Document-wide values: declared once, used by every statement, counted by the Run links.
    {
        const text = [
            '-- database: local/evaluation',
            '-- global params: chat_id = "chat-42"',
            '',
            'SELECT * FROM runs WHERE g_cid = :chat_id;',
            '',
            'SELECT * FROM turn_events WHERE conversation_id = :chat_id AND kind = ' + "'chunk';",
        ].join('\n')
        const doc = { languageId: 'sql', uri: { fsPath: '/q.sql' }, getText: () => text, lineAt: () => ({ text: '-- database: local/evaluation' }) }
        const lenses = lensProvider.provideCodeLenses(doc)
        assert.strictEqual(lenses.length, 2, 'one Run link per statement')
        assert.strictEqual(lenses[0].command.title, '▶ Run (1 param)')
        assert.strictEqual(lenses[1].command.title, '▶ Run (1 param)', 'the second statement inherits the same value')
        assert.match(lenses[0].command.tooltip, /-- global params:/)
        assert.deepStrictEqual(lenses[0].command.arguments.slice(0, 3), ['local/evaluation', 'SELECT * FROM runs WHERE g_cid = :chat_id', null])
        assert.deepStrictEqual(JSON.parse(lenses[0].command.arguments[3]), [['chat_id', 'chat-42']])
        // Clicking the second link runs it with the inherited value.
        await run(...lenses[1].command.arguments)
        assert.deepStrictEqual(executed[executed.length - 1], { sql: 'SELECT * FROM turn_events WHERE conversation_id = ? AND kind = \'chunk\'', params: ['chat-42'] })
        // The history entry is self-contained: it carries the global value it used.
        assert.strictEqual(history[history.length - 1].sql, "-- global params: chat_id = 'chat-42'\nSELECT * FROM turn_events WHERE conversation_id = :chat_id AND kind = 'chunk'")
    }
    // A name the document never declares is called out before the statement runs.
    {
        const text = ['-- database: local/evaluation', 'SELECT * FROM runs WHERE g_cid = :nobody;'].join('\n')
        const doc = { languageId: 'sql', uri: { fsPath: '/q.sql' }, getText: () => text, lineAt: () => ({ text: '-- database: local/evaluation' }) }
        const lenses = lensProvider.provideCodeLenses(doc)
        assert.match(lenses[0].command.tooltip, /No value for :nobody/)
    }
    console.log('log lines:'); for (const line of logs) { console.log('  ' + line) }
    process.exit(0)
})().catch((err) => { console.error('FAILED:', err); process.exit(1) })
