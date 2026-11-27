import { test, expect } from '@playwright/test'
import type { ExplorerRequest, ExplorerConnection } from '../../shared/explorer'

// The test bridge keeps only UI preferences across webview recreation, like VS Code.
test('tree navigation, search and session isolation at sidebar width', async ({ page }) => {
    await page.setViewportSize({ width: 265, height: 720 })
    await page.addInitScript(() => {
        const log: ExplorerRequest[] = []
        Object.assign(window, { requests: log })
        const items: ExplorerConnection[] = ['east', 'west'].map(key => ({ key, label: key, database: 'shop', connected: key === 'east', generation: 1 }))
        let fail = true
        window.acquireVsCodeApi = () => ({
            getState: () => JSON.parse(sessionStorage.getItem('tree') ?? 'null'),
            setState: value => sessionStorage.setItem('tree', JSON.stringify(value)),
            postMessage: value => {
                const m = value as ExplorerRequest; log.push(m)
                let data, error
                if (m.action === 'ready' || m.action === 'connect' || m.action === 'disconnect' || m.action === 'refresh') {
                    const c = items.find(c => c.key === m.key)
                    if (c) { c.generation++; c.connected = m.action !== 'disconnect' }
                    window.postMessage({ type: 'connections', items }, '*')
                } else if (m.action === 'tables') { data = ['orders', 'customers'].map(name => ({ name, type: 'table' })) }
                else if (m.action === 'structure') {
                    if (fail) { fail = false; error = 'Read failed' }
                    else { data = { columns: [{ name: 'id', type: 'int', primaryKey: true }], indexes: [] } }
                }
                window.postMessage({ type: 'reply', id: m.id, data, error }, '*')
            },
        })
    })
    await page.goto('http://localhost:5173/explorer.html')
    const east = page.locator('section').filter({ has: page.getByRole('button', { name: /east/ }) })
    const west = page.locator('section').filter({ has: page.getByRole('button', { name: /west/ }) })
    const requests = (action: string) => page.evaluate(a => (window as any).requests.filter((r: ExplorerRequest) => r.action === a), action)
    await east.getByRole('button', { name: 'Expand orders' }).press('Enter')
    await east.getByRole('button', { name: 'Retry' }).click()
    await expect(east.getByText('int · PK')).toBeVisible()
    expect(await requests('open')).toHaveLength(0)
    await east.getByRole('button', { name: 'Indexes (0)', exact: false }).click()
    await expect(east.getByText('No indexes')).toBeVisible()
    await east.getByRole('button', { name: 'orders', exact: true }).press('Enter')
    expect((await requests('open'))[0]).toMatchObject({ key: 'east', table: 'orders' })
    expect(await requests('connect')).toHaveLength(0)
    await east.getByRole('button', { name: /shop/ }).click()
    await page.getByRole('searchbox').fill('CuSt')
    await expect(east.getByRole('button', { name: 'customers', exact: true })).toBeVisible()
    await expect(east.getByRole('button', { name: 'orders', exact: true })).toHaveCount(0)
    await page.reload()
    await expect(page.getByRole('searchbox')).toHaveValue('CuSt')
    await page.getByRole('searchbox').fill('')
    await expect(east.getByRole('button', { name: /shop/ })).toHaveAttribute('aria-expanded', 'false')
    await west.getByRole('button', { name: /west/ }).click()
    await west.getByRole('button', { name: 'Connect', exact: true }).click()
    await expect(west.getByRole('button', { name: 'customers', exact: true })).toBeVisible()
    await west.getByRole('button', { name: 'Disconnect' }).click()
    await expect(west.getByText('○ Offline')).toBeVisible()
    await expect(east.getByText('● Connected')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})
