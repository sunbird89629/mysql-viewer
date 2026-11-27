/**
 * The msgpack settings for every hop of the pipeline: extension host → webview → SQL editor results.
 *
 * The options are asymmetric (`useRecords` is false when packing and true when unpacking) and two of
 * them decide whether a 64-bit column keeps its precision, so they live in one place: a mismatch is
 * silent data loss, not an error.
 */

import { Packr, Unpackr } from "msgpackr"

export const packr = new Packr({ useRecords: false, preserveNumericTypes: true })

export const unpackr = new Unpackr({
    // A value beyond 2^53 must not be rounded, and an int64 must not become a JS number.
    largeBigIntToFloat: false,
    int64AsNumber: false,
    mapsAsObjects: true,
    useRecords: true,
    preserveNumericTypes: true,
})
