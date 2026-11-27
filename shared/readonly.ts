/**
 * The read-only policy, as a pure function so that the extension host and the webview decide the
 * same way. The host is still the only place that can enforce it: the webview check exists to
 * reject a statement before the round trip, not to allow one.
 */

import { containsKeyword, stripCommentsAndLiterals } from "./sql-lexer"

const ALLOWED = new Set(["SELECT", "SHOW", "DESCRIBE", "DESC", "EXPLAIN", "TABLE", "VALUES", "WITH"])

/** What is wrong with a statement, as a short label; `null` when every statement may run. */
export type Violation = { label: string }

/** Splits on semicolons that are outside literals and comments. */
export const statements = (sql: string): string[] =>
    stripCommentsAndLiterals(sql).split(";").map((statement) => statement.trim()).filter((statement) => statement !== "")

/** The first statement that the read-only session refuses, or `null` when the SQL may run. */
export const violation = (sql: string): Violation | null => {
    if (typeof sql !== "string" || sql.trim() === "") { return { label: "(empty)" } }
    for (const statement of statements(sql)) {
        const keyword = /^[A-Za-z]+/.exec(statement)?.[0]?.toUpperCase()
        if (!keyword || !ALLOWED.has(keyword)) { return { label: keyword ?? statement.slice(0, 20) } }
        // A WITH clause may introduce a data-modifying statement in MySQL 8.0.
        if (keyword === "WITH" && ["INSERT", "UPDATE", "DELETE", "REPLACE"].some((word) => containsKeyword(statement, word))) {
            return { label: "WITH ... data modification" }
        }
        if (keyword === "SELECT" && /\bINTO\s+(OUTFILE|DUMPFILE)\b/i.test(statement)) { return { label: "SELECT ... INTO OUTFILE" } }
    }
    return null
}

export const READ_ONLY_HINT = "Only SELECT, SHOW, DESCRIBE, EXPLAIN, TABLE and VALUES may run."
