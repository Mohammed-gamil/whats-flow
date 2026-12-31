'use client';

import React from 'react';
import { cn } from '@/lib/utils';

export interface SelectableCardProps {
  /** Concise accessible label for the primary card trigger (e.g. template name or contact name). */
  label: string;
  /** Invoked when the primary card trigger is activated via click or keyboard. */
  onSelect: () => void;
  /** Disables the primary card trigger while keeping sibling secondary actions operable. */
  disabled?: boolean;
  /** Indicates whether this card represents the currently selected/active item. */
  selected?: boolean;
  /** Controls which ARIA state attribute is exposed when `selected` is set. */
  selectionMode?: 'current' | 'pressed';
  /** Optional IDs of elements inside the card providing brief supplementary description. */
  describedBy?: string;
  /** Non-interactive card body content rendered above the stretched overlay. */
  children: React.ReactNode;
  /** Secondary interactive controls rendered as siblings at a higher stacking layer. */
  actions?: React.ReactNode;
  /** Additional classes for the outer non-interactive container. */
  className?: string;
  /** Additional classes for the sibling actions wrapper. */
  actionsClassName?: string;
  /** Additional classes for the primary stretched overlay button. */
  triggerClassName?: string;
  /** Semantic container element type. Defaults to 'div'. */
  as?: 'div' | 'article' | 'li';
}

export function SelectableCard({
  label,
  onSelect,
  disabled = false,
  selected,
  selectionMode = 'current',
  describedBy,
  children,
  actions,
  className,
  actionsClassName,
  triggerClassName,
  as: Component = 'div',
}: SelectableCardProps) {
  const ariaCurrent =
    selectionMode === 'current' && selected ? ('true' as const) : undefined;
  const ariaPressed =
    selectionMode === 'pressed' && selected !== undefined
      ? Boolean(selected)
      : undefined;

  return (
    <Component className={cn('group relative transition-all', className)}>
      <button
        type="button"
        onClick={onSelect}
        disabled={disabled}
        aria-label={label}
        aria-describedby={describedBy}
        aria-current={ariaCurrent}
        aria-pressed={ariaPressed}
        className={cn(
          'absolute inset-0 z-0 rounded-[inherit] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f05a28] focus-visible:ring-inset',
          disabled ? 'cursor-default' : 'cursor-pointer',
          triggerClassName
        )}
      />
      <div className="relative z-10 pointer-events-none">{children}</div>
      {actions && (
        <div
          className={cn(
            'relative z-20 pointer-events-none [&_button]:pointer-events-auto [&_a]:pointer-events-auto',
            actionsClassName
          )}
        >
          {actions}
        </div>
      )}
    </Component>
  );
}
