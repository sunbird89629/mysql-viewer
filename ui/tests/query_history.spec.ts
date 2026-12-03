import { test, expect } from '@playwright/test'
import { APP_ORIGIN, gotoApp, installPanelHost, seed } from './helpers'

/** The development server keeps the workspace state between tests, so each test starts empty. */
const resetHistory = async (page: import('@playwright/test').Page) => {
    await page.evaluate(() => { (window as any).useHistoryStore.getState().clear() })
    await waitForPersisted(page, 0)
}

const seedQueryTable = async (page: import('@playwright/test').Page) => {
    await gotoApp(page)
    await resetHistory(page)
    await seed(page, 'history_test', '`id` INT PRIMARY KEY, `name` TEXT', ['id', 'name'], [[1, 'first'], [2, 'second'], [3, 'third']])
    await expect(page.getByTestId('row-count')).toHaveText('3 rows')
}

/** Waits until the workspace state on the server holds `count` entries. */
const waitForPersisted = async (page: import('@playwright/test').Page, count: number) => {
    await expect.poll(async () => page.evaluate(async () => {
        const remote = await (new Function('return import("/remote.ts")'))()
        await remote.downloadState()
        const list = remote.getState("queryHistory")
        return Array.isArray(list) ? list.length : 0
    }), { timeout: 5000 }).toBe(count)
}

/** Runs one statement through the viewer's query box. */
const run = async (page: import('@playwright/test').Page, sql: string) => {
    await page.getByTestId('mode-query').click()
    await page.getByTestId('custom-query-input').fill(sql)
    await page.getByTestId('run-query').click()
}

const openHistory = (page: import('@playwright/test').Page) => page.getByTestId('history-button').click()

test('history is its own top-level tab that hides the query box and the row meta', async ({ page }) => {
    await seedQueryTable(page)
    await run(page, 'SELECT * FROM history_test')
    await openHistory(page)
    await expect(page.getByTestId('history-view')).toBeVisible()
    // The composer and the data meta row belong to the other tabs.
    await expect(page.getByTestId('custom-query-input')).toHaveCount(0)
    await expect(page.getByTestId('viewer-filter')).toBeHidden()
    await expect(page.getByTestId('history-button')).toHaveAttribute('aria-selected', 'true')
    // Going back shows the query box again with the statement that ran.
    await page.getByTestId('mode-query').click()
    await expect(page.getByTestId('custom-query-input')).toHaveValue('SELECT * FROM history_test')
})

test('history records only successful executions and lists the newest first', async ({ page }) => {
    await seedQueryTable(page)
    await run(page, 'SELECT * FROM history_test')
    await run(page, 'SELECT id FROM history_test WHERE id > 1')

    // A failing statement leaves no entry.
    await page.getByTestId('custom-query-input').fill('SELECT * FROM missing_table')
    await page.getByTestId('run-query').click()
    await expect(page.getByTestId('query-error')).toContainText("doesn't exist")

    await openHistory(page)
    await expect(page.getByTestId('history-count')).toHaveText('2')
    const items = page.getByTestId('history-item')
    await expect(items).toHaveCount(2)
    await expect(items.nth(0)).toContainText('SELECT id FROM history_test')
    await expect(items.nth(1)).toContainText('SELECT * FROM history_test')
    // Each entry carries the database, the row count and a timestamp.
    await expect(items.nth(0)).toContainText('viewer_test')
    await expect(items.nth(0)).toContainText('2 rows')
})

test('a statement executed twice in a row keeps one entry', async ({ page }) => {
    await seedQueryTable(page)
    await run(page, 'SELECT count(*) FROM history_test;')
    await page.getByTestId('run-query').click()
    await openHistory(page)
    // The trailing semicolon and the repeat both collapse into one entry.
    await expect(page.getByTestId('history-count')).toHaveText('1')
    await expect(page.getByTestId('history-item')).toHaveCount(1)
    await expect(page.getByTestId('history-item')).toContainText('SELECT count(*) FROM history_test')
})

test('filters, replays and deletes with an undo', async ({ page }) => {
    await seedQueryTable(page)
    await run(page, 'SELECT * FROM history_test')
    await run(page, 'SELECT id FROM history_test')

    await openHistory(page)
    await page.getByTestId('history-filter').fill('SELECT id')
    await expect(page.getByTestId('history-item')).toHaveCount(1)
    await expect(page.getByTestId('history-match')).toContainText('1 / 2')
    await page.getByTestId('history-filter').fill('nothing matches this')
    await expect(page.getByTestId('history-no-match')).toBeVisible()
    await page.getByTestId('history-clear-filter').click()
    await expect(page.getByTestId('history-item')).toHaveCount(2)

    // Replaying switches back to the query tab and runs the statement again.
    await page.getByTestId('history-item').nth(1).getByTestId('history-replay').click()
    await expect(page.getByTestId('mode-query')).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('custom-query-input')).toHaveValue('SELECT * FROM history_test')
    await expect(page.getByTestId('row-count')).toHaveText('3 rows')

    // The replay is recorded too: the list is A, B, A.
    await openHistory(page)
    await expect(page.getByTestId('history-count')).toHaveText('3')
    await expect(page.getByTestId('history-item').first()).toContainText('SELECT * FROM history_test')

    // Deleting can be undone, and the entry returns to its place.
    await page.getByTestId('history-delete').first().click()
    await expect(page.getByTestId('history-item')).toHaveCount(2)
    await expect(page.getByTestId('history-undo')).toBeVisible()
    await page.getByTestId('history-undo-button').click()
    await expect(page.getByTestId('history-item')).toHaveCount(3)
    await expect(page.getByTestId('history-item').first()).toContainText('SELECT * FROM history_test')

    // Clearing asks first; cancelling keeps everything.
    await page.getByTestId('history-clear').click()
    await page.getByTestId('history-clear-cancel').click()
    await expect(page.getByTestId('history-item')).toHaveCount(3)
    await page.getByTestId('history-clear').click()
    await page.getByTestId('history-clear-confirm').click()
    await expect(page.getByTestId('history-empty')).toBeVisible()
    await expect(page.getByTestId('history-count')).toHaveText('0')
})

