'use client';

import React from 'react';
import { cn } from '@/lib/utils';

export interface LogFeedProps extends React.HTMLAttributes<HTMLDivElement> {
  'aria-label'?: string;
  'aria-labelledby'?: string;
  children?: React.ReactNode;
}

export const LogFeed = React.forwardRef<HTMLDivElement, LogFeedProps>(
  function LogFeed(
    {
      'aria-label': ariaLabel,
      'aria-labelledby': ariaLabelledBy,
      className,
      children,
      ...rest
    },
    ref
  ) {
    return (
      <div
        ref={ref}
        role="log"
        aria-live="polite"
        aria-relevant="additions text"
        aria-label={!ariaLabelledBy ? ariaLabel || 'Execution log' : ariaLabel}
        aria-labelledby={ariaLabelledBy}
        tabIndex={0}
        className={cn(
          'bg-[#060f13] p-3 rounded-lg border border-white/5 overflow-y-auto space-y-1.5 text-[11px] leading-relaxed scrollbar-thin focus:outline-none focus:ring-2 focus:ring-[#06b6d4]/60',
          className
        )}
        {...rest}
      >
        {children}
      </div>
    );
  }
);
