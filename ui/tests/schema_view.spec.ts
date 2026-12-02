import { test, expect } from '@playwright/test'
import type { Page } from '@playwright/test'
import path from 'node:path'
import { exec, gotoApp, seed } from './helpers'

const APP_ORIGIN = 'http://localhost:5173'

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

/**
 * Opens the structure view the way the Explorer does: the extension host answers `/session` with the
 * schema route and the object name. The legacy Table mode's Schema tab is gone.
 */
const openSchema = async (page: Page, tableName?: 'view') => {
    await seedSchemaFixture(page, tableName)
    const name = tableName ?? 'schema_test'
    const session = await sessionReply(page, { tab: 'schema', tableName: name })
    await page.route('http://localhost:8080/session', route => route.fulfill({
        status: 200,
        contentType: 'application/octet-stream',
        body: session,
    }))
    await page.goto(APP_ORIGIN + '/')
    await expect(page.getByTestId('schema-view')).toBeVisible()
}

const scrollRegion = (page: Page) => page.getByTestId('schema-columns-scroll')

test('the schema view is one flat surface with columns, indexes and collapsed SQL', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: APP_ORIGIN })
    await gotoApp(page)
    await openSchema(page)

    // One title row: the object name and the Schema label, with the real Back action on the right.
    const title = page.getByTestId('schema-title')
    await expect(title).toContainText('schema_test')
    await expect(title).toContainText('Schema')
    const back = page.getByRole('button', { name: 'Back to viewer' })
    const [titleBox, backBox] = await Promise.all([title.boundingBox(), back.boundingBox()])
    expect(backBox!.x).toBeGreaterThan(titleBox!.x + titleBox!.width)
    expect(Math.abs(backBox!.y - titleBox!.y)).toBeLessThan(20)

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

    // Leaving the Explorer route returns to the standalone viewer's default route, Custom query.
    // This page is a development build (no VS Code API), so History is not the landing route here.
    await back.click()
    await expect(page.getByTestId('schema-view')).toHaveCount(0)
    await expect(page.getByTestId('mode-query')).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('empty-query')).toBeVisible()
    await expect(page.getByTestId('mode-table')).toHaveCount(0)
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

    // The Back action still sits on the single title row.
    const [titleBox, backBox] = await Promise.all([page.getByTestId('schema-title').boundingBox(), page.getByRole('button', { name: 'Back to viewer' }).boundingBox()])
    expect(Math.abs(backBox!.y - titleBox!.y)).toBeLessThan(20)
})

test('the Explorer route opens the same structure view and returns to the viewer', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: APP_ORIGIN })
    await gotoApp(page)
    await seedSchemaFixture(page)

    // VS Code opens the structure view by sending the session with `tab: "schema"` and the object name.
    const session = await sessionReply(page, { tab: 'schema', tableName: 'schema_explorer_view' })
    await page.route('http://localhost:8080/session', route => route.fulfill({
        status: 200,
        contentType: 'application/octet-stream',
        body: session,
    }))
    await page.goto(APP_ORIGIN + '/')
    await expect(page.getByTestId('schema-view')).toBeVisible()

    await expect(page.getByTestId('schema-title')).toContainText('schema_explorer_view')
    const columnsTable = page.getByRole('table', { name: 'Columns' })
    await expect(columnsTable.locator('tbody tr')).toHaveCount(2)
    await expect(columnsTable.getByRole('cell', { name: 'id', exact: true })).toBeVisible()
    await expect(columnsTable.getByRole('cell', { name: 'value', exact: true })).toBeVisible()
    await expect(page.getByText('No indexes')).toBeVisible()

    // `SHOW CREATE VIEW` arrives through the existing path, so the definition and Copy SQL work.
    await expect(page.getByTestId('schema-sql')).toBeHidden()
    await page.getByRole('button', { name: 'CREATE VIEW' }).click()
    await expect(page.getByTestId('schema-sql')).toContainText('VIEW `schema_explorer_view`')
    await page.getByRole('button', { name: 'Copy SQL' }).click()
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('VIEW `schema_explorer_view`')

    await page.getByRole('button', { name: 'Back to viewer' }).click()
    await expect(page.getByTestId('mode-query')).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('empty-query')).toBeVisible()
    await expect(page.getByTestId('schema-view')).toHaveCount(0)
    await expect(page.getByTestId('mode-table')).toHaveCount(0)
})
