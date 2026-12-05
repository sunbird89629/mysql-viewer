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

/**
 * The table nodes are laid out in graph coordinates and the whole canvas is scaled by the current
 * zoom, so a real pointer delta only equals the node delta after dividing by that scale.
 */
const zoomRatio = (page: Page) => page.evaluate(() => {
    const canvas = document.querySelector<HTMLElement>('.sd-canvas')
    if (canvas === null) { throw new Error('The diagram canvas is missing.') }
    return canvas.getBoundingClientRect().width / canvas.offsetWidth
})

const graphPosition = (page: Page, name: string) => page.evaluate((name) => {
    const canvas = document.querySelector<HTMLElement>('.sd-canvas')
    const node = document.querySelector<HTMLElement>(`.sd-node[data-table="${name}"]`)
    if (canvas === null || node === null) { throw new Error(`The diagram node ${name} is missing.`) }
    const canvasRect = canvas.getBoundingClientRect()
    const nodeRect = node.getBoundingClientRect()
    const scale = canvasRect.width / canvas.offsetWidth
    return { x: (nodeRect.left - canvasRect.left) / scale, y: (nodeRect.top - canvasRect.top) / scale }
}, name)

/** Waits for the fit/zoom frame the view schedules after mounting and refreshing. */
const settleLayout = (page: Page) => page.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
}))

const expectPosition = async (page: Page, name: string, expected: { x: number, y: number }, tolerance = 2) => {
    await expect.poll(async () => {
        const position = await graphPosition(page, name)
        return Math.hypot(position.x - expected.x, position.y - expected.y) <= tolerance
    }).toBe(true)
}

/** Drags the existing `.sd-node-head` with real mouse events, as a user moves the title bar. */
const dragNodeHeader = async (page: Page, name: string, dx: number, dy: number) => {
    const header = page.locator(`.sd-node[data-table="${name}"] .sd-node-head`)
    await expect(header).toBeVisible()
    const box = await header.boundingBox()
    if (box === null) { throw new Error(`The header of ${name} has no box.`) }
    const x = box.x + box.width / 2, y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 4 })
    await page.mouse.move(x + dx, y + dy, { steps: 4 })
    await page.mouse.up()
}

/** Leaves the overview below 90% so the graph delta differs from the pointer delta. */
const zoomBelow = async (page: Page, limit: number) => {
    const out = page.getByRole('button', { name: 'Zoom out' })
    const zoom = page.locator('.sd-zoom')
    for (let attempt = 0; attempt < 8 && await zoomRatio(page) >= limit; attempt++) {
        const before = await zoom.textContent()
        await out.click()
        await expect(zoom).not.toHaveText(before!)
        await settleLayout(page)
    }
    const value = await zoomRatio(page)
    expect(value).toBeLessThan(limit)
    return value
}

/** The rendered graph size after scaling, measured from the canvas rather than the scroll surface. */
const graphExtent = (page: Page) => page.evaluate(() => {
    const viewport = document.querySelector<HTMLElement>('.sd-viewport')
    const canvas = document.querySelector<HTMLElement>('.sd-canvas')
    if (viewport === null || canvas === null) { throw new Error('The diagram viewport or canvas is missing.') }
    const rect = canvas.getBoundingClientRect()
    return {
        width: rect.width,
        height: rect.height,
        viewportWidth: viewport.clientWidth,
        viewportHeight: viewport.clientHeight,
    }
})

/** A table's rendered center relative to the viewport's top-left corner. */
const screenCenter = (page: Page, name: string) => page.evaluate((name) => {
    const viewport = document.querySelector<HTMLElement>('.sd-viewport')
    const node = document.querySelector<HTMLElement>(`.sd-node[data-table="${name}"]`)
    if (viewport === null || node === null) { throw new Error(`The diagram node ${name} is missing.`) }
    const viewportRect = viewport.getBoundingClientRect()
    const nodeRect = node.getBoundingClientRect()
    return {
        x: nodeRect.left + nodeRect.width / 2 - viewportRect.left,
        y: nodeRect.top + nodeRect.height / 2 - viewportRect.top,
        viewportWidth: viewport.clientWidth,
        viewportHeight: viewport.clientHeight,
    }
}, name)

const expectScreenCenter = async (page: Page, name: string, expected: { x: number, y: number }, tolerance = 2) => {
    await expect.poll(async () => {
        const position = await screenCenter(page, name)
        return Math.hypot(position.x - expected.x, position.y - expected.y) <= tolerance
    }).toBe(true)
}

/**
 * Finds empty viewport space that still leaves room inside the viewport for the pointer drag. The
 * scan starts at the edge the drag moves away from, so a top-left anchored fitted graph is usable.
 */
