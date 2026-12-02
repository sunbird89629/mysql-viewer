import { useRef, useMemo, useState, useEffect } from "preact/hooks"
import * as remote from "./remote"
import { persistentRef, renderContextmenu } from "./components"
import { BigintMath, createStore } from "./util"
import deepEqual from "fast-deep-equal"
import { escapeIdentifier, filterClause, orderClause } from "./dialect"
import type { ColumnInfo } from "./dialect"

/** How much of the accumulated error text is kept; the panel shows a handful of lines. */
const ERROR_MESSAGE_LIMIT = 4_000

export const PAGE_SIZE = 10n
export const pageCount = (count: bigint) => (count + PAGE_SIZE - 1n) / PAGE_SIZE
export const pageOffset = (top: bigint, count: bigint) => {
    const last = count > 0n ? (pageCount(count) - 1n) * PAGE_SIZE : 0n
    return BigintMath.max(0n, BigintMath.min(last, (top / PAGE_SIZE) * PAGE_SIZE))
}

export const useTableStore = createStore("useTableStore", {
    paging: {
        /** scrollTop */
        visibleAreaTop: 0n,
        /** the number of records in the table */
        numRecords: 0n,
        /** the number of rows visible at a time */
        visibleAreaSize: PAGE_SIZE,
    },
    /** error messages */
    errorMessage: "",
    /** The custom query whose result the viewer shows. Empty means there is nothing to show yet. */
    customViewerQuery: "",
    /** Orders the viewer rows by this column when set. `null` keeps the order of the custom query. */
    sort: null as { column: string, direction: "asc" | "desc" } | null,
    /** Case-insensitive text filter matched against every column of the viewer. Applied by the database, not in the browser. */
    filter: "",
    /** True while the viewer is fetching rows, so that the UI can show progress and disable navigation. */
    viewerLoading: false,
    /** True when the displayed rows come from the last successful query after a failed one. */
    viewerStale: false,
    /** The cell selected in the viewer. Selection never enables editing. */
    selectedCell: null as { row: number, column: string } | null,
    _rerender: {} as Record<string, never>,
    /** The columns to be queried, sorted by their position in the result. */
    visibleColumns: [] as string[],
    /** error messages of the viewer */
    invalidQuery: null as string | null,
    /** the list of columns in the result */
    columns: [] as ColumnInfo[],
    /** The database this session is attached to, shown in the query history. */
    sessionDatabase: "",
    /** the records in the visible area */
    records: [] as readonly { readonly [key in string]: Readonly<remote.MySqlValue> }[],
}, (set, get) => {
    let reloadGeneration = 0
    /** Clears the result when there is no query. */
    const clearViewer = () => {
        const { paging } = get()
        set({ invalidQuery: null, viewerStale: false, selectedCell: null, records: [], columns: [], visibleColumns: [], paging: { ...paging, numRecords: 0n, visibleAreaTop: 0n } })
    }
    /** Queries the visible area of the custom query. */
    const reloadTable = async (reloadSchema: boolean, reloadRecordCount: boolean) => {
        const generation = ++reloadGeneration
        set({ viewerLoading: true })
        try {
            const state = get()
            if (state.customViewerQuery.trim() === "") { clearViewer(); return }
            // MySQL requires an alias on every derived table.
            const subquery = `(${state.customViewerQuery}) AS viewer_query`
            const columns = !reloadSchema ? state.columns : (await remote.query(`SELECT * FROM ${subquery} LIMIT 0`, [], { withoutLogging: true }))?.columns.map((name): ColumnInfo => ({ name, type: "", nullable: true, default: null, primaryKey: false, autoIncrement: false })) ?? []

            const selectedColumns = columns.map(({ name }) => name)
            // Filtering happens in the database so that it applies to the whole result, not just the visible page.
            const activeColumns = state.columns.filter((column) => selectedColumns.includes(column.name))
            const filter = filterClause(activeColumns.length ? activeColumns : columns, state.filter)
            // Sorting also happens in the database so that page 2 continues where page 1 ended.
            const sort = state.sort !== null && columns.some((column) => column.name === state.sort!.column) ? state.sort : null
            const order = orderClause(sort, columns)

            if (generation !== reloadGeneration) { return }
            if (reloadRecordCount) {
                const where = filter.sql === "" ? "" : ` WHERE ${filter.sql}`
                const counted = (await remote.query(`SELECT COUNT(*) AS count FROM ${subquery}${where}`, filter.params, { withoutLogging: true }))?.records[0]?.count
                if (generation !== reloadGeneration) { return }
                const numRecords = typeof counted === "bigint" ? counted : BigInt(Number(counted ?? 0))
                await setPaging({ numRecords }, true)
            }

            const current = get()
            const where = filter.sql === "" ? "" : ` WHERE ${filter.sql}`
            const chosen = reloadSchema ? selectedColumns : getVisibleColumns()
            const selected = `SELECT ${chosen.map(escapeIdentifier).join(", ")} FROM ${subquery}${where}${order} LIMIT ? OFFSET ?`
            const records = (await remote.query(selected, [...filter.params, current.paging.visibleAreaSize, current.paging.visibleAreaTop], { withoutLogging: true, coalesceKey: reloadSchema || reloadRecordCount ? undefined : "visible-page" }))?.records ?? []
            if (generation !== reloadGeneration) { return }

            if (!reloadSchema) {
                set({ records, columns, invalidQuery: null, viewerStale: false, selectedCell: null })
            } else {
                set({
                    invalidQuery: null,
                    viewerStale: false,
                    columns,
                    visibleColumns: selectedColumns,
                    records,
                })
            }
        } catch (err) {
            if (generation !== reloadGeneration) { return }
            // Keep the rows that are still displayed; mark them as a previous result.
            set({
                invalidQuery: typeof err === "object" && err !== null && "message" in err ? err.message + "" : err + "",
                viewerStale: get().records.length > 0,
            })
            throw err
        } finally {
            // A newer request keeps the indicator visible until it finishes.
            if (generation === reloadGeneration) { set({ viewerLoading: false }) }
        }
    }
    const setViewerQuery = async (opts: { customViewerQuery?: string }) => {
        const previous = get()
        const changed = opts.customViewerQuery !== undefined && opts.customViewerQuery !== previous.customViewerQuery
        // Sorting refers to columns of the previous result, so it is dropped when the query changes.
        set(changed ? { ...opts, sort: null, paging: { ...previous.paging, visibleAreaTop: 0n } } : opts)
        await reloadTable(true, true)
    }
    const setPaging = async (opts: { visibleAreaTop?: bigint, numRecords?: bigint, visibleAreaSize?: bigint }, withoutTableReloading?: true) => {
        let paging = { ...get().paging, ...opts }
        paging.visibleAreaSize = PAGE_SIZE
        paging.visibleAreaTop = pageOffset(paging.visibleAreaTop, paging.numRecords)
        if (deepEqual(get().paging, paging)) { return }
        // Update paging before querying the database. Otherwise the scrollbar will vibrate.
        set({ paging })
        if (!withoutTableReloading) {
            await reloadTable(false, false)
        }
    }
    /** Orders the viewer rows by the given column in the database, or restores the natural order when null. */
    const setSort = async (sort: { column: string, direction: "asc" | "desc" } | null) => {
        set({ sort, paging: { ...get().paging, visibleAreaTop: 0n } })
        await reloadTable(false, false)
    }
    /** Filters the viewer rows in the database so that the filter applies to the whole result, not to one page. */
    const setFilter = async (filter: string) => {
        if (filter === get().filter) { return }
        set({ filter, paging: { ...get().paging, visibleAreaTop: 0n } })
        await reloadTable(false, true)
    }
    const getVisibleColumns = () => get().visibleColumns
    return {
        setViewerQuery,
        setSort,
        setFilter,
        setPaging,
        setVisibleColumns: async (columns: string[]) => {
            if (columns.length === 0) { throw new Error("At least one column must stay visible.") }
            const { columns: all, sort } = get()
            columns = [...new Set(columns)]  // remove duplicates
            const unknown = columns.filter((column) => !all.some((v) => v.name === column))
            if (unknown.length > 0) { throw new Error(`Unknown column: ${unknown.join(", ")}`) }
            // A hidden column cannot stay the sort key, or the order would look unexplained.
            const sortAfter = sort !== null && !columns.includes(sort.column) ? null : sort
            set({
                visibleColumns: columns.sort((a, b) => all.findIndex((v) => v.name === a) - all.findIndex((v) => v.name === b)),
                ...(sortAfter !== sort ? { sort: null } : {}),
            })
            await reloadTable(false, false)
        },
        rerender: () => set({ _rerender: {} }),
        // Only the tail is kept: a long session of failing reads would otherwise grow this string
        // without a bound, and the panel shows the last few lines anyway.
        addErrorMessage: (value: string) => set((s) => ({ errorMessage: (s.errorMessage + value + "\n").slice(-ERROR_MESSAGE_LIMIT) })),
        /** Re-runs the current query. This is the only refresh path: the session does not poll. */
        refresh: async () => { await reloadTable(true, true) },
    }
})

