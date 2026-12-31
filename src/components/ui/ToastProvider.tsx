'use client';

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AlertCircle, CheckCircle2, X } from 'lucide-react';
import { cn } from '@/lib/utils';

export type ToastVariant = 'error' | 'status';

export interface ToastItem {
  id: string;
  message: string;
  variant: ToastVariant;
  duration: number;
}

export interface ToastOptions {
  message: string;
  variant?: ToastVariant;
  duration?: number;
}

export interface ToastContextValue {
  toasts: ToastItem[];
  toast: (options: ToastOptions) => string;
  showError: (message: string, duration?: number) => string;
  showStatus: (message: string, duration?: number) => string;
  dismissToast: (id: string) => void;
}

const DEFAULT_ERROR_DURATION = 7000;
const DEFAULT_STATUS_DURATION = 5000;

const noopContext: ToastContextValue = {
  toasts: [],
  toast: () => '',
  showError: () => '',
  showStatus: () => '',
  dismissToast: () => {},
};

const ToastContext = createContext<ToastContextValue>(noopContext);

export function useToast(): ToastContextValue {
  return useContext(ToastContext);
}

export interface ToastProviderProps {
  children?: React.ReactNode;
  initialToasts?: ToastItem[];
}

export type ToastAction =
  | { type: 'ADD'; toast: ToastItem }
  | { type: 'DISMISS'; id: string };

export function toastReducer(state: ToastItem[], action: ToastAction): ToastItem[] {
  switch (action.type) {
    case 'ADD':
      return [...state, action.toast];
    case 'DISMISS':
      return state.filter((item) => item.id !== action.id);
    default:
      return state;
  }
}

export function ToastProvider({ children, initialToasts = [] }: ToastProviderProps) {
  const [toasts, setToasts] = useState<ToastItem[]>(initialToasts);
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const counterRef = useRef<number>(0);

  const dismissToast = useCallback((id: string) => {
    const existingTimer = timersRef.current.get(id);
    if (existingTimer) {
      clearTimeout(existingTimer);
      timersRef.current.delete(id);
    }
    setToasts((prev) => toastReducer(prev, { type: 'DISMISS', id }));
  }, []);

  const toast = useCallback(
    ({ message, variant = 'status', duration }: ToastOptions): string => {
      counterRef.current += 1;
      const id = `toast-${Date.now()}-${counterRef.current}`;
      const effectiveDuration =
        duration ??
        (variant === 'error' ? DEFAULT_ERROR_DURATION : DEFAULT_STATUS_DURATION);

      const newToast: ToastItem = {
        id,
        message,
        variant,
        duration: effectiveDuration,
      };

      setToasts((prev) => toastReducer(prev, { type: 'ADD', toast: newToast }));

      if (effectiveDuration > 0) {
        const timer = setTimeout(() => {
          dismissToast(id);
        }, effectiveDuration);
        timersRef.current.set(id, timer);
      }

      return id;
    },
    [dismissToast]
  );

  const showError = useCallback(
    (message: string, duration?: number) =>
      toast({ message, variant: 'error', duration }),
    [toast]
  );

  const showStatus = useCallback(
    (message: string, duration?: number) =>
      toast({ message, variant: 'status', duration }),
    [toast]
  );

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      timers.forEach((timer) => clearTimeout(timer));
      timers.clear();
    };
  }, []);

  const contextValue = useMemo<ToastContextValue>(
    () => ({
      toasts,
      toast,
      showError,
      showStatus,
      dismissToast,
    }),
    [toasts, toast, showError, showStatus, dismissToast]
  );

  const assertiveToasts = toasts.filter((t) => t.variant === 'error');
  const politeToasts = toasts.filter((t) => t.variant === 'status');

  return (
    <ToastContext.Provider value={contextValue}>
      {children}

      {/* Pre-mounted live regions so screen readers reliably announce dynamic toasts */}
      <div
        className="fixed bottom-4 right-4 z-[100] flex flex-col gap-2 max-w-md w-full pointer-events-none px-4 sm:px-0"
        aria-label="Notifications"
      >
        <div
          role="alert"
          aria-live="assertive"
          aria-atomic="false"
          className="flex flex-col gap-2"
        >
          {assertiveToasts.map((item) => (
            <div
              key={item.id}
              className={cn(
                'pointer-events-auto p-3.5 rounded-xl border shadow-2xl backdrop-blur-md text-xs flex items-start gap-2.5',
                'bg-[#1c0c12]/95 border-rose-500/50 text-rose-100'
              )}
            >
              <AlertCircle
                className="w-4 h-4 text-rose-400 shrink-0 mt-0.5"
                aria-hidden="true"
              />
              <span className="flex-1 leading-relaxed break-words">{item.message}</span>
              <button
                type="button"
                onClick={() => dismissToast(item.id)}
                aria-label="Dismiss error notification"
                className="p-0.5 rounded text-rose-300/70 hover:text-white hover:bg-white/10 transition-colors shrink-0"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>

        <div
          role="status"
          aria-live="polite"
          aria-atomic="false"
          className="flex flex-col gap-2"
        >
          {politeToasts.map((item) => (
            <div
              key={item.id}
              className={cn(
                'pointer-events-auto p-3.5 rounded-xl border shadow-2xl backdrop-blur-md text-xs flex items-start gap-2.5',
                'bg-[#0a221d]/95 border-emerald-500/50 text-emerald-100'
              )}
            >
              <CheckCircle2
                className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5"
                aria-hidden="true"
              />
              <span className="flex-1 leading-relaxed break-words">{item.message}</span>
              <button
                type="button"
                onClick={() => dismissToast(item.id)}
                aria-label="Dismiss status notification"
                className="p-0.5 rounded text-emerald-300/70 hover:text-white hover:bg-white/10 transition-colors shrink-0"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>
      </div>
    </ToastContext.Provider>
  );
}
