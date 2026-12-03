import { test, expect } from '@playwright/test'
import type { Page } from '@playwright/test'
import { APP_ORIGIN, gotoApp, installPanelHost, numberedRows, seed } from './helpers'

const seedSortTable = async (page: Page) => {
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

test('the VS Code panel lands on History with no Custom query shell', async ({ page }) => {
    await installPanelHost(page)
    await page.goto(APP_ORIGIN + '/')

    // History is the panel's only entry; it is not one of several tabs.
    await expect(page.getByTestId('history-view')).toBeVisible()
    await expect(page.getByTestId('history-empty')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Query History' })).toBeVisible()
    // The host's connection label identifies whose history this is.
    await expect(page.getByTestId('history-connection')).toContainText('Local demo')
    await expect(page.getByTestId('history-button')).toHaveCount(0)
    await expect(page.getByRole('tablist')).toHaveCount(0)

    // The removed composer, its controls, the legacy Table entry and the result meta row are gone.
    await expect(page.getByTestId('mode-query')).toHaveCount(0)
    await expect(page.getByTestId('custom-query-input')).toHaveCount(0)
    await expect(page.getByTestId('run-query')).toHaveCount(0)
    await expect(page.getByTestId('query-editor-toggle')).toHaveCount(0)
    await expect(page.getByTestId('refresh')).toHaveCount(0)
    await expect(page.getByTestId('viewer-filter')).toHaveCount(0)
    await expect(page.getByTestId('mode-table')).toHaveCount(0)
    await expect(page.getByTestId('table-name')).toHaveCount(0)
    await expect(page.getByTestId('schema-button')).toHaveCount(0)

    // Booting the panel never starts a statement: the development viewer is not loaded at all.
    const calls = await page.evaluate(() => (window as any).__hostCalls as { path: string }[])
    expect(calls.some((call) => call.path === '/query')).toBe(false)
})

test('an unknown route from an older host cannot bring back Custom query', async ({ page }) => {
    // An old host may still answer `/session` with the removed query tab.
    await installPanelHost(page, { tab: 'query' })
    await page.goto(APP_ORIGIN + '/')
    await expect(page.getByTestId('history-view')).toBeVisible()
    await expect(page.getByTestId('custom-query-input')).toHaveCount(0)

    // The route message is treated the same way: only schema and history are known.
    await page.evaluate(() => window.postMessage({ type: 'sqlite3-editor-viewer-tab', tab: 'query' }, '*'))
    await expect(page.getByTestId('history-view')).toBeVisible()
    await expect(page.getByTestId('custom-query-input')).toHaveCount(0)
    await expect(page.getByTestId('mode-query')).toHaveCount(0)
    await expect(page.getByTestId('query-editor-toggle')).toHaveCount(0)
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
