import { test, expect } from '@playwright/test'
import type { Page } from '@playwright/test'
import path from 'node:path'
import { exec, gotoApp, numberedRows, seed } from './helpers'

const APP_ORIGIN = 'http://localhost:5173'
const MSGPACK_URL = APP_ORIGIN + '/@fs' + path.resolve(__dirname, '..', '..', 'shared', 'msgpack.ts')
// The grid handles both platform chords; Control+C is the portable way to dispatch the key event.
const COPY_CHORD = 'Control+C'

/** Every fixture has its own name so these tests cannot collide with the query viewer suite. */
const FIXTURE = {
    paging: 'schema_data_paging',
    empty: 'schema_data_empty',
    failed: 'schema_data_error',
    long: 'schema_data_long',
    switchA: 'schema_data_switch_a',
    switchB: 'schema_data_switch_b',
    browser: 'schema_data_browser',
} as const

/**
 * Packs a session reply with the webview's own msgpack settings, through the Vite module graph.
 * This is the exact shape the extension host sends before the viewer boots.
 */
const sessionReply = async (page: Page, session: unknown) => {
    const bytes = await page.evaluate(async ([url, value]) => {
        const load = new Function('u', 'return import(u)') as (u: string) => Promise<{ packr: { pack: (input: unknown) => Uint8Array } }>
        const { packr } = await load(url)
        return Array.from(packr.pack(value))
    }, [MSGPACK_URL, session] as const)
    return Buffer.from(bytes)
}

/**
 * A small stand-in for the extension host. It answers `/session` with the schema route and forwards
 * every other request to the development server, so the fixtures and reads stay real. Read-only cell
 * snapshots are recorded instead of opening an editor tab, which makes the captured content
 * inspectable; `__switchSchema` posts the same message VS Code sends when another object is opened.
 */
const installHost = async (page: Page, session: Buffer) => {
    await page.addInitScript(({ session, msgpackURL }) => {
        const calls: { path: string, body: unknown }[] = []
        const win = window as any
        win.__hostCalls = calls
        win.__switchSchema = (tableName: string) => {
            window.postMessage({ type: 'sqlite3-editor-viewer-tab', tab: 'schema', tableName }, '*')
        }
        const reply = (requestId: number, body: Uint8Array) => {
            window.postMessage({ type: 'sqlite3-editor-server', requestId, body }, '*')
        }
        const load = new Function('u', 'return import(u)') as (u: string) => Promise<{ packr: { pack: (value: unknown) => Uint8Array }, unpackr: { unpack: (value: Uint8Array) => unknown } }>
        const replyValue = async (requestId: number, value: unknown) => {
            const { packr } = await load(msgpackURL)
            reply(requestId, packr.pack(value))
        }
        const boot = Uint8Array.from(session)
        win.acquireVsCodeApi = () => ({
            getState: () => undefined,
            setState: () => undefined,
            postMessage: async (message: { requestId: number, path: string, body?: Uint8Array }) => {
                const call: { path: string, body: unknown } = { path: message.path, body: message.body === undefined ? undefined : Array.from(message.body) }
                if (message.path === '/session') { calls.push(call); reply(message.requestId, boot); return }
                if (message.path === '/readQueryHistory') { await replyValue(message.requestId, []); return }
                if (message.path === '/viewerReady' || message.path === '/openNativeQuery' || message.path === '/openRowInEditor') {
                    calls.push(call)
                    await replyValue(message.requestId, null)
                    return
                }
                if (message.path === '/openCellInEditor' || message.path === '/copyCellText') {
                    // The production path sends the whole value here; decode it before recording the
                    // call so a test that sees the call can read the content without another wait.
                    const { unpackr } = await load(msgpackURL)
                    call.body = unpackr.unpack(Uint8Array.from(message.body!))
                    calls.push(call)
                    if (message.path === '/copyCellText') {
                        await navigator.clipboard.writeText((call.body as { text: string }).text)
                    }
                    await replyValue(message.requestId, null)
                    return
                }
                calls.push(call)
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
                reply(message.requestId, new Uint8Array(await res.arrayBuffer()))
            },
        })
    }, { session: Array.from(session), msgpackURL: MSGPACK_URL })
}

