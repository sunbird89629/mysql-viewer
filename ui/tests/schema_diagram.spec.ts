import { test, expect } from '@playwright/test'
import type { Page } from '@playwright/test'
import path from 'node:path'
import { exec, gotoApp } from './helpers'

const APP_ORIGIN = 'http://localhost:5173'
const MSGPACK_URL = APP_ORIGIN + '/@fs' + path.resolve(__dirname, '..', '..', 'shared', 'msgpack.ts')
const METADATA_URL = APP_ORIGIN + '/@fs' + path.resolve(__dirname, '..', '..', 'shared', 'mysql-metadata.ts')

/**
 * The fixtures the diagram is expected to show:
 *
 * - `diagram_orders` has one edge to `diagram_customer` and one to `diagram_item`.
 * - `diagram_order_items` has a two-column primary key and an edge to `diagram_orders`.
 * - `diagram_shipment` declares a composite foreign key to `diagram_order_items`.
 * - `diagram_employee` references itself: an edge whose source and target are the same node.
 * - `diagram_audit` declares no foreign key at all, so it is the isolated table.
 *
 * Every name shares the `diagram_` prefix, so the fixture can be dropped without touching tables
 * other spec files leave in the shared database.
 */
const TABLES = ['diagram_audit', 'diagram_shipment', 'diagram_employee', 'diagram_order_items', 'diagram_orders', 'diagram_item', 'diagram_customer']

const seedDiagramFixture = async (page: Page) => {
    await exec(page, 'DROP VIEW IF EXISTS `diagram_orders_view`')
    for (const table of TABLES) { await exec(page, `DROP TABLE IF EXISTS \`${table}\``) }
    await exec(page, 'CREATE TABLE `diagram_customer` (`id` int NOT NULL, `name` varchar(64) NOT NULL, PRIMARY KEY (`id`))')
    await exec(page, 'CREATE TABLE `diagram_item` (`id` int NOT NULL, `sku` varchar(64) NOT NULL, PRIMARY KEY (`id`), UNIQUE KEY `diagram_item_sku` (`sku`))')
    await exec(page, 'CREATE TABLE `diagram_orders` (' +
        '`id` int NOT NULL, `customer_id` int NOT NULL, `item_id` int DEFAULT NULL, ' +
        'PRIMARY KEY (`id`), ' +
        'CONSTRAINT `diagram_orders_customer_fk` FOREIGN KEY (`customer_id`) REFERENCES `diagram_customer` (`id`), ' +
        'CONSTRAINT `diagram_orders_item_fk` FOREIGN KEY (`item_id`) REFERENCES `diagram_item` (`id`))')
    // A view has a structure page but is not a base table, so it has no node and no edge.
    await exec(page, 'CREATE VIEW `diagram_orders_view` AS SELECT `id`, `customer_id` FROM `diagram_orders`')
    await exec(page, 'CREATE TABLE `diagram_order_items` (' +
        '`order_id` int NOT NULL, `line_no` int NOT NULL, `item_id` int NOT NULL, ' +
        'PRIMARY KEY (`order_id`, `line_no`), ' +
        'CONSTRAINT `diagram_order_items_order_fk` FOREIGN KEY (`order_id`) REFERENCES `diagram_orders` (`id`), ' +
        'CONSTRAINT `diagram_order_items_item_fk` FOREIGN KEY (`item_id`) REFERENCES `diagram_item` (`id`))')
    // The primary key of `diagram_order_items` is the index the composite reference needs.
    await exec(page, 'CREATE TABLE `diagram_shipment` (' +
        '`id` int NOT NULL, `order_id` int NOT NULL, `line_no` int NOT NULL, ' +
        'PRIMARY KEY (`id`), ' +
        'CONSTRAINT `diagram_shipment_line_fk` FOREIGN KEY (`order_id`, `line_no`) REFERENCES `diagram_order_items` (`order_id`, `line_no`))')
    await exec(page, 'CREATE TABLE `diagram_employee` (' +
        '`id` int NOT NULL, `manager_id` int DEFAULT NULL, ' +
        'PRIMARY KEY (`id`), ' +
        'CONSTRAINT `diagram_employee_manager_fk` FOREIGN KEY (`manager_id`) REFERENCES `diagram_employee` (`id`))')
    await exec(page, 'CREATE TABLE `diagram_audit` (`id` int NOT NULL, `message` varchar(64) DEFAULT NULL, PRIMARY KEY (`id`))')
}

