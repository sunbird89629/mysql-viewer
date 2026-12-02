import { render } from "preact"
import { useEffect, useRef, useState } from "preact/hooks"
import { RESULT_CELL_LIMIT, resultFragment } from "../shared/results-tabs"
import type { ResultTab } from "../shared/results-tabs"

/**
 * The results panel of one MySQL session: results stack downwards, newest last, at most five. Only
 * the expanded entries render their table, so five results never mean five tables in the DOM.
 * It only renders what the extension host sends; every action is a message back to the host.
 */
type Message = { type: "sqlite3-editor-results", tabs: ResultTab[], activeId?: string, session?: string, error?: string }

type VsCodeApi = { postMessage(data: unknown): void }
const vscode = (window as Window & { acquireVsCodeApi?: () => VsCodeApi }).acquireVsCodeApi?.()
const post = (message: unknown) => vscode?.postMessage(message)

const display = (value: string) => value === "" ? "\u00a0" : value

/**
 * What a cell draws. The grid keeps at most 655,360 characters per cell, and drawing all of them for
 * every row of a wide result is what makes a panel slow, so the text itself is cut at 512. The
 * marker only claims a cut when the host really cut the value.
 */
const CELL_PREVIEW = 512
const previewOf = (value: string): { text: string, more: string } => {
    if (value.length <= CELL_PREVIEW) { return { text: display(value), more: "" } }
    return {
        text: value.slice(0, CELL_PREVIEW),
        more: value.length >= RESULT_CELL_LIMIT ? `… cut at ${RESULT_CELL_LIMIT} characters` : "…",
    }
}

/**
 * What the result is missing, in the words the user needs. A capped run and a cut cell are both
 * deliberate: saying so is the difference between a bug report and an understood limit.
 */
const notesOf = (tab: ResultTab): string => [
    tab.rowLimited
        ? `The statement has no LIMIT, so the run stopped after ${tab.rows.length} rows.`
        : tab.total > tab.rows.length ? `Showing the first ${tab.rows.length} of ${tab.total} rows.` : "",
    tab.shortened ? `A value longer than ${RESULT_CELL_LIMIT} characters was cut; read it with SUBSTRING() or in the table browser.` : "",
].filter((note) => note !== "").join(" ")