/** Loads the app with the Explorer structure route after the fixtures already exist. */
const openExplorerSchema = async (page: Page, tableName: string) => {
    const session = await sessionReply(page, { tab: 'schema', tableName })
    await installHost(page, session)
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(APP_ORIGIN + '/')
    const region = page.getByTestId('schema-data')
    try {
        await expect(region).toBeVisible({ timeout: 5_000 })
    } catch (error) {
        const calls = await page.evaluate(() => (window as any).__hostCalls?.map((call: { path: string }) => call.path))
        throw new Error(`Schema bootstrap failed. Host calls: ${JSON.stringify(calls)}. Page errors: ${errors.join('; ')}. Body: ${await page.locator('body').innerText()}`, { cause: error })
    }
    return region
}

/** The page indicator is unique inside the Data area. */
const pageOf = (region: ReturnType<Page['getByTestId']>) => region.getByText(/^Page \d+$/)

const openShell = async (page: Page, tableName: keyof typeof FIXTURE) => {
    await exec(page, `DROP TABLE IF EXISTS \`${FIXTURE[tableName]}\``)
}

test('the Explorer data grid sits before Columns and pages 23 rows 10 / 10 / 3', async ({ page }) => {
    await gotoApp(page)
    await openShell(page, 'paging')
    await seed(page, FIXTURE.paging, '`id` INT PRIMARY KEY, `name` VARCHAR(64) NOT NULL', ['id', 'name'],
        numberedRows(23, (i) => `data ${i}`))

    const queries: string[] = []
    page.on('request', (request) => {
        if (!request.url().endsWith(':8080/query')) { return }
        const body = request.postDataBuffer()?.toString('latin1') ?? request.postData() ?? ''
        if (body.includes(FIXTURE.paging) && !body.includes('information_schema')) { queries.push(body) }
    })

    const region = await openExplorerSchema(page, FIXTURE.paging)
    const table = region.getByRole('table', { name: 'Data', exact: true })

    // The section is reachable by role and sits between the title and Columns in document order.
    await expect(page.getByRole('region', { name: 'Data', exact: true })).toBeVisible()
    await expect(region.getByRole('heading', { name: 'Data', exact: true })).toBeVisible()
    await expect(table).toBeVisible()
    expect(await page.evaluate(() => {
        const data = document.querySelector('[data-testid="schema-data"]')
        const columns = document.querySelector('table[aria-label="Columns"]')
        return data !== null && columns !== null
            && (data.compareDocumentPosition(columns) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
    })).toBe(true)

    // Columns keep the schema order, including the row-number gutter as a row header.
    await expect(table.locator('thead th')).toHaveText(['#', 'id', 'name'])
    await expect(table.locator('tbody tr')).toHaveCount(10)
    await expect(table.getByRole('cell', { name: 'data 1', exact: true })).toBeVisible()
    await expect(table.getByRole('cell', { name: 'data 10', exact: true })).toBeVisible()
    await expect(table.getByRole('cell', { name: 'data 11', exact: true })).toHaveCount(0)

    const previous = region.getByRole('button', { name: 'Previous', exact: true })
    const next = region.getByRole('button', { name: 'Next', exact: true })
    await expect(pageOf(region)).toHaveText('Page 1')
    await expect(region.getByText('Rows 1–10', { exact: true })).toBeVisible()
    await expect(previous).toBeDisabled()
    await expect(next).toBeEnabled()

    // Page 2 asks for the lookahead row, so Next stays enabled even though it shows only ten rows.
    await next.click()
    await expect(pageOf(region)).toHaveText('Page 2')
    await expect(region.getByText('Rows 11–20', { exact: true })).toBeVisible()
    await expect(table.locator('tbody tr')).toHaveCount(10)
    await expect(table.getByRole('cell', { name: 'data 11', exact: true })).toBeVisible()
    await expect(table.getByRole('cell', { name: 'data 20', exact: true })).toBeVisible()
    await expect(table.getByRole('cell', { name: 'data 21', exact: true })).toHaveCount(0)
    await expect(previous).toBeEnabled()
    await expect(next).toBeEnabled()

    // The last page shows the three remaining rows and has no next page.
    await next.click()
    await expect(pageOf(region)).toHaveText('Page 3')
    await expect(region.getByText('Rows 21–23', { exact: true })).toBeVisible()
    await expect(table.locator('tbody tr')).toHaveCount(3)
    await expect(table.getByRole('cell', { name: 'data 21', exact: true })).toBeVisible()
    await expect(table.getByRole('cell', { name: 'data 23', exact: true })).toBeVisible()
    await expect(previous).toBeEnabled()
    await expect(next).toBeDisabled()

    // Back at the first page, Previous is disabled again.
    await previous.click()
    await expect(pageOf(region)).toHaveText('Page 2')
    await previous.click()
    await expect(pageOf(region)).toHaveText('Page 1')
    await expect(region.getByText('Rows 1–10', { exact: true })).toBeVisible()
    await expect(previous).toBeDisabled()

    // Paging reads 11 rows at a time and never runs COUNT(*): the total is not needed.
    expect(queries.some((body) => body.includes('LIMIT 11'))).toBe(true)
    expect(queries.every((body) => !body.includes('COUNT('))).toBe(true)
})

test('an empty object has an empty Data state while the structure stays readable', async ({ page }) => {
    await gotoApp(page)
    await openShell(page, 'empty')
    await seed(page, FIXTURE.empty, '`id` INT PRIMARY KEY, `name` VARCHAR(20)', ['id', 'name'])

    const region = await openExplorerSchema(page, FIXTURE.empty)
    const table = region.getByRole('table', { name: 'Data', exact: true })
    await expect(region.getByRole('status')).toHaveText('No records')
    await expect(pageOf(region)).toHaveText('Page 1')
    await expect(table.locator('tbody tr')).toHaveCount(0)
    await expect(region.getByRole('button', { name: 'Previous', exact: true })).toBeDisabled()
    await expect(region.getByRole('button', { name: 'Next', exact: true })).toBeDisabled()
    // No row range is claimed when there are no rows.
    await expect(region.getByText(/^Rows \d/)).toHaveCount(0)

    // The columns, indexes and SQL sections are untouched by the empty Data state.
    const columns = page.getByRole('table', { name: 'Columns', exact: true })
    await expect(columns.locator('tbody tr')).toHaveCount(2)
    await expect(page.getByRole('table', { name: 'Indexes' })).toContainText('PRIMARY')
    await expect(page.getByRole('button', { name: 'Copy SQL', exact: true })).toBeEnabled()
})

test('a failed Data read is isolated to the Data area and retries in place', async ({ page }) => {
    await gotoApp(page)
    await openShell(page, 'failed')
    await seed(page, FIXTURE.failed, '`id` INT PRIMARY KEY, `name` VARCHAR(20)', ['id', 'name'], [[1, 'first'], [2, 'second']])

    let failNextRead = true
    await page.route('http://localhost:8080/query', async (route) => {
        const body = route.request().postDataBuffer()?.toString('latin1') ?? route.request().postData() ?? ''
        if (failNextRead && body.includes('LIMIT 11') && body.includes(FIXTURE.failed)) {
            failNextRead = false
            await route.fulfill({
                status: 500,
                contentType: 'text/plain',
                headers: { 'Access-Control-Allow-Origin': '*' },
                body: 'Data read failed for the test',
            })
            return
        }
        await route.continue()
    })

    const region = await openExplorerSchema(page, FIXTURE.failed)
    const failure = region.getByRole('alert')
    // The failure text is the server's reason, shown inside the Data area.
    await expect(failure).toContainText('Data read failed for the test')

    // The rest of the structure is still there while the Data area reports the failure.
    const columns = page.getByRole('table', { name: 'Columns', exact: true })
    await expect(columns.locator('tbody tr')).toHaveCount(2)
    await expect(page.getByRole('table', { name: 'Indexes' })).toContainText('PRIMARY')
    await expect(page.getByRole('button', { name: 'Copy SQL', exact: true })).toBeEnabled()
    await expect(region.getByRole('table', { name: 'Data', exact: true }).locator('tbody tr')).toHaveCount(0)

    await failure.getByRole('button', { name: 'Retry', exact: true }).click()
    await expect(region.getByText('Rows 1–2', { exact: true })).toBeVisible()
    await expect(pageOf(region)).toHaveText('Page 1')
    await expect(region.getByRole('alert')).toHaveCount(0)
    await expect(region.getByRole('table', { name: 'Data', exact: true }).getByRole('cell', { name: 'second', exact: true })).toBeVisible()
})

test('TEXT and JSON previews copy and open the complete value', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: APP_ORIGIN })
    await gotoApp(page)
    await openShell(page, 'long')
    const longText = 'p'.repeat(3000)
    const longJson = JSON.stringify({ body: 'j'.repeat(3000) })
    await exec(page, `CREATE TABLE \`${FIXTURE.long}\` (\`id\` INT PRIMARY KEY, \`payload\` LONGTEXT, \`doc\` JSON, \`note\` VARCHAR(40))`)
    await exec(page, `INSERT INTO \`${FIXTURE.long}\` VALUES (1, ?, ?, ?)`, [longText, longJson, 'short'])

    const region = await openExplorerSchema(page, FIXTURE.long)
    const table = region.getByRole('table', { name: 'Data', exact: true })
    await expect(table.locator('thead th')).toHaveText(['#', 'id', 'payload', 'doc', 'note'])

    // Cells are reached through the table's own column order, not an implementation attribute.
    const firstRow = table.locator('tbody tr').first()
    const cell = (name: string) => firstRow.getByRole('cell').nth(['id', 'payload', 'doc', 'note'].indexOf(name))
    const payload = cell('payload')
    const doc = cell('doc')
    // The grid keeps a bounded preview and says that it is truncated.
    expect((await payload.innerText()).length).toBeLessThan(700)
    await expect(payload.getByText('Truncated', { exact: true })).toBeVisible()
    await expect(doc.getByText('Truncated', { exact: true })).toBeVisible()

    // Copying the selected cell reads the full TEXT value, not the 1024-character prefix.
    await payload.click()
    await expect(payload).toHaveAttribute('data-cell-selected', 'true')
    await payload.press(COPY_CHORD)
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(longText)

    // The same is true for JSON: the clipboard gets the complete serialized value.
    await doc.click()
    await doc.press(COPY_CHORD)
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('j'.repeat(100))
    const completeJson = await page.evaluate(() => navigator.clipboard.readText())
    expect(completeJson.length).toBeGreaterThan(2000)
    expect(completeJson).toContain('j'.repeat(100))

    // Double click opens the same complete JSON value in the read-only snapshot.
    await doc.dblclick()
    await expect.poll(() => page.evaluate(() => ((window as any).__hostCalls as { path: string }[])
        .filter((call) => call.path === '/openCellInEditor').length)).toBe(1)
    const opened = await page.evaluate(() => {
        const calls = (window as any).__hostCalls as { path: string, body: { content: string, column: string, table: string } }[]
        return calls.filter((call) => call.path === '/openCellInEditor').at(-1)!.body
    })
    expect(opened.column).toBe('doc')
    expect(opened.table).toBe(FIXTURE.long)
    expect(opened.content).toBe(completeJson)
})