type Session = { tab: 'diagram', focusTable?: string }

/**
 * The VS Code webview host stand-in, following `schema_view.spec.ts`: it answers `/session` with the
 * announced route, forwards database requests to the development server, and records the calls the
 * webview makes so a test can check the host request behind an action such as Open Schema.
 *
 * `/diagram` is the host's own read (the extension builds it from `getSchemaDiagram`), so the stand-in
 * computes it with the same shared function over the development server's `/query` transport. That
 * keeps the rendered diagram backed by the fixtures in MySQL rather than by a hard-coded payload.
 */
const installHost = async (page: Page, session: Session) => {
    await page.addInitScript(({ msgpackURL, metadataURL, session }) => {
        type Module = { packr: { pack: (value: unknown) => Uint8Array }, unpackr: { unpack: (value: Uint8Array) => unknown } }
        const calls: { path: string, body?: unknown }[] = []
        const win = window as any
        win.__hostCalls = calls
        const load = new Function('u', 'return import(u)') as (u: string) => Promise<Module>
        const send = async (requestId: number, value: unknown) => {
            const { packr } = await load(msgpackURL)
            window.postMessage({ type: 'sqlite3-editor-server', requestId, body: packr.pack(value) }, '*')
        }
        const fail = async (requestId: number, message: unknown) => {
            window.postMessage({ type: 'sqlite3-editor-server', requestId, err: String(message) }, '*')
        }
        /** Runs one read-only statement through the development server's `/query` mirror. */
        const query = async (sql: string, params: string[]) => {
            const { packr, unpackr } = await load(msgpackURL)
            const res = await fetch('http://localhost:8080/query', {
                method: 'POST',
                body: packr.pack({ query: sql, params, mode: 'r' }),
                headers: { 'Content-Type': 'application/octet-stream' },
            })
            if (!res.ok) { throw new Error(await res.text()) }
            return unpackr.unpack(new Uint8Array(await res.arrayBuffer()))
        }
        const diagram = async () => {
            const metadata = await load(metadataURL) as unknown as {
                getSchemaDiagram: (query: (sql: string, params: string[]) => Promise<unknown>) => Promise<unknown>
            }
            return metadata.getSchemaDiagram(query)
        }
        window.acquireVsCodeApi = () => ({
            getState: () => undefined,
            setState: () => undefined,
            postMessage: async (message: { requestId: number, path: string, body?: Uint8Array }) => {
                const { unpackr } = await load(msgpackURL)
                const body = message.body === undefined ? undefined : unpackr.unpack(message.body)
                calls.push(body === undefined ? { path: message.path } : { path: message.path, body })
                if (message.path === '/session') { await send(message.requestId, { database: 'viewer_test', ...session }); return }
                if (message.path === '/downloadState') { await send(message.requestId, {}); return }
                if (message.path === '/readQueryHistory') { await send(message.requestId, []); return }
                if (message.path === '/viewerReady' || message.path === '/openNativeQuery') { await send(message.requestId, null); return }
                // These actions ask the host for another route; there is no body for this panel.
                if (message.path === '/openSchema' || message.path === '/openDiagram') { await send(message.requestId, null); return }
                if (message.path === '/diagram' || message.path === '/refreshDiagram') { await send(message.requestId, await diagram()); return }
                const res = await fetch('http://localhost:8080' + message.path, {
                    method: 'POST',
                    body: message.body,
                    headers: { 'Content-Type': 'application/octet-stream' },
                }).catch((error: unknown) => { void fail(message.requestId, error); return undefined })
                if (res === undefined) { return }
                if (!res.ok) { await fail(message.requestId, await res.text()); return }
                window.postMessage({ type: 'sqlite3-editor-server', requestId: message.requestId, body: new Uint8Array(await res.arrayBuffer()) }, '*')
            },
        })
    }, { msgpackURL: MSGPACK_URL, metadataURL: METADATA_URL, session })
}

