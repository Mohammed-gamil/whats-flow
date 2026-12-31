import { Entity, PrimaryGeneratedColumn, Column, Index, Unique } from 'typeorm';
import { DateTransformer } from '../../../common/transformers/date.transformer';
import { dateColumnType } from '../../../common/utils/column-types';
import { BatchMessageStatus } from './message-batch.entity';

/**
 * Append-only per-message outcome row for a bulk batch (`message_batches`).
 *
 * Separating outcomes from `message_batches.results` eliminates the O(N^2) write amplification of
 * re-serializing and overwriting the full JSON array on every checkpoint and at finalization.
 * `batchId` references `message_batches.id` (the globally unique UUID primary key) rather than the
 * session-scoped user `batch_id`, so `(batch_id, item_index)` is unique across all sessions.
 */
@Entity('message_batch_results')
@Unique('UQ_message_batch_results_batch_id_item_index', ['batchId', 'itemIndex'])
@Index('IDX_message_batch_results_session_id', ['sessionId'])
export class MessageBatchResult {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'batch_id' })
  batchId: string;

  @Column({ name: 'session_id' })
  sessionId: string;

  @Column({ name: 'item_index', type: 'integer' })
  itemIndex: number;

  @Column({ name: 'chat_id' })
  chatId: string;

  @Column({ type: 'varchar' })
  status: BatchMessageStatus;

  @Column({ name: 'message_id', type: 'varchar', nullable: true })
  messageId: string | null;

  @Column({ name: 'error_code', type: 'varchar', nullable: true })
  errorCode: string | null;

  @Column({ name: 'error_message', type: 'text', nullable: true })
  errorMessage: string | null;

  @Column({ name: 'sent_at', type: dateColumnType(), nullable: true, transformer: DateTransformer })
  sentAt: Date | null;
}
