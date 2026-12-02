import type { Page } from '@playwright/test'

export const APP_URL = 'http://localhost:5173/'

/**
 * Loads the webview and waits for it to finish booting (it renders only after reading the workspace
 * state), so that a test's own `setViewerQuery` cannot race with the startup one. The legacy Table
 * mode is gone: the panel lands on History and the standalone build on Custom query, so every data
 * test drives the shared grid through the opt-in query route.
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