export const Table = () => {
    const visibleAreaTop = useTableStore((s) => s.paging.visibleAreaTop)
    const visibleAreaSize = useTableStore((s) => Number(s.paging.visibleAreaSize))
    const numRecords = useTableStore((s) => s.paging.numRecords)
    const sort = useTableStore((s) => s.sort)
    const setSort = useTableStore((s) => s.setSort)
    const viewerLoading = useTableStore((s) => s.viewerLoading)
    const columns = useTableStore((s) => s.columns)
    const records = useTableStore((s) => s.records)
    const setPaging = useTableStore((s) => s.setPaging)
    const visibleColumns = useTableStore((s) => s.visibleColumns)
    const setVisibleColumns = useTableStore((s) => s.setVisibleColumns)

    const [previewSelection, setPreviewSelection] = useState<{ query: string, page: bigint, row: number, record: typeof records[number] } | null>(null)
    const previewQuery = useTableStore((s) => s.customViewerQuery)

    /** Column widths are one preference for the result grid. */
    const columnWidthCaches = persistentRef<Record<string, (number | undefined | null)[]>>("columnWidths_v4", {})
    const getColumnWidths = () => {
        const result: number[] = []
        for (let i = 0; i < columns.length; i++) {
            result.push(columnWidthCaches.current.result?.[i] ?? (columns.length === 1 ? 250 : 150))
        }
        return result
    }
    const tableRef = useRef<HTMLTableElement>(null)

    /** True while the pointer is dragging a column border, so that the click that ends the drag does not sort. */
    const resized = useRef(false)

    const showSkeleton = viewerLoading && records.length === 0

    return <>
        <div class={"max-w-full overflow-x-auto w-max" + (viewerLoading && !showSkeleton ? " viewer-refreshing" : "")} >
            {/* Table */}
            <table ref={tableRef} class="viewer w-max border-collapse table-fixed bg-white [box-shadow:0_0_0px_2px_#000000ad]" data-testid="viewer-table" aria-busy={viewerLoading}>
                {/* Table Header */}
                <thead class="text-black bg-[var(--gutter-color)] [outline:rgb(181,181,181)_1px_solid]">
                    <tr>
                        <th class="font-normal select-none pt-[3px] pb-[3px] pl-[1em] pr-[1em]"></th>
                        {columns.filter((v) => visibleColumns.includes(v.name)).map(({ name, type, nullable, default: defaultValue, primaryKey, autoIncrement: isAutoIncrement }, i) => <th
                            scope="col"
                            style={{ width: getColumnWidths()[i]! }}
                            class={"font-normal select-none clickable" + (sort?.column === name ? " sorted" : "")}
                            title={`Sort by ${name}`}
                            aria-sort={sort?.column === name ? (sort.direction === "asc" ? "ascending" : "descending") : undefined}
                            onClick={() => {
                                if (resized.current) { resized.current = false; return }
                                setSort(sort?.column === name ? (sort.direction === "asc" ? { column: name, direction: "desc" } : null) : { column: name, direction: "asc" }).catch(console.error)
                            }}
                            onMouseMove={(ev) => {
                                const rect = ev.currentTarget.getBoundingClientRect()
                                if (rect.right - ev.clientX < 20) {
                                    ev.currentTarget.classList.add("ew-resize")
                                } else {
                                    ev.currentTarget.classList.remove("ew-resize")
                                }
                            }}
                            onMouseDown={(ev) => {
                                if (ev.button === 2) { return } // right click

                                const th = ev.currentTarget
                                const rect = th.getBoundingClientRect()
                                if (rect.right - ev.clientX < 20) {
                                    resized.current = true
                                    const mouseMove = (ev: MouseEvent) => {
                                        const widths = [...(columnWidthCaches.current.result ?? [])]
                                        widths[i] = Math.max(50, ev.clientX - rect.left)
                                        columnWidthCaches.current = { ...columnWidthCaches.current, result: widths }
                                        th.style.width = widths[i]! + "px"
                                        for (const td of tableRef.current?.querySelectorAll<HTMLElement>(`td:nth-child(${i + 2})`) ?? []) {
                                            td.style.maxWidth = widths[i]! + "px"
                                        }
                                    }
                                    document.body.classList.add("ew-resize")
                                    window.addEventListener("mousemove", mouseMove)
                                    window.addEventListener("mouseup", () => {
                                        window.removeEventListener("mousemove", mouseMove)
                                        document.body.classList.remove("ew-resize")
                                        // The click event fires after mouseup; keep the flag for one turn.
                                        setTimeout(() => { resized.current = false }, 0)
                                    }, { once: true })
                                }
                            }}
                            onMouseLeave={(ev) => {
                                ev.currentTarget.classList.remove("ew-resize")
                            }}
                            onContextMenu={(ev) => {
                                renderContextmenu(ev, <>
                                    <button onClick={() => { setSort({ column: name, direction: "asc" }).catch(console.error) }}>Sort Ascending</button>
                                    <button onClick={() => { setSort({ column: name, direction: "desc" }).catch(console.error) }}>Sort Descending</button>
                                    {sort?.column === name && <button onClick={() => { setSort(null).catch(console.error) }}>Clear Sort</button>}
                                    <hr />
                                    <button disabled={visibleColumns.length === 1} onClick={async () => {
                                        await setVisibleColumns(visibleColumns.filter((v) => v !== name))
                                    }}>Hide</button>
                                    <hr />
                                    <button onClick={() => navigator.clipboard.writeText(name)}>Copy Column Name</button>
                                </>)
                            }}>
                            <code class="inline-block [word-break:break-word] [color:inherit] [font-family:inherit] [font-size:inherit]">
                                {name}
                                <span class="italic opacity-70">
                                    {!!type && <span> {type}</span>}
                                    {!nullable && <span> NOT NULL</span>}
                                    {defaultValue !== null && <span> DEFAULT {defaultValue}</span>}
                                    {primaryKey && <span> {isAutoIncrement ? <>PRIMARY KEY AUTO_INCREMENT</> : <>PRIMARY KEY</>}</span>}
                                </span>
                            </code>
                            {sort?.column === name && <span class="ml-1 text-primary-highlight" aria-hidden="true">{sort.direction === "asc" ? "▲" : "▼"}</span>}
                        </th>)}
                    </tr>
                </thead>

                {/* Table Body */}
                <tbody>
                    {/* Loading placeholders, only while there is nothing to show yet. */}
                    {showSkeleton && Array.from({ length: 10 }, (_, row) => <tr class="viewer-skeleton" key={"skeleton" + row}>
                        <td colSpan={visibleColumns.length + 1}><i></i></td>
                    </tr>)}

                    {/* Rows */}
                    {!showSkeleton && records.map((record, row) => <TableRow selected={previewSelection !== null && previewSelection.query === previewQuery && previewSelection.page === visibleAreaTop && previewSelection.row === row && previewSelection.record === record} onPreview={() => setPreviewSelection({ query: previewQuery, page: visibleAreaTop, row, record })} key={row} row={row} record={record} columnWidths={getColumnWidths()} rowNumber={visibleAreaTop + BigInt(row) + 1n} />)}

                    {/* Margin */}
                    {/* NOTE: `visibleAreaSize - records.length` can be negative while resizing the table. */}
                    {!showSkeleton && Array(Math.max(0, visibleAreaSize - records.length)).fill(0).map((_, row) => <EmptyTableRow key={row} columnWidths={getColumnWidths()} rowNumber={visibleAreaTop + BigInt(records.length + row) + 1n} />)}
                </tbody>
            </table>
        </div>

        <nav class="data-pagination" aria-label="Data pagination">
            <button type="button" disabled={viewerLoading || visibleAreaTop === 0n} onClick={() => { setPaging({ visibleAreaTop: visibleAreaTop - PAGE_SIZE }).catch(console.error) }}>Previous</button>
            <span class="data-pagination-page">Page <PageInput
                page={numRecords === 0n ? 0n : visibleAreaTop / PAGE_SIZE + 1n}
                totalPages={pageCount(numRecords)}
                disabled={viewerLoading || numRecords === 0n}
                onJump={(page) => { setPaging({ visibleAreaTop: (page - 1n) * PAGE_SIZE }).catch(console.error) }} /><span aria-hidden="true"> / </span><span data-testid="page-indicator">{pageCount(numRecords).toString()}</span></span>
            <button type="button" disabled={viewerLoading || visibleAreaTop + PAGE_SIZE >= numRecords} onClick={() => { setPaging({ visibleAreaTop: visibleAreaTop + PAGE_SIZE }).catch(console.error) }}>Next</button>
            <span class="data-pagination-range">{numRecords === 0n ? "No records" : `Rows ${visibleAreaTop + 1n}–${visibleAreaTop + BigInt(records.length)}`}</span>
        </nav>
    </>
}

