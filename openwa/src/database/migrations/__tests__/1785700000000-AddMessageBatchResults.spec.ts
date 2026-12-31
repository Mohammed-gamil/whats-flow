import { DataSource, QueryRunner } from 'typeorm';
import { AddMessageBatchResults1785700000000 } from '../1785700000000-AddMessageBatchResults';

describe('AddMessageBatchResults migration', () => {
  let ds: DataSource;

  beforeEach(async () => {
    ds = new DataSource({ type: 'better-sqlite3', database: ':memory:' });
    await ds.initialize();
  });

  afterEach(async () => {
    await ds.destroy();
  });

  const tableExists = async (): Promise<boolean> => {
    const rows = await ds.query<{ name: string }[]>(
      `SELECT name FROM sqlite_master WHERE type='table' AND name='message_batch_results'`,
    );
    return rows.length > 0;
  };

  const indexNames = async (): Promise<string[]> => {
    const rows = await ds.query<{ name: string }[]>(
      `SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='message_batch_results'`,
    );
    return rows.map(r => r.name);
  };

  it('creates table + indexes on SQLite, enforces (batch_id, item_index) uniqueness, is idempotent, and down() drops cleanly', async () => {
    const runner = ds.createQueryRunner();
    const migration = new AddMessageBatchResults1785700000000();

    await migration.up(runner);
    expect(await tableExists()).toBe(true);

    const indexes = await indexNames();
    expect(indexes).toContain('UQ_message_batch_results_batch_id_item_index');
    expect(indexes).toContain('IDX_message_batch_results_session_id');

    // Insert a sent row and a failed row to verify column shape and nullables.
    await ds.query(
      `INSERT INTO "message_batch_results" ` +
        `("id","batch_id","session_id","item_index","chat_id","status","message_id","sent_at") ` +
        `VALUES ('r1','b1','s1',0,'c0@c.us','sent','wa1','2026-01-01T00:00:00.000Z')`,
    );
    await ds.query(
      `INSERT INTO "message_batch_results" ` +
        `("id","batch_id","session_id","item_index","chat_id","status","error_code","error_message") ` +
        `VALUES ('r2','b1','s1',1,'c1@c.us','failed','SEND_FAILED','boom')`,
    );

    // Unique index on (batch_id, item_index) rejects duplicate index within the same batch.
    await expect(
      ds.query(
        `INSERT INTO "message_batch_results" ` +
          `("id","batch_id","session_id","item_index","chat_id","status") ` +
          `VALUES ('r3','b1','s1',0,'c0@c.us','sent')`,
      ),
    ).rejects.toThrow(/UNIQUE/i);

    // Re-running up() is a no-op via hasTable guard.
    await expect(migration.up(runner)).resolves.toBeUndefined();

    // down() drops indexes and table cleanly.
    await migration.down(runner);
    expect(await tableExists()).toBe(false);
  });

  it('down() does not throw when table/indexes were never created', async () => {
    const runner = ds.createQueryRunner();
    await expect(new AddMessageBatchResults1785700000000().down(runner)).resolves.toBeUndefined();
  });

  it('emits PostgreSQL-compatible DDL with UUID default and timestamp column in up() and IF EXISTS drops in down()', async () => {
    const queries: string[] = [];
    const pgRunner = {
      dataSource: { options: { type: 'postgres' } },
      hasTable: jest.fn().mockResolvedValue(false),
      query: jest.fn((sql: string) => {
        queries.push(sql);
        return Promise.resolve();
      }),
    } as unknown as QueryRunner;

    const migration = new AddMessageBatchResults1785700000000();
    await migration.up(pgRunner);

    expect(queries).toHaveLength(3);
    expect(queries[0]).toContain('CREATE TABLE "message_batch_results"');
    expect(queries[0]).toContain('DEFAULT gen_random_uuid()::varchar');
    expect(queries[0]).toContain('"sent_at" timestamp');
    expect(queries[1]).toContain(
      'CREATE UNIQUE INDEX "UQ_message_batch_results_batch_id_item_index" ON "message_batch_results" ("batch_id", "item_index")',
    );
    expect(queries[2]).toContain(
      'CREATE INDEX "IDX_message_batch_results_session_id" ON "message_batch_results" ("session_id")',
    );

    queries.length = 0;
    await migration.down(pgRunner);
    expect(queries).toEqual([
      'DROP INDEX IF EXISTS "IDX_message_batch_results_session_id"',
      'DROP INDEX IF EXISTS "UQ_message_batch_results_batch_id_item_index"',
      'DROP TABLE IF EXISTS "message_batch_results"',
    ]);
  });
});