const blankDragPoint = (page: Page, dx: number, dy: number) => page.evaluate(({ dx, dy }) => {
    const viewport = document.querySelector<HTMLElement>('.sd-viewport')
    if (viewport === null) { throw new Error('The diagram viewport is missing.') }
    const rect = viewport.getBoundingClientRect()
    const xs: number[] = [], ys: number[] = []
    for (let x = rect.left + 12; x <= rect.right - 12; x += 8) { xs.push(x) }
    for (let y = rect.top + 12; y <= rect.bottom - 12; y += 8) { ys.push(y) }
    if (dx < 0) { xs.reverse() }
    if (dy < 0) { ys.reverse() }
    for (const y of ys) {
        for (const x of xs) {
            if (x + dx < rect.left + 4 || x + dx > rect.right - 4) { continue }
            if (y + dy < rect.top + 4 || y + dy > rect.bottom - 4) { continue }
            const target = document.elementFromPoint(x, y)
            if (target !== null && viewport.contains(target) && target.closest('.sd-node, .sd-edge, button, input, a') === null) {
                return { x, y }
            }
        }
    }
    throw new Error(`No blank viewport point has room for a ${dx}, ${dy} drag.`)
}, { dx, dy })

/** Pans the empty canvas with real mouse events, as a user drags the background. */
const dragBackground = async (page: Page, dx: number, dy: number) => {
    const point = await blankDragPoint(page, dx, dy)
    await page.mouse.move(point.x, point.y)
    await page.mouse.down()
    await page.mouse.move(point.x + dx / 2, point.y + dy / 2, { steps: 4 })
    await page.mouse.move(point.x + dx, point.y + dy, { steps: 4 })
    await page.mouse.up()
}

test('dragging a table header moves only that table and reroutes its declared keys', async ({ page }) => {
    await openDiagram(page)
    await settleLayout(page)
    const zoom = await zoomBelow(page, 0.9)

    // Selecting another table first makes the click suppression after the drag observable.
    await tableNode(page, 'diagram_customer', 2, 1).click()
    await expect(inspector(page)).toHaveAttribute('data-inspector-kind', 'table')
    await expect(inspector(page).getByRole('heading', { name: 'diagram_customer' })).toBeVisible()

    const edge = page.locator('.sd-edge[data-source="diagram_orders"][data-target="diagram_customer"] .sd-edge-line')
    const customerBefore = await graphPosition(page, 'diagram_customer')
    const ordersBefore = await graphPosition(page, 'diagram_orders')
    const pathBefore = await edge.getAttribute('d')
    expect(pathBefore).not.toBeNull()

    const dx = 140, dy = 80
    await dragNodeHeader(page, 'diagram_orders', dx, dy)

    // The node moves by the pointer delta in graph coordinates, not by raw screen pixels.
    await expect.poll(async () => (await graphPosition(page, 'diagram_orders')).x)
        .toBeGreaterThan(ordersBefore.x + 10)
    const ordersAfter = await graphPosition(page, 'diagram_orders')
    expect(Math.abs((ordersAfter.x - ordersBefore.x) - dx / zoom)).toBeLessThanOrEqual(10)
    expect(Math.abs((ordersAfter.y - ordersBefore.y) - dy / zoom)).toBeLessThanOrEqual(10)

    // The connected key is recomputed and no other table is carried along.
    await expect.poll(() => edge.getAttribute('d')).not.toBe(pathBefore)
    await expectPosition(page, 'diagram_customer', customerBefore)

    // Releasing the pointer does not select the dragged table; the prior selection stays.
    await expect(tableNode(page, 'diagram_orders', 3, 3)).toHaveAttribute('aria-pressed', 'false')
    await expect(tableNode(page, 'diagram_customer', 2, 1)).toHaveAttribute('aria-pressed', 'true')
    await expect(inspector(page).getByRole('heading', { name: 'diagram_customer' })).toBeVisible()
})

test('a normal click selects a table and a double click still focuses it', async ({ page }) => {
    await openDiagram(page)

    await tableNode(page, 'diagram_orders', 3, 3).click()
    await expect(tableNode(page, 'diagram_orders', 3, 3)).toHaveAttribute('aria-pressed', 'true')
    await expect(inspector(page).getByRole('heading', { name: 'diagram_orders' })).toBeVisible()

    await tableNode(page, 'diagram_customer', 2, 1).dblclick()
    await expect(page.getByTestId('schema-diagram')).toHaveAttribute('data-mode', 'focus')
    await expect(status(page)).toHaveText(/^Focused on diagram_customer · 2 of \d+ tables · 1 declared FK$/)
    await expect(tableNode(page, 'diagram_customer', 2, 1)).toHaveAttribute('aria-pressed', 'true')
})