/** Page number input; commits on Enter or blur so that typing does not reload the viewer on every key. */
const PageInput = (props: { page: bigint, totalPages: bigint, disabled: boolean, onJump: (page: bigint) => void }) => {
    const [draft, setDraft] = useState(props.page.toString())
    useEffect(() => { setDraft(props.page.toString()) }, [props.page])
    const commit = () => {
        let value = /^\d+$/.test(draft) ? BigInt(draft) : 1n
        value = BigintMath.max(1n, BigintMath.min(BigintMath.max(1n, props.totalPages), value))
        setDraft(value.toString())
        if (value !== props.page) { props.onJump(value) }
    }
    return <input
        class="data-pagination-input"
        data-testid="page-input"
        aria-label="Go to page"
        inputMode="numeric"
        disabled={props.disabled}
        value={draft}
        onChange={(ev) => setDraft(ev.currentTarget.value.replace(/\D/g, ""))}
        onBlur={commit}
        onKeyDown={(ev) => { if (ev.key === "Enter") { ev.preventDefault(); commit() } }}
    />
}

/**
 * How many bytes are written out as hex. A 10 MB BLOB would otherwise become a 20 MB string on the
 * way to the clipboard, which freezes the panel for a value a human cannot read anyway.
 */
const HEX_TEXT_LIMIT = 1_048_576

