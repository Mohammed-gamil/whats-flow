'use client';

import React from 'react';
import {
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  Info,
  ArrowRightCircle,
  CircleOff,
} from 'lucide-react';
import { cn } from '@/lib/utils';

export type StatusBadgeVariant =
  | 'success'
  | 'error'
  | 'warning'
  | 'info'
  | 'step'
  | 'neutral';

export interface StatusBadgeProps {
  variant: StatusBadgeVariant;
  label: string;
  labelSrOnly?: boolean;
  icon?: React.ReactNode;
  size?: 'xs' | 'sm';
  className?: string;
}

const VARIANT_STYLES: Record<StatusBadgeVariant, string> = {
  success: 'bg-[#10b981]/15 text-[#10b981] border-[#10b981]/35',
  error: 'bg-rose-500/15 text-rose-300 border-rose-500/35',
  warning: 'bg-amber-500/15 text-amber-300 border-amber-500/35',
  info: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/35',
  step: 'bg-[#06b6d4]/15 text-[#06b6d4] border-[#06b6d4]/35',
  neutral: 'bg-zinc-800/80 text-zinc-300 border-zinc-700/60',
};

function getDefaultIcon(variant: StatusBadgeVariant, iconClass: string): React.ReactNode {
  switch (variant) {
    case 'success':
      return <CheckCircle2 className={iconClass} aria-hidden="true" />;
    case 'error':
      return <AlertCircle className={iconClass} aria-hidden="true" />;
    case 'warning':
      return <AlertTriangle className={iconClass} aria-hidden="true" />;
    case 'info':
      return <Info className={iconClass} aria-hidden="true" />;
    case 'step':
      return <ArrowRightCircle className={iconClass} aria-hidden="true" />;
    case 'neutral':
    default:
      return <CircleOff className={iconClass} aria-hidden="true" />;
  }
}

export function StatusBadge({
  variant,
  label,
  labelSrOnly = false,
  icon,
  size = 'xs',
  className,
}: StatusBadgeProps) {
  const iconClass = size === 'xs' ? 'w-3 h-3 shrink-0' : 'w-3.5 h-3.5 shrink-0';
  const sizeClass =
    size === 'xs'
      ? 'px-1.5 py-0.5 text-[10px] gap-1'
      : 'px-2 py-0.5 text-xs gap-1.5';

  return (
    <span
      className={cn(
        'inline-flex items-center rounded border font-mono font-semibold leading-tight',
        sizeClass,
        VARIANT_STYLES[variant],
        className
      )}
    >
      <span aria-hidden="true" className="inline-flex items-center shrink-0">
        {icon ?? getDefaultIcon(variant, iconClass)}
      </span>
      <span className={labelSrOnly ? 'sr-only' : undefined}>{label}</span>
    </span>
  );
}
