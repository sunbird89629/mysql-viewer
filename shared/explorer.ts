import type { ColumnInfo, IndexInfo } from "./mysql-metadata"

export type Structure = { columns: ColumnInfo[], indexes: IndexInfo[] }
export type ExplorerConnection = {
    key: string
    label: string
    database: string
    connected: boolean
    generation: number
}
export type ExplorerAction = "ready" | "settings" | "connect" | "disconnect" | "refresh" | "tables" | "structure" | "open" | "openSqlEditor" | "openHistory" | "openDiagram"
export type ExplorerRequest = { id: number, action: ExplorerAction, key?: string, generation?: number, table?: string }
/** A routine publish keeps the webview's selection; `selectKey` asks it to switch to one connection. */
export type ExplorerConnections = { type: "connections", items: ExplorerConnection[], selectKey?: string }
