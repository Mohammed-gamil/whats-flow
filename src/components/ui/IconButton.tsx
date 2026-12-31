'use client';

import React from 'react';
import { cn } from '@/lib/utils';

export interface IconButtonProps
  extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label'> {
  /** Required descriptive accessible name for screen readers and voice control. */
  'aria-label': string;
  children: React.ReactNode;
}

function hideIconChildren(children: React.ReactNode): React.ReactNode {
  return React.Children.map(children, (child) => {
    if (React.isValidElement<Record<string, unknown>>(child)) {
      return React.cloneElement(child, {
        'aria-hidden': true,
      });
    }
    if (typeof child === 'string' || typeof child === 'number') {
      return <span aria-hidden="true">{child}</span>;
    }
    return child;
  });
}

export const IconButton = React.forwardRef<HTMLButtonElement, IconButtonProps>(
  function IconButton(
    { 'aria-label': ariaLabel, type = 'button', className, children, ...props },
    ref
  ) {
    return (
      <button
        ref={ref}
        type={type}
        aria-label={ariaLabel}
        className={cn(className)}
        {...props}
      >
        {hideIconChildren(children)}
      </button>
    );
  }
);

IconButton.displayName = 'IconButton';
