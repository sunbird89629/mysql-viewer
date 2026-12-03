import { test, expect } from '@playwright/test'
import type { Page } from '@playwright/test'
import path from 'node:path'
import { exec, gotoApp, seed } from './helpers'

const APP_ORIGIN = 'http://localhost:5173'
const MSGPACK_URL = APP_ORIGIN + '/@fs' + path.resolve(__dirname, '..', '..', 'shared', 'msgpack.ts')

/** Packs a session reply with the webview's own msgpack settings, through the Vite module graph. */
const sessionReply = async (page: Page, session: unknown) => {
    const source = '/@fs' + path.resolve(__dirname, '..', '..', 'shared', 'msgpack.ts')
    const bytes = await page.evaluate(async ([url, value]) => {
        const load = new Function('u', 'return import(u)') as (u: string) => Promise<{ packr: { pack: (input: unknown) => Uint8Array } }>
        const { packr } = await load(url)
        return Array.from(packr.pack(value))
    }, [source, session] as const)
    return Buffer.from(bytes)
}

type Session = { tab: 'history' | 'schema', tableName?: string }

/**
 * The VS Code webview host stand-in: it answers `/session` with the announced route and forwards
 * every database request to the development server, so the structure page reads real metadata.
 */
const installHost = async (page: Page, session: Session) => {
    await page.addInitScript(({ msgpackURL, session }) => {
        const load = new Function('u', 'return import(u)') as (u: string) => Promise<{ packr: { pack: (value: unknown) => Uint8Array } }>
        window.acquireVsCodeApi = () => ({
            getState: () => undefined,
            setState: () => undefined,
            postMessage: async (message: { requestId: number, path: string, body?: Uint8Array }) => {
                const { packr } = await load(msgpackURL)
                const reply = (value: unknown) => window.postMessage({ type: 'sqlite3-editor-server', requestId: message.requestId, body: packr.pack(value) }, '*')
                if (message.path === '/session') { reply({ database: 'viewer_test', ...session }); return }
                if (message.path === '/downloadState') { reply({}); return }
                if (message.path === '/readQueryHistory') { reply([]); return }
                if (message.path === '/viewerReady' || message.path === '/openNativeQuery') { reply(null); return }
                const res = await fetch('http://localhost:8080' + message.path, {
                    method: 'POST',
                    body: message.body,
                    headers: { 'Content-Type': 'application/octet-stream' },
                }).catch((error: unknown) => {
                    window.postMessage({ type: 'sqlite3-editor-server', requestId: message.requestId, err: String(error) }, '*')
                    return undefined
                })
                if (res === undefined) { return }
                if (!res.ok) {
                    window.postMessage({ type: 'sqlite3-editor-server', requestId: message.requestId, err: await res.text() }, '*')
                    return
                }
                window.postMessage({ type: 'sqlite3-editor-server', requestId: message.requestId, body: new Uint8Array(await res.arrayBuffer()) }, '*')
            },
        })
    }, { msgpackURL: MSGPACK_URL, session })
}

const seedSchemaFixture = async (page: Page, tableName: 'schema_test' | 'view' = 'schema_test') => {
    await exec(page, 'DROP VIEW IF EXISTS `schema_explorer_view`')
    await seed(page, tableName, [
        "`id` varchar(36) NOT NULL",
        "`value` varchar(64) NOT NULL DEFAULT ''",
        "`a_rather_long_column_name_for_horizontal_scrolling` varchar(255) DEFAULT NULL",
        "`payload` text",
        "PRIMARY KEY (`id`)",
        "UNIQUE KEY `schema_test_unique` (`value`, `a_rather_long_column_name_for_horizontal_scrolling`(12))",
        "KEY `schema_test_value_prefix` (`value`(8))",
        "FULLTEXT KEY `schema_test_fulltext` (`payload`)",
    ].join(", "), ['id', 'value', 'a_rather_long_column_name_for_horizontal_scrolling', 'payload'])
    await exec(page, 'CREATE VIEW `schema_explorer_view` AS SELECT `id`, `value` FROM `' + tableName + '`')
}

/** Opens the structure view the way the extension does: `/session` announces the schema route. */
const openSchema = async (page: Page, tableName: 'schema_test' | 'view' = 'schema_test') => {
    await seedSchemaFixture(page, tableName)
    await installHost(page, { tab: 'schema', tableName })
    await page.goto(APP_ORIGIN + '/')
    await expect(page.getByTestId('schema-view')).toBeVisible()
}

const scrollRegion = (page: Page) => page.getByTestId('schema-columns-scroll')

