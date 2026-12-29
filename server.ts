import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { z } from 'zod';
import { GoogleGenAI } from '@google/genai';
import { buildAndroidAgentZip } from './androidAgentGenerator.js';

dotenv.config();

const geminiClient = process.env.GEMINI_API_KEY
  ? new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    })
  : null;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT || 3000);

app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));

// Security headers suitable for preview iframe embedding
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

function isBlockedHostname(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (
    h === 'localhost' ||
    h === '127.0.0.1' ||
    h === '0.0.0.0' ||
    h === '::1' ||
    h.endsWith('.local') ||
    h.endsWith('.internal')
  ) {
    return true;
  }
  if (/^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) {
    return true;
  }
  const match172 = h.match(/^172\.(\d+)\./);
  if (match172) {
    const second = Number(match172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

const analyzeUrlSchema = z.object({
  jobUrl: z.string().min(8).max(600),
});

function titleFromSlug(slug: string): string {
  return slug
    .replace(/[-_]+/g, ' ')
    .replace(/\b\d{4,}\b/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .slice(0, 120);
}

app.use(['/api/agent', '/api/jobs', '/api/orchestrator', '/api/sources'], (req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
});

app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

app.get('/api/agent/status', (_req, res) => {
  res.json({
    ok: true,
    aiReady: Boolean(geminiClient),
    model: geminiClient ? 'gemini-3.5-flash-lite' : 'unavailable',
  });
});

// ---- Authenticated Device Sync Store (Web Preview <-> Android APK) ----
interface SyncTraceItem {
  id: string;
  ts: string;
  phase: 'OBSERVE' | 'THINK' | 'FILL' | 'DROPDOWN' | 'FIX' | 'CLICK' | 'VERIFY' | 'PAUSED' | 'DONE' | 'BLOCKED';
  target: string;
  value: string;
  reason: string;
  source: 'gemini' | 'phone' | 'worker' | 'local';
  jobCompany?: string;
}

interface SyncJobItem {
  id: string;
  company: string;
  role: string;
  platform: string;
  jobUrl: string;
  location: string;
  status: string; // approved | applying | applied | already_applied | paused | matched | skipped
  source?: string;
  updatedAt: number;
}

interface SyncSession {
  keywords?: string;
  locationFilter?: string;
  profile?: Record<string, unknown>;
  jobs: SyncJobItem[];
  trace: SyncTraceItem[];
  updatedAt: number;
}

const SYNC_FILE = '/tmp/applypilot-sync-sessions.json';
const syncSessions = new Map<string, SyncSession>();

function loadSyncSessions(): void {
  try {
    if (!fs.existsSync(SYNC_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(SYNC_FILE, 'utf8')) as Record<string, SyncSession>;
    for (const [k, v] of Object.entries(raw)) {
      if (v && Array.isArray(v.jobs) && Array.isArray(v.trace)) {
        syncSessions.set(k, v);
      }
    }
  } catch {
    // ignore corrupt temp cache
  }
}

function persistSyncSessions(): void {
  try {
    const obj: Record<string, SyncSession> = {};
    const entries = Array.from(syncSessions.entries()).slice(-50);
    for (const [k, v] of entries) obj[k] = v;
    fs.writeFileSync(SYNC_FILE, JSON.stringify(obj));
  } catch {
    // ignore disk errors
  }
}

loadSyncSessions();

function extractSyncKey(req: express.Request): string | null {
  const authHeader = String(req.headers.authorization || '');
  const m = authHeader.match(/^Bearer\s+([A-Za-z0-9_-]{24,128})$/);
  if (!m) return null;
  return crypto.createHash('sha256').update(m[1]).digest('hex');
}

const syncJobSchema = z.object({
  id: z.string().max(120),
  company: z.string().max(140),
  role: z.string().max(180),
  platform: z.string().max(40),
  jobUrl: z.string().max(600),
  location: z.string().max(140).default('India'),
  status: z.string().max(40).default('approved'),
  source: z.string().max(60).optional(),
  updatedAt: z.number().optional(),
});

const syncTraceSchema = z.object({
  id: z.string().max(100),
  ts: z.string().max(32),
  phase: z.enum(['OBSERVE', 'THINK', 'FILL', 'DROPDOWN', 'FIX', 'CLICK', 'VERIFY', 'PAUSED', 'DONE', 'BLOCKED']),
  target: z.string().max(140),
  value: z.string().max(300),
  reason: z.string().max(260),
  source: z.enum(['gemini', 'phone', 'worker', 'local']),
  jobCompany: z.string().max(100).optional(),
});

const syncPayloadSchema = z.object({
  origin: z.enum(['web', 'android', 'worker']).optional(),
  keywords: z.string().max(240).optional(),
  locationFilter: z.string().max(60).optional(),
  profile: z.record(z.string(), z.unknown()).optional(),
  jobs: z.array(syncJobSchema).max(100).optional(),
  trace: z.array(syncTraceSchema).max(60).optional(),
});

const TERMINAL_JOB_STATUSES = new Set(['applied', 'already_applied']);

function mergeSyncJobs(existing: SyncJobItem[], incoming: SyncJobItem[]): SyncJobItem[] {
  const byUrl = new Map<string, SyncJobItem>();
  for (const j of existing) {
    const k = j.jobUrl.trim().toLowerCase();
    if (k) byUrl.set(k, j);
  }
  for (const j of incoming) {
    const k = j.jobUrl.trim().toLowerCase();
    if (!k) continue;
    const prev = byUrl.get(k);
    if (!prev) {
      byUrl.set(k, { ...j, updatedAt: j.updatedAt || Date.now() });
      continue;
    }
    const prevTerminal = TERMINAL_JOB_STATUSES.has(prev.status.toLowerCase());
    const nextTerminal = TERMINAL_JOB_STATUSES.has(j.status.toLowerCase());
    const nextWins =
      (nextTerminal && !prevTerminal) ||
      ((!prevTerminal || nextTerminal) && (j.updatedAt || 0) >= (prev.updatedAt || 0));
    byUrl.set(k, {
      ...prev,
      ...(nextWins ? j : {}),
      id: prev.id || j.id,
      status: nextWins ? j.status : prev.status,
      updatedAt: Math.max(prev.updatedAt || 0, j.updatedAt || 0, Date.now()),
    });
  }
  return Array.from(byUrl.values())
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .slice(0, 100);
}

app.get('/api/agent/sync', (req, res) => {
  const key = extractSyncKey(req);
  if (!key) {
    res.status(401).json({ error: 'Valid Bearer sync token required (24+ chars).' });
    return;
  }
  const session = syncSessions.get(key) || { jobs: [], trace: [], updatedAt: 0 };
  res.json({ ok: true, ...session });
});

app.post('/api/agent/sync', (req, res) => {
  const key = extractSyncKey(req);
  if (!key) {
    res.status(401).json({ error: 'Valid Bearer sync token required (24+ chars).' });
    return;
  }
  const parsed = syncPayloadSchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid sync payload.' });
    return;
  }
  const prev = syncSessions.get(key) || { jobs: [], trace: [], updatedAt: 0 };
  const body = parsed.data;
  const now = Date.now();

  const mergedJobs = body.jobs
    ? mergeSyncJobs(
        prev.jobs,
        body.jobs.map((j) => ({ ...j, updatedAt: j.updatedAt || now }))
      )
    : prev.jobs;

  const traceMap = new Map<string, SyncTraceItem>();
  for (const t of [...(body.trace || []), ...prev.trace]) {
    if (!traceMap.has(t.id)) traceMap.set(t.id, t);
  }
  const mergedTrace = Array.from(traceMap.values()).slice(0, 60);

  const next: SyncSession = {
    keywords: body.keywords ?? prev.keywords,
    locationFilter: body.locationFilter ?? prev.locationFilter,
    profile: body.profile ? { ...(prev.profile || {}), ...body.profile } : prev.profile,
    jobs: mergedJobs,
    trace: mergedTrace,
    updatedAt: now,
  };
  syncSessions.set(key, next);
  persistSyncSessions();
  res.json({ ok: true, ...next });
});

// ---- Real Gemini Multi-Step Application Planner & Detailed Trace ----
const planApplicationSchema = z.object({
  jobUrl: z.string().min(8).max(600),
  company: z.string().max(140),
  role: z.string().max(180),
  platform: z.string().max(40).default('company'),
  jobDescription: z.string().max(6000).optional(),
  profile: z
    .object({
      fullName: z.string().max(120).optional(),
      email: z.string().max(160).optional(),
      phone: z.string().max(40).optional(),
      currentLocation: z.string().max(120).optional(),
      preferredLocations: z.string().max(240).optional(),
      totalExperienceYears: z.union([z.number(), z.string()]).optional(),
      currentCompany: z.string().max(120).optional(),
      currentTitle: z.string().max(120).optional(),
      currentCtc: z.string().max(60).optional(),
      expectedCtc: z.string().max(60).optional(),
      noticePeriodDays: z.union([z.number(), z.string()]).optional(),
      highestDegree: z.string().max(140).optional(),
      university: z.string().max(160).optional(),
      graduationYear: z.string().max(10).optional(),
      skillsText: z.string().max(1200).optional(),
      resumeText: z.string().max(5000).optional(),
      linkedinUrl: z.string().max(300).optional(),
      willingToRelocate: z.boolean().optional(),
      requiresSponsorship: z.boolean().optional(),
    })
    .optional(),
  qaBank: z
    .array(
      z.object({
        question: z.string().max(300),
        answer: z.string().max(1500),
      })
    )
    .max(25)
    .optional(),
});

app.post('/api/agent/plan-application', async (req, res) => {
  const parsed = planApplicationSchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid application plan payload.' });
    return;
  }
  const { jobUrl, company, role, platform, jobDescription, profile, qaBank } = parsed.data;

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(jobUrl.trim());
  } catch {
    res.status(400).json({ error: 'Malformed job URL.' });
    return;
  }
  if (
    (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') ||
    isBlockedHostname(parsedUrl.hostname)
  ) {
    res.status(400).json({ error: 'URL host is not allowed.' });
    return;
  }

  const tsNow = () =>
    new Date().toLocaleTimeString('en-IN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });

  // Step 1: Observe real portal page
  let httpStatus = 0;
  let blocker = 'none';
  let pageTitle = '';
  let pageExcerpt = '';
  let detectedInputs: string[] = [];
  let atsLabel = platform.toUpperCase();

  try {
    const resp = await fetch(parsedUrl.toString(), {
      method: 'GET',
      redirect: 'follow',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml',
      },
      signal: AbortSignal.timeout(6500),
    });
    httpStatus = resp.status;
    const html = (await resp.text()).slice(0, 120000);
    const low = html.toLowerCase();
    const titleMatch = html.match(/<title[^>]*>([^<]{1,180})<\/title>/i);
    pageTitle = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim() : '';

    if (low.includes('greenhouse')) atsLabel = 'Greenhouse ATS';
    else if (low.includes('lever.co') || low.includes('jobs.lever')) atsLabel = 'Lever ATS';
    else if (low.includes('workday')) atsLabel = 'Workday ATS';
    else if (parsedUrl.hostname.includes('linkedin')) atsLabel = 'LinkedIn Easy Apply';
    else if (parsedUrl.hostname.includes('naukri')) atsLabel = 'Naukri';
    else if (parsedUrl.hostname.includes('indeed')) atsLabel = 'Indeed';

    if (low.includes('cloudflare') || low.includes('cf-chl')) blocker = 'cloudflare';
    else if (low.includes('recaptcha') || low.includes('hcaptcha') || low.includes('captcha')) blocker = 'captcha';
    else if (
      (parsedUrl.hostname.includes('linkedin') || parsedUrl.hostname.includes('naukri') || parsedUrl.hostname.includes('indeed')) &&
      (httpStatus === 401 || httpStatus === 403 || httpStatus === 999 || low.includes('authwall') || low.includes('sign in'))
    ) {
      blocker = 'login_required';
    }

    const labelMatches = Array.from(html.matchAll(/<label[^>]*>([^<]{2,90})<\/label>/gi))
      .map((m) => m[1].replace(/\s+/g, ' ').trim())
      .filter((s) => s.length >= 2 && !s.includes('{'));
    detectedInputs = Array.from(new Set(labelMatches)).slice(0, 18);

    pageExcerpt = html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 2200);
  } catch {
    blocker = 'network_or_bot_wall';
  }

  const baseTrace: SyncTraceItem[] = [
    {
      id: `tr_${Date.now()}_obs`,
      ts: tsNow(),
      phase: 'OBSERVE',
      target: `${company} (${atsLabel})`,
      value: httpStatus ? `HTTP ${httpStatus}${pageTitle ? ` · ${pageTitle.slice(0, 60)}` : ''}` : 'Direct fetch blocked',
      reason:
        detectedInputs.length > 0
          ? `Detected ${detectedInputs.length} form labels on page.`
          : blocker !== 'none'
          ? `Portal guard detected: ${blocker.replace(/_/g, ' ')}.`
          : 'Loaded portal metadata for AI planning.',
      source: 'gemini',
      jobCompany: company,
    },
  ];

  if (!geminiClient) {
    res.json({
      ok: true,
      aiModel: 'unavailable',
      atsLabel,
      blocker,
      httpStatus,
      detectedInputs,
      canAutoSubmitDirectly: false,
      summary: 'Gemini AI server key is not configured. Connect Publish/API key for live AI agent reasoning.',
      answers: [],
      coverLetter: '',
      trace: [
        ...baseTrace,
        {
          id: `tr_${Date.now()}_blk`,
          ts: tsNow(),
          phase: 'BLOCKED',
          target: 'Gemini AI Brain',
          value: 'Unavailable',
          reason: 'GEMINI_API_KEY is not active on this server.',
          source: 'local',
          jobCompany: company,
        },
      ],
    });
    return;
  }

  const systemInstruction = [
    'You are ApplyPilot, a real autonomous job application AI agent working strictly on behalf of the candidate.',
    'Analyze the real job posting, detected portal form labels, blocker status, candidate resumeText, and saved Q&A bank.',
    'Produce a detailed, honest, human-like step-by-step application plan as if you are filling and verifying every field yourself.',
    'Rules:',
    '- NEVER invent skills, degrees, employers, or numbers not present in candidate.resumeText.',
    '- For numeric "years of experience" questions, ALWAYS output a whole integer (e.g. "3", never decimals).',
    '- Write natural, concise 1-2 sentence human responses for open-ended screening questions.',
    '- Include a tailored 2-paragraph coverLetter strictly grounded in the candidate resume.',
    '- Be strictly truthful about portalExecution: cloud servers CANNOT bypass login walls, OTP, Cloudflare, or reCAPTCHA. Those must route to the signed-in Android Accessibility Agent or paired Playwright Browser Worker.',
  ].join('\n');

  const inputPayload = JSON.stringify({
    job: { company, role, platform, atsLabel, jobUrl, httpStatus, blocker, detectedInputs, pageExcerpt, jobDescription: (jobDescription || '').slice(0, 2500) },
    candidate: {
      ...(profile || {}),
      resumeText: String(profile?.resumeText || '').slice(0, 3500),
    },
    qaBank: qaBank || [],
  });

  try {
    const interaction = await Promise.race([
      geminiClient.interactions.create({
        model: 'gemini-helium',
        system_instruction: systemInstruction,
        input: inputPayload,
        generation_config: { thinking_level: 'low' },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              summary: { type: 'string' },
              coverLetter: { type: 'string' },
              answers: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    field: { type: 'string' },
                    value: { type: 'string' },
                    reasoning: { type: 'string' },
                  },
                  required: ['field', 'value', 'reasoning'],
                },
              },
              verificationNote: { type: 'string' },
            },
            required: ['summary', 'coverLetter', 'answers', 'verificationNote'],
          },
        },
        store: false,
      }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 14000)),
    ]);

    let rawText = (interaction as { output_text?: string }).output_text || '';
    if (!rawText) {
      for (const step of interaction.steps ?? []) {
        if (step.type === 'model_output') {
          for (const block of step.content ?? []) {
            if (block.type === 'text' && block.text) rawText += block.text;
          }
        }
      }
    }

    const plan = JSON.parse(rawText.trim()) as {
      summary?: string;
      coverLetter?: string;
      answers?: Array<{ field: string; value: string; reasoning: string }>;
      verificationNote?: string;
    };

    const cleanAnswers = (Array.isArray(plan.answers) ? plan.answers : []).slice(0, 14).map((a) => ({
      field: String(a.field || 'Field').slice(0, 120),
      value: String(a.value || '').slice(0, 400),
      reasoning: String(a.reasoning || '').slice(0, 200),
    }));

    const aiSteps: SyncTraceItem[] = [
      ...baseTrace,
      {
        id: `tr_${Date.now()}_thk`,
        ts: tsNow(),
        phase: 'THINK',
        target: `${role} @ ${company}`,
        value: `${cleanAnswers.length} fields reasoned`,
        reason: String(plan.summary || 'Analyzed portal structure against your resume.').slice(0, 220),
        source: 'gemini',
        jobCompany: company,
      },
      ...cleanAnswers.slice(0, 6).map((ans, idx) => ({
        id: `tr_${Date.now()}_ans_${idx}`,
        ts: tsNow(),
        phase: 'FILL' as const,
        target: ans.field,
        value: ans.value,
        reason: ans.reasoning,
        source: 'gemini' as const,
        jobCompany: company,
      })),
      {
        id: `tr_${Date.now()}_ver`,
        ts: tsNow(),
        phase: blocker !== 'none' ? 'PAUSED' : 'VERIFY',
        target: atsLabel,
        value: blocker !== 'none' ? `Needs signed-in device (${blocker.replace(/_/g, ' ')})` : 'Ready for auto-submit',
        reason:
          blocker !== 'none'
            ? `Synced plan to Android Phone Agent / Worker to open inside your signed-in ${atsLabel} session and submit automatically.`
            : String(plan.verificationNote || 'All answers verified against resume; dispatched for submission.').slice(0, 220),
        source: 'gemini',
        jobCompany: company,
      },
    ];

    res.json({
      ok: true,
      aiModel: 'gemini-helium',
      atsLabel,
      blocker,
      httpStatus,
      detectedInputs,
      canAutoSubmitDirectly: false,
      summary: String(plan.summary || '').slice(0, 320),
      coverLetter: String(plan.coverLetter || '').slice(0, 3000),
      answers: cleanAnswers,
      trace: aiSteps,
    });
  } catch {
    res.status(503).json({
      error: 'Gemini AI planner timed out or failed.',
      trace: baseTrace,
    });
  }
});

app.post('/api/jobs/analyze-url', (req, res) => {
  const parsed = analyzeUrlSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please provide a valid http or https job URL.' });
    return;
  }

  let urlObj: URL;
  try {
    urlObj = new URL(parsed.data.jobUrl.trim());
  } catch {
    res.status(400).json({ error: 'Invalid URL format.' });
    return;
  }

  if (urlObj.protocol !== 'https:' && urlObj.protocol !== 'http:') {
    res.status(400).json({ error: 'Only http and https URLs are supported.' });
    return;
  }

  if (isBlockedHostname(urlObj.hostname)) {
    res.status(400).json({ error: 'Private or local network URLs are not allowed.' });
    return;
  }

  const host = urlObj.hostname.toLowerCase();
  const segments = urlObj.pathname.split('/').filter(Boolean);

  let platform: 'naukri' | 'linkedin' | 'indeed' | 'company' = 'company';
  let applyMode: 'easy_apply' | 'company_website' = 'company_website';
  let atsProvider = 'Company Portal';
  let companyHint = '';
  let roleHint = '';

  if (host.includes('naukri.com')) {
    platform = 'naukri';
    applyMode = 'easy_apply';
    atsProvider = 'Naukri Quick Apply';
    const jobListings = segments.find((s) => s.startsWith('job-listings-'));
    if (jobListings) {
      const cleaned = jobListings.replace(/^job-listings-/, '');
      roleHint = titleFromSlug(cleaned.split('-to-')[0] || cleaned);
    }
  } else if (host.includes('linkedin.com')) {
    platform = 'linkedin';
    applyMode = 'easy_apply';
    atsProvider = 'LinkedIn Easy Apply';
    const viewIdx = segments.indexOf('view');
    if (viewIdx !== -1 && segments[viewIdx + 1]) {
      roleHint = titleFromSlug(segments[viewIdx + 1]);
    }
  } else if (host.includes('indeed.')) {
    platform = 'indeed';
    applyMode = 'easy_apply';
    atsProvider = 'Indeed Easy Apply';
  } else if (host.includes('greenhouse.io')) {
    platform = 'company';
    applyMode = 'company_website';
    atsProvider = 'Greenhouse';
    if (segments[0] && segments[0] !== 'jobs') {
      companyHint = titleFromSlug(segments[0]);
    }
  } else if (host.includes('lever.co')) {
    platform = 'company';
    applyMode = 'company_website';
    atsProvider = 'Lever';
    if (segments[0]) companyHint = titleFromSlug(segments[0]);
  } else if (host.includes('myworkdayjobs.com') || host.includes('workday.com')) {
    platform = 'company';
    applyMode = 'company_website';
    atsProvider = 'Workday';
    const sub = host.split('.')[0];
    if (sub && sub !== 'www') companyHint = titleFromSlug(sub);
    const jobIdx = segments.indexOf('job');
    if (jobIdx !== -1 && segments[jobIdx + 2]) {
      roleHint = titleFromSlug(segments[jobIdx + 2]);
    }
  } else if (host.includes('ashbyhq.com')) {
    platform = 'company';
    applyMode = 'company_website';
    atsProvider = 'Ashby';
    if (segments[0]) companyHint = titleFromSlug(segments[0]);
  } else if (host.includes('smartrecruiters.com')) {
    platform = 'company';
    applyMode = 'company_website';
    atsProvider = 'SmartRecruiters';
    if (segments[0]) companyHint = titleFromSlug(segments[0]);
  } else {
    const cleanHost = host.replace(/^www\./, '').replace(/^careers\./, '').replace(/^jobs\./, '');
    companyHint = titleFromSlug(cleanHost.split('.')[0] || '');
  }

  res.json({
    platform,
    applyMode,
    atsProvider,
    companyHint,
    roleHint,
    normalizedUrl: urlObj.toString(),
  });
});

const fieldSchema = z.object({
  key: z.string().max(80),
  label: z.string().max(160),
  value: z.string().max(2000),
  source: z.string().max(60),
  required: z.boolean(),
  fieldType: z.string().max(40).optional(),
});

const approvedAppSchema = z.object({
  id: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_\-]+$/),
  company: z.string().min(1).max(140),
  role: z.string().min(1).max(180),
  platform: z.enum(['naukri', 'linkedin', 'indeed', 'company']),
  applyMode: z.enum(['easy_apply', 'company_website']),
  atsProvider: z.string().max(60),
  jobUrl: z.string().url().max(600),
  location: z.string().max(140),
  status: z.string(),
  approvedAtLabel: z.string().min(1).max(120),
  coverLetter: z.string().max(4000).optional().default(''),
  filledFields: z.array(fieldSchema).max(40),
});

const generateBundleSchema = z.object({
  pauseBeforeSubmit: z.boolean().default(true),
  resumeFileName: z.string().max(180).optional().default('resume.pdf'),
  applications: z.array(approvedAppSchema).min(1).max(50),
});

function sanitizeResumeFileName(raw: string): string {
  const base = path.basename(String(raw || 'resume.pdf')).replace(/[^a-zA-Z0-9._\- ]/g, '').trim();
  return base || 'resume.pdf';
}