/** Plain-text form of a cell value, used by the read-only snapshot and the clipboard. */
export const cellText = (value: remote.MySqlValue): string => {
    if (value instanceof Uint8Array) {
        const hex = blob2hex(value, HEX_TEXT_LIMIT)
        return value.length > HEX_TEXT_LIMIT
            ? `0x${hex}\n-- ${value.length} bytes; the first ${HEX_TEXT_LIMIT} are shown. Read the rest with HEX(column) in the SQL editor.`
            : `0x${hex}`
    }
    return value === null ? "NULL" : String(value)
}

/**
 * Opens the full value in an editor tab (VS Code) or a new browser tab (development server).
 * The snapshot is read-only: there is no way to write it back.
 */
export const openValueSnapshot = async (value: remote.MySqlValue, column: string, rowIndex: number) => {
    const state = useTableStore.getState()
    const text = cellText(value)
    if (remote.isVSCode) {
        const row = `row ${state.paging.visibleAreaTop + BigInt(rowIndex) + 1n}`
        void remote.openCellInEditor(text, column, undefined, row).catch(console.error)
        return
    }
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }))
    window.open(url, "_blank", "noopener")
    setTimeout(() => URL.revokeObjectURL(url), 60000)
}

const TableRow = (props: { selected: boolean, onPreview: () => void, readonly record: { readonly [key in string]: Readonly<remote.MySqlValue> }, rowNumber: bigint, row: number, columnWidths: readonly number[] }) => {
    const columns = useTableStore((s) => s.columns)
    const visibleColumns = useTableStore((s) => s.visibleColumns)
    const selectedCell = useTableStore((s) => s.selectedCell)

    const preview = () => {
        const content = JSON.stringify(props.record, (_key, value) => {
            if (typeof value === "bigint") { const number = Number(value); return Number.isSafeInteger(number) ? number : { type: "INTEGER", value: value.toString() } }
            if (value instanceof Uint8Array) { return { type: "BLOB", bytes: value.length, hex: blob2hex(value, HEX_TEXT_LIMIT) } }
            return value
        }, 2)
        props.onPreview()
        if (remote.isVSCode) { remote.openRowInEditor(content, undefined, `row ${props.rowNumber}`).catch(console.error) }
        else {
            const url = URL.createObjectURL(new Blob([content], { type: "application/json" }))
            window.open(url, "_blank", "noopener")
            setTimeout(() => URL.revokeObjectURL(url), 60000)
        }
    }

    return useMemo(() => <tr class={props.selected ? "editing" : ""}>
        {/* Row number */}
        <td
            class="pl-[10px] pr-[10px] bg-[var(--gutter-color)] overflow-hidden sticky left-0 whitespace-nowrap text-right text-black select-none border-r-[1px] border-r-[var(--td-border-color)] clickable"
            role="button" tabIndex={0} aria-label={`Preview row ${props.rowNumber}`}
            onClick={() => { void preview() }}
            onKeyDown={(ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); ev.stopPropagation(); void preview() } }}
            onContextMenu={(ev) => {
                renderContextmenu(ev, <>
                    <button onClick={() => navigator.clipboard.writeText(props.rowNumber + "")}>Copy Row Number</button>
                </>)
            }}
            data-testid={`row number ${props.rowNumber}`}>{props.rowNumber}</td>

        {/* Cells */}
        {columns.filter((v) => visibleColumns.includes(v.name)).map(({ name }, i) => {
            const value = props.record[name] as remote.MySqlValue
            const isSelected = selectedCell?.row === props.row && selectedCell.column === name
            const select = (ev: MouseEvent) => {
                if (ev.button === 2) { return }
                ev.preventDefault()
                useTableStore.setState({ selectedCell: { row: props.row, column: name } })
                if (ev.currentTarget instanceof HTMLElement) { ev.currentTarget.focus() }
            }
            return <td
                class={"pl-[10px] pr-[10px] overflow-hidden border-r-[1px] border-[var(--td-border-color)] border-b-[1px] border-b-[var(--td-border-color)] clickable " + (isSelected ? "selected" : "")}
                style={{ maxWidth: props.columnWidths[i] }}
                tabIndex={isSelected ? 0 : -1}
                aria-selected={isSelected}
                data-cell-selected={isSelected ? "true" : undefined}
                onMouseDown={select}
                onDblClick={() => { void openValueSnapshot(value, name, props.row) }}
                onContextMenu={(ev) => {
                    renderContextmenu(ev, <>
                        <button onClick={() => { void openValueSnapshot(value, name, props.row) }}>Open Value in Editor</button>
                        <hr />
                        <button onClick={() => { void navigator.clipboard.writeText(cellText(value)).catch(console.error) }}>Copy Text</button>
                        <button onClick={() => { void navigator.clipboard.writeText(JSON.stringify(value)).catch(console.error) }}>Copy JSON</button>
                    </>)
                }}
                data-testid={`cell ${props.rowNumber - 1n}, ${i}`}>
                <pre class="overflow-hidden text-ellipsis whitespace-nowrap max-w-[50em] [font-size:inherit]">
                    <span class="select-none"><CellValue value={value} /></span>
                </pre>
            </td>
        })}
    </tr>, [props.selected, props.onPreview, columns, visibleColumns, props.record, props.rowNumber, selectedCell?.row, selectedCell?.column])  // excluded: props.columnWidth
}