test('opening another object starts at page 1 without the previous selection', async ({ page }) => {
    await gotoApp(page)
    await openShell(page, 'switchA')
    await exec(page, `DROP TABLE IF EXISTS \`${FIXTURE.switchB}\``)
    await seed(page, FIXTURE.switchA, '`id` INT PRIMARY KEY, `name` VARCHAR(40) NOT NULL', ['id', 'name'],
        numberedRows(23, (i) => `a ${i}`))
    await seed(page, FIXTURE.switchB, '`id` INT PRIMARY KEY, `name` VARCHAR(40) NOT NULL', ['id', 'name'],
        numberedRows(3, (i) => `b ${i}`))

    const region = await openExplorerSchema(page, FIXTURE.switchA)
    await expect(page.getByTestId('schema-title')).toContainText(FIXTURE.switchA)
    const firstTable = region.getByRole('table', { name: 'Data', exact: true })
    await region.getByRole('button', { name: 'Next', exact: true }).click()
    await expect(pageOf(region)).toHaveText('Page 2')
    const selected = firstTable.getByRole('cell', { name: 'a 11', exact: true })
    await selected.click()
    await expect(selected).toHaveAttribute('data-cell-selected', 'true')

    // This is the message the extension host posts when another table is opened in the explorer.
    await page.evaluate((tableName) => (window as any).__switchSchema(tableName), FIXTURE.switchB)
    await expect(page.getByTestId('schema-title')).toContainText(FIXTURE.switchB)
    await expect(page.getByTestId('schema-data')).toBeVisible()

    const switched = page.getByTestId('schema-data')
    const switchedTable = switched.getByRole('table', { name: 'Data', exact: true })
    await expect(pageOf(switched)).toHaveText('Page 1')
    await expect(switched.getByText('Rows 1–3', { exact: true })).toBeVisible()
    await expect(switchedTable.locator('tbody tr')).toHaveCount(3)
    await expect(switchedTable.getByRole('cell', { name: 'b 1', exact: true })).toBeVisible()
    await expect(switchedTable.getByRole('cell', { name: 'a 11', exact: true })).toHaveCount(0)
    // Selection and pagination belong to the old object and are not carried over.
    await expect(switched.locator('[data-cell-selected="true"]')).toHaveCount(0)
    await expect(switched.getByRole('button', { name: 'Previous', exact: true })).toBeDisabled()
})

