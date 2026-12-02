import { useState, useEffect, useLayoutEffect, useRef } from "preact/hooks"
import { escapeIdentifier, getColumns, getIndexes, getTableSchema, identList, isPreviewed, PREVIEW_CHARS, selectExpression } from "./dialect"
import type { ColumnInfo, IndexInfo } from "./dialect"
import * as remote from "./remote"
import type { MySqlValue } from "./remote"
import { CellValue, cellText, useTableStore } from "./table"
import Prism from "prismjs"
import "prismjs/components/prism-sql"

/** Read-only structure view: the column list, the indexes and the CREATE TABLE statement. */
export const SchemaView = ({ onBack }: { onBack: () => void }) => {
    const schema = useTableStore((s) => s.tableSchema)
    const indexList = useTableStore((s) => s.indexList)
    const columns = useTableStore((s) => s.columns)
    const tableName = useTableStore((s) => s.tableName)
    return <StructureView {...{ tableName, schema, indexList, columns, onBack }} />
}

type Model = { tableName?: string, columns: ColumnInfo[], schema: string | null | undefined, indexList: IndexInfo[] }

/** This route never changes the data grid or its query draft. */
export const ExplorerSchema = ({ name, onBack }: { name: string, onBack(): void }) => {
    const [model, setModel] = useState<Model>(), [error, fail] = useState(""), [attempt, retry] = useState(0)
    useEffect(() => {
        let current = true
        const opts = { withoutLogging: true }
        fail("")
        Promise.all([getColumns(name, opts), getIndexes(name, opts), getTableSchema(name, opts).catch(() => null)])
            .then(([columns, indexList, schema]) => {
                if (columns.length === 0) { throw new Error("No visible columns. The object may no longer exist.") }
                if (current) { setModel({ tableName: name, columns, indexList, schema }) }
            }).catch(err => { if (current) { fail(err.message) } })
        return () => { current = false }
    }, [name, attempt])
    return model ? <StructureView {...model} onBack={onBack} external /> : <section class="schema-view">
        <h2>{name}</h2>{error ? <p role="alert">{error} <button onClick={() => retry(attempt + 1)}>Retry</button></p> : <p role="status">Loading structure…</p>}
        <button onClick={onBack}>Back to browser</button>
    </section>
}

/** Rows shown in the Data area. The request asks for one more row, which says whether a next page exists. */
const DATA_PAGE_ROWS = 10

/** Primary key columns in field order; a composite key is read as a whole. */
const keyColumns = (columns: readonly ColumnInfo[]) => columns.filter((column) => column.primaryKey).map(({ name }) => name)

/**
 * One page of the object. Long text and JSON columns go through the shared preview expression, so a
 * page of `longtext` values stays small; copying or opening a cell reads the whole value.
 * The primary key orders the pages. A table without one and a view keep the server's natural order,
 * which is what the full-value fallback reproduces by offset.
 */
const dataPageSQL = (name: string, columns: readonly ColumnInfo[]) => {
    const keys = keyColumns(columns)
    const order = keys.length === 0 ? "" : ` ORDER BY ${identList(keys)}`
    const projection = columns.map((column) => column.primaryKey ? escapeIdentifier(column.name) : selectExpression(column, PREVIEW_CHARS + 1))
    return `SELECT ${projection.join(", ")} FROM ${escapeIdentifier(name)}${order} LIMIT ${DATA_PAGE_ROWS + 1} OFFSET ?`
}

/** One complete value: by primary key when the object has one, otherwise by the offset of the page row. */
const dataValueSQL = (name: string, column: string, type: string, keys: readonly string[]) => {
    // The driver hands JSON columns over as parsed values; casting makes it the text a user copies.
    const projection = /json/i.test(type)
        ? `CAST(${escapeIdentifier(column)} AS CHAR) AS value`
        : `${escapeIdentifier(column)} AS value`
    if (keys.length === 0) { return `SELECT ${projection} FROM ${escapeIdentifier(name)} LIMIT 1 OFFSET ?` }
    return `SELECT ${projection} FROM ${escapeIdentifier(name)} WHERE ${keys.map((key) => `${escapeIdentifier(key)} = ?`).join(" AND ")} LIMIT 1`
}