/**
 * Opens the diagram route the way the extension does: `/session` announces `tab: "diagram"`, and a
 * `focusTable` is what Show in Diagram passes from a table's structure page.
 */
const openDiagram = async (page: Page, focusTable?: string) => {
    await gotoApp(page)
    await seedDiagramFixture(page)
    await installHost(page, focusTable === undefined ? { tab: 'diagram' } : { tab: 'diagram', focusTable })
    await page.goto(APP_ORIGIN + '/')
    await expect(page.getByTestId('schema-diagram')).toBeVisible()
}

const tableNode = (page: Page, name: string, columns: number, foreignKeys: number) =>
    page.getByRole('button', { name: `Table ${name}, ${columns} columns, ${foreignKeys} declared foreign keys` })

const status = (page: Page) => page.getByTestId('schema-diagram-status')
const inspector = (page: Page) => page.getByTestId('schema-diagram-inspector')

/** The bodies the webview sent for one host path, in order. */
const hostBodies = async (page: Page, requestPath: string) =>
    page.evaluate((requestPath) => ((window as any).__hostCalls as { path: string, body?: any }[])
        .filter(call => call.path === requestPath)
        .map(call => call.body), requestPath)

/**
 * Selects one declared key from the keyboard. The component gives the SVG group a tab stop and an
 * Enter/Space handler, so the mapping and Open Schema coverage exercises that route as well.
 */
const selectEdgeWithKeyboard = async (page: Page, name: string) => {
    const edge = page.getByRole('button', { name })
    await edge.press('Enter')
    await expect(edge).toHaveAttribute('class', /is-selected/)
}

test('the overview shows base tables and only declared foreign keys', async ({ page }) => {
    await openDiagram(page)

    const view = page.getByTestId('schema-diagram')
    await expect(view).toHaveAttribute('data-mode', 'overview')
    await expect(page.getByRole('group', { name: 'Diagram scope' }).getByRole('button', { name: 'Overview' }))
        .toHaveAttribute('aria-pressed', 'true')
    await expect(status(page)).toHaveText(/^\d+ tables · \d+ declared FKs$/)

    // The isolated table renders as a node, with no line attached to it.
    await expect(tableNode(page, 'diagram_audit', 2, 0)).toBeVisible()
    await expect(page.locator('.sd-edge[data-source="diagram_audit"], .sd-edge[data-target="diagram_audit"]')).toHaveCount(0)

    // Each declared key is one selectable connection, labelled with every mapped column pair.
    const ordersCustomer = page.getByRole('button', { name: 'Foreign key diagram_orders.customer_id → diagram_customer.id' })
    await expect(ordersCustomer).toBeVisible()
    await expect(page.getByRole('button', { name: 'Foreign key diagram_orders.item_id → diagram_item.id' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Foreign key diagram_order_items.order_id → diagram_orders.id' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Foreign key diagram_order_items.item_id → diagram_item.id' })).toBeVisible()
    // A composite key is a single connection that names both column pairs.
    await expect(page.getByRole('button', {
        name: 'Foreign key diagram_shipment.order_id → diagram_order_items.order_id, diagram_shipment.line_no → diagram_order_items.line_no',
    })).toBeVisible()
    // A self reference is a visible loop, not a dropped edge.
    await expect(page.getByRole('button', { name: 'Foreign key diagram_employee.manager_id → diagram_employee.id' })).toBeVisible()

    // A view is not a base table, so it never takes part in the diagram. The dev database keeps the
    // objects of other specs, so this checks the fixture names rather than the collected table count.
    await expect(page.locator('.sd-node[data-table="diagram_orders_view"]')).toHaveCount(0)
    await expect(view).toHaveAttribute('data-foreign-keys', /^([6-9]|\d{2,})$/)
})

