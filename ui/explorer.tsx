import { render } from "preact"
import { useEffect, useRef, useState } from "preact/hooks"
import type { ExplorerAction, ExplorerConnection, ExplorerConnections } from "../shared/explorer"
import type { TableListItem } from "../shared/mysql-metadata"
import "./explorer.css"

const api = window.acquireVsCodeApi?.()
type Selection = [string, "table", string]
type Local = { filter: string, active?: string, selected?: Selection }
type Notice = { message: string, key?: string }
type SessionAction = "connect" | "disconnect" | "refresh"
type PanelAction = "openSqlEditor" | "openHistory" | "openDiagram"
type List = { status: "idle" } | { status: "loading", key: string, generation: number } | { status: "ready", key: string, generation: number, items: TableListItem[] } | { status: "error", key: string, generation: number, error: string }

const isSelection = (value: unknown): value is Selection =>
    Array.isArray(value) && value.length === 3 && typeof value[0] === "string" && value[1] === "table" && typeof value[2] === "string"
/** Old webviews saved the selected path as a JSON tuple; accept that as well as the tuple itself. */
const parseSelection = (value: unknown): Selection | undefined => {
    if (typeof value === "string") {
        try { return parseSelection(JSON.parse(value)) } catch { return undefined }
    }
    return isSelection(value) ? value : undefined
}

const saved = api?.getState() as Partial<Local> | undefined
const initial: Local = { filter: saved?.filter ?? "", active: typeof saved?.active === "string" ? saved.active : undefined, selected: parseSelection(saved?.selected) }

let seq = 0
const replies = new Map<number, (reply: { data?: unknown, error?: string }) => void>()
window.addEventListener("message", ({ data }) => { if (data?.type === "reply") { replies.get(data.id)?.(data) } })
const request = <T,>(action: ExplorerAction, c?: ExplorerConnection, table?: string) => new Promise<T>((resolve, reject) => {
    const id = ++seq
    const timeout = window.setTimeout(() => { replies.delete(id); reject(new Error("Request timed out.")) }, 120000)
    replies.set(id, reply => { window.clearTimeout(timeout); replies.delete(id); reply.error ? reject(new Error(reply.error)) : resolve(reply.data as T) })
    api?.postMessage({ id, action, key: c?.key, generation: c?.generation, table })
})

const message = (error: unknown) => String(error instanceof Error ? error.message : error)