const messageOf = (err: unknown) => err instanceof Error ? err.message : String(err)
const numericType = /^(?:tinyint|smallint|mediumint|int|integer|bigint|decimal|numeric|float|double|real)(?:\b|\()/i

/**
 * The read-only Data area of an Explorer structure page. It owns its page, selection and errors, so
 * browsing rows never changes the table browser, its query draft or its result panel.
 */
const SchemaData = ({ name, columns }: { name: string, columns: ColumnInfo[] }) => {
    const [page, setPage] = useState(1)
    const [rows, setRows] = useState<readonly Record<string, MySqlValue>[]>([])
    const [hasNext, setHasNext] = useState(false)
    const [loading, setLoading] = useState(true)
    const [failure, setFailure] = useState("")
    const [cellError, setCellError] = useState("")
    const [copyStatus, setCopyStatus] = useState("")
    const [selected, setSelected] = useState<{ row: number, column: string } | null>(null)
    const [attempt, retry] = useState(0)
    /** Only the newest request may write to the grid, so a late reply cannot replace another page. */
    const generation = useRef(0)
    // A cell request must not write to the clipboard or open an editor after the grid closes.
    useLayoutEffect(() => () => { generation.current++ }, [])
    const keys = keyColumns(columns)
    const offset = (page - 1) * DATA_PAGE_ROWS

    useEffect(() => {
        if (columns.length === 0) { return }
        const request = ++generation.current
        let active = true
        setLoading(true)
        setFailure("")
        // The old rows are never relabelled with the new page numbers while the next page loads.
        setRows([])
        setHasNext(false)
        setCellError("")
        setCopyStatus("")
        setSelected(null)
        remote.query(dataPageSQL(name, columns), [offset], { withoutLogging: true }).then((result) => {
            if (!active || request !== generation.current) { return }
            const fetched = result?.records ?? []
            setRows(fetched.slice(0, DATA_PAGE_ROWS))
            setHasNext(fetched.length > DATA_PAGE_ROWS)
        }).catch((err) => {
            if (!active || request !== generation.current) { return }
            // The failure stays inside the Data area; the structure below it is still readable.
            setRows([])
            setHasNext(false)
            setFailure(messageOf(err))
        }).finally(() => {
            if (active && request === generation.current) { setLoading(false) }
        })
        return () => { active = false }
    }, [name, columns, page, attempt])

    /** Reads one whole value; the caller decides whether it becomes clipboard text or a snapshot. */
    const readFullValue = async (row: number, column: string): Promise<string> => {
        const record = rows[row]
        if (record === undefined) { throw new Error("The row is no longer loaded.") }
        if (!(column in record)) { throw new Error(`Unknown column: ${column}`) }
        const columnInfo = columns.find(({ name }) => name === column) ?? { name: column, type: "" }
        // Only a previewed column was read as a prefix; every other value on the page is whole.
        if (!isPreviewed(columnInfo) || keys.includes(column)) { return cellText(record[column] as MySqlValue) }
        const params: MySqlValue[] = []
        if (keys.length === 0) {
            params.push(offset + row)
        } else {
            for (const key of keys) {
                const value = record[key]
                if (value === undefined) { throw new Error(`The row has no value for the primary key column ${key}.`) }
                params.push(value)
            }
        }
        const result = await remote.query(dataValueSQL(name, column, columnInfo.type, keys), params, { withoutLogging: true })
        const found = result?.records[0]
        if (found === undefined) { throw new Error("The row was not found. Reload the Data page and try again.") }
        return cellText((found.value ?? null) as MySqlValue)
    }

    const copySelected = async () => {
        if (selected === null) { return }
        const { row, column } = selected
        const from = generation.current
        setCellError("")
        setCopyStatus("Reading the full value…")
        try {
            const text = await readFullValue(row, column)
            if (generation.current !== from) { return }
            await remote.copyCellText(text)
            if (generation.current === from) { setCopyStatus("Copied the full value") }
        } catch (err) {
            // Do not copy a preview if the full read fails.
            if (generation.current === from) { setCopyStatus(""); setCellError(`Could not copy the value: ${messageOf(err)}`) }
        }
    }

    const openValue = async (row: number, column: string) => {
        const from = generation.current
        setSelected({ row, column })
        setCellError("")
        setCopyStatus("Reading the full value…")
        try {
            const text = await readFullValue(row, column)
            if (generation.current !== from) { return }
            if (remote.isVSCode) {
                await remote.openCellInEditor(text, column, name, `row ${offset + row + 1}`)
            } else {
                const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }))
                window.open(url, "_blank", "noopener")
                setTimeout(() => URL.revokeObjectURL(url), 60000)
            }
            if (generation.current === from) { setCopyStatus("Opened a read-only snapshot") }
        } catch (err) {
            if (generation.current === from) { setCopyStatus(""); setCellError(`Could not open the value: ${messageOf(err)}`) }
        }
    }

    const turn = (next: number) => {
        generation.current++
        setRows([])
        setHasNext(false)
        setLoading(true)
        setSelected(null)
        setCopyStatus("")
        setCellError("")
        setPage(next)
    }

    /** Copy is scoped to this region, so the shortcut keeps working elsewhere in the panel. */
    const onKeyDown = (ev: KeyboardEvent) => {
        if (selected === null) { return }
        if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); setSelected(null); return }
        if (ev.key === "Enter" || ev.key === "F2") {
            if (!(ev.target instanceof HTMLElement) || !ev.target.matches(".schema-data-cell")) { return }
            ev.preventDefault()
            ev.stopPropagation()
            void openValue(selected.row, selected.column)
            return
        }
        if ((ev.metaKey || ev.ctrlKey) && !ev.altKey && !ev.shiftKey && ev.key.toLowerCase() === "c") {
            ev.preventDefault()
            ev.stopPropagation()
            void copySelected()
        }
    }

    const range = rows.length === 0 ? "" : `Rows ${offset + 1}–${offset + rows.length}`
    const statusText = loading ? "Loading data…" : failure !== "" ? "" : rows.length === 0 ? "No records" : copyStatus

    return <section class="schema-section schema-data" data-testid="schema-data" role="region" aria-label="Data" onKeyDown={onKeyDown}>
        <div class="schema-section-head"><h3>Data</h3><span class="schema-count">Read-only · {DATA_PAGE_ROWS} rows per page</span></div>
        {failure !== "" && <p class="schema-data-error" role="alert">Could not load data: {failure} <button type="button" class="schema-action" onClick={() => retry(attempt + 1)}>Retry</button></p>}
        {cellError !== "" && <p class="schema-data-error" role="alert">{cellError}</p>}
        <div class="schema-data-scroll" role="group" aria-label="Data grid" tabIndex={0}>
            <table class="schema-data-grid" aria-label="Data" aria-busy={loading}>
                <thead><tr><th scope="col" class="schema-data-rownum" aria-label="Row number">#</th>{columns.map((column) => <th scope="col" key={column.name}>{column.name}</th>)}</tr></thead>
                <tbody>{rows.map((record, row) => <tr key={row}>
                    <th scope="row" class="schema-data-rownum">{offset + row + 1}</th>
                    {columns.map((column) => {
                        const value = record[column.name] ?? null
                        const isSelected = selected?.row === row && selected.column === column.name
                        const truncated = !column.primaryKey && isPreviewed(column) && typeof value === "string" && [...value].length > PREVIEW_CHARS
                        const numeric = numericType.test(column.type) || typeof value === "number" || typeof value === "bigint"
                        return <td
                            key={column.name}
                            class={"schema-data-cell" + (numeric ? " schema-data-number" : "") + (isSelected ? " selected" : "")}
                            data-column={column.name}
                            data-cell-selected={isSelected ? "true" : undefined}
                            aria-selected={isSelected}
                            tabIndex={isSelected || (selected === null && row === 0 && columns[0]?.name === column.name) ? 0 : -1}
                            onFocus={() => setSelected({ row, column: column.name })}
                            onMouseDown={(ev) => {
                                if (ev.button === 2) { return }
                                ev.preventDefault()
                                setSelected({ row, column: column.name })
                                if (ev.currentTarget instanceof HTMLElement) { ev.currentTarget.focus() }
                            }}
                            onDblClick={() => { void openValue(row, column.name) }}
                        >
                            <span class="schema-data-cell-inner">
                                <span class="schema-data-value"><CellValue value={value} /></span>
                                {truncated && <span class="schema-data-truncated" title="Preview only. Copy or open the cell for the full value.">Truncated</span>}
                            </span>
                        </td>
                    })}
                </tr>)}</tbody>
            </table>
        </div>
        <nav class="schema-data-pagination" aria-label="Data pages">
            <button type="button" disabled={loading || page === 1} onClick={() => turn(page - 1)}>Previous</button>
            <span class="schema-data-page">Page {page}</span>
            <button type="button" disabled={loading || !hasNext} onClick={() => turn(page + 1)}>Next</button>
            {range !== "" && <span class="schema-data-range">{range}</span>}
        </nav>
        <div class="schema-data-status" role="status">{statusText}</div>
    </section>
}

