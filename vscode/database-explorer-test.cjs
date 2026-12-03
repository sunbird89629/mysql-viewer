const assert = require('node:assert/strict')
const Module = require('module')
let provider, receive
const focused = []
const disposable = { dispose() {} }
const stub = {
    window: { registerWebviewViewProvider(_, p) { provider = p; return disposable } },
    workspace: { onDidChangeConfiguration: () => disposable, fs: { readFile: async () => Buffer.from('<head></head>') } },
    commands: { executeCommand: async command => { focused.push(command) } },
    Uri: { joinPath: (_, ...parts) => parts.join('/') },
}
const load = Module._load
Module._load = function (id, ...args) { return id === 'vscode' ? stub : load.call(this, id, ...args) }
const { Catalog, registerExplorer } = require('./.tmp/database-explorer.cjs')
Module._load = load

async function run() {
    const name = 'strange`table', calls = []
    let retry = true
    const catalog = new Catalog(async (sql, params) => {
        calls.push([sql, params]); assert.match(sql, /information_schema\./); assert.match(sql, /TABLE_SCHEMA = DATABASE\(\)/)
        if (sql.includes('TABLES')) { return { records: [{ name, type: 'BASE TABLE' }] } }
        assert.deepEqual(params, [name]); assert.ok(!sql.includes(name))
        if (sql.includes('COLUMNS')) {
            if (retry) { retry = false; throw Error('permission denied') }
            return { records: [{ name: 'part_a', type: 'int', column_key: 'PRI' }] }
        }
        // `SUB_PART` is a prefix index length, `INDEX_TYPE` is reported next to it.
        return { records: [{ name: 'pair', non_unique: 0, column_name: 'part_b', sub_part: 10, index_type: 'BTREE' }, { name: 'pair', non_unique: 0, column_name: 'part_a', sub_part: null, index_type: 'BTREE' }] }
    })
    await assert.rejects(catalog.structure('other')); assert.equal(calls.length, 1)
    await assert.rejects(catalog.structure(name), /permission/)
    const [detail, duplicate] = await Promise.all([catalog.structure(name), catalog.structure(name)])
    assert.equal(detail, duplicate); assert.equal(detail.columns[0].primaryKey, true)
    assert.deepEqual(detail.indexes[0], { name: 'pair', unique: true, columns: ['part_b(10)', 'part_a'], kind: 'BTREE' }); assert.equal(calls.length, 5)

    const sessions = new Map(), posts = [], opened = [], panels = []
    let slow, generation = 1
    const entry = key => ({ key, label: key, database: 'sample', generation: sessions.has(key) ? generation : 0, connected: sessions.has(key) })
    let configured = []
    const publish = registerExplorer({ subscriptions: [], extensionUri: '' }, {
        connections: () => configured.map(entry), catalog: key => sessions.get(key),
        connect: async key => { if (key === 'offline') { throw Error('private-password') } sessions.set(key, catalog) },
        refresh: key => { generation++; sessions.set(key, catalog) }, disconnect: async key => { sessions.delete(key) },
        open: async (key, table) => opened.push([key, table]),
        openSqlEditor: async key => panels.push(['sql', key]), openHistory: async key => panels.push(['history', key]),
    })
    // A command-connect before the view exists focuses the Explorer and delivers its selection on ready.
    publish('second')
    assert.deepEqual(focused, ['sqlite3-editor.databaseExplorer.focus'])
    await provider.resolveWebviewView({
        webview: { postMessage: async m => { posts.push(m); return true }, onDidReceiveMessage: fn => { receive = fn; return disposable } },
        onDidChangeVisibility: () => disposable, onDidDispose() {},
    })
    publish('local')
    assert.equal(posts.length, 0)
    const send = async (action, key, g = 0, table) => { await receive({ id: 2, action, key, generation: g, table }); return posts.at(-1) }
    await send('ready'); assert.deepEqual(posts[0].items, []); assert.equal(posts[0].selectKey, 'local'); assert.equal(sessions.size, 0)
    // A routine publish keeps the webview's selection, so it carries no select key and does not focus.
    publish(); assert.equal(posts.at(-1).selectKey, undefined); assert.equal(focused.length, 2)
    configured = ['local', 'second', 'offline']; await send('ready'); assert.equal(sessions.size, 0)
    assert.ok((await send('connect', 'offline')).error); assert.ok(!JSON.stringify(posts).includes('private-password'))
    await send('connect', 'local'); await send('connect', 'second'); await send('open', 'local', 1, name); assert.deepEqual(opened, [['local', name]])
    assert.ok((await send('open', 'local', 1, 'unknown')).error); assert.ok((await send('query', 'local', 1)).error)
    // SQL Editor and Query History only act on the checked, connected session.
    assert.ok((await send('openSqlEditor', 'offline', 0)).error); assert.ok((await send('openHistory', 'local', 9)).error)
    assert.deepEqual(panels, [])
    await send('openSqlEditor', 'local', 1); await send('openHistory', 'second', 1)
    assert.deepEqual(panels, [['sql', 'local'], ['history', 'second']])
    sessions.set('local', { check: () => new Promise(resolve => { slow = resolve }) })
    const pendingOpen = send('open', 'local', 1, name)
    await send('openHistory', 'second', 1); slow(); await pendingOpen
    assert.deepEqual(opened, [['local', name]])
    sessions.set('local', { tables: () => new Promise(resolve => { slow = resolve }) })
    const pending = send('tables', 'local', 1); await send('refresh', 'local', 1); slow([{ name: 'obsolete' }]); assert.equal((await pending).data, undefined)
    assert.ok((await send('disconnect', 'local', 1)).error); await send('disconnect', 'local', 2); assert.ok(sessions.has('second'))
    console.log('database-explorer: all assertions passed')
}
run().catch(err => { console.error(err); process.exitCode = 1 })
