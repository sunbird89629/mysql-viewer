import type { Page } from '@playwright/test'
import path from 'node:path'
import type { HistoryEntry } from '../../shared/history-data'

export const APP_URL = 'http://localhost:5173/'
export const APP_ORIGIN = 'http://localhost:5173'
const MSGPACK_URL = APP_ORIGIN + '/@fs' + path.resolve(__dirname, '..', '..', 'shared', 'msgpack.ts')
const HISTORY_DATA_URL = APP_ORIGIN + '/@fs' + path.resolve(__dirname, '..', '..', 'shared', 'history-data.ts')

export type HostOptions = {
    /** The route the extension host announces with `/session`; an unknown tab comes from an old host. */
    tab?: string
    tableName?: string
    /** Entries of the connection's own history, as `/readQueryHistory` returns them. */
    entries?: HistoryEntry[]
    /** Records saved before history was linked to connections, as `/downloadState` returns them. */
    previous?: HistoryEntry[]
    /** The label the host shows next to the history count. */
    label?: string
}

/**
 * A minimal extension-host stand-in for the VS Code panel. It answers the boot requests, keeps the
 * query history per connection (applying the same `mutateHistory` the extension uses), and records
 * the calls the webview makes, so a test can check that opening a preview never runs a statement.
 */
export const installPanelHost = async (page: Page, options: HostOptions = {}) => {
    const { tab = 'history', tableName, entries = [], previous = [], label = 'Local demo' } = options
    await page.addInitScript(({ msgpackURL, historyDataURL, tab, tableName, entries, previous, label }) => {
        const calls: { path: string, body?: unknown }[] = []
        const win = window as any
        win.__hostCalls = calls
        const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>
        let history: HistoryEntry[] = entries
        win.acquireVsCodeApi = () => ({
            getState: () => undefined,
            setState: () => undefined,
            postMessage: async (message: { requestId: number, path: string, body?: Uint8Array }) => {
                const { packr, unpackr } = await load(msgpackURL)
                const reply = (value: unknown) => window.postMessage({ type: 'sqlite3-editor-server', requestId: message.requestId, body: packr.pack(value) }, '*')
                const record = (body?: unknown) => { calls.push(body === undefined ? { path: message.path } : { path: message.path, body }) }
                switch (message.path) {
                    case '/downloadState': record(); reply({ queryHistory: previous }); return
                    case '/session': record(); reply({ database: 'viewer_test', tab, tableName, connectionLabel: label }); return
                    case '/readQueryHistory': record(); reply(history); return
                    case '/mutateQueryHistory': {
                        const { mutateHistory } = await load(historyDataURL)
                        const mutation = unpackr.unpack(message.body!)
                        history = mutateHistory(history, mutation)
                        record(mutation)
                        window.postMessage({ type: 'sqlite3-editor-query-history', entries: history }, '*')
                        reply(null)
                        return
                    }
                    case '/openNativeQuery': record(unpackr.unpack(message.body!)); reply(null); return
                    default: record(); reply(null)
                }
            },
        })
    }, { msgpackURL: MSGPACK_URL, historyDataURL: HISTORY_DATA_URL, tab, tableName, entries, previous, label })
}

/**
 * Loads the standalone development viewer and waits for it to finish booting (it renders only after
 * reading the workspace state), so that a test's own `setViewerQuery` cannot race with the startup
 * one. The extension panel lands on History with no in-page query box; the development build in
 * `dev_viewer.tsx` keeps Custom query because it has no database tree or native SQL editor. Data
 * tests therefore drive the shared grid through the development build's opt-in query route.
 */
export const gotoApp = async (page: Page) => {
    await page.goto(APP_URL)
    await page.getByTestId('history-button').waitFor()
}

/**
 * Seeds fixtures through the test-only endpoint of the development server.
 * The extension itself can only read, so every fixture has to exist beforehand.
 */
export const exec = async (page: Page, sql: string, params: unknown[] = []) => {
    await page.evaluate(async ([sql, params]) => {
        const remote = await (new Function('return import("/remote.ts")'))()
        await remote.post('/test/execute', { query: sql, params })
    }, [sql, params] as [string, unknown[]])
}

/** Inserts rows built as one multi-row `INSERT`, so seeding stays a single round trip. */
export const insertRows = async (page: Page, table: string, columns: string[], rows: unknown[][]) => {
    const values = rows.map((row) => `(${row.map(() => "?").join(", ")})`).join(", ")
    await exec(page, `INSERT INTO \`${table}\` (${columns.map((column) => `\`${column}\``).join(", ")}) VALUES ${values}`, rows.flat())
}

/**
 * Replaces the fixtures of a table and shows all of its rows in the Custom query tab. The legacy
 * Table mode is removed, so the shared grid is exercised through the opt-in query route.
 */
export const seed = async (page: Page, table: string, definition: string, columns: string[], rows: unknown[][] = []) => {
    await exec(page, `DROP TABLE IF EXISTS \`${table}\``)
    await exec(page, `CREATE TABLE \`${table}\` (${definition})`)
    if (rows.length > 0) { await insertRows(page, table, columns, rows) }
    await page.evaluate(async (query) => {
        const store = (window as any).useTableStore
        await store.getState().setViewerQuery({ customViewerQuery: query })
    }, `SELECT * FROM \`${table}\``)
    await page.getByTestId('mode-query').click()
}

/** The rows `1..count` with a `name` column that makes ordering easy to verify. */
export const numberedRows = (count: number, name: (i: number) => string = (i) => `name ${i}`) =>
    Array.from({ length: count }, (_, i) => [i + 1, name(i + 1)])
