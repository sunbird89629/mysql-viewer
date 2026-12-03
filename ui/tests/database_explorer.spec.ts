import { test, expect } from '@playwright/test'
import type { Page } from '@playwright/test'
import type { ExplorerConnection, ExplorerRequest } from '../../shared/explorer'

// A test bridge with two configured connections and two independent, persistent sessions.
const installBridge = (page: Page) => page.addInitScript(() => {
    const log: ExplorerRequest[] = []
    const holds = new Set<string>()
    const held = new Map<string, () => void>()
    Object.assign(window, {
        requests: log,
        holdExplorerRequest: (id: string) => { holds.add(id) },
        releaseExplorerRequest: (id: string) => {
            const finish = held.get(id)
            if (!finish) { return false }
            held.delete(id)
            finish()
            return true
        },
    })
    const configs = [
        { key: 'east', label: 'east', database: 'shop' },
        { key: 'west', label: 'west', database: 'analytics' },
    ]
    const tables: Record<string, { name: string, type: 'table' | 'view' }[]> = {
        east: [{ name: 'orders', type: 'table' }, { name: 'customers', type: 'table' }, { name: 'order_summary', type: 'view' }],
        west: [{ name: 'customers', type: 'table' }, { name: 'invoices', type: 'table' }],
    }
    const sessions = () => JSON.parse(sessionStorage.getItem('explorer-sessions') ?? '{}') as Record<string, number>
    const save = (value: Record<string, number>) => sessionStorage.setItem('explorer-sessions', JSON.stringify(value))
    const publish = (selectKey?: string) => {
        const open = sessions()
        const items: ExplorerConnection[] = configs.map(c => ({ ...c, connected: c.key in open, generation: open[c.key] ?? 0 }))
        window.postMessage({ type: 'connections', items, ...(selectKey === undefined ? {} : { selectKey }) }, '*')
    }
    if (!sessionStorage.getItem('explorer-bridge')) {
        sessionStorage.setItem('explorer-bridge', '1')
        // The first table read fails once so the Retry path is exercised.
        sessionStorage.setItem('explorer-fail', 'east')
    }
    window.acquireVsCodeApi = () => ({
        getState: () => JSON.parse(sessionStorage.getItem('tree') ?? 'null'),
        setState: value => sessionStorage.setItem('tree', JSON.stringify(value)),
        postMessage: value => {
            const m = value as ExplorerRequest
            log.push(m)
            const respond = (finish: () => void) => {
                const id = `${m.action}:${m.key}`
                if (holds.delete(id)) { held.set(id, finish) } else { finish() }
            }
            if (m.action === 'ready') {
                publish()
                window.postMessage({ type: 'reply', id: m.id }, '*')
            } else if (m.action === 'settings') {
                window.postMessage({ type: 'reply', id: m.id }, '*')
            } else if (m.action === 'connect' || m.action === 'disconnect' || m.action === 'refresh') {
                respond(() => {
                    const open = sessions(), key = m.key!
                    if (m.action === 'disconnect') { delete open[key] } else { open[key] = (open[key] ?? 0) + 1 }
                    save(open)
                    publish()
                    window.postMessage({ type: 'reply', id: m.id }, '*')
                })
            } else if (m.action === 'tables') {
                let data: { name: string, type: string }[] | undefined, error: string | undefined
                if (sessionStorage.getItem('explorer-fail') === m.key) {
                    sessionStorage.removeItem('explorer-fail')
                    error = 'Read failed'
                } else {
                    data = tables[m.key!]
                }
                respond(() => window.postMessage({ type: 'reply', id: m.id, data, error }, '*'))
            } else if (m.action === 'open') {
                respond(() => window.postMessage({ type: 'reply', id: m.id }, '*'))
            } else if (m.action === 'openSqlEditor' || m.action === 'openHistory') {
                respond(() => window.postMessage({ type: 'reply', id: m.id }, '*'))
            } else {
                window.postMessage({ type: 'reply', id: m.id, error: 'Unknown action' }, '*')
            }
        },
    })
    Object.assign(window, {
        publishExplorerConnections: () => publish(),
        selectExplorerConnection: (key: string) => publish(key),
    })
})

const requests = (page: Page, action: string) => page.evaluate(
    name => ((window as any).requests as ExplorerRequest[]).filter(request => request.action === name), action)

