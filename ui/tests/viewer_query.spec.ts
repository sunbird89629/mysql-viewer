import { test, expect } from '@playwright/test'
import type { Page } from '@playwright/test'
import path from 'node:path'
import { gotoApp, numberedRows, seed } from './helpers'

const APP_ORIGIN = 'http://localhost:5173'
const MSGPACK_URL = APP_ORIGIN + '/@fs' + path.resolve(__dirname, '..', '..', 'shared', 'msgpack.ts')

/**
 * A minimal extension-host stand-in: it answers the boot requests with the History session, so the
 * test sees the same landing route as the VS Code panel. The standalone development build lands on
 * Custom query instead, because it has no database tree to browse.
 */
const installPanelHost = (page: Page) => page.addInitScript(({ msgpackURL }) => {
    const load = new Function('u', 'return import(u)') as (u: string) => Promise<{ packr: { pack: (value: unknown) => Uint8Array } }>
    ;(window as any).acquireVsCodeApi = () => ({
        getState: () => undefined,
        setState: () => undefined,
        postMessage: async (message: { requestId: number, path: string }) => {
            const { packr } = await load(msgpackURL)
            const value = message.path === '/downloadState' ? {}
                : message.path === '/session' ? { database: 'viewer_test', tab: 'history' }
                : message.path === '/readQueryHistory' ? []
                : null
            window.postMessage({ type: 'sqlite3-editor-server', requestId: message.requestId, body: packr.pack(value) }, '*')
        },
    })
}, { msgpackURL: MSGPACK_URL })

const seedSortTable = async (page: import('@playwright/test').Page) => {
    await gotoApp(page)
    // `name` repeats seven values so that sorting and filtering stay easy to check.
    await seed(page, 'sort_filter_test', '`id` INT PRIMARY KEY, `name` TEXT', ['id', 'name'], numberedRows(23, (i) => `name ${(24 - i) % 7}`))
    await expect(page.getByTestId('row-count')).toHaveText('23 rows')
}

test('sorting and filtering are applied by the database', async ({ page }) => {
    await seedSortTable(page)
    const nameHeader = page.locator('th[title="Sort by name"]')

    // Ascending sort orders the whole result, not only the visible page.
    await nameHeader.click()
    await expect(nameHeader).toHaveAttribute('aria-sort', 'ascending')
    await expect(page.getByTestId('cell 0, 1')).toHaveText('name 0')
    // Descending sort is the second click on the same column.
    await nameHeader.click()
    await expect(nameHeader).toHaveAttribute('aria-sort', 'descending')
    await expect(page.getByTestId('cell 0, 1')).toHaveText('name 6')
    // Clearing the sort restores the natural (query) order.
    await page.getByTestId('clear-sort').click()
    await expect(page.getByTestId('cell 0, 0')).toHaveText('1')

    // Filtering also happens in the database, so it applies to rows on other pages.
    await page.getByTestId('viewer-filter').fill('name 3')
    await page.getByTestId('viewer-filter').press('Enter')
    await expect(page.getByTestId('row-count')).toHaveText('3 rows')
    await expect(page.getByTestId('page-input')).toHaveValue('1')
    await expect(page.getByTestId('page-indicator')).toHaveText('1')

    // Removing the filter restores every row.
    await page.getByTestId('viewer-filter').fill('')
    await page.getByTestId('viewer-filter').press('Enter')
    await expect(page.getByTestId('row-count')).toHaveText('23 rows')
})

test('custom query runs on demand and keeps its draft and last result', async ({ page }) => {
    await seedSortTable(page)

    // The seeded SELECT is the last result; a new statement replaces it only when it runs.
    await expect(page.getByTestId('viewer-table')).toBeVisible()
    await page.getByTestId('custom-query-input').fill('SELECT id, name FROM sort_filter_test ORDER BY id')
    await page.getByTestId('run-query').click()
    await expect(page.getByTestId('row-count')).toHaveText('23 rows')
    await expect(page.getByTestId('page-indicator')).toHaveText('3')
    await expect(page.getByTestId('viewer-table')).toBeVisible()

    // A trailing semicolon is accepted.
    await page.getByTestId('custom-query-input').fill('SELECT id FROM sort_filter_test WHERE id <= 3;')
    await page.getByTestId('custom-query-input').press('Control+Enter')
    await expect(page.getByTestId('row-count')).toHaveText('3 rows')

    // A write statement never reaches the database and the previous result stays visible.
    await page.getByTestId('custom-query-input').fill('DELETE FROM sort_filter_test')
    await page.getByTestId('run-query').click()
    await expect(page.getByTestId('query-error')).toContainText('read-only')
    await expect(page.getByTestId('row-count')).toHaveText('3 rows')

    // History is a separate top-level route. An unexecuted draft survives the round trip without
    // replacing the last successful result.
    await page.getByTestId('history-button').click()
    await expect(page.getByTestId('history-view')).toBeVisible()
    await expect(page.getByTestId('custom-query-input')).toHaveCount(0)
    await page.getByTestId('mode-query').click()
    await expect(page.getByTestId('custom-query-input')).toHaveValue('DELETE FROM sort_filter_test')
    await expect(page.getByTestId('row-count')).toHaveText('3 rows')
})

