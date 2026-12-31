'use client';

import React from 'react';
import { AlertCircle, CheckCircle2 } from 'lucide-react';
import { cn } from '@/lib/utils';

export type AlertBannerVariant = 'error' | 'status';

export interface AlertBannerProps {
  id?: string;
  variant?: AlertBannerVariant;
  title?: string;
  icon?: React.ReactNode | false;
  className?: string;
  children?: React.ReactNode;
}

export function AlertBanner({
  id,
  variant = 'error',
  title,
  icon,
  className,
  children,
}: AlertBannerProps) {
  const isError = variant === 'error';
  const role = isError ? 'alert' : 'status';
  const ariaLive = isError ? 'assertive' : 'polite';

  const defaultIcon = isError ? (
    <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" aria-hidden="true" />
  ) : (
    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" aria-hidden="true" />
  );

  const renderedIcon = icon === false ? null : icon ?? defaultIcon;

  return (
    <div
      id={id}
      role={role}
      aria-live={ariaLive}
      aria-atomic="true"
      className={cn(
        'p-3.5 rounded-xl border text-xs',
        isError
          ? 'bg-rose-500/15 border-rose-500/35 text-rose-200'
          : 'bg-emerald-950/80 border-emerald-800/60 text-emerald-300',
        title ? 'space-y-1.5' : 'flex items-center gap-2',
        className
      )}
    >
      {title ? (
        <>
          <div
            className={cn(
              'flex items-center gap-2 font-semibold text-xs',
              isError ? 'text-rose-100' : 'text-emerald-200'
            )}
          >
            {renderedIcon}
            <span>{title}</span>
          </div>
          <div>{children}</div>
        </>
      ) : (
        <>
          {renderedIcon}
          <div className="min-w-0 flex-1">{children}</div>
        </>
      )}
    </div>
  );
}