test('the overview focuses on orders and returns to every table', async ({ page }) => {
    await openDiagram(page)
    await expect(page.getByTestId('schema-diagram')).toHaveAttribute('data-mode', 'overview')

    // Selecting a table and using the toolbar Focus shows only it and its one-hop neighbours.
    await tableNode(page, 'diagram_orders', 3, 3).click()
    const focus = page.getByRole('group', { name: 'Diagram scope' }).getByRole('button', { name: 'Focus' })
    await expect(focus).toBeEnabled()
    await focus.click()
    const view = page.getByTestId('schema-diagram')
    await expect(view).toHaveAttribute('data-mode', 'focus')
    await expect(status(page)).toHaveText(/^Focused on diagram_orders · 4 of \d+ tables · 3 declared FKs$/)
    await expect(tableNode(page, 'diagram_orders', 3, 3)).toBeVisible()
    await expect(tableNode(page, 'diagram_customer', 2, 1)).toBeVisible()
    await expect(tableNode(page, 'diagram_item', 2, 2)).toBeVisible()
    await expect(tableNode(page, 'diagram_order_items', 3, 3)).toBeVisible()
    // Two-hop neighbours, unrelated tables and the self-reference stay outside the focus.
    await expect(tableNode(page, 'diagram_shipment', 3, 1)).toHaveCount(0)
    await expect(tableNode(page, 'diagram_employee', 2, 1)).toHaveCount(0)
    await expect(tableNode(page, 'diagram_audit', 2, 0)).toHaveCount(0)
    await expect(page.locator('.sd-edge')).toHaveCount(3)

    // Overview restores the whole schema, including the isolated table.
    await page.getByRole('group', { name: 'Diagram scope' }).getByRole('button', { name: 'Overview' }).click()
    await expect(view).toHaveAttribute('data-mode', 'overview')
    await expect(tableNode(page, 'diagram_audit', 2, 0)).toBeVisible()
})

test('a table selected in the diagram shows its columns and declared relationships', async ({ page }) => {
    await openDiagram(page)
    await expect(inspector(page)).toHaveAttribute('data-inspector-kind', 'none')

    await tableNode(page, 'diagram_customer', 2, 1).click()
    const panel = inspector(page)
    await expect(panel).toHaveAttribute('data-inspector-kind', 'table')
    await expect(panel.getByRole('heading', { name: 'diagram_customer' })).toBeVisible()
    const columns = panel.getByRole('table', { name: 'Columns of diagram_customer' })
    await expect(columns.getByRole('columnheader')).toHaveText(['#', 'Name', 'Type', 'Null', 'Default', 'Key'])
    await expect(columns.locator('tbody tr')).toHaveCount(2)
    await expect(columns.getByRole('row', { name: /customer_id/ })).toHaveCount(0)

    // The incoming foreign key is listed from this table's perspective.
    const incoming = panel.getByRole('button', { name: /in customer_id → id diagram_orders/ })
    await expect(incoming).toBeVisible()
    await incoming.click()
    await expect(panel).toHaveAttribute('data-inspector-kind', 'edge')
    await expect(panel.getByRole('heading', { name: 'diagram_orders.customer_id → diagram_customer.id' })).toBeVisible()
})

