import { RESULT_ROW_LIMIT } from "./results-tabs"

export type MetadataQuery = (sql: string, params: string[]) => Promise<{ records?: Record<string, unknown>[] } | undefined>

export type TableListItem = { name: string, type: "table" | "view" }
export type ColumnInfo = { name: string, type: string, nullable: boolean, default: string | null, primaryKey: boolean, autoIncrement: boolean }
export type IndexInfo = { name: string, unique: boolean, columns: string[], /** `BTREE`, `HASH`, `FULLTEXT` or `SPATIAL`. */ kind: string }
export type SchemaDiagramForeignKey = {
    name: string
    sourceTable: string
    targetTable: string
    columns: { source: string, target: string }[]
}
export type SchemaDiagram = {
    tables: { name: string, columns: ColumnInfo[] }[]
    foreignKeys: SchemaDiagramForeignKey[]
}

export const escapeIdentifier = (ident: string) => {
    if (ident.includes("\x00")) { throw new Error("Invalid identifier") }
    return `\`${ident.replaceAll("`", "``")}\``
}

/** Lists the tables and views of the current database. */
export const getTableList = async (query: MetadataQuery): Promise<TableListItem[]> => {
    const tables: TableListItem[] = []
    await readMetadataPages(query, (limit, offset) =>
        "SELECT TABLE_NAME AS name, TABLE_TYPE AS type FROM information_schema.TABLES " +
        `WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME LIMIT ${limit} OFFSET ${offset}`,
        record => tables.push({ name: String(record.name), type: record.type === "VIEW" ? "view" : "table" }))
    return tables
}

const toColumnInfo = (record: Record<string, unknown>): ColumnInfo => ({
    name: String(record.name),
    type: String(record.type ?? ""),
    nullable: record.nullable === "YES",
    default: record.dflt_value === null || record.dflt_value === undefined ? null : String(record.dflt_value),
    primaryKey: record.column_key === "PRI",
    autoIncrement: String(record.extra ?? "").toLowerCase().includes("auto_increment"),
})

/** Reads the column definitions of one table. */
export const getColumns = async (table: string, query: MetadataQuery): Promise<ColumnInfo[]> => {
    const result = await query(
        "SELECT COLUMN_NAME AS name, COLUMN_TYPE AS type, IS_NULLABLE AS nullable, COLUMN_DEFAULT AS dflt_value, COLUMN_KEY AS column_key, EXTRA AS extra " +
        "FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION",
        [table])
    return (result?.records ?? []).map(toColumnInfo)
}

/**
 * Reads every metadata row one bounded page at a time. The client adds a cap to any SELECT that
 * has no LIMIT, so each page is requested explicitly. A full page is followed by one more request:
 * a result that is an exact multiple of the page size must not be cut short.
 */
const readMetadataPages = async (
    query: MetadataQuery,
    sql: (limit: number, offset: number) => string,
    visit: (record: Record<string, unknown>) => void,
): Promise<void> => {
    for (let offset = 0; ;) {
        const records = (await query(sql(RESULT_ROW_LIMIT, offset), []))?.records ?? []
        for (const record of records) { visit(record) }
        if (records.length < RESULT_ROW_LIMIT) { return }
        offset += RESULT_ROW_LIMIT
    }
}

/**
 * The read-only ERD source: the current database's base tables with their columns, plus the
 * declared foreign keys whose source and target are both base tables in that same database.
 * Reads are paged and grouped in memory, so a large schema does not need one query per table.
 */
