import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  Clock,
  ExternalLink,
  FlaskConical,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import {
  evaluateJobIntelligence,
  getStoredApprovalHash,
  JOBPILOT_CONFIG,
  storeApprovalHash,
  type JobIntelligenceResult,
} from '../lib/jobIntelligence';
import { AIAgentStudio } from './AIAgentStudio';
import type { CandidateProfile, JobApplication, ScreeningQA } from '../types';

interface SourceStatus {
  id: string;
  name: string;
  accessMode: string;
  authorized: boolean;
  status: string;
  note: string;
}

interface AutomationRun {
  id: string;
  trigger: 'scheduled_ist' | 'manual' | 'test_workflow';
  istSlot: string;
  startedAt: string;
  finishedAt: string;
  discoveredCount: number;
  eligibleCount: number;
  priority1Count: number;
  blockedIneligibleCount: number;
  duplicatesRemoved: number;
  status: 'completed' | 'partial';
  summary: string;
}

interface AuditEntry {
  id: string;
  ts: string;
  agent: string;
  action: string;
  detail: string;
  level: 'ok' | 'warn' | 'blocked';
}

interface OrchestratorNotification {
  id: string;
  ts: string;
  title: string;
  body: string;
  read: boolean;
}

interface OrchestratorStateResponse {
  ok: boolean;
  enabled: boolean;
  timezone: string;
  currentIstTime: string;
  nextIstCycle: string;
  scheduleIstHours: number[];
  config: {
    targetRoles: string[];
    locations: string[];
    expectedSalary: string;
    experienceFilter: string;
    platforms: string[];
    intervalHours: number;
    approvalRequired: boolean;
  };
  sources: SourceStatus[];
  automationRuns: AutomationRun[];
  auditLogs: AuditEntry[];
  notifications: OrchestratorNotification[];
}

interface TestWorkflowResultItem {
  id: string;
  company: string;
  role: string;
  location: string;
  salaryRange: string;
  eligible: boolean;
  eligibilityNote: string;
  originalHash: string;
  tamperInvalidated: boolean;
  simulatedOutcome: string;
}

interface IntelligenceHubViewProps {
  userId: string;
  profile: CandidateProfile | null;
  qaBank: ScreeningQA[];
  applications: JobApplication[];
  onRefresh: () => Promise<void>;
  onOpenProfile: () => void;
}

type EvalFilter = 'all' | 'eligible' | 'blocked' | 'priority1';

const WEIGHT_BARS: Array<{
  key: keyof JobIntelligenceResult['breakdown'];
  label: string;
  max: number;
}> = [
  { key: 'technicalSkills', label: 'Skills', max: 30 },
  { key: 'experience', label: 'Experience', max: 20 },
  { key: 'jobTitleRelevance', label: 'Title Fit', max: 15 },
  { key: 'salary', label: 'Salary', max: 15 },
  { key: 'location', label: 'Location', max: 10 },
  { key: 'education', label: 'Education', max: 10 },
];