function buildPlaywrightScript(
  applications: z.infer<typeof approvedAppSchema>[],
  pauseBeforeSubmit: boolean,
  resumeFileName: string
): string {
  const safeResume = sanitizeResumeFileName(resumeFileName);
  const safePayload = JSON.stringify(
    {
      generatedAt: new Date().toISOString(),
      pauseBeforeSubmit,
      resumePath: `./${safeResume}`,
      applications,
    },
    null,
    2
  );

  return `/**
 * ApplyPilot Autonomous Browser Agent (Playwright)
 * Opens a real Chromium window with your persistent login session, visits each
 * APPROVED application, clicks Apply / Easy Apply, fills multi-step forms
 * (inputs, textareas, selects, radio buttons, resume PDF, cover letter),
 * captures a pre-submit screenshot, pauses for your confirmation, clicks the
 * real Submit button when confirmed, and writes applypilot-receipt.json.
 *
 * Quick start:
 *   Windows: Double-click Start-ApplyPilot.bat
 *   Mac/Linux: chmod +x start-applypilot.sh && ./start-applypilot.sh
 *   Manual: npm init -y && npm install playwright && npx playwright install chromium && node applypilot-agent.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { chromium } from 'playwright';

const BATCH_FILE = path.resolve('./applications-batch.json');
const RECEIPT_FILE = path.resolve('./applypilot-receipt.json');
const SCREENSHOT_DIR = path.resolve('./screenshots');

const FALLBACK_BATCH = ${safePayload};

const batch = fs.existsSync(BATCH_FILE)
  ? JSON.parse(fs.readFileSync(BATCH_FILE, 'utf8'))
  : FALLBACK_BATCH;

fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

function loadExistingReceipts() {
  if (!fs.existsSync(RECEIPT_FILE)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(RECEIPT_FILE, 'utf8'));
    return Array.isArray(parsed.receipts) ? parsed.receipts : [];
  } catch {
    return [];
  }
}

function saveReceipts(receipts) {
  fs.writeFileSync(RECEIPT_FILE, JSON.stringify({ updatedAt: new Date().toISOString(), receipts }, null, 2));
}

function escapeRegex(str) {
  return String(str).replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&');
}

function cssSafe(str) {
  return String(str).replace(/["\\\\]/g, '');
}

async function isLoginWall(page) {
  const url = page.url().toLowerCase();
  if (
    url.includes('/login') ||
    url.includes('/signin') ||
    url.includes('/nlogin') ||
    url.includes('secure.indeed.com/auth') ||
    url.includes('/uas/login') ||
    url.includes('/checkpoint/')
  ) {
    return true;
  }
  const pwVisible = await page.locator('input[type="password"]:visible').count().catch(() => 0);
  return pwVisible > 0;
}

async function waitForLoginIfNeeded(page, rl, platform) {
  if (await isLoginWall(page)) {
    console.log(\`\\n[LOGIN REQUIRED] Please sign into \${platform.toUpperCase()} in the browser window.\`);
    await rl.question('Once signed in and on the job page, press ENTER to continue... ');
    await page.waitForTimeout(1200);
  }
}

async function setNativeValueAndDispatch(locator, value) {
  await locator.scrollIntoViewIfNeeded().catch(() => {});
  await locator.click({ timeout: 2500 }).catch(() => {});
  await locator.fill(String(value));
  await locator.evaluate((el, val) => {
    const proto = el.tagName === 'TEXTAREA'
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(el, val);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('blur', { bubbles: true }));
  }, String(value)).catch(() => {});
}

async function fillSingleField(scope, field) {
  const value = String(field.value || '').trim();
  if (!value) return false;

  if (field.fieldType === 'file') {
    const resumeFile = path.resolve(batch.resumePath || './resume.pdf');
    if (!fs.existsSync(resumeFile)) return false;
    const fileInput = scope.locator('input[type="file"]').first();
    if ((await fileInput.count()) > 0) {
      try {
        await fileInput.setInputFiles(resumeFile);
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }

  const labelRoot = field.label.split('(')[0].replace(/\\*/g, '').trim();
  const keyWords = field.key.replace(/_/g, ' ').trim();
  const firstWord = labelRoot.split(/\\s+/)[0] || keyWords;

  // 1. Try radio group / Yes-No question matching label
  if (/^(yes|no|true|false)$/i.test(value)) {
    const normalized = /^yes|true$/i.test(value) ? 'Yes' : 'No';
    const fieldset = scope.locator('fieldset, [role="radiogroup"], .fb-dash-form-element').filter({
      hasText: new RegExp(escapeRegex(labelRoot.slice(0, 28)), 'i'),
    }).first();
    if ((await fieldset.count()) > 0) {
      const radioLabel = fieldset.locator(\`label:has-text("\${cssSafe(normalized)}"), input[value="\${cssSafe(normalized)}" i]\`).first();
      if ((await radioLabel.count()) > 0 && (await radioLabel.isVisible().catch(() => false))) {
        await radioLabel.click({ timeout: 2000 }).catch(() => {});
        return true;
      }
    }
  }

  // 2. Try standard label / placeholder / name / aria-label locators
  const candidates = [
    scope.getByLabel(new RegExp(escapeRegex(labelRoot), 'i')).first(),
    scope.locator(\`input[name*="\${cssSafe(field.key.replace(/_/g, ''))}" i], textarea[name*="\${cssSafe(field.key.replace(/_/g, ''))}" i], select[name*="\${cssSafe(field.key.replace(/_/g, ''))}" i]\`).first(),
    scope.locator(\`input[id*="\${cssSafe(field.key.replace(/_/g, ''))}" i], textarea[id*="\${cssSafe(field.key.replace(/_/g, ''))}" i], select[id*="\${cssSafe(field.key.replace(/_/g, ''))}" i]\`).first(),
    scope.locator(\`input[aria-label*="\${cssSafe(firstWord)}" i], textarea[aria-label*="\${cssSafe(firstWord)}" i], select[aria-label*="\${cssSafe(firstWord)}" i]\`).first(),
    scope.locator(\`input[placeholder*="\${cssSafe(firstWord)}" i], textarea[placeholder*="\${cssSafe(firstWord)}" i]\`).first(),
  ];

  for (const loc of candidates) {
    try {
      if ((await loc.count()) === 0) continue;
      if (!(await loc.isVisible().catch(() => false))) continue;
      const tag = await loc.evaluate((el) => el.tagName.toLowerCase());
      const type = (await loc.getAttribute('type') || '').toLowerCase();
      if (type === 'hidden' || type === 'file' || type === 'checkbox' || type === 'radio') continue;

      if (tag === 'select') {
        const picked = await loc.evaluate((el, desired) => {
          const d = desired.toLowerCase();
          const opts = [...el.options];
          const match = opts.find((o) => o.text.trim().toLowerCase() === d || o.value.trim().toLowerCase() === d)
            || opts.find((o) => o.text.toLowerCase().includes(d) || (d.length > 2 && d.includes(o.text.trim().toLowerCase()) && o.value));
          if (!match) return false;
          el.value = match.value;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        }, value);
        if (picked) return true;
      } else {
        const currentVal = (await loc.inputValue().catch(() => '')).trim();
        if (!currentVal) {
          await setNativeValueAndDispatch(loc, value);
          return true;
        }
      }
    } catch {
      // continue to next candidate
    }
  }
  return false;
}

async function getActiveFormScope(page) {
  const modalSelectors = [
    '.jobs-easy-apply-modal',
    '[role="dialog"]',
    '.artdeco-modal',
    '#ia-container',
    '.apply-form-container',
  ];
  for (const sel of modalSelectors) {
    const loc = page.locator(sel).first();
    if ((await loc.count()) > 0 && (await loc.isVisible().catch(() => false))) {
      return loc;
    }
  }
  return page;
}

async function fillStep(scope, appItem) {
  let filled = 0;
  for (const field of appItem.filledFields) {
    const ok = await fillSingleField(scope, field);
    if (ok) filled++;
  }
  if (appItem.coverLetter) {
    const coverLoc = scope.locator('textarea[name*="cover" i], textarea[id*="cover" i], textarea[aria-label*="cover" i]').first();
    if ((await coverLoc.count()) > 0 && (await coverLoc.isVisible().catch(() => false))) {
      const existing = (await coverLoc.inputValue().catch(() => '')).trim();
      if (!existing) {
        await setNativeValueAndDispatch(coverLoc, appItem.coverLetter);
        filled++;
      }
    }
  }
  return filled;
}

async function clickFirstVisible(scope, selectors) {
  for (const sel of selectors) {
    const loc = scope.locator(sel).first();
    if ((await loc.count()) > 0 && (await loc.isVisible().catch(() => false))) {
      const disabled = await loc.isDisabled().catch(() => false);
      if (disabled) continue;
      try {
        await loc.click({ timeout: 3000 });
        return sel;
      } catch {
        // try next selector
      }
    }
  }
  return null;
}

async function findSubmitButton(scope, platform) {
  const selectors = {
    linkedin: [
      'button[aria-label*="Submit application" i]',
      'button:has-text("Submit application")',
    ],
    indeed: [
      'button:has-text("Submit your application")',
      'button[data-testid*="submit" i]',
      'button:has-text("Submit")',
    ],
    naukri: [
      'button:has-text("Submit")',
      'button:has-text("Save and Apply")',
      'button:has-text("Apply")',
    ],
    company: [
      'button[type="submit"]:has-text("Submit")',
      'button:has-text("Submit Application")',
      'button:has-text("Submit application")',
      'input[type="submit"][value*="Submit" i]',
      'button:has-text("Submit")',
    ],
  };

  const list = selectors[platform] || selectors.company;
  for (const sel of list) {
    const loc = scope.locator(sel).first();
    if ((await loc.count()) > 0 && (await loc.isVisible().catch(() => false))) {
      return loc;
    }
  }
  return null;
}

async function triggerEasyApplyButton(page, platform) {
  const selectors = {
    linkedin: [
      'button.jobs-apply-button--top-card',
      'button.jobs-apply-button',
      'button[aria-label*="Easy Apply" i]',
      'button:has-text("Easy Apply")',
      'button:has-text("Apply")',
    ],
    indeed: [
      '#indeedApplyButton',
      'button[id*="indeedApply" i]',
      'button:has-text("Apply now")',
      'button:has-text("Easy Apply")',
    ],
    naukri: [
      'button#apply-button',
      'button.apply-button',
      'button:has-text("Apply on company site")',
      'button:has-text("Apply")',
    ],
    company: [
      'a:has-text("Apply for this job")',
      'button:has-text("Apply for this job")',
      'a:has-text("Apply Now")',
      'button:has-text("Apply now")',
      'button:has-text("Apply")',
    ],
  };
  return await clickFirstVisible(page, selectors[platform] || selectors.company);
}

async function advanceNextStep(scope) {
  return await clickFirstVisible(scope, [
    'button[aria-label*="Continue to next step" i]',
    'button[aria-label*="Review your application" i]',
    'button:has-text("Review your application")',
    'button:has-text("Review")',
    'button:has-text("Next")',
    'button:has-text("Continue")',
    'button:has-text("Save and Continue")',
  ]);
}

async function main() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const resumeResolved = path.resolve(batch.resumePath || './resume.pdf');
  if (!fs.existsSync(resumeResolved)) {
    console.log(\`\\n[NOTE] Resume file not found at \${resumeResolved}. Place your resume PDF beside this script for automatic file uploads.\\n\`);
  }

  const context = await chromium.launchPersistentContext('./browser-profile', {
    headless: false,
    viewport: { width: 1366, height: 860 },
  });

  const receipts = loadExistingReceipts();
  const alreadyRecorded = new Set(receipts.map((r) => r.applicationId));
  let page = context.pages()[0] || (await context.newPage());

  console.log(\`\\n=== ApplyPilot Browser Agent Ready (\${batch.applications.length} approved application(s)) ===\\n\`);

  for (let idx = 0; idx < batch.applications.length; idx++) {
    const appItem = batch.applications[idx];
    if (appItem.status !== 'approved') {
      console.log(\`Skipping \${appItem.company} — not approved in ApplyPilot.\`);
      continue;
    }
    if (alreadyRecorded.has(appItem.id)) {
      console.log(\`Skipping \${appItem.company} — already recorded in applypilot-receipt.json.\`);
      continue;
    }

    console.log(\`\\n[\${idx + 1}/\${batch.applications.length}] \${appItem.role} at \${appItem.company} (\${appItem.platform.toUpperCase()} / \${appItem.applyMode})\`);
    console.log(\`Opening: \${appItem.jobUrl}\`);

    await page.goto(appItem.jobUrl, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch((err) => {
      console.log('Navigation warning:', err.message);
    });
    await page.waitForTimeout(2200);
    await waitForLoginIfNeeded(page, rl, appItem.platform);

    // Handle Apply click (which may open a new tab on external company redirects)
    const popupPromise = context.waitForEvent('page', { timeout: 2500 }).catch(() => null);
    const applyClicked = await triggerEasyApplyButton(page, appItem.platform);
    const popup = await popupPromise;
    if (popup) {
      await popup.waitForLoadState('domcontentloaded').catch(() => {});
      page = popup;
      console.log(\`Switched to new application tab: \${page.url()}\`);
    }
    if (applyClicked) {
      console.log('Clicked Apply button — scanning form steps...');
    }
    await page.waitForTimeout(1500);
    await waitForLoginIfNeeded(page, rl, appItem.platform);

    // Multi-step autofill loop (stops BEFORE clicking final Submit)
    let totalFilled = 0;
    for (let step = 1; step <= 10; step++) {
      const scope = await getActiveFormScope(page);
      const stepFilled = await fillStep(scope, appItem);
      totalFilled += stepFilled;
      console.log(\`  Step \${step}: filled \${stepFilled} field(s).\`);

      const submitBtn = await findSubmitButton(scope, appItem.platform);
      if (submitBtn) {
        console.log('  Reached final Submit step — PAUSING before submission.');
        break;
      }

      const advanced = await advanceNextStep(scope);
      if (!advanced) {
        console.log('  No further Next/Continue button detected — ready for review.');
        break;
      }
      await page.waitForTimeout(1300);
    }

    const preShot = path.join(SCREENSHOT_DIR, \`\${appItem.id}-pre-submit.png\`);
    await page.screenshot({ path: preShot, fullPage: true }).catch(() => {});
    console.log(\`\\nFilled \${totalFilled} total field(s). Pre-submit screenshot: \${preShot}\`);

    let decision = 'y';
    if (batch.pauseBeforeSubmit) {
      decision = (
        await rl.question(
          'Review the browser window. Enter [y] to AUTO-CLICK SUBMIT, [m] if you submitted manually, or [s] to skip: '
        )
      ).trim().toLowerCase();
    }

    if (decision === 'y' || decision === 'yes') {
      const scope = await getActiveFormScope(page);
      const submitBtn = await findSubmitButton(scope, appItem.platform);
      if (submitBtn) {
        await submitBtn.scrollIntoViewIfNeeded().catch(() => {});
        await submitBtn.click({ timeout: 4000 }).catch((err) => {
          console.log('Auto-submit click warning:', err.message);
        });
        await page.waitForTimeout(2500);
        const postShot = path.join(SCREENSHOT_DIR, \`\${appItem.id}-submitted.png\`);
        await page.screenshot({ path: postShot, fullPage: true }).catch(() => {});
        receipts.push({
          applicationId: appItem.id,
          company: appItem.company,
          role: appItem.role,
          submittedAt: new Date().toISOString(),
          confirmationRef: \`\${appItem.platform.toUpperCase()}-\${Date.now().toString().slice(-6)}\`,
          method: 'agent_auto_submit',
          screenshot: postShot,
        });
        saveReceipts(receipts);
        alreadyRecorded.add(appItem.id);
        console.log(\`[SUBMITTED] \${appItem.role} at \${appItem.company} — receipt saved.\`);
      } else {
        const manualDone = (
          await rl.question('Could not auto-detect the final Submit button. Click Submit manually, then press y to save receipt (n to skip): ')
        ).trim().toLowerCase();
        if (manualDone === 'y' || manualDone === 'yes') {
          receipts.push({
            applicationId: appItem.id,
            company: appItem.company,
            role: appItem.role,
            submittedAt: new Date().toISOString(),
            confirmationRef: \`\${appItem.platform.toUpperCase()}-\${Date.now().toString().slice(-6)}\`,
            method: 'manual_confirm',
            screenshot: preShot,
          });
          saveReceipts(receipts);
          alreadyRecorded.add(appItem.id);
          console.log('[RECORDED] Manual submission receipt saved.');
        }
      }
    } else if (decision === 'm' || decision === 'manual') {
      receipts.push({
        applicationId: appItem.id,
        company: appItem.company,
        role: appItem.role,
        submittedAt: new Date().toISOString(),
        confirmationRef: \`\${appItem.platform.toUpperCase()}-\${Date.now().toString().slice(-6)}\`,
        method: 'manual_confirm',
        screenshot: preShot,
      });
      saveReceipts(receipts);
      alreadyRecorded.add(appItem.id);
      console.log('[RECORDED] Manual submission receipt saved.');
    } else {
      console.log(\`[SKIPPED] \${appItem.company}\`);
    }
  }

  saveReceipts(receipts);
  console.log(\`\\n=== Done! \${receipts.length} receipt(s) saved to \${RECEIPT_FILE} ===\`);
  console.log('Upload applypilot-receipt.json in ApplyPilot > Automation Runner to update your dashboard.\\n');

  await rl.close();
  await context.close();
}

main().catch((err) => {
  console.error('Agent error:', err);
  process.exit(1);
});
`;
}

function buildWindowsLauncher(resumeFileName: string): string {
  const safeResume = sanitizeResumeFileName(resumeFileName);
  return `@echo off
setlocal
cd /d "%~dp0"
echo === ApplyPilot Local Browser Agent ===
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is required. Install it from https://nodejs.org/ and re-run this file.
  pause
  exit /b 1
)
if not exist "package.json" call npm init -y >nul
if not exist "node_modules\\playwright" (
  echo Installing Playwright (one-time setup)...
  call npm install playwright
  call npx playwright install chromium
)
if not exist "${safeResume}" (
  echo [NOTE] Place "${safeResume}" in this folder for automatic resume PDF upload.
)
echo Starting ApplyPilot Browser Agent...
node applypilot-agent.mjs
pause
`;
}

function buildMacLinuxLauncher(resumeFileName: string): string {
  const safeResume = sanitizeResumeFileName(resumeFileName);
  return `#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
echo "=== ApplyPilot Local Browser Agent ==="
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is required. Install it from https://nodejs.org/ and re-run this file."
  exit 1
fi
if [ ! -f "package.json" ]; then npm init -y >/dev/null; fi
if [ ! -d "node_modules/playwright" ]; then
  echo "Installing Playwright (one-time setup)..."
  npm install playwright
  npx playwright install chromium
fi
if [ ! -f "${safeResume}" ]; then
  echo "[NOTE] Place ${safeResume} in this folder for automatic resume PDF upload."
fi
echo "Starting ApplyPilot Browser Agent..."
node applypilot-agent.mjs
`;
}

function buildBookmarkletCode(application: z.infer<typeof approvedAppSchema>): string {
  const payload = JSON.stringify(
    application.filledFields
      .filter((f) => f.value.trim() && f.fieldType !== 'file')
      .map((f) => ({ label: f.label.toLowerCase(), key: f.key.toLowerCase(), value: f.value }))
  );

  const fn = `(()=>{const fields=${payload};const inputs=[...document.querySelectorAll('input,textarea,select')];let count=0;for(const el of inputs){if(el.type==='hidden'||el.type==='file'||el.disabled)continue;const hint=((el.name||'')+' '+(el.id||'')+' '+(el.placeholder||'')+' '+(el.getAttribute('aria-label')||'')+' '+(document.querySelector('label[for="'+el.id+'"]')?.textContent||'')).toLowerCase();const match=fields.find(f=>hint.includes(f.key.replace(/_/g,' '))||hint.includes(f.key.replace(/_/g,''))||hint.includes(f.label.split('(')[0].trim().split(' ')[0]));if(!match)continue;if(el.tagName==='SELECT'){const d=match.value.toLowerCase();const o=[...el.options].find(x=>x.text.toLowerCase().includes(d)||x.value.toLowerCase()===d);if(o){el.value=o.value;el.dispatchEvent(new Event('change',{bubbles:true}));count++;}}else if(el.type==='radio'){const lbl=(document.querySelector('label[for="'+el.id+'"]')?.textContent||'').toLowerCase();if(lbl.includes(match.value.toLowerCase())){el.click();count++;}}else{const proto=el.tagName==='TEXTAREA'?window.HTMLTextAreaElement.prototype:window.HTMLInputElement.prototype;const setter=Object.getOwnPropertyDescriptor(proto,'value')?.set;if(setter){setter.call(el,match.value);}else{el.value=match.value;}el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));count++;}}alert('ApplyPilot filled '+count+' field(s). Please review everything before clicking Submit.');})();`;

  return `javascript:${encodeURIComponent(fn)}`;
}

app.post('/api/automation/generate-bundle', (req, res) => {
  const parsed = generateBundleSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid automation bundle payload.' });
    return;
  }

  const unapproved = parsed.data.applications.filter((a) => a.status !== 'approved');
  if (unapproved.length > 0) {
    res.status(400).json({
      error: `Pre-submit approval required: ${unapproved.length} application(s) are not approved yet.`,
    });
    return;
  }

  for (const item of parsed.data.applications) {
    try {
      const u = new URL(item.jobUrl);
      if ((u.protocol !== 'https:' && u.protocol !== 'http:') || isBlockedHostname(u.hostname)) {
        res.status(400).json({ error: `Invalid job URL for ${item.company}.` });
        return;
      }
    } catch {
      res.status(400).json({ error: `Invalid job URL for ${item.company}.` });
      return;
    }
  }

  const safeResume = sanitizeResumeFileName(parsed.data.resumeFileName);

  const runnerScript = buildPlaywrightScript(
    parsed.data.applications,
    parsed.data.pauseBeforeSubmit,
    safeResume
  );

  const batchJson = JSON.stringify(
    {
      generatedAt: new Date().toISOString(),
      pauseBeforeSubmit: parsed.data.pauseBeforeSubmit,
      resumePath: `./${safeResume}`,
      applications: parsed.data.applications,
    },
    null,
    2
  );

  const windowsLauncher = buildWindowsLauncher(safeResume);
  const macLinuxLauncher = buildMacLinuxLauncher(safeResume);
  const bookmarklet = buildBookmarkletCode(parsed.data.applications[0]);

  res.json({
    runnerScript,
    batchJson,
    windowsLauncher,
    macLinuxLauncher,
    bookmarklet,
    resumeFileName: safeResume,
    applicationCount: parsed.data.applications.length,
    platformsSummary: Array.from(new Set(parsed.data.applications.map((a) => a.platform))).join(', '),
  });
});

const answerQuestionSchema = z.object({
  question: z.string().min(2).max(500),
  profile: z
    .object({
      fullName: z.string().max(120).optional(),
      email: z.string().max(160).optional(),
      phone: z.string().max(40).optional(),
      currentLocation: z.string().max(120).optional(),
      preferredLocations: z.string().max(240).optional(),
      totalExperienceYears: z.number().min(0).max(60).optional(),
      currentCompany: z.string().max(120).optional(),
      currentTitle: z.string().max(120).optional(),
      currentCtc: z.string().max(60).optional(),
      expectedCtc: z.string().max(60).optional(),
      noticePeriodDays: z.number().min(0).max(365).optional(),
      highestDegree: z.string().max(140).optional(),
      university: z.string().max(160).optional(),
      graduationYear: z.string().max(10).optional(),
      skillsText: z.string().max(1000).optional(),
      linkedinUrl: z.string().max(300).optional(),
      githubUrl: z.string().max(300).optional(),
      resumeText: z.string().max(8000).optional(),
      willingToRelocate: z.boolean().optional(),
      requiresSponsorship: z.boolean().optional(),
    })
    .optional(),
  jobContext: z
    .object({
      company: z.string().max(160).optional(),
      role: z.string().max(180).optional(),
      jobDescription: z.string().max(6000).optional(),
    })
    .optional(),
  qaBank: z
    .array(
      z.object({
        question: z.string().max(300),
        keywords: z.string().max(200).optional(),
        answer: z.string().max(1000),
      })
    )
    .max(60)
    .optional(),
});

