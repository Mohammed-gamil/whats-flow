'use client';

import React, { useEffect, useId, useRef } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { cn } from '@/lib/utils';

export type ConfirmDialogVariant = 'danger' | 'warning' | 'default';

export interface ConfirmDialogProps {
  isOpen: boolean;
  title: string;
  description: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: ConfirmDialogVariant;
  isLoading?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  '[href]',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

export function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => !el.hasAttribute('disabled') && el.tabIndex !== -1
  );
}

export function computeNextFocusIndex(
  currentIndex: number,
  total: number,
  shiftKey: boolean
): number {
  if (total <= 0) return -1;
  if (shiftKey) {
    return currentIndex <= 0 ? total - 1 : currentIndex - 1;
  }
  return currentIndex === -1 || currentIndex >= total - 1 ? 0 : currentIndex + 1;
}

export interface DialogKeyDownOptions {
  event: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'preventDefault'>;
  focusables: Array<{ focus: () => void }>;
  activeElement: unknown;
  isLoading: boolean;
  onCancel: () => void;
}

export function handleConfirmDialogKeyDown({
  event,
  focusables,
  activeElement,
  isLoading,
  onCancel,
}: DialogKeyDownOptions): void {
  if (event.key === 'Escape') {
    if (!isLoading) {
      event.preventDefault();
      onCancel();
    }
    return;
  }

  if (event.key === 'Tab') {
    if (focusables.length === 0) {
      event.preventDefault();
      return;
    }

    const currentIndex = focusables.indexOf(activeElement as { focus: () => void });
    const nextIndex = computeNextFocusIndex(
      currentIndex,
      focusables.length,
      event.shiftKey
    );

    event.preventDefault();
    focusables[nextIndex]?.focus();
  }
}

export function ConfirmDialog({
  isOpen,
  title,
  description,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  variant = 'danger',
  isLoading = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelButtonRef = useRef<HTMLButtonElement>(null);
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef<boolean>(false);

  useEffect(() => {
    if (isOpen && !wasOpenRef.current) {
      previouslyFocusedRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      wasOpenRef.current = true;

      // Move focus to the cancel button (or first focusable element) when opened
      const target =
        cancelButtonRef.current ||
        (dialogRef.current ? getFocusableElements(dialogRef.current)[0] : null);
      target?.focus();
    } else if (!isOpen && wasOpenRef.current) {
      wasOpenRef.current = false;
      const toRestore = previouslyFocusedRef.current;
      previouslyFocusedRef.current = null;
      toRestore?.focus();
    }
  }, [isOpen]);

  // Restore focus if unmounted while open
  useEffect(() => {
    return () => {
      if (wasOpenRef.current && previouslyFocusedRef.current) {
        previouslyFocusedRef.current.focus();
        previouslyFocusedRef.current = null;
        wasOpenRef.current = false;
      }
    };
  }, []);

  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      const focusables = dialogRef.current
        ? getFocusableElements(dialogRef.current)
        : [];
      handleConfirmDialogKeyDown({
        event,
        focusables,
        activeElement: document.activeElement,
        isLoading,
        onCancel,
      });
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, isLoading, onCancel]);

  if (!isOpen) return null;

  const isDanger = variant === 'danger';
  const isWarning = variant === 'warning';

  return (
    <div
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={() => {
        if (!isLoading) onCancel();
      }}
    >
      <div
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        onClick={(e) => e.stopPropagation()}
        className={cn(
          'bg-[#0d2530] border rounded-2xl max-w-sm w-full p-5 space-y-4 shadow-2xl',
          isDanger
            ? 'border-rose-500/40'
            : isWarning
            ? 'border-amber-500/40'
            : 'border-white/15'
        )}
      >
        <div
          className={cn(
            'flex items-center gap-3',
            isDanger
              ? 'text-rose-400'
              : isWarning
              ? 'text-amber-400'
              : 'text-[#ff8c5a]'
          )}
        >
          <AlertTriangle className="w-6 h-6 shrink-0" aria-hidden="true" />
          <h4 id={titleId} className="text-base font-bold text-white">
            {title}
          </h4>
        </div>

        <div id={descriptionId} className="text-xs text-slate-300 leading-relaxed">
          {description}
        </div>

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-white/10">
          <button
            ref={cancelButtonRef}
            type="button"
            onClick={onCancel}
            disabled={isLoading}
            className="px-4 py-2 text-xs font-medium text-white/70 hover:text-white rounded-xl focus:outline-none focus:ring-2 focus:ring-white/40 disabled:opacity-50 transition-colors"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={isLoading}
            className={cn(
              'px-4 py-2 text-xs font-bold rounded-xl text-white disabled:opacity-50 transition-colors flex items-center gap-1.5 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-offset-[#0d2530]',
              isDanger
                ? 'bg-rose-600 hover:bg-rose-500 focus:ring-rose-400'
                : isWarning
                ? 'bg-amber-600 hover:bg-amber-500 focus:ring-amber-400'
                : 'bg-brand-gradient hover:opacity-90 focus:ring-[#ff8c5a]'
            )}
          >
            {isLoading && <RefreshCw className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
            <span>{confirmLabel}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
