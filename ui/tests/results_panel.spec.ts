import { test, expect } from '@playwright/test'

/**
 * Opens the panel and waits until the webview can receive messages. The ready handshake is the only
 * reliable signal: the empty state renders a frame before the message listener is registered, so
 * posting right after that paint can drop the first result.
 */
const openPanel = async (
    page: import('@playwright/test').Page,
    viewport?: { width: number; height: number },
) => {
    if (viewport !== undefined) { await page.setViewportSize(viewport) }
    await page.addInitScript(() => {
        ;(window as any).__posted = []
        ;(window as any).__ready = false
        ;(window as any).acquireVsCodeApi = () => ({
            postMessage: (message: { type?: string }) => {
                if (message?.type === "sqlite3-editor-results-ready") { (window as any).__ready = true }
                ;(window as any).__posted.push(message)
            },
        })
    })
    await page.goto("http://localhost:5173/results.html")
    await expect.poll(() => page.evaluate(() => (window as any).__ready)).toBe(true)
}

/** The results panel is its own webview entry: the extension host sends the tabs by message. */
const sendResult = async (page: import('@playwright/test').Page) => {
    // The webview registers its message listener on mount; wait for the empty state first.
    await expect(page.getByText("No results")).toBeVisible()
    await page.evaluate(() => {
        window.postMessage({
            type: "sqlite3-editor-results",
            activeId: "t1",
            session: "local/evaluation",
            tabs: [{
                id: "t1",
                sql: "SELECT sequence, message_role, message_content FROM turn_events",
                summary: "SELECT sequence, message_role, message_content FROM turn_events",
                columns: ["sequence", "message_role", "message_content"],
                rows: [["11", "assistant", "第一行"], ["12", "user", "第二行"]],
                total: 2,
                durationMs: 12,
            }],
        }, "*")
    })
}

/** Dispatches the copy command the browser would run, and reports what the page wrote. */
const copyEvent = (page: import('@playwright/test').Page) => page.evaluate(() => {
    const data = new DataTransfer()
    const event = new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true })
    document.body.dispatchEvent(event)
    return { text: data.getData("text/plain"), handled: event.defaultPrevented }
})

/** Sends any number of results in one message, the way the host does after a statement. */
const sendTabs = async (page: import('@playwright/test').Page, tabs: unknown[], activeId?: string) => {
    await page.evaluate(({ tabs, activeId }) => {
        window.postMessage({ type: "sqlite3-editor-results", activeId, session: "local/evaluation", tabs }, "*")
    }, { tabs, activeId: activeId ?? (tabs[tabs.length - 1] as { id: string }).id })
}

/** A result of the same statement with a different sequence range: the case tabs could not tell apart. */
const turnTab = (from: number, to: number) => {
    const sql = [
        "SELECT *",
        "FROM turn_events",
        "WHERE conversation_id='chat-new-38b86028-52a4-4e2a-9b67-106b07d699ec'",
        `AND sequence BETWEEN ${from} AND ${to}`,
    ].join("\n")
    return {
        id: `t${from}`,
        sql,
        summary: sql.replace(/\n/g, " ").slice(0, 72),
        columns: ["sequence", "kind"],
        rows: Array.from({ length: to - from + 1 }, (_, index) => [String(from + index), "timeline"]),
        total: to - from + 1,
        durationMs: 12,
    }
}

test('the result table shows every column of the tab', async ({ page }) => {
    await openPanel(page)
    await sendResult(page)
    await expect(page.locator("th")).toHaveCount(3)
    await expect(page.locator("th").nth(1)).toHaveText("message_role")
    await expect(page.getByTestId("result-columns-button")).toHaveText("Columns 3/3")
})

