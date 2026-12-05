import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks"
import type { SchemaDiagram, SchemaDiagramForeignKey } from "../shared/mysql-metadata"
import "./schema_diagram.css"

type DiagramTable = SchemaDiagram["tables"][number]
type DiagramColumn = DiagramTable["columns"][number]
type ForeignKeyMapping = SchemaDiagramForeignKey["columns"][number]

export type SchemaDiagramViewProps = {
    data: SchemaDiagram
    /** Undefined opens the overview; a table name opens that table and its one-hop neighbours. */
    focusTable?: string
    /** Transient table positions retained by the containing diagram panel across route refreshes. */
    positions: SchemaTablePositions
    onPositionsChange: (update: (previous: SchemaTablePositions) => SchemaTablePositions) => void
    onOpenSchema: (table: string) => void
    onRefresh: () => void
}

type Scope = "overview" | "focus"
type EdgeRecord = { id: string, fk: SchemaDiagramForeignKey }
type NodeLayout = { table: DiagramTable, x: number, y: number, width: number, height: number, detail: boolean, shown: DiagramColumn[], hidden: number, fkColumns: Set<string> }
type EdgeLayout = { record: EdgeRecord, d: string, label: string, labelX: number, labelY: number, labelWidth: number }
type Layout = { nodes: NodeLayout[], edges: EdgeLayout[], width: number, height: number, summary: boolean }
type TablePosition = { x: number, y: number }
type TablePositions = ReadonlyMap<string, TablePosition>
/** Undefined is the overview. A table name is that table's focus view. */
export type SchemaTablePositions = ReadonlyMap<string | undefined, TablePositions>

const NODE_WIDTH = 220
const HEADER_HEIGHT = 30
const COLUMN_HEIGHT = 19
const BODY_PADDING = 4
const LEVEL_GAP = 112
const GRID_GAP = 24
const LARGE_SCHEMA = 100
const DETAIL_COLUMNS = 18
const DETAIL_TABLES = 18
const ZOOM_MIN = 0.2
const ZOOM_MAX = 1.6
const POSITION_PADDING = 8
const DRAG_THRESHOLD = 5
const CLICK_SUPPRESS_MS = 320
const FIT_INSET = 12

const compareNames = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0
const clampZoom = (value: number) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, value))

/**
 * Scroll offset that frames a fitted graph. The scroll space is one viewport plus the scaled graph
 * and the canvas origin sits half a viewport into it, so a graph wide enough for the original
 * top-left inset keeps that framing. A smaller graph is centered instead: framing it at the scroll
 * bound would leave the background with only one pan direction.
 */
const fitOffset = (viewportSize: number, graphSize: number) => {
    const inset = viewportSize / 2 - FIT_INSET
    return inset > 0 && graphSize > inset ? inset : graphSize / 2
}

const edgeId = (fk: SchemaDiagramForeignKey) => JSON.stringify([fk.sourceTable, fk.name])
const mappingText = (mapping: ForeignKeyMapping) => `${mapping.source} → ${mapping.target}`

/** One line per foreign key, even when the key maps several column pairs. */
const edgeLabel = (fk: SchemaDiagramForeignKey) => {
    if (fk.columns.length === 0) { return `${fk.sourceTable} → ${fk.targetTable}` }
    const first = fk.columns[0]!
    return fk.columns.length === 1 ? mappingText(first) : `${mappingText(first)} +${fk.columns.length - 1}`
}

/** A compact arrow path between two rectangles, or a loop beside the node when a key references itself. */
const columnY = (node: NodeLayout, column: string | undefined) => {
    const index = node.shown.findIndex(item => item.name === column)
    return node.y + (index === -1 ? HEADER_HEIGHT / 2 : HEADER_HEIGHT + BODY_PADDING + (index + 0.5) * COLUMN_HEIGHT)
}

const edgePath = (source: NodeLayout, target: NodeLayout, mapping: ForeignKeyMapping | undefined, lane: number) => {
    const scy = columnY(source, mapping?.source), tcy = columnY(target, mapping?.target)
    if (source.table.name === target.table.name) {
        const x = source.x + source.width
        const reach = 58 + lane * 20
        const end = tcy === scy ? tcy - 8 : tcy
        const d = `M ${x} ${scy} C ${x + reach} ${scy + 12}, ${x + reach} ${end - 12}, ${x} ${end}`
        return { d, labelX: x + reach * 0.75, labelY: (scy + end) / 2, extraWidth: reach + 95 }
    }
    const dx = target.x - source.x, dy = tcy - scy
    let sx: number, sy: number, tx: number, ty: number, c1x: number, c1y: number, c2x: number, c2y: number
    const shift = lane === 0 ? 0 : Math.ceil(lane / 2) * (lane % 2 === 0 ? -24 : 24)
    let extraWidth = 0
    if (target.x >= source.x + source.width || source.x >= target.x + target.width) {
        const sign = dx < 0 ? -1 : 1
        sx = source.x + (sign > 0 ? source.width : 0); sy = scy
        tx = target.x + (sign > 0 ? 0 : target.width); ty = tcy
        const offset = Math.max(24, Math.abs(tx - sx) / 2)
        c1x = sx + sign * offset; c1y = sy + shift
        c2x = tx - sign * offset; c2y = ty + shift
    } else {
        sx = source.x + source.width; sy = scy
        tx = target.x + target.width; ty = tcy
        const offset = Math.min(104, Math.max(48, Math.abs(dy) * 0.4)) + lane * 20
        c1x = c2x = Math.max(sx, tx) + offset
        c1y = sy; c2y = ty
        extraWidth = c1x - sx + 95
    }
    return {
        d: `M ${sx} ${sy} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${tx} ${ty}`,
        labelX: (sx + 3 * c1x + 3 * c2x + tx) / 8,
        labelY: (sy + 3 * c1y + 3 * c2y + ty) / 8,
        extraWidth,
    }
}

