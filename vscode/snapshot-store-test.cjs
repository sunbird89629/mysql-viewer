// Run with `npm test` in vscode/: bundles snapshot-store.ts and checks its two limits.
const assert = require('assert')
const { createSnapshotStore } = require('./.tmp/snapshot-store.cjs')

;(async () => {
    // A stored body comes back; an unknown key reads as an empty document.
    {
        const store = createSnapshotStore()
        store.remember("k1", "hello")
        assert.strictEqual(store.read("k1"), "hello")
        assert.strictEqual(store.read("missing"), "")
        assert.strictEqual(store.size, 1)
        assert.strictEqual(store.chars, 5)
    }

    // The oldest entry leaves first once the entry limit is reached.
    {
        const store = createSnapshotStore({ entries: 2 })
        store.remember("a", "1")
        store.remember("b", "22")
        store.remember("c", "333")
        assert.strictEqual(store.read("a"), "")
        assert.strictEqual(store.read("b"), "22")
        assert.strictEqual(store.read("c"), "333")
        assert.strictEqual(store.size, 2)
    }

    // Reading lifts an entry, so the next insert evicts the one that was not read.
    {
        const store = createSnapshotStore({ entries: 2 })
        store.remember("a", "1")
        store.remember("b", "2")
        assert.strictEqual(store.read("a"), "1")
        store.remember("c", "3")
        assert.strictEqual(store.read("a"), "1")
        assert.strictEqual(store.read("b"), "")
        assert.strictEqual(store.read("c"), "3")
    }

    // The character budget evicts too, and the counter follows every removal.
    {
        const store = createSnapshotStore({ entries: 10, chars: 10 })
        store.remember("a", "x".repeat(6))
        store.remember("b", "y".repeat(6))
        assert.strictEqual(store.read("a"), "")
        assert.strictEqual(store.chars, 6)
        store.remember("c", "z".repeat(6))
        assert.strictEqual(store.read("b"), "")
        assert.strictEqual(store.chars, 6)
        // A single body larger than the budget still survives on its own.
        store.remember("big", "w".repeat(50))
        assert.strictEqual(store.read("big").length, 50)
        assert.strictEqual(store.size, 1)
        assert.strictEqual(store.chars, 50)
    }

    // Storing the same key again replaces the body instead of counting it twice.
    {
        const store = createSnapshotStore()
        store.remember("k", "old")
        store.remember("k", "newer")
        assert.strictEqual(store.read("k"), "newer")
        assert.strictEqual(store.size, 1)
        assert.strictEqual(store.chars, 5)
    }

    // forget drops one entry and frees its characters.
    {
        const store = createSnapshotStore()
        store.remember("a", "12345")
        store.remember("b", "67")
        store.forget("a")
        store.forget("missing")
        assert.strictEqual(store.read("a"), "")
        assert.strictEqual(store.size, 1)
        assert.strictEqual(store.chars, 2)
    }

    console.log('snapshot-store: all assertions passed')
})().catch((err) => { console.error(err); process.exit(1) })
