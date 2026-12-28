import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Play,
  RefreshCw,
  ShieldAlert,
  Smartphone,
  Sparkles,
  Square,
  X,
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

interface WorkerDiscoveredJob {
  id: string;
  company: string;
  role: string;
  platform: JobPlatform;
  applyMode?: 'easy_apply' | 'company_website';
  jobUrl: string;
  location?: string;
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
  state?: string;
  busy?: boolean;
  autoSubmit?: boolean;
  message?: string;
  currentIndex?: number;
  total?: number;
  appliedCount?: number;
  skippedCount?: number;
  discoveredCount?: number;
  currentApp?: {
    id: string;
    company: string;
    role: string;
    platform: JobPlatform;
    jobUrl: string;
  } | null;
  lastStep?: number;
  filledCount?: number;
  screenshotDataUrl?: string;
  discoveredJobs?: WorkerDiscoveredJob[];
  receipts?: WorkerReceipt[];
  logs?: string[];
}

interface InspectResult {
  portal: string;
  httpStatus: number;
  canSubmitFromServer: boolean;
  blocker: string;
  summary: string;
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
  const [autoSubmit, setAutoSubmit] = useState(true);

  const [workerUrl, setWorkerUrl] = useState<string>(() => {
    try {
      return localStorage.getItem('applypilot_worker_url') || DEFAULT_WORKER_URL;
    } catch {
      return DEFAULT_WORKER_URL;
    }
  });
  const [workerUrlInput, setWorkerUrlInput] = useState(workerUrl);
  const [tokenInput, setTokenInput] = useState(agentToken);
  const [showWorkerSetup, setShowWorkerSetup] = useState(false);