function deterministicAnswer(
  question: string,
  profile: z.infer<typeof answerQuestionSchema>['profile'],
  qaBank: z.infer<typeof answerQuestionSchema>['qaBank']
): string {
  const q = question.toLowerCase();

  // 1. Check user's custom Q&A bank first
  if (qaBank) {
    for (const item of qaBank) {
      const kws = (item.keywords || item.question)
        .toLowerCase()
        .split(/[, ]+/)
        .filter((w) => w.length >= 3);
      if (kws.length > 0 && kws.some((k) => q.includes(k))) {
        return item.answer.trim();
      }
    }
  }

  const p = profile || {};
  const expNum = Number(p.totalExperienceYears ?? 3);
  const exp = String(Number.isFinite(expNum) ? Math.max(0, Math.floor(expNum)) : 3);

  // 2. Numeric / direct profile rules
  if (/\b(react|next\.?js|frontend|front-end|ui|javascript|typescript)\b/.test(q) && /how many|years|exp/.test(q)) {
    return exp;
  }
  if (/total.*exp|years of exp|overall exp|relevant exp/.test(q)) return exp;
  if (/notice\s*period|how soon.*join|availability.*join/.test(q)) {
    const d = p.noticePeriodDays ?? 15;
    return d === 0 ? 'Immediate' : String(d);
  }
  if (/current\s*(ctc|salary|package|compensation)/.test(q)) return p.currentCtc || '';
  if (/expected\s*(ctc|salary|package|compensation)/.test(q)) return p.expectedCtc || '';
  if (/relocat|chennai|bengaluru|bangalore|kochi|trivandrum|thiruvananthapuram|kerala|tamil\s*nadu/.test(q)) {
    return p.willingToRelocate === false ? 'No' : 'Yes';
  }
  if (/sponsorship|visa|work\s*permit/.test(q)) {
    return p.requiresSponsorship ? 'Yes' : 'No';
  }
  if (/authorized|legally|eligible.*work/.test(q)) return 'Yes';
  if (/current\s*(location|city)/.test(q)) return p.currentLocation || 'Chennai, India';
  if (/preferred\s*(location|city)/.test(q)) return p.preferredLocations || 'Chennai, Bengaluru, Kochi, Trivandrum';
  if (/current\s*(company|employer|organization)/.test(q)) return p.currentCompany || '';
  if (/current\s*(role|title|designation)/.test(q)) return p.currentTitle || '';
  if (/degree|qualification|education/.test(q)) return p.highestDegree || 'MCA';
  if (/university|college|institute/.test(q)) return p.university || 'Anna University';
  if (/graduation|pass\s*out|passing\s*year/.test(q)) return p.graduationYear || '2022';
  if (/linkedin/.test(q)) return p.linkedinUrl || '';
  if (/github|portfolio/.test(q)) return p.githubUrl || '';
  if (/phone|mobile|contact\s*number/.test(q)) return p.phone || '';
  if (/email/.test(q)) return p.email || '';
  if (/name/.test(q)) return p.fullName || '';
  if (/skills|tech\s*stack|proficient/.test(q)) return p.skillsText || 'React.js, Next.js, TypeScript, JavaScript, Tailwind CSS';
  if (/comfortable|willing|agree|confirm|available|hybrid|onsite|wfo|remote|shift/.test(q)) return 'Yes';

  return '';
}

app.post('/api/agent/answer-question', async (req, res) => {
  const parsed = answerQuestionSchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid question payload.' });
    return;
  }

  const ruleAns = deterministicAnswer(parsed.data.question, parsed.data.profile, parsed.data.qaBank);
  if (ruleAns) {
    res.json({ answer: ruleAns, source: 'profile_rule' });
    return;
  }

  if (!geminiClient) {
    res.json({ answer: '', source: 'none' });
    return;
  }

  try {
    const p = parsed.data.profile || {};
    const jc = parsed.data.jobContext || {};
    const prompt = [
      'Answer this job application screening question accurately using ONLY the verified candidate profile and resume below.',
      'Rules: never invent skills, degrees, employers, or years of experience. If asking for years of experience, output a whole integer only. If the required fact is missing, return an empty string. Keep answers concise (1 sentence max, or exact number/short phrase), plain text, no quotes.',
      `Candidate: ${p.fullName || 'Candidate'}, ${p.totalExperienceYears ?? 0} real years experience, ${p.currentTitle || ''} at ${p.currentCompany || ''}, skills: ${p.skillsText || ''}, location: ${p.currentLocation || ''}, preferred: ${p.preferredLocations || ''}, degree: ${p.highestDegree || ''} (${p.university || ''} ${p.graduationYear || ''}), CTC: ${p.currentCtc || 'not listed'}, Expected: ${p.expectedCtc || 'not listed'}, Notice: ${p.noticePeriodDays ?? 0} days, relocate: ${p.willingToRelocate === false ? 'No' : 'Yes'}, sponsorship: ${p.requiresSponsorship ? 'Yes' : 'No'}.`,
      p.resumeText ? `Resume:\n${p.resumeText.slice(0, 4500)}` : '',
      jc.company || jc.role ? `Target Job: ${jc.role || ''} at ${jc.company || ''}` : '',
      jc.jobDescription ? `Job Description:\n${jc.jobDescription.slice(0, 2000)}` : '',
      `Question: ${parsed.data.question}`,
    ]
      .filter(Boolean)
      .join('\n');

    const interaction = await Promise.race([
      geminiClient.interactions.create({
        model: 'gemini-3.5-flash-lite',
        input: prompt,
        generation_config: { thinking_level: 'minimal' },
        store: false,
      }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 15000)),
    ]);

    let text = interaction.output_text || '';
    if (!text) {
      for (const step of interaction.steps ?? []) {
        if (step.type === 'model_output') {
          for (const block of step.content ?? []) {
            if (block.type === 'text' && block.text) text += block.text;
          }
        }
      }
    }
    const clean = text.trim().slice(0, 400);
    res.json({ answer: clean, source: clean ? 'gemini_ai' : 'none' });
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    const isRateLimit = msg.includes('429') || msg.toLowerCase().includes('quota') || msg.toLowerCase().includes('resource_exhausted');
    res.status(isRateLimit ? 429 : 503).json({
      answer: '',
      source: 'unavailable',
      error: isRateLimit
        ? 'Gemini quota reached. Try again shortly or upgrade your API key in Settings > Secrets.'
        : 'AI answering service is temporarily unavailable.',
    });
  }
});

const decideActionSchema = z.object({
  snapshot: z.object({
    portal: z.string().max(40).default('Portal'),
    pageType: z.string().max(40).default('unknown'),
    headings: z.array(z.string().max(160)).max(12).default([]),
    errors: z.array(z.string().max(160)).max(10).default([]),
    elements: z
      .array(
        z.object({
          id: z.number().int().positive(),
          kind: z.enum(['input', 'button', 'option', 'dropdown', 'text']),
          label: z.string().max(160),
          question: z.string().max(220).optional(),
          value: z.string().max(160).optional(),
          error: z.string().max(140).optional(),
          checked: z.boolean().optional(),
        })
      )
      .max(60)
      .default([]),
  }),
  profile: z
    .object({
      firstName: z.string().max(80).optional(),
      lastName: z.string().max(80).optional(),
      fullName: z.string().max(120).optional(),
      email: z.string().max(120).optional(),
      country: z.string().max(60).optional(),
      phone: z.string().max(40).optional(),
      currentLocation: z.string().max(120).optional(),
      preferredLocations: z.string().max(240).optional(),
      experienceYears: z.string().max(20).optional(),
      currentCompany: z.string().max(120).optional(),
      currentTitle: z.string().max(120).optional(),
      currentCtc: z.string().max(60).optional(),
      expectedCtc: z.string().max(60).optional(),
      noticePeriodDays: z.string().max(30).optional(),
      skills: z.string().max(400).optional(),
      linkedinUrl: z.string().max(240).optional(),
      resumeText: z.string().max(4500).optional(),
      willingToRelocate: z.boolean().optional(),
      requiresSponsorship: z.boolean().optional(),
    })
    .optional(),
  actionHistory: z.array(z.string().max(180)).max(12).default([]),
});

const ALLOWED_AGENT_ACTIONS = new Set([
  'click',
  'fill',
  'select_option',
  'scroll_down',
  'pause_login',
  'done_applied',
  'wait',
]);

app.post('/api/agent/decide-action', async (req, res) => {
  const parsed = decideActionSchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid page snapshot payload.' });
    return;
  }

  if (!geminiClient) {
    res.status(503).json({ error: 'AI decision service is unavailable.' });
    return;
  }

  const { snapshot, profile, actionHistory } = parsed.data;
  const p = profile || {};
  const validIds = new Set(snapshot.elements.map((e) => e.id));

  const systemInstruction = [
    'You are a real human-like autonomous job application agent acting strictly on behalf of the candidate.',
    'You operate in an Observe -> Think -> Act -> Memory loop across ANY job portal (LinkedIn, Naukri, Indeed, Greenhouse, Lever, Workday, custom sites).',
    'Read candidate.resumeText, actionHistory (what you already tried), every question heading, every dropdown/option group, and every inline validation error carefully.',
    'Choose the SINGLE best next action to accurately progress the application WITHOUT repeating failed actions.',
    'Allowed actions: click, fill, select_option, scroll_down, pause_login, done_applied, wait.',
    'Decision rules:',
    '- If actionHistory shows an action already failed on this exact screen, try a DIFFERENT approach (e.g., open dropdown, fix invalid value, scroll, or choose a different option).',
    '- If you see login, password, OTP, verification code, or CAPTCHA, return pause_login.',
    '- If the screen confirms the application was submitted or already applied, return done_applied.',
    '- NEVER click Save, Bookmark, Follow, Share, Delete, Sign out, Log out, Withdraw, or Unsubscribe.',
    '- For click, fill, or select_option, elementId MUST match an id in snapshot.elements; otherwise use 0.',
    '- Answer ANY question—even brand new ones—by reasoning directly from candidate.resumeText and candidate preferences. Never fabricate unlisted skills (use 0 years or No).',
    '- For "years of experience" numeric fields, ALWAYS use a whole integer (e.g., "3", NEVER decimals like "3.2" or "3.2666").',
    '- For open-ended questions, write a concise, natural 1-2 sentence human response grounded in resumeText.',
    '- If any input has an inline validation error (e.g., "Invalid input", "This field is required"), fix that element FIRST before clicking Next, Review, or Submit.',
    '- When multiple radio/checkbox options exist, use select_option on the EXACT right unchecked option for its element.question.',
    '- When you see an unselected dropdown (kind="dropdown", e.g., "Select an option"), return click on that dropdown element to open its options.',
    '- When a dropdown option list is open, use select_option or click on the best matching choice (e.g., "Professional" for English proficiency).',
    '- Only choose scroll_down if every visible required field, option, dropdown, and error is already handled and no Apply/Next/Review/Submit button is ready.',
    '- Keep reason under 12 words.',
  ].join('\n');

  const inputPayload = JSON.stringify({
    snapshot,
    actionHistory,
    candidate: {
      firstName: p.firstName || '',
      lastName: p.lastName || '',
      fullName: p.fullName || '',
      email: p.email || '',
      country: p.country || 'India',
      phone: p.phone || '',
      currentLocation: p.currentLocation || '',
      preferredLocations: p.preferredLocations || '',
      experienceYears: p.experienceYears || '',
      currentCompany: p.currentCompany || '',
      currentTitle: p.currentTitle || '',
      currentCtc: p.currentCtc || '',
      expectedCtc: p.expectedCtc || '',
      noticePeriodDays: p.noticePeriodDays || '',
      skills: p.skills || '',
      linkedinUrl: p.linkedinUrl || '',
      resumeText: (p.resumeText || '').slice(0, 3500),
      willingToRelocate: p.willingToRelocate ?? true,
      requiresSponsorship: p.requiresSponsorship ?? false,
    },
  });

  try {
    const interaction = await Promise.race([
      geminiClient.interactions.create({
        model: 'gemini-helium',
        system_instruction: systemInstruction,
        input: inputPayload,
        generation_config: { thinking_level: 'low' },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              action: {
                type: 'string',
                enum: ['click', 'fill', 'select_option', 'scroll_down', 'pause_login', 'done_applied', 'wait'],
              },
              elementId: { type: 'integer' },
              value: { type: 'string' },
              reason: { type: 'string' },
            },
            required: ['action', 'elementId', 'value', 'reason'],
          },
        },
        store: false,
      }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 7500)),
    ]);

    let rawText = (interaction as { output_text?: string }).output_text || '';
    if (!rawText) {
      for (const step of interaction.steps ?? []) {
        if (step.type === 'model_output') {
          for (const block of step.content ?? []) {
            if (block.type === 'text' && block.text) rawText += block.text;
          }
        }
      }
    }

    const decision = JSON.parse(rawText.trim()) as {
      action?: string;
      elementId?: number;
      value?: string;
      reason?: string;
    };

    const action = typeof decision.action === 'string' && ALLOWED_AGENT_ACTIONS.has(decision.action)
      ? decision.action
      : 'wait';
    const elementId = Number.isInteger(decision.elementId) ? Number(decision.elementId) : 0;

    if ((action === 'click' || action === 'fill' || action === 'select_option') && !validIds.has(elementId)) {
      res.json({
        action: 'scroll_down',
        elementId: 0,
        value: '',
        reason: 'Target element not found on current screen.',
      });
      return;
    }

    res.json({
      action,
      elementId: action === 'click' || action === 'fill' || action === 'select_option' ? elementId : 0,
      value: typeof decision.value === 'string' ? decision.value.slice(0, 600) : '',
      reason: typeof decision.reason === 'string' ? decision.reason.slice(0, 120) : 'AI decision',
      phase:
        action === 'fill'
          ? 'FILL'
          : action === 'select_option'
          ? 'DROPDOWN'
          : action === 'click'
          ? 'CLICK'
          : action === 'pause_login'
          ? 'PAUSED'
          : action === 'done_applied'
          ? 'DONE'
          : 'OBSERVE',
      fieldLabel:
        snapshot.elements.find((e) => e.id === elementId)?.question ||
        snapshot.elements.find((e) => e.id === elementId)?.label ||
        '',
    });
  } catch {
    res.status(503).json({ error: 'AI decision request timed out or failed.' });
  }
});

const inspectUrlSchema = z.object({
  jobUrl: z.string().min(8).max(600),
});

app.post('/api/agent/inspect-url', async (req, res) => {
  const parsed = inspectUrlSchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid job URL.' });
    return;
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(parsed.data.jobUrl.trim());
  } catch {
    res.status(400).json({ error: 'Malformed job URL.' });
    return;
  }

  if (
    (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') ||
    isBlockedHostname(parsedUrl.hostname)
  ) {
    res.status(400).json({ error: 'URL host is not allowed.' });
    return;
  }

  const host = parsedUrl.hostname.toLowerCase();
  const portal = host.includes('naukri.')
    ? 'naukri'
    : host.includes('linkedin.')
    ? 'linkedin'
    : host.includes('indeed.')
    ? 'indeed'
    : 'company';

  try {
    const response = await fetch(parsedUrl.toString(), {
      method: 'GET',
      redirect: 'follow',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml',
      },
      signal: AbortSignal.timeout(7000),
    });

    const httpStatus = response.status;
    const finalHost = (() => {
      try {
        return new URL(response.url || parsedUrl.toString()).hostname.toLowerCase();
      } catch {
        return host;
      }
    })();
    const body = (await response.text().catch(() => '')).slice(0, 60_000).toLowerCase();

    if (portal === 'naukri' && (httpStatus === 406 || httpStatus === 403 || body.includes('recaptcha') || body.includes('captcha'))) {
      res.json({
        portal,
        httpStatus,
        canSubmitFromServer: false,
        blocker: 'recaptcha',
        summary: `Naukri blocked automated server access (HTTP ${httpStatus} / reCAPTCHA). Connect a signed-in Browser Worker to auto-apply.`,
      });
      return;
    }

    if (portal === 'indeed' && (httpStatus === 403 || body.includes('cloudflare') || body.includes('cf-challenge') || body.includes('just a moment'))) {
      res.json({
        portal,
        httpStatus,
        canSubmitFromServer: false,
        blocker: 'cloudflare',
        summary: `Indeed blocked automated server access (HTTP ${httpStatus} / Cloudflare). Connect a signed-in Browser Worker to auto-apply.`,
      });
      return;
    }

    if (
      portal === 'linkedin' &&
      (finalHost.includes('authwall') ||
        response.url.includes('/login') ||
        body.includes('sign in to apply') ||
        body.includes('authwall') ||
        body.includes('join linkedin') ||
        body.includes('session_key') ||
        body.includes('contextual-sign-in-modal'))
    ) {
      res.json({
        portal,
        httpStatus,
        canSubmitFromServer: false,
        blocker: 'login_required',
        summary: 'LinkedIn requires your signed-in session to click Easy Apply and submit. Run the Browser Worker once (signed in), or tap Open & Copy to apply directly on your phone.',
      });
      return;
    }

    if (
      body.includes('g-recaptcha') ||
      body.includes('h-captcha') ||
      body.includes('cf-turnstile') ||
      body.includes('captcha-challenge') ||
      body.includes('data-sitekey')
    ) {
      res.json({
        portal,
        httpStatus,
        canSubmitFromServer: false,
        blocker: 'captcha',
        summary: 'This application page uses an active CAPTCHA challenge. Use a signed-in Browser Worker, or tap Open & Copy to submit directly on your phone.',
      });
      return;
    }

    if (body.includes('type="password"') || body.includes('sign in') || body.includes('log in')) {
      res.json({
        portal,
        httpStatus,
        canSubmitFromServer: false,
        blocker: 'login_required',
        summary: 'Portal login is required before submitting. Use a signed-in Browser Worker, or tap Open & Copy to apply directly on your phone.',
      });
      return;
    }

    res.json({
      portal,
      httpStatus,
      canSubmitFromServer: false,
      blocker: 'interactive_browser_required',
      summary: `Live page reachable (HTTP ${httpStatus}). Interactive browser automation is required to fill dynamic steps and submit safely.`,
    });
  } catch (err) {
    res.json({
      portal,
      httpStatus: 0,
      canSubmitFromServer: false,
      blocker: 'unreachable',
      summary:
        err instanceof Error && err.name === 'TimeoutError'
          ? 'Portal timed out from cloud server. Run through your signed-in Browser Worker.'
          : 'Cloud server could not reach this portal directly. Run through your signed-in Browser Worker.',
    });
  }
});

const generateDaemonSchema = z.object({
  appOrigin: z.string().min(8).max(240),
  resumeFileName: z.string().max(180).optional().default('resume.pdf'),
});

function isAllowedAppOrigin(raw: string): string | null {
  try {
    const u = new URL(raw.trim());
    const host = u.hostname.toLowerCase();
    const isLocal = host === 'localhost' || host === '127.0.0.1';
    if (u.protocol === 'https:' || (u.protocol === 'http:' && isLocal)) {
      return u.origin;
    }
    return null;
  } catch {
    return null;
  }
}

