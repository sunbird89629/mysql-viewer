/**
 * The MySQL session is read-only. This module decides whether a statement may reach the driver.
 *
 * The policy itself is in `shared/readonly.ts`, so the webview can refuse the same statement before
 * the round trip and cannot drift from what the host enforces. The scanner it needs lives in
 * `shared/sql-lexer.ts`; `stripCommentsAndLiterals` is re-exported here because it is the shape the
 * tests and the guard messages are written against.
 */

import { violation } from "../shared/readonly"
import { stripCommentsAndLiterals } from "../shared/sql-lexer"
import { READ_ONLY_HINT } from "../shared/readonly"

export { stripCommentsAndLiterals }

export class ReadOnlyViolation extends Error {
    constructor(statement: string) {
        super(`Read-only session: ${statement} is not allowed. ${READ_ONLY_HINT}`)
        this.name = "ReadOnlyViolation"
    }
}

/** Throws `ReadOnlyViolation` unless every statement starts with an allowed keyword. */
export const assertReadOnly = (sql: string): void => {
    const found = violation(sql)
    if (found !== null) { throw new ReadOnlyViolation(found.label) }
}
