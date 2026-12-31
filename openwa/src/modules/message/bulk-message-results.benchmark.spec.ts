import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { performance } from 'perf_hooks';
import { Logger } from '@nestjs/common';
import { DataSource, Not } from 'typeorm';
import { BulkMessageService } from './bulk-message.service';
import { MessageBatch, BatchStatus, BatchMessageStatus, BatchMessageResult } from './entities/message-batch.entity';
import { MessageBatchResult } from './entities/message-batch-result.entity';
import { EngineRegistry } from '../../engine/engine-registry.service';
import type { IWhatsAppEngine } from '../../engine/interfaces/whatsapp-engine.interface';
import { MessageService } from './message.service';
import { HookManager } from '../../core/hooks';

interface BenchmarkMetrics {
  entriesWritten: number;
  dbWriteMs: number;
  walBytes: number;
}

/**
 * Integration benchmark on real `better-sqlite3` (WAL mode) comparing:
 *  - Baseline: quadratic full-array `message_batches.results` JSON rewrites every 10 messages + finalization.
 *  - Patched: `BulkMessageService` appending delta rows into `message_batch_results` once per item.
 */
describe('BulkMessageService better-sqlite3 benchmark (baseline vs append-only message_batch_results)', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  const createSqliteDb = async (): Promise<{ ds: DataSource; dbPath: string }> => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openwa-bulk-bench-'));
    tempDirs.push(dir);
    const dbPath = path.join(dir, 'bench.sqlite');
    const ds = new DataSource({
      type: 'better-sqlite3',
      database: dbPath,
      entities: [MessageBatch, MessageBatchResult],
      synchronize: true,
    });
    await ds.initialize();
    // Enable WAL and disable auto-checkpoint so the WAL file size reflects total write volume.
    await ds.query('PRAGMA journal_mode = WAL');
    await ds.query('PRAGMA wal_autocheckpoint = 0');
    return { ds, dbPath };
  };

  const walSizeBytes = (dbPath: string): number => {
    const walPath = `${dbPath}-wal`;
    return fs.existsSync(walPath) ? fs.statSync(walPath).size : 0;
  };

  const seedBatch = async (ds: DataSource, count: number, batchId: string): Promise<MessageBatch> => {
    const repo = ds.getRepository(MessageBatch);
    return repo.save(
      repo.create({
        batchId,
        sessionId: 's-bench',
        status: BatchStatus.PENDING,
        messages: Array.from({ length: count }, (_, i) => ({
          chatId: `55119999${String(i).padStart(4, '0')}@c.us`,
          type: 'text',
          content: { text: `Campaign message #${i}` },
        })),
        options: { delayBetweenMessages: 0, randomizeDelay: false, stopOnError: false },
        progress: { total: count, sent: 0, failed: 0, pending: count, cancelled: 0 },
        results: [],
        currentIndex: 0,
      }),
    );
  };

  /** Reproduces the pre-patch checkpoint + finalization write pattern on `message_batches.results`. */
  const runBaseline = async (count: number): Promise<BenchmarkMetrics> => {
    const { ds, dbPath } = await createSqliteDb();
    try {
      const batchRepo = ds.getRepository(MessageBatch);
      const batch = await seedBatch(ds, count, `baseline_${count}`);
      const walBefore = walSizeBytes(dbPath);
      let dbWriteMs = 0;

      const tStart = performance.now();
      await batchRepo.update(
        { id: batch.id, status: Not(BatchStatus.CANCELLED) },
        { status: BatchStatus.PROCESSING, startedAt: new Date() },
      );
      dbWriteMs += performance.now() - tStart;

      const results: BatchMessageResult[] = [];
      let entriesWritten = 0;

      for (let i = 0; i < count; i++) {
        results.push({
          chatId: batch.messages[i].chatId,
          status: BatchMessageStatus.SENT,
          messageId: `wa_${i}`,
          sentAt: new Date(),
        });
        batch.progress.sent++;
        batch.progress.pending--;
        batch.currentIndex = i + 1;

        if (i % 10 === 0 || i === count - 1) {
          entriesWritten += results.length;
          const t0 = performance.now();
          await batchRepo.update(
            { id: batch.id, status: Not(BatchStatus.CANCELLED) },
            { progress: batch.progress, results, currentIndex: batch.currentIndex },
          );
          dbWriteMs += performance.now() - t0;
        }
      }

      // Finalization rewrote the full `results` array a second time.
      entriesWritten += results.length;
      const tFinal = performance.now();
      await batchRepo.update(
        { id: batch.id, status: Not(BatchStatus.CANCELLED) },
        {
          status: BatchStatus.COMPLETED,
          progress: batch.progress,
          results,
          currentIndex: batch.currentIndex,
          completedAt: new Date(),
          messages: batch.messages,
        },
      );
      dbWriteMs += performance.now() - tFinal;

      const walBytes = walSizeBytes(dbPath) - walBefore;
      return { entriesWritten, dbWriteMs, walBytes };
    } finally {
      await ds.destroy();
    }
  };

  /** Runs the patched `BulkMessageService` against a real SQLite DB. */
  const runPatched = async (count: number): Promise<BenchmarkMetrics> => {
    const { ds, dbPath } = await createSqliteDb();
    try {
      const batchRepo = ds.getRepository(MessageBatch);
      const resultRepo = ds.getRepository(MessageBatchResult);
      let dbWriteMs = 0;
      const origUpdate = batchRepo.update.bind(batchRepo);
      const origInsert = resultRepo.insert.bind(resultRepo);
      batchRepo.update = async (...args: Parameters<typeof batchRepo.update>) => {
        const t0 = performance.now();
        try {
          return await origUpdate(...args);
        } finally {
          dbWriteMs += performance.now() - t0;
        }
      };
      resultRepo.insert = async (...args: Parameters<typeof resultRepo.insert>) => {
        const t0 = performance.now();
        try {
          return await origInsert(...args);
        } finally {
          dbWriteMs += performance.now() - t0;
        }
      };

      const engines = new EngineRegistry();
      let seq = 0;
      const engine = {
        sendTextMessage: jest.fn(() => Promise.resolve({ id: `wa_${seq++}`, timestamp: 1700000000 })),
      } as unknown as IWhatsAppEngine;
      engines.set('s-bench', engine);
      const messageService = {
        saveOutgoingMessage: jest.fn().mockResolvedValue(undefined),
      } as unknown as MessageService;
      const hookManager = {
        execute: jest.fn((_e: string, data: unknown) => Promise.resolve({ continue: true, data })),
      } as unknown as HookManager;

      const service = new BulkMessageService(batchRepo, resultRepo, engines, messageService, hookManager);
      const batch = await seedBatch(ds, count, `patched_${count}`);
      const walBefore = walSizeBytes(dbPath);

      await (service as unknown as { processBatch: (id: string) => Promise<void> }).processBatch(batch.id);

      const walBytes = walSizeBytes(dbPath) - walBefore;
      const entriesWritten = await resultRepo.count({ where: { batchId: batch.id } });

      // End-to-end contract verification on real SQLite:
      const persistedBatch = await batchRepo.findOneByOrFail({ id: batch.id });
      expect(persistedBatch.status).toBe(BatchStatus.COMPLETED);
      expect(persistedBatch.results).toEqual([]);

      const status = await service.getBatchStatus('s-bench', batch.batchId);
      expect(status.results).toHaveLength(count);
      expect(status.results[0].chatId).toBe(batch.messages[0].chatId);
      expect(status.results[0].sentAt).toBeInstanceOf(Date);
      expect(status.results[count - 1].chatId).toBe(batch.messages[count - 1].chatId);

      return { entriesWritten, dbWriteMs, walBytes };
    } finally {
      await ds.destroy();
    }
  };

  it('scales O(N) vs O(N^2) on 100-message and 500-message batches with lower WAL write volume', async () => {
    const debugSpy = jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    try {
      const baseline100 = await runBaseline(100);
      const patched100 = await runPatched(100);
      const baseline500 = await runBaseline(500);
      const patched500 = await runPatched(500);

      // Exact entry write counts: 100 vs 660 (6.6x) and 500 vs 13,300 (26.6x).
      expect(baseline100.entriesWritten).toBe(660);
      expect(patched100.entriesWritten).toBe(100);
      expect(baseline500.entriesWritten).toBe(13300);
      expect(patched500.entriesWritten).toBe(500);

      // WAL write volume is substantially lower for patched vs baseline at 500 messages.
      expect(patched500.walBytes).toBeLessThan(baseline500.walBytes);

      // Log metrics for visibility in test/PR verification output.
      console.info(
        JSON.stringify({
          batch100: { baseline: baseline100, patched: patched100 },
          batch500: { baseline: baseline500, patched: patched500 },
        }),
      );
    } finally {
      debugSpy.mockRestore();
      logSpy.mockRestore();
    }
  });
});