test('arrow keys and Enter work on the history list', async ({ page }) => {
    await seedQueryTable(page)
    await run(page, 'SELECT * FROM history_test')
    await run(page, 'SELECT id FROM history_test')
    await openHistory(page)

    await page.getByTestId('history-list').click()
    await expect(page.getByTestId('history-item').first()).toHaveAttribute('data-active', 'true')
    await page.keyboard.press('ArrowDown')
    await expect(page.getByTestId('history-item').nth(1)).toHaveAttribute('data-active', 'true')
    await page.keyboard.press('ArrowUp')
    await expect(page.getByTestId('history-item').first()).toHaveAttribute('data-active', 'true')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('mode-query')).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('custom-query-input')).toHaveValue('SELECT id FROM history_test')
})

test('history survives a reload and stays empty after clearing', async ({ page }) => {
    await seedQueryTable(page)
    await run(page, 'SELECT * FROM history_test')
    await openHistory(page)
    await expect(page.getByTestId('history-count')).toHaveText('1')

    // The entry is persisted to the workspace state, so a fresh page still sees it.
    await waitForPersisted(page, 1)
    await page.reload()
    await openHistory(page)
    await expect(page.getByTestId('history-count')).toHaveText('1')
    await expect(page.getByTestId('history-item')).toContainText('SELECT * FROM history_test')

    await page.getByTestId('history-clear').click()
    await page.getByTestId('history-clear-confirm').click()
    await expect(page.getByTestId('history-empty')).toBeVisible()
    await waitForPersisted(page, 0)
    await page.reload()
    await openHistory(page)
    await expect(page.getByTestId('history-empty')).toBeVisible()
})

test('the history rules are pure functions: dedupe, limits and truncation', async ({ page }) => {
    await gotoApp(page)
    const result = await page.evaluate(async () => {
        const h = await (new Function('return import("/query-history.ts")'))()
        type Entry = { sql: string, database: string, executedAt: number, durationMs: number, rows: number, truncated: boolean }
        const entry = (sql: string, at = 1): Entry => ({ sql, database: 'db', executedAt: at, durationMs: 1, rows: 1, truncated: false })
        const fill = (count: number, make: (i: number) => Entry) => {
            let entries: Entry[] = []
            for (let i = 0; i < count; i++) { entries = h.push(entries, make(i)) }
            return entries
        }
        const dedupe: Entry[] = h.push([entry('SELECT 1', 1)], entry('  SELECT 1 ;  ', 2))
        const alternating: Entry[] = h.push(h.push([], entry('A')), entry('B'))
        const alternating2: Entry[] = h.push(alternating, entry('A', 3))
        const many: Entry[] = fill(130, (i) => entry(`SELECT ${i}`, i))
        const long: Entry[] = h.push([], entry('x'.repeat(9_000)))
        const huge: Entry[] = fill(60, (i) => entry('y'.repeat(7_000), i))
        return {
            dedupeLength: dedupe.length,
            dedupeTime: dedupe[0]!.executedAt,
            alternating: alternating2.map((e: Entry) => e.sql),
            manyLength: many.length,
            manyNewest: many[0]!.sql,
            longLength: long[0]!.sql.length,
            longTruncated: long[0]!.truncated,
            hugeBytes: huge.reduce((sum: number, e: Entry) => sum + h.entrySize(e), 0),
            summary: h.summarize(`SELECT\n  ${'a'.repeat(200)}`),
        }
    })
    expect(result.dedupeLength).toBe(1)
    expect(result.dedupeTime).toBe(2)
    expect(result.alternating).toEqual(['A', 'B', 'A'])
    expect(result.manyLength).toBe(100)
    expect(result.manyNewest).toBe('SELECT 129')
    expect(result.longLength).toBe(8_000)
    expect(result.longTruncated).toBe(true)
    expect(result.hugeBytes).toBeLessThanOrEqual(256 * 1024)
    expect(result.summary.endsWith('…')).toBe(true)
    expect(result.summary).not.toContain('\n')
})