export function IntelligenceHubView({
  userId,
  profile,
  qaBank,
  applications,
  onRefresh,
  onOpenProfile,
}: IntelligenceHubViewProps) {
  const [orchState, setOrchState] = useState<OrchestratorStateResponse | null>(null);
  const [loadingOrch, setLoadingOrch] = useState(true);
  const [orchError, setOrchError] = useState<string | null>(null);
  const [runningCycle, setRunningCycle] = useState(false);
  const [runningTest, setRunningTest] = useState(false);
  const [actionBanner, setActionBanner] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<{
    run: AutomationRun;
    results: TestWorkflowResultItem[];
  } | null>(null);
  const [filter, setFilter] = useState<EvalFilter>('all');
  const [approvalVersion, setApprovalVersion] = useState(0);

  const loadOrchestratorState = useCallback(async () => {
    setLoadingOrch(true);
    setOrchError(null);
    try {
      const res = await fetch('/api/orchestrator/state');
      if (!res.ok) throw new Error('Failed to load orchestrator state.');
      const data = (await res.json()) as OrchestratorStateResponse;
      setOrchState(data);
    } catch {
      setOrchError('Could not load orchestrator status right now. Tap Refresh to retry.');
    } finally {
      setLoadingOrch(false);
    }
  }, []);

  useEffect(() => {
    void loadOrchestratorState();
  }, [loadOrchestratorState]);

  const handleRunCycle = async () => {
    setRunningCycle(true);
    setActionBanner(null);
    setOrchError(null);
    try {
      const res = await fetch('/api/orchestrator/run-cycle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ experienceYears: Number(profile?.totalExperienceYears ?? 3.2) }),
      });
      const data = (await res.json()) as { ok?: boolean; run?: AutomationRun; error?: string };
      if (!res.ok || !data.run) throw new Error(data.error || 'Cycle failed.');
      setActionBanner(data.run.summary);
      await Promise.all([loadOrchestratorState(), onRefresh()]);
    } catch (err) {
      setOrchError(err instanceof Error ? err.message : 'Could not run automation cycle.');
    } finally {
      setRunningCycle(false);
    }
  };

  const handleRunTestWorkflow = async () => {
    setRunningTest(true);
    setActionBanner(null);
    setOrchError(null);
    try {
      const res = await fetch('/api/orchestrator/test-workflow', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ experienceYears: Number(profile?.totalExperienceYears ?? 3.2) }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        run?: AutomationRun;
        results?: TestWorkflowResultItem[];
        error?: string;
      };
      if (!res.ok || !data.run || !data.results) {
        throw new Error(data.error || 'Test workflow failed.');
      }
      setTestResults({ run: data.run, results: data.results });
      setActionBanner(data.run.summary);
      await loadOrchestratorState();
    } catch (err) {
      setOrchError(err instanceof Error ? err.message : 'Could not run test workflow.');
    } finally {
      setRunningTest(false);
    }
  };

  const handleApproveExactPackage = (appId: string, contentHash: string) => {
    storeApprovalHash(userId, appId, contentHash);
    setApprovalVersion((v) => v + 1);
  };

  const evaluated = useMemo(() => {
    return applications
      .map((app) => ({
        app,
        intel: evaluateJobIntelligence(app, profile),
        storedHash: getStoredApprovalHash(userId, app.id),
      }))
      .sort((a, b) => {
        if (a.intel.eligible !== b.intel.eligible) return a.intel.eligible ? -1 : 1;
        return b.intel.breakdown.total - a.intel.breakdown.total;
      });
    // approvalVersion intentionally triggers re-read from localStorage after approving
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [applications, profile, userId, approvalVersion]);

  const kpis = useMemo(() => {
    const total = evaluated.length;
    const eligible = evaluated.filter((e) => e.intel.eligible).length;
    const blocked = total - eligible;
    const priority1 = evaluated.filter(
      (e) => e.intel.eligible && e.intel.priority === 'Priority 1'
    ).length;
    const avgScore =
      total > 0
        ? Math.round(
            evaluated.reduce((sum, e) => sum + e.intel.breakdown.total, 0) / total
          )
        : 0;
    return { total, eligible, blocked, priority1, avgScore };
  }, [evaluated]);

  const filteredEvaluated = useMemo(() => {
    if (filter === 'eligible') return evaluated.filter((e) => e.intel.eligible);
    if (filter === 'blocked') return evaluated.filter((e) => !e.intel.eligible);
    if (filter === 'priority1') {
      return evaluated.filter((e) => e.intel.eligible && e.intel.priority === 'Priority 1');
    }
    return evaluated;
  }, [evaluated, filter]);

  const nextHourNumber = useMemo(() => {
    const match = orchState?.nextIstCycle.match(/^(\d{2}):00/);
    return match ? Number(match[1]) : null;
  }, [orchState]);

  const scheduleHours = orchState?.scheduleIstHours ?? [...JOBPILOT_CONFIG.scheduleIstHours];

  return (
    <div className="space-y-6">
      {/* Real Gemini AI Agent Studio — Deep Job Analysis & Screening Q&A Solver */}
      <AIAgentStudio
        userId={userId}
        profile={profile}
        qaBank={qaBank}
        applications={applications}
        onRefresh={onRefresh}
        onAuditUpdated={loadOrchestratorState}
        onOpenProfile={onOpenProfile}
      />

      {/* Top Orchestrator & 8x Daily IST Scheduler Card */}
      <section className="bg-white border border-[#E2E8F0] rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-[#0F172A]">
              JobPilot AI Orchestrator
            </h2>
            <p className="text-xs text-[#64748B]">
              {orchState ? (
                <>
                  Current time:{' '}
                  <span className="font-mono font-medium text-[#0F172A]">
                    {orchState.currentIstTime}
                  </span>{' '}
                  · Next automatic cycle:{' '}
                  <span className="font-medium text-[#1D4ED8]">
                    {orchState.nextIstCycle}
                  </span>
                </>
              ) : (
                'Checking Asia/Kolkata scheduler status...'
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleRunCycle}
              disabled={runningCycle}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-[#1D4ED8] text-white text-xs font-medium hover:bg-[#1E40AF] disabled:opacity-60 transition-colors"
            >
              <Play className="w-3.5 h-3.5" />
              {runningCycle ? 'Running cycle...' : 'Run Full Cycle Now'}
            </button>

            <button
              type="button"
              onClick={handleRunTestWorkflow}
              disabled={runningTest}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-white border border-[#CBD5E1] text-[#0F172A] text-xs font-medium hover:bg-[#F8FAFC] disabled:opacity-60 transition-colors"
            >
              <FlaskConical className="w-3.5 h-3.5 text-[#1D4ED8]" />
              {runningTest ? 'Testing...' : 'Run Test Workflow'}
            </button>

            <button
              type="button"
              onClick={() => void loadOrchestratorState()}
              disabled={loadingOrch}
              aria-label="Refresh orchestrator"
              className="p-2 rounded-md border border-[#E2E8F0] text-[#475569] hover:text-[#0F172A] hover:bg-[#F8FAFC] transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingOrch ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {/* 8x Daily IST Cycle Strip */}
        <div className="grid grid-cols-4 sm:grid-cols-8 gap-2">
          {scheduleHours.map((h) => {
            const label = `${String(h).padStart(2, '0')}:00`;
            const isNext = nextHourNumber === h;
            return (
              <div
                key={h}
                className={`rounded-md border px-2 py-2 text-center ${
                  isNext
                    ? 'bg-[#EFF6FF] border-[#93C5FD] text-[#1D4ED8]'
                    : 'bg-[#F8FAFC] border-[#E2E8F0] text-[#475569]'
                }`}
              >
                <div className="text-xs font-mono font-semibold tabular-nums">{label}</div>
                <div className="text-[10px] text-[#64748B]">
                  {isNext ? 'Next IST' : 'IST'}
                </div>
              </div>
            );
          })}
        </div>

        {actionBanner && (
          <div className="px-3.5 py-2.5 rounded-md bg-[#F0FDF4] border border-[#BBF7D0] text-xs text-[#15803D]">
            {actionBanner}
          </div>
        )}

        {orchError && (
          <div className="px-3.5 py-2.5 rounded-md bg-[#FEF2F2] border border-[#FECACA] text-xs text-[#B91C1C]">
            {orchError}
          </div>
        )}
      </section>

      {/* Search Configuration Strip */}
      <section className="bg-white border border-[#E2E8F0] rounded-lg p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <h3 className="text-sm font-semibold text-[#0F172A]">
            Job-Search Configuration
          </h3>
          <button
            type="button"
            onClick={onOpenProfile}
            className="text-xs font-medium text-[#1D4ED8] hover:underline"
          >
            Edit real profile ({profile?.totalExperienceYears ?? 0} yrs verified)
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-3 text-xs">
          <div>
            <span className="text-[#64748B]">Target roles</span>
            <p className="font-medium text-[#0F172A] mt-0.5">
              {JOBPILOT_CONFIG.targetRoles.join(', ')}
            </p>
          </div>
          <div>
            <span className="text-[#64748B]">Locations</span>
            <p className="font-medium text-[#0F172A] mt-0.5">
              {JOBPILOT_CONFIG.locations.join(', ')}
            </p>
          </div>
          <div>
            <span className="text-[#64748B]">Expected salary</span>
            <p className="font-medium text-[#0F172A] mt-0.5">
              {JOBPILOT_CONFIG.expectedSalaryLabel}
            </p>
          </div>
          <div>
            <span className="text-[#64748B]">Experience filter</span>
            <p className="font-medium text-[#0F172A] mt-0.5">
              {JOBPILOT_CONFIG.experienceFilterYears}+ years (filter only — never fabricated)
            </p>
          </div>
          <div>
            <span className="text-[#64748B]">Schedule & timezone</span>
            <p className="font-medium text-[#0F172A] mt-0.5">
              Every {JOBPILOT_CONFIG.searchIntervalHours} hours · {JOBPILOT_CONFIG.timezone}
            </p>
          </div>
          <div>
            <span className="text-[#64748B]">Submission policy</span>
            <p className="font-medium text-[#0F172A] mt-0.5">
              Explicit approval locked to content hash
            </p>
          </div>
        </div>
      </section>

      {/* Analytics KPI Strip */}
      <section className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        {[
          { label: 'Evaluated', value: kpis.total, color: 'text-[#0F172A]' },
          { label: 'Eligible', value: kpis.eligible, color: 'text-[#15803D]' },
          { label: 'Priority 1 (90+)', value: kpis.priority1, color: 'text-[#1D4ED8]' },
          { label: 'Blocked Ineligible', value: kpis.blocked, color: 'text-[#B91C1C]' },
          { label: 'Avg Match', value: `${kpis.avgScore}/100`, color: 'text-[#0F172A]' },
        ].map((item) => (
          <div
            key={item.label}
            className="bg-white border border-[#E2E8F0] rounded-lg px-4 py-3"
          >
            <div className="text-[11px] text-[#64748B]">{item.label}</div>
            <div className={`text-xl font-semibold tabular-nums mt-0.5 ${item.color}`}>
              {item.value}
            </div>
          </div>
        ))}
      </section>

      {/* Sample Test Workflow Verification Panel (Phase 13) */}
      {testResults && (
        <section className="bg-white border border-[#BFDBFE] rounded-lg p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-[#0F172A]">
                Test Workflow Results (Sample Fixtures — No Live Portals Touched)
              </h3>
              <p className="text-xs text-[#64748B] mt-0.5">{testResults.run.summary}</p>
            </div>
            <button
              type="button"
              onClick={() => setTestResults(null)}
              className="text-xs text-[#64748B] hover:text-[#0F172A]"
            >
              Dismiss
            </button>
          </div>

          <div className="divide-y divide-[#E2E8F0] border border-[#E2E8F0] rounded-md">
            {testResults.results.map((item) => (
              <div
                key={item.id}
                className="p-3 flex flex-wrap items-center justify-between gap-3 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-medium text-[#0F172A]">
                    {item.role} · {item.company}
                  </div>
                  <div className="text-[#64748B] mt-0.5">
                    {item.location} · {item.salaryRange} · {item.eligibilityNote}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <span
                    className={`px-2 py-0.5 rounded font-medium ${
                      item.eligible
                        ? 'bg-[#F0FDF4] text-[#15803D]'
                        : 'bg-[#FEF2F2] text-[#B91C1C]'
                    }`}
                  >
                    {item.eligible ? 'Eligible' : 'Blocked'}
                  </span>
                  <span className="font-mono text-[11px] text-[#475569]">
                    #{item.originalHash}
                  </span>
                  <span className="text-[#15803D] font-medium">
                    {item.tamperInvalidated ? 'Tamper-invalidated OK' : 'Check failed'}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 100-Point Match & Separate Mandatory Eligibility Evaluation */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-[#0F172A]">
              Match Matrix & Approval Center
            </h3>
            <p className="text-xs text-[#64748B]">
              Mandatory eligibility is enforced separately from the 100-point score. Editing
              resume, answers, or destination URL invalidates approval automatically.
            </p>
          </div>

          <div className="flex items-center gap-1.5 text-xs">
            {(
              [
                { id: 'all', label: `All (${kpis.total})` },
                { id: 'eligible', label: `Eligible (${kpis.eligible})` },
                { id: 'priority1', label: `Priority 1 (${kpis.priority1})` },
                { id: 'blocked', label: `Blocked (${kpis.blocked})` },
              ] as Array<{ id: EvalFilter; label: string }>
            ).map((btn) => (
              <button
                key={btn.id}
                type="button"
                onClick={() => setFilter(btn.id)}
                className={`px-2.5 py-1.5 rounded-md border font-medium transition-colors whitespace-nowrap ${
                  filter === btn.id
                    ? 'bg-[#EFF6FF] border-[#93C5FD] text-[#1D4ED8]'
                    : 'bg-white border-[#E2E8F0] text-[#475569] hover:bg-[#F8FAFC]'
                }`}
              >
                {btn.label}
              </button>
            ))}
          </div>
        </div>

        {filteredEvaluated.length === 0 ? (
          <div className="bg-white border border-[#E2E8F0] rounded-lg p-8 text-center space-y-2">
            <p className="text-sm font-medium text-[#0F172A]">
              No applications match this filter yet
            </p>
            <p className="text-xs text-[#64748B]">
              Discover jobs in the Agent tab to evaluate them here, or click Run Test
              Workflow above to verify deduplication, eligibility gating, and approval
              hashing on safe sample jobs.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {filteredEvaluated.map(({ app, intel, storedHash }) => {
              const isApprovedValid = Boolean(storedHash && storedHash === intel.contentHash);
              const isApprovalInvalidated = Boolean(
                storedHash && storedHash !== intel.contentHash
              );

              return (
                <article
                  key={app.id}
                  className="bg-white border border-[#E2E8F0] rounded-lg p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <h4 className="text-sm font-semibold text-[#0F172A]">
                          {app.role}
                        </h4>
                        <span className="text-xs text-[#64748B]">· {app.company}</span>
                      </div>
                      <p className="text-xs text-[#64748B]">
                        {app.location || 'Location not listed'} · {app.platform.toUpperCase()} ·{' '}
                        {intel.salaryFitLabel}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <div className="text-right pr-2 border-r border-[#E2E8F0]">
                        <div className="text-lg font-semibold font-mono tabular-nums text-[#0F172A] leading-none">
                          {intel.breakdown.total}
                          <span className="text-xs font-normal text-[#64748B]">/100</span>
                        </div>
                        <div className="text-[11px] font-medium text-[#1D4ED8] mt-0.5">
                          {intel.priority}
                        </div>
                      </div>

                      <div
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-medium ${
                          intel.eligible
                            ? 'bg-[#F0FDF4] text-[#15803D]'
                            : 'bg-[#FEF2F2] text-[#B91C1C]'
                        }`}
                      >
                        {intel.eligible ? (
                          <CheckCircle2 className="w-3.5 h-3.5" />
                        ) : (
                          <XCircle className="w-3.5 h-3.5" />
                        )}
                        {intel.eligible ? 'ELIGIBLE' : 'NOT ELIGIBLE'}
                      </div>
                    </div>
                  </div>

                  {/* 6-Category Weighted Score Bars */}
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
                    {WEIGHT_BARS.map(({ key, label, max }) => {
                      const val = intel.breakdown[key];
                      const pct = Math.max(0, Math.min(100, Math.round((val / max) * 100)));
                      return (
                        <div key={key} className="space-y-1">
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="text-[#64748B]">{label}</span>
                            <span className="font-mono font-medium text-[#0F172A] tabular-nums">
                              {val}/{max}
                            </span>
                          </div>
                          <div className="h-1.5 rounded-full bg-[#F1F5F9] overflow-hidden">
                            <div
                              className={`h-full rounded-full ${
                                pct >= 80
                                  ? 'bg-[#15803D]'
                                  : pct >= 55
                                  ? 'bg-[#1D4ED8]'
                                  : 'bg-[#B45309]'
                              }`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Separate Eligibility Block Reasons */}
                  {!intel.eligible && intel.eligibilityReasons.length > 0 && (
                    <div className="px-3 py-2 rounded-md bg-[#FEF2F2] border border-[#FECACA] text-xs text-[#B91C1C] space-y-1">
                      {intel.eligibilityReasons.map((reason) => (
                        <div key={reason} className="flex items-start gap-1.5">
                          <ShieldAlert className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                          <span>{reason}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Missing-Information Warnings */}
                  {intel.missingInfoWarnings.length > 0 && (
                    <div className="px-3 py-2 rounded-md bg-[#FFFBEB] border border-[#FDE68A] text-xs text-[#B45309] flex items-start gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>
                        Missing info: {intel.missingInfoWarnings.join(' · ')}
                      </span>
                    </div>
                  )}

                  {/* Matched / Missing Skills */}
                  {(intel.matchedSkills.length > 0 || intel.missingSkills.length > 0) && (
                    <div className="text-xs text-[#475569] flex flex-wrap gap-x-4 gap-y-1">
                      {intel.matchedSkills.length > 0 && (
                        <span>
                          <span className="font-medium text-[#15803D]">Matched:</span>{' '}
                          {intel.matchedSkills.slice(0, 8).join(', ')}
                        </span>
                      )}
                      {intel.missingSkills.length > 0 && (
                        <span>
                          <span className="font-medium text-[#B45309]">Missing:</span>{' '}
                          {intel.missingSkills.slice(0, 6).join(', ')}
                        </span>
                      )}
                    </div>
                  )}

                  {/* Content-Hashed Approval Integrity Row */}
                  <div className="pt-2.5 border-t border-[#E2E8F0] flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-mono text-[11px] text-[#64748B]">
                        Hash #{intel.contentHash}
                      </span>
                      {isApprovedValid && (
                        <span className="inline-flex items-center gap-1 text-[#15803D] font-medium">
                          <ShieldCheck className="w-3.5 h-3.5" />
                          Approval Valid
                        </span>
                      )}
                      {isApprovalInvalidated && (
                        <span className="inline-flex items-center gap-1 text-[#B91C1C] font-medium">
                          <ShieldAlert className="w-3.5 h-3.5" />
                          Approval Invalidated — content changed
                        </span>
                      )}
                      {!storedHash && (
                        <span className="text-[#64748B]">Awaiting explicit approval</span>
                      )}
                    </div>

                    <div className="flex items-center gap-2">
                      {app.jobUrl && (
                        <a
                          href={app.jobUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-[#E2E8F0] text-xs font-medium text-[#334155] hover:bg-[#F8FAFC]"
                        >
                          Official URL
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}

                      {intel.eligible ? (
                        <button
                          type="button"
                          onClick={() => handleApproveExactPackage(app.id, intel.contentHash)}
                          className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                            isApprovedValid
                              ? 'bg-[#F0FDF4] border border-[#BBF7D0] text-[#15803D]'
                              : 'bg-[#1D4ED8] text-white hover:bg-[#1E40AF]'
                          }`}
                        >
                          {isApprovedValid
                            ? 'Approved (Locked)'
                            : isApprovalInvalidated
                            ? 'Re-approve Updated Package'
                            : 'Approve Exact Package'}
                        </button>
                      ) : (
                        <span className="px-2.5 py-1.5 rounded-md bg-[#F8FAFC] border border-[#E2E8F0] text-xs text-[#64748B]">
                          Approval blocked
                        </span>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Job Sources & Connections */}
      <section className="bg-white border border-[#E2E8F0] rounded-lg p-5 space-y-3">
        <div>
          <h3 className="text-sm font-semibold text-[#0F172A]">
            Job Sources & Authorized Connections
          </h3>
          <p className="text-xs text-[#64748B]">
            No CAPTCHA bypass or unauthorized scraping. Blocked portals remain companion-only
            inside your signed-in Android app.
          </p>
        </div>

        <div className="divide-y divide-[#E2E8F0] border border-[#E2E8F0] rounded-md">
          {(orchState?.sources ?? []).map((src) => (
            <div
              key={src.id}
              className="p-3 flex flex-wrap items-start justify-between gap-2 text-xs"
            >
              <div className="space-y-0.5 min-w-0">
                <div className="font-medium text-[#0F172A]">{src.name}</div>
                <div className="text-[#64748B]">{src.accessMode}</div>
                <div className="text-[#475569]">{src.note}</div>
              </div>
              <span
                className={`px-2 py-0.5 rounded font-medium shrink-0 ${
                  src.authorized
                    ? 'bg-[#F0FDF4] text-[#15803D]'
                    : 'bg-[#FFFBEB] text-[#B45309]'
                }`}
              >
                {src.authorized ? 'Authorized' : 'Companion only'}
              </span>
            </div>
          ))}
        </div>
      </section>

      {/* Agent Activity Audit Log & Notifications */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="bg-white border border-[#E2E8F0] rounded-lg p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-[#0F172A]">
              Agent Activity & Audit Trail
            </h3>
            <span className="text-[11px] text-[#64748B]">
              {orchState?.auditLogs.length ?? 0} event(s)
            </span>
          </div>

          {(orchState?.auditLogs.length ?? 0) === 0 ? (
            <p className="text-xs text-[#64748B]">
              Run a cycle or the Phase 13 test workflow to inspect the 10-agent audit log.
            </p>
          ) : (
            <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
              {orchState?.auditLogs.map((entry) => (
                <div
                  key={entry.id}
                  className="p-2.5 rounded-md bg-[#F8FAFC] border border-[#E2E8F0] text-xs space-y-0.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`font-semibold ${
                        entry.level === 'blocked'
                          ? 'text-[#B91C1C]'
                          : entry.level === 'warn'
                          ? 'text-[#B45309]'
                          : 'text-[#0F172A]'
                      }`}
                    >
                      {entry.agent} · {entry.action}
                    </span>
                    <span className="font-mono text-[10px] text-[#64748B] shrink-0">
                      {entry.ts}
                    </span>
                  </div>
                  <p className="text-[#475569]">{entry.detail}</p>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="bg-white border border-[#E2E8F0] rounded-lg p-5 space-y-3">
          <div className="flex items-center gap-1.5">
            <Bell className="w-4 h-4 text-[#1D4ED8]" />
            <h3 className="text-sm font-semibold text-[#0F172A]">
              Automation Runs & Notifications
            </h3>
          </div>

          {(orchState?.automationRuns.length ?? 0) === 0 ? (
            <p className="text-xs text-[#64748B]">
              Scheduled IST cycles and manual runs will appear here once completed.
            </p>
          ) : (
            <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
              {orchState?.automationRuns.map((run) => (
                <div
                  key={run.id}
                  className="p-2.5 rounded-md bg-[#F8FAFC] border border-[#E2E8F0] text-xs space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1 font-semibold text-[#0F172A]">
                      <Clock className="w-3 h-3 text-[#1D4ED8]" />
                      {run.trigger === 'scheduled_ist'
                        ? 'Scheduled IST'
                        : run.trigger === 'test_workflow'
                        ? 'Test Workflow'
                        : 'Manual Cycle'}{' '}
                      · {run.istSlot}
                    </span>
                    <span className="text-[11px] font-medium text-[#15803D]">
                      {run.status}
                    </span>
                  </div>
                  <p className="text-[#475569]">{run.summary}</p>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Honest Runtime Boundary Note */}
      <section className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg p-4 text-xs text-[#475569] leading-relaxed">
        <span className="font-semibold text-[#0F172A]">Active runtime vs. external blueprint:</span>{' '}
        This workspace runs live on React + Vite + Express + Firebase Firestore + Gemini +
        the Android v4.2 companion app (with in-process IST scheduling and audit logging).
        External services from the full monorepo plan—NestJS, PostgreSQL/Prisma, Supabase
        Auth/Storage, Redis/BullMQ, Vercel/AWS ECS, OpenAI, and Sentry—are not provisioned
        in this runtime and can be wired separately if you deploy that cloud infrastructure.
      </section>
    </div>
  );
}
