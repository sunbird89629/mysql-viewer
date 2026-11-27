// Run with `npm test` in vscode/: pins the scanner every other SQL module depends on.
const assert = require('assert')
const { spans, stripCommentsAndLiterals, stripComments, placeholders, hasTopLevelKeyword, containsKeyword } = require('./.tmp/sql-lexer.cjs')

// Kinds are reported for the whole input, in order and without gaps.
assert.deepStrictEqual(spans("SELECT 'a' -- x\n/* y */ 1").map((s) => s.kind), ['code', 'literal', 'code', 'comment', 'code', 'comment', 'code'])
for (const sql of ["SELECT 'a'", '/*!50000 DELETE */', '-- only a comment', 'SELECT `t`.#x']) {
    let cursor = 0
    for (const span of spans(sql)) {
        assert.strictEqual(span.from, cursor, `gap before ${JSON.stringify(span)} in ${sql}`)
        cursor = span.to
    }
    assert.strictEqual(cursor, sql.length)
}

// MySQL needs a space after `--`: `1--2` is arithmetic, and splitting there would truncate a statement.
assert.deepStrictEqual(spans('SELECT 1--2').map((s) => s.kind), ['code'])
assert.deepStrictEqual(spans('SELECT 1 -- 2').map((s) => s.kind), ['code', 'comment'])
assert.deepStrictEqual(spans('SELECT 1 #2').map((s) => s.kind), ['code', 'comment'])

// A doubled quote and a backslash both keep the literal open.
assert.deepStrictEqual(spans("SELECT 'it''s' FROM t").map((s) => s.kind), ['code', 'literal', 'code'])
assert.deepStrictEqual(spans("SELECT 'a\\'b' FROM t").map((s) => s.kind), ['code', 'literal', 'code'])
// A backtick identifier escapes with a doubled backtick, not a backslash.
assert.deepStrictEqual(spans('SELECT `a``b` FROM t').map((s) => s.kind), ['code', 'literal', 'code'])

// A versioned comment is executable: its body is exposed and its raw text is not treated as code.
{
    const [span] = spans('/*!50000 DELETE FROM t */')
    assert.strictEqual(span.kind, 'executable')
    assert.strictEqual('/*!50000 DELETE FROM t */'.slice(span.bodyFrom, span.bodyTo), '50000 DELETE FROM t ')
    assert.strictEqual(stripCommentsAndLiterals('/*!50000 DELETE FROM t */').trim(), 'DELETE FROM t')
    assert.strictEqual(stripCommentsAndLiterals('/* plain */ SELECT 1').trim(), 'SELECT 1')
}

// Literal contents never reach the code view.
assert.strictEqual(stripCommentsAndLiterals("SELECT 'a;b'").includes(';'), false)
assert.strictEqual(stripCommentsAndLiterals('SELECT "x -- y" FROM t').includes('--'), false)

// Removing comments keeps the line breaks and leaves a literal that contains `--` alone.
assert.strictEqual(stripComments("SELECT '-- x'\n-- gone\nFROM t"), "SELECT '-- x'\n\nFROM t")

// Placeholders are found in order, outside comments and literals, and inside an executable comment.
assert.deepStrictEqual(placeholders('SELECT :a, ":b", \':c\', -- :d\n :e /* :f */').map((p) => p.name), ['a', 'e'])
assert.deepStrictEqual(placeholders('SELECT /*!50000 :x */ FROM t').map((p) => p.name), ['x'])
assert.deepStrictEqual(placeholders('SELECT `:tick` FROM t').map((p) => p.name), [])

// A top-level LIMIT is what decides whether a row cap can be appended.
assert.strictEqual(hasTopLevelKeyword('SELECT * FROM t', 'LIMIT'), false)
assert.strictEqual(hasTopLevelKeyword('SELECT * FROM t LIMIT 5', 'LIMIT'), true)
assert.strictEqual(hasTopLevelKeyword('SELECT * FROM (SELECT * FROM t LIMIT 5) x', 'LIMIT'), false)
assert.strictEqual(hasTopLevelKeyword("SELECT 'LIMIT 5' FROM t", 'LIMIT'), false)
assert.strictEqual(containsKeyword('SELECT * FROM t WHERE update_time > 1', 'UPDATE'), false)
assert.strictEqual(containsKeyword('SELECT * FROM t WHERE updated = 1', 'UPDATE'), false)
assert.strictEqual(containsKeyword('WITH x AS (SELECT 1) DELETE FROM t', 'DELETE'), true)

console.log('sql-lexer: all assertions passed')