function App() {
    const [items, setItems] = useState<ExplorerConnection[]>()
    const [local, setLocal] = useState<Local>(initial)
    const [notice, setNotice] = useState<Notice>()
    const [pending, setPending] = useState(() => new Map<string, SessionAction>())
    const [tables, setTables] = useState<List>({ status: "idle" })
    const [retry, setRetry] = useState(0)
    const itemsRef = useRef<ExplorerConnection[]>()
    const activeKeyRef = useRef<string>()
    const openToken = useRef(0)
    const panelPending = useRef(new Set<string>())

    useEffect(() => { api?.setState(local) }, [local])

    useEffect(() => {
        const onMessage = ({ data }: MessageEvent) => {
            if (data?.type !== "connections" || !Array.isArray(data.items)) { return }
            const { items: next, selectKey } = data as ExplorerConnections
            // A refresh or disconnect changes the active session generation. Invalidate an open
            // reply that was already on its way so it cannot move the highlight afterwards.
            const key = activeKeyRef.current
            const before = itemsRef.current?.find(c => c.key === key)
            const after = next.find(c => c.key === key)
            if (before && (!after || before.generation !== after.generation || before.connected !== after.connected)) { openToken.current++ }
            itemsRef.current = next
            setItems(next)
            // Command-connect asks for one connection. A routine publish carries no key and keeps
            // the selection the user made in the Explorer.
            if (typeof selectKey === "string" && next.some(c => c.key === selectKey)) {
                if (selectKey !== activeKeyRef.current) { openToken.current++ }
                activeKeyRef.current = selectKey
                setLocal(l => l.active === selectKey ? l : { ...l, active: selectKey })
            }
        }
        window.addEventListener("message", onMessage)
        void request("ready").catch(error => setNotice({ message: message(error) }))
        return () => window.removeEventListener("message", onMessage)
    }, [])

    const active = items?.find(c => c.key === local.active)
        ?? items?.find(c => c.key === local.selected?.[0] && c.connected)
        ?? items?.find(c => c.connected)
        ?? items?.[0]
    activeKeyRef.current = active?.key

    // Remember the connection the Explorer settled on, including the first-connected fallback.
    useEffect(() => {
        if (active && local.active !== active.key) {
            setLocal(l => l.active === active.key ? l : { ...l, active: active.key })
        }
    }, [active?.key, local.active])

    // A list belongs to one session generation. Switching, refreshing or disconnecting abandons it.
    useEffect(() => {
        if (!active || !active.connected) { setTables({ status: "idle" }); return }
        const key = active.key, generation = active.generation
        let live = true
        setTables({ status: "loading", key, generation })
        request<TableListItem[]>("tables", active).then(list => {
            if (live) { setTables({ status: "ready", key, generation, items: list }) }
        }, error => {
            if (live) { setTables({ status: "error", key, generation, error: message(error) }) }
        })
        return () => { live = false }
    }, [active?.key, active?.generation, active?.connected, retry])

    const current = active && tables.status !== "idle" && tables.key === active.key && tables.generation === active.generation ? tables : undefined
    const total = current?.status === "ready" ? current.items.length : undefined
    const needle = local.filter.trim().toLowerCase()
    const visible = current?.status === "ready" ? current.items.filter(table => table.name.toLowerCase().includes(needle)) : []
    const selected = local.selected && local.selected[0] === active?.key ? local.selected[2] : undefined
    const busy = active && pending.get(active.key)
    const problem = notice && (!notice.key || notice.key === active?.key) ? notice : undefined

    const activate = (key: string) => {
        if (key === activeKeyRef.current) { return }
        // Coming back to the same profile must not accept an earlier open reply either.
        openToken.current++
        activeKeyRef.current = key
        setLocal(l => ({ ...l, active: key }))
    }
    const act = async (action: SessionAction, c: ExplorerConnection) => {
        if (pending.has(c.key)) { return }
        setNotice(undefined)
        setPending(previous => new Map(previous).set(c.key, action))
        try {
            await request(action, c)
            if (action === "disconnect") { setLocal(l => l.selected?.[0] === c.key ? { ...l, selected: undefined } : l) }
        } catch (error) {
            if (activeKeyRef.current === c.key) { setNotice({ key: c.key, message: message(error) }) }
        } finally {
            setPending(previous => {
                const next = new Map(previous)
                next.delete(c.key)
                return next
            })
        }
    }
    const open = async (c: ExplorerConnection, table: string) => {
        const token = ++openToken.current
        setNotice(undefined)
        try {
            await request("open", c, table)
            if (token !== openToken.current || activeKeyRef.current !== c.key) { return }
            const live = itemsRef.current?.find(item => item.key === c.key)
            if (!live?.connected || live.generation !== c.generation) { return }
            setLocal(l => ({ ...l, selected: [c.key, "table", table] }))
        } catch (error) {
            if (token === openToken.current && activeKeyRef.current === c.key) { setNotice({ key: c.key, message: message(error) }) }
        }
    }
    /** The Explorer only opens a panel: it does not read the table list or run a query. */
    const openPanel = async (action: PanelAction, c: ExplorerConnection) => {
        const id = `${c.key}:${action}`
        if (panelPending.current.has(id)) { return }
        panelPending.current.add(id)
        setNotice(undefined)
        try {
            await request(action, c)
        } catch (error) {
            if (activeKeyRef.current === c.key) { setNotice({ key: c.key, message: message(error) }) }
        } finally {
            panelPending.current.delete(id)
        }
    }
    const settings = () => {
        setNotice(undefined)
        void request("settings").catch(error => setNotice({ message: message(error) }))
    }

    return <main>
        {problem && <div role="alert">{problem.message}</div>}
        {items === undefined ? <small role="status">Loading connections…</small> : items.length === 0 ? <>
            <p>No configured connections.</p><button type="button" class="secondary" onClick={settings}>Open settings</button>
        </> : active && <>
            <div class="toolbar">
                <label class="field">
                    <span class="field-label">Connection</span>
                    <select aria-label="Connection" value={active.key} onChange={event => activate(event.currentTarget.value)}>
                        {items.map(c => <option key={c.key} value={c.key}>{c.label}</option>)}
                    </select>
                </label>
                <div class="field database-field">
                    <span class="field-label">Database</span>
                    <span class="database-label" title={active.database}>{active.database}{total === undefined ? "" : ` · ${total}`}</span>
                </div>
                <div class="actions">
                    <span class={"status " + (active.connected ? "connected" : "offline")}>{active.connected ? "● Connected" : "○ Offline"}</span>
                    {active.connected ? <>
                        <button type="button" class="secondary" disabled={!!busy} onClick={() => void act("refresh", active)}>
                            {busy === "refresh" ? "Refreshing…" : "Refresh"}
                        </button>
                        <button type="button" class="secondary" disabled={!!busy} onClick={() => void act("disconnect", active)}>
                            {busy === "disconnect" ? "Disconnecting…" : "Disconnect"}
                        </button>
                    </> : <button type="button" class="primary" disabled={!!busy} onClick={() => void act("connect", active)}>
                        {busy === "connect" ? "Connecting…" : "Connect"}
                    </button>}
                </div>
            </div>
            <div class="explorer-actions" role="group" aria-label="SQL and history">
                <button type="button" class="secondary" disabled={!active.connected} onClick={() => void openPanel("openSqlEditor", active)}>
                    <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="m5 4-4 4 4 4m6-8 4 4-4 4M9.5 2.5l-3 11"/></svg>
                    SQL Editor
                </button>
                <button type="button" class="secondary" disabled={!active.connected} onClick={() => void openPanel("openHistory", active)}>
                    <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M2 7a6 6 0 1 1 1.5 5M2 3v4h4m2-2v3l2 1.5"/></svg>
                    Query History
                </button>
                <button type="button" class="secondary" disabled={!active.connected} onClick={() => void openPanel("openDiagram", active)}>
                    <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M2 2h4v3H2zM10 2h4v3h-4zM6 11h4v3H6zM4 5v2.5a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2V5"/></svg>
                    Schema Diagram
                </button>
            </div>
            <input type="search" aria-label="Filter tables" placeholder="Filter tables…" value={local.filter} onInput={event => { const filter = event.currentTarget.value; setLocal(l => ({ ...l, filter })) }}/>
            {!active.connected
                ? <p class="empty">Connect to browse tables.</p>
                : !current || current.status === "loading"
                    ? <small role="status">Loading tables…</small>
                    : current.status === "error"
                        ? <div role="alert">{current.error} <button type="button" class="secondary" onClick={() => setRetry(value => value + 1)}>Retry</button></div>
                        : current.items.length === 0
                            ? <p class="empty">No tables</p>
                            : visible.length === 0
                                ? <p class="empty" role="status">No matching tables</p>
                                : <ul class="table-list" aria-label="Tables and views">
                                    {visible.map(table => <li key={table.name}>
                                        <button type="button" class="table-row" aria-label={table.name} aria-current={selected === table.name ? "true" : undefined} title={table.type === "view" ? `View ${table.name}` : table.name} onClick={() => void open(active, table.name)}>
                                            <span class="table-name">{table.name}</span>
                                            {table.type === "view" && <span class="view-label" aria-hidden="true">View</span>}
                                        </button>
                                    </li>)}
                                </ul>}
        </>}
    </main>
}
render(<App/>, document.body)
