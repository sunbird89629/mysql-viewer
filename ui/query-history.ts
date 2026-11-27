import * as remote from "./remote"
import { createStore } from "./util"
import { mutateHistory, parseHistory } from "../shared/history-data"
import type { HistoryEntry, HistoryMutation } from "../shared/history-data"
export type { HistoryEntry } from "../shared/history-data"
export { HISTORY_LIMIT, SQL_LIMIT, TOTAL_LIMIT, normalizeSQL, entrySize, prune, push, parseHistory } from "../shared/history-data"

/** One line, bounded, for the list. */
export const summarize = (sql: string, max = 120) => {
    const oneLine = sql.replace(/\s+/g, " ").trim()
    return oneLine.length <= max ? oneLine : `${oneLine.slice(0, max - 1)}…`
}

export const useHistoryStore = createStore("useHistoryStore", {
    entries: [] as HistoryEntry[],
    previousEntries: [] as HistoryEntry[],
    /** True when the last write to the workspace state failed. */
    saveFailed: false,
}, (set, get) => {
    // Writes are chained so that a later snapshot cannot be overwritten by an earlier one. Each
    // change is written immediately: a query is a user action, and a delayed write can be lost
    // when the window closes right after it.
    let pending: Promise<unknown> = Promise.resolve()
    const change = (mutation: HistoryMutation) => {
        let persist: () => Promise<unknown>
        if (remote.isVSCode) {
            persist = () => remote.post("/mutateQueryHistory", mutation, { withoutLogging: true })
        } else {
            const entries = mutateHistory(get().entries, mutation)
            set({ entries })
            persist = () => remote.setState("queryHistory", entries)
        }
        pending = pending.then(persist).then(
            () => { if (get().saveFailed) { set({ saveFailed: false }) } },
            () => { set({ saveFailed: true }) },
        )
    }
    return {
        hydrate: async () => {
            const previous = parseHistory(remote.getState("queryHistory"))
            if (!remote.isVSCode) { set({ entries: previous }); return }
            set({ previousEntries: previous })
            window.addEventListener("message", ({ data }) => {
                if (data?.type === "sqlite3-editor-query-history") { set({ entries: parseHistory(data.entries) }) }
            })
            set({ entries: parseHistory(await remote.post("/readQueryHistory", {})) })
        },
        record: (entry: HistoryEntry) => change({ action: "record", entry }),
        remove: (executedAt: number) => change({ action: "remove", executedAt }),
        restore: (entry: HistoryEntry, index: number) => change({ action: "restore", entry, index }),
        clear: () => change({ action: "clear" }),
    }
})