test('the column filter hides columns without querying again', async ({ page }) => {
    let queries = 0
    page.on("request", (request) => { if (request.url().includes(":8080/query")) { queries += 1 } })
    await openPanel(page)
    await sendResult(page)

    await page.getByTestId("result-columns-button").click()
    const picker = page.getByTestId("result-columns")
    await expect(picker).toBeVisible()

    // Hiding a column only changes the table.
    await page.getByTestId("result-column-item message_role").locator("input").uncheck()
    await expect(page.locator("th")).toHaveCount(2)
    await expect(page.locator("th").nth(1)).toHaveText("message_content")
    await expect(page.getByTestId("result-columns-button")).toHaveText("Columns 2/3")
    expect(queries).toBe(0)

    // The last visible column cannot be hidden.
    await page.getByTestId("result-column-item sequence").locator("input").uncheck()
    await page.getByTestId("result-column-item message_content").locator("input").click()
    await expect(page.locator("th")).toHaveCount(1)
    await expect(page.getByTestId("result-columns-button")).toHaveText("Columns 1/3")

    // Select all restores every column, and the picker closes on Escape.
    await picker.getByRole("button", { name: "Select all" }).click()
    await expect(page.locator("th")).toHaveCount(3)
    await page.keyboard.press("Escape")
    await expect(page.getByTestId("result-columns")).toHaveCount(0)
    expect(queries).toBe(0)
})

test('the filter searches column names', async ({ page }) => {
    await openPanel(page)
    await sendResult(page)
    await page.getByTestId("result-columns-button").click()
    await page.getByRole("textbox", { name: "Filter columns" }).fill("role")
    await expect(page.getByTestId("result-column-item message_role")).toBeVisible()
    await expect(page.getByTestId("result-column-item sequence")).toHaveCount(0)
})

test('a click selects a cell and only a double click opens it', async ({ page }) => {
    await openPanel(page)
    await sendResult(page)

    const cell = page.locator("tbody tr").first().locator("td").first()
    await cell.click()
    await expect(cell).toHaveAttribute("data-selected", "true")
    await expect(page.locator("td[data-selected='true']")).toHaveCount(1)
    // Selecting never asks the host for a snapshot (the mount handshake is not a command).
    const commands = () => page.evaluate(() => (window as any).__posted.map((message: { command?: string }) => message.command).filter(Boolean))
    expect(await commands()).toHaveLength(0)

    // A second cell takes over the selection.
    const other = page.locator("tbody tr").first().locator("td").nth(1)
    await other.click()
    await expect(other).toHaveAttribute("data-selected", "true")
    await expect(page.locator("td[data-selected='true']")).toHaveCount(1)

    // Double click opens the value.
    await cell.dblclick()
    await expect.poll(commands).toEqual(["openValue"])

    // Escape clears the selection.
    await page.locator(".body").first().press("Escape")
    await expect(page.locator("td[data-selected='true']")).toHaveCount(0)
})

test('copying takes the selected cell, not the text the grid draws', async ({ page }) => {
    const long = "payload-" + "y".repeat(600)
    await openPanel(page)
    await page.evaluate((value) => {
        window.postMessage({
            type: "sqlite3-editor-results",
            activeId: "c1",
            session: "local/evaluation",
            tabs: [{ id: "c1", sql: "SELECT payload FROM runs", summary: "SELECT payload FROM runs", columns: ["payload"], rows: [[value]], total: 1, durationMs: 4 }],
        }, "*")
    }, long)

    // With nothing selected the page leaves the browser's copy command alone.
    expect(await copyEvent(page)).toEqual({ text: "", handled: false })

    // A click selects the cell; copy writes the whole value, not the 512 characters the grid draws.
    const cell = page.locator("tbody td").first()
    await cell.click()
    await expect(cell).toContainText("…")
    await expect(cell).not.toContainText("cut at")
    const copied = await copyEvent(page)
    expect(copied.handled).toBe(true)
    expect(copied.text).toBe(long)

    // Text the user selected themselves keeps the default path, so the statement stays copyable.
    await page.evaluate(() => {
        const range = document.createRange()
        range.selectNodeContents(document.querySelector("[data-testid='result-sql']")!)
        const selection = document.getSelection()!
        selection.removeAllRanges()
        selection.addRange(range)
    })
    expect((await copyEvent(page)).handled).toBe(false)
})

test('a cell the host had to cut says so, and the footer explains a bounded result', async ({ page }) => {
    await openPanel(page)
    const cut = "x".repeat(655_360)
    await page.evaluate((value) => {
        window.postMessage({
            type: "sqlite3-editor-results",
            activeId: "b1",
            session: "local/evaluation",
            tabs: [{
                id: "b1", sql: "SELECT payload FROM runs", summary: "SELECT payload FROM runs",
                columns: ["payload"], rows: [[value]], total: 501, durationMs: 12,
                shortened: true, rowLimited: true,
            }],
        }, "*")
    }, cut)

    // The cell is drawn as a preview and marked as cut, because the host kept only 655,360 characters.
    const cell = page.locator("tbody td").first()
    await expect(cell).toContainText("cut at 655360 characters")
    // The footer names both limits instead of presenting 501 as the row count.
    const foot = page.getByTestId("result-foot")
    await expect(foot).toContainText("no LIMIT")
    await expect(foot).toContainText("cut")
    await expect(foot).not.toContainText("Showing the first")
})