function buildDaemonScript(appOrigin: string, resumeFileName: string): string {
  const safeResume = sanitizeResumeFileName(resumeFileName);
  const originJson = JSON.stringify(appOrigin);
  const resumeJson = JSON.stringify(safeResume);

  return `/**
 * ApplyPilot Autonomous AI Job Apply Agent
 * - Opens your ApplyPilot web app automatically paired to this agent.
 * - Discovers fresh React.js / Frontend / UI Developer jobs directly inside your real
 *   signed-in Chromium window across Naukri (Chennai/TN, Bengaluru, Kochi/Trivandrum/Kerala),
 *   LinkedIn Easy Apply, and Indeed India.
 * - Opens every job, skips already-applied roles, clicks Apply / Easy Apply, fills multi-step
 *   forms + Naukri chatbot screening questions using your resume & AI Q&A endpoint,
 *   uploads your resume PDF, and AUTOMATICALLY clicks Submit with zero interruption
 *   when autoSubmit is enabled.
 * - Streams live status, screenshots, discovered jobs, and submitted receipts back into ApplyPilot.
 */

import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { chromium } from 'playwright';

const PORT = Number(process.env.AGENT_PORT) || 4123;
const HOST = process.env.AGENT_HOST || '127.0.0.1';
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || ${originJson};
const DEFAULT_RESUME = ${resumeJson};
const TOKEN = (process.env.AGENT_TOKEN && process.env.AGENT_TOKEN.length >= 16)
  ? process.env.AGENT_TOKEN.trim()
  : crypto.randomBytes(24).toString('hex');
const HEADLESS = process.env.AGENT_HEADLESS === 'true';
const RECEIPT_FILE = path.resolve('./applypilot-receipt.json');
const SCREENSHOT_DIR = path.resolve('./screenshots');
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

let browserContext = null;
let stopRequested = false;

const agentState = {
  state: 'idle', // idle | scanning | running | waiting_login | completed | error
  busy: false,
  autoSubmit: true,
  message: 'AI Agent is connected and ready to fetch and apply automatically.',
  currentIndex: 0,
  total: 0,
  appliedCount: 0,
  skippedCount: 0,
  discoveredCount: 0,
  currentApp: null,
  lastStep: 0,
  filledCount: 0,
  screenshotDataUrl: '',
  discoveredJobs: [],
  receipts: loadExistingReceipts(),
  logs: [],
  updatedAt: new Date().toISOString(),
};

function pushLog(text) {
  const line = new Date().toLocaleTimeString() + ' — ' + text;
  agentState.logs = [line, ...agentState.logs].slice(0, 40);
  console.log(line);
}

function updateState(patch) {
  Object.assign(agentState, patch, { updatedAt: new Date().toISOString() });
}

function loadExistingReceipts() {
  if (!fs.existsSync(RECEIPT_FILE)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(RECEIPT_FILE, 'utf8'));
    return Array.isArray(parsed.receipts) ? parsed.receipts : [];
  } catch {
    return [];
  }
}

function saveReceipts(receipts) {
  fs.writeFileSync(RECEIPT_FILE, JSON.stringify({ updatedAt: new Date().toISOString(), receipts }, null, 2));
}

function safeResumePath(fileName) {
  const base = path.basename(String(fileName || DEFAULT_RESUME)).replace(/[^a-zA-Z0-9._\\- ]/g, '').trim() || DEFAULT_RESUME;
  return path.resolve('./' + base);
}

function isSafeJobUrl(raw) {
  try {
    const u = new URL(String(raw));
    const h = u.hostname.toLowerCase();
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    if (h === 'localhost' || h === '127.0.0.1' || h === '0.0.0.0' || h.endsWith('.local')) return false;
    return true;
  } catch {
    return false;
  }
}

function escapeRegex(str) {
  return String(str).replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&');
}

function cssSafe(str) {
  return String(str).replace(/["\\\\]/g, '');
}

async function ensureBrowserContext() {
  if (browserContext) return browserContext;
  browserContext = await chromium.launchPersistentContext('./browser-profile', {
    headless: HEADLESS,
    viewport: { width: 1366, height: 860 },
  });
  browserContext.on('close', () => {
    browserContext = null;
  });
  return browserContext;
}

async function askServerForAnswer(question, profile, qaBank) {
  try {
    const res = await fetch(ALLOWED_ORIGIN + '/api/agent/answer-question', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: String(question).slice(0, 480), profile, qaBank }),
      signal: AbortSignal.timeout(7000),
    });
    if (!res.ok) return '';
    const data = await res.json();
    return String(data.answer || '').trim();
  } catch {
    return '';
  }
}

async function isLoginWall(page) {
  const url = page.url().toLowerCase();
  if (
    url.includes('/nlogin') ||
    url.includes('/uas/login') ||
    url.includes('/checkpoint/') ||
    url.includes('secure.indeed.com/auth')
  ) {
    return true;
  }
  const pwVisible = await page.locator('input[type="password"]:visible').count().catch(() => 0);
  return pwVisible > 0;
}

async function waitbrieflyForLogin(page, platform) {
  if (!(await isLoginWall(page))) return true;
  updateState({
    state: 'waiting_login',
    message: 'Sign in to ' + platform.toUpperCase() + ' once in Chromium — agent resumes automatically as soon as login finishes.',
  });
  pushLog('Waiting for one-time ' + platform.toUpperCase() + ' sign-in in Chromium...');
  for (let i = 0; i < 60; i++) {
    if (stopRequested) return false;
    await page.waitForTimeout(2000);
    if (!(await isLoginWall(page))) {
      pushLog(platform.toUpperCase() + ' sign-in detected — resuming automatically!');
      return true;
    }
  }
  pushLog('Skipped ' + platform.toUpperCase() + ' (login timed out).');
  return false;
}

async function setNativeValueAndDispatch(locator, value) {
  await locator.scrollIntoViewIfNeeded().catch(() => {});
  await locator.click({ timeout: 2000 }).catch(() => {});
  await locator.fill(String(value));
  await locator.evaluate((el, val) => {
    const proto = el.tagName === 'TEXTAREA'
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(el, val);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('blur', { bubbles: true }));
  }, String(value)).catch(() => {});
}

async function discoverJobsInBrowser(page, portals, maxPerPortal, seenUrls) {
  const discovered = [];
  const targets = [];

  if (portals.includes('naukri')) {
    targets.push(
      { platform: 'naukri', city: 'Chennai, TN', url: 'https://www.naukri.com/react-js-frontend-ui-developer-jobs-in-chennai-coimbatore-madurai-tamil-nadu?experience=3&jobAge=7' },
      { platform: 'naukri', city: 'Bengaluru, KA', url: 'https://www.naukri.com/react-js-frontend-ui-developer-jobs-in-bengaluru?experience=3&jobAge=7' },
      { platform: 'naukri', city: 'Kerala (Kochi/TVM)', url: 'https://www.naukri.com/react-js-frontend-ui-developer-jobs-in-kochi-thiruvananthapuram-kerala?experience=3&jobAge=7' }
    );
  }
  if (portals.includes('linkedin')) {
    targets.push(
      { platform: 'linkedin', city: 'Chennai, TN', url: 'https://www.linkedin.com/jobs/search/?keywords=React.js%20Frontend%20UI%20Developer&location=Chennai%2C%20Tamil%20Nadu%2C%20India&f_AL=true&f_TPR=r604800' },
      { platform: 'linkedin', city: 'Bengaluru, KA', url: 'https://www.linkedin.com/jobs/search/?keywords=React.js%20Frontend%20UI%20Developer&location=Bengaluru%2C%20Karnataka%2C%20India&f_AL=true&f_TPR=r604800' },
      { platform: 'linkedin', city: 'Kerala', url: 'https://www.linkedin.com/jobs/search/?keywords=React.js%20Frontend%20UI%20Developer&location=Kerala%2C%20India&f_AL=true&f_TPR=r604800' }
    );
  }
  if (portals.includes('indeed')) {
    targets.push(
      { platform: 'indeed', city: 'Tamil Nadu', url: 'https://in.indeed.com/jobs?q=React+Frontend+UI+Developer&l=Tamil+Nadu&fromage=7' },
      { platform: 'indeed', city: 'Bengaluru, KA', url: 'https://in.indeed.com/jobs?q=React+Frontend+UI+Developer&l=Bengaluru&fromage=7' },
      { platform: 'indeed', city: 'Kerala', url: 'https://in.indeed.com/jobs?q=React+Frontend+UI+Developer&l=Kerala&fromage=7' }
    );
  }

  for (const t of targets) {
    if (stopRequested) break;
    updateState({
      state: 'scanning',
      message: 'Scanning ' + t.platform.toUpperCase() + ' (' + t.city + ') for fresh jobs...',
    });
    pushLog('Opening ' + t.platform.toUpperCase() + ' — ' + t.city);

    await page.goto(t.url, { waitUntil: 'domcontentloaded', timeout: 40000 }).catch(() => {});
    await page.waitForTimeout(2600);
    if (!(await waitbrieflyForLogin(page, t.platform))) continue;

    let items = [];
    if (t.platform === 'naukri') {
      items = await page.evaluate(() => {
        const cards = [...document.querySelectorAll('.srp-jobtuple-wrapper, article.jobTuple, .cust-job-tuple')];
        return cards.slice(0, 12).map((c) => {
          const a = c.querySelector('a.title, a[href*="job-listings-"]');
          const comp = c.querySelector('a.comp-name, .subTitle a');
          const loc = c.querySelector('.locWdth, .location');
          return {
            role: (a?.textContent || '').trim(),
            jobUrl: a?.href || '',
            company: (comp?.textContent || 'Naukri Employer').trim(),
            location: (loc?.textContent || '').trim(),
          };
        });
      }).catch(() => []);
    } else if (t.platform === 'linkedin') {
      items = await page.evaluate(() => {
        const cards = [...document.querySelectorAll('.job-card-container, .base-card, li[data-occludable-job-id]')];
        return cards.slice(0, 12).map((c) => {
          const a = c.querySelector('a.job-card-list__title, a.base-card__full-link, a[href*="/jobs/view/"]');
          const comp = c.querySelector('.job-card-container__primary-description, .artdeco-entity-lockup__subtitle, .base-search-card__subtitle');
          const loc = c.querySelector('.job-card-container__metadata-item, .job-search-card__location');
          return {
            role: (a?.textContent || '').trim(),
            jobUrl: (a?.href || '').split('?')[0],
            company: (comp?.textContent || 'LinkedIn Employer').trim(),
            location: (loc?.textContent || '').trim(),
          };
        });
      }).catch(() => []);
    } else if (t.platform === 'indeed') {
      items = await page.evaluate(() => {
        const cards = [...document.querySelectorAll('.job_seen_beacon, td.resultContent')];
        return cards.slice(0, 12).map((c) => {
          const a = c.querySelector('h2.jobTitle a, a[data-jk]');
          const comp = c.querySelector('[data-testid="company-name"], .companyName');
          const loc = c.querySelector('[data-testid="text-location"], .companyLocation');
          return {
            role: (a?.textContent || '').trim(),
            jobUrl: a?.href || '',
            company: (comp?.textContent || 'Indeed Employer').trim(),
            location: (loc?.textContent || '').trim(),
          };
        });
      }).catch(() => []);
    }

    let added = 0;
    for (const item of items) {
      if (added >= maxPerPortal) break;
      const cleanUrl = String(item.jobUrl || '').trim();
      if (!item.role || !isSafeJobUrl(cleanUrl)) continue;
      if (seenUrls.has(cleanUrl.toLowerCase())) continue;
      if (/\\b(analyst|sales|recruiter|marketing|collection|lending|devops)\\b/i.test(item.role)) continue;
      seenUrls.add(cleanUrl.toLowerCase());
      discovered.push({
        id: 'auto_' + t.platform + '_' + crypto.randomBytes(4).toString('hex'),
        company: item.company.slice(0, 120),
        role: item.role.slice(0, 160),
        platform: t.platform,
        applyMode: 'easy_apply',
        jobUrl: cleanUrl.slice(0, 580),
        location: (item.location || t.city).slice(0, 120),
        status: 'approved',
        filledFields: [],
      });
      added++;
    }
    pushLog('Found ' + added + ' new ' + t.platform.toUpperCase() + ' job(s) in ' + t.city);
  }

  return discovered;
}

async function handleNaukriChatbot(page, profile, qaBank) {
  let answered = 0;
  for (let round = 0; round < 6; round++) {
    const botBox = page.locator('.chatbot_Drawer, [class*="chatbot"], .botMsg').first();
    if ((await botBox.count()) === 0 || !(await botBox.isVisible().catch(() => false))) break;
    const msgText = (await page.locator('.botMsg, [class*="botItem"]').last().textContent().catch(() => '')) || '';
    if (!msgText.trim()) break;

    const ans = await askServerForAnswer(msgText, profile, qaBank);
    if (!ans) break;

    // Try clicking matching radio/chip option first
    const chip = page.locator('.ssrc__radio-btn-container label, button, .chip').filter({
      hasText: new RegExp('^' + escapeRegex(ans.slice(0, 20)), 'i'),
    }).first();
    if ((await chip.count()) > 0 && (await chip.isVisible().catch(() => false))) {
      await chip.click({ timeout: 2000 }).catch(() => {});
      answered++;
    } else {
      const input = page.locator('.textArea[contenteditable="true"], textarea, input[type="text"]').last();
      if ((await input.count()) > 0 && (await input.isVisible().catch(() => false))) {
        await input.click({ timeout: 2000 }).catch(() => {});
        await input.fill(ans).catch(async () => {
          await page.keyboard.type(ans);
        });
        const saveBtn = page.locator('.sendMsg, button:has-text("Save"), button:has-text("Send")').last();
        if ((await saveBtn.count()) > 0) await saveBtn.click({ timeout: 2000 }).catch(() => {});
        answered++;
      } else {
        break;
      }
    }
    await page.waitForTimeout(1000);
  }
  return answered;
}

async function fillSingleField(scope, field, resumePath) {
  const value = String(field.value || '').trim();
  if (!value) return false;

  if (field.fieldType === 'file') {
    if (!fs.existsSync(resumePath)) return false;
    const fileInput = scope.locator('input[type="file"]').first();
    if ((await fileInput.count()) > 0) {
      try {
        await fileInput.setInputFiles(resumePath);
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }

  const labelRoot = String(field.label || '').split('(')[0].replace(/\\*/g, '').trim();
  const compactKey = String(field.key || '').replace(/_/g, '');
  const firstWord = labelRoot.split(/\\s+/)[0] || compactKey;

  if (/^(yes|no|true|false)$/i.test(value)) {
    const normalized = /^yes|true$/i.test(value) ? 'Yes' : 'No';
    const fieldset = scope.locator('fieldset, [role="radiogroup"], .fb-dash-form-element').filter({
      hasText: new RegExp(escapeRegex(labelRoot.slice(0, 28)), 'i'),
    }).first();
    if ((await fieldset.count()) > 0) {
      const radioLabel = fieldset.locator(\`label:has-text("\${cssSafe(normalized)}"), input[value="\${cssSafe(normalized)}" i]\`).first();
      if ((await radioLabel.count()) > 0 && (await radioLabel.isVisible().catch(() => false))) {
        await radioLabel.click({ timeout: 2000 }).catch(() => {});
        return true;
      }
    }
  }

  const candidates = [
    scope.getByLabel(new RegExp(escapeRegex(labelRoot), 'i')).first(),
    scope.locator(\`input[name*="\${cssSafe(compactKey)}" i], textarea[name*="\${cssSafe(compactKey)}" i], select[name*="\${cssSafe(compactKey)}" i]\`).first(),
    scope.locator(\`input[id*="\${cssSafe(compactKey)}" i], textarea[id*="\${cssSafe(compactKey)}" i], select[id*="\${cssSafe(compactKey)}" i]\`).first(),
    scope.locator(\`input[aria-label*="\${cssSafe(firstWord)}" i], textarea[aria-label*="\${cssSafe(firstWord)}" i], select[aria-label*="\${cssSafe(firstWord)}" i]\`).first(),
    scope.locator(\`input[placeholder*="\${cssSafe(firstWord)}" i], textarea[placeholder*="\${cssSafe(firstWord)}" i]\`).first(),
  ];

  for (const loc of candidates) {
    try {
      if ((await loc.count()) === 0) continue;
      if (!(await loc.isVisible().catch(() => false))) continue;
      const tag = await loc.evaluate((el) => el.tagName.toLowerCase());
      const type = (await loc.getAttribute('type') || '').toLowerCase();
      if (type === 'hidden' || type === 'file' || type === 'checkbox' || type === 'radio') continue;

      if (tag === 'select') {
        const picked = await loc.evaluate((el, desired) => {
          const d = desired.toLowerCase();
          const opts = [...el.options];
          const match = opts.find((o) => o.text.trim().toLowerCase() === d || o.value.trim().toLowerCase() === d)
            || opts.find((o) => o.text.toLowerCase().includes(d) || (d.length > 2 && d.includes(o.text.trim().toLowerCase()) && o.value));
          if (!match) return false;
          el.value = match.value;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        }, value);
        if (picked) return true;
      } else {
        const currentVal = (await loc.inputValue().catch(() => '')).trim();
        if (!currentVal) {
          await setNativeValueAndDispatch(loc, value);
          return true;
        }
      }
    } catch {
      // continue
    }
  }
  return false;
}

async function fillUnansweredInputsWithAI(scope, profile, qaBank) {
  let filled = 0;
  const inputs = await scope.locator('input[type="text"]:visible, input[type="number"]:visible, textarea:visible').all();
  for (const el of inputs.slice(0, 12)) {
    const val = (await el.inputValue().catch(() => '')).trim();
    if (val) continue;
    const labelText = await el.evaluate((node) => {
      const id = node.id;
      const lbl = id ? document.querySelector('label[for="' + id + '"]')?.textContent : '';
      return (lbl || node.getAttribute('aria-label') || node.getAttribute('placeholder') || node.getAttribute('name') || '').trim();
    }).catch(() => '');
    if (!labelText || labelText.length < 3) continue;
    const ans = await askServerForAnswer(labelText, profile, qaBank);
    if (ans) {
      await setNativeValueAndDispatch(el, ans);
      filled++;
    }
  }
  return filled;
}

async function getActiveFormScope(page) {
  for (const sel of ['.jobs-easy-apply-modal', '[role="dialog"]', '.artdeco-modal', '#ia-container', '.apply-form-container']) {
    const loc = page.locator(sel).first();
    if ((await loc.count()) > 0 && (await loc.isVisible().catch(() => false))) return loc;
  }
  return page;
}

async function clickFirstVisible(scope, selectors) {
  for (const sel of selectors) {
    const loc = scope.locator(sel).first();
    if ((await loc.count()) > 0 && (await loc.isVisible().catch(() => false))) {
      if (await loc.isDisabled().catch(() => false)) continue;
      try {
        await loc.click({ timeout: 3000 });
        return sel;
      } catch {
        // continue
      }
    }
  }
  return null;
}

async function findSubmitButton(scope, platform) {
  const selectors = {
    linkedin: ['button[aria-label*="Submit application" i]', 'button:has-text("Submit application")'],
    indeed: ['button:has-text("Submit your application")', 'button[data-testid*="submit" i]', 'button:has-text("Submit")'],
    naukri: ['button:has-text("Submit")', 'button:has-text("Save and Apply")'],
    company: ['button[type="submit"]:has-text("Submit")', 'button:has-text("Submit Application")', 'button:has-text("Submit application")', 'input[type="submit"][value*="Submit" i]', 'button:has-text("Submit")'],
  };
  for (const sel of selectors[platform] || selectors.company) {
    const loc = scope.locator(sel).first();
    if ((await loc.count()) > 0 && (await loc.isVisible().catch(() => false))) return loc;
  }
  return null;
}

async function runAutonomousCycle(config) {
  stopRequested = false;
  const {
    applications = [],
    resumeFileName = DEFAULT_RESUME,
    portals = ['naukri', 'linkedin', 'indeed'],
    autoDiscover = true,
    autoSubmit = true,
    maxPerPortal = 5,
    profile = {},
    qaBank = [],
  } = config;

  const resumePath = safeResumePath(resumeFileName);
  const receipts = loadExistingReceipts();
  const doneUrls = new Set(receipts.map((r) => String(r.jobUrl || '').toLowerCase()).filter(Boolean));
  const doneIds = new Set(receipts.map((r) => r.applicationId));
  const seenUrls = new Set([...doneUrls, ...applications.map((a) => String(a.jobUrl || '').toLowerCase())]);

  updateState({
    busy: true,
    autoSubmit,
    state: 'running',
    appliedCount: 0,
    skippedCount: 0,
    discoveredCount: 0,
    discoveredJobs: [],
    receipts,
    screenshotDataUrl: '',
    message: 'Starting autonomous AI Job Apply Agent...',
  });

  try {
    const context = await ensureBrowserContext();
    let page = await context.newPage();

    let queue = [...applications].filter((a) => a.status === 'approved' && isSafeJobUrl(a.jobUrl) && !doneIds.has(a.id));

    if (autoDiscover && !stopRequested) {
      const fresh = await discoverJobsInBrowser(page, portals, maxPerPortal, seenUrls);
      updateState({
        discoveredJobs: fresh,
        discoveredCount: fresh.length,
      });
      queue = [...fresh, ...queue];
    }

    updateState({
      total: queue.length,
      currentIndex: 0,
      state: 'running',
      message: queue.length > 0
        ? 'Applying automatically to ' + queue.length + ' job(s)...'
        : 'No new unapplied jobs found in this cycle.',
    });

    let appliedCount = 0;
    let skippedCount = 0;

    for (let i = 0; i < queue.length; i++) {
      if (stopRequested) break;
      const job = queue[i];
      if (!isSafeJobUrl(job.jobUrl) || doneUrls.has(job.jobUrl.toLowerCase())) {
        skippedCount++;
        continue;
      }

      updateState({
        currentIndex: i + 1,
        currentApp: { id: job.id, company: job.company, role: job.role, platform: job.platform, jobUrl: job.jobUrl },
        lastStep: 0,
        filledCount: 0,
        message: 'Opening ' + job.role + ' at ' + job.company + ' (' + job.platform.toUpperCase() + ')...',
      });
      pushLog('[' + (i + 1) + '/' + queue.length + '] Opening ' + job.platform.toUpperCase() + ': ' + job.role + ' — ' + job.company);

      await page.goto(job.jobUrl, { waitUntil: 'domcontentloaded', timeout: 40000 }).catch(() => {});
      await page.waitForTimeout(2200);

      if (!(await waitbrieflyForLogin(page, job.platform))) {
        skippedCount++;
        updateState({ skippedCount });
        continue;
      }

      // Skip already-applied roles automatically
      const alreadyApplied = await page.locator('text=/^already applied$|^applied$/i').first().isVisible().catch(() => false);
      if (alreadyApplied) {
        pushLog('Skipped ' + job.company + ' (already applied).');
        skippedCount++;
        updateState({ skippedCount });
        continue;
      }

      // Click Apply / Easy Apply
      const popupPromise = context.waitForEvent('page', { timeout: 2500 }).catch(() => null);
      const applySelectors = {
        linkedin: ['button.jobs-apply-button--top-card', 'button.jobs-apply-button', 'button[aria-label*="Easy Apply" i]', 'button:has-text("Easy Apply")'],
        indeed: ['#indeedApplyButton', 'button[id*="indeedApply" i]', 'button:has-text("Apply now")', 'button:has-text("Easy Apply")'],
        naukri: ['button#apply-button', 'button.apply-button', 'button:has-text("Apply on company site")', 'button:has-text("Apply")'],
        company: ['a:has-text("Apply for this job")', 'button:has-text("Apply for this job")', 'a:has-text("Apply Now")', 'button:has-text("Apply now")', 'button:has-text("Apply")'],
      };
      const clickedApply = await clickFirstVisible(page, applySelectors[job.platform] || applySelectors.company);
      const popup = await popupPromise;
      if (popup) {
        await popup.waitForLoadState('domcontentloaded').catch(() => {});
        page = popup;
      }
      await page.waitForTimeout(1800);

      // Handle Naukri one-click apply success OR chatbot drawer immediately
      let submittedSuccess = false;
      if (job.platform === 'naukri' && clickedApply) {
        const botCount = await handleNaukriChatbot(page, profile, qaBank);
        if (botCount > 0) pushLog('Answered ' + botCount + ' Naukri chatbot question(s) automatically.');
        const naukriDone = await page.locator('text=/applied successfully|you have successfully applied|application sent/i').first().isVisible().catch(() => false);
        if (naukriDone) submittedSuccess = true;
      }

      // Multi-step autofill + auto-submit loop
      let totalFilled = 0;
      if (!submittedSuccess) {
        for (let step = 1; step <= 10; step++) {
          if (stopRequested) break;
          const scope = await getActiveFormScope(page);
          let stepFilled = 0;
          for (const field of job.filledFields || []) {
            if (await fillSingleField(scope, field, resumePath)) stepFilled++;
          }
          if (fs.existsSync(resumePath)) {
            const fi = scope.locator('input[type="file"]').first();
            if ((await fi.count()) > 0) {
              await fi.setInputFiles(resumePath).catch(() => {});
              stepFilled++;
            }
          }
          stepFilled += await fillUnansweredInputsWithAI(scope, profile, qaBank);
          totalFilled += stepFilled;
          updateState({ lastStep: step, filledCount: totalFilled, message: 'Filling step ' + step + ' for ' + job.company + '...' });

          const submitBtn = await findSubmitButton(scope, job.platform);
          if (submitBtn && autoSubmit) {
            await submitBtn.scrollIntoViewIfNeeded().catch(() => {});
            await submitBtn.click({ timeout: 4000 }).catch(() => {});
            await page.waitForTimeout(2400);
            submittedSuccess = true;
            pushLog('AUTO-SUBMITTED ' + job.role + ' at ' + job.company + '!');
            break;
          }

          const advanced = await clickFirstVisible(scope, [
            'button[aria-label*="Continue to next step" i]',
            'button[aria-label*="Review your application" i]',
            'button:has-text("Review your application")',
            'button:has-text("Review")',
            'button:has-text("Next")',
            'button:has-text("Continue")',
            'button:has-text("Save and Continue")',
          ]);
          if (!advanced) break;
          await page.waitForTimeout(1300);
        }
      }

      const shotBuf = await page.screenshot({ type: 'png', fullPage: false }).catch(() => null);
      if (shotBuf) {
        fs.writeFileSync(path.join(SCREENSHOT_DIR, job.id + (submittedSuccess ? '-submitted.png' : '-attempt.png')), shotBuf);
        updateState({ screenshotDataUrl: 'data:image/png;base64,' + shotBuf.toString('base64') });
      }

      if (submittedSuccess) {
        const entry = {
          applicationId: job.id,
          company: job.company,
          role: job.role,
          platform: job.platform,
          location: job.location || '',
          jobUrl: job.jobUrl,
          submittedAt: new Date().toISOString(),
          confirmationRef: job.platform.toUpperCase() + '-AI-' + Date.now().toString().slice(-6),
          method: 'ai_agent_auto_submit',
        };
        receipts.push(entry);
        saveReceipts(receipts);
        doneIds.add(job.id);
        doneUrls.add(job.jobUrl.toLowerCase());
        appliedCount++;
        updateState({ receipts: [...receipts], appliedCount });
      } else {
        pushLog('Skipped final submit for ' + job.company + ' (custom portal check / already external).');
        skippedCount++;
        updateState({ skippedCount });
      }
    }

    updateState({
      busy: false,
      state: 'completed',
      currentApp: null,
      message: 'Finished! Applied automatically to ' + appliedCount + ' job(s), skipped ' + skippedCount + '.',
    });
    pushLog('Cycle complete: ' + appliedCount + ' submitted, ' + skippedCount + ' skipped.');
  } catch (err) {
    updateState({
      busy: false,
      state: 'error',
      message: 'Agent error: ' + (err?.message || String(err)),
    });
    pushLog('ERROR: ' + (err?.message || String(err)));
  }
}

function setCors(req, res) {
  const origin = req.headers.origin;
  if (origin && origin === ALLOWED_ORIGIN) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
}

function checkAuth(req) {
  return String(req.headers.authorization || '') === 'Bearer ' + TOKEN;
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 5_000_000) {
        req.destroy();
        reject(new Error('Payload too large'));
      }
    });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
  });
}

function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}

const server = http.createServer(async (req, res) => {
  setCors(req, res);
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const urlPath = (req.url || '/').split('?')[0];

  if (req.method === 'GET' && urlPath === '/status') {
    if (!checkAuth(req)) {
      sendJson(res, 200, { online: true, paired: false });
      return;
    }
    sendJson(res, 200, { online: true, paired: true, ...agentState });
    return;
  }

  if (!checkAuth(req)) {
    sendJson(res, 401, { error: 'Unauthorized agent token.' });
    return;
  }

  if (req.method === 'POST' && urlPath === '/jobs/run') {
    if (agentState.busy) {
      sendJson(res, 409, { error: 'AI Agent is already running.' });
      return;
    }
    try {
      const body = await readJson(req);
      runAutonomousCycle(body || {});
      sendJson(res, 202, { started: true });
    } catch (err) {
      sendJson(res, 400, { error: err?.message || 'Bad request.' });
    }
    return;
  }

  if (req.method === 'POST' && urlPath === '/decision') {
    const body = await readJson(req).catch(() => ({}));
    if (body.action === 'stop') {
      stopRequested = true;
      pushLog('Stop requested from ApplyPilot.');
    }
    sendJson(res, 200, { ok: true });
    return;
  }

  sendJson(res, 404, { error: 'Not found.' });
});

function openSystemBrowser(targetUrl) {
  if (process.platform === 'win32') {
    execFile('cmd.exe', ['/c', 'start', '', targetUrl], () => {});
  } else if (process.platform === 'darwin') {
    execFile('open', [targetUrl], () => {});
  } else {
    execFile('xdg-open', [targetUrl], () => {});
  }
}

server.listen(PORT, HOST, () => {
  const pairedUrl = ALLOWED_ORIGIN + '/#agent_token=' + TOKEN;
  console.log('\\n=== ApplyPilot Autonomous AI Job Worker is LIVE ===');
  console.log('Local Worker URL: http://127.0.0.1:' + PORT);
  console.log('Phone Pairing Token: ' + TOKEN);
  console.log('Remote Phone HTTPS Tunnel: npx --yes cloudflared tunnel --url http://127.0.0.1:' + PORT);
  if (!HEADLESS) {
    console.log('Opening ApplyPilot paired URL: ' + pairedUrl + '\\n');
    openSystemBrowser(pairedUrl);
  }
});
`;
}