test('manual table positions are kept per scope and survive refresh and route navigation', async ({ page }) => {
    await openDiagram(page)
    await settleLayout(page)

    // Keep a different table selected so the drag's click suppression is not part of this test.
    await tableNode(page, 'diagram_customer', 2, 1).click()
    await expect(inspector(page).getByRole('heading', { name: 'diagram_customer' })).toBeVisible()
    const overviewStart = await graphPosition(page, 'diagram_orders')
    await dragNodeHeader(page, 'diagram_orders', 120, 70)
    await expect.poll(async () => (await graphPosition(page, 'diagram_orders')).x)
        .toBeGreaterThan(overviewStart.x + 5)
    const overviewMoved = await graphPosition(page, 'diagram_orders')

    // The focus view starts from its own automatic layout, so it does not inherit the overview move.
    await page.getByRole('group', { name: 'Diagram scope' }).getByRole('button', { name: 'Focus' }).click()
    await expect(page.getByTestId('schema-diagram')).toHaveAttribute('data-mode', 'focus')
    await settleLayout(page)
    const focusStart = await graphPosition(page, 'diagram_orders')
    expect(Math.hypot(focusStart.x - overviewStart.x, focusStart.y - overviewStart.y)).toBeGreaterThan(5)

    await dragNodeHeader(page, 'diagram_orders', 150, 90)
    await expect.poll(async () => (await graphPosition(page, 'diagram_orders')).x)
        .toBeGreaterThan(focusStart.x + 5)
    const focusMoved = await graphPosition(page, 'diagram_orders')

    // Make the catalog read observable, then check that the refresh keeps the manual position.
    const view = page.getByTestId('schema-diagram')
    const tablesBefore = await view.getAttribute('data-tables')
    await exec(page, 'DROP TABLE `diagram_audit`')
    await page.getByRole('button', { name: 'Refresh schema diagram' }).click()
    await expect.poll(() => hostBodies(page, '/refreshDiagram')).toHaveLength(1)
    await expect.poll(() => view.getAttribute('data-tables')).not.toBe(tablesBefore)
    await settleLayout(page)
    await expectPosition(page, 'diagram_orders', focusMoved)

    // The host can navigate scopes directly; each scope returns to its own manual layout.
    await page.evaluate(() => window.postMessage({ type: 'sqlite3-editor-diagram' }, '*'))
    await expect(view).toHaveAttribute('data-mode', 'overview')
    await expect(tableNode(page, 'diagram_audit', 2, 0)).toHaveCount(0)
    await expectPosition(page, 'diagram_orders', overviewMoved)

    await page.evaluate(() => window.postMessage({ type: 'sqlite3-editor-diagram', focusTable: 'diagram_customer' }, '*'))
    await expect(status(page)).toHaveText(/^Focused on diagram_customer · 2 of \d+ tables · 1 declared FK$/)
    await expectPosition(page, 'diagram_orders', focusMoved)

    // Switching through the toolbar uses the same stored scope positions.
    await page.getByRole('group', { name: 'Diagram scope' }).getByRole('button', { name: 'Overview' }).click()
    await expectPosition(page, 'diagram_orders', overviewMoved)
    // Keyboard activation bypasses the deliberate post-drag click suppression.
    await tableNode(page, 'diagram_customer', 2, 1).press('Enter')
    await page.getByRole('group', { name: 'Diagram scope' }).getByRole('button', { name: 'Focus' }).click()
    await expectPosition(page, 'diagram_orders', focusMoved)
})

test('Reset layout restores the current scope and reopening starts from the automatic layout', async ({ page }) => {
    await openDiagram(page)
    await settleLayout(page)
    const reset = page.getByRole('button', { name: /reset layout/i })

    await tableNode(page, 'diagram_customer', 2, 1).click()
    await expect(inspector(page).getByRole('heading', { name: 'diagram_customer' })).toBeVisible()
    const overviewStart = await graphPosition(page, 'diagram_orders')
    await dragNodeHeader(page, 'diagram_orders', 110, 60)
    await expect.poll(async () => (await graphPosition(page, 'diagram_orders')).x)
        .toBeGreaterThan(overviewStart.x + 5)
    const overviewMoved = await graphPosition(page, 'diagram_orders')

    await page.getByRole('group', { name: 'Diagram scope' }).getByRole('button', { name: 'Focus' }).click()
    await settleLayout(page)
    const focusStart = await graphPosition(page, 'diagram_orders')
    await dragNodeHeader(page, 'diagram_orders', 130, 85)
    await expect.poll(async () => (await graphPosition(page, 'diagram_orders')).x)
        .toBeGreaterThan(focusStart.x + 5)

    // Reset belongs to the current scope: the focus view returns to its own layout...
    await reset.click()
    await expectPosition(page, 'diagram_orders', focusStart)

    // ...while the overview's manual position is untouched.
    await page.getByRole('group', { name: 'Diagram scope' }).getByRole('button', { name: 'Overview' }).click()
    await expectPosition(page, 'diagram_orders', overviewMoved)

    await reset.click()
    await expectPosition(page, 'diagram_orders', overviewStart)

    // Positions are in-memory only, so reopening the diagram starts from the automatic layout.
    await dragNodeHeader(page, 'diagram_orders', 100, 55)
    await expect.poll(async () => (await graphPosition(page, 'diagram_orders')).x)
        .toBeGreaterThan(overviewStart.x + 5)
    await page.reload()
    await expect(page.getByTestId('schema-diagram')).toBeVisible()
    await settleLayout(page)
    await expectPosition(page, 'diagram_orders', overviewStart)
})