/** Renders an empty row that is shown at the bottom of the table. */
const EmptyTableRow = (props: { rowNumber: bigint, columnWidths: readonly number[] }) => {
    const columns = useTableStore((s) => s.columns)
    const visibleColumns = useTableStore((s) => s.visibleColumns)

    return <tr>
        <td class="pl-[10px] pr-[10px] bg-[var(--gutter-color)] overflow-hidden sticky left-0 whitespace-nowrap text-center text-black select-none border-r-[1px] border-r-[var(--td-border-color)]">{""}</td>
        {columns.filter((v) => visibleColumns.includes(v.name)).map((_, i) => <td
            class="pl-[10px] pr-[10px] overflow-hidden border-r-[1px] border-r-[var(--td-border-color)] border-b-[1px] border-b-[var(--td-border-color)]"
            style={{ maxWidth: props.columnWidths[i] }}>
            <pre class="overflow-hidden text-ellipsis whitespace-nowrap max-w-[50em] [font-size:inherit] ">
                <span class="select-none">&nbsp;</span>
            </pre>
        </td>)}
    </tr>
}

export const blob2hex = (blob: Uint8Array, maxLength?: number) =>
    Array.from(blob.slice(0, maxLength), (x) => x.toString(16).padStart(2, "0")).join("") + (maxLength !== undefined && blob.length > maxLength ? "..." : "")

