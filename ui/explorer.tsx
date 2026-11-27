import { render } from "preact"
import type { ComponentChildren } from "preact"
import { useEffect, useState } from "preact/hooks"
import type { ExplorerAction, ExplorerConnection, Structure } from "../shared/explorer"
import type { TableListItem } from "../shared/mysql-metadata"
import "./explorer.css"

const api = window.acquireVsCodeApi?.()
type Local = { filter: string, expanded: Record<string, boolean>, selected?: string }
const saved = api?.getState() as Partial<Local> | undefined
const path = (...parts: string[]) => JSON.stringify(parts)
let seq = 0
const replies = new Map<number, (reply: { data?: unknown, error?: string }) => void>()
window.addEventListener("message", ({ data }) => { if (data?.type === "reply") { replies.get(data.id)?.(data) } })
const request = <T,>(action: ExplorerAction, c?: ExplorerConnection, table?: string) => new Promise<T>((resolve, reject) => {
    const id = ++seq
    const timeout = window.setTimeout(() => { replies.delete(id); reject(new Error("Request timed out.")) }, 120000)
    replies.set(id, reply => { window.clearTimeout(timeout); replies.delete(id); reply.error ? reject(new Error(reply.error)) : resolve(reply.data as T) })
    api?.postMessage({ id, action, key: c?.key, generation: c?.generation, table })
})

type Tree = { local: Local, toggle(id: string, value: boolean): void, select(id: string): void }
function Branch({ label, title, open, toggle, action, selected, children }: { label: string, title?: string, open: boolean, toggle(): void, action?: () => void, selected?: boolean, children?: ComponentChildren }) {
    return <div role="treeitem" aria-expanded={open} aria-selected={!!selected}><div class={'branch' + (selected ? ' selected' : '')}>
        {action ? <><button aria-label={`${open ? 'Collapse' : 'Expand'} ${label}`} aria-expanded={open} onClick={toggle}>{open ? '▾' : '▸'}</button><button class="name" title={label} onClick={action}>{label}</button></> : <button class="name" aria-expanded={open} onClick={toggle}>{open ? '▾' : '▸'} {label}</button>}
        {title && <small>{title}</small>}</div>{open && <div class="children" role="group">{children}</div>}</div>
}
function Load<T>({ read, children }: { read(): Promise<T>, children(value: T): ComponentChildren }) {
    const [attempt, retry] = useState(0), [value, set] = useState<T>(), [error, fail] = useState('')
    // Each instance belongs to one connection generation and one object path.
    useEffect(() => { let live = true; fail(''); read().then(v => { if (live) { set(v) } }, e => { if (live) { fail(e.message) } }); return () => { live = false } }, [attempt])
    return error ? <div role="alert">{error} <button onClick={() => retry(attempt + 1)}>Retry</button></div> : value === undefined ? <small role="status">Loading…</small> : <>{children(value)}</>
}
function Connection({ c, tree }: { c: ExplorerConnection, tree: Tree }) {
    const [error, fail] = useState(''), [busy, setBusy] = useState(false)
    const act = async (action: ExplorerAction, name?: string) => {
        fail(''); if (action === 'connect') { setBusy(true); tree.toggle(path(c.key, 'database'), true) }
        try { await request(action, c, name); if (action === 'open' && name) { tree.select(path(c.key, 'table', name)) } }
        catch (e) { fail(String(e instanceof Error ? e.message : e)) } finally { setBusy(false) }
    }
    const forced = c.connected && tree.local.filter.trim() !== ''
    const branch = (parts: string[], label: string, content: ComponentChildren, defaultOpen = false, title?: string, reveal = false, action?: () => void) => {
        const id = path(c.key, ...parts), expanded = tree.local.expanded[id] ?? defaultOpen
        return <Branch key={id} label={label} title={title} open={expanded || reveal} toggle={() => tree.toggle(id, !expanded)} action={action} selected={!!action && tree.local.selected === id}>{content}</Branch>
    }
    const tableNode = (table: TableListItem) => branch(['table', table.name], table.name,
        <Load read={() => request<Structure>('structure', c, table.name)}>{s => <>
            {branch(['columns', table.name], `Fields (${s.columns.length})`, <>{s.columns.length === 0 && <small>No visible fields</small>}{s.columns.map(col => <div class="leaf" key={col.name}><span>{col.name}</span><small>{col.type}{col.primaryKey ? ' · PK' : ''}</small></div>)}</>, true)}
            {branch(['indexes', table.name], `Indexes (${s.indexes.length})`, <>{s.indexes.length === 0 && <small>No indexes</small>}{s.indexes.map(i => <div class="leaf" key={i.name}><span>{i.name}</span><small>{i.unique ? 'UNIQUE ' : ''}({i.columns.join(', ')})</small></div>)}</>)}
        </>}</Load>, false, table.type === 'view' ? 'View' : undefined, false, () => { void act('open', table.name) })
    return <section>{branch(['connection'], c.label, c.connected ? <>
        <div class="actions"><button onClick={() => act('refresh')}>Refresh</button><button onClick={() => act('disconnect')}>Disconnect</button></div>
        {branch(['database'], c.database, <Load read={() => request<TableListItem[]>('tables', c)}>{list => {
            const visible = list.filter(t => t.name.toLowerCase().includes(tree.local.filter.trim().toLowerCase()))
            return branch(['tables'], `Tables (${list.length})`, list.length === 0 ? <small>No tables</small> : visible.length ? visible.map(tableNode) : <small>No matching tables</small>, true, undefined, forced)
        }}</Load>, true, 'Database', forced)}
    </> : <button disabled={busy} onClick={() => act('connect')}>{busy ? 'Connecting…' : 'Connect'}</button>, c.connected, c.connected ? '● Connected' : '○ Offline', forced)}
        {error && <div role="alert">{error}</div>}</section>
}
function App() {
    const [items, setItems] = useState<ExplorerConnection[]>(), [local, setLocal] = useState<Local>({ filter: saved?.filter ?? '', expanded: saved?.expanded ?? {}, selected: saved?.selected }), [error, fail] = useState('')
    useEffect(() => { api?.setState(local) }, [local])
    useEffect(() => {
        const onMessage = ({ data }: MessageEvent) => { if (data?.type === 'connections') { setItems(data.items) } }
        window.addEventListener('message', onMessage); void request('ready').catch(e => fail(e.message)); return () => window.removeEventListener('message', onMessage)
    }, [])
    const tree: Tree = { local, toggle: (id, value) => setLocal(l => ({ ...l, expanded: { ...l.expanded, [id]: value } })), select: id => setLocal(l => ({ ...l, selected: id })) }
    return <main><input type="search" aria-label="Filter tables" placeholder="Filter tables…" value={local.filter} onInput={e => { const filter = e.currentTarget.value; setLocal(l => ({ ...l, filter })) }}/><h2>Connections</h2>
        {error && <div role="alert">{error}</div>}{!items ? <small>Loading connections…</small> : !items.length ? <><p>No configured connections.</p><button onClick={() => request('settings').catch(e => fail(e.message))}>Open settings</button></> : <div role="tree" aria-label="Connections and tables">{items.map(c => <Connection key={path(c.key, String(c.generation))} c={c} tree={tree}/>)}</div>}
    </main>
}
render(<App/>, document.body)
