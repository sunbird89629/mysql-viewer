// Run with `npm test` in vscode/: checks the results tab model.
const assert = require('assert')
const { addTab, closeTab, replaceTab, tabLabel, statementSummary, resultFragment, shortenCell, RESULT_TAB_LIMIT, RESULT_CELL_LIMIT } = require('./.tmp/results-tabs.cjs')

const tab = (id) => ({ id, sql: `SELECT ${id}`, columns: ['a'], rows: [['1']], total: 1, durationMs: 1 })

// The list keeps at most five and evicts the oldest.
let tabs = []
for (const id of ['a', 'b', 'c', 'd', 'e', 'f']) { tabs = addTab(tabs, tab(id)) }
assert.deepStrictEqual(tabs.map((t) => t.id), ['b', 'c', 'd', 'e', 'f'])
assert.strictEqual(tabs.length, RESULT_TAB_LIMIT)

// Closing removes exactly one.
assert.deepStrictEqual(closeTab(tabs, 'c').map((t) => t.id), ['b', 'd', 'e', 'f'])
// An unknown id leaves the list untouched.
assert.deepStrictEqual(closeTab(tabs, 'missing').map((t) => t.id), ['b', 'c', 'd', 'e', 'f'])

// Re-run replaces the data but keeps the id and position.
const replaced = replaceTab(tabs, 'd', { sql: 'SELECT d', columns: ['x', 'y'], rows: [['1', '2']], total: 9, durationMs: 7 })
assert.deepStrictEqual(replaced.map((t) => t.id), ['b', 'c', 'd', 'e', 'f'])
assert.deepStrictEqual(replaced[2].columns, ['x', 'y'])
assert.strictEqual(replaced[2].total, 9)

// Titles are single line and bounded.
assert.strictEqual(tabLabel('SELECT\n  * FROM runs'), 'SELECT * FROM runs')
assert.strictEqual(tabLabel('x'.repeat(80)).length, 48)
assert.ok(tabLabel('x'.repeat(80)).endsWith('…'))

// Tab labels drop comments, so a SELECT whose columns were commented out stays readable.
assert.strictEqual(
    statementSummary([
        'SELECT',
        '    -- sequence,',
        '    -- kind,',
        '    -- payload',
        "    message_content",
        'FROM turn_events',
    ].join('\n')),
    'SELECT message_content FROM turn_events',
)
// A long statement is truncated rather than wrapped.
assert.ok(statementSummary([
    'SELECT',
    '    -- sequence,',
    "    JSON_UNQUOTE(JSON_EXTRACT(payload, '$.content.message')) AS message_content",
    'FROM turn_events',
].join('\n')).startsWith('SELECT JSON_UNQUOTE'))
assert.strictEqual(statementSummary('SELECT /* c */ 1'), 'SELECT 1')
assert.strictEqual(statementSummary("SELECT '-- not a comment'"), "SELECT '-- not a comment'")
assert.strictEqual(statementSummary('x'.repeat(100)).length, 72)

// A stacked result is identified by its filter, and the filter is cut from the right: the term that
// changed (a sequence range) is at its end, where a head-truncated label would have cut it off.
{
    const statement = (from, to) => [
        'SELECT *',
        'FROM turn_events',
        "WHERE conversation_id='chat-new-38b86028-52a4-4e2a-9b67-106b07d699ec'",
        `AND sequence BETWEEN ${from} AND ${to}`,
    ].join('\n')
    const fragments = [statement(1, 4), statement(5, 8), statement(20, 27), statement(28, 31)].map((sql) => resultFragment(sql))
    assert.strictEqual(new Set(fragments).size, 4, 'four ranges give four different fragments')
    for (const [index, expected] of ['BETWEEN 1 AND 4', 'BETWEEN 5 AND 8', 'BETWEEN 20 AND 27', 'BETWEEN 28 AND 31'].entries()) {
        assert.ok(fragments[index].endsWith(expected), `${fragments[index]} ends with ${expected}`)
        assert.ok(fragments[index].startsWith('…'), 'a cut fragment says so')
        assert.ok(fragments[index].length <= 64)
    }
    // A cut fragment starts at a condition, not in the middle of a value.
    assert.ok(fragments[2].startsWith('… AND sequence BETWEEN'), fragments[2])
    // A short filter is shown whole, and a statement without WHERE keeps its head.
    assert.strictEqual(resultFragment("SELECT * FROM runs WHERE id='run_1'"), "WHERE id='run_1'")
    assert.strictEqual(resultFragment('SELECT 1'), 'SELECT 1')
    assert.ok(resultFragment('SELECT ' + 'a'.repeat(200)).endsWith('…'))
    // Comments never reach the fragment.
    assert.strictEqual(resultFragment(['-- pick one', 'SELECT * FROM t WHERE a = 1'].join('\n')), 'WHERE a = 1')
}

// A cell keeps at most RESULT_CELL_LIMIT characters, which is the only place the host caps a value.
assert.strictEqual(RESULT_CELL_LIMIT, 655_360)
{
    const atLimit = shortenCell('x'.repeat(RESULT_CELL_LIMIT))
    assert.strictEqual(atLimit.shortened, false, 'a cell exactly at the limit is whole')
    assert.strictEqual(atLimit.text.length, RESULT_CELL_LIMIT)
    const overLimit = shortenCell('x'.repeat(RESULT_CELL_LIMIT + 1))
    assert.strictEqual(overLimit.shortened, true, 'one character past the limit is cut')
    assert.strictEqual(overLimit.text.length, RESULT_CELL_LIMIT)
    assert.strictEqual(overLimit.text, atLimit.text, 'the cut keeps the same prefix')
}

console.log('results-tabs: all assertions passed')