test('the running tab hides the table until rows arrive', async ({ page }) => {
    await openPanel(page)
    await page.evaluate(() => {
        window.postMessage({
            type: "sqlite3-editor-results",
            activeId: "r1",
            session: "local/evaluation",
            tabs: [{ id: "r1", sql: "SELECT 1", summary: "SELECT 1", columns: [], rows: [], total: 0, durationMs: 0, running: true }],
        }, "*")
    })
    await expect(page.getByTestId("result-running")).toBeVisible()
    await expect(page.locator("th")).toHaveCount(0)
})


test('results stack downwards, and only the newest one is open', async ({ page }) => {
    await openPanel(page)
    await sendTabs(page, [turnTab(1, 4), turnTab(5, 8), turnTab(20, 27), turnTab(28, 31), turnTab(40, 43)])

    await expect(page.locator("[data-testid^='result-item']")).toHaveCount(5)
    // Lazy render: one table, even with five results.
    await expect(page.locator("table")).toHaveCount(1)
    await expect(page.getByTestId("result-toggle 5")).toHaveAttribute("aria-expanded", "true")
    await expect(page.getByTestId("result-toggle 1")).toHaveAttribute("aria-expanded", "false")

    // Every header is identified by its number and its own filter tail: the tabs all read the same.
    const fragments = await page.locator("[data-testid^='result-fragment']").allInnerTexts()
    expect(new Set(fragments).size).toBe(5)
    expect(fragments[2]).toContain("BETWEEN 20 AND 27")
    await expect(page.locator("[data-testid^='result-item']").first()).toContainText("#1")
    await expect(page.locator("[data-testid^='result-item']").first()).toContainText("4 rows · 12 ms")
})

test('opening another result adds to the stack, and Collapse all folds them', async ({ page }) => {
    await openPanel(page)
    await sendTabs(page, [turnTab(1, 4), turnTab(5, 8), turnTab(20, 27)])

    await page.getByTestId("result-toggle 1").click()
    await expect(page.locator("table")).toHaveCount(2)

    await page.getByRole("button", { name: "Collapse all" }).click()
    await expect(page.locator("table")).toHaveCount(0)
    await expect(page.locator("[data-testid^='result-item']")).toHaveCount(3)

    await page.getByRole("button", { name: "Expand all" }).click()
    await expect(page.locator("table")).toHaveCount(3)

    // Closing is a message to the host; the list only changes when it answers.
    await page.locator(".stack-close").first().click()
    const closed = await page.evaluate(() => (window as any).__posted.filter((message: { command?: string }) => message.command === "close"))
    expect(closed).toEqual([{ command: "close", id: "t1" }])
})

test('a new result folds the previous one but keeps it in the stack', async ({ page }) => {
    await openPanel(page)
    await sendTabs(page, [turnTab(1, 4)])
    await expect(page.locator("table")).toHaveCount(1)

    await sendTabs(page, [turnTab(1, 4), turnTab(5, 8)])
    await expect(page.locator("[data-testid^='result-item']")).toHaveCount(2)
    await expect(page.locator("table")).toHaveCount(1)
    await expect(page.getByTestId("result-toggle 2")).toHaveAttribute("aria-expanded", "true")
    await expect(page.getByTestId("result-toggle 1")).toHaveAttribute("aria-expanded", "false")
})

test('the stack walks with the keyboard', async ({ page }) => {
    await openPanel(page)
    await sendTabs(page, [turnTab(1, 4), turnTab(5, 8), turnTab(20, 27)])
    await expect(page.getByTestId("result-toggle 3")).toHaveAttribute("aria-expanded", "true")

    await page.keyboard.press("Control+Alt+ArrowLeft")
    await expect(page.getByTestId("result-toggle 2")).toHaveAttribute("aria-expanded", "true")
    await expect(page.locator("table")).toHaveCount(1)

    await page.keyboard.press("Control+Alt+ArrowRight")
    await expect(page.getByTestId("result-toggle 3")).toHaveAttribute("aria-expanded", "true")
})
