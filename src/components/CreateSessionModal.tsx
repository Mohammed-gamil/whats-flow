'use client';

import React, { useState } from 'react';
import {
  Plus,
  ShieldAlert,
  AlertCircle,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import { OpenWaClient } from '@/lib/openwa-client';
import { OpenWaSessionDto } from '@/types/openwa-session';
import { AlertBanner } from '@/components/ui/AlertBanner';
import { FormField } from '@/components/ui/FormField';
import { IconButton } from '@/components/ui/IconButton';
import { ModalDialog } from './ModalDialog';

interface CreateSessionModalProps {
  baseUrl: string;
  apiKey: string;
  onClose: () => void;
  onSessionCreated: (session: OpenWaSessionDto) => void;
}

export function CreateSessionModal({
  baseUrl,
  apiKey,
  onClose,
  onSessionCreated,
}: CreateSessionModalProps) {
  const [sessionNameInput, setSessionNameInput] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const client = new OpenWaClient(baseUrl, apiKey);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = sessionNameInput.trim();

    // Client-side validation matching NestJS CreateSessionDto
    if (!cleanName || cleanName.length < 3 || cleanName.length > 50) {
      setErrorMessage('Session name must be between 3 and 50 characters in length.');
      return;
    }

    if (!/^[a-zA-Z0-9-]+$/.test(cleanName)) {
      setErrorMessage('Session name can only contain letters, numbers, and hyphens (e.g. sales-bot-1).');
      return;
    }

    setLoading(true);
    setErrorMessage(null);

    try {
      // POST /api/sessions with strict { name: string } payload
      const created = await client.createSession(cleanName);
      onSessionCreated(created);
      onClose();
    } catch (err: any) {
      setErrorMessage(err.message || 'Failed to create session on OpenWA gateway.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <ModalDialog
      open={true}
      onClose={onClose}
      title="Create WhatsApp Session"
      subtitle="Register a new WhatsApp Gateway session instance"
      icon={
        <div className="w-9 h-9 rounded-xl bg-[#f05a28]/15 border border-[#f05a28]/30 flex items-center justify-center text-[#ff8c5a] shrink-0">
          <Plus className="w-5 h-5" aria-hidden="true" />
        </div>
      }
      showCloseButton={true}
      closeLabel="Close dialog"
      maxWidthClassName="max-w-md"
    >

        {/* Safety Note Warning Callout Box */}
        <div className="p-3.5 rounded-xl bg-amber-500/15 border border-amber-500/35 text-amber-200 text-xs space-y-1">
          <div className="flex items-center gap-2 font-bold text-amber-100">
            <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0" />
            <span>WhatsApp Safety & Ban Risk Notice</span>
          </div>
          <p className="text-[11px] text-amber-200/90 leading-relaxed pl-6">
            This tool operates WhatsApp via an unofficial Web protocol. We strongly recommend linking a{' '}
            <strong className="text-white underline">dedicated or burner phone number</strong> rather than your primary personal account to mitigate potential ban risks.
          </p>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="space-y-4">
          <FormField
            label="Session Name * (Alphanumeric & Hyphens only)"
            helperText="3 to 50 characters. Used as unique identifier on the gateway."
          >
            <input
              id="session-name-input"
              type="text"
              value={sessionNameInput}
              onChange={(e) => {
                setSessionNameInput(e.target.value);
                if (errorMessage) setErrorMessage(null);
              }}
              aria-invalid={errorMessage ? 'true' : undefined}
              aria-describedby={
                errorMessage ? 'create-session-error session-name-hint' : 'session-name-hint'
              }
              placeholder="e.g., sales-agent-1"
              maxLength={50}
              aria-invalid={Boolean(errorMessage) || undefined}
              className="w-full bg-[#081419] border border-control-rim rounded-xl p-3 text-xs text-white placeholder:text-ink-dim font-mono focus:border-[#f05a28]"
            />
          </FormField>

          {/* Error Message */}
          {errorMessage && (
            <AlertBanner
              id="create-session-error"
              variant="error"
              className="p-3 bg-rose-500/10 border-rose-500/30 text-rose-300"
            >
              {errorMessage}
            </AlertBanner>
          )}

          {/* Footer Buttons */}
          <div className="flex items-center justify-end gap-2 pt-2 border-t border-white/10">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-ink-dim hover:text-white"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={loading || !sessionNameInput.trim()}
              className="px-5 py-2.5 text-xs font-bold rounded-xl bg-brand-gradient hover:opacity-90 text-ink-on-brand disabled:opacity-40 transition-all shadow-md flex items-center gap-2"
            >
              {loading ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                  <span>Creating Session...</span>
                </>
              ) : (
                <>
                  <Plus className="w-4 h-4" />
                  <span>Create Session</span>
                </>
              )}
            </button>
          </div>
        </form>
    </ModalDialog>
  );
}
