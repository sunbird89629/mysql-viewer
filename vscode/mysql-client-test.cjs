// Run with `npm test` in vscode/: bundles mysql-client.ts and drives it with a stub connection.
const assert = require('assert')
const { Packr, Unpackr } = require('msgpackr')
const { MySqlClient, connectionOptions } = require('./.tmp/mysql-client.cjs')

const packr = new Packr({ useRecords: false, preserveNumericTypes: true })
const unpackr = new Unpackr({ largeBigIntToFloat: false, int64AsNumber: false, mapsAsObjects: true, useRecords: true, preserveNumericTypes: true })

const stub = (rows, fields) => {
    const calls = []
    const connection = {
        query: async (sql, params) => { calls.push({ sql, params }); return [rows, fields] },
        end: async () => { calls.push({ sql: "<end>" }) },
    }
    return { connection, calls }
}

const request = (client, body, key) => new Promise((resolve, reject) => {
    client.request(packr.pack(body), (data) => resolve(unpackr.unpack(data)), reject, key)
})

;(async () => {
    // A read returns the same `{ columns, records }` shape the webview expects.
    {
        const { connection, calls } = stub([{ id: 1n, name: "a" }], [{ name: "id" }, { name: "name" }])
        const client = MySqlClient.forConnection(connection)
        const result = await request(client, { query: "SELECT id, name FROM t", params: [], mode: "r" })
        assert.deepStrictEqual(result.columns, ["id", "name"])
        assert.deepStrictEqual(result.records, [{ id: 1n, name: "a" }])
        // A read without its own LIMIT is capped, so the host never buffers an unbounded result.
        assert.deepStrictEqual(calls, [{ sql: "SELECT id, name FROM t\nLIMIT 501", params: [] }])
        assert.strictEqual(result.limited, true)
    }

    // A statement that says how many rows it wants is left as the user wrote it.
    {
        const { connection, calls } = stub([{ id: 1n }], [{ name: "id" }])
        const client = MySqlClient.forConnection(connection)
        const result = await request(client, { query: "SELECT id FROM t LIMIT 5", params: [], mode: "r" })
        assert.deepStrictEqual(calls.map((call) => call.sql), ["SELECT id FROM t LIMIT 5"])
        assert.strictEqual(result.limited, undefined)
        // A LIMIT inside a subquery does not count as the statement's own.
        await request(client, { query: "SELECT * FROM (SELECT 1 LIMIT 1) x", params: [], mode: "r" })
        assert.strictEqual(calls[1].sql, "SELECT * FROM (SELECT 1 LIMIT 1) x\nLIMIT 501")
        // Only row queries are capped; SHOW and DESCRIBE take no LIMIT.
        await request(client, { query: "SHOW TABLES", params: [], mode: "r" })
        assert.strictEqual(calls[2].sql, "SHOW TABLES")
        await request(client, { query: "WITH x AS (SELECT 1) SELECT * FROM x", params: [], mode: "r" })
        assert.strictEqual(calls[3].sql, "WITH x AS (SELECT 1) SELECT * FROM x\nLIMIT 501")
    }

    // A statement that ends in a comment keeps the cap out of the comment.
    {
        const { connection, calls } = stub([], [])
        const client = MySqlClient.forConnection(connection)
        await request(client, { query: "SELECT 1 -- why", params: [], mode: "r" })
        assert.strictEqual(calls[0].sql, "SELECT 1 -- why\nLIMIT 501")
    }

    // Writes never reach the driver, whatever the request claims.
    {
        const { connection, calls } = stub([], undefined)
        const client = MySqlClient.forConnection(connection)
        await assert.rejects(() => request(client, { query: "DELETE FROM t", params: [], mode: "w+" }), /read-only/i)
        assert.deepStrictEqual(calls, [])
    }

    // The allow list runs before the driver too.
    {
        const { connection, calls } = stub([], undefined)
        const client = MySqlClient.forConnection(connection)
        await assert.rejects(() => request(client, { query: "/*!50000 DELETE FROM t */", params: [], mode: "r" }), (err) => err.name === "ReadOnlyViolation")
        assert.deepStrictEqual(calls, [])
    }

    // A statement without rows resolves to `undefined`, like the file-backed backend did.
    {
        const { connection } = stub([], undefined)
        const client = MySqlClient.forConnection(connection)
        assert.strictEqual(await request(client, { query: "SELECT 1", params: [], mode: "r" }), undefined)
    }

    // A queued read with the same coalesce key is superseded by a newer one; the running read finishes.
    {
        const resolvers = []
        const connection = {
            query: (sql) => new Promise((resolve) => { resolvers.push({ sql, resolve }) }),
            end: async () => { },
        }
        const client = MySqlClient.forConnection(connection)
        const first = request(client, { query: "SELECT 1", params: [], mode: "r" }, "page")
        const second = request(client, { query: "SELECT 2", params: [], mode: "r" }, "page")
        const third = request(client, { query: "SELECT 3", params: [], mode: "r" }, "page")
        await assert.rejects(() => second, /superseded/)
        const running = resolvers.shift()
        running.resolve([[{ n: running.sql }], [{ name: "n" }]])
        assert.deepStrictEqual((await first).records, [{ n: "SELECT 1\nLIMIT 501" }])
        // The next queued request starts in the microtask that follows the finished one.
        while (resolvers.length === 0) { await new Promise((resolve) => setTimeout(resolve, 0)) }
        const queued = resolvers.shift()
        queued.resolve([[{ n: queued.sql }], [{ name: "n" }]])
        assert.deepStrictEqual((await third).records, [{ n: "SELECT 3\nLIMIT 501" }])
        await client.close()
    }

    // A connection-level failure is reported as a lost connection instead of a raw driver error.
    {
        const connection = {
            query: async () => { const err = new Error("Connection lost: the server closed the connection."); err.code = "PROTOCOL_CONNECTION_LOST"; throw err },
            end: async () => { },
        }
        const client = MySqlClient.forConnection(connection)
        await assert.rejects(() => request(client, { query: "SELECT 1", params: [], mode: "r" }), /connection was lost/i)
    }

    // Closing rejects later requests, and answers the ones that were queued behind a running read.
    {
        const { connection } = stub([], undefined)
        const client = MySqlClient.forConnection(connection)
        await client.close()
        await assert.rejects(() => request(client, { query: "SELECT 1", params: [], mode: "r" }), /closed/i)
    }
    {
        // A read that never started must fail fast instead of waiting for the webview timeout.
        let release
        const connection = { query: () => new Promise((resolve) => { release = resolve }), end: async () => { } }
        const client = MySqlClient.forConnection(connection)
        const running = request(client, { query: "SELECT 1", params: [], mode: "r" }, "a")
        const queued = request(client, { query: "SELECT 2", params: [], mode: "r" }, "b")
        await client.close()
        await assert.rejects(() => queued, /closed/i)
        release([[], []])
        await running.then(() => undefined, () => undefined)
    }

    // A tunnel replaces the configured server address with the local forwarded port.
    {
        const config = { id: "eval", host: "10.0.0.12", port: 3306, database: "app", ssh: { host: "bastion" } }
        const direct = connectionOptions(config)
        assert.strictEqual(direct.host, "10.0.0.12")
        assert.strictEqual(direct.port, 3306)
        const tunnelled = connectionOptions(config, { host: "127.0.0.1", port: 51234 })
        assert.strictEqual(tunnelled.host, "127.0.0.1")
        assert.strictEqual(tunnelled.port, 51234)
        // The rest of the options are unaffected by the endpoint.
        assert.strictEqual(tunnelled.database, "app")
        assert.strictEqual(tunnelled.multipleStatements, false)
        // A missing port still falls back to the MySQL default.
        assert.strictEqual(connectionOptions({ id: "a", host: "h", database: "d" }).port, 3306)
    }

    console.log("mysql-client: all assertions passed")
})().catch((err) => { console.error(err); process.exit(1) })
