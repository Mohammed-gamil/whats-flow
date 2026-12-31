'use client';

import React, { createContext, useContext, useId, useRef } from 'react';
import { cn } from '@/lib/utils';

interface TabsContextValue {
  activeValue: string;
  onValueChange: (value: string) => void;
  baseId: string;
}

const TabsContext = createContext<TabsContextValue | null>(null);

function useTabsContext(componentName: string): TabsContextValue {
  const ctx = useContext(TabsContext);
  if (!ctx) {
    throw new Error(`${componentName} must be used within a <Tabs> component.`);
  }
  return ctx;
}

export interface TabsProps {
  value: string;
  onValueChange: (value: string) => void;
  idPrefix?: string;
  className?: string;
  children: React.ReactNode;
}

export function Tabs({
  value,
  onValueChange,
  idPrefix,
  className,
  children,
}: TabsProps) {
  const generatedId = useId();
  const baseId = idPrefix ?? generatedId;

  const content = (
    <TabsContext.Provider value={{ activeValue: value, onValueChange, baseId }}>
      {className ? <div className={className}>{children}</div> : children}
    </TabsContext.Provider>
  );

  return content;
}

export interface TabListProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'aria-label'> {
  'aria-label': string;
  children: React.ReactNode;
}

export function TabList({
  'aria-label': ariaLabel,
  className,
  onKeyDown,
  children,
  ...rest
}: TabListProps) {
  const { onValueChange } = useTabsContext('TabList');
  const listRef = useRef<HTMLDivElement | null>(null);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(e);
    if (e.defaultPrevented) return;

    const supportedKeys = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
    if (!supportedKeys.includes(e.key)) return;

    const container = listRef.current;
    if (!container) return;

    const tabs = Array.from(
      container.querySelectorAll<HTMLButtonElement>('[role="tab"]:not([disabled])')
    );
    if (tabs.length === 0) return;

    const activeElement = document.activeElement as HTMLButtonElement | null;
    let currentIndex = activeElement ? tabs.indexOf(activeElement) : -1;
    if (currentIndex === -1) {
      currentIndex = tabs.findIndex((tab) => tab.getAttribute('aria-selected') === 'true');
    }
    if (currentIndex === -1) {
      currentIndex = 0;
    }

    let nextIndex = currentIndex;
    if (e.key === 'ArrowRight') {
      nextIndex = (currentIndex + 1) % tabs.length;
    } else if (e.key === 'ArrowLeft') {
      nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
    } else if (e.key === 'Home') {
      nextIndex = 0;
    } else if (e.key === 'End') {
      nextIndex = tabs.length - 1;
    }

    e.preventDefault();
    const nextTab = tabs[nextIndex];
    if (nextTab) {
      nextTab.focus();
      const nextValue = nextTab.dataset.tabValue;
      if (nextValue !== undefined) {
        onValueChange(nextValue);
      }
    }
  };

  return (
    <div
      ref={listRef}
      role="tablist"
      aria-label={ariaLabel}
      onKeyDown={handleKeyDown}
      className={cn('flex items-center flex-wrap', className)}
      {...rest}
    >
      {children}
    </div>
  );
}

export interface TabProps extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'type'> {
  value: string;
  activeClassName?: string;
  inactiveClassName?: string;
  children: React.ReactNode;
}

export function Tab({
  value,
  className,
  activeClassName,
  inactiveClassName,
  onClick,
  children,
  ...rest
}: TabProps) {
  const { activeValue, onValueChange, baseId } = useTabsContext('Tab');
  const isSelected = activeValue === value;

  return (
    <button
      type="button"
      role="tab"
      id={`${baseId}-tab-${value}`}
      data-tab-value={value}
      aria-selected={isSelected}
      aria-controls={`${baseId}-panel-${value}`}
      tabIndex={isSelected ? 0 : -1}
      onClick={(e) => {
        onClick?.(e);
        if (!e.defaultPrevented) {
          onValueChange(value);
        }
      }}
      className={cn(
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#ff8c5a] focus-visible:ring-offset-2 focus-visible:ring-offset-[#081419]',
        className,
        isSelected ? activeClassName : inactiveClassName
      )}
      {...rest}
    >
      {children}
    </button>
  );
}

export interface TabPanelProps extends React.HTMLAttributes<HTMLDivElement> {
  value: string;
  unmountWhenInactive?: boolean;
  children: React.ReactNode;
}

export function TabPanel({
  value,
  unmountWhenInactive = true,
  className,
  children,
  ...rest
}: TabPanelProps) {
  const { activeValue, baseId } = useTabsContext('TabPanel');
  const isSelected = activeValue === value;

  if (unmountWhenInactive && !isSelected) {
    return null;
  }

  return (
    <div
      role="tabpanel"
      id={`${baseId}-panel-${value}`}
      aria-labelledby={`${baseId}-tab-${value}`}
      tabIndex={0}
      hidden={!isSelected}
      className={cn(
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#ff8c5a]/60 rounded-xl',
        className
      )}
      {...rest}
    >
      {children}
    </div>
  );
}
