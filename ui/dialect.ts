import * as remote from "./remote"

/** Everything that differs from one SQL dialect to another. This build speaks MySQL only. */

import * as metadata from "../shared/mysql-metadata"
import { escapeIdentifier } from "../shared/mysql-metadata"
import type { ColumnInfo } from "../shared/mysql-metadata"
export { escapeIdentifier }
export type { ColumnInfo, IndexInfo } from "../shared/mysql-metadata"

export const identList = (names: readonly string[]) => names.map(escapeIdentifier).join(", ")
const reader = (opts: remote.PostOptions): metadata.MetadataQuery => (sql, params) => remote.query(sql, params, opts)
export const getColumns = (name: string, opts: remote.PostOptions = {}) => metadata.getColumns(name, reader(opts))
export const getIndexes = (name: string, opts: remote.PostOptions = {}) => metadata.getIndexes(name, reader(opts))
export const getTableSchema = (name: string, opts: remote.PostOptions = {}) => metadata.getTableSchema(name, reader(opts))

/**
 * Long text and JSON columns are read as a prefix only. A page of 10 rows of `longtext` can easily
 * weigh megabytes, which dominates the query time; the full value is fetched when the user asks for it.
 */
export const PREVIEW_CHARS = 1024
export type Previewable = { name: string, type: string }
export const isPreviewed = (column: Previewable) => /text|json/i.test(column.type)

/** `LEFT(col, PREVIEW_CHARS) AS col`, or the plain column when it is small enough to read whole. */
export const selectExpression = (column: Previewable, previewChars = PREVIEW_CHARS): string =>
    isPreviewed(column) ? `LEFT(${escapeIdentifier(column.name)}, ${previewChars}) AS ${escapeIdentifier(column.name)}` : escapeIdentifier(column.name)

/** Escapes a filter term for `LIKE`, where backslash is the default escape character. */
const escapeLike = (term: string) => term.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_")

/** Case-insensitive substring match across every column, evaluated by the database. */
export const filterClause = (columns: readonly ColumnInfo[], term: string): { sql: string, params: string[] } => {
    const trimmed = term.trim()
    if (trimmed === "" || columns.length === 0) { return { sql: "", params: [] } }
    const sql = "(" + columns.map(({ name }) => `CAST(${escapeIdentifier(name)} AS CHAR) LIKE ?`).join(" OR ") + ")"
    return { sql, params: columns.map(() => `%${escapeLike(trimmed)}%`) }
}

/** `ORDER BY` for the requested column. */
export const orderClause = (sort: { column: string, direction: "asc" | "desc" } | null, columns: readonly ColumnInfo[]): string => {
    if (sort === null) { return "" }
    if (!columns.some((column) => column.name === sort.column)) { return "" }
    return ` ORDER BY ${escapeIdentifier(sort.column)} ${sort.direction === "desc" ? "DESC" : "ASC"}`
}
