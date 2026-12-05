/// <reference types="vite/client" />
import { render } from "preact"
import { useEffect, useState } from "preact/hooks"
import * as remote from "./remote"
import { HistoryView } from "./history_view"
import { ExplorerSchema } from "./schema_view"
import { SchemaDiagramView, type SchemaTablePositions } from "./schema_diagram"
import { useHistoryStore } from "./query-history"
import type { SchemaDiagram } from "../shared/mysql-metadata"

/** The routes the extension opens: history, one object's structure page, or the schema graph. */
type Route = { tab: "history" } | { tab: "schema", tableName: string, canDiagram: boolean } | { tab: "diagram", focusTable?: string }

const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error)

const SchemaPanel = ({ initialTable, initialCanDiagram }: { initialTable: string, initialCanDiagram: boolean }) => {
    const [target, setTarget] = useState({ tableName: initialTable, canDiagram: initialCanDiagram })
    const [notice, setNotice] = useState("")
    useEffect(() => {
        const onMessage = ({ data }: MessageEvent) => {
            if (data?.type === "sqlite3-editor-viewer-tab" && data.tab === "schema" && typeof data.tableName === "string") {
                setTarget({ tableName: data.tableName, canDiagram: data.canDiagram === true })
            }
        }
        window.addEventListener("message", onMessage)
        void remote.post("/viewerReady", {}).catch(console.error)
        return () => window.removeEventListener("message", onMessage)
    }, [])
    const showInDiagram = target.canDiagram ? () => {
        setNotice("")
        void remote.showInDiagram(target.tableName).catch((err: unknown) => setNotice(messageOf(err)))
    } : undefined
    return <>
        {notice !== "" && <div role="alert">{notice}</div>}
        <ExplorerSchema key={target.tableName} name={target.tableName} onShowInDiagram={showInDiagram} />
    </>
}

/** A diagram request belongs to one catalog read; a newer request supersedes every older reply. */
type DiagramRequest = { seq: number, refresh: boolean }

const DiagramPanel = ({ initialFocus }: { initialFocus?: string }) => {
    const [navigation, setNavigation] = useState({ table: initialFocus, revision: 0 })
    const [positions, setPositions] = useState<SchemaTablePositions>(() => new Map())
    const [data, setData] = useState<SchemaDiagram>()
    const [error, setError] = useState("")
    const [request, setRequest] = useState<DiagramRequest>({ seq: 0, refresh: false })
    const [notice, setNotice] = useState("")

    useEffect(() => {
        const onMessage = ({ data: message }: MessageEvent) => {
            const navigate = message?.type === "sqlite3-editor-diagram"
            const ready = message?.type === "sqlite3-editor-viewer-tab" && message.tab === "diagram"
            if (navigate || ready) {
                const table = typeof message.focusTable === "string" ? message.focusTable : undefined
                setNavigation(previous => navigate || previous.table !== table ? { table, revision: previous.revision + 1 } : previous)
            }
            if (navigate || message?.type === "sqlite3-editor-diagram-refresh") {
                setRequest(previous => ({ seq: previous.seq + 1, refresh: false }))
            }
        }
        window.addEventListener("message", onMessage)
        void remote.post("/viewerReady", {}).catch(console.error)
        return () => window.removeEventListener("message", onMessage)
    }, [])

    useEffect(() => {
        let live = true
        setError("")
        const read = request.refresh ? remote.refreshDiagram : remote.diagram
        read().then(diagram => {
            if (!live) { return }
            if (diagram === undefined) { throw new Error("The schema diagram is unavailable.") }
            const tables = new Set(diagram.tables.map(table => table.name))
            setPositions(previous => {
                const next = new Map(previous)
                for (const [focus, positions] of previous) {
                    if (focus !== undefined && !tables.has(focus)) {
                        next.delete(focus)
                        continue
                    }
                    const kept = [...positions].filter(([table]) => tables.has(table))
                    if (kept.length === 0) { next.delete(focus) }
                    else if (kept.length < positions.size) { next.set(focus, new Map(kept)) }
                }
                return next
            })
            setData(diagram)
        }).catch((err: unknown) => {
            if (live) { setError(messageOf(err)) }
        })
        return () => { live = false }
    }, [request])

    const retry = () => setRequest(previous => ({ seq: previous.seq + 1, refresh: false }))
    const refresh = () => setRequest(previous => ({ seq: previous.seq + 1, refresh: true }))
    const openSchema = (table: string) => {
        setNotice("")
        void remote.openSchema(table).catch((err: unknown) => setNotice(messageOf(err)))
    }

    if (error !== "") {
        return <section class="schema-view" data-testid="diagram-route">
            <p role="alert">Could not load the schema diagram: {error} <button type="button" onClick={retry}>Retry</button></p>
        </section>
    }
    if (data === undefined) {
        return <section class="schema-view" data-testid="diagram-route">
            <p role="status">Loading schema diagram…</p>
        </section>
    }
    return <>
        {notice !== "" && <div role="alert">{notice}</div>}
        <SchemaDiagramView key={navigation.revision} data={data} focusTable={navigation.table} positions={positions} onPositionsChange={setPositions} onOpenSchema={openSchema} onRefresh={refresh} />
    </>
}

const openSQL = (prefill: string) => { void remote.openNativeQuery(undefined, prefill).catch(console.error) }

;(async () => {
    const session = await remote.session().catch(() => undefined)
    if (import.meta.env.DEV && !remote.isVSCode) {
        await remote.downloadState()
        await useHistoryStore.getState().hydrate()
        const { renderDevViewer } = await import("./dev_viewer")
        renderDevViewer(session === undefined ? undefined : {
            database: session.database,
            tab: session.tab === "schema" ? "schema" : session.tab === "history" ? "history" : undefined,
            tableName: session.tableName,
        })
        return
    }
    const route: Route = session?.tab === "schema" && session.tableName !== undefined
        ? { tab: "schema", tableName: session.tableName, canDiagram: session.canDiagram === true }
        : session?.tab === "diagram"
            ? { tab: "diagram", ...(typeof session.focusTable === "string" ? { focusTable: session.focusTable } : {}) }
            : { tab: "history" }
    if (route.tab === "schema") {
        render(<SchemaPanel initialTable={route.tableName} initialCanDiagram={route.canDiagram} />, document.body)
        return
    }
    if (route.tab === "diagram") {
        render(<DiagramPanel initialFocus={route.focusTable} />, document.body)
        return
    }
    await remote.downloadState()
    await useHistoryStore.getState().hydrate()
    render(<HistoryView onOpen={openSQL} label={session?.connectionLabel} />, document.body)
})().catch((err) => {
    console.error(err)
    document.write(err)
})
