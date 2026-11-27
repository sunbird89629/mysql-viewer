import type { ColumnInfo, IndexInfo } from "./mysql-metadata"

export type Structure = { columns: ColumnInfo[], indexes: IndexInfo[] }
export type ExplorerConnection = {
    key: string
    label: string
    database: string
    connected: boolean
    generation: number
}
export type ExplorerAction = "ready" | "settings" | "connect" | "disconnect" | "refresh" | "tables" | "structure" | "open"
export type ExplorerRequest = { id: number, action: ExplorerAction, key?: string, generation?: number, table?: string }
