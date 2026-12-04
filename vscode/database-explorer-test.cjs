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

    const pagedTables = new Catalog(async (sql) => {
        const offset = Number(/OFFSET (\d+)$/.exec(sql)?.[1])
        if (offset === 500) { return { records: [{ name: 'last_table', type: 'BASE TABLE' }] } }
        assert.equal(offset, 0)
        return { records: Array.from({ length: 500 }, (_, index) => ({ name: `table_${index}`, type: 'BASE TABLE' })) }
    })
    await pagedTables.check('last_table')

    // Schema diagram: base tables only, explicit full pages, composite/self FKs and visibility.
    const tableNames = ['ParentTable', 'ChildTable',
        ...Array.from({ length: 498 }, (_, index) => `table_${String(index).padStart(3, '0')}`)]
    const column = (table_name, name, type, nullable, column_key, extra = '') =>
        ({ table_name, name, type, nullable, dflt_value: null, column_key, extra })
    const parentColumns = [column('ParentTable', 'id', 'bigint', 'NO', 'PRI'), column('ParentTable', 'code', 'varchar(20)', 'NO', 'UNI'),
        column('ParentTable', 'parent_id', 'bigint', 'YES', 'MUL')]
    const childColumns = [column('ChildTable', 'id', 'bigint', 'NO', 'PRI'), column('ChildTable', 'parent_a', 'bigint', 'NO', 'MUL'),
        column('ChildTable', 'parent_b', 'varchar(20)', 'NO', 'MUL')]
    const fillerColumns = tableNames.slice(2).map(name => column(name, 'id', 'bigint', 'NO', 'PRI'))
    const diagramColumnRows = [...parentColumns, ...childColumns, ...fillerColumns]
    const fillerForeignKeys = tableNames.slice(2, 498).map(name => ({
        name: 'fk_ref', source_table: name, source_column: 'id', target_table: 'ChildTable', target_column: 'id', ordinal: 1,
    }))
    const diagramForeignKeyRows = [
        { name: 'fk_composite', source_table: 'ChildTable', source_column: 'parent_b', target_table: 'ParentTable', target_column: 'code', ordinal: 2 },
        { name: 'fk_composite', source_table: 'ChildTable', source_column: 'parent_a', target_table: 'ParentTable', target_column: 'id', ordinal: 1 },
        { name: 'fk_self', source_table: 'ParentTable', source_column: 'parent_id', target_table: 'ParentTable', target_column: 'id', ordinal: 1 },
        ...fillerForeignKeys,
        { name: 'fk_hidden', source_table: 'ChildTable', source_column: 'id', target_table: 'GhostTable', target_column: 'id', ordinal: 1 },
    ]
    const diagramCalls = []
    const diagramCatalog = new Catalog(async (sql, params) => {
        assert.deepEqual(params, [])
        diagramCalls.push(sql)
        const paging = /LIMIT (\d+) OFFSET (\d+)$/.exec(sql)
        assert.ok(paging, 'diagram metadata reads must be explicitly paged')
        const limit = Number(paging[1]), offset = Number(paging[2])
        assert.ok(limit <= 500)
        const page = rows => ({ records: rows.slice(offset, offset + limit) })
        if (sql.includes('information_schema.KEY_COLUMN_USAGE')) {
            assert.match(sql, /k\.REFERENCED_TABLE_SCHEMA = DATABASE\(\)/)
            return page(diagramForeignKeyRows)
        }
        if (sql.includes('information_schema.COLUMNS')) {
            assert.match(sql, /t\.TABLE_TYPE = 'BASE TABLE'/)
            return page(diagramColumnRows)
        }
        assert.match(sql, /FROM information_schema\.TABLES/)
        assert.match(sql, /TABLE_TYPE = 'BASE TABLE'/)
        return page(tableNames.map(name => ({ name })))
    })
    const firstDiagram = diagramCatalog.diagram(), secondDiagram = diagramCatalog.diagram()
    assert.equal(firstDiagram, secondDiagram)
    const [schema, duplicateSchema] = await Promise.all([firstDiagram, secondDiagram])
    assert.equal(schema, duplicateSchema)
    assert.equal(diagramCalls.length, 6)
    const offsets = marker => diagramCalls.filter(sql => sql.includes(marker))
        .map(sql => Number(/OFFSET (\d+)$/.exec(sql)?.[1]))
    assert.deepEqual(offsets('SELECT TABLE_NAME AS name FROM information_schema.TABLES'), [0, 500])
    assert.deepEqual(offsets('information_schema.COLUMNS'), [0, 500])
    assert.deepEqual(offsets('information_schema.KEY_COLUMN_USAGE'), [0, 500])
    assert.equal(schema.tables.length, 500)
    const parent = schema.tables.find(table => table.name === 'ParentTable')
    const child = schema.tables.find(table => table.name === 'ChildTable')
    assert.deepEqual(parent.columns.map(info => [info.name, info.primaryKey]), [['id', true], ['code', false], ['parent_id', false]])
    assert.deepEqual(child.columns.map(info => info.name), ['id', 'parent_a', 'parent_b'])
    assert.equal(schema.foreignKeys.length, 498)
    assert.deepEqual(schema.foreignKeys.find(fk => fk.name === 'fk_composite'), {
        name: 'fk_composite', sourceTable: 'ChildTable', targetTable: 'ParentTable',
        columns: [{ source: 'parent_a', target: 'id' }, { source: 'parent_b', target: 'code' }],
    })
    assert.deepEqual(schema.foreignKeys.find(fk => fk.name === 'fk_self'), {
        name: 'fk_self', sourceTable: 'ParentTable', targetTable: 'ParentTable',
        columns: [{ source: 'parent_id', target: 'id' }],
    })
    assert.ok(!schema.foreignKeys.some(fk => fk.targetTable === 'GhostTable'))
    const namedRef = schema.foreignKeys.filter(fk => fk.name === 'fk_ref')
    assert.equal(namedRef.length, 496)
    assert.equal(new Set(namedRef.map(fk => fk.sourceTable)).size, 496)

    // A rejected diagram read is not cached: the next call retries from the first page.
    let diagramFails = true, retryCalls = 0
    const retryCatalog = new Catalog(async () => {
        retryCalls++
        if (diagramFails) { throw Error('metadata denied') }
        return { records: [] }
    })
    await assert.rejects(retryCatalog.diagram(), /metadata denied/)
    diagramFails = false
    assert.deepEqual(await retryCatalog.diagram(), { tables: [], foreignKeys: [] })
    assert.equal(retryCalls, 4)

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