const App = () => {
    const [tabs, setTabs] = useState<ResultTab[]>([])
    /** The results whose table is on screen. A new result opens alone; manual opens add up. */
    const [expanded, setExpanded] = useState<string[]>([])
    const [session, setSession] = useState("")
    const [error, setError] = useState("")
    /** Columns hidden per tab id. Display only: hiding a column never re-runs the statement. */
    const [hidden, setHidden] = useState<Record<string, string[]>>({})
    /** The column picker belongs to one result at a time, because it floats over the table below it. */
    const [pickerFor, setPickerFor] = useState<string | null>(null)
    const [pickerQuery, setPickerQuery] = useState("")
    /** The cell the user clicked; selection only highlights, it never runs anything. */
    const [selected, setSelected] = useState<{ tabId: string, row: number, column: number } | null>(null)
    /** What a Copy would take. A ref, not a dependency: the handler must see a click immediately. */
    const copyTarget = useRef<{ tab: ResultTab | undefined, cell: { row: number, column: number } | null }>({ tab: undefined, cell: null })
    const seen = useRef<Set<string>>(new Set())
    const stack = useRef<HTMLDivElement>(null)
    /** The stack as the keyboard sees it. A ref, because the handler is registered once: a closure
        over `tabs`/`expanded` would still be empty on the frame after the first result arrives. */
    const nav = useRef<{ tabs: ResultTab[], expanded: string[] }>({ tabs: [], expanded: [] })

    useEffect(() => {
        const listener = (event: MessageEvent) => {
            const message = event.data as Message | undefined
            if (message?.type !== "sqlite3-editor-results") { return }
            const incoming = message.tabs
            const added = incoming.filter((tab) => !seen.current.has(tab.id))
            seen.current = new Set(incoming.map((tab) => tab.id))
            setTabs(incoming)
            setSession(message.session ?? "")
            setError(message.error ?? "")
            // A new result opens and takes the screen; the others fold, so running five statements in
            // a row does not end up as five tables. Expanding by hand afterwards adds to the stack.
            if (added.length > 0) {
                setExpanded([added[added.length - 1]!.id])
            } else {
                setExpanded((current) => current.filter((id) => incoming.some((tab) => tab.id === id)))
            }
            const stillThere = (id: string) => incoming.some((tab) => tab.id === id)
            setPickerFor((current) => current !== null && stillThere(current) ? current : null)
            setSelected((current) => current !== null && stillThere(current.tabId) ? current : null)
        }
        window.addEventListener("message", listener)
        post({ type: "sqlite3-editor-results-ready" })
        return () => window.removeEventListener("message", listener)
    }, [])

    // The column picker closes on any click outside it, and so does the cell selection on Escape.
    useEffect(() => {
        if (pickerFor === null) { return }
        const onPointerDown = (event: PointerEvent) => {
            const target = event.target as Element | null
            if (target?.closest(".column-filter") === null || target?.closest(".column-filter") === undefined) { setPickerFor(null) }
        }
        const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") { setPickerFor(null) } }
        document.addEventListener("pointerdown", onPointerDown)
        document.addEventListener("keydown", onKeyDown, true)
        return () => {
            document.removeEventListener("pointerdown", onPointerDown)
            document.removeEventListener("keydown", onKeyDown, true)
        }
    }, [pickerFor])

    // A collapsed result loses its table, so it cannot keep a selected cell.
    useEffect(() => {
        setSelected((current) => current === null || expanded.includes(current.tabId) ? current : null)
    }, [expanded])

    // Jumping to a result must not land below the fold: the newest one scrolls itself into view.
    const newestId = tabs[tabs.length - 1]?.id
    useEffect(() => {
        if (newestId === undefined) { return }
        stack.current?.querySelector(`[data-id="${CSS.escape(newestId)}"]`)?.scrollIntoView({ block: "nearest" })
    }, [newestId])

    nav.current = { tabs, expanded }

    // ⌘⌥←/→ (Ctrl+Alt on Windows) walks the stack: the target opens alone and scrolls into view.
    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") { return }
            if (!(event.metaKey || event.ctrlKey) || !event.altKey) { return }
            const { tabs, expanded } = nav.current
            if (tabs.length === 0) { return }
            const currentId = expanded[0] ?? tabs[tabs.length - 1]!.id
            const index = tabs.findIndex((tab) => tab.id === currentId)
            const next = Math.min(tabs.length - 1, Math.max(0, (index < 0 ? tabs.length - 1 : index) + (event.key === "ArrowRight" ? 1 : -1)))
            const target = tabs[next]
            if (target === undefined) { return }
            event.preventDefault()
            setExpanded([target.id])
            setSelected(null)
            setPickerFor(null)
            stack.current?.querySelector(`[data-id="${CSS.escape(target.id)}"]`)?.scrollIntoView({ block: "nearest" })
        }
        document.addEventListener("keydown", onKeyDown)
        return () => document.removeEventListener("keydown", onKeyDown)
    }, [])

    const hiddenOf = (id: string) => hidden[id] ?? []
    const toggle = (id: string) => {
        setPickerFor(null)
        setExpanded((current) => current.includes(id) ? current.filter((open) => open !== id) : [...current, id])
    }
    const hideColumn = (tab: ResultTab, name: string, hide: boolean) => {
        setHidden((current) => {
            const names = new Set(current[tab.id] ?? [])
            // The table needs at least one column, so the last visible one stays.
            if (hide && tab.columns.length - names.size <= 1) { return current }
            if (hide) { names.add(name) } else { names.delete(name) }
            return { ...current, [tab.id]: [...names] }
        })
    }

    const copy = (tab: ResultTab, format: "csv" | "json" | "sql") => {
        const cell = (value: string) => `"${value.replaceAll('"', '""')}"`
        if (format === "sql") { void navigator.clipboard.writeText(tab.sql.trim()); return }
        // Copying follows the columns that are visible, so the clipboard matches the screen.
        const shown = tab.columns.map((column, index) => ({ column, index })).filter(({ column }) => !hiddenOf(tab.id).includes(column))
        const text = format === "csv"
            ? [shown.map(({ column }) => cell(column)).join(","), ...tab.rows.map((row) => shown.map(({ index }) => cell(row[index] ?? "")).join(","))].join("\n")
            : JSON.stringify(tab.rows.map((row) => Object.fromEntries(shown.map(({ column, index }) => [column, row[index] ?? null]))), null, 2)
        navigator.clipboard.writeText(text).catch(console.error)
    }

    const selectedTab = selected === null ? undefined : tabs.find((tab) => tab.id === selected.tabId)
    copyTarget.current = { tab: selectedTab, cell: selected }

    // The grid has no text selection (`body` is `user-select: none`), so the browser's Copy command
    // would copy an empty selection. Both the shortcut and the webview context menu land here.
    useEffect(() => {
        const onCopy = (event: ClipboardEvent) => {
            // Text the user selected themselves (the statement in the head) keeps the default path.
            const selection = document.getSelection()
            if (selection !== null && !selection.isCollapsed) { return }
            const { tab, cell } = copyTarget.current
            if (tab === undefined || cell === null) { return }
            const value = tab.rows[cell.row]?.[cell.column]
            if (value === undefined) { return }
            // Read the row, not the cell: a truncated cell holds only its first 512 characters.
            event.clipboardData?.setData("text/plain", value)
            event.preventDefault()
        }
        document.addEventListener("copy", onCopy)
        return () => document.removeEventListener("copy", onCopy)
    }, [])

    const result = (tab: ResultTab, index: number) => {
        const open = expanded.includes(tab.id)
        const hiddenNames = hiddenOf(tab.id)
        const visibleColumns = tab.columns.map((name, columnIndex) => ({ name, index: columnIndex })).filter((column) => !hiddenNames.includes(column.name))
        const pickerOpen = pickerFor === tab.id
        return <section class={"stack-item" + (open ? " open" : "")} data-id={tab.id} data-testid={`result-item ${index + 1}`}>
            <div class="stack-head">
                <button
                    class="stack-toggle"
                    type="button"
                    aria-expanded={open}
                    title={tab.sql}
                    data-testid={`result-toggle ${index + 1}`}
                    onClick={() => toggle(tab.id)}>
                    <span class="stack-caret" aria-hidden="true">{open ? "▾" : "▸"}</span>
                    {/* The number is the one identity a repeated statement still has. */}
                    <span class="stack-index">#{index + 1}</span>
                    <span class="stack-frag" data-testid={`result-fragment ${index + 1}`}>{resultFragment(tab.sql)}</span>
                    <span class="stack-meta">{tab.running ? "running…" : `${tab.total} ${tab.total === 1 ? "row" : "rows"} · ${Math.round(tab.durationMs)} ms`}</span>
                </button>
                <button class="stack-close" aria-label={`Close result ${index + 1}`} title="Close this result" onClick={() => post({ command: "close", id: tab.id })}>×</button>
            </div>
            {open && <div class="stack-body">
                <div class="head">
                    {/* The whole statement, wrapped: no clipping and no inner scrolling. */}
                    <div class="sql-row">
                        <pre class="sql" data-testid="result-sql">{tab.sql.trim()}</pre>
                        <button class="btn copy-sql" onClick={() => copy(tab, "sql")} title="Copy this statement">Copy SQL</button>
                    </div>
                    <div class="meta-row">
                        <span class="stats">{tab.running ? "running…" : `${tab.total} ${tab.total === 1 ? "row" : "rows"} · ${Math.round(tab.durationMs)} ms`}{session !== "" ? ` · ${session}` : ""}</span>
                        <span class="actions column-filter">
                            <button
                                class="btn"
                                aria-expanded={pickerOpen}
                                data-testid="result-columns-button"
                                onClick={() => { setPickerFor(pickerOpen ? null : tab.id); setPickerQuery("") }}
                                disabled={tab.columns.length === 0}
                                title="Choose which columns are shown. Display only: the statement is not re-run.">
                                Columns {visibleColumns.length}/{tab.columns.length}
                            </button>
                            {pickerOpen && <div class="column-popover" role="dialog" aria-label="Visible columns" data-testid="result-columns">
                                <input
                                    class="column-search"
                                    aria-label="Filter columns"
                                    placeholder="Filter columns…"
                                    value={pickerQuery}
                                    onInput={(event) => setPickerQuery(event.currentTarget.value)} />
                                <div class="column-bulk">
                                    <button class="link" onClick={() => setHidden((current) => ({ ...current, [tab.id]: [] }))}>Select all</button>
                                    <span>·</span>
                                    <button
                                        class="link"
                                        onClick={() => setHidden((current) => ({ ...current, [tab.id]: tab.columns.slice(1) }))}
                                        disabled={tab.columns.length <= 1}>Clear all</button>
                                </div>
                                <div class="column-list">
                                    {tab.columns
                                        .filter((name) => pickerQuery.trim() === "" || name.toLowerCase().includes(pickerQuery.trim().toLowerCase()))
                                        .map((name) => <label class="column-item" data-testid={`result-column-item ${name}`}>
                                            <input
                                                type="checkbox"
                                                checked={!hiddenNames.includes(name)}
                                                onChange={(event) => hideColumn(tab, name, !event.currentTarget.checked)} />
                                            <span>{name}</span>
                                        </label>)}
                                </div>
                                <div class="column-foot">Display only; the statement is not re-run.</div>
                            </div>}
                            <button class="btn" onClick={() => copy(tab, "csv")} disabled={tab.rows.length === 0}>Copy CSV</button>
                            <button class="btn" onClick={() => copy(tab, "json")} disabled={tab.rows.length === 0}>Copy JSON</button>
                            <button class="btn" onClick={() => post({ command: "rerun", id: tab.id })}>Re-run</button>
                        </span>
                    </div>
                </div>
                {tab.running
                    ? <div class="body running" data-testid="result-running">
                        <div class="spinner"></div>
                        <div><strong>Running…</strong><div class="running-hint">Waiting for the server. Large tables and remote connections can take a while.</div></div>
                    </div>
                    : <div class="body" tabIndex={0} onKeyDown={(event) => { if (event.key === "Escape") { setSelected(null) } }}>
                    <table>
                        <thead><tr>{visibleColumns.map(({ name }) => <th scope="col">{name}</th>)}</tr></thead>
                        <tbody>{tab.rows.map((row, rowIndex) => <tr>{visibleColumns.map(({ index }) => {
                            const value = row[index] ?? ""
                            const numeric = /^-?\d+(\.\d+)?$/.test(value)
                            // The host cuts a cell at RESULT_CELL_LIMIT: such a value cannot be opened "whole".
                            const truncated = value.length >= RESULT_CELL_LIMIT
                            const preview = previewOf(value)
                            const openable = value !== "NULL" && value !== ""
                            const open = () => post({ command: "openValue", id: tab.id, column: index, value })
                            const isSelected = selected?.tabId === tab.id && selected.row === rowIndex && selected.column === index
                            return <td
                                class={(openable ? "cell " : "") + (truncated ? "truncated" : numeric ? "number" : "value") + (isSelected ? " selected" : "")}
                                data-selected={isSelected ? "true" : undefined}
                                // The grid has no per-cell focus, so the keyboard follows the selection:
                                // the selected cell is the only tab stop, and Enter opens it.
                                tabIndex={isSelected ? 0 : -1}
                                onClick={() => setSelected({ tabId: tab.id, row: rowIndex, column: index })}
                                onDblClick={openable ? open : undefined}
                                onKeyDown={(event) => {
                                    if (event.key === "Escape") { setSelected(null); return }
                                    if ((event.key === "Enter" || event.key === "F2") && openable) { event.preventDefault(); open() }
                                }}
                                title={openable ? (truncated ? "Double-click to open the value as far as it was read" : "Double-click to open the full value in an editor tab") : undefined}>
                                {preview.more === "" ? preview.text : <>{preview.text}<span class="more">{preview.more}</span></>}
                            </td>
                        })}</tr>)}</tbody>
                    </table>
                </div>}
                <div class="foot" data-testid="result-foot">
                    {tab.running
                        ? "The statement is still running; this block fills when it returns."
                        : <>{notesOf(tab)} Click a cell to select it, double-click to open its value in an editor tab, and copy it with ⌘C or Ctrl+C (Esc clears the selection).</>}
                </div>
            </div>}
        </section>
    }

    const allOpen = tabs.length > 0 && tabs.every((tab) => expanded.includes(tab.id))
    return <>
        {tabs.length > 0 && <div class="stack-toolbar">
            <span class="count">{tabs.length} / 5</span>
            <button class="btn" onClick={() => { setPickerFor(null); setExpanded([]) }} disabled={expanded.length === 0}>Collapse all</button>
            <button class="btn" onClick={() => setExpanded(tabs.map((tab) => tab.id))} disabled={allOpen}>Expand all</button>
        </div>}

        {error !== "" && <div class="error">{error}</div>}

        {tabs.length === 0
            ? <div class="empty">
                <div><strong>No results</strong>Run a statement from the SQL editor; each result gets its own block here.</div>
            </div>
            : <div class="stack" ref={stack} role="list" aria-label="Query results">{tabs.map(result)}</div>}
    </>
}

render(<App />, document.body)