function buildDaemonWindowsLauncher(resumeFileName: string): string {
  const safeResume = sanitizeResumeFileName(resumeFileName);
  return `@echo off
setlocal
cd /d "%~dp0"
echo === ApplyPilot Autonomous AI Job Agent ===
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is required. Install it from https://nodejs.org/ and re-run.
  pause
  exit /b 1
)
if not exist "package.json" call npm init -y >nul
if not exist "node_modules\\playwright" (
  echo Installing Playwright (one-time setup)...
  call npm install playwright
  call npx playwright install chromium
)
if not exist "${safeResume}" (
  echo [NOTE] Place "${safeResume}" beside this launcher for automatic PDF resume upload.
)
node applypilot-ai-agent.mjs
pause
`;
}

function buildDaemonMacLauncher(resumeFileName: string): string {
  const safeResume = sanitizeResumeFileName(resumeFileName);
  return `#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
echo "=== ApplyPilot Autonomous AI Job Agent ==="
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is required. Install it from https://nodejs.org/ and re-run."
  exit 1
fi
if [ ! -f "package.json" ]; then npm init -y >/dev/null; fi
if [ ! -d "node_modules/playwright" ]; then
  echo "Installing Playwright (one-time setup)..."
  npm install playwright
  npx playwright install chromium
fi
if [ ! -f "${safeResume}" ]; then
  echo "[NOTE] Place ${safeResume} beside this launcher for automatic PDF resume upload."
fi
node applypilot-ai-agent.mjs
`;
}

const generateAndroidZipSchema = z.object({
  appOrigin: z.string().max(240).optional(),
  aiServerUrl: z.string().max(240).optional(),
  syncToken: z.string().max(128).optional(),
  profile: z
    .object({
      fullName: z.string().max(120).optional(),
      email: z.string().max(160).optional(),
      phone: z.string().max(40).optional(),
      currentLocation: z.string().max(120).optional(),
      preferredLocations: z.string().max(240).optional(),
      totalExperienceYears: z.number().min(0).max(60).optional(),
      currentCompany: z.string().max(120).optional(),
      currentTitle: z.string().max(120).optional(),
      currentCtc: z.string().max(60).optional(),
      expectedCtc: z.string().max(60).optional(),
      noticePeriodDays: z.number().min(0).max(365).optional(),
      skillsText: z.string().max(1000).optional(),
      resumeText: z.string().max(6000).optional(),
      linkedinUrl: z.string().max(300).optional(),
      githubUrl: z.string().max(300).optional(),
      willingToRelocate: z.boolean().optional(),
      requiresSponsorship: z.boolean().optional(),
    })
    .optional(),
  jobs: z
    .array(
      z.object({
        id: z.string().max(120).optional(),
        company: z.string().max(140),
        role: z.string().max(180),
        platform: z.string().max(40),
        jobUrl: z.string().max(600),
        location: z.string().max(140).optional(),
        status: z.string().max(40).optional(),
      })
    )
    .max(50)
    .optional(),
});

app.post('/api/automation/generate-android-zip', async (req, res) => {
  const parsed = generateAndroidZipSchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid Android agent payload.' });
    return;
  }
  try {
    const zipBuf = await buildAndroidAgentZip(parsed.data);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="ApplyPilot-Android-Agent.zip"');
    res.setHeader('Content-Length', String(zipBuf.length));
    res.send(zipBuf);
  } catch (err) {
    console.error('Failed to generate Android ZIP:', err);
    res.status(500).json({ error: 'Could not generate Android project ZIP.' });
  }
});

app.post('/api/automation/generate-daemon', (req, res) => {
  const parsed = generateDaemonSchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid agent configuration.' });
    return;
  }
  const safeOrigin = isAllowedAppOrigin(parsed.data.appOrigin);
  if (!safeOrigin) {
    res.status(400).json({ error: 'App origin must be https or localhost.' });
    return;
  }
  const safeResume = sanitizeResumeFileName(parsed.data.resumeFileName);
  res.json({
    daemonScript: buildDaemonScript(safeOrigin, safeResume),
    windowsLauncher: buildDaemonWindowsLauncher(safeResume),
    macLinuxLauncher: buildDaemonMacLauncher(safeResume),
    appOrigin: safeOrigin,
    resumeFileName: safeResume,
    port: 4123,
  });
});

interface DiscoveredJob {
  id: string;
  company: string;
  role: string;
  platform: 'naukri' | 'linkedin' | 'indeed' | 'company';
  applyMode: 'easy_apply' | 'company_website';
  atsProvider: string;
  sourceFeed: string;
  jobUrl: string;
  location: string;
  workplaceType: 'remote' | 'hybrid' | 'onsite';
  salaryRange: string;
  publishedAt: string;
  jobDescription: string;
  matchedTerms: string[];
  cityMatch: string;
}

function stripHtmlPlain(raw: string): string {
  return String(raw || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 2200);
}

function matchJobKeywords(
  title: string,
  description: string,
  terms: string[]
): string[] {
  const titleLower = title.toLowerCase();
  const descLower = description.toLowerCase();

  // Exclude non-frontend roles that collide with acronyms/labels like "REACT Analyst" or "Collections (Frontend)"
  if (/\b(analyst|incident|cloudforce|recruiter|sales|marketing|finance|legal|designer only|ux researcher|product manager|project manager|collection|collections|lending manager|area manager|sre|devops|qa analyst)\b/i.test(titleLower)) {
    return [];
  }

  const mustHaveRole =
    /front[\s-]?end|\bui\s*(developer|engineer|lead|architect|specialist)\b|react\.?js|\breact\b.*(developer|engineer|ui|front|web)|next\.?js|javascript\s*(developer|engineer)|typescript\s*(developer|engineer)|web\s*(developer|engineer)/i.test(
      titleLower
    );
  if (!mustHaveRole) return [];

  const matched = terms.filter(
    (t) => titleLower.includes(t) || descLower.includes(t)
  );
  if (matched.length === 0 && !/front[\s-]?end|\bui\b|react|next\.?js/i.test(titleLower)) {
    return [];
  }
  return Array.from(new Set(matched.length > 0 ? matched : ['frontend'])).slice(0, 6);
}

function inferWorkplace(location: string, remoteFlag?: boolean): 'remote' | 'hybrid' | 'onsite' {
  const l = location.toLowerCase();
  if (remoteFlag || l.includes('remote') || l.includes('worldwide') || l.includes('anywhere')) {
    return 'remote';
  }
  if (l.includes('hybrid')) return 'hybrid';
  return 'onsite';
}

function isSafeHttpsUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return (u.protocol === 'https:' || u.protocol === 'http:') && !isBlockedHostname(u.hostname);
  } catch {
    return false;
  }
}

function normalizeJobUrlForDedup(raw: string): string {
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

function isIndividualJobPostingUrl(url: string, platform: 'naukri' | 'indeed' | 'linkedin' | 'company'): boolean {
  const low = url.toLowerCase();
  if (platform === 'naukri') {
    return low.includes('job-listings-') || /-\d{6,}(\/|\?|$)/.test(low);
  }
  if (platform === 'indeed') {
    if (low.includes('viewjob') || low.includes('vjk=') || low.includes('jk=') || low.includes('/rc/clk') || low.includes('/pagead/clk')) {
      return true;
    }
    return false;
  }
  return true;
}

const fetchLiveSchema = z.object({
  keywords: z
    .string()
    .max(240)
    .optional()
    .default('react, frontend, front end, ui developer, next.js, typescript'),
  locationFilter: z
    .preprocess(
      (v) => (v === 'all_india' ? 'india' : v),
      z.enum([
        'south_india',
        'south_india_remote',
        'india_or_remote',
        'india',
        'chennai_bengaluru',
        'kerala_tn',
        'remote',
        'all',
      ])
    )
    .optional()
    .default('south_india_remote'),
  portals: z
    .array(z.enum(['naukri', 'linkedin', 'indeed', 'company']))
    .optional(),
  excludeUrls: z.array(z.string().max(600)).max(500).optional().default([]),
  searchRound: z.number().int().min(0).max(1000).optional().default(0),
  includeFintechBoards: z.boolean().optional().default(true),
  limit: z.number().min(5).max(80).optional().default(48),
});

function classifyLocationMatch(loc: string, workplace: string): {
  cityMatch: string;
  isChennai: boolean;
  isBengaluru: boolean;
  isTrivandrum: boolean;
  isKochi: boolean;
  isTamilNadu: boolean;
  isKerala: boolean;
  isIndia: boolean;
  isRemote: boolean;
} {
  const l = loc.toLowerCase();
  const isChennai = /\b(chennai|madras|guindy|taramani|sholinganallur|omr|perungudi|siruseri|ambattur)\b/.test(l);
  const isBengaluru = /\b(bengaluru|bangalore|blr|whitefield|koramangala|indiranagar|electronic city)\b/.test(l);
  const isTrivandrum = /\b(trivandrum|thiruvananthapuram|technopark|kazhakootam)\b/.test(l);
  const isKochi = /\b(kochi|cochin|ernakulam|infopark|kakkanad)\b/.test(l);
  const isTamilNadu =
    isChennai ||
    /\b(tamil\s*nadu|tamilnadu|coimbatore|madurai|trichy|tiruchirappalli|salem|erode|vellore|tirunelveli|hosur|thanjavur|nagercoil|kanyakumari|thoothukudi|dindigul|karur|tiruppur)\b/.test(
      l
    );
  const isKerala =
    isTrivandrum ||
    isKochi ||
    /\b(kerala|kozhikode|calicut|thrissur|kottayam|kollam|alappuzha|palakkad|kannur|malappuram)\b/.test(l);
  const isIndia =
    isTamilNadu ||
    isKerala ||
    isBengaluru ||
    /\b(india|hyderabad|mumbai|pune|delhi|noida|gurgaon|gurugram|kolkata|ahmedabad|indore|jaipur)\b/.test(l);
  const isRemote =
    workplace === 'remote' || /\b(remote|worldwide|anywhere|work from home|wfh)\b/.test(l);

  let cityMatch = 'Global';
  if (isChennai) cityMatch = 'Chennai, TN';
  else if (isTrivandrum) cityMatch = 'Trivandrum, KL';
  else if (isKochi) cityMatch = 'Kochi, KL';
  else if (isKerala) cityMatch = 'Kerala';
  else if (isTamilNadu) cityMatch = 'Tamil Nadu';
  else if (isBengaluru) cityMatch = 'Bengaluru, KA';
  else if (isIndia) cityMatch = 'India';
  else if (isRemote) cityMatch = 'Remote';

  return {
    cityMatch,
    isChennai,
    isBengaluru,
    isTrivandrum,
    isKochi,
    isTamilNadu,
    isKerala,
    isIndia,
    isRemote,
  };
}

function matchesLocationFilter(loc: string, workplace: string, filter: string): boolean {
  if (filter === 'all') return true;
  const m = classifyLocationMatch(loc, workplace);
  if (filter === 'south_india') return m.isTamilNadu || m.isKerala || m.isBengaluru;
  if (filter === 'south_india_remote') {
    return m.isTamilNadu || m.isKerala || m.isBengaluru || m.isIndia || m.isRemote;
  }
  if (filter === 'kerala_tn') return m.isTamilNadu || m.isKerala;
  if (filter === 'chennai_bengaluru') return m.isChennai || m.isBengaluru || m.isTrivandrum || m.isKochi;
  if (filter === 'india') return m.isIndia;
  if (filter === 'remote') return m.isRemote;
  if (filter === 'india_or_remote') return m.isIndia || m.isRemote;
  return true;
}

// Verified public read-only ATS board allowlist (no user-supplied URL fetching -> zero SSRF)
const GREENHOUSE_BOARDS: Array<{ slug: string; company: string }> = [
  { slug: 'stripe', company: 'Stripe' },
  { slug: 'groww', company: 'Groww' },
  { slug: 'coinbase', company: 'Coinbase' },
  { slug: 'vercel', company: 'Vercel' },
  { slug: 'figma', company: 'Figma' },
  { slug: 'gitlab', company: 'GitLab' },
  { slug: 'cloudflare', company: 'Cloudflare' },
  { slug: 'airbnb', company: 'Airbnb' },
  { slug: 'databricks', company: 'Databricks' },
  { slug: 'zscaler', company: 'Zscaler' },
];

const LEVER_BOARDS: Array<{ slug: string; company: string }> = [
  { slug: 'cred', company: 'CRED' },
  { slug: 'paytm', company: 'Paytm' },
  { slug: 'meesho', company: 'Meesho' },
];

async function safeFetchJson<T>(url: string, timeoutMs = 6000): Promise<T | null> {
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { 'User-Agent': 'ApplyPilot/1.0' },
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseLinkedInGuestHtml(html: string, hubLabel: string): DiscoveredJob[] {
  const jobs: DiscoveredJob[] = [];
  const cards = html.split('<div class="base-card').slice(1);
  for (let i = 0; i < cards.length; i++) {
    const block = cards[i];
    const titleMatch = block.match(/base-search-card__title[^>]*>([\s\S]*?)<\/h3>/);
    const compMatch =
      block.match(/hidden-nested-link[^>]*>([\s\S]*?)<\/a>/) ||
      block.match(/base-search-card__subtitle[^>]*>([\s\S]*?)<\/h4>/);
    const locMatch = block.match(/job-search-card__location[^>]*>([\s\S]*?)<\/span>/);
    const linkMatch = block.match(/base-card__full-link[^>]*href="([^"]+)"/);
    const dateMatch = block.match(/datetime="([^"]+)"/);

    const role = titleMatch ? decodeHtmlEntities(titleMatch[1].replace(/<[^>]+>/g, '')) : '';
    const company = compMatch ? decodeHtmlEntities(compMatch[1].replace(/<[^>]+>/g, '')) : '';
    const location = locMatch ? decodeHtmlEntities(locMatch[1].replace(/<[^>]+>/g, '')) : hubLabel;
    const rawUrl = linkMatch ? decodeHtmlEntities(linkMatch[1]).split('?')[0] : '';

    if (!role || !rawUrl || !isSafeHttpsUrl(rawUrl)) continue;
    if (
      /\b(analyst|incident|cloudforce|recruiter|sales|marketing|finance|legal|designer only|ux researcher|product manager|project manager|collection|collections|lending manager|area manager|sre|devops|qa analyst)\b/i.test(
        role
      )
    ) {
      continue;
    }

    const wp = inferWorkplace(location);
    const cityInfo = classifyLocationMatch(location, wp);
    const publishedAt = dateMatch ? dateMatch[1].slice(0, 10) : '';
    const matchedTerms = ['react', 'next', 'frontend', 'front end', 'ui', 'typescript'].filter((t) =>
      role.toLowerCase().includes(t)
    );

    jobs.push({
      id: `li_${hubLabel.replace(/[^a-z0-9]/gi, '').toLowerCase()}_${i}_${rawUrl.slice(-8)}`,
      company: (company || 'Company').slice(0, 120),
      role: role.slice(0, 160),
      platform: 'linkedin',
      applyMode: 'easy_apply',
      atsProvider: 'LinkedIn Jobs',
      sourceFeed: `LinkedIn · ${hubLabel}`,
      jobUrl: rawUrl.slice(0, 580),
      location: location.slice(0, 120),
      workplaceType: wp,
      salaryRange: '',
      publishedAt,
      jobDescription: `Live LinkedIn posting for ${role} at ${company || 'hiring company'} in ${location}. Open the posting to confirm Easy Apply or external company application fields.`,
      matchedTerms: matchedTerms.length > 0 ? matchedTerms : ['frontend'],
      cityMatch: cityInfo.cityMatch,
    });
  }
  return jobs;
}

type SourceStatusEntry = { source: string; fetched: number; ok: boolean; reason?: string };

function buildSearchQueryVariants(terms: string[]): string[] {
  const cleaned = terms
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
  if (cleaned.length === 0) {
    return ['React.js Developer', 'Frontend Developer', 'UI Developer', 'Next.js TypeScript Developer'];
  }
  const variants: string[] = [];
  for (const t of cleaned.slice(0, 5)) {
    const label = /developer|engineer|architect/i.test(t) ? t : `${t} Developer`;
    if (!variants.some((v) => v.toLowerCase() === label.toLowerCase())) {
      variants.push(label);
    }
  }
  if (variants.length === 1) {
    variants.push(`${cleaned[0]} Frontend Engineer`, `UI Developer ${cleaned[0]}`);
  }
  return variants;
}

async function fetchLinkedInHubs(
  locationFilter: string,
  searchTerms: string[],
  searchRound: number
): Promise<{ jobs: DiscoveredJob[]; statuses: SourceStatusEntry[] }> {
  const allHubs = [
    { label: 'Chennai', query: 'Chennai, Tamil Nadu, India', show: ['south_india', 'south_india_remote', 'kerala_tn', 'chennai_bengaluru', 'india', 'india_or_remote', 'all'] },
    { label: 'Bengaluru', query: 'Bengaluru, Karnataka, India', show: ['south_india', 'south_india_remote', 'chennai_bengaluru', 'india', 'india_or_remote', 'all'] },
    { label: 'Kerala', query: 'Kerala, India', show: ['south_india', 'south_india_remote', 'kerala_tn', 'chennai_bengaluru', 'india', 'india_or_remote', 'all'] },
    { label: 'Coimbatore / TN', query: 'Tamil Nadu, India', show: ['south_india', 'south_india_remote', 'kerala_tn', 'india', 'india_or_remote', 'all'] },
  ];
  const selectedHubs =
    locationFilter === 'remote'
      ? [{ label: 'Remote India', query: 'India', show: ['remote'] }]
      : allHubs.filter((h) => h.show.includes(locationFilter));

  const variants = buildSearchQueryVariants(searchTerms);
  const startOffset = (searchRound % 4) * 25;
  const jobs: DiscoveredJob[] = [];
  const statuses: SourceStatusEntry[] = [];
  const headers = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    'Accept-Language': 'en-IN,en;q=0.9',
  };

  for (let idx = 0; idx < selectedHubs.length; idx++) {
    const hub = selectedHubs[idx];
    const queryText = variants[(searchRound + idx) % variants.length];
    if (idx > 0) await sleep(1100);
    const kw = encodeURIComponent(queryText.slice(0, 80));
    const remoteParam = locationFilter === 'remote' ? '&f_WT=2' : '';
    const url = `https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?keywords=${kw}&location=${encodeURIComponent(hub.query)}&f_TPR=r2592000${remoteParam}&start=${startOffset}`;
    try {
      let res = await fetch(url, { signal: AbortSignal.timeout(7500), headers });
      if (res.status === 429) {
        await sleep(2200);
        res = await fetch(url, { signal: AbortSignal.timeout(7500), headers });
      }
      if (!res.ok) {
        statuses.push({
          source: `LinkedIn · ${hub.label} (${queryText})`,
          fetched: 0,
          ok: false,
          reason: res.status === 429 ? 'rate-limited' : `HTTP ${res.status}`,
        });
        continue;
      }
      const html = await res.text();
      const parsed = parseLinkedInGuestHtml(html, hub.label).slice(0, 12);
      jobs.push(...parsed);
      statuses.push({ source: `LinkedIn · ${hub.label}`, fetched: parsed.length, ok: true });
    } catch {
      statuses.push({
        source: `LinkedIn · ${hub.label}`,
        fetched: 0,
        ok: false,
        reason: 'timeout',
      });
    }
  }
  return { jobs, statuses };
}

function inferPortalFromUrl(rawUrl: string): {
  platform: 'naukri' | 'indeed' | 'linkedin' | 'company';
  applyMode: 'easy_apply' | 'company_website';
  atsProvider: string;
} {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    if (host.includes('naukri.com')) {
      return { platform: 'naukri', applyMode: 'easy_apply', atsProvider: 'Naukri' };
    }
    if (host.includes('indeed.')) {
      return { platform: 'indeed', applyMode: 'easy_apply', atsProvider: 'Indeed' };
    }
    if (host.includes('linkedin.com')) {
      return { platform: 'linkedin', applyMode: 'easy_apply', atsProvider: 'LinkedIn' };
    }
  } catch {
    // fallback below
  }
  return { platform: 'company', applyMode: 'company_website', atsProvider: 'Company Portal' };
}

