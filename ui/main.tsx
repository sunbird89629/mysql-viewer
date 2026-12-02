import { render } from "preact"
import { useEffect, useRef, useState } from "preact/hooks"
import { QueryEditor } from "./query_editor"
import * as remote from "./remote"
import { Button } from "./components"
import { violation } from "../shared/readonly"
import { Table, useTableStore } from "./table"
import { ExplorerSchema } from "./schema_view"
import { HistoryView } from "./history_view"
import { ColumnPicker } from "./column_picker"
import { useHistoryStore } from "./query-history"
import { onKeydown } from "./keybindings"
// @ts-ignore
import codiconTxt from "./codicon.txt?raw"
import { useEventListener } from "usehooks-ts"

export type VSCodeAPI = {
    postMessage(data: unknown): void
    getState(): unknown
    setState(value: unknown): void
}

declare global {
    interface Window {
        acquireVsCodeApi?: () => VSCodeAPI
    }
}

/** The loading bar: it animates while `body.querying` is set, so an idle panel draws nothing. */
const LoadingIndicator = () => <div class="progressbar" aria-hidden="true"></div>

/** The root element. */
const App = ({ initialTab, initialStructure }: { initialTab: "query" | "history", initialStructure?: string }) => {
    const [structure, setStructure] = useState(initialStructure)
    const pendingStructure = useRef<string>()
    const [showQueryEditor, setShowQueryEditor] = useState(false)
    const errorMessage = useTableStore((s) => s.errorMessage)
    const setViewerQuery = useTableStore((s) => s.setViewerQuery)
    const customViewerQuery = useTableStore((s) => s.customViewerQuery)
    const [viewerTab, setViewerTab] = useState<"query" | "history">(initialTab)
    const refresh = useTableStore((s) => s.refresh)

    // Register keyboard shortcuts
    useEventListener("keydown", onKeydown)

    // Call preventDefault() on unhandled contextmenu events while the context menu is open
    useEventListener("contextmenu", (ev) => {
        if (!document.querySelector<HTMLDialogElement>("#contextmenu")?.open) { return }
        if (ev.defaultPrevented) { return }
        ev.preventDefault()
        if (document.querySelector<HTMLDialogElement>("#contextmenu")!.open) {
            document.querySelector<HTMLDialogElement>("#contextmenu")!.close()
        }
    }, { current: document.body })

    // Query draft, ordering, filtering and the read-only query mode.
    const sort = useTableStore((s) => s.sort)
    const setSort = useTableStore((s) => s.setSort)
    const filter = useTableStore((s) => s.filter)
    const setFilter = useTableStore((s) => s.setFilter)
    const invalidQuery = useTableStore((s) => s.invalidQuery)
    const numRecords = useTableStore((s) => s.paging.numRecords)
    const viewerLoading = useTableStore((s) => s.viewerLoading)
    const viewerStale = useTableStore((s) => s.viewerStale)
    const [queryDraft, setQueryDraft] = useState(customViewerQuery)
    const [queryError, setQueryError] = useState("")
    const [filterDraft, setFilterDraft] = useState(filter)
    const [pendingLeaveQuery, setPendingLeaveQuery] = useState(false)
    const leaveQueryDialogRef = useRef<HTMLDialogElement>(null)
    const [queryTextarea, setQueryTextarea] = useState<HTMLTextAreaElement | null>(null)
    const filterTimer = useRef<number | undefined>(undefined)

    const queryDraftDirty = queryDraft.trim() !== customViewerQuery.trim() && queryDraft.trim() !== ""
    const queryIsEmpty = customViewerQuery.trim() === ""
    const examples = [
        "SELECT * FROM `table-name`",
        "SELECT TABLE_NAME, TABLE_ROWS FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()",
        "SHOW CREATE TABLE `table-name`",
    ]

    useEffect(() => { setQueryDraft(customViewerQuery) }, [customViewerQuery])
    useEffect(() => { setFilterDraft(filter) }, [filter])
    useEffect(() => { if (viewerTab === "query") { queryTextarea?.focus() } }, [viewerTab, queryTextarea])
    useEffect(() => {
        if (!pendingLeaveQuery) { return }
        leaveQueryDialogRef.current?.showModal()
    }, [pendingLeaveQuery])
    useEventListener("close", () => { setPendingLeaveQuery(false) }, leaveQueryDialogRef)

    useEventListener("message", ({ data }) => {
        if (!remote.isVSCode || data?.type !== "sqlite3-editor-viewer-tab") { return }
        if (data.tab === "schema" && typeof data.tableName === "string") {
            if (!structure && viewerTab !== "history" && queryDraftDirty) {
                pendingStructure.current = data.tableName
                setPendingLeaveQuery(true)
            } else { setStructure(data.tableName) }
            return
        }
        setStructure(undefined)
        pendingStructure.current = undefined
        if (data.tab === "history") { setViewerTab("history") }
    })
    useEffect(() => { if (remote.isVSCode) { void remote.post("/viewerReady", {}).catch(console.error) } }, [])
    const applyFilter = (value: string) => {
        window.clearTimeout(filterTimer.current)
        setFilter(value).catch(console.error)
    }
    /** Runs a statement through the read-only viewer and records it in the history when it succeeds. */
    const execute = async (text: string) => {
        const sql = text.trim().replace(/;\s*$/, "")
        if (sql === "") { setQueryError("Enter a SQL query first."); return }
        // The same policy the host enforces, so the viewer and the SQL editor never disagree about
        // what is a read.
        if (violation(sql) !== null) { setQueryError("The viewer is read-only. Use the SQL Editor for other statements."); return }
        setQueryError("")
        const started = performance.now()
        try {
            await setViewerQuery({ customViewerQuery: sql })
        } catch (err) {
            console.error(err)
            return  // a failed statement leaves no history entry
        }
        const table = useTableStore.getState()
        useHistoryStore.getState().record({
            sql,
            database: table.sessionDatabase,
            executedAt: Date.now(),
            durationMs: performance.now() - started,
            rows: Number(table.paging.numRecords),
            truncated: false,
        })
    }
    const runQuery = () => execute(queryDraft)
    /** Replays a stored statement: the mode switch and the read-only check are the same as typing it. */
    const replay = (entry: { sql: string }) => {
        setQueryDraft(entry.sql)
        setViewerTab("query")
        void execute(entry.sql)
    }

    const visibleColumns = useTableStore((s) => s.visibleColumns)
    const setVisibleColumns = useTableStore((s) => s.setVisibleColumns)
    const columns = useTableStore((s) => s.columns)
    const historyCount = useHistoryStore((s) => s.entries.length)
    const openSQL = (prefill: string) => { void remote.openNativeQuery(undefined, prefill).catch(console.error) }

    if (structure) { return <ExplorerSchema key={structure} name={structure} onBack={() => setStructure(undefined)} /> }

    return <>
        {/* @vscode/codicons/dist/codicon.svg, https://github.com/microsoft/vscode-codicons, Attribution 4.0 International */}
        <svg xmlns="http://www.w3.org/2000/svg" xmlnsXlink="http://www.w3.org/1999/xlink" dangerouslySetInnerHTML={{ __html: codiconTxt }}></svg>

        <LoadingIndicator />

        <section class="query-area" aria-label="Query and actions">
            <div class="viewer-toolbar">
                <div class="viewer-globals">
                    <Button onClick={() => {
                        if (!remote.isVSCode) { setShowQueryEditor(!showQueryEditor); return }
                        openSQL("")
                    }} data-testid="query-editor-toggle">SQL Editor</Button>
                    {viewerTab === "query" && <Button secondary disabled={viewerLoading || queryIsEmpty} onClick={() => {
                        void refresh().catch(console.error)
                    }} data-testid="refresh">Refresh</Button>}
                </div>
            </div>

            <nav class="viewer-tabs" role="tablist" aria-label="Viewer tab">
                <button type="button" role="tab" aria-selected={viewerTab === "query"} class={viewerTab === "query" ? "active" : ""} onClick={() => { setViewerTab("query") }} data-testid="mode-query">Custom query{queryDraftDirty && <span class="viewer-dirty-dot" title="This draft has not been run">●</span>}</button>
                <button type="button" role="tab" aria-selected={viewerTab === "history"} class={viewerTab === "history" ? "active" : ""} onClick={() => { setViewerTab("history") }} data-testid="history-button">History{historyCount > 0 && <span class="viewer-tab-count">{historyCount}</span>}</button>
            </nav>

            {viewerTab === "query" && <section class="viewer-query" aria-label="Custom query">
                <textarea
                    ref={setQueryTextarea}
                    class="viewer-query-sql"
                    spellcheck={false}
                    autocomplete="off"
                    placeholder="SELECT * FROM `table-name`"
                    aria-label="Custom query SQL"
                    data-testid="custom-query-input"
                    value={queryDraft}
                    onInput={(ev) => { setQueryDraft(ev.currentTarget.value); setQueryError("") }}
                    onKeyDown={(ev) => {
                        if (ev.ctrlKey && ev.code === "Enter") { ev.preventDefault(); ev.stopPropagation(); runQuery().catch(console.error) }
                    }}
                ></textarea>
                {queryDraft.trim() === "" && <div class="viewer-query-examples">
                    <span>Try</span>
                    {examples.map((sql) => <button type="button" class="viewer-query-example" key={sql} onClick={() => { setQueryDraft(sql); queryTextarea?.focus() }}>{sql}</button>)}
                </div>}
                <div class="viewer-query-actions">
                    <Button onClick={() => { runQuery().catch(console.error) }} data-testid="run-query">Run query<span class="opacity-60 ml-2 [font-size:70%]">Ctrl+Enter</span></Button>
                    {remote.isVSCode && <Button secondary={true} data-testid="open-in-sql-editor" onClick={() => { openSQL(queryDraft) }}>Open in SQL Editor</Button>}
                    <span class="viewer-query-hint">Read-only · counting a complex query can take a while</span>
                </div>
                {(queryError !== "" || invalidQuery !== null) && <p class="viewer-error" role="alert" data-testid="query-error">{queryError !== "" ? queryError : invalidQuery}</p>}
            </section>}
        </section>

        <section class="data-area" aria-label={viewerTab === "history" ? "Query history" : "Query results"}>
            <div class="viewer-meta" style={{ display: viewerTab === "query" ? undefined : "none" }}>
                <div class="viewer-meta-info">
                    <span class="viewer-readonly-badge">Read-only</span>
                    {viewerLoading && <span class="viewer-loading-chip" role="status">Loading…</span>}
                    {viewerStale && <span class="viewer-stale-chip">Showing the last successful result</span>}
                    <span data-testid="row-count">{numRecords.toString()} {numRecords === 1n ? "row" : "rows"}</span>
                    {sort !== null && <span class="viewer-meta-sub">· sorted by {sort.column} {sort.direction === "asc" ? "↑" : "↓"}</span>}
                    {filter.trim() !== "" && <span class="viewer-meta-sub">· filtered</span>}
                    <span class="viewer-meta-sub" data-testid="capability-notice" title="Completion, code lenses and syntax diagnostics are unavailable in this box; completion works in SQL documents.">· completion in SQL documents only</span>
                </div>
                <div class="viewer-meta-actions">
                    {columns.length > 0 && <ColumnPicker columns={columns} visible={visibleColumns} onChange={setVisibleColumns} />}
                    <input
                        class="viewer-filter"
                        aria-label="Filter rows"
                        placeholder="Filter rows…"
                        data-testid="viewer-filter"
                        value={filterDraft}
                        disabled={queryIsEmpty}
                        onInput={(ev) => {
                            const value = ev.currentTarget.value
                            setFilterDraft(value)
                            window.clearTimeout(filterTimer.current)
                            filterTimer.current = window.setTimeout(() => { applyFilter(value) }, 250)
                        }}
                        onKeyDown={(ev) => {
                            if (ev.key === "Enter") { ev.preventDefault(); window.clearTimeout(filterTimer.current); applyFilter(filterDraft) }
                        }}
                        onBlur={() => { window.clearTimeout(filterTimer.current); applyFilter(filterDraft) }}
                    />
                    {sort !== null && <button type="button" class="viewer-clear-sort" onClick={() => { setSort(null).catch(console.error) }} data-testid="clear-sort">Clear sort ×</button>}
                </div>
            </div>
            {/* Query history */}
            {viewerTab === "history" && <HistoryView onReplay={replay} onOpen={remote.isVSCode ? openSQL : undefined} />}

            {/* Query result */}
            {viewerTab === "query" && <>
                {queryIsEmpty
                    ? <div class="viewer-empty" data-testid="empty-query">
                        <strong>Run a query to see results</strong>
                        <p>Type a read-only SQL statement above, or pick one of the examples.</p>
                    </div>
                    : <div class="relative w-max max-w-full pl-[var(--page-padding)] pr-[var(--page-padding)]">
                        <Table />
                    </div>}
            </>}
        </section>

        {/* Error Message */}
        {errorMessage && <p class="text-error-fg bg-error-bg [padding:10px]">
            <pre class="whitespace-pre-wrap [font-size:inherit] overflow-auto h-28">{errorMessage}</pre>
            <Button class="mt-[10px]" onClick={() => useTableStore.setState({ errorMessage: "" })}>Close</Button>
        </p>}

        <div style={{ display: showQueryEditor ? undefined : "none" }}><QueryEditor /></div>

        {/* Confirmation Dialog for an unexecuted query draft */}
        <dialog class="py-4 px-8 bg-gray-100 shadow-lg mx-auto mt-[10vh]" ref={leaveQueryDialogRef}>
            <h2 class="pb-2 pl-0 text-center [font-size:120%]">This query has not been run</h2>
            <p class="pb-3 text-center">The draft is kept, and you can continue editing it next time.</p>
            <div class="float-right">
                <Button class="mr-1" onClick={() => { pendingStructure.current = undefined; setPendingLeaveQuery(false); leaveQueryDialogRef.current?.close() }} data-testid="query-dialog > keep-editing">Keep editing</Button>
                <Button secondary={true} onClick={() => { setPendingLeaveQuery(false); leaveQueryDialogRef.current?.close()
                    const target = pendingStructure.current
                    pendingStructure.current = undefined
                    if (target) { setStructure(target) } }} data-testid="query-dialog > keep-draft">Keep draft and open</Button>
            </div>
        </dialog>

        <dialog
            id="contextmenu"
            class="contextmenu"
            onClick={(ev) => { ev.currentTarget.close() }}></dialog>
    </>
}

;(async () => {
    await remote.downloadState()
    await useHistoryStore.getState().hydrate()
    const session = await remote.session().catch(() => undefined)
    if (session?.database) { useTableStore.setState({ sessionDatabase: session.database }) }
    // The workspace panel lands on History. The standalone development build has no database tree or
    // native SQL editor, so it opens Custom query instead.
    const initialTab = remote.isVSCode ? "history" : "query"
    render(<App initialTab={initialTab} initialStructure={session?.tab === "schema" ? session.tableName : undefined} />, document.body)
})().catch((err) => {
    console.error(err)
    document.write(err)
    document.write(useTableStore.getState().errorMessage)
})
