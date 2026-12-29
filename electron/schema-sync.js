// Additive SQLite schema repair used by the Electron main process.
//
// The packaged app does NOT ship the Prisma CLI (`prisma` is a devDependency and
// the standalone trace excludes it), so `prisma db push` is unavailable on
// client machines. That left every pre-existing user database frozen at the
// schema it was first created with - later tables/columns never appeared and
// the dashboard crashed with errors like:
//   "The column `termsAcceptedVersion` does not exist in the current database."
//
// Every release ships a current `prisma/dev.db` template, so use it as a schema
// oracle: create missing tables, add missing columns, and create missing
// indexes through Node's built-in SQLite driver. Additive only - it never drops
// or rewrites columns, so existing rows are preserved.
const fs = require('fs');
const path = require('path');

function findDatabaseTemplate(resourceRoot, fallbackRoot) {
  const candidates = [
    path.join(resourceRoot, 'backend', 'prisma', 'dev.db'),
    path.join(resourceRoot, 'standalone', 'prisma', 'dev.db'),
    path.join(resourceRoot, 'prisma', 'dev.db'),
    path.join(fallbackRoot || path.join(__dirname, '..'), 'prisma', 'dev.db'),
  ];
  return candidates.find((c) => {
    try { return fs.existsSync(c) && fs.statSync(c).size > 0; } catch { return false; }
  }) || null;
}

function quoteSqlIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

function defaultSqlForType(type) {
  const t = String(type || '').toUpperCase();
  if (t.includes('INT') || t.includes('REAL') || t.includes('NUM') || t.includes('DEC') || t.includes('BOOL')) return '0';
  if (t.includes('DATE') || t.includes('TIME')) return "'1970-01-01 00:00:00'";
  return "''";
}

function isNonConstantSqliteDefault(dflt) {
  if (dflt == null) return false;
  return /^\s*(CURRENT_TIMESTAMP|CURRENT_DATE|CURRENT_TIME)\s*$/i.test(String(dflt));
}

function syncSqliteFromTemplate(dbPath, templatePath) {
  let DatabaseSync;
  try {
    ({ DatabaseSync } = require('node:sqlite'));
  } catch (err) {
    console.warn('[Database] node:sqlite unavailable, cannot self-heal schema:', err.message);
    return null;
  }

  const db = new DatabaseSync(dbPath);
  const template = new DatabaseSync(templatePath, { readOnly: true });
  const createdTables = [];
  const addedColumns = [];
  const createdIndexes = [];
  try {
    const columnsOf = (conn, table) => conn.prepare(`PRAGMA table_info(${quoteSqlIdent(table)})`).all();
    const tables = template
      .prepare("SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
      .all();

    for (const table of tables) {
      const exists = db
        .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name = ?")
        .get(table.name);
      if (!exists) {
        db.exec(table.sql);
        createdTables.push(table.name);
        continue;
      }

      const liveColumns = new Set(columnsOf(db, table.name).map((c) => c.name));
      for (const column of columnsOf(template, table.name)) {
        if (liveColumns.has(column.name)) continue;
        let ddl = `ALTER TABLE ${quoteSqlIdent(table.name)} ADD COLUMN ${quoteSqlIdent(column.name)} ${column.type || 'TEXT'}`;
        if (column.dflt_value != null && !isNonConstantSqliteDefault(column.dflt_value)) {
          ddl += ` DEFAULT ${column.dflt_value}`;
        } else if (column.notnull) {
          ddl += ` NOT NULL DEFAULT ${defaultSqlForType(column.type)}`;
        }
        db.exec(ddl);
        if (isNonConstantSqliteDefault(column.dflt_value)) {
          try {
            db.exec(
              `UPDATE ${quoteSqlIdent(table.name)} SET ${quoteSqlIdent(column.name)} = ${column.dflt_value} WHERE ${quoteSqlIdent(column.name)} IS NULL OR ${quoteSqlIdent(column.name)} = '1970-01-01 00:00:00'`
            );
          } catch { /* best-effort backfill */ }
        }
        addedColumns.push(`${table.name}.${column.name}`);
      }
    }

    const indexes = template
      .prepare("SELECT name, sql FROM sqlite_master WHERE type='index' AND sql IS NOT NULL")
      .all();
    for (const index of indexes) {
      const exists = db
        .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='index' AND name = ?")
        .get(index.name);
      if (exists) continue;
      try {
        db.exec(index.sql);
        createdIndexes.push(index.name);
      } catch (err) {
        console.warn(`[Database] Could not create index ${index.name}:`, err.message);
      }
    }

    return { createdTables, addedColumns, createdIndexes };
  } finally {
    template.close();
    db.close();
  }
}

module.exports = {
  findDatabaseTemplate,
  syncSqliteFromTemplate,
  quoteSqlIdent,
  defaultSqlForType,
};
