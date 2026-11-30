// Run with `npm test` in vscode/: checks that the notebook serializer is plain SQL and that its
// cell boundaries come from the shared lexer, not from a regex over the whole file.
const assert = require('assert')
const { splitSqlSource, joinSqlCells, headerSessionOf, isNotebookCellDocument } = require('./.tmp/notebook-source.cjs')
const { splitStatements } = require('./.tmp/sql-statements.cjs')

const roundTrip = (source) => {
    const cells = splitSqlSource(source)
    assert.strictEqual(joinSqlCells(cells), source, `round trip failed for ${JSON.stringify(source)}`)
    return cells
}

// A saved SQL file is unchanged by opening it as a notebook and saving it again.
const sources = [
    '-- database: local/evaluation\n-- global params: id = 7\n\nSELECT * FROM runs WHERE id = :id;\n\nSELECT 1;\n',
    'SELECT 1; SELECT 2;',
    '; SELECT 1;; SELECT 2; ;',
    "SELECT 'a;b' AS x; SELECT \"c;d\"; SELECT `e;f`;",
    'SELECT 1; -- a comment with ;\nSELECT 2; /* ; */ SELECT 3;',
    'SELECT 1;\r\nSELECT 2;\r\n',
    '-- database: local/evaluation\r\n\r\nSELECT 1;\r\nSELECT 2;\r\n',
    '-- database: local/evaluation\n\nSELECT 1;\n\nSELECT 2',
    '',
    '\n\n',
    '-- only a comment\n',
    'SELECT 1;\n-- trailing comment\n',
]
for (const source of sources) { roundTrip(source) }

// One statement per cell, including when the last statement has no `;`.
assert.deepStrictEqual(splitSqlSource('-- database: local/evaluation\n\nSELECT 1;\n\nSELECT 2'), [
    '-- database: local/evaluation\n\nSELECT 1;',
    '\n\nSELECT 2',
])
assert.deepStrictEqual(splitSqlSource('SELECT 1; SELECT 2;'), ['SELECT 1;', ' SELECT 2;'])
assert.deepStrictEqual(splitSqlSource('; SELECT 1;; SELECT 2; ;'), ['; SELECT 1;', '; SELECT 2; ;'])
assert.deepStrictEqual(splitSqlSource("SELECT 'a;b' AS x; /* ; */ SELECT 2;"), ["SELECT 'a;b' AS x;", ' /* ; */ SELECT 2;'])
assert.deepStrictEqual(splitSqlSource('SELECT 1; -- trailing ;\nSELECT 2;'), ['SELECT 1;', ' -- trailing ;\nSELECT 2;'])
assert.deepStrictEqual(splitSqlSource('SELECT 1;\r\nSELECT 2;\r\n'), ['SELECT 1;', '\r\nSELECT 2;\r\n'])

// Every non-empty cell has exactly one statement, and joining keeps the original delimiters.
for (const source of sources.filter((value) => value.trim() !== '')) {
    for (const cell of splitSqlSource(source)) {
        const count = splitStatements(cell).length
        assert.ok(count <= 1, `cell contains ${count} statements: ${JSON.stringify(cell)}`)
    }
}

// Reordering and editing cells keeps a valid statement boundary.
{
    const cells = splitSqlSource('SELECT 1;\nSELECT 2;')
    assert.deepStrictEqual(cells, ['SELECT 1;', '\nSELECT 2;'])
    const reordered = joinSqlCells([cells[1], cells[0]])
    assert.strictEqual(reordered, '\nSELECT 2;SELECT 1;')
    assert.strictEqual(splitStatements(reordered).length, 2)

    // The old last cell had no terminator; moved before another cell, a `;` is inserted.
    const noTerminator = splitSqlSource('SELECT 1;SELECT 2')
    assert.deepStrictEqual(noTerminator, ['SELECT 1;', 'SELECT 2'])
    const moved = joinSqlCells([noTerminator[1], noTerminator[0]])
    assert.strictEqual(splitStatements(moved).length, 2)
    assert.strictEqual(moved, 'SELECT 2;\nSELECT 1;')
    assert.strictEqual(joinSqlCells(['SELECT 1\r\n-- end', 'SELECT 2;']), 'SELECT 1\r\n-- end\r\n;\r\nSELECT 2;')

    // A comment-only cell cannot swallow the next statement.
    const withComment = joinSqlCells(['-- a note', 'SELECT 1;'])
    assert.strictEqual(withComment, '-- a note\nSELECT 1;')
    assert.strictEqual(splitStatements(withComment).length, 1)

    // A newly added cell without a semicolon still gets separated.
    assert.strictEqual(splitStatements(joinSqlCells(['SELECT 1;', 'SELECT 2'])).length, 2)

    // A trailing comment without a newline cannot absorb the next cell, and the previous statement
    // still gets its terminator.
    const commented = joinSqlCells(['SELECT 1 -- no terminator', 'SELECT 2;'])
    assert.strictEqual(commented, 'SELECT 1 -- no terminator\n;\nSELECT 2;')
    assert.strictEqual(splitStatements(commented).length, 2)
}

// The header is read from a real comment, not from a literal that looks like one.
assert.strictEqual(headerSessionOf('-- database: local/evaluation\nSELECT 1;'), 'local/evaluation')
assert.strictEqual(headerSessionOf('-- database: local/evaluation\r\nSELECT 1;'), 'local/evaluation')
assert.strictEqual(headerSessionOf("SELECT '-- database: evil/db' AS x;"), undefined)
assert.strictEqual(headerSessionOf('/* database: blocked/db */\nSELECT 1;'), undefined)
assert.strictEqual(headerSessionOf('SELECT 1; -- database: inline/db\nSELECT 2;'), undefined)
assert.strictEqual(headerSessionOf('SELECT 1;\n-- database: sample/db\nSELECT 2;'), undefined)
assert.strictEqual(headerSessionOf('SELECT 1;'), undefined)

assert.strictEqual(isNotebookCellDocument({ uri: { scheme: 'vscode-notebook-cell' } }), true)
assert.strictEqual(isNotebookCellDocument({ uri: { scheme: 'file' } }), false)

console.log('notebook-source: all assertions passed')
