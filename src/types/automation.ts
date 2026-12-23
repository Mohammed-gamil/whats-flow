/**
 * CSV-Based Bulk Message Automation Agent Types
 */

export interface CsvHeader {
  name: string;
  isRecipientColumn: boolean;
  sampleValues: string[];
}

export interface CsvRow {
  __id: string; // Unique recipient identifier (1-indexed row)
  [columnName: string]: string;
}

export interface CsvParseResult {
  headers: string[];
  recipientColumn: string | null;
  rows: CsvRow[];
  totalRows: number;
  validRowsCount: number;
  errors: string[];
  filename?: string;
  fileType?: 'csv' | 'xlsx' | 'xls';
  availableSheets?: string[];
  selectedSheet?: string;
  rawBuffer?: ArrayBuffer;
}

export type VariationStepType = 'text' | 'image' | 'audio' | 'document';

export interface VariationStep {
  id: string;
  stepType?: VariationStepType; // Default 'text' (or 'image' when imageUrl is set)
  content: string;
  imageUrl?: string; // Optional image URL for this follow-up step
  audioUrl?: string; // Optional voice note URL (.ogg/.mp3, sent with PTT waveform + 'recording' presence)
  documentUrl?: string; // Optional PDF/document URL for this follow-up step
  documentFilename?: string; // Display filename for document step (e.g. "offer.pdf")
  delayBeforeSeconds?: number; // Wait & simulate typing/recording before sending this step (default 3s)
}

export type VariationConditionOperator = 'is' | 'is_not';

export interface VariationCondition {
  column: string; // CSV column name, e.g. "entity"
  operator?: VariationConditionOperator; // Default 'is'
  value: string; // Match value, e.g. "teacher" (case/whitespace-insensitive)
}

export interface MessageVariation {
  id: string;
  title: string;
  content: string;
  imageUrl?: string; // Optional image URL per variation (sent via OpenWA send-image)
  steps?: VariationStep[]; // Optional ordered follow-up messages (greeting -> offer -> image, etc.)
  condition?: VariationCondition; // Legacy single rule (backward compat)
  conditions?: VariationCondition[]; // Optional multi-condition rules
  conditionMatch?: 'all' | 'any'; // 'all' = AND (default), 'any' = OR
}

export interface VariableValidationResult {
  isValid: boolean;
  usedVariables: string[];
  missingVariables: string[];
  validVariables: string[];
}

export interface SavedTemplate {
  id: string;
  name: string;
  description?: string;
  variations: MessageVariation[];
  requiredVariables: string[];
  createdAt: string; // ISO string
  updatedAt: string;
}

export interface DelaySettings {
  delaySeconds: number; // Delay in seconds between messages (e.g. 10, 20, 30, 60, etc.)
  delayMinutes?: number; // Delay in minutes (for legacy compatibility)
  customSeconds?: number; // Total seconds
  minDelaySeconds?: number; // Minimum jitter delay in seconds (>= 5)
  maxDelaySeconds?: number; // Maximum jitter delay in seconds (>= minDelaySeconds)
  batchPauseEvery?: number; // Cool-down pause after every N sent messages (0 = disabled)
  batchPauseMinutes?: number; // Cool-down pause duration in minutes
  simulateTyping?: boolean; // Send "typing..." composing indicator + natural delay before each message
}

export interface RecipientQueueItem {
  id: string;
  recipientId: string;
  recipientContact: string; // Phone / Email / Name
  rowData: CsvRow;
  assignedVariation: MessageVariation;
  resolvedMessage: string;
  imageUrl?: string; // Resolved image URL from the assigned variation
  resolvedSteps?: Array<{
    stepType?: VariationStepType;
    content: string;
    imageUrl?: string;
    audioUrl?: string;
    documentUrl?: string;
    documentFilename?: string;
    delayBeforeSeconds: number;
  }>; // Ordered follow-up steps
  status: 'queued' | 'sending' | 'sent' | 'failed' | 'skipped' | 'skipped_dnc';
  sentAt?: string;
  messageId?: string; // WhatsApp Message ID from OpenWA / Baileys socket
  sessionId?: string; // Which OpenWA session dispatched this message
  sessionLabel?: string; // Human-readable session name/phone
  error?: string;
  errorCode?: string;
}

export interface ExecutionLog {
  id: string;
  timestamp: string;
  type: 'info' | 'success' | 'warning' | 'error' | 'step';
  message: string;
  recipientContact?: string;
  variationTitle?: string;
}

export interface AutomationExecutionState {
  status: 'idle' | 'scheduled' | 'running' | 'paused' | 'completed' | 'stopped';
  currentIndex: number;
  totalRecipients: number;
  sentCount: number;
  failedCount: number;
  skippedDncCount?: number;
  remainingSecondsForNext: number;
  actualDelaySeconds?: number;
  nextSendAt?: string;
  delayKind?: 'jitter' | 'batch_cooldown' | 'scheduled';
  queue: RecipientQueueItem[];
  logs: ExecutionLog[];
  campaignId?: string;
  campaignName?: string;
  sessionId?: string;
  sessionIds?: string[]; // Selected sessions for round-robin campaign distribution
  scheduledAt?: string;
  startedAt?: string;
  completedAt?: string;
}

export interface SavedCampaignSummary {
  id: string;
  name: string;
  status: AutomationExecutionState['status'];
  totalRecipients: number;
  sentCount: number;
  failedCount: number;
  skippedDncCount: number;
  queuedCount: number;
  sessionId?: string;
  defaultCountryCode?: string;
  updatedAt: string;
  startedAt?: string;
}