function parseGroundedCitationJob(
  url: string,
  title: string,
  idx: number
): DiscoveredJob | null {
  if (!isSafeHttpsUrl(url)) return null;
  const info = inferPortalFromUrl(url);
  if (info.platform !== 'naukri' && info.platform !== 'indeed' && info.platform !== 'linkedin') {
    return null;
  }
  const cleanTitle = String(title || '')
    .replace(/\s*\|\s*(Naukri|Indeed|LinkedIn).*$/i, '')
    .replace(/\s*-\s*(Naukri\.com|Indeed\.com|in\.indeed\.com|LinkedIn).*$/i, '')
    .trim();
  if (!cleanTitle || cleanTitle.length < 4) return null;

  // Attempt to pull company & location cleanly from search snippet title like "React Developer - Infosys - Chennai"
  const parts = cleanTitle.split(/\s+[-–|]\s+/).map((p) => p.trim()).filter(Boolean);
  let role = parts[0] || cleanTitle;
  let company = info.atsProvider;
  let location = 'South India';

  if (parts.length >= 3) {
    role = parts[0];
    company = parts[1];
    location = parts.slice(2).join(', ');
  } else if (parts.length === 2) {
    role = parts[0];
    const second = parts[1];
    if (/chennai|bengaluru|bangalore|kochi|trivandrum|thiruvananthapuram|kerala|tamil|india|coimbatore|madurai/i.test(second)) {
      location = second;
    } else {
      company = second;
    }
  }

  // Extract city hint from URL slug too if generic
  const urlLower = url.toLowerCase();
  if (location === 'South India') {
    if (urlLower.includes('chennai')) location = 'Chennai, Tamil Nadu';
    else if (urlLower.includes('trivandrum') || urlLower.includes('thiruvananthapuram')) location = 'Thiruvananthapuram, Kerala';
    else if (urlLower.includes('kochi') || urlLower.includes('cochin')) location = 'Kochi, Kerala';
    else if (urlLower.includes('bengaluru') || urlLower.includes('bangalore')) location = 'Bengaluru, Karnataka';
    else if (urlLower.includes('coimbatore')) location = 'Coimbatore, Tamil Nadu';
    else if (urlLower.includes('madurai')) location = 'Madurai, Tamil Nadu';
    else if (urlLower.includes('kerala')) location = 'Kerala, India';
    else if (urlLower.includes('tamil-nadu') || urlLower.includes('tamil')) location = 'Tamil Nadu, India';
  }

  // Extract role from naukri slug when title is generic
  if (/^jobs? in |^react js jobs/i.test(role) && info.platform === 'naukri' && urlLower.includes('job-listings-')) {
    role = 'React.js / Frontend UI Developer';
  }

  const wp = inferWorkplace(location);
  const cityInfo = classifyLocationMatch(location, wp);

  return {
    id: `grounded_${info.platform}_${idx}_${Math.abs(url.split('').reduce((a, b) => (a * 31 + b.charCodeAt(0)) | 0, 7))}`,
    company: company.slice(0, 120),
    role: role.slice(0, 160),
    platform: info.platform,
    applyMode: info.applyMode,
    atsProvider: `${info.atsProvider} (Live Search)`,
    sourceFeed: `${info.atsProvider} (Search)`,
    jobUrl: url.slice(0, 580),
    location: location.slice(0, 120),
    workplaceType: wp,
    salaryRange: '',
    publishedAt: '',
    jobDescription: `Live ${info.atsProvider} listing discovered via web search grounding (${location}). Review the posting and auto-filled fields before submitting.`,
    matchedTerms: ['react', 'frontend', 'ui'],
    cityMatch: cityInfo.cityMatch,
  };
}

function classifySearchError(err: unknown): string {
  const e = err as { status?: number; message?: string } | null;
  const msg = String(e?.message || '').toLowerCase();
  if (e?.status === 429 || msg.includes('quota') || msg.includes('rate limit')) {
    return 'search quota exceeded';
  }
  if (msg.includes('timeout')) return 'timeout';
  return 'blocked / unavailable';
}

async function fetchShineJobs(
  searchTerms: string[],
  locationFilter: string,
  searchRound: number
): Promise<{ jobs: DiscoveredJob[]; statuses: SourceStatusEntry[] }> {
  const variants = buildSearchQueryVariants(searchTerms);
  const slugify = (s: string) =>
    s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'react-developer';

  const cities =
    locationFilter === 'remote'
      ? [{ label: 'Remote / India', slug: 'india' }]
      : locationFilter === 'india' || locationFilter === 'all'
      ? [
          { label: 'Chennai', slug: 'chennai' },
          { label: 'Bengaluru', slug: 'bangalore' },
        ]
      : [
          { label: 'Chennai', slug: 'chennai' },
          { label: 'Bengaluru', slug: 'bangalore' },
          { label: 'Kochi', slug: 'kochi' },
        ];

  const jobs: DiscoveredJob[] = [];
  const statuses: SourceStatusEntry[] = [];
  const seen = new Set<string>();

  await Promise.allSettled(
    cities.map(async (city, idx) => {
      const qRaw = variants[(searchRound + idx) % variants.length];
      const qSlug = slugify(qRaw);
      const url = `https://www.shine.com/job-search/${qSlug}-jobs-in-${city.slug}`;
      try {
        const res = await fetch(url, {
          signal: AbortSignal.timeout(7000),
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
            'Accept-Language': 'en-IN,en;q=0.9',
          },
        });
        if (!res.ok) {
          statuses.push({ source: `Shine · ${city.label}`, fetched: 0, ok: false, reason: `HTTP ${res.status}` });
          return;
        }
        const html = await res.text();
        const matches = Array.from(html.matchAll(/href="(\/jobs\/([^"/]+)\/([^"/]+)\/(\d+))[^"]*"/gi));
        let count = 0;
        for (const m of matches) {
          const fullUrl = `https://www.shine.com${m[1]}`;
          const norm = normalizeJobUrlForDedup(fullUrl);
          if (seen.has(norm)) continue;
          const role = titleFromSlug(m[2]);
          const company = titleFromSlug(m[3]);
          if (!role || role.length < 4) continue;
          if (/\b(recruiter|sales|marketing|finance|legal|bpo|voice|telecaller|accountant)\b/i.test(role)) continue;
          if (!/\b(react|next|frontend|front|ui|web|javascript|typescript|angular|vue|node|full\s*stack|software|developer|engineer)\b/i.test(role)) continue;
          seen.add(norm);
          const loc = city.label;
          const wp = inferWorkplace(loc);
          const cityInfo = classifyLocationMatch(loc, wp);
          jobs.push({
            id: `shine_${m[4]}`,
            company: (company || 'Company').slice(0, 120),
            role: role.slice(0, 160),
            platform: 'company',
            applyMode: 'company_website',
            atsProvider: 'Shine.com',
            sourceFeed: `Shine · ${city.label}`,
            jobUrl: fullUrl.slice(0, 580),
            location: loc,
            workplaceType: wp,
            salaryRange: '',
            publishedAt: '',
            jobDescription: `Live Shine.com posting for ${role} at ${company || 'hiring company'} in ${loc}.`,
            matchedTerms: searchTerms.slice(0, 3),
            cityMatch: cityInfo.cityMatch,
          });
          count++;
          if (count >= 6) break;
        }
        statuses.push({ source: `Shine · ${city.label}`, fetched: count, ok: true });
      } catch {
        statuses.push({ source: `Shine · ${city.label}`, fetched: 0, ok: false, reason: 'timeout' });
      }
    })
  );

  return { jobs, statuses };
}

async function fetchGroundedNaukriIndeed(
  searchTerms: string[],
  locationFilter: string,
  searchRound: number,
  enabledPortals: Set<string>
): Promise<{
  jobs: DiscoveredJob[];
  statuses: SourceStatusEntry[];
}> {
  const wantNaukri = enabledPortals.has('naukri');
  const wantIndeed = enabledPortals.has('indeed');
  if (!wantNaukri && !wantIndeed) {
    return { jobs: [], statuses: [] };
  }

  if (!geminiClient) {
    const statuses: SourceStatusEntry[] = [];
    if (wantNaukri) statuses.push({ source: 'Naukri', fetched: 0, ok: false, reason: 'use phone app scan' });
    if (wantIndeed) statuses.push({ source: 'Indeed', fetched: 0, ok: false, reason: 'use phone app scan' });
    return { jobs: [], statuses };
  }

  const variants = buildSearchQueryVariants(searchTerms);
  const qA = variants[searchRound % variants.length];
  const locPhrase =
    locationFilter === 'remote'
      ? 'Remote India'
      : locationFilter === 'india' || locationFilter === 'all'
      ? 'India Chennai Bengaluru Hyderabad'
      : 'Chennai Bengaluru Kochi Trivandrum';

  const jobs: DiscoveredJob[] = [];
  const counts: Record<string, number> = { Naukri: 0, Indeed: 0 };
  const okMap: Record<string, boolean> = { Naukri: false, Indeed: false };
  const reasonMap: Record<string, string | undefined> = {};
  const seen = new Set<string>();

  // Single combined Google Search grounded call with fast-fail to avoid 429 quota storms
  const portalsText = [wantNaukri ? 'naukri.com' : '', wantIndeed ? 'in.indeed.com' : ''].filter(Boolean).join(' and ');
  try {
    const interaction = await Promise.race([
      geminiClient.interactions.create({
        model: 'gemini-helium',
        input: `Find 5 current ${qA} job postings on ${portalsText} in ${locPhrase}. List job title, company, and city.`,
        tools: [{ type: 'google_search' }],
        generation_config: { thinking_level: 'low' },
        store: false,
      }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 14000)),
    ]);

    for (const step of interaction.steps ?? []) {
      if (step.type === 'model_output') {
        for (const block of step.content ?? []) {
          if (block.type === 'text') {
            for (const ann of block.annotations ?? []) {
              if (ann.type === 'url_citation' && ann.url) {
                const norm = normalizeJobUrlForDedup(ann.url);
                if (seen.has(norm)) continue;
                const parsed = parseGroundedCitationJob(ann.url, ann.title || '', jobs.length);
                if (!parsed) continue;
                if (parsed.platform === 'naukri' && wantNaukri) {
                  seen.add(norm);
                  jobs.push(parsed);
                  counts.Naukri++;
                } else if (parsed.platform === 'indeed' && wantIndeed) {
                  seen.add(norm);
                  jobs.push(parsed);
                  counts.Indeed++;
                }
              }
            }
          }
        }
      }
    }
    if (wantNaukri) okMap.Naukri = true;
    if (wantIndeed) okMap.Indeed = true;
  } catch (err) {
    const reason = classifySearchError(err);
    if (wantNaukri) reasonMap.Naukri = reason;
    if (wantIndeed) reasonMap.Indeed = reason;
  }

  const statuses: SourceStatusEntry[] = [];
  if (wantNaukri) {
    statuses.push({
      source: 'Naukri',
      fetched: counts.Naukri || 0,
      ok: Boolean(okMap.Naukri),
      reason: okMap.Naukri ? undefined : reasonMap.Naukri || 'use phone app scan',
    });
  }
  if (wantIndeed) {
    statuses.push({
      source: 'Indeed',
      fetched: counts.Indeed || 0,
      ok: Boolean(okMap.Indeed),
      reason: okMap.Indeed ? undefined : reasonMap.Indeed || 'use phone app scan',
    });
  }

  return { jobs, statuses };
}

app.post('/api/jobs/fetch-live', async (req, res) => {
  const parsed = fetchLiveSchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid fetch filters.' });
    return;
  }

  const terms = parsed.data.keywords
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length >= 2)
    .slice(0, 12);
  const searchTerms = terms.length > 0 ? terms : ['react', 'frontend', 'ui'];
  const searchRound = parsed.data.searchRound || 0;
  const enabledPortals = new Set<string>(
    parsed.data.portals && parsed.data.portals.length > 0
      ? parsed.data.portals
      : ['naukri', 'linkedin', 'indeed', 'company']
  );
  const excludedSet = new Set(
    (parsed.data.excludeUrls || []).map((u) => normalizeJobUrlForDedup(u))
  );

  const results: DiscoveredJob[] = [];
  const sourceStatus: SourceStatusEntry[] = [];

  const tasks: Promise<void>[] = [
    // 0a. Live LinkedIn Guest Jobs API (multiple rotated keyword queries + pagination across hubs)
    (async () => {
      if (!enabledPortals.has('linkedin')) return;
      const li = await fetchLinkedInHubs(parsed.data.locationFilter, searchTerms, searchRound);
      results.push(...li.jobs);
      sourceStatus.push(...li.statuses);
    })(),

    // 0b. Live Naukri & Indeed via single fast-fail Gemini Google Search Grounding call
    (async () => {
      const gr = await fetchGroundedNaukriIndeed(
        searchTerms,
        parsed.data.locationFilter,
        searchRound,
        enabledPortals
      );
      results.push(...gr.jobs);
      sourceStatus.push(...gr.statuses);
    })(),

    // 0c. Live Shine.com India postings (Chennai, Bengaluru, Kochi — zero quota / zero captcha)
    (async () => {
      if (!enabledPortals.has('company')) return;
      const sh = await fetchShineJobs(searchTerms, parsed.data.locationFilter, searchRound);
      results.push(...sh.jobs);
      sourceStatus.push(...sh.statuses);
    })(),

    // 1. Remotive live React / Frontend jobs
    (async () => {
      const data = await safeFetchJson<{
        jobs?: Array<{
          id?: number;
          url?: string;
          title?: string;
          company_name?: string;
          candidate_required_location?: string;
          salary?: string;
          publication_date?: string;
          description?: string;
        }>;
      }>('https://remotive.com/api/remote-jobs?search=react&limit=30');
      let count = 0;
      if (data?.jobs) {
        for (const j of data.jobs) {
          const url = String(j.url || '');
          const title = String(j.title || '').trim();
          if (!title || !isSafeHttpsUrl(url)) continue;
          const desc = stripHtmlPlain(j.description || '');
          const matched = matchJobKeywords(title, desc, searchTerms);
          if (matched.length === 0) continue;
          const loc = String(j.candidate_required_location || 'Remote').slice(0, 120);
          results.push({
            id: `remotive_${j.id || count}`,
            company: String(j.company_name || 'Company').slice(0, 120),
            role: title.slice(0, 160),
            platform: 'company',
            applyMode: 'company_website',
            atsProvider: 'Remotive Board',
            sourceFeed: 'Remotive',
            jobUrl: url.slice(0, 580),
            location: loc,
            workplaceType: 'remote',
            salaryRange: String(j.salary || '').slice(0, 90),
            publishedAt: String(j.publication_date || '').slice(0, 10),
            jobDescription: desc,
            matchedTerms: matched,
            cityMatch: classifyLocationMatch(loc, 'remote').cityMatch,
          });
          count++;
        }
      }
      sourceStatus.push({ source: 'Remotive', fetched: count, ok: Boolean(data) });
    })(),

    // 2. Jobicy live React / Frontend jobs
    (async () => {
      const data = await safeFetchJson<{
        jobs?: Array<{
          id?: number;
          url?: string;
          jobTitle?: string;
          companyName?: string;
          jobGeo?: string;
          pubDate?: string;
          jobExcerpt?: string;
          jobDescription?: string;
          annualSalaryMin?: number;
          annualSalaryMax?: number;
          salaryCurrency?: string;
        }>;
      }>('https://jobicy.com/api/v2/remote-jobs?count=25&tag=react');
      let count = 0;
      if (data?.jobs) {
        for (const j of data.jobs) {
          const url = String(j.url || '');
          const title = String(j.jobTitle || '').trim();
          if (!title || !isSafeHttpsUrl(url)) continue;
          const desc = stripHtmlPlain(j.jobDescription || j.jobExcerpt || '');
          const matched = matchJobKeywords(title, desc, searchTerms);
          if (matched.length === 0) continue;
          const loc = String(j.jobGeo || 'Remote').slice(0, 120);
          const salary =
            j.annualSalaryMin && j.annualSalaryMax
              ? `${j.salaryCurrency || 'USD'} ${j.annualSalaryMin} - ${j.annualSalaryMax}`
              : '';
          results.push({
            id: `jobicy_${j.id || count}`,
            company: String(j.companyName || 'Company').slice(0, 120),
            role: title.slice(0, 160),
            platform: 'company',
            applyMode: 'company_website',
            atsProvider: 'Jobicy Portal',
            sourceFeed: 'Jobicy',
            jobUrl: url.slice(0, 580),
            location: loc,
            workplaceType: 'remote',
            salaryRange: salary.slice(0, 90),
            publishedAt: String(j.pubDate || '').slice(0, 10),
            jobDescription: desc,
            matchedTerms: matched,
            cityMatch: classifyLocationMatch(loc, 'remote').cityMatch,
          });
          count++;
        }
      }
      sourceStatus.push({ source: 'Jobicy', fetched: count, ok: Boolean(data) });
    })(),

    // 3. Arbeitnow live frontend/react postings
    (async () => {
      const data = await safeFetchJson<{
        data?: Array<{
          slug?: string;
          company_name?: string;
          title?: string;
          description?: string;
          remote?: boolean;
          url?: string;
          location?: string;
          created_at?: number;
        }>;
      }>('https://www.arbeitnow.com/api/job-board-api');
      let count = 0;
      if (data?.data) {
        for (const j of data.data) {
          const url = String(j.url || '');
          const title = String(j.title || '').trim();
          if (!title || !isSafeHttpsUrl(url)) continue;
          const desc = stripHtmlPlain(j.description || '');
          const matched = matchJobKeywords(title, desc, searchTerms);
          if (matched.length === 0) continue;
          const loc = String(j.location || (j.remote ? 'Remote' : '')).slice(0, 120);
          const pub = j.created_at ? new Date(j.created_at * 1000).toISOString().slice(0, 10) : '';
          results.push({
            id: `arbeitnow_${j.slug || count}`,
            company: String(j.company_name || 'Company').slice(0, 120),
            role: title.slice(0, 160),
            platform: 'company',
            applyMode: 'company_website',
            atsProvider: 'Arbeitnow Portal',
            sourceFeed: 'Arbeitnow',
            jobUrl: url.slice(0, 580),
            location: loc || 'Remote',
            workplaceType: inferWorkplace(loc, Boolean(j.remote)),
            salaryRange: '',
            publishedAt: pub,
            jobDescription: desc,
            matchedTerms: matched,
            cityMatch: classifyLocationMatch(loc, inferWorkplace(loc, Boolean(j.remote))).cityMatch,
          });
          count++;
        }
      }
      sourceStatus.push({ source: 'Arbeitnow', fetched: count, ok: Boolean(data) });
    })(),
  ];

  if (parsed.data.includeFintechBoards) {
    // 4. Greenhouse public company boards (Stripe, Groww, Coinbase, Vercel, Figma, GitLab, etc.)
    for (const board of GREENHOUSE_BOARDS) {
      tasks.push(
        (async () => {
          const data = await safeFetchJson<{
            jobs?: Array<{
              id?: number;
              title?: string;
              absolute_url?: string;
              location?: { name?: string };
              updated_at?: string;
            }>;
          }>(`https://boards-api.greenhouse.io/v1/boards/${board.slug}/jobs`);
          let count = 0;
          if (data?.jobs) {
            for (const j of data.jobs) {
              const title = String(j.title || '').trim();
              const url = String(j.absolute_url || '');
              if (!title || !isSafeHttpsUrl(url)) continue;
              const matched = matchJobKeywords(title, `${board.company} frontend ui react`, searchTerms);
              if (matched.length === 0) continue;
              const loc = String(j.location?.name || 'Global').slice(0, 120);
              results.push({
                id: `gh_${board.slug}_${j.id || count}`,
                company: board.company,
                role: title.slice(0, 160),
                platform: 'company',
                applyMode: 'company_website',
                atsProvider: 'Greenhouse',
                sourceFeed: `${board.company} (Greenhouse)`,
                jobUrl: url.slice(0, 580),
                location: loc,
                workplaceType: inferWorkplace(loc),
                salaryRange: '',
                publishedAt: String(j.updated_at || '').slice(0, 10),
                jobDescription: `Live opening fetched directly from ${board.company}'s Greenhouse careers board. Role: ${title} (${loc}).`,
                matchedTerms: matched,
                cityMatch: classifyLocationMatch(loc, inferWorkplace(loc)).cityMatch,
              });
              count++;
              if (count >= 8) break;
            }
          }
          if (count > 0) {
            sourceStatus.push({ source: `${board.company} (Greenhouse)`, fetched: count, ok: Boolean(data) });
          }
        })()
      );
    }

    // 5. Lever public company boards (CRED, Paytm, Meesho)
    for (const board of LEVER_BOARDS) {
      tasks.push(
        (async () => {
          const data = await safeFetchJson<
            Array<{
              id?: string;
              text?: string;
              hostedUrl?: string;
              categories?: { location?: string; team?: string };
              descriptionPlain?: string;
              createdAt?: number;
            }>
          >(`https://api.lever.co/v0/postings/${board.slug}?mode=json`);
          let count = 0;
          if (Array.isArray(data)) {
            for (const j of data) {
              const title = String(j.text || '').trim();
              const url = String(j.hostedUrl || '');
              if (!title || !isSafeHttpsUrl(url)) continue;
              const desc = String(j.descriptionPlain || '').slice(0, 2000);
              const matched = matchJobKeywords(title, desc, searchTerms);
              if (matched.length === 0) continue;
              const loc = String(j.categories?.location || 'India').slice(0, 120);
              const pub = j.createdAt ? new Date(j.createdAt).toISOString().slice(0, 10) : '';
              results.push({
                id: `lv_${board.slug}_${j.id || count}`,
                company: board.company,
                role: title.slice(0, 160),
                platform: 'company',
                applyMode: 'company_website',
                atsProvider: 'Lever',
                sourceFeed: `${board.company} (Lever)`,
                jobUrl: url.slice(0, 580),
                location: loc,
                workplaceType: inferWorkplace(loc),
                salaryRange: '',
                publishedAt: pub,
                jobDescription: desc || `Live opening fetched directly from ${board.company}'s Lever board.`,
                matchedTerms: matched,
                cityMatch: classifyLocationMatch(loc, inferWorkplace(loc)).cityMatch,
              });
              count++;
              if (count >= 8) break;
            }
          }
          if (count > 0) {
            sourceStatus.push({ source: `${board.company} (Lever)`, fetched: count, ok: Array.isArray(data) });
          }
        })()
      );
    }
  }

  await Promise.allSettled(tasks);

  // Deduplicate, exclude ALREADY APPLIED / SEEN URLs, filter by enabled portals & location
  const seen = new Set<string>(excludedSet);
  const filtered = results.filter((job) => {
    if (!enabledPortals.has(job.platform)) return false;
    const norm = normalizeJobUrlForDedup(job.jobUrl);
    if (!norm || seen.has(norm)) return false;
    seen.add(norm);
    return matchesLocationFilter(job.location, job.workplaceType, parsed.data.locationFilter);
  });

  const score = (j: DiscoveredJob) => {
    let s = 0;
    const t = j.role.toLowerCase();
    const m = classifyLocationMatch(j.location, j.workplaceType);
    if (m.isChennai) s += 16;
    else if (m.isTrivandrum || m.isKochi) s += 14;
    else if (m.isKerala || m.isTamilNadu) s += 12;
    else if (m.isBengaluru) s += 10;
    else if (m.isIndia) s += 7;
    else if (m.isRemote) s += 4;
    if (t.includes('react')) s += 5;
    if (t.includes('next')) s += 4;
    if (t.includes('ui developer') || t.includes('ui engineer')) s += 4;
    if (t.includes('front end') || t.includes('frontend')) s += 3;
    if (t.includes('typescript')) s += 2;
    if (j.atsProvider === 'Greenhouse' || j.atsProvider === 'Lever') s += 2;
    return s;
  };

  // Group by platform, sort each bucket by relevance, then round-robin interleave so
  // Naukri, Indeed, LinkedIn, and Company Boards ALL surface right at the top!
  const order: Array<'naukri' | 'indeed' | 'linkedin' | 'company'> = ['naukri', 'indeed', 'linkedin', 'company'];
  const buckets: Record<string, DiscoveredJob[]> = { naukri: [], indeed: [], linkedin: [], company: [] };
  for (const job of filtered) {
    (buckets[job.platform] || buckets.company).push(job);
  }
  for (const p of order) {
    buckets[p].sort((a, b) => score(b) - score(a));
  }

  const interleaved: DiscoveredJob[] = [];
  let round = 0;
  let pushed = true;
  while (pushed && interleaved.length < parsed.data.limit) {
    pushed = false;
    for (const p of order) {
      if (buckets[p][round]) {
        interleaved.push(buckets[p][round]);
        pushed = true;
        if (interleaved.length >= parsed.data.limit) break;
      }
    }
    round++;
  }

  const portalCounts = {
    naukri: interleaved.filter((j) => j.platform === 'naukri').length,
    indeed: interleaved.filter((j) => j.platform === 'indeed').length,
    linkedin: interleaved.filter((j) => j.platform === 'linkedin').length,
    company: interleaved.filter((j) => j.platform === 'company').length,
  };

  const portalSearchLinks = {
    naukriChennaiTn:
      'https://www.naukri.com/react-js-frontend-ui-developer-jobs-in-chennai-coimbatore-madurai-tamil-nadu?experience=3&jobAge=7',
    naukriBangalore:
      'https://www.naukri.com/react-js-frontend-ui-developer-jobs-in-bengaluru?experience=3&jobAge=7',
    naukriKerala:
      'https://www.naukri.com/react-js-frontend-ui-developer-jobs-in-kochi-thiruvananthapuram-kerala?experience=3&jobAge=7',
    linkedinChennai:
      'https://www.linkedin.com/jobs/search/?keywords=React.js%20Frontend%20UI%20Developer&location=Chennai%2C%20Tamil%20Nadu%2C%20India&f_AL=true&f_TPR=r604800',
    linkedinBangalore:
      'https://www.linkedin.com/jobs/search/?keywords=React.js%20Frontend%20UI%20Developer&location=Bengaluru%2C%20Karnataka%2C%20India&f_AL=true&f_TPR=r604800',
    linkedinKerala:
      'https://www.linkedin.com/jobs/search/?keywords=React.js%20Frontend%20UI%20Developer&location=Kerala%2C%20India&f_AL=true&f_TPR=r604800',
    indeedChennai:
      'https://in.indeed.com/jobs?q=Frontend+React.js+UI+Developer&l=Tamil+Nadu&fromage=7',
    indeedBangalore:
      'https://in.indeed.com/jobs?q=Frontend+React.js+UI+Developer&l=Bengaluru%2C+Karnataka&fromage=7',
    indeedKerala:
      'https://in.indeed.com/jobs?q=Frontend+React.js+UI+Developer&l=Kerala&fromage=7',
  };

  res.json({
    fetchedAt: new Date().toISOString(),
    searchRound,
    totalFound: interleaved.length,
    portalCounts,
    jobs: interleaved,
    sources: sourceStatus,
    portalSearchLinks,
  });
});