test('single-column table list, sessions and restoration at sidebar width', async ({ page }) => {
    await page.setViewportSize({ width: 265, height: 720 })
    await installBridge(page)
    await page.goto('http://localhost:5173/explorer.html')

    const connection = page.getByLabel('Connection')
    const filter = page.getByRole('searchbox', { name: 'Filter tables' })
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const editorButton = button('SQL Editor')
    const historyButton = button('Query History')
    const hold = (id: string) => page.evaluate(request => (window as any).holdExplorerRequest(request), id)
    const release = async (id: string) => {
        expect(await page.evaluate(request => (window as any).releaseExplorerRequest(request), id)).toBe(true)
    }

    // Opening the view chooses the first configuration but never connects it.
    await expect(connection).toHaveValue('east')
    await expect(page.getByText('○ Offline', { exact: true })).toBeVisible()
    await expect(button('Connect')).toBeVisible()
    await expect(editorButton).toBeDisabled()
    await expect(historyButton).toBeDisabled()
    expect(await requests(page, 'connect')).toHaveLength(0)
    expect(await requests(page, 'tables')).toHaveLength(0)

    // The two panel actions sit between the connection controls and the table filter.
    const order = await page.evaluate(() => {
        const children = [...document.querySelector('main')!.children]
        return {
            toolbar: children.findIndex(child => child.classList.contains('toolbar')),
            actions: children.findIndex(child => child.classList.contains('explorer-actions')),
            search: children.findIndex(child => child.matches('input[type="search"]')),
        }
    })
    expect(order.toolbar).toBeLessThan(order.actions)
    expect(order.actions).toBeLessThan(order.search)
    // The prototype's dashed outline is not part of the final Explorer.
    const actionsStyle = await page.locator('.explorer-actions').evaluate(element => {
        const style = getComputedStyle(element)
        return { borderStyle: style.borderTopStyle, radius: style.borderTopLeftRadius }
    })
    expect(actionsStyle).toEqual({ borderStyle: 'none', radius: '0px' })

    // Choosing a profile is not a connection either.
    await connection.selectOption('west')
    await expect(page.getByText('○ Offline', { exact: true })).toBeVisible()
    expect(await requests(page, 'connect')).toHaveLength(0)

    // An explicit Connect loads the list. A failed read offers Retry instead of inline structure.
    await connection.selectOption('east')
    await button('Connect').click()
    await expect(page.getByRole('alert')).toContainText('Read failed')
    await button('Retry').click()
    await expect(button('orders')).toBeVisible()
    await expect(page.getByText('shop · 3', { exact: true })).toBeVisible()
    await expect(page.getByText('View', { exact: true })).toBeVisible()
    expect((await requests(page, 'connect')).map(request => request.key)).toEqual(['east'])
    expect(await requests(page, 'structure')).toHaveLength(0)

    // Both actions are available for the connected session and only open its panel.
    const tablesBeforeActions = (await requests(page, 'tables')).length
    await expect(editorButton).toBeEnabled()
    await expect(historyButton).toBeEnabled()
    await editorButton.click()
    await expect.poll(async () => (await requests(page, 'openSqlEditor')).length).toBe(1)
    expect(await requests(page, 'openSqlEditor')).toMatchObject([{ key: 'east', generation: 1 }])
    await historyButton.click()
    await expect.poll(async () => (await requests(page, 'openHistory')).length).toBe(1)
    expect(await requests(page, 'openHistory')).toMatchObject([{ key: 'east', generation: 1 }])
    expect(await requests(page, 'tables')).toHaveLength(tablesBeforeActions)
    expect(await requests(page, 'structure')).toHaveLength(0)
    expect(await requests(page, 'open')).toHaveLength(0)

    // Filtering is case-insensitive; clicking a name opens the existing schema view.
    await filter.fill('CuSt')
    await expect(button('customers')).toBeVisible()
    await expect(button('orders')).toHaveCount(0)
    await expect(button('order_summary')).toHaveCount(0)
    await button('customers').click()
    await expect(button('customers')).toHaveAttribute('aria-current', 'true')
    expect((await requests(page, 'open')).map(request => [request.key, request.table])).toEqual([['east', 'customers']])
    expect(await requests(page, 'structure')).toHaveLength(0)

    // A second session stays open, and the filter follows the Explorer across the switch.
    await connection.selectOption('west')
    await expect(page.getByText('○ Offline', { exact: true })).toBeVisible()
    await expect(filter).toHaveValue('CuSt')
    expect(await requests(page, 'connect')).toHaveLength(1)
    expect(await requests(page, 'disconnect')).toHaveLength(0)
    await button('Connect').click()
    await expect(button('customers')).toBeVisible()
    await expect(page.getByText('analytics · 2', { exact: true })).toBeVisible()
    await expect(button('invoices')).toHaveCount(0)
    expect((await requests(page, 'connect')).map(request => request.key)).toEqual(['east', 'west'])

    await connection.selectOption('east')
    await expect(page.getByText('● Connected', { exact: true })).toBeVisible()
    await expect(page.getByText('shop · 3', { exact: true })).toBeVisible()
    await expect(button('customers')).toHaveAttribute('aria-current', 'true')
    expect(await requests(page, 'disconnect')).toHaveLength(0)

    // A routine publish keeps the chosen connection and selected table.
    await page.evaluate(() => (window as any).publishExplorerConnections())
    await expect(connection).toHaveValue('east')
    await expect(button('customers')).toHaveAttribute('aria-current', 'true')

    // Command-connect selects its connection in the Explorer and keeps the filter.
    await page.evaluate(() => (window as any).selectExplorerConnection('west'))
    await expect(connection).toHaveValue('west')
    await expect(filter).toHaveValue('CuSt')
    await expect(page.getByText('analytics · 2', { exact: true })).toBeVisible()
    await connection.selectOption('east')
    await expect(page.getByText('shop · 3', { exact: true })).toBeVisible()
    await expect(button('customers')).toHaveAttribute('aria-current', 'true')

    // Each connection keeps its own pending action while the user switches between sessions.
    await hold('refresh:east')
    await button('Refresh').click()
    await connection.selectOption('west')
    await hold('refresh:west')
    await button('Refresh').click()
    await connection.selectOption('east')
    await expect(button('Refreshing…')).toBeDisabled()
    await expect(button('Disconnect')).toBeDisabled()
    await release('refresh:east')
    await expect(button('Refresh')).toBeEnabled()
    await connection.selectOption('west')
    await expect(button('Refreshing…')).toBeDisabled()
    await release('refresh:west')
    await expect(button('Refresh')).toBeEnabled()
    await connection.selectOption('east')

    // A delayed list from the session that was refreshed cannot replace the new active session.
    await filter.fill('')
    await expect(button('orders')).toBeVisible()
    const beforeRefresh = (await requests(page, 'tables')).length
    await hold('tables:east')
    await button('Refresh').click()
    await expect.poll(async () => (await requests(page, 'tables')).length).toBeGreaterThan(beforeRefresh)
    await connection.selectOption('west')
    await expect(page.getByText('analytics · 2', { exact: true })).toBeVisible()
    await release('tables:east')
    await expect(connection).toHaveValue('west')
    await expect(button('invoices')).toBeVisible()
    await expect(button('orders')).toHaveCount(0)
    await expect(page.locator('[aria-current="true"]')).toHaveCount(0)

    // A delayed open reply from the previous session cannot move the highlight either.
    await connection.selectOption('east')
    await expect(button('orders')).toBeVisible()
    await hold('open:east')
    await button('orders').click()
    await connection.selectOption('west')
    await expect(button('invoices')).toBeVisible()
    await release('open:east')
    await connection.selectOption('east')
    await expect(button('orders')).toBeVisible()
    await expect(button('orders')).not.toHaveAttribute('aria-current', 'true')
    await expect(button('customers')).toHaveAttribute('aria-current', 'true')

    // A delayed panel reply from the session the user left cannot surface an error.
    await hold('openHistory:east')
    await historyButton.click()
    await expect.poll(async () => (await requests(page, 'openHistory')).length).toBe(2)
    await connection.selectOption('west')
    await expect(button('invoices')).toBeVisible()
    await release('openHistory:east')
    await expect(page.getByRole('alert')).toHaveCount(0)
    await expect(connection).toHaveValue('west')
    await connection.selectOption('east')
    await expect(button('orders')).toBeVisible()
    await expect(button('customers')).toHaveAttribute('aria-current', 'true')

    // Filter, active session and selected table survive webview recreation without connecting.
    await filter.fill('CuSt')
    await expect.poll(() => page.evaluate(() => JSON.parse(sessionStorage.getItem('tree') ?? '{}').filter)).toBe('CuSt')
    await page.reload()
    await expect(page.getByLabel('Connection')).toHaveValue('east')
    await expect(page.getByRole('searchbox', { name: 'Filter tables' })).toHaveValue('CuSt')
    await expect(page.getByText('● Connected', { exact: true })).toBeVisible()
    await expect(page.getByText('shop · 3', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'customers', exact: true })).toHaveAttribute('aria-current', 'true')
    expect(await requests(page, 'connect')).toHaveLength(0)
    expect((await requests(page, 'tables')).map(request => request.key)).toEqual(['east'])

    // An old saved JSON tuple is still understood, including its active connection.
    await page.evaluate(() => sessionStorage.setItem('tree', JSON.stringify({ filter: 'Inv', selected: JSON.stringify(['west', 'table', 'invoices']) })))
    await page.reload()
    await expect(page.getByLabel('Connection')).toHaveValue('west')
    await expect(page.getByRole('searchbox', { name: 'Filter tables' })).toHaveValue('Inv')
    await expect(page.getByRole('button', { name: 'invoices', exact: true })).toHaveAttribute('aria-current', 'true')
    await expect(page.getByText('analytics · 2', { exact: true })).toBeVisible()

    // Disconnect only the active session; the other session remains connected.
    await page.getByRole('button', { name: 'Disconnect', exact: true }).click()
    await expect(page.getByText('○ Offline', { exact: true })).toBeVisible()
    await expect(editorButton).toBeDisabled()
    await expect(historyButton).toBeDisabled()
    await expect(page.getByRole('button', { name: 'Connect', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'invoices', exact: true })).toHaveCount(0)
    expect((await requests(page, 'disconnect')).map(request => request.key)).toEqual(['west'])
    await page.getByLabel('Connection').selectOption('east')
    await expect(page.getByText('● Connected', { exact: true })).toBeVisible()
    await expect(page.getByText('shop · 3', { exact: true })).toBeVisible()
    await expect(page.getByRole('searchbox', { name: 'Filter tables' })).toHaveValue('Inv')
    await expect(page.getByText('No matching tables')).toBeVisible()

    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})