/** Renders a cell value: text with a bounded preview, binary as hex, NULL as NULL. */
export const CellValue = ({ value }: { value: remote.MySqlValue }) => {
    if (value instanceof Uint8Array) {  // BINARY / BLOB
        return <span class="text-[var(--data-null)]">{`0x${blob2hex(value, 8)}`}</span>
    } else if (value === null) {  // NULL
        return <span class="text-[var(--data-null)]">NULL</span>
    } else if (typeof value === "string") {
        // Only render a bounded preview; the original value remains available for copying.
        const limit = 512
        let end = Math.min(value.length, limit)
        if (end < value.length && end > 0 && value.charCodeAt(end - 1) >= 0xd800 && value.charCodeAt(end - 1) <= 0xdbff) { end-- }
        const preview = value.slice(0, end).replaceAll("\\", "\\\\").replaceAll("\t", "\\t").replaceAll("\r", "\\r").replaceAll("\n", "\\n")
        return <span class="text-[var(--data-string)]">{(preview || /* nbsp */"\u00a0") + (end < value.length ? "…" : "")}</span>
    } else if (typeof value === "number") {
        return <span class="text-[var(--data-number)]">{`${value}`}</span>
    } else {
        return <span class="text-[var(--data-number)]">{"" + value}</span>
    }
}