/** `PRIMARY` and `UNIQUE` describe the constraint; a non-BTREE index keeps its access method. */
const indexKind = (index: IndexInfo) => {
    const constraint = index.name === "PRIMARY" ? "Primary key" : index.unique ? "Unique" : "Index"
    return index.kind === "BTREE" ? constraint : `${constraint} · ${index.kind}`
}

const StructureView = ({ tableName, schema, indexList, columns, external, onBack }: Model & { external?: boolean, onBack(): void }) => {
    const [wrap, setWrap] = useState(true)
    const [open, setOpen] = useState(false)
    const [copyStatus, setCopyStatus] = useState("")

    // SHOW CREATE TABLE returns a table or view definition. Match the table prefix so a
    // table named `view` still has the table label.
    const ddlTitle = schema && !/^CREATE\s+(?:TEMPORARY\s+)?TABLE\b/i.test(schema.trimStart()) ? "CREATE VIEW" : "CREATE TABLE"

    const copy = async () => {
        try { await navigator.clipboard.writeText(schema ?? ""); setCopyStatus("SQL copied to clipboard") }
        catch { setCopyStatus(open ? "Could not copy SQL. Select the text to copy it." : "Could not copy SQL. Open the SQL section to copy it.") }
    }
    const toggle = () => {
        if (open) { setCopyStatus("") }
        setOpen(!open)
    }

    return <section class="schema-view" data-testid="schema-view">
        <header class="schema-titlebar">
            <h2 class="schema-title" data-testid="schema-title"><strong>{tableName ?? "Table"}</strong><span class="schema-sep" aria-hidden="true">/</span><span class="schema-tail">Schema</span></h2>
            <button type="button" class="schema-back" onClick={onBack}><span class="schema-back-arrow" aria-hidden="true">←</span><span>{external ? "Back to browser" : "Back to data"}</span></button>
        </header>

        {/* Only the Explorer route browses rows; the table browser keeps its own data grid. */}
        {external && tableName !== undefined && <SchemaData key={tableName} name={tableName} columns={columns} />}

        <section class="schema-section">
            <div class="schema-section-head"><h3>Columns</h3><span class="schema-count">{columns.length}</span></div>
            <div class="schema-scroll" tabIndex={0} role="region" aria-label={`Columns, ${columns.length} ${columns.length === 1 ? "row" : "rows"}, scrolls horizontally`} data-testid="schema-columns-scroll">
                <table class="schema-table schema-columns" aria-label="Columns">
                    <thead><tr><th scope="col">#</th><th scope="col">Name</th><th scope="col">Type</th><th scope="col">Null</th><th scope="col">Default</th><th scope="col">Key</th><th scope="col">Extra</th></tr></thead>
                    <tbody>{columns.map((column, i) => <tr key={column.name}>
                        <td>{i + 1}</td>
                        <td>{column.name}</td>
                        <td>{column.type}</td>
                        <td>{column.nullable ? "YES" : "NO"}</td>
                        <td>{column.default === null ? "NULL" : column.default}</td>
                        <td>{column.primaryKey ? "PRI" : ""}</td>
                        <td>{column.autoIncrement ? "auto_increment" : ""}</td>
                    </tr>)}</tbody>
                </table>
            </div>
        </section>

        <section class="schema-section">
            <div class="schema-section-head"><h3>Indexes</h3><span class="schema-count">{indexList.length}</span></div>
            {indexList.length === 0
                ? <p class="schema-empty">No indexes</p>
                : <div class="schema-scroll">
                    <table class="schema-table schema-indexes" aria-label="Indexes">
                        <thead><tr><th scope="col">Name</th><th scope="col">Columns</th><th scope="col">Kind</th></tr></thead>
                        <tbody>{indexList.map((index) => <tr key={index.name}>
                            <td>{index.name}</td>
                            <td>{index.columns.join(", ")}</td>
                            <td>{indexKind(index)}</td>
                        </tr>)}</tbody>
                    </table>
                </div>}
        </section>

        <section class={"schema-section schema-ddl" + (open ? " schema-ddl-open" : "")}>
            <div class="schema-ddl-head">
                <button type="button" class="schema-toggle" aria-expanded={open} aria-controls="schema-ddl-body" onClick={toggle}>
                    <span class="schema-chev" aria-hidden="true">▶</span><span class="schema-ddl-title">{ddlTitle}</span>
                </button>
                <div class="schema-actions">
                    {open && <button type="button" class="schema-action" aria-pressed={wrap} onClick={() => setWrap(!wrap)}>Wrap: {wrap ? "On" : "Off"}</button>}
                    <button type="button" class="schema-action" disabled={!schema} onClick={copy}>Copy SQL</button>
                </div>
            </div>
            <div id="schema-ddl-body" hidden={!open}>
                {!schema && <p class="schema-note">Definition unavailable.</p>}
                <pre class={"schema-sql " + (wrap ? "schema-sql-wrap" : "schema-sql-nowrap")} data-testid="schema-sql" dangerouslySetInnerHTML={{ __html: Prism.highlight(schema ?? "", Prism.languages.sql!, "sql") }}></pre>
            </div>
            <div class="schema-copy-status" role="status">{copyStatus}</div>
        </section>

        <p class="schema-note schema-readonly">This view is read-only. Changing the structure needs a separate MySQL client.</p>
    </section>
}
