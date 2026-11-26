// Run with `npm test` in vscode/: checks the named-parameter binding.
const assert = require('assert')
const { paramsBlockAt, parseParams, placeholderNames, bindParams, literalOf, globalParamsOf, prepareParams } = require('./.tmp/sql-params.cjs')

const lines = [
    '-- database: local/evaluation',
    '',
    '-- params: run_id = \'run_9d18\', limit = 10',
    'SELECT * FROM runs WHERE id = :run_id LIMIT :limit',
]
assert.strictEqual(paramsBlockAt(lines, 3), "run_id = 'run_9d18', limit = 10")
assert.strictEqual(paramsBlockAt(lines, 1), null)

// Values: strings with escapes, numbers, null and booleans.
const parsed = parseParams("a = 'it''s', b = \"x,y\", c = -1.5, d = 42, e = NULL, f = true")
assert.deepStrictEqual([...parsed.values.entries()], [['a', "it's"], ['b', 'x,y'], ['c', -1.5], ['d', 42], ['e', null], ['f', true]])
assert.deepStrictEqual(parsed.errors, [])
assert.ok(parseParams('a = bare').errors.length === 1)

// Placeholders are found in order and not inside comments or literals.
assert.deepStrictEqual(placeholderNames('SELECT :a, ":b", \':c\', -- :d\n :e /* :f */'), ['a', 'e'])

// Binding replaces in order, repeating a value when the name repeats.
const bound = bindParams('SELECT * FROM runs WHERE id = :run_id OR parent = :run_id LIMIT :limit',
    new Map([['run_id', 'x'], ['limit', 10]]))
assert.strictEqual(bound.sql, 'SELECT * FROM runs WHERE id = ? OR parent = ? LIMIT ?')
assert.deepStrictEqual(bound.params, ['x', 'x', 10])

// Literals and comments are untouched.
const untouched = bindParams("SELECT ':nope', \"a\" FROM t -- :skip\nWHERE a = :a", new Map([['a', 1]]))
assert.strictEqual(untouched.sql, "SELECT ':nope', \"a\" FROM t -- :skip\nWHERE a = ?")

// The executed form is what the panel shows: comments gone, values inlined and quoted.
{
    const values = new Map([['run_id', "it's a \\ test"], ['limit', 10]])
    const result = bindParams([
        'SELECT',
        '    -- sequence,',
        '    -- kind,',
        '    payload',
        'FROM turn_events',
        "WHERE id = :run_id -- trailing comment",
        'LIMIT :limit',
    ].join('\n'), values)
    assert.strictEqual(result.display, [
        'SELECT',
        '    payload',
        'FROM turn_events',
        "WHERE id = 'it''s a \\\\ test'",
        'LIMIT 10',
    ].join('\n'))
    assert.ok(!result.display.includes('sequence'))
    assert.ok(!result.display.includes('trailing comment'))
    assert.strictEqual(literalOf(null), 'NULL')
    assert.strictEqual(literalOf(true), 'TRUE')
    assert.strictEqual(literalOf(-1.5), '-1.5')
}

// Errors are explicit rather than sending a broken statement.
assert.match(bindParams('SELECT :a', new Map()).error, /Missing a value for :a/)
assert.match(bindParams('SELECT 1', new Map([['a', 1]])).error, /declares "a"/)
assert.match(bindParams('SELECT :a', new Map([['a', 1], ['b', 2]])).error, /never uses it/)

// Document-wide values are parsed from every `-- global params:` line, wherever it sits.
{
    const lines = [
        '-- database: local/evaluation',
        '-- global params: chat_id = "chat-42", limit = 10',
        'SELECT * FROM runs WHERE g_cid = :chat_id;',
        '-- global params: tag = ' + "'x,y'",
    ]
    const globals = globalParamsOf(lines)
    assert.deepStrictEqual(globals.errors, [])
    assert.deepStrictEqual([...globals.values.entries()], [['chat_id', 'chat-42'], ['limit', 10], ['tag', 'x,y']])
    // A name declared twice is an error: the later line does not silently win.
    const duplicate = globalParamsOf(['-- global params: a = 1', '-- global params: a = 2'])
    assert.deepStrictEqual([...duplicate.values.entries()], [['a', 1]])
    assert.match(duplicate.errors[0], /line 2.*"a".*line 1/i)
    // A malformed global line reports its line number.
    assert.match(globalParamsOf(['SELECT 1', '-- global params: a = bare']).errors[0], /^Line 2:/)
    // A plain `-- params:` line is not a global one, and the other way round.
    assert.strictEqual(globalParamsOf(['-- params: a = 1']).values.size, 0)
    assert.strictEqual(paramsBlockAt(['-- global params: a = 1', 'SELECT 1'], 1), null)
}

// A statement runs with the global values, and its own block wins on a shared name.
{
    const globals = new Map([['chat_id', 'chat-42'], ['limit', 10]])
    const globalOnly = prepareParams('SELECT * FROM runs WHERE g_cid = :chat_id', null, globals)
    assert.strictEqual(globalOnly.sql, 'SELECT * FROM runs WHERE g_cid = ?')
    assert.deepStrictEqual(globalOnly.params, ['chat-42'])
    // A global value used by another statement is not an error for this one.
    const partial = prepareParams('SELECT :limit', null, globals)
    assert.deepStrictEqual(partial.params, [10])
    // The local block overrides a global name.
    const overridden = prepareParams('SELECT :chat_id, :limit', "chat_id = 'local'", globals)
    assert.deepStrictEqual(overridden.params, ['local', 10])
    assert.match(overridden.display, /'local', 10$/)
    // A local typo is still reported, because the local block must be used in full.
    assert.match(prepareParams('SELECT :chat_id', 'chat_id = 1, limt = 2', globals).error, /declares "limt"/)
    // Nothing declared anywhere names the placeholder.
    assert.match(prepareParams('SELECT :chat_id, :other', null, globals).error, /Missing a value for :other.*-- global params:/)
    // No placeholders and no local block: the globals are simply not needed here.
    assert.deepStrictEqual(prepareParams('SELECT 1', null, globals).params, [])
}

console.log('sql-params: all assertions passed')