test('the schema view is one flat surface with columns, indexes and collapsed SQL', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: APP_ORIGIN })
    await gotoApp(page)
    await openSchema(page)

    // One title row: the object name and the Schema label. The host switches routes, so the panel
    // does not offer a Back action of its own.
    const title = page.getByTestId('schema-title')
    await expect(title).toContainText('schema_test')
    await expect(title).toContainText('Schema')
    await expect(page.getByRole('button', { name: 'Back to viewer' })).toHaveCount(0)
    // The schema route never renders History first.
    await expect(page.getByTestId('history-view')).toHaveCount(0)
    await expect(page.getByRole('tablist')).toHaveCount(0)
    await expect(page.getByTestId('custom-query-input')).toHaveCount(0)
    await expect(page.getByTestId('mode-table')).toHaveCount(0)

    // The Explorer route keeps its Data grid above the structure sections.
    await expect(page.getByTestId('schema-data')).toBeVisible()
    await expect(page.getByRole('table', { name: 'Data', exact: true })).toBeVisible()

    // Columns come from information_schema, so types and keys match the server.
    const columnsTable = page.getByRole('table', { name: 'Columns' })
    await expect(columnsTable.getByRole('columnheader')).toHaveText(['#', 'Name', 'Type', 'Null', 'Default', 'Key', 'Extra'])
    await expect(columnsTable.locator('tbody tr')).toHaveCount(4)
    await expect(columnsTable.getByRole('cell', { name: 'varchar(36)', exact: true })).toBeVisible()
    await expect(columnsTable.getByRole('cell', { name: 'varchar(64)', exact: true })).toBeVisible()
    await expect(columnsTable.getByRole('cell', { name: 'a_rather_long_column_name_for_horizontal_scrolling', exact: true })).toBeVisible()
    await expect(columnsTable.getByRole('cell', { name: 'PRI', exact: true })).toBeVisible()

    // The index list keeps the real metadata: primary, unique, prefix length and access method.
    const indexesTable = page.getByRole('table', { name: 'Indexes' })
    await expect(indexesTable.getByRole('columnheader')).toHaveText(['Name', 'Columns', 'Kind'])
    const indexRows = indexesTable.locator('tbody tr')
    await expect(indexRows).toHaveCount(4)
    await expect(indexesTable.getByRole('row', { name: /PRIMARY/ })).toContainText('id')
    await expect(indexesTable.getByRole('row', { name: /PRIMARY/ })).toContainText('Primary key')
    const unique = indexesTable.getByRole('row', { name: /schema_test_unique/ })
    await expect(unique).toContainText('value, a_rather_long_column_name_for_horizontal_scrolling(12)')
    await expect(unique).toContainText('Unique')
    const prefix = indexesTable.getByRole('row', { name: /schema_test_value_prefix/ })
    await expect(prefix).toContainText('value(8)')
    await expect(prefix).toContainText('Index')
    const fulltext = indexesTable.getByRole('row', { name: /schema_test_fulltext/ })
    await expect(fulltext).toContainText('payload')
    await expect(fulltext).toContainText('Index · FULLTEXT')

    // The surface is flat: no bordered or tinted card around each section. The Explorer route adds
    // the Data section first, so the four sections are Data, Columns, Indexes and the SQL definition.
    const sections = page.locator('[data-testid="schema-view"] .schema-section')
    await expect(sections).toHaveCount(4)
    const surfaces = await sections.evaluateAll(elements => elements.map(element => {
        const style = getComputedStyle(element)
        return { background: style.backgroundColor, radius: style.borderTopLeftRadius, border: style.borderTopWidth }
    }))
    expect(surfaces.every(({ background, radius }) => background === 'rgba(0, 0, 0, 0)' && radius === '0px')).toBe(true)
    expect(surfaces[1]!.border).toBe('1px')
    expect(surfaces[2]!.border).toBe('1px')
    expect(surfaces[3]!.border).toBe('1px')

    // SQL starts collapsed, but Copy SQL is available and leaves the section collapsed.
    const sql = page.getByTestId('schema-sql')
    await expect(sql).toBeHidden()
    await expect(page.getByRole('button', { name: 'Wrap: On' })).toHaveCount(0)
    const copy = page.getByRole('button', { name: 'Copy SQL' })
    await expect(copy).toBeEnabled()
    await copy.click()
    await expect(page.locator('.schema-copy-status')).toHaveText('SQL copied to clipboard')
    const copied = await page.evaluate(() => navigator.clipboard.readText())
    expect(copied).toContain('CREATE TABLE `schema_test`')
    expect(copied).toContain('schema_test_fulltext')
    expect(copied).toContain('`a_rather_long_column_name_for_horizontal_scrolling` varchar(255)')
    await expect(sql).toBeHidden()

    // Expanding shows the definition and the Wrap control; the clipboard still gets the whole SQL.
    await page.getByRole('button', { name: 'CREATE TABLE' }).click()
    await expect(sql).toBeVisible()
    await expect(sql).toHaveClass(/schema-sql-wrap/)
    const wrap = page.getByRole('button', { name: 'Wrap: On' })
    await expect(wrap).toHaveAttribute('aria-pressed', 'true')
    await wrap.click()
    await expect(sql).toHaveClass(/schema-sql-nowrap/)
    await expect(page.getByRole('button', { name: 'Wrap: Off' })).toHaveAttribute('aria-pressed', 'false')
    await page.getByRole('button', { name: 'Copy SQL' }).click()
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(copied)

    // Collapsing hides the definition and the Wrap control again.
    await page.getByRole('button', { name: 'CREATE TABLE' }).click()
    await expect(sql).toBeHidden()
    await expect(page.getByRole('button', { name: 'Wrap: Off' })).toHaveCount(0)

    // The index list is read-only: no delete action exists.
    await expect(page.getByRole('button', { name: 'Delete…' })).toHaveCount(0)
})

