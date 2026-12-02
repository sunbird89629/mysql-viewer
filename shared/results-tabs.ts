import { spans } from "./sql-lexer"

/** The tab model behind the results panel: at most `RESULT_TAB_LIMIT` results, oldest evicted first. */

export type ResultTabData = {
    /** Statement that produced this result, used by Re-run. */
    sql: string
    /** One-line label without comments; shown in the tab and the header. */
    summary?: string
    columns: string[]
    /** Display-ready cell strings; the extension already capped the row count. */
    rows: string[][]
    /** Rows in the full result, which can be more than `rows.length`. */
    total: number
    durationMs: number
    /** True between the click and the server's answer, so the panel can show that work is happening. */
    running?: boolean
    /** True when a cell was cut at `RESULT_CELL_LIMIT`, so the panel can say that copying is not exact. */
    shortened?: boolean
    /** True when the statement had no `LIMIT`, so the host capped it and `total` is a lower bound. */
    rowLimited?: boolean
}

export type ResultTab = ResultTabData & { id: string }

export const RESULT_TAB_LIMIT = 5

/** The most rows one result may carry; the host asks for one extra to know the result was cut. */
export const RESULT_ROW_LIMIT = 500

/**
 * The most characters one cell keeps. A panel is a msgpack message to a webview, and a result of
 * 500 rows of `longtext` would be large enough to freeze it; the viewer reads long values as a
 * prefix too, for the same reason.
 */
export const RESULT_CELL_LIMIT = 655_360

/** Keeps one cell inside the payload budget, reporting whether it was cut. */
export const shortenCell = (value: string, limit = RESULT_CELL_LIMIT): { text: string, shortened: boolean } =>
    value.length <= limit ? { text: value, shortened: false } : { text: value.slice(0, limit), shortened: true }

/** Appends a result and drops the oldest ones beyond the limit. */
export const addTab = (tabs: readonly ResultTab[], tab: ResultTab): ResultTab[] =>
    [...tabs, tab].slice(-RESULT_TAB_LIMIT)

/** The tabs `addTab` drops, so their host-side state can be released with them. */
export const evictedBy = (tabs: readonly ResultTab[], tab: ResultTab): ResultTab[] => {
    const all = [...tabs, tab]
    return all.slice(0, Math.max(0, all.length - RESULT_TAB_LIMIT))
}

export const closeTab = (tabs: readonly ResultTab[], id: string): ResultTab[] =>
    tabs.filter((tab) => tab.id !== id)

/** Replaces the data of one tab, which is what Re-run does: same tab, fresh rows. */
export const replaceTab = (tabs: readonly ResultTab[], id: string, data: ResultTabData): ResultTab[] =>
    tabs.map((tab) => tab.id === id ? { ...tab, ...data, running: false } : tab)

/** One line, bounded, for the tab title. */
export const tabLabel = (sql: string, max = 48): string => {
    const oneLine = sql.replace(/\s+/g, " ").trim()
    return oneLine.length <= max ? oneLine : `${oneLine.slice(0, max - 1)}…`
}

/**
 * A label for the tab: the statement with its comments removed, so a SELECT whose columns were
 * commented out does not turn the title into `SELECT -- sequence, -- kind…`.
 */
export const statementSummary = (sql: string, max = 72): string =>
    tabLabel(spans(sql).map((span) => span.kind === "comment" ? "" : sql.slice(span.from, span.to)).join(""), max)
/**
 * What tells two results of the same statement apart: the filter, taken from its first `WHERE`.
 *
 * It is cut from the right, not the left: the term that changed (a range, an id) sits at the end of
 * the filter, so `WHERE conversation_id='chat-…' AND sequence BETWEEN 20 AND 27` keeps the `27` that
 * a head-truncated label would have dropped. A statement without `WHERE` keeps its head.
 */
export const resultFragment = (sql: string, max = 64): string => {
    const oneLine = statementSummary(sql, 400).replace(/\s+/g, " ").trim()
    const where = /\bwhere\b/i.exec(oneLine)
    if (where === null) { return oneLine.length <= max ? oneLine : `${oneLine.slice(0, max - 1)}…` }
    const clause = oneLine.slice(where.index)
    if (clause.length <= max) { return clause }
    // Cut at a condition boundary when one fits, so the fragment never starts mid-value.
    const starts = conditionStarts(clause)
    for (let index = starts.length - 1; index >= 0; index -= 1) {
        const condition = clause.slice(starts[index]).trim()
        if (condition.length + 2 <= max) { return `… ${condition}` }
    }
    return `…${clause.slice(clause.length - max + 1)}`
}

/**
 * Offsets of the `AND` / `OR` that begin a condition. The `AND` of a `BETWEEN x AND y` pair is not
 * one of them, otherwise `sequence BETWEEN 20 AND 27` would be cut down to `AND 27`.
 */
const conditionStarts = (clause: string): number[] => {
    const starts: number[] = []
    const pattern = /\s+(?:AND|OR)\s+/gi
    let segmentStart = 0
    let match: RegExpExecArray | null
    while ((match = pattern.exec(clause)) !== null) {
        const segment = clause.slice(segmentStart, match.index)
        if (/\bBETWEEN\s+\S+$/i.test(segment)) { continue }
        starts.push(match.index)
        segmentStart = match.index
    }
    return starts
}