test('a declared key reports the full column mapping, including composite and self references', async ({ page }) => {
    await openDiagram(page)
    const panel = inspector(page)

    // A single-column key: one mapping row, source table/column and target table/column.
    await selectEdgeWithKeyboard(page, 'Foreign key diagram_orders.customer_id → diagram_customer.id')
    await expect(panel).toHaveAttribute('data-inspector-kind', 'edge')
    await expect(panel.getByRole('heading', { name: 'diagram_orders.customer_id → diagram_customer.id' })).toBeVisible()
    const mapping = panel.getByRole('table', { name: 'Foreign key column mapping' })
    await expect(mapping.getByRole('columnheader')).toHaveText(['Source table', 'Source column', 'Target table', 'Target column'])
    await expect(mapping.getByRole('row')).toHaveCount(2)
    await expect(mapping.locator('tbody tr').first().getByRole('cell')).toHaveText(['diagram_orders', 'customer_id', 'diagram_customer', 'id'])

    // A composite key keeps both pairs, in key order, in one mapping table.
    await selectEdgeWithKeyboard(page, 'Foreign key diagram_shipment.order_id → diagram_order_items.order_id, diagram_shipment.line_no → diagram_order_items.line_no')
    await expect(panel.getByRole('heading', { name: 'diagram_shipment.order_id → diagram_order_items.order_id' })).toBeVisible()
    await expect(panel.getByText('2 column mappings')).toBeVisible()
    const compositeRows = panel.getByRole('table', { name: 'Foreign key column mapping' }).locator('tbody tr')
    await expect(compositeRows).toHaveCount(2)
    await expect(compositeRows.nth(0).getByRole('cell')).toHaveText(['diagram_shipment', 'order_id', 'diagram_order_items', 'order_id'])
    await expect(compositeRows.nth(1).getByRole('cell')).toHaveText(['diagram_shipment', 'line_no', 'diagram_order_items', 'line_no'])

    // A self reference maps a column of the table to another column of the same table.
    await selectEdgeWithKeyboard(page, 'Foreign key diagram_employee.manager_id → diagram_employee.id')
    await expect(panel.getByRole('heading', { name: 'diagram_employee.manager_id → diagram_employee.id' })).toBeVisible()
    await expect(panel.getByRole('table', { name: 'Foreign key column mapping' }).locator('tbody tr').first().getByRole('cell'))
        .toHaveText(['diagram_employee', 'manager_id', 'diagram_employee', 'id'])
})

test('Open Schema asks the host to open the selected table', async ({ page }) => {
    await openDiagram(page)

    // The table inspector's primary action opens that table's structure page.
    await tableNode(page, 'diagram_orders', 3, 3).click()
    await page.getByTestId('schema-diagram-open-schema').click()
    await page.waitForFunction(() => ((window as any).__hostCalls as { path: string }[]).some(call => call.path === '/openSchema'))
    expect(await hostBodies(page, '/openSchema')).toEqual([{ table: 'diagram_orders' }])

    // From a relationship, the action names its source table, so the schema page matches the line.
    await selectEdgeWithKeyboard(page, 'Foreign key diagram_shipment.order_id → diagram_order_items.order_id, diagram_shipment.line_no → diagram_order_items.line_no')
    await page.getByRole('button', { name: 'Open source schema' }).click()
    await page.waitForFunction(() => ((window as any).__hostCalls as { path: string }[]).filter(call => call.path === '/openSchema').length === 2)
    expect(await hostBodies(page, '/openSchema')).toEqual([{ table: 'diagram_orders' }, { table: 'diagram_shipment' }])
    // Opening another route is not an error this panel reports.
    await expect(page.getByRole('alert')).toHaveCount(0)
})

