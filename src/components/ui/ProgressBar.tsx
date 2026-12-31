'use client';

import React from 'react';
import { cn } from '@/lib/utils';

export interface ProgressBarProps {
  value: number;
  min?: number;
  max?: number;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-valuetext'?: string;
  className?: string;
  indicatorClassName?: string;
}

export function ProgressBar({
  value,
  min = 0,
  max = 100,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
  'aria-valuetext': ariaValueText,
  className,
  indicatorClassName,
}: ProgressBarProps) {
  const safeValue = Number.isFinite(value) ? value : min;
  const clampedValue = Math.min(max, Math.max(min, safeValue));
  const range = max - min;
  const percentage = range > 0 ? ((clampedValue - min) / range) * 100 : 0;

  return (
    <div
      role="progressbar"
      aria-valuenow={clampedValue}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuetext={ariaValueText}
      aria-label={!ariaLabelledBy ? ariaLabel || 'Progress' : ariaLabel}
      aria-labelledby={ariaLabelledBy}
      className={cn(
        'w-full h-3 bg-[#0d2530] rounded-full overflow-hidden p-0.5',
        className
      )}
    >
      <div
        className={cn(
          'h-full bg-gradient-to-r from-[#f05a28] via-[#ff8c5a] to-[#10b981] rounded-full transition-all duration-500',
          indicatorClassName
        )}
        style={{ width: `${percentage}%` }}
      />
    </div>
  );
}
