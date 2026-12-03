import { useEffect, useRef, useState } from "preact/hooks"
import { Button } from "./components"
import { useHistoryStore, summarize } from "./query-history"
import type { HistoryEntry } from "./query-history"

const time = (executedAt: number) => new Date(executedAt).toLocaleString()
const duration = (ms: number) => ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`
const UNDO_MS = 3_000

/** Lists executed queries and replays the selected one, or previews it when the host has an SQL editor. */
export const HistoryView = (props: { onReplay?: (entry: HistoryEntry) => void, onOpen?: (sql: string) => void, label?: string }) => {
    const currentEntries = useHistoryStore((s) => s.entries)
    const previousEntries = useHistoryStore((s) => s.previousEntries)
    const remove = useHistoryStore((s) => s.remove)
    const restore = useHistoryStore((s) => s.restore)
    const clear = useHistoryStore((s) => s.clear)
    const saveFailed = useHistoryStore((s) => s.saveFailed)
    const [filter, setFilter] = useState("")
    const [confirming, setConfirming] = useState(false)
    const [active, setActive] = useState(0)
    const [selectedAt, setSelectedAt] = useState<number | null>(null)
    const [showPrevious, setShowPrevious] = useState(false)
    const [undone, setUndone] = useState<{ entry: HistoryEntry, index: number } | null>(null)
    const confirmRef = useRef<HTMLDialogElement>(null)
    const filterRef = useRef<HTMLInputElement>(null)
    const listRef = useRef<HTMLOListElement>(null)

    const previewMode = props.onOpen !== undefined
    const entries = showPrevious ? previousEntries : currentEntries
    const needle = filter.trim().toLowerCase()
    const visible = needle === "" ? entries : entries.filter((entry) => entry.sql.toLowerCase().includes(needle))
    const selected = visible.find((entry) => entry.executedAt === selectedAt)
    const activeRow = previewMode ? selected : visible[Math.min(active, Math.max(0, visible.length - 1))]

    useEffect(() => {
        if (confirming) { confirmRef.current?.showModal() } else { confirmRef.current?.close() }
    }, [confirming])
    useEffect(() => { setActive(0) }, [needle])
    useEffect(() => {
        if (undone === null) { return }
        const timer = setTimeout(() => setUndone(null), UNDO_MS)
        return () => clearTimeout(timer)
    }, [undone])
    // Keep the selected row visible while walking the list with the arrow keys.
    useEffect(() => {
        listRef.current?.querySelector<HTMLElement>('[data-active="true"]')?.scrollIntoView({ block: "nearest" })
    }, [active, needle, selectedAt])

    const deleteAt = (index: number) => {
        const entry = visible[index]
        if (entry === undefined || showPrevious) { return }
        setUndone({ entry, index: entries.indexOf(entry) })
        remove(entry.executedAt)
        setActive(Math.max(0, Math.min(index, visible.length - 2)))
    }

    const onKeyDown = (ev: KeyboardEvent) => {
        if (visible.length === 0) { return }
        const index = previewMode ? visible.findIndex((entry) => entry === selected) : Math.min(active, visible.length - 1)
        if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
            ev.preventDefault()
            ev.stopPropagation()
            const next = ev.key === "ArrowDown" ? (index + 1) % visible.length : (Math.max(index, 0) - 1 + visible.length) % visible.length
            if (previewMode) { setSelectedAt(visible[next]!.executedAt); listRef.current?.focus() } else { setActive(next) }
        } else if (ev.key === "Enter" && ev.target === listRef.current) {
            ev.preventDefault()
            ev.stopPropagation()
            const entry = visible[Math.max(index, 0)]
            if (entry === undefined) { return }
            if (!previewMode) { props.onReplay?.(entry) }
            else if (selected === undefined) { setSelectedAt(entry.executedAt) }
            else if (!showPrevious && !entry.truncated) { props.onOpen?.(entry.sql) }
        } else if ((ev.key === "Delete" || ev.key === "Backspace") && index >= 0 && !showPrevious) {
            ev.preventDefault()
            ev.stopPropagation()
            deleteAt(index)
        }
    }

    return <section class={previewMode ? "history-view history-preview-mode" : "history-view"} data-testid="history-view">
        <div class="history-heading">
            <div>
                <h2>{showPrevious ? "Previous workspace history" : previewMode ? "Query History" : "Query history"}</h2>
                <p>
                    {props.label !== undefined && <span data-testid="history-connection">{props.label}<span class="history-sep"> · </span></span>}
                    <span data-testid="history-count">{entries.length}</span> saved {entries.length === 1 ? "query" : "queries"}
                    {needle !== "" && <span data-testid="history-match"> · {visible.length} / {entries.length} matching</span>}
                </p>
            </div>
            <div class="history-actions">
                {previewMode && previousEntries.length > 0 && <Button secondary onClick={() => {
                    setShowPrevious(!showPrevious)
                    setSelectedAt(null)
                    setFilter("")
                    setUndone(null)
                }}>{showPrevious ? "Back to recent queries" : "Previous history"}</Button>}
                <input
                    ref={filterRef}
                    class="history-filter"
                    aria-label="Filter history"
                    placeholder="Filter history…"
                    data-testid="history-filter"
                    value={filter}
                    onInput={(ev) => setFilter(ev.currentTarget.value)} />
                {!showPrevious && <Button secondary disabled={entries.length === 0} onClick={() => setConfirming(true)} data-testid="history-clear">Clear all</Button>}
            </div>
        </div>
        {!previewMode && <p class="history-note" data-testid="history-note">Replaying runs the statement again, so you see the current data. The statements are stored in plain text in this workspace's state.</p>}
        {showPrevious && <p class="history-note">These entries were saved before history was linked to individual connections. Select a statement to view or copy it.</p>}
        {saveFailed && <p class="viewer-error" role="alert" data-testid="history-save-error">The history could not be saved to the workspace state.</p>}

        {undone !== null && <div class="history-undo" data-testid="history-undo">
            Deleted one saved query
            <button type="button" class="history-undo-action" onClick={() => { restore(undone.entry, undone.index); setUndone(null) }} data-testid="history-undo-button">Undo</button>
        </div>}

        {entries.length === 0
            ? <div class="viewer-empty" data-testid="history-empty">
                <strong>No queries yet</strong>
                <p>{previewMode ? "Successful queries from SQL Editor and SQL Notebook appear here." : "Run a statement in Custom query mode; the ones that succeed appear here."}</p>
            </div>
            : visible.length === 0
                ? <div class="viewer-empty" data-testid="history-no-match">
                    <strong>No matching query</strong>
                    <p>Clear the filter to see every saved statement.</p>
                    <Button class="mt-2" secondary onClick={() => { setFilter(""); filterRef.current?.focus() }} data-testid="history-clear-filter">Clear filter</Button>
                </div>
                : <div class={previewMode ? "history-split" : undefined}><ol class="history-list" ref={listRef} tabIndex={0} aria-label="Saved queries" data-testid="history-list" onKeyDown={onKeyDown}>
                    {visible.map((entry, index) => <li class="history-item" data-testid="history-item" data-active={entry === activeRow} key={entry.executedAt}>
                        <button type="button" class="history-replay" onClick={() => { if (previewMode) { setSelectedAt(entry.executedAt) } else { props.onReplay?.(entry) } }} data-testid={previewMode ? "history-preview-entry" : "history-replay"} aria-pressed={previewMode ? entry === selected : undefined} title={previewMode ? "Preview statement" : "Run this statement again"}>
                            <code class="history-sql">{summarize(entry.sql)}</code>
                            <span class="history-meta">
                                <span>{entry.database}</span>
                                <span class="history-sep">·</span>
                                <span>{time(entry.executedAt)}</span>
                                <span class="history-sep">·</span>
                                <span>{duration(entry.durationMs)}</span>
                                <span class="history-sep">·</span>
                                <span>{entry.rows} {entry.rows === 1 ? "row" : "rows"}</span>
                                {entry.truncated && <span class="history-badge">truncated</span>}
                            </span>
                        </button>
                        {!showPrevious && <span class="history-side">
                            {!previewMode && <button type="button" class="history-icon" aria-label="Run again" title="Run again" onClick={() => props.onReplay?.(entry)}>↻</button>}
                            <button type="button" class="history-icon history-delete" aria-label="Delete this entry" title="Delete this entry" onClick={() => deleteAt(index)} data-testid="history-delete">×</button>
                        </span>}
                    </li>)}
                </ol>
                    {previewMode && <div class="history-preview" data-testid="history-preview">
                        {selected === undefined ? <div class="viewer-empty">
                            <strong>Select a query</strong>
                            <p>{showPrevious ? "The saved statement appears here." : "Preview the statement before opening it in SQL Editor."}</p>
                        </div> : <>
                            <div class="history-preview-toolbar">
                                <strong>SQL preview</strong>
                                {showPrevious || selected.truncated
                                    ? <Button secondary onClick={() => { void navigator.clipboard.writeText(selected.sql).catch(console.error) }}>Copy SQL</Button>
                                    : <Button onClick={() => props.onOpen?.(selected.sql)} data-testid="history-open-sql">Open in SQL Editor</Button>}
                            </div>
                            {selected.truncated && <p class="history-note">Only the first 8,000 characters were saved.</p>}
                            <pre><code>{selected.sql}</code></pre>
                        </>}
                    </div>}
                </div>}

        <div class="history-foot">
            <span>{showPrevious ? "↑ ↓ select" : previewMode ? "↑ ↓ select · Enter open · Delete remove" : "↑ ↓ select · Enter replay · Delete remove"}</span>
            <span class="history-foot-spacer"></span>
            <span>Newest 100 kept · each statement at most 8,000 characters</span>
        </div>

        <dialog ref={confirmRef} class="py-4 px-8 bg-gray-100 shadow-lg mx-auto mt-[10vh]">
            <h2 class="pb-2 pl-0 text-center [font-size:120%]">Clear the whole query history?</h2>
            <p class="pb-3 text-center">{previewMode ? "Saved statements for this connection are removed from this workspace." : "Saved statements are removed from this workspace."} Queries that are already open are not affected.</p>
            <div class="float-right">
                <Button class="mr-1" onClick={() => { setConfirming(false); clear() }} data-testid="history-clear-confirm">Clear history</Button>
                <Button secondary onClick={() => setConfirming(false)} data-testid="history-clear-cancel">Cancel</Button>
            </div>
        </dialog>
    </section>
}
