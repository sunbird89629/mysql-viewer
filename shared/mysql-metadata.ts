export type MetadataQuery = (sql: string, params: string[]) => Promise<{ records?: Record<string, unknown>[] } | undefined>

export type TableListItem = { name: string, type: "table" | "view" }
export type ColumnInfo = { name: string, type: string, nullable: boolean, default: string | null, primaryKey: boolean, autoIncrement: boolean }
export type IndexInfo = { name: string, unique: boolean, columns: string[], /** `BTREE`, `HASH`, `FULLTEXT` or `SPATIAL`. */ kind: string }

export const escapeIdentifier = (ident: string) => {
    if (ident.includes("\x00")) { throw new Error("Invalid identifier") }
    return `\`${ident.replaceAll("`", "``")}\``
}

/** Lists the tables and views of the current database. */
export const getTableList = async (query: MetadataQuery): Promise<TableListItem[]> => {
    const result = await query(
        "SELECT TABLE_NAME AS name, TABLE_TYPE AS type FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME",
        [])
    return (result?.records ?? []).map((record) => ({ name: String(record.name), type: record.type === "VIEW" ? "view" : "table" }))
}

/** Reads the column definitions of one table. */
export const getColumns = async (table: string, query: MetadataQuery): Promise<ColumnInfo[]> => {
    const result = await query(
        "SELECT COLUMN_NAME AS name, COLUMN_TYPE AS type, IS_NULLABLE AS nullable, COLUMN_DEFAULT AS dflt_value, COLUMN_KEY AS column_key, EXTRA AS extra " +
        "FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION",
        [table])
    return (result?.records ?? []).map((record) => ({
        name: String(record.name),
        type: String(record.type ?? ""),
        nullable: record.nullable === "YES",
        default: record.dflt_value === null || record.dflt_value === undefined ? null : String(record.dflt_value),
        primaryKey: record.column_key === "PRI",
        autoIncrement: String(record.extra ?? "").toLowerCase().includes("auto_increment"),
    }))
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
