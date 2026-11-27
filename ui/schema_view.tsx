import { useState, useEffect } from "preact/hooks"
import { getColumns, getIndexes, getTableSchema } from "./dialect"
import type { ColumnInfo, IndexInfo } from "./dialect"
import Prism from "prismjs"
import "prismjs/components/prism-sql"
import { useTableStore } from "./table"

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