test('Explorer navigation can keep an unexecuted Custom query draft', async ({ page }) => {
    await gotoApp(page)
    await seed(page, FIXTURE.browser, '`id` INT PRIMARY KEY', ['id'], [[1]])
    await openExplorerSchema(page, FIXTURE.browser)
    await page.getByRole('button', { name: 'Back to viewer', exact: true }).click()
    await page.getByTestId('mode-query').click()
    const draft = page.getByTestId('custom-query-input')
    const sql = 'SELECT 123 AS unsaved_draft'
    await draft.fill(sql)

    const switchToSchema = () => page.evaluate(name => (window as any).__switchSchema(name), FIXTURE.browser)
    await switchToSchema()
    const keepEditing = page.getByTestId('query-dialog > keep-editing')
    await expect(keepEditing).toBeVisible()
    await keepEditing.click()
    await expect(draft).toHaveValue(sql)
    await expect(page.getByTestId('schema-data')).toHaveCount(0)

    await switchToSchema()
    await page.getByTestId('query-dialog > keep-draft').click()
    await expect(page.getByTestId('schema-data')).toBeVisible()
    await page.getByRole('button', { name: 'Back to viewer', exact: true }).click()
    await expect(draft).toHaveValue(sql)
    await expect(page.getByTestId('empty-query')).toBeVisible()
})

test('Back to viewer leaves the Explorer route on History without a Table mode', async ({ page }) => {
    await gotoApp(page)
    await openShell(page, 'browser')
    await seed(page, FIXTURE.browser, '`id` INT PRIMARY KEY, `name` VARCHAR(40)', ['id', 'name'],
        numberedRows(12, (i) => `browser ${i}`))

    // The Explorer schema route is the only place that browses a table's rows, and its Data grid is there.
    const region = await openExplorerSchema(page, FIXTURE.browser)
    await expect(region.getByRole('table', { name: 'Data', exact: true }).locator('tbody tr')).toHaveCount(10)

    // Back to viewer is the same viewer the Explorer's open action lands on: History is the default
    // route now that the legacy Table mode is removed, and no Data grid or Table entry is left behind.
    await page.getByRole('button', { name: 'Back to viewer' }).click()
    await expect(page.getByTestId('schema-view')).toHaveCount(0)
    await expect(page.getByTestId('schema-data')).toHaveCount(0)
    await expect(page.getByTestId('history-button')).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('history-view')).toBeVisible()
    await expect(page.getByTestId('mode-table')).toHaveCount(0)
})