test('a narrow panel scrolls only the columns table, with the keyboard', async ({ page }) => {
    await gotoApp(page)
    await openSchema(page, 'view')
    await expect(page.getByRole('button', { name: 'CREATE TABLE' })).toBeVisible()
    await page.setViewportSize({ width: 420, height: 800 })

    // The page itself stays inside the panel while the column table keeps its full width.
    const fits = await page.locator('[data-testid="schema-view"], .schema-section, .schema-titlebar').evaluateAll(elements =>
        elements.every(element => element.getBoundingClientRect().right <= window.innerWidth + 1))
    expect(fits).toBe(true)
    const region = scrollRegion(page)
    await expect(region).toHaveAttribute('tabindex', '0')
    await expect(region).toHaveAttribute('role', 'region')
    await expect(region).toHaveAttribute('aria-label', 'Columns, 4 rows, scrolls horizontally')
    const widths = await region.evaluate(element => ({ client: element.clientWidth, scroll: element.scrollWidth }))
    expect(widths.scroll).toBeGreaterThan(widths.client)

    // The scroll box is a keyboard stop, not just a mouse target.
    await region.focus()
    expect(await region.evaluate(element => element === document.activeElement)).toBe(true)
    await page.keyboard.press('ArrowRight')
    await expect.poll(() => region.evaluate(element => element.scrollLeft)).toBeGreaterThan(0)

    // The title stays on one row without a Back action.
    await expect(page.getByTestId('schema-title')).toContainText('view')
    await expect(page.getByRole('button', { name: 'Back to viewer' })).toHaveCount(0)
})

test('the host can switch objects in the standalone Schema tab', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: APP_ORIGIN })
    await gotoApp(page)
    await openSchema(page)

    // The same session opens its view through `SHOW CREATE VIEW`; the view has no indexes.
    await expect(page.getByTestId('schema-title')).toContainText('schema_test')
    await page.getByRole('button', { name: 'CREATE TABLE' }).click()
    await expect(page.getByTestId('schema-sql')).toContainText('CREATE TABLE')

    // Opening an object from the Explorer updates the existing Schema tab.
    await page.evaluate(() => window.postMessage({ type: 'sqlite3-editor-viewer-tab', tab: 'schema', tableName: 'schema_explorer_view' }, '*'))
    await expect(page.getByTestId('schema-title')).toContainText('schema_explorer_view')
    const columnsTable = page.getByRole('table', { name: 'Columns' })
    await expect(columnsTable.locator('tbody tr')).toHaveCount(2)
    await expect(columnsTable.getByRole('cell', { name: 'id', exact: true })).toBeVisible()
    await expect(columnsTable.getByRole('cell', { name: 'value', exact: true })).toBeVisible()
    await expect(page.getByText('No indexes')).toBeVisible()
    await expect(page.getByTestId('history-view')).toHaveCount(0)

    // `SHOW CREATE VIEW` arrives through the existing path, so the definition and Copy SQL work.
    await expect(page.getByTestId('schema-sql')).toBeHidden()
    await page.getByRole('button', { name: 'CREATE VIEW' }).click()
    await expect(page.getByTestId('schema-sql')).toContainText('VIEW `schema_explorer_view`')
    await page.getByRole('button', { name: 'Copy SQL' }).click()
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('VIEW `schema_explorer_view`')
})

test('the standalone development build still opens the schema route and returns to Custom query', async ({ page }) => {
    await gotoApp(page)
    await seedSchemaFixture(page)

    // The development build has no host: the session comes from the development server route.
    const session = await sessionReply(page, { tab: 'schema', tableName: 'schema_test' })
    await page.route('http://localhost:8080/session', route => route.fulfill({
        status: 200,
        contentType: 'application/octet-stream',
        body: session,
    }))
    await page.goto(APP_ORIGIN + '/')
    await expect(page.getByTestId('schema-view')).toBeVisible()
    await expect(page.getByTestId('schema-title')).toContainText('schema_test')

    // Only the isolated development tool needs an in-page way back to its Custom query tab.
    await page.getByRole('button', { name: 'Back to viewer' }).click()
    await expect(page.getByTestId('schema-view')).toHaveCount(0)
    await expect(page.getByTestId('mode-query')).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('empty-query')).toBeVisible()
})