test('dragging the background pans the canvas and leaves table positions alone', async ({ page }) => {
    await openDiagram(page)
    await settleLayout(page)
    const zoomIn = page.getByRole('button', { name: 'Zoom in' })
    let extent = await graphExtent(page)
    for (let attempt = 0; extent.width <= extent.viewportWidth && attempt < 6; attempt++) {
        await zoomIn.click()
        await settleLayout(page)
        extent = await graphExtent(page)
    }
    expect(extent.width).toBeGreaterThan(extent.viewportWidth)

    const ordersBefore = await graphPosition(page, 'diagram_orders')
    const centerBefore = await screenCenter(page, 'diagram_orders')
    await dragBackground(page, -100, -40)
    await expectScreenCenter(page, 'diagram_orders', { x: centerBefore.x - 100, y: centerBefore.y - 40 })
    await expectPosition(page, 'diagram_orders', ordersBefore)
})

test('dragging the background can center a fitted table and Fit restores the fitted view', async ({ page }) => {
    await openDiagram(page)
    await settleLayout(page)

    // Start from the explicit Fit state. The scaled canvas, not the scroll surface, has to fit the
    // viewport; a later pan may add scrollable space beyond the graph.
    const fit = page.getByRole('button', { name: 'Fit diagram to window' })
    await fit.click()
    await settleLayout(page)
    const extent = await graphExtent(page)
    expect(extent.width).toBeLessThanOrEqual(extent.viewportWidth + 1)
    expect(extent.height).toBeLessThanOrEqual(extent.viewportHeight + 1)
    expect(Math.max(extent.width / extent.viewportWidth, extent.height / extent.viewportHeight)).toBeGreaterThan(0.8)

    // The isolated table is in the fitted graph's top-left corner, away from the viewport center.
    const target = 'diagram_audit'
    const fitted = await screenCenter(page, target)
    const center = { x: fitted.viewportWidth / 2, y: fitted.viewportHeight / 2 }
    expect(fitted.x).toBeLessThan(center.x)
    expect(fitted.y).toBeLessThan(center.y)
    const fittedGraphPosition = await graphPosition(page, target)

    await dragBackground(page, center.x - fitted.x, center.y - fitted.y)
    await expectScreenCenter(page, target, center)
    await expectPosition(page, target, fittedGraphPosition)

    await dragBackground(page, -60, -45)
    await expectScreenCenter(page, target, { x: center.x - 60, y: center.y - 45 })
    await expectPosition(page, target, fittedGraphPosition)

    // Fit resets both the zoom and any background pan introduced by dragging.
    await fit.click()
    await settleLayout(page)
    await expectScreenCenter(page, target, fitted)
    await expectPosition(page, target, fittedGraphPosition)
})

test('search centers a fitted table that starts near the viewport edge', async ({ page }) => {
    await openDiagram(page)
    await settleLayout(page)
    await page.getByRole('button', { name: 'Fit diagram to window' }).click()
    await settleLayout(page)

    const target = 'diagram_audit'
    const fitted = await screenCenter(page, target)
    const center = { x: fitted.viewportWidth / 2, y: fitted.viewportHeight / 2 }
    expect(Math.hypot(fitted.x - center.x, fitted.y - center.y)).toBeGreaterThan(40)

    const search = page.getByRole('searchbox', { name: 'Search tables or columns' })
    await search.fill(target)
    await expect(status(page)).toHaveText('1 table match')
    await search.press('Enter')
    await expect(inspector(page).getByRole('heading', { name: target })).toBeVisible()

    await expectScreenCenter(page, target, center)

    // The toolbar zoom uses the viewport center as its anchor after a pan.
    const zoom = page.locator('.sd-zoom')
    const previousZoom = await zoom.textContent()
    await page.getByRole('button', { name: 'Zoom in' }).click()
    await expect(zoom).not.toHaveText(previousZoom!)
    await expectScreenCenter(page, target, center)

    await dragBackground(page, -50, -50)
    await expectScreenCenter(page, target, { x: center.x - 50, y: center.y - 50 })
    await search.press('Enter')
    await expectScreenCenter(page, target, center)
})
