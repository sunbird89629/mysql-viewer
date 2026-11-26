/**
 * The bodies of the read-only snapshot documents.
 *
 * A document backed by `registerTextDocumentContentProvider` has no file: VS Code asks the
 * provider every time the editor is (re)created, including when the user restores a closed tab
 * with `Reopen Closed Editor`. Deleting the body when the tab closes turns that into a blank
 * editor, so the store keeps a bounded history instead and drops the oldest entry.
 */

export type SnapshotStore = {
    /** Stores a body, evicting the oldest entries so the store stays inside its two limits. */
    remember: (key: string, text: string) => void    /** Reads a body and marks it as the most recent one. */
    read: (key: string) => string
    forget: (key: string) => void
    readonly size: number
    readonly chars: number
}

export type SnapshotLimits = { entries?: number, chars?: number }

const DEFAULT_ENTRIES = 20
const DEFAULT_CHARS = 16_000_000

export const createSnapshotStore = (limits: SnapshotLimits = {}): SnapshotStore => {
    const maxEntries = limits.entries ?? DEFAULT_ENTRIES
    const maxChars = limits.chars ?? DEFAULT_CHARS
    // Insertion order is the eviction order, so a Map alone is enough.
    const bodies = new Map<string, string>()
    let chars = 0

    const forget = (key: string) => {
        const text = bodies.get(key)
        if (text === undefined) { return }
        bodies.delete(key)
        chars -= text.length
    }

    return {
        remember(key, text) {
            forget(key)
            bodies.set(key, text)
            chars += text.length
            // The body just stored always stays: dropping it would leave a blank editor behind.
            while ((bodies.size > maxEntries || chars > maxChars) && bodies.size > 1) {
                const oldest = bodies.keys().next()
                if (oldest.done === true) { break }
                forget(oldest.value)
            }
        },
        read(key) {
            const text = bodies.get(key)
            if (text === undefined) { return "" }
            // Reading moves the entry to the end: an open editor is the last thing to evict.
            bodies.delete(key)
            bodies.set(key, text)
            return text
        },
        forget,
        get size() { return bodies.size },
        get chars() { return chars },
    }
}