export const getSchemaDiagram = async (query: MetadataQuery): Promise<SchemaDiagram> => {
    const tableNames: string[] = []
    const visibleTables = new Set<string>()
    await readMetadataPages(query, (limit, offset) =>
        "SELECT TABLE_NAME AS name FROM information_schema.TABLES " +
        "WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE' " +
        `ORDER BY TABLE_NAME LIMIT ${limit} OFFSET ${offset}`,
        record => {
            if (record.name === null || record.name === undefined) { return }
            const name = String(record.name)
            if (visibleTables.has(name)) { return }
            visibleTables.add(name)
            tableNames.push(name)
        })

    const columns = new Map<string, ColumnInfo[]>()
    await readMetadataPages(query, (limit, offset) =>
        "SELECT c.TABLE_NAME AS table_name, c.COLUMN_NAME AS name, c.COLUMN_TYPE AS type, c.IS_NULLABLE AS nullable, " +
        "c.COLUMN_DEFAULT AS dflt_value, c.COLUMN_KEY AS column_key, c.EXTRA AS extra " +
        "FROM information_schema.COLUMNS AS c " +
        "JOIN information_schema.TABLES AS t ON t.TABLE_SCHEMA = c.TABLE_SCHEMA AND t.TABLE_NAME = c.TABLE_NAME " +
        "AND t.TABLE_TYPE = 'BASE TABLE' " +
        "WHERE c.TABLE_SCHEMA = DATABASE() " +
        `ORDER BY c.TABLE_NAME, c.ORDINAL_POSITION LIMIT ${limit} OFFSET ${offset}`,
        record => {
            if (record.table_name === null || record.table_name === undefined) { return }
            const table = String(record.table_name)
            if (!visibleTables.has(table)) { return }
            const list = columns.get(table) ?? []
            list.push(toColumnInfo(record))
            columns.set(table, list)
        })

    type ForeignKeyColumn = { source: string, target: string, ordinal: number }
    const groups = new Map<string, {
        name: string
        sourceTable: string
        targetTable: string
        columns: ForeignKeyColumn[]
    }>()
    await readMetadataPages(query, (limit, offset) =>
        "SELECT k.TABLE_NAME AS source_table, k.CONSTRAINT_NAME AS name, k.COLUMN_NAME AS source_column, " +
        "k.REFERENCED_TABLE_NAME AS target_table, k.REFERENCED_COLUMN_NAME AS target_column, k.ORDINAL_POSITION AS ordinal " +
        "FROM information_schema.KEY_COLUMN_USAGE AS k " +
        "JOIN information_schema.TABLES AS st ON st.TABLE_SCHEMA = k.TABLE_SCHEMA AND st.TABLE_NAME = k.TABLE_NAME " +
        "AND st.TABLE_TYPE = 'BASE TABLE' " +
        "JOIN information_schema.TABLES AS tt ON tt.TABLE_SCHEMA = k.REFERENCED_TABLE_SCHEMA " +
        "AND tt.TABLE_NAME = k.REFERENCED_TABLE_NAME AND tt.TABLE_TYPE = 'BASE TABLE' " +
        "WHERE k.TABLE_SCHEMA = DATABASE() AND k.REFERENCED_TABLE_SCHEMA = DATABASE() " +
        "AND k.REFERENCED_TABLE_NAME IS NOT NULL AND k.REFERENCED_COLUMN_NAME IS NOT NULL " +
        `ORDER BY k.TABLE_NAME, k.CONSTRAINT_NAME, k.ORDINAL_POSITION LIMIT ${limit} OFFSET ${offset}`,
        record => {
            if (record.name === null || record.name === undefined ||
                record.source_table === null || record.source_table === undefined ||
                record.target_table === null || record.target_table === undefined ||
                record.source_column === null || record.source_column === undefined ||
                record.target_column === null || record.target_column === undefined) { return }
            const sourceTable = String(record.source_table)
            const targetTable = String(record.target_table)
            // A constraint can mention an object this connection cannot see. Do not draw a node or
            // an edge for it; the diagram only contains tables from the table list above.
            if (!visibleTables.has(sourceTable) || !visibleTables.has(targetTable)) { return }
            const name = String(record.name)
            const key = JSON.stringify([sourceTable, name])
            const group = groups.get(key)
            const ordinal = Number(record.ordinal)
            if (group === undefined) {
                groups.set(key, {
                    name,
                    sourceTable,
                    targetTable,
                    columns: [{ source: String(record.source_column), target: String(record.target_column),
                        ordinal: Number.isFinite(ordinal) ? ordinal : 0 }],
                })
                return
            }
            // MySQL identifies a foreign key by source table plus constraint name; keep the target
            // consistent if information_schema ever reports a conflicting row instead of merging it.
            if (group.targetTable !== targetTable) { return }
            group.columns.push({ source: String(record.source_column), target: String(record.target_column),
                ordinal: Number.isFinite(ordinal) ? ordinal : group.columns.length })
        })

    return {
        tables: tableNames.map(name => ({ name, columns: columns.get(name) ?? [] })),
        foreignKeys: [...groups.values()].map(group => ({
            name: group.name,
            sourceTable: group.sourceTable,
            targetTable: group.targetTable,
            columns: group.columns
                .sort((left, right) => left.ordinal - right.ordinal)
                .map(column => ({ source: column.source, target: column.target })),
        })),
    }
}

/**
 * Reads the indexes of one table, in index order. A prefix index keeps its length -- the column is
 * reported as `name(10)` -- so the list matches what `SHOW CREATE TABLE` shows for the same index.
 */
export const getIndexes = async (table: string, query: MetadataQuery): Promise<IndexInfo[]> => {
    const result = await query(
        "SELECT INDEX_NAME AS name, NON_UNIQUE AS non_unique, COLUMN_NAME AS column_name, SUB_PART AS sub_part, INDEX_TYPE AS index_type " +
        "FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? ORDER BY INDEX_NAME, SEQ_IN_INDEX",
        [table])
    const indexes = new Map<string, IndexInfo>()
    for (const record of result?.records ?? []) {
        const name = String(record.name)
        const index = indexes.get(name) ?? { name, unique: Number(record.non_unique) === 0, columns: [], kind: String(record.index_type ?? "BTREE") }
        const column = String(record.column_name ?? "(expression)")
        index.columns.push(record.sub_part === null || record.sub_part === undefined ? column : `${column}(${record.sub_part})`)
        indexes.set(name, index)
    }
    return [...indexes.values()]
}

/** Retrieves `SHOW CREATE TABLE`, which carries the column definitions and the indexes. */
export const getTableSchema = async (table: string, query: MetadataQuery): Promise<string | null> => {
    const result = await query(`SHOW CREATE TABLE ${escapeIdentifier(table)}`, [])
    const row = result?.records?.[0]
    const ddl = row?.["Create Table"] ?? row?.["Create View"]
    return typeof ddl === "string" ? ddl : null
}
