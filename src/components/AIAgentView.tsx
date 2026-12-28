import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Play,
  RefreshCw,
  Smartphone,
  Sparkles,
  Square,
} from 'lucide-react';
import {
  buildAutoFilledFields,
  buildTailoredCoverLetter,
  detectPlatformFromUrl,
  isSafeHttpUrl,
} from '../lib/autoFill';
import {
  approveApplication,
  createApplication,
  markApplicationSubmitted,
} from '../lib/firestoreService';
import { ATTACHED_RESUME_FILENAME, ATTACHED_RESUME_PUBLIC_URL } from '../lib/sampleData';
import type {
  CandidateProfile,
  JobApplication,
  JobPlatform,
  ScreeningQA,
  WorkplaceType,
} from '../types';
import { PLATFORM_LABELS } from '../types';

const DEFAULT_WORKER_URL = 'http://127.0.0.1:4123';

interface LiveFetchedJob {
  id?: string;
  company: string;
  role: string;
  platform: JobPlatform;
  applyMode?: 'easy_apply' | 'company_website';
  atsProvider?: string;
  jobUrl: string;
  location: string;
  workplaceType?: WorkplaceType;
  salaryRange?: string;
  jobDescription?: string;
}

interface AgentTraceItem {
  id: string;
  ts: string;
  phase:
    | 'OBSERVE'
    | 'THINK'
    | 'FILL'
    | 'DROPDOWN'
    | 'FIX'
    | 'CLICK'
    | 'VERIFY'
    | 'PAUSED'
    | 'DONE'
    | 'BLOCKED';
  target: string;
  value: string;
  reason: string;
  source: 'gemini' | 'phone' | 'worker' | 'local';
  jobCompany?: string;
}

interface PlannedAnswer {
  field: string;
  value: string;
  reasoning: string;
}

interface JobPlanResult {
  atsLabel: string;
  blocker: string;
  summary: string;
  answers: PlannedAnswer[];
  coverLetter: string;
  aiModel: string;
}

interface WorkerReceipt {
  applicationId: string;
  company: string;
  role: string;
  platform: JobPlatform;
  location?: string;
  jobUrl: string;
  submittedAt: string;
  confirmationRef?: string;
}

interface WorkerStatus {
  online: boolean;
  paired: boolean;
  busy?: boolean;
  message?: string;
  appliedCount?: number;
  skippedCount?: number;
  receipts?: WorkerReceipt[];
  logs?: string[];
  screenshotDataUrl?: string;
}

interface AIAgentViewProps {
  userId: string;
  profile: CandidateProfile | null;
  qaBank: ScreeningQA[];
  applications: JobApplication[];
  agentToken: string;
  onSetAgentToken: (token: string) => void;
  onRefresh: () => Promise<void>;
  onOpenProfile: () => void;
  onOpenJobs: () => void;
}

function getOrCreateSyncToken(userId: string): string {
  const key = `applypilot_sync_token_${userId}`;
  try {
    const existing = localStorage.getItem(key);
    if (existing && /^[A-Za-z0-9_-]{24,128}$/.test(existing)) return existing;
    const bytes = new Uint8Array(18);
    crypto.getRandomValues(bytes);
    const token = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    localStorage.setItem(key, token);
    return token;
  } catch {
    return `${userId.replace(/[^A-Za-z0-9]/g, '').slice(0, 12)}applypilot2026sync0000`;
  }
}

function normalizeJobUrl(raw: string): string {
  try {
    const u = new URL(raw.trim());
    u.hash = '';
    const keepParams = new Set(['jk', 'vjk', 'gh_jid']);
    const nextParams = new URLSearchParams();
    u.searchParams.forEach((v, k) => {
      if (keepParams.has(k.toLowerCase())) nextParams.set(k.toLowerCase(), v);
    });
    u.search = nextParams.toString() ? `?${nextParams.toString()}` : '';
    return u.toString().replace(/\/+$/, '').toLowerCase();
  } catch {
    return raw.trim().replace(/\/+$/, '').toLowerCase();
  }
}

function normalizeWorkerUrl(raw: string): string | null {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    const host = u.hostname.toLowerCase();
    const isLocal = host === 'localhost' || host === '127.0.0.1';
    if (u.protocol === 'https:' || (u.protocol === 'http:' && isLocal)) {
      return `${u.origin}${u.pathname === '/' ? '' : u.pathname}`.replace(/\/+$/, '');
    }
    return null;
  } catch {
    return null;
  }
}

