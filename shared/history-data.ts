export type HistoryEntry = {
    sql: string
    database: string
    executedAt: number
    durationMs: number
    rows: number
    truncated: boolean
}

export type HistoryMutation =
    | { action: "record", entry: HistoryEntry }
    | { action: "remove", executedAt: number }
    | { action: "restore", entry: HistoryEntry, index: number }
    | { action: "clear" }

export const HISTORY_LIMIT = 100
export const SQL_LIMIT = 8_000
export const TOTAL_LIMIT = 256 * 1024

export const normalizeSQL = (sql: string) => sql.trim().replace(/[;\s]+$/, "")
export const entrySize = (entry: HistoryEntry) => entry.sql.length + entry.database.length + 64

export const prune = (entries: readonly HistoryEntry[]): HistoryEntry[] => {
    const kept = entries.slice(0, HISTORY_LIMIT)
    let total = kept.reduce((sum, entry) => sum + entrySize(entry), 0)
    while (kept.length > 1 && total > TOTAL_LIMIT) {
        total -= entrySize(kept.pop()!)
    }
    return kept
}

export const isHistoryEntry = (value: unknown): value is HistoryEntry => {
    if (typeof value !== "object" || value === null) { return false }
    const { sql, database, executedAt, durationMs, rows, truncated } = value as Record<string, unknown>
    return typeof sql === "string" && typeof database === "string" && Number.isSafeInteger(executedAt)
        && Number.isFinite(durationMs) && Number.isFinite(rows) && typeof truncated === "boolean"
}

export const parseHistory = (value: unknown): HistoryEntry[] => Array.isArray(value) ? prune(value.filter(isHistoryEntry)) : []

export const push = (entries: readonly HistoryEntry[], entry: HistoryEntry): HistoryEntry[] => {
    const next = entry.sql.length > SQL_LIMIT ? { ...entry, sql: entry.sql.slice(0, SQL_LIMIT), truncated: true } : { ...entry }
    const newest = entries[0]
    const keep = newest && !newest.truncated && !next.truncated && newest.database === next.database
        && normalizeSQL(newest.sql) === normalizeSQL(next.sql) ? entries.slice(1) : entries
    while (keep.some((item) => item.executedAt === next.executedAt)) { next.executedAt += 1 }
    return prune([next, ...keep])
}

export const mutateHistory = (entries: HistoryEntry[], mutation: HistoryMutation): HistoryEntry[] => {
    switch (mutation.action) {
        case "clear": return []
        case "remove": return entries.filter((entry) => entry.executedAt !== mutation.executedAt)
        case "restore": {
            if (entries.some((entry) => entry.executedAt === mutation.entry.executedAt)) { return entries }
            const restored = [...entries]
            restored.splice(Math.max(0, Math.min(mutation.index, entries.length)), 0, mutation.entry)
            return prune(restored)
        }
        case "record": return push(entries, mutation.entry)
    }
}