type PanelEntry = {
    sql: string
    database: string
    executedAt: number
    durationMs: number
    rows: number
    truncated: boolean
}

const panelEntry = (sql: string, executedAt: number, extra: Partial<PanelEntry> = {}): PanelEntry =>
    ({ sql, database: 'viewer_test', executedAt, durationMs: 4, rows: 2, truncated: false, ...extra })

/**
 * The extension panel has no in-page query box: its History route lists the connection's saved
 * statements and previews the selected SQL for the host's SQL editor.
 */
test('the panel preview retains prior workspace records and opens SQL without running it', async ({ page }) => {
    const recent = panelEntry('SELECT id FROM runs ORDER BY id', 20)
    const legacy = panelEntry('SELECT * FROM legacy_runs', 10)
    await installPanelHost(page, { entries: [recent], previous: [legacy] })
    await page.goto(APP_ORIGIN + '/')

    // The connection's own history and the records saved before history was linked both survive.
    await expect(page.getByTestId('history-count')).toHaveText('1')
    await expect(page.getByTestId('history-item')).toContainText('SELECT id FROM runs')
    const previous = page.getByRole('button', { name: 'Previous history' })
    await expect(previous).toBeVisible()
    await previous.click()
    await expect(page.getByRole('heading', { name: 'Previous workspace history' })).toBeVisible()
    await expect(page.getByTestId('history-item')).toContainText('SELECT * FROM legacy_runs')
    await page.getByTestId('history-preview-entry').click()
    await expect(page.getByTestId('history-preview')).toContainText('SELECT * FROM legacy_runs')
    // A prior record always copies; it has no connection to open a statement for.
    await expect(page.getByRole('button', { name: 'Open in SQL Editor' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Copy SQL' })).toBeVisible()

    // Back to the current connection's list, which previews and opens without executing.
    await page.getByRole('button', { name: 'Back to recent queries' }).click()
    await page.getByTestId('history-preview-entry').click()
    await expect(page.getByTestId('history-preview')).toContainText('SELECT id FROM runs')
    await page.getByTestId('history-open-sql').click()

    const calls = await page.evaluate(() => (window as any).__hostCalls as { path: string, body?: { prefill?: string } }[])
    const opened = calls.filter((call) => call.path === '/openNativeQuery')
    expect(opened).toHaveLength(1)
    expect(opened[0]!.body?.prefill).toBe(recent.sql)
    // Opening the preview is a prefill only: no statement was sent to the database.
    expect(calls.filter((call) => call.path === '/query')).toHaveLength(0)
})

test('the panel keeps search, delete with undo and clear', async ({ page }) => {
    await installPanelHost(page, { entries: [panelEntry('SELECT id FROM runs', 30), panelEntry('SELECT * FROM jobs', 20)] })
    await page.goto(APP_ORIGIN + '/')
    await expect(page.getByTestId('history-item')).toHaveCount(2)

    // Filtering is client-side and offers a way back to the whole list.
    await page.getByTestId('history-filter').fill('SELECT id')
    await expect(page.getByTestId('history-item')).toHaveCount(1)
    await expect(page.getByTestId('history-match')).toContainText('1 / 2')
    await page.getByTestId('history-filter').fill('nothing matches this')
    await expect(page.getByTestId('history-no-match')).toBeVisible()
    await page.getByTestId('history-clear-filter').click()
    await expect(page.getByTestId('history-item')).toHaveCount(2)

    // Deleting is written to the connection's history and can be undone into the same position.
    await page.getByTestId('history-delete').first().click()
    await expect(page.getByTestId('history-item')).toHaveCount(1)
    await expect(page.getByTestId('history-undo')).toBeVisible()
    await page.getByTestId('history-undo-button').click()
    await expect(page.getByTestId('history-item')).toHaveCount(2)
    await expect(page.getByTestId('history-item').first()).toContainText('SELECT id FROM runs')

    // Clearing asks first; cancelling keeps everything, confirming empties the list.
    await page.getByTestId('history-clear').click()
    await page.getByTestId('history-clear-cancel').click()
    await expect(page.getByTestId('history-item')).toHaveCount(2)
    await page.getByTestId('history-clear').click()
    await page.getByTestId('history-clear-confirm').click()
    await expect(page.getByTestId('history-empty')).toBeVisible()
    await expect(page.getByTestId('history-count')).toHaveText('0')
})

test('a truncated panel entry is copied instead of opened', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: APP_ORIGIN })
    const truncated = panelEntry(`SELECT * FROM runs WHERE payload LIKE '%${'x'.repeat(200)}%'`, 40, { truncated: true })
    await installPanelHost(page, { entries: [truncated] })
    await page.goto(APP_ORIGIN + '/')

    await expect(page.getByTestId('history-item')).toContainText('truncated')
    await page.getByTestId('history-preview-entry').click()
    // A statement saved only in part cannot be opened as a runnable document; it is copied whole.
    await expect(page.getByTestId('history-preview')).toContainText('Only the first 8,000 characters were saved.')
    await expect(page.getByTestId('history-open-sql')).toHaveCount(0)
    await page.getByRole('button', { name: 'Copy SQL' }).click()
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(truncated.sql)
})
