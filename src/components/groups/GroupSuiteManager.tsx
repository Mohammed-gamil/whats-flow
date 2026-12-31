'use client';

import { apiFetch } from '@/lib/api-client';
import React, { useState, useEffect } from 'react';
import {
  Users,
  UserPlus,
  Link,
  FolderPlus,
  RefreshCw,
  Layers,
  ShieldCheck,
} from 'lucide-react';
import { OpenWaSessionDto } from '@/types/openwa-session';
import { GroupNumbersExtractor } from '../GroupNumbersExtractor';
import { AutoGroupJoiner } from './AutoGroupJoiner';
import { BulkMemberAdder } from './BulkMemberAdder';
import { BulkGroupGenerator } from './BulkGroupGenerator';
import { Tabs, TabList, Tab, TabPanel } from '@/components/ui/Tabs';
import { FormField } from '@/components/ui/FormField';

interface GroupSuiteManagerProps {
  onImportToAutomation?: () => void;
}

export function GroupSuiteManager({ onImportToAutomation }: GroupSuiteManagerProps) {
  const [activeSubTab, setActiveSubTab] = useState<'extractor' | 'joiner' | 'adder' | 'generator'>('extractor');
  const [sessions, setSessions] = useState<OpenWaSessionDto[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState<string>('');
  const [loadingSessions, setLoadingSessions] = useState<boolean>(true);

  // Fetch connected sessions
  const fetchSessions = async () => {
    setLoadingSessions(true);
    try {
      const res = await apiFetch('/api/whatsapp/sessions-proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'list' }),
      });
      const data = await res.json();
      if (data.success && Array.isArray(data.sessions)) {
        setSessions(data.sessions);
        const readySession = data.sessions.find((s: OpenWaSessionDto) => {
          const st = (s.status || '').toLowerCase();
          return st === 'ready' || st === 'working' || st === 'connected' || st === 'authenticated';
        });
        if (readySession) {
          setSelectedSessionId(readySession.id);
        } else if (data.sessions.length > 0) {
          setSelectedSessionId(data.sessions[0].id);
        }
      }
    } catch (e) {
      // ignore
    } finally {
      setLoadingSessions(false);
    }
  };

  useEffect(() => {
    fetchSessions();
  }, []);

  return (
    <Tabs
      value={activeSubTab}
      onValueChange={(val) =>
        setActiveSubTab(val as 'extractor' | 'joiner' | 'adder' | 'generator')
      }
      className="space-y-6 max-w-7xl mx-auto pb-12"
    >
      {/* Sub-Navigation Header Bar for the 4 Group Features */}
      <div className="glass-panel rounded-2xl p-4 shadow-xl flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-xl bg-brand-gradient flex items-center justify-center text-ink-on-brand font-bold shadow-brand-glow">
            <Users className="w-6 h-6" aria-hidden="true" />
          </div>
          <div>
            <h2 className="text-lg font-bold text-white flex items-center gap-2">
              <span>OpenWA WhatsApp Group Feature Suite</span>
              <span className="px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 text-xs border border-emerald-500/30 font-mono font-semibold">
                4-in-1 Toolkit
              </span>
            </h2>
            <p className="text-xs text-ink-dim">
              Extract group members, auto-join invite links, bulk-add participants, and generate populated groups
            </p>
          </div>
        </div>

        {/* Global Active Session Selector & Sub-Tab Switcher */}
        <div className="flex items-center gap-2 flex-wrap">
          {/* Active Session Picker */}
          <FormField
            label="Session:"
            className="flex items-center gap-2 bg-[#081419] border border-control-rim px-3 py-1.5 rounded-xl"
            labelClassName="text-xs text-ink-dim font-mono font-normal mb-0"
          >
            <select
              value={selectedSessionId}
              onChange={(e) => setSelectedSessionId(e.target.value)}
              disabled={loadingSessions}
              className="bg-transparent text-white text-xs font-mono font-bold"
            >
              {sessions.map((s) => (
                <option key={s.id} value={s.id} className="bg-[#081419] text-white">
                  {s.name} ({s.status})
                </option>
              ))}
            </select>
          </FormField>

          {/* Sub-Tab Selector Buttons */}
          <TabList
            aria-label="WhatsApp Group Feature Suite tools"
            className="gap-1.5 p-1 rounded-xl bg-[#081419] border border-control-rim"
          >
            <Tab
              value="extractor"
              className="px-3 py-1.5 text-xs font-semibold rounded-lg transition-all flex items-center gap-1.5"
              activeClassName="bg-brand-gradient text-ink-on-brand shadow-md font-bold"
              inactiveClassName="text-ink-dim hover:text-white"
            >
              <Users className="w-3.5 h-3.5" aria-hidden="true" />
              <span>1. Group Extractor</span>
            </Tab>

            <Tab
              value="joiner"
              className="px-3 py-1.5 text-xs font-semibold rounded-lg transition-all flex items-center gap-1.5"
              activeClassName="bg-brand-gradient text-ink-on-brand shadow-md font-bold"
              inactiveClassName="text-ink-dim hover:text-white"
            >
              <Link className="w-3.5 h-3.5" aria-hidden="true" />
              <span>2. Auto Group Joiner</span>
            </Tab>

            <Tab
              value="adder"
              className="px-3 py-1.5 text-xs font-semibold rounded-lg transition-all flex items-center gap-1.5"
              activeClassName="bg-brand-gradient text-ink-on-brand shadow-md font-bold"
              inactiveClassName="text-ink-dim hover:text-white"
            >
              <UserPlus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>3. Bulk Member Adder</span>
            </Tab>

            <Tab
              value="generator"
              className="px-3 py-1.5 text-xs font-semibold rounded-lg transition-all flex items-center gap-1.5"
              activeClassName="bg-brand-gradient text-ink-on-brand shadow-md font-bold"
              inactiveClassName="text-ink-dim hover:text-white"
            >
              <FolderPlus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>4. Group Generator</span>
            </Tab>
          </TabList>
        </div>
      </div>

      {/* Render Active Sub-Feature */}
      <TabPanel value="extractor">
        <GroupNumbersExtractor onImportToAutomation={onImportToAutomation} />
      </TabPanel>

      <TabPanel value="joiner">
        <div className="glass-panel rounded-2xl p-6 shadow-2xl space-y-4">
          <div className="border-b border-white/10 pb-3">
            <h3 className="text-base font-bold text-white flex items-center gap-2">
              <Link className="w-5 h-5 text-[#ff8c5a]" aria-hidden="true" />
              <span>Feature #2: Auto Group Joiner</span>
            </h3>
            <p className="text-xs text-ink-dim">
              Join multiple WhatsApp groups sequentially with randomized safety pacing from a list of invite codes or links.
            </p>
          </div>
          <AutoGroupJoiner sessions={sessions} selectedSessionId={selectedSessionId} />
        </div>
      </TabPanel>

      <TabPanel value="adder">
        <div className="glass-panel rounded-2xl p-6 shadow-2xl space-y-4">
          <div className="border-b border-white/10 pb-3">
            <h3 className="text-base font-bold text-white flex items-center gap-2">
              <UserPlus className="w-5 h-5 text-emerald-400" aria-hidden="true" />
              <span>Feature #3: Bulk Member Adder</span>
            </h3>
            <p className="text-xs text-ink-dim">
              Add participants from CSV/XLSX to an existing WhatsApp group in paced chunks with detailed failure reason reporting.
            </p>
          </div>
          <BulkMemberAdder sessions={sessions} selectedSessionId={selectedSessionId} />
        </div>
      </TabPanel>

      <TabPanel value="generator">
        <div className="glass-panel rounded-2xl p-6 shadow-2xl space-y-4">
          <div className="border-b border-white/10 pb-3">
            <h3 className="text-base font-bold text-white flex items-center gap-2">
              <FolderPlus className="w-5 h-5 text-cyan-400" aria-hidden="true" />
              <span>Feature #4: Bulk Group Generator</span>
            </h3>
            <p className="text-xs text-ink-dim">
              Create a new WhatsApp group, populate members in paced chunks, set description, and fetch instant invite link.
            </p>
          </div>
          <BulkGroupGenerator sessions={sessions} selectedSessionId={selectedSessionId} />
        </div>
      </TabPanel>
    </Tabs>
  );
}