test('a failing query keeps the last successful result', async ({ page }) => {
    await seedSortTable(page)
    await page.getByTestId('custom-query-input').fill('SELECT id FROM sort_filter_test')
    await page.getByTestId('run-query').click()
    await expect(page.getByTestId('row-count')).toHaveText('23 rows')
    await page.getByTestId('custom-query-input').fill('SELECT * FROM missing_table')
    await page.getByTestId('run-query').click()
    await expect(page.getByTestId('query-error')).toContainText("doesn't exist")
    // The previous rows stay readable while the error is shown.
    await expect(page.getByTestId('row-count')).toHaveText('23 rows')
    await expect(page.getByTestId('cell 0, 0')).toHaveText('1')
})

test('an empty draft cannot run and does not destroy the result', async ({ page }) => {
    await seedSortTable(page)
    await page.getByTestId('custom-query-input').fill('SELECT id FROM sort_filter_test')
    await page.getByTestId('run-query').click()
    await expect(page.getByTestId('row-count')).toHaveText('23 rows')
    await page.getByTestId('custom-query-input').fill('')
    await page.getByTestId('run-query').click()
    await expect(page.getByTestId('query-error')).toContainText('Enter a SQL query')
})

test('the panel opens on History and offers Custom query without a Table entry', async ({ page }) => {
    await installPanelHost(page)
    await page.goto(APP_ORIGIN + '/')

    // History is the panel's landing route, not a tab that only becomes active on request.
    await expect(page.getByTestId('history-button')).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('history-view')).toBeVisible()
    await expect(page.getByTestId('custom-query-input')).toHaveCount(0)

    // The Table top-level entry and its browser chrome (table selector, schema tab) were the legacy
    // mode and must not come back alongside History and Custom query.
    await expect(page.getByTestId('mode-table')).toHaveCount(0)
    await expect(page.getByRole('tab', { name: 'Table', exact: true })).toHaveCount(0)
    await expect(page.getByTestId('table-name')).toHaveCount(0)
    await expect(page.getByTestId('schema-button')).toHaveCount(0)

    // Custom query is opt-in: it starts empty instead of showing table data.
    await expect(page.getByTestId('mode-query')).toHaveAttribute('aria-selected', 'false')
    await page.getByTestId('mode-query').click()
    await expect(page.getByTestId('mode-query')).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('custom-query-input')).toBeVisible()
    await expect(page.getByTestId('empty-query')).toBeVisible()
    await expect(page.getByTestId('viewer-table')).toHaveCount(0)

    // History stays reachable and still hides the query composer.
    await page.getByTestId('history-button').click()
    await expect(page.getByTestId('history-button')).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('history-view')).toBeVisible()
    await expect(page.getByTestId('custom-query-input')).toHaveCount(0)
})

test('the standalone viewer lands on Custom query and reuses the shared grid', async ({ page }) => {
    await gotoApp(page)

    // The development build has no database tree and no native SQL editor, so it opens the query.
    await expect(page.getByTestId('mode-query')).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('empty-query')).toBeVisible()
    await expect(page.getByTestId('viewer-table')).toHaveCount(0)
    // No legacy Table entry or browser chrome is left behind.
    await expect(page.getByTestId('mode-table')).toHaveCount(0)
    await expect(page.getByTestId('table-name')).toHaveCount(0)
    await expect(page.getByTestId('schema-button')).toHaveCount(0)

    // The shared grid still renders the result of the statement.
    await page.getByTestId('custom-query-input').fill('SELECT 1 AS answer')
    await page.getByTestId('run-query').click()
    await expect(page.getByTestId('viewer-table')).toBeVisible()
    await expect(page.getByTestId('cell 0, 0')).toHaveText('1')
})
