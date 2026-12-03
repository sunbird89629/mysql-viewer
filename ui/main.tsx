/// <reference types="vite/client" />
import { render } from "preact"
import { useEffect, useState } from "preact/hooks"
import * as remote from "./remote"
import { HistoryView } from "./history_view"
import { ExplorerSchema } from "./schema_view"
import { useHistoryStore } from "./query-history"

/** The two routes the extension opens: the connection's history and one object's structure page. */
type Route = { tab: "history" } | { tab: "schema", tableName: string }

const SchemaPanel = ({ initialTable }: { initialTable: string }) => {
    const [tableName, setTableName] = useState(initialTable)
    useEffect(() => {
        const onMessage = ({ data }: MessageEvent) => {
            if (data?.type === "sqlite3-editor-viewer-tab" && data.tab === "schema" && typeof data.tableName === "string") {
                setTableName(data.tableName)
            }
        }
        window.addEventListener("message", onMessage)
        void remote.post("/viewerReady", {}).catch(console.error)
        return () => window.removeEventListener("message", onMessage)
    }, [])
    return <ExplorerSchema key={tableName} name={tableName} />
}

const openSQL = (prefill: string) => { void remote.openNativeQuery(undefined, prefill).catch(console.error) }

;(async () => {
    const session = await remote.session().catch(() => undefined)
    if (import.meta.env.DEV && !remote.isVSCode) {
        await remote.downloadState()
        await useHistoryStore.getState().hydrate()
        const { renderDevViewer } = await import("./dev_viewer")
        renderDevViewer(session)
        return
    }
    const route: Route = session?.tab === "schema" && session.tableName !== undefined
        ? { tab: "schema", tableName: session.tableName }
        : { tab: "history" }
    if (route.tab === "schema") {
        render(<SchemaPanel initialTable={route.tableName} />, document.body)
        return
    }
    await remote.downloadState()
    await useHistoryStore.getState().hydrate()
    render(<HistoryView onOpen={openSQL} label={session?.connectionLabel} />, document.body)
})().catch((err) => {
    console.error(err)
    document.write(err)
})