/** Deterministic rank layout for readable small graphs, and a compact table grid for large schemas. */
const layoutTables = (tables: readonly DiagramTable[], records: readonly EdgeRecord[], selectedTable: string | undefined, focus: string | undefined, summary: boolean) => {
    const fkColumns = new Map<string, Set<string>>()
    for (const table of tables) { fkColumns.set(table.name, new Set()) }
    for (const { fk } of records) {
        for (const mapping of fk.columns) {
            fkColumns.get(fk.sourceTable)?.add(mapping.source)
            fkColumns.get(fk.targetTable)?.add(mapping.target)
        }
    }

    const detailFor = (name: string) => summary
        ? name === selectedTable
        : tables.length <= DETAIL_TABLES || name === focus || name === selectedTable
    const nodes = new Map<string, NodeLayout>()
    for (const table of tables) {
        const detail = detailFor(table.name)
        const shown = detail ? table.columns.slice(0, DETAIL_COLUMNS) : []
        const hidden = detail ? Math.max(0, table.columns.length - shown.length) : 0
        const height = HEADER_HEIGHT + (detail ? BODY_PADDING * 2 + shown.length * COLUMN_HEIGHT + (hidden > 0 ? COLUMN_HEIGHT : 0) : 0)
        nodes.set(table.name, { table, x: 0, y: 0, width: NODE_WIDTH, height, detail, shown, hidden, fkColumns: fkColumns.get(table.name) ?? new Set() })
    }

    if (summary) {
        const columns = Math.max(1, Math.min(6, Math.ceil(Math.sqrt(tables.length * 1.5))))
        const nextY = Array.from({ length: columns }, () => 24)
        tables.forEach((table, index) => {
            const node = nodes.get(table.name)!
            const column = index % columns
            node.x = 24 + column * (NODE_WIDTH + GRID_GAP)
            node.y = nextY[column]!
            nextY[column] = node.y + node.height + 16
        })
    } else {
        const names = tables.map((table) => table.name)
        const incoming = new Map(names.map((name) => [name, 0]))
        const outgoing = new Map<string, string[]>()
        for (const { fk } of records) {
            if (fk.sourceTable === fk.targetTable) { continue }
            incoming.set(fk.targetTable, (incoming.get(fk.targetTable) ?? 0) + 1)
            const targets = outgoing.get(fk.sourceTable) ?? []
            targets.push(fk.targetTable)
            outgoing.set(fk.sourceTable, targets)
        }
        const rank = new Map(names.map((name) => [name, 0]))
        const ready = names.filter((name) => (incoming.get(name) ?? 0) === 0).sort(compareNames)
        const done = new Set<string>()
        while (ready.length > 0) {
            const name = ready.shift()!
            done.add(name)
            for (const target of outgoing.get(name) ?? []) {
                rank.set(target, Math.max(rank.get(target) ?? 0, (rank.get(name) ?? 0) + 1))
                const remaining = (incoming.get(target) ?? 0) - 1
                incoming.set(target, remaining)
                if (remaining === 0) {
                    ready.push(target)
                    ready.sort(compareNames)
                }
            }
        }
        // A cycle has no zero-incoming node. Keep its members in a deterministic first level so
        // every table still renders; focus mode is the readable way to inspect those relations.
        const levels = new Map<number, string[]>()
        for (const name of names) {
            const level = done.has(name) ? rank.get(name) ?? 0 : 0
            const members = levels.get(level) ?? []
            members.push(name)
            levels.set(level, members)
        }
        const orderedLevels = [...levels.entries()].sort((a, b) => a[0] - b[0])
        orderedLevels.forEach(([, members], levelIndex) => {
            members.sort(compareNames)
            let y = 24
            for (const name of members) {
                const node = nodes.get(name)!
                node.x = 24 + levelIndex * (NODE_WIDTH + LEVEL_GAP)
                node.y = y
                y += node.height + 16
            }
        })
    }
    return nodes
}

const buildLayout = (automatic: ReadonlyMap<string, NodeLayout>, records: readonly EdgeRecord[], summary: boolean, moved: TablePositions | undefined, drag: { table: string, position: TablePosition } | undefined): Layout => {
    const nodes = new Map<string, NodeLayout>()
    let maxX = 0, maxY = 0
    for (const [name, original] of automatic) {
        const position = drag?.table === name ? drag.position : moved?.get(name)
        const node = position === undefined ? original : { ...original, ...position }
        nodes.set(name, node)
        maxX = Math.max(maxX, node.x + node.width)
        maxY = Math.max(maxY, node.y + node.height)
    }

    const edges: EdgeLayout[] = []
    const lanes = new Map<string, number>()
    for (const record of records) {
        const { fk } = record
        const source = nodes.get(fk.sourceTable), target = nodes.get(fk.targetTable)
        if (!source || !target) { continue }
        const pair = JSON.stringify([fk.sourceTable, fk.targetTable].sort(compareNames))
        const lane = lanes.get(pair) ?? 0
        lanes.set(pair, lane + 1)
        const path = edgePath(source, target, fk.columns[0], lane)
        const label = edgeLabel(fk)
        if (path.extraWidth > 0) { maxX = Math.max(maxX, source.x + source.width + path.extraWidth) }
        edges.push({ record, d: path.d, label, labelX: path.labelX, labelY: path.labelY, labelWidth: Math.min(240, Math.max(48, label.length * 6.2 + 14)) })
    }

    return {
        nodes: [...nodes.values()],
        edges,
        width: Math.max(660, maxX + 24),
        height: Math.max(360, maxY + 24),
        summary,
    }
}

const tagFor = (column: DiagramColumn, fkColumns: Set<string>) =>
    column.primaryKey ? "PK" : fkColumns.has(column.name) ? "FK" : ""