test('search finds a table by name or column and locates it in the diagram', async ({ page }) => {
    await openDiagram(page)
    const search = page.getByRole('searchbox', { name: 'Search tables or columns' })
    const results = page.getByRole('list', { name: 'Search results' })

    await search.fill('diagram_employee')
    await expect(status(page)).toHaveText('1 table match')
    await expect(results.getByRole('button', { name: /diagram_employee/ })).toBeVisible()
    // A search dims the nodes it did not match instead of moving them.
    await expect(tableNode(page, 'diagram_orders', 3, 3)).toHaveClass(/is-dim/)
    await expect(tableNode(page, 'diagram_employee', 2, 1)).toHaveClass(/is-match/)

    // Column names are searchable too.
    await search.fill('manager_id')
    await expect(status(page)).toHaveText('1 table match')
    await expect(results.getByRole('button', { name: /diagram_employee/ })).toBeVisible()

    // Choosing a result selects its table and fills the inspector, without leaving the overview.
    await results.getByRole('button', { name: /diagram_employee/ }).click()
    await expect(inspector(page)).toHaveAttribute('data-inspector-kind', 'table')
    await expect(inspector(page).getByRole('heading', { name: 'diagram_employee' })).toBeVisible()
    await expect(page.getByTestId('schema-diagram')).toHaveAttribute('data-mode', 'overview')

    // Enter locates the first match; Escape closes the result list.
    await search.fill('diagram_customer')
    await search.press('Enter')
    await expect(inspector(page).getByRole('heading', { name: 'diagram_customer' })).toBeVisible()
    await search.press('Escape')
    await expect(search).toHaveAttribute('aria-expanded', 'false')

    // A term with no table or column match is stated, not silently ignored.
    await search.fill('')
    await search.fill('no_such_diagram_object')
    await expect(status(page)).toHaveText('No tables match “no_such_diagram_object”')
    await expect(results.getByText('No matching tables')).toBeVisible()
})

test('Show in Diagram can move an open diagram to another table and back to the overview', async ({ page }) => {
    // A structure page sends the host the table it wants to inspect, and the host opens the diagram
    // with that focus. The session's focusTable is that route argument.
    await openDiagram(page, 'diagram_orders')
    const view = page.getByTestId('schema-diagram')
    await expect(view).toHaveAttribute('data-mode', 'focus')
    await expect(status(page)).toHaveText(/^Focused on diagram_orders · 4 of \d+ tables · 3 declared FKs$/)

    // The host can repost the route target while the panel is open, like Show in Diagram on another
    // table does. The diagram reads the catalog again for the new focus.
    await page.evaluate(() => window.postMessage({ type: 'sqlite3-editor-diagram', focusTable: 'diagram_customer' }, '*'))
    await expect(status(page)).toHaveText(/^Focused on diagram_customer · 2 of \d+ tables · 1 declared FK$/)
    await expect(tableNode(page, 'diagram_customer', 2, 1)).toHaveAttribute('aria-pressed', 'true')
    await expect(tableNode(page, 'diagram_audit', 2, 0)).toHaveCount(0)

    await page.getByRole('button', { name: 'Refresh schema diagram' }).click()
    await expect.poll(() => hostBodies(page, '/refreshDiagram')).toHaveLength(1)
    await page.evaluate(() => window.postMessage({ type: 'sqlite3-editor-diagram-refresh' }, '*'))
    await expect(status(page)).toHaveText(/^Focused on diagram_customer · 2 of \d+ tables · 1 declared FK$/)

    // A message without a table is the whole schema.
    await page.evaluate(() => window.postMessage({ type: 'sqlite3-editor-diagram' }, '*'))
    await expect(view).toHaveAttribute('data-mode', 'overview')
    await expect(tableNode(page, 'diagram_audit', 2, 0)).toBeVisible()
})

test('a declared key is selectable with the pointer', async ({ page }) => {
    await openDiagram(page, 'diagram_orders')
    const edge = page.getByRole('button', { name: 'Foreign key diagram_orders.customer_id → diagram_customer.id' })
    await edge.locator('.sd-edge-label-bg').click()
    await expect(inspector(page)).toHaveAttribute('data-inspector-kind', 'edge')
    await expect(inspector(page).getByRole('heading', { name: 'diagram_orders.customer_id → diagram_customer.id' })).toBeVisible()

    await exec(page, 'ALTER TABLE diagram_orders ADD CONSTRAINT diagram_secondary_customer_fk ' +
        'FOREIGN KEY (customer_id) REFERENCES diagram_customer(id)')
    await page.getByRole('button', { name: 'Refresh schema diagram' }).click()
    const parallel = page.locator('.sd-edge[data-source="diagram_orders"][data-target="diagram_customer"] .sd-edge-line')
    await expect(parallel).toHaveCount(2)
    const paths = await parallel.evaluateAll(lines => lines.map(line => line.getAttribute('d')))
    expect(new Set(paths).size).toBe(2)
})
