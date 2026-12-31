'use client';

import React from 'react';
import { cn } from '@/lib/utils';

export interface TabListProps {
  /** Accessible name describing the group of tabs. */
  'aria-label': string;
  children: React.ReactNode;
  className?: string;
}

export function TabList({
  'aria-label': ariaLabel,
  children,
  className,
}: TabListProps) {
  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const active = document.activeElement as HTMLElement | null;
    if (!active || active.getAttribute('role') !== 'tab') return;

    const tabs = Array.from(
      e.currentTarget.querySelectorAll<HTMLButtonElement>(
        '[role="tab"]:not(:disabled)'
      )
    );
    const currentIndex = tabs.indexOf(active as HTMLButtonElement);
    if (currentIndex === -1 || tabs.length < 2) return;

    let nextIndex: number | null = null;
    if (e.key === 'ArrowRight') {
      nextIndex = (currentIndex + 1) % tabs.length;
    } else if (e.key === 'ArrowLeft') {
      nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
    } else if (e.key === 'Home') {
      nextIndex = 0;
    } else if (e.key === 'End') {
      nextIndex = tabs.length - 1;
    }

    if (nextIndex !== null) {
      e.preventDefault();
      tabs[nextIndex]?.focus();
    }
  };

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      onKeyDown={handleKeyDown}
      className={cn(
        'flex items-center gap-2 overflow-x-auto pb-1 border-b border-white/10 scrollbar-thin',
        className
      )}
    >
      {children}
    </div>
  );
}

export interface TabItemProps {
  /** Whether this tab is currently active. */
  selected: boolean;
  /** Invoked when the tab button is activated. */
  onSelect: () => void;
  /** Label content rendered inside the native role="tab" button. */
  children: React.ReactNode;
  /** Optional sibling action control (e.g. a remove button) rendered outside the tab button. */
  action?: React.ReactNode;
  /** Optional id for the tab button (used with aria-labelledby on tabpanel). */
  id?: string;
  /** Optional id of the tabpanel controlled by this tab. */
  controls?: string;
  /** Additional classes for the outer pill container. */
  className?: string;
  /** Additional classes for the native tab button. */
  tabClassName?: string;
}

export function TabItem({
  selected,
  onSelect,
  children,
  action,
  id,
  controls,
  className,
  tabClassName,
}: TabItemProps) {
  return (
    <div
      className={cn(
        'inline-flex items-center rounded-xl border transition-all whitespace-nowrap',
        selected
          ? 'bg-brand-gradient text-white border-[#ff8c5a]/50 shadow-md scale-[1.02]'
          : 'bg-[#081419] text-white/60 border-white/10 hover:text-white hover:border-white/20',
        className
      )}
    >
      <button
        type="button"
        role="tab"
        id={id}
        aria-selected={selected}
        aria-controls={controls}
        onClick={onSelect}
        className={cn(
          'px-3.5 py-2 text-xs font-semibold flex items-center gap-2 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f05a28] focus-visible:ring-offset-1 focus-visible:ring-offset-[#0a191e]',
          action && 'pr-2',
          tabClassName
        )}
      >
        {children}
      </button>
      {action && <div className="pr-2 flex items-center">{action}</div>}
    </div>
  );
}
