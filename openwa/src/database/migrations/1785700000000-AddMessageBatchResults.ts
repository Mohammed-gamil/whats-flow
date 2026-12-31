import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Creates the append-only `message_batch_results` child table for bulk message outcomes.
 *
 * Replaces repeated full-column JSON rewrites of `message_batches.results` with O(N) delta inserts
 * while keeping `message_batches.results` nullable for backward compatibility with pre-migration
 * batches and rolling upgrades. Idempotent and cross-dialect (SQLite + PostgreSQL).
 */
export class AddMessageBatchResults1785700000000 implements MigrationInterface {
  name = 'AddMessageBatchResults1785700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (await queryRunner.hasTable('message_batch_results')) return;

    const isPostgres = queryRunner.dataSource.options.type === 'postgres';
    const idColumn = isPostgres
      ? `"id" varchar PRIMARY KEY NOT NULL DEFAULT gen_random_uuid()::varchar`
      : `"id" varchar PRIMARY KEY NOT NULL`;
    const sentAtType = isPostgres ? 'timestamp' : 'text';

    await queryRunner.query(
      `CREATE TABLE "message_batch_results" (` +
        `${idColumn}, "batch_id" varchar NOT NULL, "session_id" varchar NOT NULL, ` +
        `"item_index" integer NOT NULL, "chat_id" varchar NOT NULL, "status" varchar NOT NULL, ` +
        `"message_id" varchar, "error_code" varchar, "error_message" text, "sent_at" ${sentAtType})`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_message_batch_results_batch_id_item_index" ON "message_batch_results" ("batch_id", "item_index")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_message_batch_results_session_id" ON "message_batch_results" ("session_id")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_message_batch_results_session_id"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "UQ_message_batch_results_batch_id_item_index"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "message_batch_results"`);
  }
}
