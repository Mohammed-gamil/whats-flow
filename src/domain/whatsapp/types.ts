export interface MessageTurn {
  role: 'user' | 'assistant' | 'system';
  content: string;
  senderJid?: string;
  createdAt?: Date | string;
}

export interface LeadProfileContext {
  recipientName: string;
  contactPhone: string;
  leadType: string;
  companyName?: string;
  jobTitle?: string;
  sector?: string;
  signals?: string;
  initialHook?: string;
  dossierPrompt?: string;
}

export interface AiAgentDecision {
  response: string;
  replyText?: string;
  action?: "REPLY" | "IGNORE" | "HUMAN_TAKEOVER";
  sendBrochure?: boolean;
  confidence?: number;
  sentiment?: "positive" | "neutral" | "negative" | "objection";
  intent?: "pricing" | "demo" | "opt_out" | "question" | "general" | "brochure";
  leadScore?: number;      /// 0–100 interest score delta for this turn
  attachmentUrl?: string;  /// PDF/file URL to send alongside text response
}

export interface WhatsAppAgentSettings {
  gatewayUrl: string;
  apiKey?: string;
  systemPrompt: string;
  delaySeconds: number;
  autoReply: boolean;
  slangEnabled: boolean;
}

export interface PreloadedOutreach {
  id: string;
  leadId: string;
  leadType: string;
  contactPhone: string;
  recipientName?: string | null;
  initialHook?: string | null;
  isHumanHandled?: boolean;
}

export interface PreloadedWhatsAppSetting {
  systemPrompt?: string | null;
  autoReply?: boolean;
  slangEnabled?: boolean;
  gatewayUrl?: string;
  apiKey?: string;
  delaySeconds?: number;
}

export interface PreloadedSystemSetting {
  llmProvider?: string | null;
  llmApiKey?: string | null;
  llmModel?: string | null;
  llmBaseUrl?: string | null;
  llmCustomPrompt?: string | null;
}

export interface GenerateReplyContext {
  outreach?: PreloadedOutreach | null;
  settings?: PreloadedWhatsAppSetting | null;
  sysSetting?: PreloadedSystemSetting | null;
}