  const [busyAction, setBusyAction] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadingAndroid, setDownloadingAndroid] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [workerStatus, setWorkerStatus] = useState<WorkerStatus | null>(null);

  // Real portal blocker inspection results keyed by job ID
  const [inspectingId, setInspectingId] = useState<string | null>(null);
  const [inspectResults, setInspectResults] = useState<Record<string, InspectResult>>({});

  // Compact manual assist modal (only when user explicitly chooses Manual Open)
  const [manualJob, setManualJob] = useState<JobApplication | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [questionInput, setQuestionInput] = useState('');
  const [questionAnswer, setQuestionAnswer] = useState('');
  const [answeringQuestion, setAnsweringQuestion] = useState(false);
  const [markingId, setMarkingId] = useState<string | null>(null);

  const syncedDiscoveredUrls = useRef<Set<string>>(new Set());
  const syncedReceiptKeys = useRef<Set<string>>(new Set());
  const syncingRef = useRef(false);

  useEffect(() => {
    setTokenInput(agentToken);
  }, [agentToken]);

  const knownAppsByUrl = useMemo(() => {
    const map = new Map<string, JobApplication>();
    for (const app of applications) {
      if (app.jobUrl) map.set(app.jobUrl.trim().toLowerCase(), app);
    }
    return map;
  }, [applications]);

  const readyQueue = useMemo(() => {
    return applications.filter(
      (a) =>
        ['approved', 'pending_approval', 'changes_requested', 'draft'].includes(
          a.status
        ) && isSafeHttpUrl(a.jobUrl)
    );
  }, [applications]);

  const submittedCount = useMemo(() => {
    return applications.filter((a) =>
      ['submitted', 'screening', 'assessment', 'interview', 'offer'].includes(
        a.status
      )
    ).length;
  }, [applications]);

  const createReadyJob = useCallback(
    async (job: {
      company: string;
      role: string;
      platform: JobPlatform;
      applyMode?: 'easy_apply' | 'company_website';
      atsProvider?: string;
      jobUrl: string;
      location?: string;
      workplaceType?: WorkplaceType;
      salaryRange?: string;
      jobDescription?: string;
    }): Promise<JobApplication> => {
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
        'Queued for Autonomous Browser Agent (not applied yet)'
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
    [userId, profile, qaBank]
  );

  const syncWorkerToFirestore = useCallback(
    async (status: WorkerStatus) => {
      if (syncingRef.current) return;
      syncingRef.current = true;
      let changed = false;

      try {
        const urlMap = new Map<string, JobApplication>(knownAppsByUrl);
        for (const dj of Array.isArray(status.discoveredJobs) ? status.discoveredJobs : []) {
          const cleanUrl = (dj.jobUrl || '').trim();
          const key = cleanUrl.toLowerCase();
          if (!key || !isSafeHttpUrl(cleanUrl)) continue;
          if (urlMap.has(key) || syncedDiscoveredUrls.current.has(key)) continue;

          syncedDiscoveredUrls.current.add(key);
          try {
            const created = await createReadyJob({
              company: dj.company,
              role: dj.role,
              platform: dj.platform,
              applyMode: dj.applyMode || 'easy_apply',
              jobUrl: cleanUrl,
              location: dj.location || 'South India',
            });
            urlMap.set(key, created);
            changed = true;
          } catch {
            syncedDiscoveredUrls.current.delete(key);
          }
        }

        for (const r of Array.isArray(status.receipts) ? status.receipts : []) {
          const receiptKey = `${r.applicationId}|${(r.jobUrl || '').toLowerCase()}`;
          if (syncedReceiptKeys.current.has(receiptKey)) continue;

          let match =
            applications.find((a) => a.id === r.applicationId) ||
            (r.jobUrl ? urlMap.get(r.jobUrl.trim().toLowerCase()) : undefined);

          if (!match && r.jobUrl && isSafeHttpUrl(r.jobUrl)) {
            match = await createReadyJob({
              company: r.company,
              role: r.role,
              platform: r.platform,
              applyMode: 'easy_apply',
              jobUrl: r.jobUrl,
              location: r.location || '',
            });
            changed = true;
          }

          if (match && match.status === 'approved') {
            syncedReceiptKeys.current.add(receiptKey);
            await markApplicationSubmitted(
              userId,
              match.id,
              r.confirmationRef || '',
              'Submitted automatically by Playwright Browser Worker.'
            );
            changed = true;
          } else if (
            match &&
            ['submitted', 'screening', 'assessment', 'interview', 'offer'].includes(
              match.status
            )
          ) {
            syncedReceiptKeys.current.add(receiptKey);
          }
        }

        if (changed) await onRefresh();
      } finally {
        syncingRef.current = false;
      }
    },
    [applications, createReadyJob, knownAppsByUrl, onRefresh, userId]
  );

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
          signal: AbortSignal.timeout(2500),
        });
        if (!res.ok) {
          setWorkerStatus(null);
          return null;
        }
        const data = (await res.json()) as WorkerStatus;
        setWorkerStatus(data);
        if (data.paired) {
          void syncWorkerToFirestore(data);
        }
        return data;
      } catch {
        setWorkerStatus(null);
        return null;
      }
    },
    [workerUrl, agentToken, syncWorkerToFirestore]
  );

  useEffect(() => {
    void pollWorker();
    const intervalMs = workerStatus?.busy ? 1500 : 5000;
    const timer = window.setInterval(() => {
      void pollWorker();
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [pollWorker, workerStatus?.busy]);

  const togglePortal = (portalId: JobPlatform) => {
    setPortals((prev) => {
      if (prev.includes(portalId)) {
        return prev.length > 1 ? prev.filter((p) => p !== portalId) : prev;
      }
      return [...prev, portalId];
    });
  };

  const buildProfilePayload = () =>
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
          linkedinUrl: profile.linkedinUrl,
          githubUrl: profile.githubUrl,
          willingToRelocate: profile.willingToRelocate,
          requiresSponsorship: profile.requiresSponsorship,
        }
      : {};

  const dispatchJobsToWorker = async (jobsToRun: JobApplication[], autoDiscover: boolean) => {
    const target = normalizeWorkerUrl(workerUrl);
    if (!target || !agentToken) {
      throw new Error('Browser Worker is not connected.');
    }

    const res = await fetch(`${target}/jobs/run`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${agentToken}`,
      },
      body: JSON.stringify({
        applications: jobsToRun.map((a) => ({
          id: a.id,
          company: a.company,
          role: a.role,
          platform: a.platform,
          applyMode: a.applyMode,
          jobUrl: a.jobUrl,
          location: a.location,
          status: 'approved',
          filledFields:
            a.filledFields?.length > 0
              ? a.filledFields
              : buildAutoFilledFields(a.platform, a.applyMode, profile, qaBank, []),
        })),
        resumeFileName: profile?.resumeFileName || ATTACHED_RESUME_FILENAME,
        portals: portals.filter((p) => p !== 'company'),
        autoDiscover,
        autoSubmit,
        maxPerPortal: 5,
        profile: buildProfilePayload(),
        qaBank: qaBank.slice(0, 60).map((q) => ({
          question: q.question,
          keywords: q.keywords,
          answer: q.answer,
        })),
      }),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Could not start Browser Worker.');
    }
    void pollWorker();
  };

  const inspectSingleJob = async (job: JobApplication): Promise<InspectResult | null> => {
    setInspectingId(job.id);
    try {
      const res = await fetch('/api/agent/inspect-url', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobUrl: job.jobUrl }),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as InspectResult;
      setInspectResults((prev) => ({ ...prev, [job.id]: data }));
      return data;
    } catch {
      return null;
    } finally {
      setInspectingId((prev) => (prev === job.id ? null : prev));
    }
  };

  const handlePrimaryAction = async () => {
    setBusyAction(true);
    setErrorMessage('');
    setStatusMessage('Fetching live jobs across selected portals...');

    try {
      const fetchRes = await fetch('/api/jobs/fetch-live', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          keywords,
          locationFilter,
          includeFintechBoards: portals.includes('company'),
          limit: 40,
        }),
      });

      let fetchedJobs: LiveFetchedJob[] = [];
      if (fetchRes.ok) {
        const fetchData = await fetchRes.json();
        fetchedJobs = (Array.isArray(fetchData.jobs) ? fetchData.jobs : []).filter(
          (j: LiveFetchedJob) => portals.includes(j.platform) && isSafeHttpUrl(j.jobUrl)
        );
      }

      const newlyAdded: JobApplication[] = [];
      const seen = new Set(Array.from(knownAppsByUrl.keys()));

      for (const job of fetchedJobs.slice(0, 20)) {
        const key = job.jobUrl.trim().toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        const created = await createReadyJob(job);
        newlyAdded.push(created);
      }

      if (newlyAdded.length > 0) await onRefresh();

      const combinedQueue = [...newlyAdded, ...readyQueue].filter((item, idx, arr) => {
        const k = item.jobUrl.trim().toLowerCase();
        return k && arr.findIndex((x) => x.jobUrl.trim().toLowerCase() === k) === idx;
      });

      const latest = await pollWorker();
      if (latest?.online && latest?.paired && agentToken) {
        await dispatchJobsToWorker(combinedQueue, true);
        setStatusMessage(
          `Autonomous Browser Worker started! Scanning Naukri, LinkedIn & Indeed, answering chatbot/screening questions, uploading your PDF, and auto-submitting ${combinedQueue.length} queued job(s) plus fresh portal listings.`
        );
      } else {
        // Honest check on first job so user immediately sees why a browser worker is required
        const sample = combinedQueue[0];
        if (sample) {
          const check = await inspectSingleJob(sample);
          setShowWorkerSetup(true);
          setStatusMessage(
            check
              ? `Fetched ${newlyAdded.length} new job(s) into Ready to Apply (0 submitted). Live check on ${sample.company}: ${check.summary}`
              : `Fetched ${newlyAdded.length} new job(s) into Ready to Apply (0 submitted). Connect a signed-in Browser Worker below to actually auto-apply.`
          );
        } else {
          setShowWorkerSetup(true);
          setStatusMessage(
            'No new jobs matched. Connect a signed-in Browser Worker below to scan Naukri, LinkedIn & Indeed directly.'
          );
        }
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Action failed.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleAutoApplySingle = async (job: JobApplication) => {
    setErrorMessage('');
    if (isPaired) {
      try {
        await dispatchJobsToWorker([job], false);
        setStatusMessage(
          `Dispatched ${job.role} at ${job.company} to Browser Worker for automatic apply & submit.`
        );
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : 'Could not dispatch job.');
      }
      return;
    }

    const res = await inspectSingleJob(job);
    setShowWorkerSetup(true);
    if (res) {
      setStatusMessage(
        `${job.company} NOT marked applied — ${res.summary}`
      );
    }
  };

  const handleStopWorker = async () => {
    const target = normalizeWorkerUrl(workerUrl);
    if (!target || !agentToken) return;
    try {
      await fetch(`${target}/decision`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${agentToken}`,
        },
        body: JSON.stringify({ action: 'stop' }),
      });
      setStatusMessage('Stop signal sent to Browser Worker.');
      void pollWorker();
    } catch {
      setErrorMessage('Could not reach Browser Worker.');
    }
  };

  const handleSaveWorkerConnection = async () => {
    setErrorMessage('');
    const normalized = normalizeWorkerUrl(workerUrlInput);
    if (!normalized) {
      setErrorMessage('Enter an HTTPS remote worker URL or http://127.0.0.1:4123.');
      return;
    }
    const cleanTok = tokenInput.trim();
    setWorkerUrl(normalized);
    try {
      localStorage.setItem('applypilot_worker_url', normalized);
    } catch {
      // ignore storage errors
    }
    onSetAgentToken(cleanTok);
    const st = await pollWorker(normalized, cleanTok);
    if (st?.online && st?.paired) {
      setShowWorkerSetup(false);
      setStatusMessage('Browser Worker connected! Tap "Fetch & Auto-Apply Now" to start applying automatically.');
    } else if (st?.online && !st?.paired) {
      setErrorMessage('Worker is online, but the pairing token did not match.');
    } else {
      setErrorMessage(`No reachable worker at ${normalized}. Start the script first or verify your tunnel URL.`);
    }
  };

  const handleDownloadWorker = async () => {
    setDownloading(true);
    setErrorMessage('');
    try {
      const resumeFileName = profile?.resumeFileName || ATTACHED_RESUME_FILENAME;
      const res = await fetch('/api/automation/generate-daemon', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          appOrigin: window.location.origin,
          resumeFileName,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not generate worker script.');

      downloadTextFile('applypilot-ai-agent.mjs', data.daemonScript, 'text/javascript;charset=utf-8');
      window.setTimeout(() => {
        downloadTextFile('start-ai-agent.sh', data.macLinuxLauncher, 'text/x-shellscript;charset=utf-8');
      }, 250);
      window.setTimeout(() => {
        downloadTextFile('Start-AI-Agent.bat', data.windowsLauncher, 'text/plain;charset=utf-8');
      }, 500);

      setStatusMessage(
        `Downloaded worker files. Place ${data.resumeFileName} in the same folder and start the worker once. Expose port 4123 via HTTPS (e.g. Cloudflare Tunnel) to control it directly from your phone.`
      );
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Download failed.');
    } finally {
      setDownloading(false);
    }
  };

  const handleDownloadAndroidProject = async () => {
    setDownloadingAndroid(true);
    setErrorMessage('');
    try {
      const res = await fetch('/api/automation/generate-android-zip', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          appOrigin: window.location.origin,
          profile: buildProfilePayload(),
          jobs: readyQueue.slice(0, 30).map((j) => ({
            company: j.company,
            role: j.role,
            platform: j.platform,
            jobUrl: j.jobUrl,
            location: j.location,
          })),
        }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || 'Could not generate Android project.');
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
        `Downloaded ApplyPilot-Android-Agent.zip with your profile and ${Math.min(readyQueue.length, 30)} queued job(s). Upload it to GitHub to build your real installable APK automatically (Actions -> Build Android APK).`
      );
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Android download failed.');
    } finally {
      setDownloadingAndroid(false);
    }
  };

  const copyText = useCallback(async (key: string, value: string) => {
    const clean = (value || '').trim();
    if (!clean) return;
    try {
      await navigator.clipboard.writeText(clean);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = clean;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
      } catch {
        // ignore
      }
      document.body.removeChild(ta);
    }
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1600);
  }, []);

  const handleAskQuestion = async () => {
    const q = questionInput.trim();
    if (!q) return;
    setAnsweringQuestion(true);
    setQuestionAnswer('');
    try {
      const res = await fetch('/api/agent/answer-question', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          question: q,
          profile: buildProfilePayload(),
          qaBank: qaBank.slice(0, 60).map((item) => ({
            question: item.question,
            keywords: item.keywords,
            answer: item.answer,
          })),
        }),
      });
      const data = await res.json();
      setQuestionAnswer(
        data.answer
          ? String(data.answer)
          : 'No rule matched. Add this answer in Resume & Rules.'
      );
    } catch {
      setQuestionAnswer('Could not answer right now.');
    } finally {
      setAnsweringQuestion(false);
    }
  };

  const handleManualMarkApplied = async (job: JobApplication) => {
    setMarkingId(job.id);
    try {
      if (job.status !== 'approved') {
        const fields =
          job.filledFields?.length > 0
            ? job.filledFields
            : buildAutoFilledFields(job.platform, job.applyMode, profile, qaBank, []);
        const cl =
          job.coverLetter || buildTailoredCoverLetter(job.company, job.role, profile);
        await approveApplication(userId, job.id, fields, cl, 'Confirmed manually');
      }
      await markApplicationSubmitted(
        userId,
        job.id,
        `${job.platform.toUpperCase()}-MAN-${Date.now().toString().slice(-6)}`,
        'Submitted manually by user.'
      );
      await onRefresh();
      setManualJob(null);
      setStatusMessage(`Marked ${job.company} as Applied.`);
    } finally {
      setMarkingId(null);
    }
  };

  const isPaired = Boolean(workerStatus?.online && workerStatus?.paired);
  const isBusy = Boolean(workerStatus?.busy);
  const resumeHref =
    profile?.resumeUrl && isSafeHttpUrl(profile.resumeUrl)
      ? profile.resumeUrl
      : ATTACHED_RESUME_PUBLIC_URL;

  const manualFields = useMemo(() => {
    if (!manualJob) return [];
    return manualJob.filledFields?.length > 0
      ? manualJob.filledFields
      : buildAutoFilledFields(manualJob.platform, manualJob.applyMode, profile, qaBank, []);
  }, [manualJob, profile, qaBank]);

  return (
    <div className="space-y-5 max-w-3xl">
      {/* Candidate Strip */}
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
            {profile?.noticePeriodDays ?? 15}d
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

      {/* Honest Live Counters */}
      <section className="grid grid-cols-3 bg-white border border-[#E2E8F0] rounded-lg divide-x divide-[#E2E8F0]">
        <div className="p-3.5 sm:p-4">
          <p className="text-[11px] sm:text-xs text-[#64748B]">Ready to Apply</p>
          <p className="text-2xl font-semibold text-[#1D4ED8] tabular-nums mt-0.5">
            {readyQueue.length}
          </p>
        </div>
        <div className="p-3.5 sm:p-4">
          <p className="text-[11px] sm:text-xs text-[#64748B]">Actually Applied</p>
          <p className="text-2xl font-semibold text-[#15803D] tabular-nums mt-0.5">
            {submittedCount}
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenJobs}
          className="p-3.5 sm:p-4 text-left hover:bg-[#F8FAFC] transition-colors"
        >
          <p className="text-[11px] sm:text-xs text-[#64748B]">Total Saved</p>
          <p className="text-2xl font-semibold text-[#0F172A] tabular-nums mt-0.5">
            {applications.length}
          </p>
        </button>
      </section>

      {/* Autonomous Agent Control Card */}
      <section className="bg-white border border-[#E2E8F0] rounded-lg p-4 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-[#0F172A]">
              Autonomous Job Apply Agent
            </h2>
            <p className="text-xs text-[#64748B] mt-1 leading-relaxed">
              True automatic clicking and submitting inside Naukri, LinkedIn &amp; Indeed requires a paired Playwright Browser Worker (controlled right from your phone).
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowWorkerSetup((v) => !v)}
            className={`text-xs font-medium whitespace-nowrap shrink-0 text-left sm:text-right ${
              isPaired ? 'text-[#15803D]' : 'text-[#B45309]'
            }`}
          >
            {isPaired ? 'Worker Connected' : 'No Browser Worker'}
          </button>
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
              <option value="south_india_remote">Chennai, Bengaluru, TN, Kerala &amp; Remote</option>
              <option value="south_india">Chennai, Bengaluru, TN &amp; Kerala</option>
              <option value="kerala_tn">Tamil Nadu &amp; Kerala only</option>
              <option value="chennai_bengaluru">Chennai, Bengaluru, Kochi &amp; Trivandrum</option>
              <option value="india">All India</option>
            </select>
          </label>
        </div>

        <div className="flex flex-wrap gap-x-4 gap-y-2">
          {PORTAL_OPTIONS.map((opt) => (
            <label
              key={opt.id}
              className="inline-flex items-center gap-2 text-sm text-[#0F172A] cursor-pointer select-none"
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
          <span className="text-xs text-[#334155] leading-relaxed">
            <strong>Auto-apply &amp; submit without pausing</strong> — Worker fills forms, answers Naukri chatbot questions, uploads PDF, and clicks Submit automatically.
          </span>
        </label>

        <div className="flex flex-col sm:flex-row gap-2.5">
          {isBusy ? (
            <button
              type="button"
              onClick={handleStopWorker}
              className="w-full sm:w-auto sm:flex-1 min-h-[48px] shrink-0 inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-medium bg-[#0F172A] text-white rounded-md hover:bg-[#1E293B]"
            >
              <Square className="w-4 h-4 shrink-0" />
              Stop Autonomous Worker
            </button>
          ) : (
            <button
              type="button"
              onClick={handlePrimaryAction}
              disabled={busyAction}
              className="w-full sm:w-auto sm:flex-1 min-h-[48px] shrink-0 inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-medium bg-[#1D4ED8] text-white rounded-md hover:bg-[#1E40AF] disabled:opacity-60"
            >
              {busyAction ? (
                <RefreshCw className="w-4 h-4 shrink-0 animate-spin" />
              ) : (
                <Play className="w-4 h-4 shrink-0" />
              )}
              {isPaired
                ? busyAction
                  ? 'Starting worker...'
                  : 'Fetch & Auto-Apply Now'
                : busyAction
                ? 'Fetching & checking portals...'
                : 'Fetch Jobs & Check Auto-Apply'}
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowWorkerSetup((v) => !v)}
            className="w-full sm:w-auto min-h-[48px] shrink-0 px-4 py-3 text-xs font-medium bg-white border border-[#CBD5E1] text-[#0F172A] rounded-md hover:bg-[#F8FAFC] whitespace-nowrap"
          >
            {isPaired ? 'Worker Settings' : 'Connect Auto-Apply Worker'}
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

        {/* Honest Remote/Local Playwright Worker Setup Panel */}
        {(!isPaired || showWorkerSetup) && (
          <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-md p-4 space-y-3">
            <div className="flex items-start gap-2">
              <ShieldAlert className="w-4 h-4 text-[#B45309] shrink-0 mt-0.5" />
              <div className="space-y-1.5 text-xs text-[#334155] leading-relaxed">
                <p>
                  <strong>Why it says No Browser Worker:</strong> This phone app cannot silently tap inside Naukri, LinkedIn, or Indeed on its own, and no Playwright worker is connected yet.
                </p>
                <ol className="list-decimal pl-4 space-y-1 text-[#475569]">
                  <li>Tap <strong>Download Worker Files</strong> and save them with your Resume PDF on a computer or cloud host.</li>
                  <li>Run the launcher once and sign in to Naukri, LinkedIn, and Indeed once.</li>
                  <li>Paste its Worker URL (HTTPS tunnel for phone, or <span className="font-mono">http://127.0.0.1:4123</span>) and Pairing Token below, then tap <strong>Connect Worker</strong>.</li>
                </ol>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <input
                type="url"
                value={workerUrlInput}
                onChange={(e) => setWorkerUrlInput(e.target.value)}
                placeholder="Worker URL (e.g. https://... or http://127.0.0.1:4123)"
                className="h-10 px-3 text-xs font-mono bg-white border border-[#CBD5E1] rounded-md"
              />
              <input
                type="text"
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                placeholder="Pairing token"
                className="h-10 px-3 text-xs font-mono bg-white border border-[#CBD5E1] rounded-md"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <button
                type="button"
                onClick={handleSaveWorkerConnection}
                className="h-10 px-3.5 text-xs font-medium bg-[#0F172A] text-white rounded-md hover:bg-[#1E293B] whitespace-nowrap"
              >
                Connect Worker
              </button>
              <button
                type="button"
                onClick={handleDownloadWorker}
                disabled={downloading}
                className="h-10 px-3.5 inline-flex items-center justify-center gap-1.5 text-xs font-medium bg-white border border-[#CBD5E1] text-[#0F172A] rounded-md hover:bg-[#F1F5F9] disabled:opacity-60 whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5 shrink-0" />
                {downloading ? 'Preparing...' : 'Download Worker'}
              </button>
              <a
                href={resumeHref}
                download={profile?.resumeFileName || ATTACHED_RESUME_FILENAME}
                target="_blank"
                rel="noopener noreferrer"
                className="h-10 px-3.5 inline-flex items-center justify-center gap-1.5 text-xs font-medium bg-white border border-[#CBD5E1] text-[#334155] rounded-md hover:bg-[#F1F5F9] whitespace-nowrap"
              >
                <FileText className="w-3.5 h-3.5 shrink-0" />
                Resume PDF
              </a>
            </div>

            <button
              type="button"
              onClick={() =>
                copyText(
                  'tunnel_cmd',
                  'npm install playwright && npx playwright install chromium && node applypilot-ai-agent.mjs\n# In a second terminal (gives HTTPS Worker URL for your phone):\nnpx --yes cloudflared tunnel --url http://127.0.0.1:4123'
                )
              }
              className="w-full h-9 px-3 inline-flex items-center justify-center gap-1.5 text-[11px] font-medium bg-white border border-[#CBD5E1] text-[#334155] rounded-md hover:bg-[#F1F5F9]"
            >
              {copiedKey === 'tunnel_cmd' ? (
                <>
                  <Check className="w-3.5 h-3.5 text-[#15803D]" />
                  Copied Worker + Phone Tunnel Commands
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  Copy One-Time Worker + Phone Tunnel Commands
                </>
              )}
            </button>
          </div>
        )}
      </section>

      {/* Native Android Accessibility App Card (Runs 100% on Android without a PC) */}
      <section className="bg-white border border-[#E2E8F0] rounded-lg p-4 sm:p-5 space-y-3">
        <div className="flex items-start gap-2.5">
          <Smartphone className="w-5 h-5 text-[#1D4ED8] shrink-0 mt-0.5" />
          <div className="space-y-1 min-w-0">
            <h3 className="text-sm font-semibold text-[#0F172A]">
              Native Android Auto-Apply App (Kotlin + Accessibility)
            </h3>
            <p className="text-xs text-[#475569] leading-relaxed">
              This is the real on-phone solution that taps <strong>Apply / Next / Submit</strong> and fills your resume fields directly inside the Naukri, LinkedIn, Indeed, and Chrome apps—scoped strictly to those 4 apps and pre-loaded with your profile and {Math.min(readyQueue.length, 30)} queued job(s).
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={handleDownloadAndroidProject}
          disabled={downloadingAndroid}
          className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-medium bg-[#0F172A] text-white rounded-md hover:bg-[#1E293B] disabled:opacity-60"
        >
          <Download className="w-4 h-4 shrink-0" />
          {downloadingAndroid ? 'Building Android ZIP...' : 'Download Android App Project (.zip)'}
        </button>

        <ol className="list-decimal pl-4 space-y-1 text-[11px] text-[#64748B] leading-relaxed">
          <li>Unzip and upload to a free (private) GitHub repo—includes <span className="font-mono text-[#334155]">.github/workflows/build-apk.yml</span> so GitHub builds your installable <span className="font-mono text-[#334155]">app-debug.apk</span> automatically in ~3 min (or open in Android Studio).</li>
          <li>Install the APK on your Android phone and enable <strong>ApplyPilot Job Apply Assistant</strong> under Accessibility settings.</li>
          <li>Tap <strong>Open &amp; Auto-Apply</strong> on any job—pauses safely on login, OTP, or CAPTCHA screens.</li>
        </ol>
      </section>

      {/* Live Worker Monitor (shown when connected or running) */}
      {isPaired && (
        <section className="bg-white border border-[#E2E8F0] rounded-lg p-4 sm:p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-[#0F172A]">Live Browser Worker Feed</h3>
            <span className="text-xs text-[#64748B] tabular-nums">
              {workerStatus?.appliedCount || 0} submitted · {workerStatus?.skippedCount || 0} skipped
            </span>
          </div>
          <p className="text-xs text-[#334155]">
            {workerStatus?.message || 'Worker ready.'}
          </p>
          {workerStatus?.currentApp && (
            <p className="text-xs text-[#64748B]">
              Active: {workerStatus.currentApp.role} at {workerStatus.currentApp.company} (
              {workerStatus.currentApp.platform.toUpperCase()})
              {workerStatus.total ? ` — ${workerStatus.currentIndex}/${workerStatus.total}` : ''}
              {workerStatus.filledCount ? ` · ${workerStatus.filledCount} fields filled` : ''}
            </p>
          )}
          {workerStatus?.screenshotDataUrl && (
            <div className="border border-[#E2E8F0] rounded-md overflow-hidden bg-[#F8FAFC]">
              <img
                src={workerStatus.screenshotDataUrl}
                alt="Live Browser Worker view"
                className="w-full h-auto max-h-80 object-contain"
              />
            </div>
          )}
          {workerStatus?.logs && workerStatus.logs.length > 0 && (
            <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-md p-3 space-y-1 max-h-48 overflow-y-auto">
              {workerStatus.logs.slice(0, 10).map((line, idx) => (
                <p key={idx} className="text-[11px] font-mono text-[#334155]">
                  {line}
                </p>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Ready to Apply Queue (HONEST per-job status & real blocker check) */}
      <section className="bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
        <div className="px-4 py-3.5 sm:px-5 border-b border-[#E2E8F0] flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-[#0F172A]">
            Ready to Apply ({readyQueue.length})
          </h3>
          <button
            type="button"
            onClick={onOpenJobs}
            className="text-xs font-medium text-[#1D4ED8] whitespace-nowrap"
          >
            View Applied ({submittedCount})
          </button>
        </div>

        {readyQueue.length === 0 ? (
          <div className="p-6 text-center space-y-1">
            <p className="text-sm font-medium text-[#0F172A]">No unapplied jobs in queue</p>
            <p className="text-xs text-[#64748B]">
              Tap <strong>Fetch Jobs</strong> above to pull fresh South India React.js &amp; Frontend openings.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-[#E2E8F0]">
            {readyQueue.slice(0, 25).map((job) => {
              const check = inspectResults[job.id];
              const isInspecting = inspectingId === job.id;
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
                      <p className="text-[11px] font-medium text-[#1D4ED8] mt-1">
                        Not Applied Yet
                      </p>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={isInspecting || isBusy}
                        onClick={() => handleAutoApplySingle(job)}
                        className="h-9 px-3 text-xs font-medium bg-[#1D4ED8] text-white rounded-md hover:bg-[#1E40AF] disabled:opacity-60 whitespace-nowrap"
                      >
                        {isInspecting ? 'Checking...' : 'Auto-Apply'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setManualJob(job);
                          setQuestionInput('');
                          setQuestionAnswer('');
                        }}
                        className="h-9 px-2.5 text-xs font-medium bg-white border border-[#CBD5E1] text-[#334155] rounded-md hover:bg-[#F8FAFC] whitespace-nowrap"
                      >
                        Open
                      </button>
                    </div>
                  </div>

                  {check && (
                    <div className="text-[11px] bg-[#FFFBEB] border border-[#FDE68A] text-[#92400E] rounded px-3 py-2 space-y-1.5 leading-relaxed">
                      <p>
                        <strong>{check.blocker === 'login_required' ? 'Login required' : check.blocker === 'recaptcha' ? 'Bot check (reCAPTCHA)' : check.blocker === 'cloudflare' ? 'Bot check (Cloudflare)' : check.blocker === 'captcha' ? 'CAPTCHA check' : 'Browser required'}:</strong>{' '}
                        {check.summary}
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          setManualJob(job);
                          setQuestionInput('');
                          setQuestionAnswer('');
                        }}
                        className="inline-flex items-center gap-1 font-semibold text-[#1D4ED8] hover:underline"
                      >
                        Open &amp; copy auto-filled details
                        <ExternalLink className="w-3 h-3" />
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Manual Assist Drawer/Modal (only opened if user taps "Manual") */}
      {manualJob && (
        <div className="fixed inset-0 z-50 bg-[#0F172A]/45 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="bg-white w-full sm:max-w-lg max-h-[90vh] rounded-t-xl sm:rounded-lg flex flex-col overflow-hidden border border-[#E2E8F0]">
            <div className="px-4 py-3.5 border-b border-[#E2E8F0] flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-[#0F172A] truncate">
                  {manualJob.role}
                </p>
                <p className="text-xs text-[#64748B] truncate">
                  {manualJob.company} · Manual apply fallback
                </p>
              </div>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setManualJob(null)}
                className="p-1 text-[#64748B]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-4">
              <div className="flex gap-2">
                <a
                  href={manualJob.jobUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex-1 h-11 inline-flex items-center justify-center gap-1.5 text-sm font-medium bg-[#1D4ED8] text-white rounded-md"
                >
                  <ExternalLink className="w-4 h-4" />
                  Open on {PLATFORM_LABELS[manualJob.platform]}
                </a>
                <button
                  type="button"
                  disabled={markingId === manualJob.id}
                  onClick={() => handleManualMarkApplied(manualJob)}
                  className="h-11 px-3.5 inline-flex items-center gap-1.5 text-xs font-medium bg-[#15803D] text-white rounded-md disabled:opacity-60 whitespace-nowrap"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  {markingId === manualJob.id ? 'Saving...' : 'Mark Applied'}
                </button>
              </div>

              <div className="space-y-1.5">
                <p className="text-xs font-semibold text-[#0F172A]">Tap to copy details</p>
                <div className="divide-y divide-[#E2E8F0] border border-[#E2E8F0] rounded-md">
                  {manualFields
                    .filter((f) => f.value.trim())
                    .slice(0, 10)
                    .map((f) => (
                      <button
                        key={f.key}
                        type="button"
                        onClick={() => copyText(f.key, f.value)}
                        className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left hover:bg-[#F8FAFC]"
                      >
                        <span className="min-w-0">
                          <span className="block text-[11px] text-[#64748B]">{f.label}</span>
                          <span className="block text-xs font-medium text-[#0F172A] truncate">
                            {f.value}
                          </span>
                        </span>
                        <span className="text-[11px] text-[#1D4ED8] inline-flex items-center gap-1 shrink-0">
                          {copiedKey === f.key ? (
                            <>
                              <Check className="w-3.5 h-3.5 text-[#15803D]" />
                              Copied
                            </>
                          ) : (
                            <>
                              <Copy className="w-3.5 h-3.5" />
                              Copy
                            </>
                          )}
                        </span>
                      </button>
                    ))}
                </div>
              </div>

              <div className="space-y-2 border-t border-[#E2E8F0] pt-3">
                <p className="text-xs font-semibold text-[#0F172A] flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-[#1D4ED8]" />
                  Screening / chatbot question helper
                </p>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={questionInput}
                    onChange={(e) => setQuestionInput(e.target.value)}
                    placeholder="Paste question..."
                    className="flex-1 h-9 px-3 text-xs border border-[#CBD5E1] rounded-md"
                  />
                  <button
                    type="button"
                    disabled={answeringQuestion}
                    onClick={handleAskQuestion}
                    className="h-9 px-3 text-xs font-medium bg-[#0F172A] text-white rounded-md"
                  >
                    {answeringQuestion ? '...' : 'Answer'}
                  </button>
                </div>
                {questionAnswer && (
                  <button
                    type="button"
                    onClick={() => copyText('manual_qa', questionAnswer)}
                    className="w-full text-left px-3 py-2 text-xs bg-[#F8FAFC] border border-[#E2E8F0] rounded-md flex items-center justify-between gap-2"
                  >
                    <span>{questionAnswer}</span>
                    <span className="text-[11px] text-[#1D4ED8] shrink-0">
                      {copiedKey === 'manual_qa' ? 'Copied' : 'Copy'}
                    </span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