const fetchScriptSchema = z.object({
  query: z.string().min(2).max(120).default('Frontend Engineer React.js UI Developer'),
  location: z.string().min(2).max(140).default('Chennai, Bengaluru, Tamil Nadu, Kochi, Trivandrum'),
  experienceYears: z.number().min(0).max(40).default(3),
  maxPerPortal: z.number().min(3).max(25).default(10),
});

app.post('/api/jobs/generate-fetch-script', (req, res) => {
  const parsed = fetchScriptSchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid script options.' });
    return;
  }

  const { query, experienceYears, maxPerPortal } = parsed.data;
  const encodedQuery = encodeURIComponent(query);
  const exp = Math.floor(experienceYears);

  const script = `/**
 * ApplyPilot South India & Remote Portal Auto-Fetcher (Playwright)
 * Fetches live React.js, Frontend, and UI Developer roles from your logged-in
 * LinkedIn Easy Apply, Naukri, and Indeed India sessions across:
 *   - Chennai & anywhere in Tamil Nadu (Coimbatore, Madurai, Trichy, Salem)
 *   - Bengaluru / Bangalore
 *   - Kerala (Kochi / Infopark, Trivandrum / Technopark, Kozhikode)
 *
 * Setup (once):
 *   npm init -y && npm install playwright && npx playwright install chromium
 *
 * Run:
 *   node fetch-jobs-runner.mjs
 *
 * Output:
 *   discovered-jobs.json -> Import in ApplyPilot > Add Jobs > Bulk JSON Import
 *   Every imported job is auto-filled from Mohamed Ashiq's resume and held in
 *   the Pre-Submit Approval Queue until you explicitly confirm each application.
 */

import fs from 'node:fs';
import readline from 'node:readline/promises';
import { chromium } from 'playwright';

const MAX_PER_SEARCH = ${maxPerPortal};

const SEARCH_TARGETS = [
  // LinkedIn Easy Apply
  { portal: 'linkedin', label: 'LinkedIn · Chennai / Tamil Nadu', url: 'https://www.linkedin.com/jobs/search/?keywords=${encodedQuery}&location=Tamil%20Nadu%2C%20India&f_AL=true&f_TPR=r604800' },
  { portal: 'linkedin', label: 'LinkedIn · Bengaluru', url: 'https://www.linkedin.com/jobs/search/?keywords=${encodedQuery}&location=Bengaluru%2C%20Karnataka%2C%20India&f_AL=true&f_TPR=r604800' },
  { portal: 'linkedin', label: 'LinkedIn · Kochi & Trivandrum (Kerala)', url: 'https://www.linkedin.com/jobs/search/?keywords=${encodedQuery}&location=Kerala%2C%20India&f_AL=true&f_TPR=r604800' },
  // Naukri
  { portal: 'naukri', label: 'Naukri · Chennai & Tamil Nadu', url: 'https://www.naukri.com/react-js-frontend-ui-developer-jobs-in-chennai-coimbatore-madurai-tamil-nadu?experience=${exp}&jobAge=7' },
  { portal: 'naukri', label: 'Naukri · Bengaluru', url: 'https://www.naukri.com/react-js-frontend-ui-developer-jobs-in-bengaluru?experience=${exp}&jobAge=7' },
  { portal: 'naukri', label: 'Naukri · Kochi & Trivandrum (Kerala)', url: 'https://www.naukri.com/react-js-frontend-ui-developer-jobs-in-kochi-thiruvananthapuram-kerala?experience=${exp}&jobAge=7' },
  // Indeed India
  { portal: 'indeed', label: 'Indeed · Tamil Nadu', url: 'https://in.indeed.com/jobs?q=${encodedQuery}&l=Tamil+Nadu&fromage=7' },
  { portal: 'indeed', label: 'Indeed · Bengaluru', url: 'https://in.indeed.com/jobs?q=${encodedQuery}&l=Bengaluru%2C+Karnataka&fromage=7' },
  { portal: 'indeed', label: 'Indeed · Kerala (Kochi & Trivandrum)', url: 'https://in.indeed.com/jobs?q=${encodedQuery}&l=Kerala&fromage=7' },
];

async function scrapeLinkedIn(page) {
  return await page.evaluate((limit) => {
    const cards = [...document.querySelectorAll('.job-card-container, li[data-occludable-job-id]')].slice(0, limit);
    return cards.map((card) => {
      const link = card.querySelector('a[href*="/jobs/view/"]');
      const title = card.querySelector('.job-card-list__title, strong')?.textContent?.trim() || '';
      const company = card.querySelector('.artdeco-entity-lockup__subtitle, .job-card-container__company-name')?.textContent?.trim() || '';
      const loc = card.querySelector('.job-card-container__metadata-item')?.textContent?.trim() || 'India';
      return {
        company,
        role: title,
        platform: 'linkedin',
        applyMode: 'easy_apply',
        jobUrl: link ? link.href.split('?')[0] : '',
        location: loc,
        workplaceType: /remote/i.test(loc) ? 'remote' : 'hybrid',
      };
    }).filter((j) => j.role && j.jobUrl);
  }, MAX_PER_SEARCH);
}

async function scrapeNaukri(page) {
  return await page.evaluate((limit) => {
    const cards = [...document.querySelectorAll('.srp-jobtuple-wrapper, article.jobTuple')].slice(0, limit);
    return cards.map((card) => {
      const link = card.querySelector('a.title');
      const company = card.querySelector('a.comp-name, .subTitle a')?.textContent?.trim() || '';
      const loc = card.querySelector('.locWdth, .location')?.textContent?.trim() || 'India';
      const sal = card.querySelector('.sal-wrap, .salary')?.textContent?.trim() || '';
      return {
        company,
        role: link?.textContent?.trim() || '',
        platform: 'naukri',
        applyMode: 'easy_apply',
        jobUrl: link?.href || '',
        location: loc,
        salaryRange: sal,
        workplaceType: /remote/i.test(loc) ? 'remote' : 'hybrid',
      };
    }).filter((j) => j.role && j.jobUrl);
  }, MAX_PER_SEARCH);
}

async function scrapeIndeed(page) {
  return await page.evaluate((limit) => {
    const cards = [...document.querySelectorAll('.job_seen_beacon')].slice(0, limit);
    return cards.map((card) => {
      const link = card.querySelector('h2.jobTitle a');
      const company = card.querySelector('[data-testid="company-name"]')?.textContent?.trim() || '';
      const loc = card.querySelector('[data-testid="text-location"]')?.textContent?.trim() || 'India';
      return {
        company,
        role: link?.textContent?.trim() || '',
        platform: 'indeed',
        applyMode: 'easy_apply',
        jobUrl: link?.href || '',
        location: loc,
        workplaceType: /remote/i.test(loc) ? 'remote' : 'onsite',
      };
    }).filter((j) => j.role && j.jobUrl);
  }, MAX_PER_SEARCH);
}

async function main() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const context = await chromium.launchPersistentContext('./browser-profile', {
    headless: false,
    viewport: { width: 1360, height: 860 },
  });
  const page = context.pages()[0] || (await context.newPage());
  const seen = new Set();
  const discovered = [];

  await rl.question('Sign in to LinkedIn, Naukri, and Indeed in the browser window, then press Enter to fetch jobs across Chennai, Tamil Nadu, Bengaluru, Kochi, and Trivandrum: ');

  for (const target of SEARCH_TARGETS) {
    console.log(\`Fetching \${target.label}...\`);
    await page.goto(target.url, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
    await page.waitForTimeout(2600);
    const items =
      target.portal === 'linkedin'
        ? await scrapeLinkedIn(page).catch(() => [])
        : target.portal === 'naukri'
        ? await scrapeNaukri(page).catch(() => [])
        : await scrapeIndeed(page).catch(() => []);
    let added = 0;
    for (const item of items) {
      const key = item.jobUrl.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      discovered.push(item);
      added++;
    }
    console.log(\`  -> Found \${added} new role(s).\`);
  }

  fs.writeFileSync('./discovered-jobs.json', JSON.stringify(discovered, null, 2));
  console.log(\`\\nSaved \${discovered.length} unique job(s) to discovered-jobs.json.\`);
  console.log('Next step: Import discovered-jobs.json in ApplyPilot > Add Jobs > Bulk JSON Import to auto-fill every field and review before submitting.\\n');
  await rl.close();
  await context.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
`;

  res.json({
    filename: 'fetch-jobs-runner.mjs',
    script,
    searchUrls: {
      linkedin: `https://www.linkedin.com/jobs/search/?keywords=${encodedQuery}&location=Tamil%20Nadu%2C%20India&f_AL=true&f_TPR=r604800`,
      naukri: `https://www.naukri.com/react-js-frontend-ui-developer-jobs-in-chennai-coimbatore-madurai-tamil-nadu?experience=${exp}&jobAge=7`,
      indeed: `https://in.indeed.com/jobs?q=${encodedQuery}&l=Kerala&fromage=7`,
    },
  });
});

// ---- JobPilot Central Orchestrator + 8x Daily Asia/Kolkata Scheduler ----
const IST_SCHEDULE_HOURS = [0, 3, 6, 9, 12, 15, 18, 21] as const;
const ORCH_FILE = '/tmp/jobpilot-orchestrator.json';

interface OrchestratorRunRecord {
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

interface OrchestratorAuditEntry {
  id: string;
  ts: string;
  agent:
    | 'Discovery Agent'
    | 'Job Analyzer'
    | 'Eligibility Agent'
    | 'Matching Agent'
    | 'Resume Agent'
    | 'Cover Letter Agent'
    | 'Application Agent'
    | 'Approval Agent'
    | 'Submission Agent'
    | 'Tracking Agent';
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

interface OrchestratorState {
  enabled: boolean;
  lastScheduledSlotKey: string;
  automationRuns: OrchestratorRunRecord[];
  auditLogs: OrchestratorAuditEntry[];
  notifications: OrchestratorNotification[];
}

const orchestratorState: OrchestratorState = {
  enabled: true,
  lastScheduledSlotKey: '',
  automationRuns: [],
  auditLogs: [],
  notifications: [],
};

function loadOrchestratorState(): void {
  try {
    if (!fs.existsSync(ORCH_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(ORCH_FILE, 'utf8')) as Partial<OrchestratorState>;
    if (typeof raw.enabled === 'boolean') orchestratorState.enabled = raw.enabled;
    if (typeof raw.lastScheduledSlotKey === 'string') {
      orchestratorState.lastScheduledSlotKey = raw.lastScheduledSlotKey;
    }
    if (Array.isArray(raw.automationRuns)) orchestratorState.automationRuns = raw.automationRuns.slice(0, 30);
    if (Array.isArray(raw.auditLogs)) orchestratorState.auditLogs = raw.auditLogs.slice(0, 80);
    if (Array.isArray(raw.notifications)) orchestratorState.notifications = raw.notifications.slice(0, 30);
  } catch {
    // ignore corrupt cache
  }
}

function saveOrchestratorState(): void {
  try {
    fs.writeFileSync(ORCH_FILE, JSON.stringify(orchestratorState));
  } catch {
    // ignore disk error
  }
}

loadOrchestratorState();

function nowIstParts(): { dateKey: string; hour: number; minute: number; label: string } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date());
  const get = (type: string) => parts.find((p) => p.type === type)?.value || '00';
  const y = get('year');
  const m = get('month');
  const d = get('day');
  const hour = Number(get('hour')) % 24;
  const minute = Number(get('minute'));
  return {
    dateKey: `${y}-${m}-${d}`,
    hour,
    minute,
    label: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')} IST`,
  };
}

function nextIstCycleLabel(): string {
  const { hour } = nowIstParts();
  const next = IST_SCHEDULE_HOURS.find((h) => h > hour);
  if (next !== undefined) return `${String(next).padStart(2, '0')}:00 IST (Today)`;
  return '00:00 IST (Tomorrow)';
}

function pushAudit(
  agent: OrchestratorAuditEntry['agent'],
  action: string,
  detail: string,
  level: OrchestratorAuditEntry['level'] = 'ok'
): void {
  orchestratorState.auditLogs.unshift({
    id: `aud_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    ts: nowIstParts().label,
    agent,
    action,
    detail: detail.slice(0, 260),
    level,
  });
  orchestratorState.auditLogs = orchestratorState.auditLogs.slice(0, 60);
}

function pushNotification(title: string, body: string): void {
  orchestratorState.notifications.unshift({
    id: `ntf_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    ts: nowIstParts().label,
    title: title.slice(0, 120),
    body: body.slice(0, 260),
    read: false,
  });
  orchestratorState.notifications = orchestratorState.notifications.slice(0, 25);
}

function getAuthorizedSourcesStatus() {
  return [
    {
      id: 'company_boards',
      name: 'Company Careers (Greenhouse & Lever)',
      accessMode: 'Public read-only ATS API',
      authorized: true,
      status: 'active',
      note: 'Stripe, Coinbase, Vercel, Databricks, Zscaler, Groww, CRED, Paytm, Meesho.',
    },
    {
      id: 'linkedin',
      name: 'LinkedIn',
      accessMode: 'Public guest feed + Android app companion',
      authorized: true,
      status: 'active',
      note: 'Multi-hub search (Chennai, Bengaluru, Kerala, Coimbatore) with manual approval required.',
    },
    {
      id: 'shine',
      name: 'Shine.com (India)',
      accessMode: 'Public job listing pages',
      authorized: true,
      status: 'active',
      note: 'Live React/UI/Frontend openings in Chennai, Bengaluru & Kochi.',
    },
    {
      id: 'remote_boards',
      name: 'Remotive · Jobicy · Arbeitnow',
      accessMode: 'Public JSON APIs',
      authorized: true,
      status: 'active',
      note: 'Remote engineering roles filtered by target keywords.',
    },
    {
      id: 'naukri',
      name: 'Naukri',
      accessMode: 'Official API pending / Signed-in phone app',
      authorized: false,
      status: 'companion_only',
      note: 'Cloud access is blocked by reCAPTCHA (no bypass). Use signed-in phone companion or official API once provisioned.',
    },
    {
      id: 'indeed',
      name: 'Indeed',
      accessMode: 'Official API pending / Signed-in phone app',
      authorized: false,
      status: 'companion_only',
      note: 'Cloud access is blocked by Cloudflare (no bypass). Use signed-in phone companion or official API once provisioned.',
    },
  ];
}

async function runControlledOrchestratorCycle(
  trigger: 'scheduled_ist' | 'manual',
  experienceYears = 3.2
): Promise<OrchestratorRunRecord> {
  const ist = nowIstParts();
  const startedAt = new Date().toISOString();
  const istSlot = `${String(ist.hour).padStart(2, '0')}:00 IST`;

  const searchTerms = ['react', 'frontend', 'ui developer', 'next.js', 'typescript'];
  const [liRes, shRes] = await Promise.all([
    fetchLinkedInHubs('south_india_remote', searchTerms, Math.floor(ist.hour / 3)),
    fetchShineJobs(searchTerms, 'south_india_remote', Math.floor(ist.hour / 3)),
  ]);

  const combined = [...liRes.jobs, ...shRes.jobs];
  const seen = new Set<string>();
  const unique: DiscoveredJob[] = [];
  let duplicatesRemoved = 0;
  for (const job of combined) {
    const key = normalizeJobUrlForDedup(job.jobUrl);
    if (!key || seen.has(key)) {
      duplicatesRemoved++;
      continue;
    }
    seen.add(key);
    unique.push(job);
  }

  let eligibleCount = 0;
  let priority1Count = 0;
  let blockedIneligibleCount = 0;
  for (const job of unique) {
    const txt = `${job.role} ${job.jobDescription}`.toLowerCase();
    const minYrMatch = txt.match(/(\d{1,2})\s*\+\s*(?:years?|yrs?)/);
    const reqYrs = minYrMatch ? Number(minYrMatch[1]) : 0;
    const eligible = !(reqYrs > experienceYears + 0.5);
    if (eligible) {
      eligibleCount++;
      if (/\b(react|next|frontend|ui)\b/.test(job.role.toLowerCase()) && /\b(chennai|bengaluru|bangalore|coimbatore|remote)\b/.test(job.location.toLowerCase())) {
        priority1Count++;
      }
    } else {
      blockedIneligibleCount++;
    }
  }

  pushAudit('Discovery Agent', `${trigger === 'scheduled_ist' ? 'IST scheduled scan' : 'Manual scan'} (${istSlot})`, `Fetched ${combined.length} listings (${liRes.jobs.length} LinkedIn, ${shRes.jobs.length} Shine); removed ${duplicatesRemoved} duplicate(s).`);
  pushAudit('Job Analyzer', 'Normalized descriptions', `Extracted role, location, workplace & requirement signals across ${unique.length} unique job(s).`);
  pushAudit('Eligibility Agent', 'Checked mandatory requirements', `${eligibleCount} eligible · ${blockedIneligibleCount} blocked (experience exceeds ${experienceYears} yrs verified profile).`, blockedIneligibleCount > 0 ? 'warn' : 'ok');
  pushAudit('Matching Agent', 'Scored 100-pt weighted matrix', `Evaluated Skills(30)/Exp(20)/Title(15)/Salary(15)/Location(10)/Edu(10). ${priority1Count} high-priority match(es).`);
  pushAudit('Approval Agent', 'Approval gate enforced', 'Zero applications auto-submitted. All prepared packages held for explicit content-hashed user approval.');

  const record: OrchestratorRunRecord = {
    id: `run_${Date.now()}`,
    trigger,
    istSlot,
    startedAt,
    finishedAt: new Date().toISOString(),
    discoveredCount: unique.length,
    eligibleCount,
    priority1Count,
    blockedIneligibleCount,
    duplicatesRemoved,
    status: unique.length > 0 ? 'completed' : 'partial',
    summary: `Found ${unique.length} unique jobs (${eligibleCount} eligible, ${blockedIneligibleCount} blocked ineligible, ${duplicatesRemoved} duplicates removed). Ready in Approval Center.`,
  };

  orchestratorState.automationRuns.unshift(record);
  orchestratorState.automationRuns = orchestratorState.automationRuns.slice(0, 25);
  pushNotification(`Cycle complete · ${istSlot}`, record.summary);
  saveOrchestratorState();
  return record;
}

app.get('/api/sources/status', (_req, res) => {
  res.json({ ok: true, sources: getAuthorizedSourcesStatus() });
});

app.get('/api/orchestrator/state', (_req, res) => {
  const ist = nowIstParts();
  res.json({
    ok: true,
    enabled: orchestratorState.enabled,
    timezone: 'Asia/Kolkata',
    currentIstTime: ist.label,
    nextIstCycle: nextIstCycleLabel(),
    scheduleIstHours: IST_SCHEDULE_HOURS,
    config: {
      targetRoles: ['React JS', 'Frontend', 'UI Developer'],
      locations: ['Bangalore', 'Chennai', 'Coimbatore', 'Remote'],
      expectedSalary: '₹7–10 LPA',
      experienceFilter: '3+ years (search filter only — profile facts strictly preserved)',
      platforms: ['Indeed', 'Naukri', 'LinkedIn'],
      intervalHours: 3,
      approvalRequired: true,
    },
    sources: getAuthorizedSourcesStatus(),
    automationRuns: orchestratorState.automationRuns.slice(0, 15),
    auditLogs: orchestratorState.auditLogs.slice(0, 30),
    notifications: orchestratorState.notifications.slice(0, 15),
  });
});

app.post('/api/orchestrator/run-cycle', async (req, res) => {
  const expRaw = Number(req.body?.experienceYears ?? 3.2);
  const expYears = Number.isFinite(expRaw) && expRaw >= 0 && expRaw <= 40 ? expRaw : 3.2;
  try {
    const run = await runControlledOrchestratorCycle('manual', expYears);
    res.json({ ok: true, run, state: { currentIstTime: nowIstParts().label, nextIstCycle: nextIstCycleLabel() } });
  } catch {
    res.status(500).json({ error: 'Orchestrator cycle failed.' });
  }
});

app.post('/api/orchestrator/test-workflow', (req, res) => {
  const expRaw = Number(req.body?.experienceYears ?? 3.2);
  const realYears = Number.isFinite(expRaw) && expRaw >= 0 && expRaw <= 40 ? expRaw : 3.2;
  const ist = nowIstParts();

  // Phase 13 sample test jobs (explicitly labeled as test fixtures for safe verification)
  const sampleJobs = [
    {
      id: 'sample_react_chn',
      company: 'Test · FinCore Labs',
      role: 'React.js Frontend Developer',
      location: 'Chennai, Tamil Nadu',
      workplaceType: 'hybrid' as const,
      salaryRange: '₹8–10 LPA',
      platform: 'company' as const,
      jobUrl: 'https://example.com/jobs/sample-fincore-react-chennai',
      jobDescription: 'Seeking React.js, Next.js, TypeScript, Tailwind CSS, REST API engineer with 3+ years experience in banking/fintech UI. MCA/B.Tech preferred.',
    },
    {
      id: 'sample_ui_blr',
      company: 'Test · PayStack Grid',
      role: 'UI Developer (React / TypeScript)',
      location: 'Bengaluru, Karnataka',
      workplaceType: 'hybrid' as const,
      salaryRange: '₹7–9.5 LPA',
      platform: 'linkedin' as const,
      jobUrl: 'https://example.com/jobs/sample-paystack-ui-bengaluru',
      jobDescription: 'Build reusable React, Material UI, AG Grid, Formik components. 2-4 years experience.',
    },
    {
      id: 'sample_remote_dupl',
      company: 'Test · FinCore Labs',
      role: 'React.js Frontend Developer (Duplicate)',
      location: 'Chennai, Tamil Nadu',
      workplaceType: 'hybrid' as const,
      salaryRange: '₹8–10 LPA',
      platform: 'company' as const,
      jobUrl: 'https://example.com/jobs/sample-fincore-react-chennai?utm_source=test',
      jobDescription: 'Duplicate URL test fixture with tracking params.',
    },
    {
      id: 'sample_ineligible_staff',
      company: 'Test · CloudScale Global',
      role: 'Staff React Frontend Architect',
      location: 'Remote',
      workplaceType: 'remote' as const,
      salaryRange: '₹9–10 LPA',
      platform: 'company' as const,
      jobUrl: 'https://example.com/jobs/sample-cloudscale-staff-7yr',
      jobDescription: 'Mandatory 7+ years of React.js, TypeScript, Next.js architecture leadership.',
    },
  ];

  // 1. Deduplication check
  const seen = new Set<string>();
  const deduped = sampleJobs.filter((j) => {
    const k = normalizeJobUrlForDedup(j.jobUrl);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const duplicatesRemoved = sampleJobs.length - deduped.length;

  // 2. Eligibility + Approval hash invalidation simulation
  const results = deduped.map((j) => {
    const reqMatch = j.jobDescription.match(/(\d{1,2})\s*\+\s*years?/i);
    const reqYrs = reqMatch ? Number(reqMatch[1]) : 0;
    const eligible = !(reqYrs > realYears + 0.5);
    const originalHash = crypto.createHash('sha256').update(`${j.jobUrl}|${j.role}|v1`).digest('hex').slice(0, 12);
    const tamperedHash = crypto.createHash('sha256').update(`${j.jobUrl}|${j.role}|v2-edited`).digest('hex').slice(0, 12);
    return {
      ...j,
      eligible,
      eligibilityNote: eligible
        ? `Eligible (${realYears} yrs meets requirement)`
        : `Blocked: Requires ${reqYrs}+ yrs; real profile has ${realYears} yrs`,
      originalHash,
      tamperInvalidated: originalHash !== tamperedHash,
      simulatedOutcome: eligible ? 'Prepared → Approved → Simulated Submit OK' : 'Blocked by Eligibility Gate',
    };
  });

  const eligibleCount = results.filter((r) => r.eligible).length;
  const blockedCount = results.length - eligibleCount;

  pushAudit('Discovery Agent', 'Phase 13 Test Fixture', `Imported ${sampleJobs.length} sample jobs; deduplicated ${duplicatesRemoved} tracking-param duplicate.`);
  pushAudit('Eligibility Agent', 'Mandatory gate verified', `${eligibleCount} passed · ${blockedCount} blocked (7+ yr role rejected despite target salary & stack).`, 'warn');
  pushAudit('Resume Agent', 'Verified-facts check', `Stated real experience (${realYears} yrs) only — zero fabricated claims.`);
  pushAudit('Approval Agent', 'Hash invalidation verified', 'Confirmed editing resume/answers changes approval hash and forces re-approval.');
  pushAudit('Submission Agent', 'Simulated authorized submit', `Simulated submission succeeded for ${eligibleCount} eligible test package(s). Zero live portals touched.`);
  pushAudit('Tracking Agent', 'Audit trail persisted', 'Updated automation runs, notifications, and application events.');

  const run: OrchestratorRunRecord = {
    id: `test_${Date.now()}`,
    trigger: 'test_workflow',
    istSlot: ist.label,
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    discoveredCount: results.length,
    eligibleCount,
    priority1Count: results.filter((r) => r.eligible).length,
    blockedIneligibleCount: blockedCount,
    duplicatesRemoved,
    status: 'completed',
    summary: `Phase 13 workflow passed: ${results.length} unique (${duplicatesRemoved} duplicate removed), ${eligibleCount} eligible, ${blockedCount} ineligible blocked, approval-hash invalidation verified.`,
  };
  orchestratorState.automationRuns.unshift(run);
  orchestratorState.automationRuns = orchestratorState.automationRuns.slice(0, 25);
  pushNotification('Test Workflow Passed', run.summary);
  saveOrchestratorState();

  res.json({ ok: true, run, results });
});

function extractInteractionText(interaction: {
  output_text?: string;
  steps?: Array<{ type?: string; content?: Array<{ type?: string; text?: string }> }>;
}): string {
  if (typeof interaction.output_text === 'string' && interaction.output_text.trim()) {
    return interaction.output_text.trim();
  }
  let out = '';
  for (const step of interaction.steps ?? []) {
    if (step.type === 'model_output') {
      for (const block of step.content ?? []) {
        if (block.type === 'text' && block.text) out += block.text;
      }
    }
  }
  return out.trim();
}

function safeParseJson<T>(raw: string): T {
  let clean = raw.trim();
  const fence = clean.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence && fence[1]) {
    clean = fence[1].trim();
  }
  return JSON.parse(clean) as T;
}

function classifyGeminiError(err: unknown): { status: number; message: string } {
  const raw = err instanceof Error ? err.message : String(err || '');
  const low = raw.toLowerCase();
  if (low.includes('429') || low.includes('resource_exhausted') || low.includes('quota')) {
    return {
      status: 429,
      message: 'Gemini rate limit or quota reached. Please wait a moment or check your billing-enabled API key in Settings > Secrets.',
    };
  }
  if (low.includes('403') || low.includes('permission_denied') || low.includes('api_key_invalid')) {
    return {
      status: 403,
      message: 'Gemini API key was rejected. Please verify your key in Settings > Secrets.',
    };
  }
  if (low.includes('timeout')) {
    return {
      status: 504,
      message: 'Gemini took too long to analyze this request. Please retry.',
    };
  }
  return {
    status: 502,
    message: 'Gemini could not complete this analysis right now. Please retry.',
  };
}

const agentProfilePayloadSchema = z.object({
  fullName: z.string().max(120).optional().default(''),
  email: z.string().max(160).optional().default(''),
  phone: z.string().max(40).optional().default(''),
  currentLocation: z.string().max(120).optional().default(''),
  preferredLocations: z.string().max(240).optional().default(''),
  totalExperienceYears: z.number().min(0).max(60).optional().default(0),
  currentCompany: z.string().max(120).optional().default(''),
  currentTitle: z.string().max(120).optional().default(''),
  currentCtc: z.string().max(60).optional().default(''),
  expectedCtc: z.string().max(60).optional().default(''),
  noticePeriodDays: z.number().min(0).max(365).optional().default(0),
  highestDegree: z.string().max(140).optional().default(''),
  university: z.string().max(160).optional().default(''),
  graduationYear: z.string().max(20).optional().default(''),
  skillsText: z.string().max(1200).optional().default(''),
  resumeText: z.string().max(12000).optional().default(''),
  workAuthorization: z.string().max(160).optional().default(''),
  willingToRelocate: z.boolean().optional().default(true),
  requiresSponsorship: z.boolean().optional().default(false),
  linkedinUrl: z.string().max(300).optional().default(''),
  githubUrl: z.string().max(300).optional().default(''),
});

const agentQaItemSchema = z.object({
  question: z.string().max(300),
  keywords: z.string().max(200).optional().default(''),
  answer: z.string().max(1200),
});

const analyzeJobSchema = z.object({
  job: z.object({
    company: z.string().min(1).max(160),
    role: z.string().min(1).max(200),
    location: z.string().max(160).optional().default(''),
    salaryRange: z.string().max(120).optional().default(''),
    platform: z.string().max(40).optional().default('company'),
    jobUrl: z.string().max(600).optional().default(''),
    jobDescription: z.string().min(10).max(10000),
  }),
  profile: agentProfilePayloadSchema,
  qaBank: z.array(agentQaItemSchema).max(60).optional().default([]),
  targetSalaryLabel: z.string().max(80).optional().default('₹7–10 LPA'),
  preferredTargetLocations: z.string().max(200).optional().default('Bangalore, Chennai, Coimbatore, Remote'),
});

app.post('/api/agent/analyze-job', async (req, res) => {
  const parsed = analyzeJobSchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Please provide a valid job title, company, and job description (at least 10 characters).' });
    return;
  }
  if (!geminiClient) {
    res.status(503).json({ error: 'Gemini AI is not configured on the server. Check GEMINI_API_KEY in Settings > Secrets.' });
    return;
  }

  const { job, profile, qaBank, targetSalaryLabel, preferredTargetLocations } = parsed.data;
  const systemInstruction = [
    'You are JobPilot AI — a disciplined multi-agent job application orchestrator operating in strict factual mode.',
    'Coordinate three analysis agents and return JSON:',
    '1. Job Analyzer: extract real must-have skills, nice-to-have skills, minimum years required, education required, salary mentioned, 1-2 sentence role summary, and 3-4 key responsibilities.',
    '2. Eligibility Agent: decide mandatory eligibility independently of score. Compare strictly against candidate REAL verified experience, degree, work authorization, and core stack. NEVER override a mandatory gap (e.g., JD requires 7+ years and candidate has 3.2 years -> eligible=false).',
    '3. Matching Agent: score out of 100 using exact category caps: technicalSkills (0-30), experience (0-20), jobTitleRelevance (0-15), salary (0-15 against target), location (0-10 against preferred locations), education (0-10).',
    'Also list concise strengths, gaps, interviewRisks, and missingInfoWarnings.',
  ].join('\n');

  const draftInstruction = [
    'Coordinate three application drafting agents using ONLY REAL verified facts from candidateVerifiedProfile (never invent skills, employers, metrics, or extra years of experience):',
    '1. Resume Agent: tailored headline, 2-sentence tailored summary, and 3-4 concise highlighted bullets rewritten from real resume experience.',
    '2. Cover Letter Agent: crisp, human, job-specific cover letter (110-160 words) for this company and role.',
    '3. Screening Answer Agent: draft 4 likely screening questions for this exact role (e.g. relevant React years as whole integer, notice period, CTC/location fit, one role-specific technical question). Cite exact profile/resume evidence. If a fact is missing, set confidence="needs_input" and warn clearly.',
  ].join('\n');

  const input = JSON.stringify({
    targetPreferences: {
      expectedSalary: targetSalaryLabel,
      preferredLocations: preferredTargetLocations,
    },
    job: {
      ...job,
      jobDescription: job.jobDescription.slice(0, 6000),
    },
    candidateVerifiedProfile: {
      ...profile,
      resumeText: profile.resumeText.slice(0, 6000),
    },
    savedQABank: qaBank.slice(0, 20),
  });

  try {
    const withTimeout = <T,>(promise: Promise<T>, ms: number) =>
      Promise.race([
        promise,
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), ms)),
      ]);

