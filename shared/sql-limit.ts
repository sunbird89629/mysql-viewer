/**
 * A row cap for statements that run from the SQL editor.
 *
 * The editor cannot stream: the driver buffers every row and the panel receives them as one msgpack
 * message, so a `SELECT *` on a large table would be read into the extension host in full. A
 * statement that already says how many rows it wants is left alone; one that does not gets a cap the
 * panel announces, so the number of rows shown is never silently wrong.
 */

import { hasTopLevelKeyword, stripCommentsAndLiterals } from "./sql-lexer"

/** Only these return rows and accept `LIMIT`; `SHOW`, `DESCRIBE` and `TABLE` take no limit. */
const LIMITABLE = new Set(["SELECT", "WITH"])

/** Appends `LIMIT n` when the statement is a row query without a top-level limit. */
export const withRowLimit = (sql: string, limit: number): string => {
    const trimmed = sql.trim().replace(/;\s*$/, "")
    if (trimmed === "") { return sql }
    const keyword = /^[A-Za-z]+/.exec(stripCommentsAndLiterals(trimmed).trim())?.[0]?.toUpperCase()
    if (keyword === undefined || !LIMITABLE.has(keyword)) { return sql }
    if (hasTopLevelKeyword(trimmed, "LIMIT")) { return sql }
    // On a new line, so a statement that ends in `-- comment` does not swallow the cap.
    return `${trimmed}\nLIMIT ${Math.max(1, Math.floor(limit))}`
}