function downloadTextFile(filename: string, content: string, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

const PORTAL_OPTIONS: Array<{ id: JobPlatform; label: string }> = [
  { id: 'naukri', label: 'Naukri' },
  { id: 'linkedin', label: 'LinkedIn' },
  { id: 'indeed', label: 'Indeed' },
  { id: 'company', label: 'Company Sites' },
];

function phaseStyle(phase: AgentTraceItem['phase']): string {
  if (phase === 'DONE' || phase === 'VERIFY') return 'text-[#15803D]';
  if (phase === 'PAUSED' || phase === 'FIX') return 'text-[#B45309]';
  if (phase === 'BLOCKED') return 'text-[#B91C1C]';
  return 'text-[#1D4ED8]';
}

export function AIAgentView({
  userId,
  profile,
  qaBank,
  applications,
  agentToken,
  onSetAgentToken,
  onRefresh,
  onOpenProfile,
  onOpenJobs,
}: AIAgentViewProps) {
  const [keywords, setKeywords] = useState(
    'React.js, Frontend, UI Developer, Next.js, TypeScript'
  );
  const [locationFilter, setLocationFilter] = useState('south_india_remote');
  const [portals, setPortals] = useState<JobPlatform[]>([
    'naukri',
    'linkedin',
    'indeed',
    'company',
  ]);
  const [queuePortalFilter, setQueuePortalFilter] = useState<'all' | JobPlatform>('all');
  const [searchRound, setSearchRound] = useState<number>(() => {
    try {
      return Number(localStorage.getItem(`applypilot_search_round_${userId}`) || '0') || 0;
    } catch {
      return 0;
    }
  });
  const [autoSubmit, setAutoSubmit] = useState(true);

  const [syncToken] = useState<string>(() => getOrCreateSyncToken(userId));
  const [aiReady, setAiReady] = useState<boolean | null>(null);
  const [syncStatus, setSyncStatus] = useState('Connecting sync...');
  const [trace, setTrace] = useState<AgentTraceItem[]>([]);
  const [jobPlans, setJobPlans] = useState<Record<string, JobPlanResult>>({});
  const [planningJobId, setPlanningJobId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [showDevices, setShowDevices] = useState(false);
  const [showDesktopWorker, setShowDesktopWorker] = useState(false);
  const [workerUrl, setWorkerUrl] = useState<string>(() => {
    try {
      return localStorage.getItem('applypilot_worker_url') || DEFAULT_WORKER_URL;
    } catch {
      return DEFAULT_WORKER_URL;
    }
  });
  const [workerUrlInput, setWorkerUrlInput] = useState(workerUrl);
  const [tokenInput, setTokenInput] = useState(agentToken);
  const [workerStatus, setWorkerStatus] = useState<WorkerStatus | null>(null);

  const [busyAction, setBusyAction] = useState(false);
  const [downloadingWorker, setDownloadingWorker] = useState(false);
  const [downloadingAndroid, setDownloadingAndroid] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  const syncingRef = useRef(false);
  const syncedAppliedUrlsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    setTokenInput(agentToken);
  }, [agentToken]);

  const knownAppsByUrl = useMemo(() => {
    const map = new Map<string, JobApplication>();
    for (const app of applications) {
      if (app.jobUrl) map.set(normalizeJobUrl(app.jobUrl), app);
    }
    return map;
  }, [applications]);

  const queuedJobs = useMemo(
    () =>
      applications.filter(
        (a) =>
          ['approved', 'pending_approval', 'changes_requested', 'draft'].includes(a.status) &&
          isSafeHttpUrl(a.jobUrl)
      ),
    [applications]
  );

  const visibleQueuedJobs = useMemo(
    () =>
      queuePortalFilter === 'all'
        ? queuedJobs
        : queuedJobs.filter((j) => j.platform === queuePortalFilter),
    [queuePortalFilter, queuedJobs]
  );

  const queuePortalCounts = useMemo(
    () => ({
      naukri: queuedJobs.filter((j) => j.platform === 'naukri').length,
      indeed: queuedJobs.filter((j) => j.platform === 'indeed').length,
      linkedin: queuedJobs.filter((j) => j.platform === 'linkedin').length,
      company: queuedJobs.filter((j) => j.platform === 'company').length,
    }),
    [queuedJobs]
  );

  const appliedCount = useMemo(
    () =>
      applications.filter((a) =>
        ['submitted', 'screening', 'assessment', 'interview', 'offer'].includes(a.status)
      ).length,
    [applications]
  );

  const buildProfilePayload = useCallback(
    () =>
      profile
        ? {
            fullName: profile.fullName,
            email: profile.email,
            phone: profile.phone,
            currentLocation: profile.currentLocation,
            preferredLocations: profile.preferredLocations,
            totalExperienceYears: profile.totalExperienceYears,
            currentCompany: profile.currentCompany,
            currentTitle: profile.currentTitle,
            currentCtc: profile.currentCtc,
            expectedCtc: profile.expectedCtc,
            noticePeriodDays: profile.noticePeriodDays,
            highestDegree: profile.highestDegree,
            university: profile.university,
            graduationYear: profile.graduationYear,
            skillsText: profile.skillsText,
            resumeText: profile.resumeText,
            linkedinUrl: profile.linkedinUrl,
            githubUrl: profile.githubUrl,
            willingToRelocate: profile.willingToRelocate,
            requiresSponsorship: profile.requiresSponsorship,
          }
        : {},
    [profile]
  );

  // Check Gemini live brain status once on mount
  useEffect(() => {
    fetch('/api/agent/status')
      .then((r) => r.json())
      .then((d) => setAiReady(Boolean(d.aiReady)))
      .catch(() => setAiReady(false));
  }, []);

  // Bidirectional sync with /api/agent/sync so Web Preview & Android APK share exact same data + live trace
  const syncWithServer = useCallback(
    async (extraTrace: AgentTraceItem[] = []) => {
      if (syncingRef.current || !syncToken) return;
      syncingRef.current = true;
      try {
        const res = await fetch('/api/agent/sync', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${syncToken}`,
          },
          body: JSON.stringify({
            origin: 'web',
            keywords,
            locationFilter,
            profile: buildProfilePayload(),
            jobs: applications.slice(0, 100).map((a) => ({
              id: a.id,
              company: a.company,
              role: a.role,
              platform: a.platform,
              jobUrl: a.jobUrl,
              location: a.location || 'India',
              status: ['submitted', 'screening', 'assessment', 'interview', 'offer'].includes(
                a.status
              )
                ? 'applied'
                : a.status === 'rejected' || a.status === 'withdrawn'
                ? 'skipped'
                : 'approved',
              source: 'ApplyPilot',
            })),
            trace: extraTrace.slice(0, 30),
          }),
        });
        if (!res.ok) {
          setSyncStatus('Sync offline');
          return;
        }
        const data = (await res.json()) as {
          jobs?: Array<{ jobUrl: string; status: string }>;
          trace?: AgentTraceItem[];
        };
        if (Array.isArray(data.trace)) {
          setTrace(data.trace.slice(0, 40));
        }

        // Reflect jobs applied on the Android Phone Agent directly back into Firestore!
        let pulledApplied = false;
        for (const rj of Array.isArray(data.jobs) ? data.jobs : []) {
          const urlKey = normalizeJobUrl(rj.jobUrl || '');
          if (
            (rj.status === 'applied' || rj.status === 'already_applied') &&
            urlKey &&
            !syncedAppliedUrlsRef.current.has(urlKey)
          ) {
            const match = knownAppsByUrl.get(urlKey);
            if (
              match &&
              !['submitted', 'screening', 'assessment', 'interview', 'offer'].includes(
                match.status
              )
            ) {
              syncedAppliedUrlsRef.current.add(urlKey);
              await markApplicationSubmitted(
                userId,
                match.id,
                `APK-${Date.now().toString().slice(-6)}`,
                'Submitted automatically by ApplyPilot Android Agent.'
              );
              pulledApplied = true;
            }
          }
        }
        if (pulledApplied) await onRefresh();

        const nowLabel = new Date().toLocaleTimeString('en-IN', {
          hour12: false,
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        });
        setSyncStatus(`Synced ${nowLabel}`);
      } catch {
        setSyncStatus('Sync offline');
      } finally {
        syncingRef.current = false;
      }
    },
    [applications, buildProfilePayload, keywords, knownAppsByUrl, locationFilter, onRefresh, syncToken, userId]
  );

  useEffect(() => {
    void syncWithServer();
    const t = window.setInterval(() => {
      void syncWithServer();
    }, 6000);
    return () => window.clearInterval(t);
  }, [syncWithServer]);

  const pollWorker = useCallback(
    async (overrideUrl?: string, overrideToken?: string) => {
      const target = normalizeWorkerUrl(overrideUrl ?? workerUrl);
      const tok = (overrideToken ?? agentToken).trim();
      if (!target) {
        setWorkerStatus(null);
        return null;
      }
      try {
        const headers: Record<string, string> = {};
        if (tok) headers.Authorization = `Bearer ${tok}`;
        const res = await fetch(`${target}/status`, {
          headers,
          signal: AbortSignal.timeout(2200),
        });
        if (!res.ok) {
          setWorkerStatus(null);
          return null;
        }
        const data = (await res.json()) as WorkerStatus;
        setWorkerStatus(data);
        return data;
      } catch {
        setWorkerStatus(null);
        return null;
      }
    },
    [agentToken, workerUrl]
  );

  useEffect(() => {
    void pollWorker();
    const timer = window.setInterval(() => void pollWorker(), workerStatus?.busy ? 2000 : 8000);
    return () => window.clearInterval(timer);
  }, [pollWorker, workerStatus?.busy]);

  const createReadyJob = useCallback(
    async (job: LiveFetchedJob): Promise<JobApplication> => {
      const detected = detectPlatformFromUrl(job.jobUrl);
      const platform = job.platform || detected.platform;
      const applyMode = job.applyMode || detected.applyMode;
      const atsProvider = job.atsProvider || detected.atsProvider;
      const filledFields = buildAutoFilledFields(platform, applyMode, profile, qaBank, []);
      const coverLetter = buildTailoredCoverLetter(job.company, job.role, profile);

      const newId = await createApplication(userId, {
        company: job.company || 'Employer',
        role: job.role || 'Frontend Developer',
        platform,
        applyMode,
        atsProvider,
        jobUrl: job.jobUrl,
        location: job.location || 'South India',
        workplaceType: job.workplaceType || 'hybrid',
        salaryRange: job.salaryRange || '',
        jobDescription: job.jobDescription || '',
        coverLetter,
        priority: 'high',
        filledFields,
        status: 'pending_approval',
      });

      await approveApplication(
        userId,
        newId,
        filledFields,
        coverLetter,
        'Queued for Autonomous AI Agent'
      );

      return {
        id: newId,
        ownerId: userId,
        company: job.company || 'Employer',
        role: job.role || 'Frontend Developer',
        platform,
        applyMode,
        atsProvider,
        jobUrl: job.jobUrl,
        location: job.location || 'South India',
        workplaceType: job.workplaceType || 'hybrid',
        salaryRange: job.salaryRange || '',
        jobDescription: job.jobDescription || '',
        coverLetter,
        status: 'approved',
        priority: 'high',
        filledFields,
        totalFieldsCount: filledFields.length,
        completedFieldsCount: filledFields.filter((f) => f.value.trim()).length,
      };
    },
    [profile, qaBank, userId]
  );

  const runGeminiPlanOnJob = useCallback(
    async (job: JobApplication): Promise<AgentTraceItem[]> => {
      setPlanningJobId(job.id);
      try {
        const res = await fetch('/api/agent/plan-application', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jobUrl: job.jobUrl,
            company: job.company,
            role: job.role,
            platform: job.platform,
            jobDescription: job.jobDescription || '',
            profile: buildProfilePayload(),
            qaBank: qaBank.slice(0, 20).map((q) => ({ question: q.question, answer: q.answer })),
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || 'AI Agent planning failed.');
        }
        const plan: JobPlanResult = {
          atsLabel: data.atsLabel || PLATFORM_LABELS[job.platform],
          blocker: data.blocker || 'none',
          summary: data.summary || '',
          answers: Array.isArray(data.answers) ? data.answers : [],
          coverLetter: data.coverLetter || '',
          aiModel: data.aiModel || 'gemini-helium',
        };
        setJobPlans((prev) => ({ ...prev, [job.id]: plan }));
        const newSteps: AgentTraceItem[] = Array.isArray(data.trace) ? data.trace : [];
        if (newSteps.length > 0) {
          setTrace((prev) => [...newSteps.slice().reverse(), ...prev].slice(0, 40));
          await syncWithServer(newSteps);
        }
        return newSteps;
      } finally {
        setPlanningJobId((prev) => (prev === job.id ? null : prev));
      }
    },
    [buildProfilePayload, qaBank, syncWithServer]
  );

  const handleFetchAndRunAgent = async () => {
    setBusyAction(true);
    setErrorMessage('');
    setStatusMessage(
      `Searching Naukri, Indeed, LinkedIn & Company boards (round #${searchRound + 1}, excluding ${knownAppsByUrl.size} already seen/applied)...`
    );
    try {
      const excludeUrls = Array.from(knownAppsByUrl.keys()).slice(-350);
      const fetchRes = await fetch('/api/jobs/fetch-live', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          keywords,
          locationFilter,
          portals,
          excludeUrls,
          searchRound,
          includeFintechBoards: portals.includes('company'),
          limit: 50,
        }),
      });
      let fetched: LiveFetchedJob[] = [];
      let breakdownText = '';
      if (fetchRes.ok) {
        const d = (await fetchRes.json()) as {
          jobs?: LiveFetchedJob[];
          portalCounts?: { naukri?: number; indeed?: number; linkedin?: number; company?: number };
        };
        fetched = (Array.isArray(d.jobs) ? d.jobs : []).filter(
          (j: LiveFetchedJob) => portals.includes(j.platform) && isSafeHttpUrl(j.jobUrl)
        );
        if (d.portalCounts) {
          const parts: string[] = [];
          if (d.portalCounts.naukri) parts.push(`Naukri: ${d.portalCounts.naukri}`);
          if (d.portalCounts.indeed) parts.push(`Indeed: ${d.portalCounts.indeed}`);
          if (d.portalCounts.linkedin) parts.push(`LinkedIn: ${d.portalCounts.linkedin}`);
          if (d.portalCounts.company) parts.push(`Company: ${d.portalCounts.company}`);
          breakdownText = parts.join(' · ');
        }
      }

      // Advance search round so next search queries fresh keywords & pages
      const nextRound = (searchRound + 1) % 20;
      setSearchRound(nextRound);
      try {
        localStorage.setItem(`applypilot_search_round_${userId}`, String(nextRound));
      } catch {
        // ignore storage errors
      }

      // IMPORTANT: Filter out already-known/applied URLs FIRST, THEN take up to 20 brand-new jobs
      const seen = new Set(Array.from(knownAppsByUrl.keys()));
      const unseenJobs = fetched.filter((j) => {
        const k = normalizeJobUrl(j.jobUrl);
        if (!k || seen.has(k)) return false;
        seen.add(k);
        return true;
      });
      const newlyAdded: JobApplication[] = [];
      for (const j of unseenJobs.slice(0, 20)) {
        newlyAdded.push(await createReadyJob(j));
      }
      if (newlyAdded.length > 0) await onRefresh();

      const targetJob = newlyAdded[0] || queuedJobs[0];
      if (targetJob) {
        await runGeminiPlanOnJob(targetJob);
        setStatusMessage(
          `Found ${newlyAdded.length} NEW unapplied job(s)${breakdownText ? ` (${breakdownText})` : ''}. AI Agent prepared ${targetJob.company} and synced everything to your phone.`
        );
      } else {
        setStatusMessage(
          `No brand-new unapplied jobs left on search round #${searchRound + 1}. Tap again to search the next keyword page.`
        );
      }

      if (workerStatus?.online && workerStatus?.paired && agentToken) {
        const target = normalizeWorkerUrl(workerUrl);
        if (target) {
          await fetch(`${target}/jobs/run`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${agentToken}`,
            },
            body: JSON.stringify({
              applications: [...newlyAdded, ...queuedJobs].slice(0, 20).map((a) => ({
                id: a.id,
                company: a.company,
                role: a.role,
                platform: a.platform,
                applyMode: a.applyMode,
                jobUrl: a.jobUrl,
                location: a.location,
                status: 'approved',
                filledFields: a.filledFields || [],
              })),
              autoSubmit,
              autoDiscover: true,
              profile: buildProfilePayload(),
            }),
          }).catch(() => undefined);
        }
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Agent run failed.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleRunSingleJob = async (job: JobApplication) => {
    setErrorMessage('');
    try {
      await runGeminiPlanOnJob(job);
      setStatusMessage(
        `Gemini AI Agent completed full page inspection & field plan for ${job.company}. Synced to your Android Phone Agent for automatic clicking & submission.`
      );
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Could not run AI agent on job.');
    }
  };

  const handleDownloadAndroidProject = async () => {
    setDownloadingAndroid(true);
    setErrorMessage('');
    try {
      const origin = window.location.origin;
      const res = await fetch('/api/automation/generate-android-zip', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          appOrigin: origin,
          aiServerUrl: origin.includes('ais-dev-') ? '' : origin,
          syncToken,
          profile: buildProfilePayload(),
          jobs: applications.slice(0, 40).map((j) => ({
            id: j.id,
            company: j.company,
            role: j.role,
            platform: j.platform,
            jobUrl: j.jobUrl,
            location: j.location,
            status: ['submitted', 'screening', 'assessment', 'interview', 'offer'].includes(
              j.status
            )
              ? 'applied'
              : 'approved',
          })),
        }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.error || 'Could not generate Android ZIP.');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'ApplyPilot-Android-Agent.zip';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setStatusMessage(
        `Downloaded ApplyPilot-Android-Agent.zip (v4.2) pre-loaded with your exact profile, ${Math.min(applications.length, 40)} synced job(s), and Device Sync Token.`
      );
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Android download failed.');
    } finally {
      setDownloadingAndroid(false);
    }
  };

  const handleDownloadWorker = async () => {
    setDownloadingWorker(true);
    try {
      const res = await fetch('/api/automation/generate-daemon', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          appOrigin: window.location.origin,
          resumeFileName: profile?.resumeFileName || ATTACHED_RESUME_FILENAME,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not generate worker.');
      downloadTextFile('applypilot-ai-agent.mjs', data.daemonScript, 'text/javascript;charset=utf-8');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Worker download failed.');
    } finally {
      setDownloadingWorker(false);
    }
  };

  const handleConnectWorker = async () => {
    const normalized = normalizeWorkerUrl(workerUrlInput);
    if (!normalized) {
      setErrorMessage('Enter an HTTPS URL or http://127.0.0.1:4123.');
      return;
    }
    setWorkerUrl(normalized);
    try {
      localStorage.setItem('applypilot_worker_url', normalized);
    } catch {
      // ignore
    }
    onSetAgentToken(tokenInput.trim());
    const st = await pollWorker(normalized, tokenInput.trim());
    if (st?.online && st?.paired) {
      setStatusMessage('Desktop Playwright Worker connected.');
    } else {
      setErrorMessage('Could not connect to Desktop Worker at that URL.');
    }
  };

  const handleStopWorker = async () => {
    const target = normalizeWorkerUrl(workerUrl);
    if (!target || !agentToken) return;
    await fetch(`${target}/decision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${agentToken}` },
      body: JSON.stringify({ action: 'stop' }),
    }).catch(() => undefined);
    setStatusMessage('Stop signal sent.');
  };

  const copyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  const togglePortal = (portalId: JobPlatform) => {
    setPortals((prev) =>
      prev.includes(portalId)
        ? prev.length > 1
          ? prev.filter((p) => p !== portalId)
          : prev
        : [...prev, portalId]
    );
  };

  const isPaired = Boolean(workerStatus?.online && workerStatus?.paired);
  const isBusy = Boolean(workerStatus?.busy);

  return (
    <div className="space-y-4 max-w-3xl">
      {/* 1. Candidate Strip (matches Android v4.0 exactly) */}
      <section className="bg-white border border-[#E2E8F0] rounded-lg px-4 py-3.5 sm:px-5 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-[#0F172A] truncate">
            {profile?.fullName || 'Candidate'} ·{' '}
            <span className="font-normal text-[#475569]">
              {profile?.totalExperienceYears ?? 3}+ yrs
            </span>
          </p>
          <p className="text-xs text-[#64748B] mt-0.5 truncate">
            {profile?.preferredLocations || 'Chennai, Bengaluru, Tamil Nadu, Kerala'} · Notice{' '}
            {profile?.noticePeriodDays ?? 30}d
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenProfile}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[#1D4ED8] hover:text-[#1E40AF] whitespace-nowrap shrink-0"
        >
          <FileText className="w-3.5 h-3.5" />
          Resume
        </button>
      </section>

      {/* 2. Honest 3-Column KPI Strip (identical to Android v4.0: Queued | Applied | Total) */}
      <section className="grid grid-cols-3 bg-white border border-[#E2E8F0] rounded-lg divide-x divide-[#E2E8F0]">
        <div className="p-3.5 sm:p-4">
          <p className="text-[11px] sm:text-xs text-[#64748B]">Queued</p>
          <p className="text-2xl font-semibold text-[#1D4ED8] tabular-nums mt-0.5">
            {queuedJobs.length}
          </p>
        </div>
        <div className="p-3.5 sm:p-4">
          <p className="text-[11px] sm:text-xs text-[#64748B]">Applied</p>
          <p className="text-2xl font-semibold text-[#15803D] tabular-nums mt-0.5">
            {appliedCount}
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenJobs}
          className="p-3.5 sm:p-4 text-left hover:bg-[#F8FAFC] transition-colors"
        >
          <p className="text-[11px] sm:text-xs text-[#64748B]">Total</p>
          <p className="text-2xl font-semibold text-[#0F172A] tabular-nums mt-0.5">
            {applications.length}
          </p>
        </button>
      </section>

      {/* 3. Autonomous AI Agent Control Card */}
      <section className="bg-white border border-[#E2E8F0] rounded-lg p-4 sm:p-6 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[#0F172A]">Autonomous AI Agent</h2>
            <p className="text-xs text-[#64748B] mt-0.5 leading-relaxed">
              Live Gemini agent reads job pages, reasons through every question from your resume, and syncs the exact same queue &amp; trace with your Android app.
            </p>
          </div>
          <div className="text-right shrink-0 space-y-0.5">
            <p
              className={`text-xs font-semibold whitespace-nowrap ${
                aiReady ? 'text-[#15803D]' : 'text-[#B45309]'
              }`}
            >
              {aiReady === null ? 'Checking AI...' : aiReady ? 'Gemini Live' : 'AI Offline'}
            </p>
            <p className="text-[11px] text-[#64748B] whitespace-nowrap">{syncStatus}</p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="block space-y-1">
            <span className="text-xs font-medium text-[#334155]">Role keywords</span>
            <input
              type="text"
              value={keywords}
              onChange={(e) => setKeywords(e.target.value)}
              className="w-full h-11 px-3 text-sm bg-white border border-[#CBD5E1] rounded-md text-[#0F172A]"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-xs font-medium text-[#334155]">Locations</span>
            <select
              value={locationFilter}
              onChange={(e) => setLocationFilter(e.target.value)}
              className="w-full h-11 px-3 text-sm bg-white border border-[#CBD5E1] rounded-md text-[#0F172A]"
            >
              <option value="south_india_remote">South India &amp; Remote</option>
              <option value="south_india">South India only</option>
              <option value="kerala_tn">Tamil Nadu &amp; Kerala</option>
              <option value="india">All India</option>
            </select>
          </label>
        </div>

        <div className="flex flex-wrap gap-x-4 gap-y-2">
          {PORTAL_OPTIONS.map((opt) => (
            <label
              key={opt.id}
              className="inline-flex items-center gap-2 text-xs sm:text-sm text-[#0F172A] cursor-pointer select-none"
            >
              <input
                type="checkbox"
                checked={portals.includes(opt.id)}
                onChange={() => togglePortal(opt.id)}
                className="w-4 h-4 rounded border-[#CBD5E1] text-[#1D4ED8]"
              />
              {opt.label}
            </label>
          ))}
        </div>

        <label className="flex items-start gap-2.5 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={autoSubmit}
            onChange={(e) => setAutoSubmit(e.target.checked)}
            className="mt-0.5 w-4 h-4 rounded border-[#CBD5E1] text-[#1D4ED8]"
          />
          <span className="text-xs text-[#334155]">
            <strong>Auto-apply &amp; submit without pausing</strong> — uses Gemini AI + your resume + dropdowns; pauses only on login, OTP, or CAPTCHA.
          </span>
        </label>

        <div className="flex flex-col sm:flex-row gap-2.5">
          {isBusy ? (
            <button
              type="button"
              onClick={handleStopWorker}
              className="w-full sm:flex-1 min-h-[48px] inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-medium bg-[#0F172A] text-white rounded-md"
            >
              <Square className="w-4 h-4" />
              Stop Agent
            </button>
          ) : (
            <button
              type="button"
              onClick={handleFetchAndRunAgent}
              disabled={busyAction}
              className="w-full sm:flex-1 min-h-[48px] inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-medium bg-[#1D4ED8] text-white rounded-md hover:bg-[#1E40AF] disabled:opacity-60"
            >
              {busyAction ? (
                <RefreshCw className="w-4 h-4 animate-spin" />
              ) : (
                <Play className="w-4 h-4" />
              )}
              {busyAction ? 'AI Agent Working...' : 'Find Jobs & Run AI Agent'}
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowDevices((v) => !v)}
            className="w-full sm:w-auto min-h-[48px] inline-flex items-center justify-center gap-1.5 px-4 py-3 text-xs font-medium bg-white border border-[#CBD5E1] text-[#0F172A] rounded-md hover:bg-[#F8FAFC] whitespace-nowrap"
          >
            <Smartphone className="w-4 h-4 text-[#1D4ED8]" />
            Phone Sync &amp; APK
            {showDevices ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
        </div>

        {(statusMessage || errorMessage) && (
          <div
            className={`text-xs rounded-md px-3.5 py-2.5 border leading-relaxed ${
              errorMessage
                ? 'bg-[#FEF2F2] border-[#FECACA] text-[#991B1B]'
                : 'bg-[#F8FAFC] border-[#E2E8F0] text-[#334155]'
            }`}
          >
            {errorMessage || statusMessage}
          </div>
        )}

        {/* Collapsible Phone Sync & APK / Desktop Worker Setup */}
        {showDevices && (
          <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-md p-4 space-y-3">
            <div className="space-y-1">
              <p className="text-xs font-semibold text-[#0F172A]">
                Sync This Exact UI &amp; Data to Your Android Phone (v4.2)
              </p>
              <p className="text-[11px] text-[#475569] leading-relaxed">
                Copy the Device Sync Token below into your Android app&apos;s <strong>Resume → Device Sync Token</strong> field—or download the updated v4.2 Android project with multi-portal Naukri/Indeed/LinkedIn search, applied-job exclusion, and your token pre-loaded.
              </p>
            </div>

            <div className="flex gap-2">
              <input
                type="text"
                readOnly
                value={syncToken}
                className="flex-1 h-9 px-3 text-[11px] font-mono bg-white border border-[#CBD5E1] rounded-md text-[#0F172A]"
              />
              <button
                type="button"
                onClick={() => copyText('sync_token', syncToken)}
                className="h-9 px-3 inline-flex items-center gap-1.5 text-xs font-medium bg-white border border-[#CBD5E1] text-[#0F172A] rounded-md hover:bg-[#F1F5F9] whitespace-nowrap"
              >
                {copiedKey === 'sync_token' ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-[#15803D]" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    Copy Token
                  </>
                )}
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button
                type="button"
                onClick={handleDownloadAndroidProject}
                disabled={downloadingAndroid}
                className="h-10 px-3 inline-flex items-center justify-center gap-1.5 text-xs font-medium bg-[#0F172A] text-white rounded-md hover:bg-[#1E293B] disabled:opacity-60"
              >
                <Download className="w-3.5 h-3.5" />
                {downloadingAndroid ? 'Building v4.2 ZIP...' : 'Download Android App v4.2 (.zip)'}
              </button>
              <button
                type="button"
                onClick={() => void syncWithServer()}
                className="h-10 px-3 inline-flex items-center justify-center gap-1.5 text-xs font-medium bg-white border border-[#CBD5E1] text-[#0F172A] rounded-md hover:bg-[#F1F5F9]"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Sync Now
              </button>
            </div>

            <button
              type="button"
              onClick={() => setShowDesktopWorker((v) => !v)}
              className="text-[11px] font-medium text-[#1D4ED8] hover:underline inline-flex items-center gap-1"
            >
              {showDesktopWorker ? 'Hide' : 'Advanced:'} Desktop Playwright Worker ({isPaired ? 'Connected' : 'Optional'})
            </button>

            {showDesktopWorker && (
              <div className="pt-2 border-t border-[#E2E8F0] space-y-2">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    type="url"
                    value={workerUrlInput}
                    onChange={(e) => setWorkerUrlInput(e.target.value)}
                    placeholder="https://... or http://127.0.0.1:4123"
                    className="h-9 px-3 text-xs font-mono bg-white border border-[#CBD5E1] rounded-md"
                  />
                  <input
                    type="text"
                    value={tokenInput}
                    onChange={(e) => setTokenInput(e.target.value)}
                    placeholder="Worker pairing token"
                    className="h-9 px-3 text-xs font-mono bg-white border border-[#CBD5E1] rounded-md"
                  />
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={handleConnectWorker}
                    className="h-9 px-3 text-xs font-medium bg-[#0F172A] text-white rounded-md"
                  >
                    Connect Worker
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadWorker}
                    disabled={downloadingWorker}
                    className="h-9 px-3 text-xs font-medium bg-white border border-[#CBD5E1] rounded-md"
                  >
                    {downloadingWorker ? 'Preparing...' : 'Download Worker'}
                  </button>
                  <a
                    href={profile?.resumeUrl && isSafeHttpUrl(profile.resumeUrl) ? profile.resumeUrl : ATTACHED_RESUME_PUBLIC_URL}
                    download={profile?.resumeFileName || ATTACHED_RESUME_FILENAME}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="h-9 px-3 inline-flex items-center gap-1 text-xs font-medium bg-white border border-[#CBD5E1] rounded-md"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    Resume PDF
                  </a>
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {/* 4. Live Step-by-Step AI Agent Execution Trace (identical to Android v4.0) */}
      <section className="bg-white border border-[#E2E8F0] rounded-lg p-4 sm:p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-[#0F172A] inline-flex items-center gap-1.5">
            <Sparkles className="w-4 h-4 text-[#1D4ED8]" />
            Live AI Agent Trace
          </h3>
          <span className="text-xs text-[#64748B] tabular-nums">{trace.length} steps</span>
        </div>

        {trace.length === 0 ? (
          <p className="text-xs text-[#64748B] leading-relaxed">
            Every Observe, Think, Fill, Dropdown, Error-Fix, and Submit step executed by Gemini AI or your Android Phone Agent streams here in real time.
          </p>
        ) : (
          <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
            {trace.slice(0, 20).map((step) => (
              <div
                key={step.id}
                className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-md px-3 py-2 space-y-0.5"
              >
                <div className="flex items-center justify-between gap-2 font-mono text-[10px]">
                  <span className={`font-bold ${phaseStyle(step.phase)}`}>
                    {step.phase} · {step.source.toUpperCase()}
                  </span>
                  <span className="text-[#64748B]">{step.ts}</span>
                </div>
                <p className="text-xs font-medium text-[#0F172A]">
                  {step.target}
                  {step.value ? <span className="text-[#334155]"> → {step.value}</span> : null}
                </p>
                {step.reason && (
                  <p className="text-[11px] text-[#475569] leading-snug">{step.reason}</p>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 5. Unified New Job Queue with Portal Filters */}
      <section className="bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
        <div className="px-4 py-3.5 sm:px-5 border-b border-[#E2E8F0] space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-[#0F172A]">
              New Queue ({visibleQueuedJobs.length})
            </h3>
            <button
              type="button"
              onClick={onOpenJobs}
              className="text-xs font-medium text-[#1D4ED8] whitespace-nowrap"
            >
              Applied ({appliedCount})
            </button>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ['all', `All (${queuedJobs.length})`],
                ['naukri', `Naukri (${queuePortalCounts.naukri})`],
                ['indeed', `Indeed (${queuePortalCounts.indeed})`],
                ['linkedin', `LinkedIn (${queuePortalCounts.linkedin})`],
                ['company', `Company (${queuePortalCounts.company})`],
              ] as Array<['all' | JobPlatform, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setQueuePortalFilter(key)}
                className={`px-2.5 py-1 text-[11px] font-medium rounded border transition-colors ${
                  queuePortalFilter === key
                    ? 'bg-[#1D4ED8] text-white border-[#1D4ED8]'
                    : 'bg-[#F8FAFC] text-[#334155] border-[#CBD5E1] hover:bg-[#F1F5F9]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {visibleQueuedJobs.length === 0 ? (
          <div className="p-6 text-center space-y-1">
            <p className="text-sm font-medium text-[#0F172A]">
              {queuePortalFilter === 'all'
                ? 'No new queued jobs yet'
                : `No new ${queuePortalFilter} jobs in queue`}
            </p>
            <p className="text-xs text-[#64748B]">
              Tap <strong>Find Jobs &amp; Run AI Agent</strong> to run a multi-keyword search across Naukri, Indeed, LinkedIn &amp; Company boards (applied jobs are automatically excluded).
            </p>
          </div>
        ) : (
          <div className="divide-y divide-[#E2E8F0]">
            {visibleQueuedJobs.slice(0, 30).map((job) => {
              const plan = jobPlans[job.id];
              const isPlanning = planningJobId === job.id;
              return (
                <div key={job.id} className="px-4 py-3.5 sm:px-5 space-y-2.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium text-[#0F172A] leading-snug line-clamp-2">
                        {job.role}
                      </p>
                      <p className="text-xs text-[#64748B] truncate mt-0.5">
                        {job.company} · {job.location} · {PLATFORM_LABELS[job.platform]}
                      </p>
                      <div className="flex items-center gap-3 mt-1">
                        <span className="text-[11px] font-medium text-[#1D4ED8]">
                          {plan ? `AI Plan Ready (${plan.answers.length} fields)` : 'Queued for Agent'}
                        </span>
                        <a
                          href={job.jobUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-[11px] text-[#64748B] hover:text-[#0F172A] inline-flex items-center gap-1"
                        >
                          View posting
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={isPlanning || busyAction}
                      onClick={() => handleRunSingleJob(job)}
                      className="h-9 px-3.5 text-xs font-medium bg-[#1D4ED8] text-white rounded-md hover:bg-[#1E40AF] disabled:opacity-60 whitespace-nowrap shrink-0"
                    >
                      {isPlanning ? 'Analyzing...' : 'Run AI Agent'}
                    </button>
                  </div>

                  {plan && (
                    <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-md p-3 space-y-2 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-[#0F172A]">
                          {plan.atsLabel} · {plan.aiModel}
                        </span>
                        <span
                          className={`font-medium ${
                            plan.blocker === 'none' ? 'text-[#15803D]' : 'text-[#B45309]'
                          }`}
                        >
                          {plan.blocker === 'none'
                            ? 'Ready for Auto-Submit'
                            : `Synced to Phone (${plan.blocker.replace(/_/g, ' ')})`}
                        </span>
                      </div>
                      {plan.summary && (
                        <p className="text-[11px] text-[#334155] leading-relaxed">{plan.summary}</p>
                      )}
                      {plan.answers.length > 0 && (
                        <div className="divide-y divide-[#E2E8F0] border border-[#E2E8F0] rounded bg-white">
                          {plan.answers.slice(0, 6).map((a, idx) => (
                            <div key={idx} className="px-2.5 py-1.5">
                              <p className="text-[10px] font-medium text-[#64748B]">{a.field}</p>
                              <p className="text-[11px] font-medium text-[#0F172A]">{a.value}</p>
                              <p className="text-[10px] text-[#64748B]">{a.reasoning}</p>
                            </div>
                          ))}
                        </div>
                      )}
                      {plan.coverLetter && (
                        <p className="text-[11px] text-[#475569] italic line-clamp-3">
                          {plan.coverLetter}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
