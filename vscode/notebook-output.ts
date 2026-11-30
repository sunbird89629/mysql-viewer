import { RESULT_CELL_LIMIT } from "../shared/results-tabs"
import type { ResultTabData } from "../shared/results-tabs"

/**
 * Cell output for the SQL notebook. It follows the same rules as the results grid: `NULL` is
 * literal, numbers are right aligned, values stay on one line, and the table scrolls inside its own
 * box instead of widening the notebook. Everything a value contains is escaped before it becomes
 * markup.
 */

const FONT = "font-family:var(--vscode-font-family, sans-serif);font-size:var(--vscode-font-size, 13px)"
const MONO = "font-family:var(--vscode-editor-font-family, monospace);font-size:var(--vscode-editor-font-size, 12px)"
const BORDER = "var(--vscode-panel-border, rgba(128,128,128,.35))"
const DESCRIPTION = "color:var(--vscode-descriptionForeground, #8a8a8a)"
const ERROR = "color:var(--vscode-errorForeground, #f48771)"

/** Minimal, complete escaping; values are never inserted into an attribute without it. */
export const escapeHtml = (value: string): string => value.replace(/[&<>"']/g, (character) => {
    switch (character) {
        case "&": return "&amp;"
        case "<": return "&lt;"
        case ">": return "&gt;"
        case '"': return "&quot;"
        default: return "&#39;"
    }
})

const oneLine = (value: string): string => value.replace(/\r\n?|\n/g, "\\n")

const statsOf = (data: ResultTabData): string =>
    `${data.rows.length} ${data.rows.length === 1 ? "row" : "rows"} · ${Math.round(data.durationMs)} ms`

/** The same limits the results panel explains, so a capped run is never mistaken for a full one. */
const notesOf = (data: ResultTabData): string[] => [
    data.total <= data.rows.length ? "" : data.rowLimited
        ? `No LIMIT in the statement; showing the first ${data.rows.length} rows.`
        : `Showing the first ${data.rows.length} of ${data.total} rows.`,
    data.shortened ? `A value longer than ${RESULT_CELL_LIMIT} characters was cut; read it with SUBSTRING().` : "",
].filter((note) => note !== "")

const NUMERIC = /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i

/** A column is right aligned only when every non-NULL value in it looks numeric. */
const numericColumn = (rows: readonly string[][], index: number): boolean => {
    let seen = false
    for (const row of rows) {
        const value = row[index] ?? ""
        if (value === "NULL") { continue }
        if (!NUMERIC.test(value)) { return false }
        seen = true
    }
    return seen
}

export const renderResultHtml = (data: ResultTabData): string => {
    const notes = notesOf(data)
    const align = data.columns.map((_, index) => numericColumn(data.rows, index))
    const header = data.columns.map((column, index) => {
        const direction = align[index] === true ? "text-align:right;" : ""
        return `<th style="padding:3px 8px;border-bottom:1px solid ${BORDER};border-right:1px solid ${BORDER};${direction}font-weight:500;${DESCRIPTION};background:var(--vscode-editorWidget-background, transparent)">${escapeHtml(column)}</th>`
    }).join("")
    const body = data.rows.length === 0
        ? `<tr><td colspan="${Math.max(1, data.columns.length)}" style="padding:6px 8px;${DESCRIPTION}">No rows</td></tr>`
        : data.rows.map((row) => `<tr>${data.columns.map((_, index) => {
            const value = row[index] ?? ""
            const direction = align[index] === true ? "text-align:right;font-variant-numeric:tabular-nums;" : ""
            return `<td style="padding:3px 8px;border-bottom:1px solid ${BORDER};border-right:1px solid ${BORDER};${direction}">${value === "" ? "&nbsp;" : escapeHtml(value)}</td>`
        }).join("")}</tr>`).join("")
    const note = notes.length === 0 ? "" : `<span style="margin-left:8px">${notes.map(escapeHtml).join(" ")}</span>`
    return `<div style="${FONT}">
<div style="${DESCRIPTION};padding:2px 0 4px"><span>${escapeHtml(statsOf(data))}</span>${note}</div>
<div style="overflow:auto;max-height:60vh;max-width:100%;border:1px solid ${BORDER}">
<table style="border-collapse:collapse;width:100%;${MONO};white-space:nowrap">
<thead><tr>${header}</tr></thead>
<tbody>${body}</tbody>
</table>
</div>
</div>`
}

/** Plain text fallback for Copy and for a client that prefers text. */
export const renderResultText = (data: ResultTabData): string => {
    const lines = [statsOf(data), ...notesOf(data), "", data.columns.join("\t")]
    for (const row of data.rows) { lines.push(row.map(oneLine).join("\t")) }
    return lines.join("\n")
}

export const renderErrorHtml = (message: string): string =>
    `<div style="${FONT};${ERROR};white-space:pre-wrap;border-left:3px solid var(--vscode-errorForeground, #f48771);padding:4px 8px">${escapeHtml(message)}</div>`

export const renderErrorText = (message: string): string => message

export const renderMessageHtml = (message: string): string =>
    `<div style="${FONT};${DESCRIPTION};padding:4px 2px">${escapeHtml(message)}</div>`