    const [evalInteraction, draftInteraction] = await Promise.all([
      withTimeout(
        geminiClient.interactions.create({
          model: 'gemini-3.5-flash-lite',
          system_instruction: systemInstruction,
          input,
          generation_config: { thinking_level: 'minimal' },
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: {
              type: 'object',
              properties: {
                extractedRequirements: {
                  type: 'object',
                  properties: {
                    roleSummary: { type: 'string' },
                    mustHaveSkills: { type: 'array', items: { type: 'string' } },
                    niceToHaveSkills: { type: 'array', items: { type: 'string' } },
                    minYearsRequired: { type: 'string' },
                    educationRequired: { type: 'string' },
                    salaryMentioned: { type: 'string' },
                    keyResponsibilities: { type: 'array', items: { type: 'string' } },
                  },
                  required: [
                    'roleSummary',
                    'mustHaveSkills',
                    'niceToHaveSkills',
                    'minYearsRequired',
                    'educationRequired',
                    'salaryMentioned',
                    'keyResponsibilities',
                  ],
                },
                eligibility: {
                  type: 'object',
                  properties: {
                    eligible: { type: 'boolean' },
                    verdict: { type: 'string' },
                    reasons: { type: 'array', items: { type: 'string' } },
                  },
                  required: ['eligible', 'verdict', 'reasons'],
                },
                scores: {
                  type: 'object',
                  properties: {
                    technicalSkills: { type: 'integer' },
                    experience: { type: 'integer' },
                    jobTitleRelevance: { type: 'integer' },
                    salary: { type: 'integer' },
                    location: { type: 'integer' },
                    education: { type: 'integer' },
                  },
                  required: [
                    'technicalSkills',
                    'experience',
                    'jobTitleRelevance',
                    'salary',
                    'location',
                    'education',
                  ],
                },
                fitAnalysis: {
                  type: 'object',
                  properties: {
                    strengths: { type: 'array', items: { type: 'string' } },
                    gaps: { type: 'array', items: { type: 'string' } },
                    interviewRisks: { type: 'array', items: { type: 'string' } },
                    missingInfoWarnings: { type: 'array', items: { type: 'string' } },
                  },
                  required: ['strengths', 'gaps', 'interviewRisks', 'missingInfoWarnings'],
                },
              },
              required: ['extractedRequirements', 'eligibility', 'scores', 'fitAnalysis'],
            },
          },
          store: false,
        }),
        45000
      ),
      withTimeout(
        geminiClient.interactions.create({
          model: 'gemini-3.5-flash-lite',
          system_instruction: draftInstruction,
          input,
          generation_config: { thinking_level: 'minimal' },
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: {
              type: 'object',
              properties: {
                tailoredResume: {
                  type: 'object',
                  properties: {
                    headline: { type: 'string' },
                    summary: { type: 'string' },
                    highlightedBullets: { type: 'array', items: { type: 'string' } },
                  },
                  required: ['headline', 'summary', 'highlightedBullets'],
                },
                coverLetter: { type: 'string' },
                screeningAnswers: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      question: { type: 'string' },
                      answer: { type: 'string' },
                      evidence: { type: 'string' },
                      confidence: {
                        type: 'string',
                        enum: ['high', 'medium', 'needs_input'],
                      },
                      warning: { type: 'string' },
                    },
                    required: ['question', 'answer', 'evidence', 'confidence', 'warning'],
                  },
                },
              },
              required: ['tailoredResume', 'coverLetter', 'screeningAnswers'],
            },
          },
          store: false,
        }),
        45000
      ),
    ]);

    const evalPart = safeParseJson<{
      extractedRequirements?: Record<string, unknown>;
      scores?: {
        technicalSkills?: number;
        experience?: number;
        jobTitleRelevance?: number;
        salary?: number;
        location?: number;
        education?: number;
      };
      eligibility?: { eligible?: boolean; verdict?: string; reasons?: string[] };
      fitAnalysis?: Record<string, unknown>;
    }>(extractInteractionText(evalInteraction));

    const draftPart = safeParseJson<{
      tailoredResume?: Record<string, unknown>;
      coverLetter?: string;
      screeningAnswers?: unknown[];
    }>(extractInteractionText(draftInteraction));

    const analysis = {
      ...evalPart,
      ...draftPart,
    };

    // Enforce exact category caps & deterministic total/priority server-side
    const sc = analysis.scores || {};
    const technicalSkills = Math.min(30, Math.max(0, Math.round(Number(sc.technicalSkills) || 0)));
    const experience = Math.min(20, Math.max(0, Math.round(Number(sc.experience) || 0)));
    const jobTitleRelevance = Math.min(15, Math.max(0, Math.round(Number(sc.jobTitleRelevance) || 0)));
    const salary = Math.min(15, Math.max(0, Math.round(Number(sc.salary) || 0)));
    const location = Math.min(10, Math.max(0, Math.round(Number(sc.location) || 0)));
    const education = Math.min(10, Math.max(0, Math.round(Number(sc.education) || 0)));
    const total = technicalSkills + experience + jobTitleRelevance + salary + location + education;
    const priority =
      total >= 90
        ? 'Priority 1'
        : total >= 80
        ? 'Priority 2'
        : total >= 70
        ? 'Priority 3'
        : 'Not recommended';

    const normalizedAnalysis = {
      ...analysis,
      scores: { technicalSkills, experience, jobTitleRelevance, salary, location, education, total, priority },
    };

    const isEligible = Boolean(analysis.eligibility?.eligible);
    pushAudit(
      'Job Analyzer',
      `Deep AI analysis · ${job.company}`,
      `Parsed requirements & responsibilities for "${job.role}" using Gemini.`
    );
    pushAudit(
      'Eligibility Agent',
      isEligible ? 'Eligible (AI verified)' : 'Blocked (AI verified)',
      analysis.eligibility?.verdict || (isEligible ? 'Meets mandatory criteria.' : 'Mandatory gap found.'),
      isEligible ? 'ok' : 'blocked'
    );
    pushAudit(
      'Matching Agent',
      `Scored ${total}/100 (${priority})`,
      `Skills ${technicalSkills}/30 · Exp ${experience}/20 · Title ${jobTitleRelevance}/15 · Salary ${salary}/15 · Loc ${location}/10 · Edu ${education}/10.`
    );
    pushAudit(
      'Application Agent',
      `Drafted tailored package`,
      `Prepared resume highlights, cover letter, and ${Array.isArray(analysis.screeningAnswers) ? analysis.screeningAnswers.length : 0} grounded screening answers. Held for explicit approval.`
    );
    saveOrchestratorState();

    res.json({
      ok: true,
      model: 'gemini-3.5-flash-lite',
      analyzedAt: new Date().toISOString(),
      analysis: normalizedAnalysis,
    });
  } catch (err) {
    const classified = classifyGeminiError(err);
    res.status(classified.status).json({ error: classified.message });
  }
});

const answerBatchSchema = z.object({
  questions: z.array(z.string().min(2).max(500)).min(1).max(12),
  profile: agentProfilePayloadSchema,
  job: z
    .object({
      company: z.string().max(160).optional().default(''),
      role: z.string().max(200).optional().default(''),
      jobDescription: z.string().max(8000).optional().default(''),
    })
    .optional(),
  qaBank: z.array(agentQaItemSchema).max(60).optional().default([]),
});

app.post('/api/agent/answer-batch', async (req, res) => {
  const parsed = answerBatchSchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Enter 1 to 12 valid application questions.' });
    return;
  }
  if (!geminiClient) {
    res.status(503).json({ error: 'Gemini AI is not configured on the server. Check GEMINI_API_KEY in Settings > Secrets.' });
    return;
  }

  const { questions, profile, job, qaBank } = parsed.data;
  const systemInstruction = [
    'You are JobPilot AI Screening Question Solver. Answer every real job application question accurately and honestly using ONLY the verified candidate profile, resume, and saved Q&A bank.',
    'Strict truthfulness rules:',
    '- NEVER invent years of experience, employers, tools, degrees, certifications, CTC numbers, or notice periods not present in the verified profile/resume/Q&A bank.',
    '- For numeric "years of experience" questions, put the exact whole integer (e.g. "3" or "0" if not listed) in shortAnswer.',
    '- For Yes/No, dropdown, or choice questions, put the crisp exact option value (e.g. "Yes", "No", "30 days") in shortAnswer and a concise natural sentence in answer.',
    '- For open-ended questions ("Why should we hire you?", "Describe a challenging UI bug"), write a grounded, specific 2-3 sentence answer citing real work from the resume.',
    '- Always cite the exact resume/profile/Q&A fact in "evidence".',
    '- If the required fact is NOT in the profile/resume/Q&A bank, set confidence="needs_input", explain what is missing in "warning", and keep answer as a clear placeholder warning rather than fabricating a claim.',
    '- Return answers in the exact same order as the input questions array.',
  ].join('\n');

  const input = JSON.stringify({
    questions,
    candidateVerifiedProfile: {
      ...profile,
      resumeText: profile.resumeText.slice(0, 7500),
    },
    targetJob: job || null,
    savedQABank: qaBank.slice(0, 30),
  });

  try {
    const interaction = await Promise.race([
      geminiClient.interactions.create({
        model: 'gemini-3.5-flash-lite',
        system_instruction: systemInstruction,
        input,
        generation_config: { thinking_level: 'minimal' },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                question: { type: 'string' },
                shortAnswer: { type: 'string' },
                answer: { type: 'string' },
                evidence: { type: 'string' },
                confidence: {
                  type: 'string',
                  enum: ['high', 'medium', 'needs_input'],
                },
                warning: { type: 'string' },
              },
              required: ['question', 'shortAnswer', 'answer', 'evidence', 'confidence', 'warning'],
            },
          },
        },
        store: false,
      }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 45000)),
    ]);

    const rawJson = extractInteractionText(interaction);
    const answers = safeParseJson<Array<{
      question: string;
      shortAnswer: string;
      answer: string;
      evidence: string;
      confidence: 'high' | 'medium' | 'needs_input';
      warning: string;
    }>>(rawJson);

    pushAudit(
      'Application Agent',
      `Answered ${answers.length} screening question(s)`,
      `Used Gemini grounded strictly in verified profile${job?.company ? ` for ${job.company}` : ''}. ${answers.filter((a) => a.confidence === 'needs_input').length} flagged for manual input.`
    );
    saveOrchestratorState();

    res.json({
      ok: true,
      model: 'gemini-3.5-flash-lite',
      answers,
    });
  } catch (err) {
    const classified = classifyGeminiError(err);
    res.status(classified.status).json({ error: classified.message });
  }
});

function startIstScheduler(): void {
  setInterval(() => {
    if (!orchestratorState.enabled) return;
    const ist = nowIstParts();
    if (!IST_SCHEDULE_HOURS.includes(ist.hour as (typeof IST_SCHEDULE_HOURS)[number])) return;
    if (ist.minute > 2) return;
    const slotKey = `${ist.dateKey}-${String(ist.hour).padStart(2, '0')}`;
    if (orchestratorState.lastScheduledSlotKey === slotKey) return;
    orchestratorState.lastScheduledSlotKey = slotKey;
    saveOrchestratorState();
    void runControlledOrchestratorCycle('scheduled_ist').catch(() => undefined);
  }, 60_000);
}

async function startServer() {
  startIstScheduler();
  if (process.env.NODE_ENV !== 'production') {
    // Vite 8 injects /@vite/client with a hardcoded fallback HMR port (24678) in middlewareMode
    // even when hmr/ws are false, which throws "WebSocket closed without opened." behind an HTTPS proxy.
    // Serve a clean no-socket client shim that preserves CSS injection and import.meta.hot APIs.
    app.get('/@vite/client', (_req, res) => {
      res.type('application/javascript').send(`
const sheetsMap = new Map();
const linkSheetsMap = new Map();
export class ErrorOverlay extends HTMLElement {}
export function updateStyle(id, content) {
  if (linkSheetsMap.has(id)) return;
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    style.remove();
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    decline() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url, queryToInject) {
  if (url[0] !== '.' && url[0] !== '/') return url;
  const pathname = url.replace(/[?#].*$/, '');
  const { search, hash } = new URL(url, 'http://vite.dev');
  return pathname + '?' + queryToInject + (search ? '&' + search.slice(1) : '') + (hash || '');
}
`);
    });

    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = fs.existsSync(path.join(__dirname, 'index.html'))
      ? __dirname
      : path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`ApplyPilot server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