const oneLineMapping = (fk: SchemaDiagramForeignKey) => fk.columns.length === 0
    ? `${fk.sourceTable} → ${fk.targetTable}`
    : `${fk.columns[0]!.source} → ${fk.columns[0]!.target}` + (fk.columns.length > 1 ? ` +${fk.columns.length - 1}` : "")

/**
 * Read-only schema diagram. It renders only metadata: table and column names, field types, keys and
 * declared foreign-key mappings. Opening a schema and refreshing are delegated to the route wrapper.
 */
export const SchemaDiagramView = ({ data, focusTable, positions, onPositionsChange, onOpenSchema, onRefresh }: SchemaDiagramViewProps) => {
    const tableMap = useMemo(() => new Map(data.tables.map((table) => [table.name, table])), [data.tables])
    const sortedTables = useMemo(() => [...data.tables].sort((a, b) => compareNames(a.name, b.name)), [data.tables])
    const routeFocus = focusTable !== undefined && tableMap.has(focusTable) ? focusTable : undefined

    const [scope, setScope] = useState<Scope>(routeFocus ? "focus" : "overview")
    const [localFocus, setLocalFocus] = useState<string | undefined>(routeFocus)
    const [selectedTable, setSelectedTable] = useState<string | undefined>(routeFocus)
    const [selectedEdge, setSelectedEdge] = useState<string | undefined>(undefined)
    const [query, setQuery] = useState("")
    const [searchOpen, setSearchOpen] = useState(false)
    const [zoom, setZoom] = useState(1)
    const [panning, setPanning] = useState(false)
    const [tableDrag, setTableDrag] = useState<{ table: string, position: TablePosition }>()
    const viewportRef = useRef<HTMLDivElement>(null)
    const canvasRef = useRef<HTMLDivElement>(null)
    const panRef = useRef<{ pointerId: number, x: number, y: number, left: number, top: number } | null>(null)
    const nodeDragRef = useRef<{
        pointerId: number
        table: string
        focus: string | undefined
        start: TablePosition
        anchor: TablePosition
        position: TablePosition | undefined
    } | null>(null)
    const suppressClickUntilRef = useRef(0)
    const zoomRef = useRef(zoom)
    const [locateRequest, setLocateRequest] = useState<{ table: string }>()
    zoomRef.current = zoom

    useEffect(() => {
        if (focusTable === undefined) {
            setScope("overview")
            setLocalFocus(undefined)
            return
        }
        setLocalFocus(focusTable)
        setScope("focus")
        if (tableMap.has(focusTable)) { setSelectedTable(focusTable) }
        setSelectedEdge(undefined)
    }, [focusTable])

    useEffect(() => {
        if (selectedTable === undefined && selectedEdge === undefined && localFocus !== undefined && tableMap.has(localFocus)) {
            setSelectedTable(localFocus)
        }
    }, [localFocus, tableMap, selectedTable, selectedEdge])

    const focus = scope === "focus" && localFocus !== undefined && tableMap.has(localFocus) ? localFocus : undefined
    const effectiveScope: Scope = focus === undefined ? "overview" : "focus"
    const scopedPositions = positions.get(focus)

    const validEdges = useMemo<EdgeRecord[]>(() => data.foreignKeys.map(fk => ({
        id: edgeId(fk), fk,
    })).filter(({ fk }) => tableMap.has(fk.sourceTable) && tableMap.has(fk.targetTable)), [data.foreignKeys, tableMap])

    const visibleNames = useMemo(() => {
        if (focus === undefined) { return new Set(sortedTables.map((table) => table.name)) }
        const names = new Set([focus])
        for (const { fk } of validEdges) {
            if (fk.sourceTable === focus) { names.add(fk.targetTable) }
            if (fk.targetTable === focus) { names.add(fk.sourceTable) }
        }
        return names
    }, [focus, sortedTables, validEdges])

    const visibleTables = useMemo(() => sortedTables.filter((table) => visibleNames.has(table.name)), [sortedTables, visibleNames])
    const visibleEdges = useMemo(() => focus === undefined
        ? validEdges
        : validEdges.filter(({ fk }) => fk.sourceTable === focus || fk.targetTable === focus), [focus, validEdges])
    const largeSummary = effectiveScope === "overview" && visibleTables.length > LARGE_SCHEMA
    const automatic = useMemo(() => layoutTables(visibleTables, visibleEdges, selectedTable, focus, largeSummary), [visibleTables, visibleEdges, selectedTable, focus, largeSummary])
    const layout = useMemo(() => buildLayout(automatic, visibleEdges, largeSummary, scopedPositions, tableDrag), [automatic, visibleEdges, largeSummary, scopedPositions, tableDrag])

    const selectedTableInfo = selectedTable === undefined ? undefined : tableMap.get(selectedTable)
    const selectedEdgeRecord = selectedEdge === undefined ? undefined : validEdges.find(({ id }) => id === selectedEdge)

    const normalizedQuery = query.trim().toLowerCase()
    const matches = useMemo(() => {
        if (normalizedQuery === "") { return [] as { table: DiagramTable, columns: string[] }[] }
        const result: { table: DiagramTable, columns: string[] }[] = []
        for (const table of sortedTables) {
            const columnMatches = table.columns.filter((column) => column.name.toLowerCase().includes(normalizedQuery)).map((column) => column.name)
            if (table.name.toLowerCase().includes(normalizedQuery) || columnMatches.length > 0) {
                result.push({ table, columns: columnMatches.slice(0, 4) })
            }
        }
        return result
    }, [normalizedQuery, sortedTables])
    const matchNames = useMemo(() => new Set(matches.map(({ table }) => table.name)), [matches])
    const selectedNeighbours = useMemo(() => {
        if (selectedTable === undefined) { return undefined }
        const names = new Set([selectedTable])
        for (const { fk } of validEdges) {
            if (fk.sourceTable === selectedTable) { names.add(fk.targetTable) }
            if (fk.targetTable === selectedTable) { names.add(fk.sourceTable) }
        }
        return names
    }, [selectedTable, validEdges])

    const incidentEdges = useMemo(() => selectedTable === undefined ? [] : validEdges.filter(({ fk }) => fk.sourceTable === selectedTable || fk.targetTable === selectedTable), [selectedTable, validEdges])
    const selectedFkColumns = useMemo(() => selectedTableInfo === undefined ? new Set<string>() : fkColumnsFor(selectedTableInfo.name, validEdges), [selectedTableInfo, validEdges])
    const incidentCount = new Map<string, number>()
    for (const { fk } of validEdges) {
        incidentCount.set(fk.sourceTable, (incidentCount.get(fk.sourceTable) ?? 0) + 1)
        if (fk.targetTable !== fk.sourceTable) {
            incidentCount.set(fk.targetTable, (incidentCount.get(fk.targetTable) ?? 0) + 1)
        }
    }

    const fitView = () => {
        const viewport = viewportRef.current
        if (!viewport) { return }
        const next = clampZoom(Math.min((viewport.clientWidth - 24) / layout.width, (viewport.clientHeight - 24) / layout.height))
        setZoom(next)
        requestAnimationFrame(() => {
            viewport.scrollLeft = fitOffset(viewport.clientWidth, layout.width * next)
            viewport.scrollTop = fitOffset(viewport.clientHeight, layout.height * next)
        })
    }

    /** Zooms around the graph point under the cursor. Scroll offsets are graph coordinates: the
     * canvas origin is half a viewport into the scroll space, so remove that before scaling. */
    const zoomAround = (next: number, clientX?: number, clientY?: number) => {
        const viewport = viewportRef.current
        const value = clampZoom(next)
        if (!viewport) { setZoom(value); return }
        const rect = viewport.getBoundingClientRect()
        const anchorX = clientX === undefined ? viewport.clientWidth / 2 : clientX - rect.left
        const anchorY = clientY === undefined ? viewport.clientHeight / 2 : clientY - rect.top
        const contentX = (viewport.scrollLeft + anchorX - viewport.clientWidth / 2) / zoomRef.current
        const contentY = (viewport.scrollTop + anchorY - viewport.clientHeight / 2) / zoomRef.current
        setZoom(value)
        requestAnimationFrame(() => {
            viewport.scrollLeft = Math.max(0, viewport.clientWidth / 2 + contentX * value - anchorX)
            viewport.scrollTop = Math.max(0, viewport.clientHeight / 2 + contentY * value - anchorY)
        })
    }

    useLayoutEffect(() => {
        if (!locateRequest) { return }
        const node = layout.nodes.find(({ table }) => table.name === locateRequest.table)
        const viewport = viewportRef.current
        if (!node || !viewport) { setLocateRequest(undefined); return }
        // At these scroll offsets, the table center aligns with the viewport center.
        const frame = requestAnimationFrame(() => {
            viewport.scrollLeft = (node.x + node.width / 2) * zoomRef.current
            viewport.scrollTop = (node.y + node.height / 2) * zoomRef.current
            setLocateRequest(undefined)
        })
        return () => cancelAnimationFrame(frame)
    }, [layout, locateRequest])

    useLayoutEffect(() => {
        const viewport = viewportRef.current
        if (!viewport || data.tables.length === 0 || nodeDragRef.current?.position !== undefined) { return }
        // A pending search owns the camera: switching focus to show the located table must not
        // refit afterwards and move the table away from the viewport center.
        if (locateRequest) { return }
        const next = clampZoom(Math.min((viewport.clientWidth - 24) / layout.width, (viewport.clientHeight - 24) / layout.height))
        setZoom(next)
        const frame = requestAnimationFrame(() => {
            viewport.scrollLeft = fitOffset(viewport.clientWidth, layout.width * next)
            viewport.scrollTop = fitOffset(viewport.clientHeight, layout.height * next)
        })
        return () => cancelAnimationFrame(frame)
    }, [data, effectiveScope, focus])

    useEffect(() => {
        const viewport = viewportRef.current
        if (!viewport) { return }
        const onWheel = (event: WheelEvent) => {
            if (!event.ctrlKey && !event.metaKey) { return }
            event.preventDefault()
            zoomAround(zoomRef.current * (event.deltaY < 0 ? 1.1 : 0.9), event.clientX, event.clientY)
        }
        viewport.addEventListener("wheel", onWheel, { passive: false })
        return () => viewport.removeEventListener("wheel", onWheel)
    }, [data.tables.length])

    const selectTable = (name: string) => {
        setSelectedTable(name)
        setSelectedEdge(undefined)
    }
    const selectEdge = (id: string) => {
        setSelectedEdge(id)
        setSelectedTable(undefined)
    }
    const focusTableNow = (name: string) => {
        setLocalFocus(name)
        setScope("focus")
        setSelectedTable(name)
        setSelectedEdge(undefined)
    }
    const locate = (name: string) => {
        setSearchOpen(false)
        setLocateRequest({ table: name })
        if (effectiveScope === "focus" && !visibleNames.has(name)) {
            setLocalFocus(name)
            setScope("focus")
        }
        setSelectedTable(name)
        setSelectedEdge(undefined)
    }

    const resetLayout = () => {
        onPositionsChange(previous => {
            const next = new Map(previous)
            next.delete(focus)
            return next
        })
    }

    /** Converts a pointer position to graph coordinates. The canvas rect already includes the scroll
     * offset and the gutter, so dragging a node keeps its graph position across pan and zoom. */
    const canvasPoint = (event: PointerEvent) => {
        const rect = canvasRef.current!.getBoundingClientRect()
        return { x: (event.clientX - rect.left) / zoomRef.current, y: (event.clientY - rect.top) / zoomRef.current }
    }

    const startPointer = (event: PointerEvent) => {
        if (event.button !== 0 || nodeDragRef.current || panRef.current) { return }
        suppressClickUntilRef.current = 0
        const target = event.target as Element
        const header = target.closest(".sd-node-head")
        const table = header?.closest<HTMLElement>(".sd-node")?.dataset.table
        const node = layout.nodes.find(({ table: item }) => item.name === table)
        if (node !== undefined) {
            const point = canvasPoint(event)
            nodeDragRef.current = {
                pointerId: event.pointerId,
                table: node.table.name,
                focus,
                start: { x: event.clientX, y: event.clientY },
                anchor: { x: point.x - node.x, y: point.y - node.y },
                position: undefined,
            }
            return
        }
        if (target.closest(".sd-node, .sd-edge, button, input, a")) { return }
        const viewport = event.currentTarget as HTMLDivElement
        panRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, left: viewport.scrollLeft, top: viewport.scrollTop }
        viewport.setPointerCapture(event.pointerId)
        setPanning(true)
        event.preventDefault()
    }

    const movePointer = (event: PointerEvent) => {
        const viewport = event.currentTarget as HTMLDivElement
        const drag = nodeDragRef.current
        if (drag?.pointerId === event.pointerId) {
            if (drag.position === undefined) {
                if (Math.hypot(event.clientX - drag.start.x, event.clientY - drag.start.y) < DRAG_THRESHOLD) { return }
                viewport.setPointerCapture(event.pointerId)
            }
            event.preventDefault()
            const point = canvasPoint(event)
            const position = { x: Math.max(POSITION_PADDING, point.x - drag.anchor.x), y: Math.max(POSITION_PADDING, point.y - drag.anchor.y) }
            drag.position = position
            setTableDrag({ table: drag.table, position })
            return
        }
        const pan = panRef.current
        if (pan?.pointerId !== event.pointerId) { return }
        viewport.scrollLeft = pan.left - (event.clientX - pan.x)
        viewport.scrollTop = pan.top - (event.clientY - pan.y)
    }

    const endPointer = (event: PointerEvent) => {
        const drag = nodeDragRef.current
        if (drag?.pointerId === event.pointerId) {
            nodeDragRef.current = null
            const position = drag.position
            if (position !== undefined) {
                suppressClickUntilRef.current = performance.now() + CLICK_SUPPRESS_MS
                setTableDrag(undefined)
                if (event.type === "pointerup" && drag.focus === focus && tableMap.has(drag.table)) {
                    onPositionsChange(previous => {
                        const updated = new Map(previous.get(drag.focus))
                        updated.set(drag.table, position)
                        return new Map(previous).set(drag.focus, updated)
                    })
                }
            }
        } else if (panRef.current?.pointerId === event.pointerId) {
            panRef.current = null
            setPanning(false)
        } else { return }
        const viewport = event.currentTarget as HTMLDivElement
        if (viewport.hasPointerCapture(event.pointerId)) { viewport.releasePointerCapture(event.pointerId) }
    }

    const leaveViewport = (event: PointerEvent) => {
        const drag = nodeDragRef.current
        if (drag?.pointerId === event.pointerId && drag.position === undefined) { nodeDragRef.current = null }
    }

    const nodeClass = (node: NodeLayout) => {
        const classes = ["sd-node"]
        if (node.table.name === focus) { classes.push("is-focus") }
        if (node.table.name === selectedTable) { classes.push("is-selected") }
        if (node.table.name === tableDrag?.table) { classes.push("is-dragging") }
        if (normalizedQuery !== "") {
            if (matchNames.has(node.table.name)) { classes.push("is-match") } else { classes.push("is-dim") }
        } else if (selectedNeighbours !== undefined && node.table.name !== selectedTable && !selectedNeighbours.has(node.table.name)) {
            classes.push("is-dim")
        }
        return classes.join(" ")
    }

    const edgeClass = (record: EdgeRecord) => {
        const classes = ["sd-edge"]
        const selected = record.id === selectedEdge
        const highlighted = selectedTable !== undefined && (record.fk.sourceTable === selectedTable || record.fk.targetTable === selectedTable)
        if (selected) { classes.push("is-selected") } else if (highlighted) { classes.push("is-highlight") }
        if (selectedEdge !== undefined ? !selected : selectedTable !== undefined && !highlighted) { classes.push("is-dim") }
        if (normalizedQuery !== "") {
            const matched = matchNames.has(record.fk.sourceTable) || matchNames.has(record.fk.targetTable)
            if (!matched) { classes.push("is-dim") }
        }
        return classes.join(" ")
    }

    const searchStatus = normalizedQuery === ""
        ? ""
        : matches.length === 0
            ? `No tables match “${query.trim()}”`
            : `${matches.length} table${matches.length === 1 ? "" : "s"} match`
    const status = searchStatus !== ""
        ? searchStatus
        : effectiveScope === "focus"
            ? `Focused on ${focus} · ${visibleTables.length} of ${data.tables.length} tables · ${visibleEdges.length} declared FK${visibleEdges.length === 1 ? "" : "s"}`
            : `${data.tables.length} tables · ${validEdges.length} declared FK${validEdges.length === 1 ? "" : "s"}`
    const noForeignKeys = data.foreignKeys.length === 0
    const focusHasNoForeignKeys = focus !== undefined && visibleEdges.length === 0
    const scaledWidth = layout.width * zoom
    const scaledHeight = layout.height * zoom

    return <section class="schema-diagram" aria-label="Schema diagram" data-mode={effectiveScope} data-tables={data.tables.length} data-foreign-keys={data.foreignKeys.length} data-selected-table={selectedTable ?? ""} data-selected-edge={selectedEdge ?? ""} data-testid="schema-diagram">
        <header class="sd-header">
            <div class="sd-heading">
                <h2>Schema Diagram</h2>
                <span class="sd-sub">Read-only · declared foreign keys</span>
            </div>
            <button type="button" class="sd-button secondary" onClick={onRefresh} aria-label="Refresh schema diagram">
                <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M2 7a6 6 0 1 1 1.5 5M2 3v4h4" /></svg>
                Refresh
            </button>
        </header>

        {data.tables.length === 0
            ? <div class="sd-empty-state" role="status">
                <h3>No tables</h3>
                <p>This connection reported no base tables.</p>
                <button type="button" class="sd-button primary" onClick={onRefresh}>Refresh</button>
            </div>
            : <>
                <div class="sd-toolbar" role="toolbar" aria-label="Schema diagram tools">
                    <div class="sd-seg" role="group" aria-label="Diagram scope">
                        <button type="button" aria-pressed={effectiveScope === "overview"} onClick={() => setScope("overview")} title="Show every table in the schema">Overview</button>
                        <button type="button" aria-pressed={effectiveScope === "focus"} disabled={selectedTable === undefined && localFocus === undefined} onClick={() => { const name = selectedTable ?? localFocus; if (name !== undefined) { focusTableNow(name) } }} title="Show one table and its one-hop relationships">Focus</button>
                    </div>
                    <div class="sd-search">
                        <input
                            type="search"
                            value={query}
                            placeholder="Search tables or columns…"
                            aria-label="Search tables or columns"
                            aria-controls="sd-search-results"
                            aria-expanded={searchOpen && normalizedQuery !== ""}
                            onInput={(event) => { setQuery(event.currentTarget.value); setSearchOpen(true) }}
                            onFocus={() => setSearchOpen(true)}
                            onBlur={(event) => {
                                const next = event.relatedTarget as Node | null
                                if (next !== null && event.currentTarget.parentElement?.contains(next)) { return }
                                setSearchOpen(false)
                            }}
                            onKeyDown={(event) => {
                                if (event.key === "Escape") { setSearchOpen(false); (event.currentTarget as HTMLInputElement).blur(); return }
                                if (event.key === "Enter" && matches[0] !== undefined) { event.preventDefault(); locate(matches[0].table.name) }
                            }}
                            data-testid="schema-diagram-search"
                        />
                        {searchOpen && normalizedQuery !== "" && <ul class="sd-results" id="sd-search-results" aria-label="Search results">
                            {matches.length === 0
                                ? <li class="sd-results-empty">No matching tables</li>
                                : matches.slice(0, 10).map(({ table, columns }) => <li key={table.name}>
                                    <button type="button" class="sd-result" onClick={() => locate(table.name)}>
                                        <span class="sd-result-name">{table.name}</span>
                                        <span class="sd-result-meta">{columns.length > 0 ? `column ${columns.join(", ")}` : `${table.columns.length} columns`}</span>
                                    </button>
                                </li>)}
                            {matches.length > 10 && <li class="sd-results-empty">{matches.length - 10} more matches. Refine the search.</li>}
                        </ul>}
                    </div>
                    <span class="sd-status" role="status" aria-live="polite" data-testid="schema-diagram-status">{status}</span>
                    <span class="sd-spacer" />
                    <button type="button" class="sd-icon" aria-label="Zoom out" title="Zoom out" onClick={() => zoomAround(zoomRef.current / 1.15)}>−</button>
                    <span class="sd-zoom" aria-live="polite">{Math.round(zoom * 100)}%</span>
                    <button type="button" class="sd-icon" aria-label="Zoom in" title="Zoom in" onClick={() => zoomAround(zoomRef.current * 1.15)}>+</button>
                    <button type="button" class="sd-button secondary sd-fit" onClick={fitView} aria-label="Fit diagram to window">Fit</button>
                    <button type="button" class="sd-button secondary sd-reset" onClick={resetLayout} disabled={!scopedPositions?.size} title="Restore the automatic table positions in this view">Reset Layout</button>
                </div>

                {noForeignKeys && <p class="sd-note" role="status">No declared foreign keys. Tables are shown without connections.</p>}
                {!noForeignKeys && largeSummary && <p class="sd-note" role="status">Large schema: showing a searchable table summary. Select a table or use Focus to inspect its declared relationships.</p>}
                {!noForeignKeys && !largeSummary && focusHasNoForeignKeys && <p class="sd-note" role="status">No declared foreign keys for {focus}. Its table is shown without connections.</p>}

                <div class="sd-main">
                    <div
                        ref={viewportRef}
                        class={"sd-viewport" + (panning ? " is-panning" : "") + (tableDrag !== undefined ? " is-dragging-table" : "")}
                        role="region"
                        aria-label="Schema diagram canvas"
                        tabIndex={0}
                        onPointerDown={startPointer}
                        onPointerMove={movePointer}
                        onPointerUp={endPointer}
                        onPointerCancel={endPointer}
                        onPointerLeave={leaveViewport}
                        onLostPointerCapture={endPointer}
                    >
                        {/* One viewport plus the scaled graph gives a half-viewport gutter beside the graph, and
                            the canvas origin sits at the gutter so scroll offsets stay graph coordinates. */}
                        <div class="sd-space" style={{ width: `calc(100% + ${scaledWidth}px)`, height: `calc(100% + ${scaledHeight}px)` }}>
                            <div ref={canvasRef} class="sd-canvas" style={{ width: `${layout.width}px`, height: `${layout.height}px`, left: `calc(50% - ${scaledWidth / 2}px)`, top: `calc(50% - ${scaledHeight / 2}px)`, transform: `scale(${zoom})` }}>
                                {layout.edges.length > 0 && <svg class="sd-edges" width={layout.width} height={layout.height} viewBox={`0 0 ${layout.width} ${layout.height}`} aria-label="Declared foreign key connections">
                                    <defs>
                                        <marker id="sd-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path class="sd-arrow-head" d="M0 0 L8 4 L0 8 z" /></marker>
                                        <marker id="sd-arrow-active" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path class="sd-arrow-head active" d="M0 0 L8 4 L0 8 z" /></marker>
                                    </defs>
                                    {layout.edges.map(({ record, d, label, labelX, labelY, labelWidth }) => {
                                        const selected = record.id === selectedEdge
                                        const highlighted = selectedTable !== undefined && (record.fk.sourceTable === selectedTable || record.fk.targetTable === selectedTable)
                                        const marker = selected || highlighted ? "url(#sd-arrow-active)" : "url(#sd-arrow)"
                                        const full = record.fk.columns.length === 0
                                            ? `${record.fk.sourceTable} → ${record.fk.targetTable}`
                                            : record.fk.columns.map((mapping) => `${record.fk.sourceTable}.${mapping.source} → ${record.fk.targetTable}.${mapping.target}`).join(", ")
                                        return <g
                                            key={record.id}
                                            class={edgeClass(record)}
                                            data-edge-id={record.id}
                                            data-edge-name={record.fk.name}
                                            data-source={record.fk.sourceTable}
                                            data-target={record.fk.targetTable}
                                            role="button"
                                            {...{ tabindex: 0 }}
                                            aria-label={`Foreign key ${full}`}
                                            onClick={() => selectEdge(record.id)}
                                            onKeyDown={(event) => {
                                                if (event.key === "Enter" || event.key === " ") { event.preventDefault(); selectEdge(record.id) }
                                            }}
                                        >
                                            <title>{`${full} (declared foreign key${record.fk.name ? ` ${record.fk.name}` : ""})`}</title>
                                            <path class="sd-edge-hit" d={d} />
                                            <path class="sd-edge-line" d={d} marker-end={marker} vector-effect="non-scaling-stroke" />
                                            <g class="sd-edge-label">
                                                <rect class="sd-edge-label-bg" x={labelX - labelWidth / 2} y={labelY - 9} width={labelWidth} height={18} />
                                                <text class="sd-edge-text" x={labelX} y={labelY + 3.5} text-anchor="middle">{label}</text>
                                            </g>
                                        </g>
                                    })}
                                </svg>}
                                <div class="sd-nodes">
                                    {layout.nodes.map((node) => <button
                                        key={node.table.name}
                                        type="button"
                                        class={nodeClass(node)}
                                        style={{ left: `${node.x}px`, top: `${node.y}px`, width: `${node.width}px`, height: `${node.height}px` }}
                                        data-table={node.table.name}
                                        aria-pressed={selectedTable === node.table.name}
                                        aria-label={`Table ${node.table.name}, ${node.table.columns.length} columns, ${incidentCount.get(node.table.name) ?? 0} declared foreign keys`}
                                        title={`${node.table.name} · ${node.table.columns.length} columns${node.table.name === focus ? " · focus" : ""}`}
                                        onClick={(event) => {
                                            if (event.detail !== 0 && performance.now() < suppressClickUntilRef.current) { return }
                                            selectTable(node.table.name)
                                        }}
                                        onDblClick={() => {
                                            if (performance.now() < suppressClickUntilRef.current) { return }
                                            focusTableNow(node.table.name)
                                        }}
                                    >
                                        <span class="sd-node-head">
                                            <span class="sd-node-name">{node.table.name}</span>
                                            {node.table.name === focus && <span class="sd-focus-tag">Focus</span>}
                                            <span class="sd-node-count">{node.table.columns.length} cols</span>
                                        </span>
                                        {node.detail && <span class="sd-node-cols">
                                            {node.shown.map((column) => <span class="sd-node-col" key={column.name} title={`${column.name} ${column.type}${column.primaryKey ? " · primary key" : ""}`}>
                                                <span class={"sd-glyph " + (column.primaryKey ? "pk" : node.fkColumns.has(column.name) ? "fk" : "")}>{tagFor(column, node.fkColumns)}</span>
                                                <span class="sd-node-col-name">{column.name}</span>
                                                <span class="sd-node-col-type">{column.type}</span>
                                            </span>)}
                                            {node.hidden > 0 && <span class="sd-node-more">+{node.hidden} more column{node.hidden === 1 ? "" : "s"}</span>}
                                        </span>}
                                    </button>)}
                                </div>
                            </div>
                        </div>
                    </div>

                    <aside class="sd-inspector" aria-label="Schema diagram inspector" data-inspector-kind={selectedEdgeRecord ? "edge" : selectedTableInfo ? "table" : "none"} data-testid="schema-diagram-inspector">
                        <div class="sd-inspector-head">Inspector <span class="sd-kind">{selectedEdgeRecord ? "FK" : selectedTableInfo ? "Table" : "—"}</span></div>
                        {selectedEdgeRecord
                            ? <div class="sd-inspector-body">
                                <h3 class="sd-inspector-title">{selectedEdgeRecord.fk.sourceTable}.{selectedEdgeRecord.fk.columns[0]?.source ?? "?"} → {selectedEdgeRecord.fk.targetTable}.{selectedEdgeRecord.fk.columns[0]?.target ?? "?"}</h3>
                                <p class="sd-inspector-sub">Declared foreign key{selectedEdgeRecord.fk.name ? ` · ${selectedEdgeRecord.fk.name}` : ""} · {selectedEdgeRecord.fk.columns.length} column mapping{selectedEdgeRecord.fk.columns.length === 1 ? "" : "s"}</p>
                                <section class="sd-section">
                                    <h4>Column mapping <span class="sd-count">{selectedEdgeRecord.fk.columns.length}</span></h4>
                                    <div class="sd-table-scroll">
                                        <table class="sd-table" aria-label="Foreign key column mapping">
                                            <thead><tr><th scope="col">Source table</th><th scope="col">Source column</th><th scope="col">Target table</th><th scope="col">Target column</th></tr></thead>
                                            <tbody>{selectedEdgeRecord.fk.columns.length === 0
                                                ? <tr><td colSpan={4}>No column mappings declared.</td></tr>
                                                : selectedEdgeRecord.fk.columns.map((mapping, index) => <tr key={`${mapping.source}-${mapping.target}-${index}`}>
                                                    <td class="sd-ident">{selectedEdgeRecord.fk.sourceTable}</td>
                                                    <td class="sd-ident">{mapping.source}</td>
                                                    <td class="sd-ident">{selectedEdgeRecord.fk.targetTable}</td>
                                                    <td class="sd-ident">{mapping.target}</td>
                                                </tr>)}</tbody>
                                        </table>
                                    </div>
                                </section>
                                <div class="sd-actions">
                                    <button type="button" class="sd-button primary" onClick={() => onOpenSchema(selectedEdgeRecord.fk.sourceTable)}>Open source schema</button>
                                    <button type="button" class="sd-button secondary" onClick={() => selectTable(selectedEdgeRecord.fk.sourceTable)}>Select source</button>
                                    <button type="button" class="sd-button secondary" onClick={() => selectTable(selectedEdgeRecord.fk.targetTable)}>Select target</button>
                                </div>
                            </div>
                            : selectedTableInfo
                                ? <div class="sd-inspector-body">
                                    <h3 class="sd-inspector-title">{selectedTableInfo.name}</h3>
                                    <p class="sd-inspector-sub">{selectedTableInfo.columns.length} column{selectedTableInfo.columns.length === 1 ? "" : "s"} · {incidentEdges.length} declared foreign key{incidentEdges.length === 1 ? "" : "s"} · {selectedTableInfo.columns.filter((column) => column.primaryKey).length} primary key field{selectedTableInfo.columns.filter((column) => column.primaryKey).length === 1 ? "" : "s"}</p>
                                    <div class="sd-actions">
                                        <button type="button" class="sd-button primary" onClick={() => onOpenSchema(selectedTableInfo.name)} data-testid="schema-diagram-open-schema">Open Schema</button>
                                        <button type="button" class="sd-button secondary" onClick={() => focusTableNow(selectedTableInfo.name)} disabled={focus === selectedTableInfo.name}>Focus table</button>
                                    </div>
                                    <section class="sd-section">
                                        <h4>Columns <span class="sd-count">{selectedTableInfo.columns.length}</span></h4>
                                        <div class="sd-table-scroll">
                                            <table class="sd-table sd-columns" aria-label={`Columns of ${selectedTableInfo.name}`}>
                                                <thead><tr><th scope="col">#</th><th scope="col">Name</th><th scope="col">Type</th><th scope="col">Null</th><th scope="col">Default</th><th scope="col">Key</th></tr></thead>
                                                <tbody>{selectedTableInfo.columns.map((column, index) => {
                                                    const key = [column.primaryKey ? "PK" : "", selectedFkColumns.has(column.name) ? "FK" : "", column.autoIncrement ? "auto" : ""].filter(Boolean).join(" ")
                                                    return <tr key={column.name}>
                                                        <td>{index + 1}</td>
                                                        <td class="sd-ident" title={column.name}>{column.name}</td>
                                                        <td class="sd-type">{column.type}</td>
                                                        <td>{column.nullable ? "YES" : "NO"}</td>
                                                        <td class="sd-default" title={column.default ?? "NULL"}>{column.default === null ? "NULL" : column.default}</td>
                                                        <td>{key || "—"}</td>
                                                    </tr>
                                                })}</tbody>
                                            </table>
                                        </div>
                                    </section>
                                    <section class="sd-section">
                                        <h4>Declared foreign keys <span class="sd-count">{incidentEdges.length}</span></h4>
                                        {incidentEdges.length === 0
                                            ? <p class="sd-empty">No declared foreign keys for this table.</p>
                                            : <div class="sd-fk-list">{incidentEdges.map((record) => {
                                                const outgoing = record.fk.sourceTable === selectedTableInfo.name
                                                return <button
                                                    type="button"
                                                    key={record.id}
                                                    class="sd-fk-row"
                                                    aria-current={selectedEdge === record.id ? "true" : undefined}
                                                    data-edge-id={record.id}
                                                    onClick={() => selectEdge(record.id)}
                                                >
                                                    <span class="sd-dir">{outgoing ? "out" : "in"}</span>
                                                    <span class="sd-fk-map">{oneLineMapping(record.fk)}</span>
                                                    <span class="sd-fk-other">{outgoing ? record.fk.targetTable : record.fk.sourceTable}</span>
                                                </button>
                                            })}</div>}
                                    </section>
                                </div>
                                : <div class="sd-inspector-body"><p class="sd-empty">Select a table or a declared foreign key to inspect its columns and column mappings.</p></div>}
                    </aside>
                </div>

                <footer class="sd-statusbar">
                    <span>{effectiveScope === "focus" ? `Focus · ${focus}` : "Overview"}</span>
                    <span>{visibleTables.length} of {data.tables.length} tables</span>
                    <span>{largeSummary ? "Compact table nodes · all connections shown" : `${layout.edges.length} of ${visibleEdges.length} connections shown`}</span>
                    <span class="sd-legend"><i class="sd-legend-pk" />PK <i class="sd-legend-fk" />FK/declared</span>
                    <span class="sd-statusbar-end">Read-only · no row data</span>
                </footer>
            </>}
    </section>
}

/** The source and target columns of every edge that touches a table; used by the inspector key column. */
const fkColumnsFor = (table: string, records: readonly EdgeRecord[]) => {
    const columns = new Set<string>()
    for (const { fk } of records) {
        if (fk.sourceTable === table) { for (const mapping of fk.columns) { columns.add(mapping.source) } }
        if (fk.targetTable === table) { for (const mapping of fk.columns) { columns.add(mapping.target) } }
    }
    return columns
}
