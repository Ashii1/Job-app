import { useState } from 'react';
import {
  AlertTriangle,
  BookmarkPlus,
  Check,
  CheckCircle2,
  Copy,
  FileSearch,
  MessageSquareText,
  Save,
  ShieldAlert,
  Sparkles,
  XCircle,
} from 'lucide-react';
import { saveQAEntry, updateApplicationFieldsDraft } from '../lib/firestoreService';
import type { CandidateProfile, FilledField, JobApplication, ScreeningQA } from '../types';

interface AnalysisResult {
  extractedRequirements: {
    roleSummary: string;
    mustHaveSkills: string[];
    niceToHaveSkills: string[];
    minYearsRequired: string;
    educationRequired: string;
    salaryMentioned: string;
    keyResponsibilities: string[];
  };
  eligibility: {
    eligible: boolean;
    verdict: string;
    reasons: string[];
  };
  scores: {
    technicalSkills: number;
    experience: number;
    jobTitleRelevance: number;
    salary: number;
    location: number;
    education: number;
    total: number;
    priority: string;
  };
  fitAnalysis: {
    strengths: string[];
    gaps: string[];
    interviewRisks: string[];
    missingInfoWarnings: string[];
  };
  tailoredResume: {
    headline: string;
    summary: string;
    highlightedBullets: string[];
  };
  coverLetter: string;
  screeningAnswers: Array<{
    question: string;
    answer: string;
    evidence: string;
    confidence: 'high' | 'medium' | 'needs_input';
    warning: string;
  }>;
}

interface BatchAnswerItem {
  question: string;
  shortAnswer: string;
  answer: string;
  evidence: string;
  confidence: 'high' | 'medium' | 'needs_input';
  warning: string;
}

interface AIAgentStudioProps {
  userId: string;
  profile: CandidateProfile | null;
  qaBank: ScreeningQA[];
  applications: JobApplication[];
  onRefresh: () => Promise<void>;
  onAuditUpdated: () => Promise<void>;
  onOpenProfile: () => void;
}

function buildProfilePayload(profile: CandidateProfile | null) {
  return {
    fullName: profile?.fullName || '',
    email: profile?.email || '',
    phone: profile?.phone || '',
    currentLocation: profile?.currentLocation || '',
    preferredLocations: profile?.preferredLocations || '',
    totalExperienceYears: Number(profile?.totalExperienceYears ?? 0),
    currentCompany: profile?.currentCompany || '',
    currentTitle: profile?.currentTitle || '',
    currentCtc: profile?.currentCtc || '',
    expectedCtc: profile?.expectedCtc || '',
    noticePeriodDays: Number(profile?.noticePeriodDays ?? 0),
    highestDegree: profile?.highestDegree || '',
    university: profile?.university || '',
    graduationYear: profile?.graduationYear || '',
    skillsText: profile?.skillsText || '',
    resumeText: profile?.resumeText || '',
    workAuthorization: profile?.workAuthorization || '',
    willingToRelocate: profile?.willingToRelocate ?? true,
    requiresSponsorship: profile?.requiresSponsorship ?? false,
    linkedinUrl: profile?.linkedinUrl || '',
    githubUrl: profile?.githubUrl || '',
  };
}

function confidenceBadge(conf: 'high' | 'medium' | 'needs_input') {
  if (conf === 'high') return { label: 'High confidence', cls: 'bg-[#F0FDF4] text-[#15803D]' };
  if (conf === 'medium') return { label: 'Medium', cls: 'bg-[#EFF6FF] text-[#1D4ED8]' };
  return { label: 'Needs your input', cls: 'bg-[#FFFBEB] text-[#B45309]' };
}

export function AIAgentStudio({
  userId,
  profile,
  qaBank,
  applications,
  onRefresh,
  onAuditUpdated,
  onOpenProfile,
}: AIAgentStudioProps) {
  const [mode, setMode] = useState<'analyze' | 'qa'>('analyze');

  // Job Analyzer state
  const [selectedAppId, setSelectedAppId] = useState<string>('custom');
  const [company, setCompany] = useState('');
  const [role, setRole] = useState('');
  const [location, setLocation] = useState('');
  const [salaryRange, setSalaryRange] = useState('');
  const [jobDescription, setJobDescription] = useState('');
  const [analyzing, setAnalyzing] = useState(false);
  const [analyzeError, setAnalyzeError] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<AnalysisResult | null>(null);
  const [editableCoverLetter, setEditableCoverLetter] = useState('');
  const [savingDraft, setSavingDraft] = useState(false);
  const [draftSavedMsg, setDraftSavedMsg] = useState<string | null>(null);

  // Q&A Solver state
  const [qaAppId, setQaAppId] = useState<string>('none');
  const [questionsText, setQuestionsText] = useState('');
  const [answering, setAnswering] = useState(false);
  const [qaError, setQaError] = useState<string | null>(null);
  const [qaAnswers, setQaAnswers] = useState<BatchAnswerItem[]>([]);
  const [savedQaKeys, setSavedQaKeys] = useState<Record<string, boolean>>({});
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const handleSelectAppForAnalysis = (appId: string) => {
    setSelectedAppId(appId);
    setAnalysis(null);
    setAnalyzeError(null);
    setDraftSavedMsg(null);
    if (appId === 'custom') return;
    const found = applications.find((a) => a.id === appId);
    if (found) {
      setCompany(found.company || '');
      setRole(found.role || '');
      setLocation(found.location || '');
      setSalaryRange(found.salaryRange || '');
      setJobDescription(found.jobDescription || '');
    }
  };

  const handleCopy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
    } catch {
      // ignore clipboard errors in restricted frames
    }
  };

  const handleAnalyzeJob = async () => {
    if (!company.trim() || !role.trim() || jobDescription.trim().length < 15) {
      setAnalyzeError('Enter a company name, role title, and job description (at least 15 characters).');
      return;
    }
    setAnalyzing(true);
    setAnalyzeError(null);
    setDraftSavedMsg(null);
    try {
      const selectedApp = applications.find((a) => a.id === selectedAppId);
      const res = await fetch('/api/agent/analyze-job', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          job: {
            company: company.trim(),
            role: role.trim(),
            location: location.trim(),
            salaryRange: salaryRange.trim(),
            platform: selectedApp?.platform || 'company',
            jobUrl: selectedApp?.jobUrl || '',
            jobDescription: jobDescription.trim(),
          },
          profile: buildProfilePayload(profile),
          qaBank: qaBank.slice(0, 25).map((q) => ({
            question: q.question,
            keywords: q.keywords || '',
            answer: q.answer,
          })),
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        analysis?: AnalysisResult;
        error?: string;
      };
      if (!res.ok || !data.analysis) {
        throw new Error(data.error || 'Gemini analysis failed.');
      }
      setAnalysis(data.analysis);
      setEditableCoverLetter(data.analysis.coverLetter || '');
      void onAuditUpdated();
    } catch (err) {
      setAnalyzeError(err instanceof Error ? err.message : 'Could not analyze job right now.');
    } finally {
      setAnalyzing(false);
    }
  };

  const handleApplyDraftToApplication = async () => {
    const app = applications.find((a) => a.id === selectedAppId);
    if (!app || !analysis) return;
    setSavingDraft(true);
    setDraftSavedMsg(null);
    setAnalyzeError(null);
    try {
      const existing = [...(app.filledFields || [])];
      const existingKeys = new Set(existing.map((f) => f.label.toLowerCase().trim()));
      const additions: FilledField[] = analysis.screeningAnswers
        .filter((item) => item.confidence !== 'needs_input' && !existingKeys.has(item.question.toLowerCase().trim()))
        .map((item, idx) => ({
          key: `ai_q_${idx}_${Date.now().toString(36).slice(-4)}`,
          label: item.question.slice(0, 140),
          value: item.answer.slice(0, 1000),
          source: 'Gemini AI (Verified Profile)',
          required: false,
          fieldType: 'textarea',
        }));
      await updateApplicationFieldsDraft(
        userId,
        app.id,
        [...existing, ...additions],
        editableCoverLetter,
        'pending_approval'
      );
      await onRefresh();
      setDraftSavedMsg(
        `Saved tailored cover letter and ${additions.length} verified answer(s) to ${app.company}. Approval hash updated — review & re-approve before applying.`
      );
    } catch (err) {
      setAnalyzeError(err instanceof Error ? err.message : 'Failed to save draft to application.');
    } finally {
      setSavingDraft(false);
    }
  };

  const handleAnswerQuestions = async () => {
    const parsedQuestions = questionsText
      .split('\n')
      .map((line) => line.replace(/^\s*(?:\d+[\.\)]\s*|[-•*]\s*)/, '').trim())
      .filter((line) => line.length >= 3)
      .slice(0, 12);

    if (parsedQuestions.length === 0) {
      setQaError('Paste at least one screening question (one per line).');
      return;
    }

    setAnswering(true);
    setQaError(null);
    try {
      const contextApp = applications.find((a) => a.id === qaAppId);
      const res = await fetch('/api/agent/answer-batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          questions: parsedQuestions,
          profile: buildProfilePayload(profile),
          job: contextApp
            ? {
                company: contextApp.company,
                role: contextApp.role,
                jobDescription: contextApp.jobDescription || '',
              }
            : undefined,
          qaBank: qaBank.slice(0, 30).map((q) => ({
            question: q.question,
            keywords: q.keywords || '',
            answer: q.answer,
          })),
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        answers?: BatchAnswerItem[];
        error?: string;
      };
      if (!res.ok || !Array.isArray(data.answers)) {
        throw new Error(data.error || 'Could not generate answers.');
      }
      setQaAnswers(data.answers);
      setSavedQaKeys({});
      void onAuditUpdated();
    } catch (err) {
      setQaError(err instanceof Error ? err.message : 'Could not answer questions right now.');
    } finally {
      setAnswering(false);
    }
  };

  const handleSaveToQABank = async (item: BatchAnswerItem, idx: number) => {
    const key = `${idx}_${item.question}`;
    try {
      const keywords = item.question
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 4)
        .slice(0, 5)
        .join(', ');
      await saveQAEntry(userId, {
        question: item.question,
        keywords,
        answer: item.shortAnswer && item.shortAnswer.length <= 24 && item.answer.length > 80 ? item.shortAnswer : item.answer,
        platformScope: 'all',
      });
      setSavedQaKeys((prev) => ({ ...prev, [key]: true }));
      await onRefresh();
    } catch (err) {
      setQaError(err instanceof Error ? err.message : 'Could not save to Q&A Bank.');
    }
  };

  const resumeMissing = !profile?.resumeText?.trim();

  return (
    <section className="bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
      {/* Studio Header + Mode Tabs */}
      <div className="p-5 border-b border-[#E2E8F0] space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="inline-flex items-center gap-1.5">
              <Sparkles className="w-4 h-4 text-[#1D4ED8]" />
              <h3 className="text-sm font-semibold text-[#0F172A]">
                Real AI Agent Studio (Gemini-Powered)
              </h3>
            </div>
            <p className="text-xs text-[#64748B] mt-0.5">
              Reads the full job description and your real resume ({profile?.totalExperienceYears ?? 0}{' '}
              yrs verified) to analyze fit, draft tailored applications, and answer screening
              questions with cited evidence — never fabricating facts.
            </p>
          </div>
          {resumeMissing && (
            <button
              type="button"
              onClick={onOpenProfile}
              className="text-xs font-medium text-[#B45309] underline"
            >
              Add resume text for deeper answers
            </button>
          )}
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setMode('analyze')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium border transition-colors ${
              mode === 'analyze'
                ? 'bg-[#EFF6FF] border-[#93C5FD] text-[#1D4ED8]'
                : 'bg-white border-[#E2E8F0] text-[#475569] hover:bg-[#F8FAFC]'
            }`}
          >
            <FileSearch className="w-3.5 h-3.5" />
            Analyze Job & Draft Package
          </button>
          <button
            type="button"
            onClick={() => setMode('qa')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium border transition-colors ${
              mode === 'qa'
                ? 'bg-[#EFF6FF] border-[#93C5FD] text-[#1D4ED8]'
                : 'bg-white border-[#E2E8F0] text-[#475569] hover:bg-[#F8FAFC]'
            }`}
          >
            <MessageSquareText className="w-3.5 h-3.5" />
            Answer Screening Questions
          </button>
        </div>
      </div>

      {/* Mode 1: Deep AI Job Analyzer */}
      {mode === 'analyze' && (
        <div className="p-5 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1 sm:col-span-2">
              <span className="text-xs font-medium text-[#334155]">
                Choose a saved job or paste any new posting
              </span>
              <select
                value={selectedAppId}
                onChange={(e) => handleSelectAppForAnalysis(e.target.value)}
                className="w-full px-3 py-2 rounded-md border border-[#CBD5E1] text-xs bg-white text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#93C5FD]"
              >
                <option value="custom">Custom / Paste any job description</option>
                {applications.map((app) => (
                  <option key={app.id} value={app.id}>
                    {app.role} — {app.company} ({app.platform.toUpperCase()})
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-[#334155]">Company</span>
              <input
                type="text"
                value={company}
                onChange={(e) => setCompany(e.target.value)}
                placeholder="e.g. Razorpay, Freshworks, Stripe"
                className="w-full px-3 py-2 rounded-md border border-[#CBD5E1] text-xs text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#93C5FD]"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-[#334155]">Role Title</span>
              <input
                type="text"
                value={role}
                onChange={(e) => setRole(e.target.value)}
                placeholder="e.g. React.js Frontend Engineer"
                className="w-full px-3 py-2 rounded-md border border-[#CBD5E1] text-xs text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#93C5FD]"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-[#334155]">Location (optional)</span>
              <input
                type="text"
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                placeholder="Chennai / Bengaluru / Remote"
                className="w-full px-3 py-2 rounded-md border border-[#CBD5E1] text-xs text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#93C5FD]"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-[#334155]">Salary (optional)</span>
              <input
                type="text"
                value={salaryRange}
                onChange={(e) => setSalaryRange(e.target.value)}
                placeholder="e.g. ₹8–10 LPA"
                className="w-full px-3 py-2 rounded-md border border-[#CBD5E1] text-xs text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#93C5FD]"
              />
            </label>

            <label className="block space-y-1 sm:col-span-2">
              <span className="text-xs font-medium text-[#334155]">
                Full Job Description
              </span>
              <textarea
                rows={5}
                value={jobDescription}
                onChange={(e) => setJobDescription(e.target.value)}
                placeholder="Paste the complete job description from LinkedIn, Naukri, Indeed, or the company careers page..."
                className="w-full px-3 py-2 rounded-md border border-[#CBD5E1] text-xs text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#93C5FD]"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={handleAnalyzeJob}
              disabled={analyzing}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#1D4ED8] text-white text-xs font-medium hover:bg-[#1E40AF] disabled:opacity-60 transition-colors"
            >
              <Sparkles className="w-3.5 h-3.5" />
              {analyzing ? 'Analyzing with 6 AI agents...' : 'Analyze Job with AI Agent'}
            </button>
            <span className="text-[11px] text-[#64748B]">
              Runs Job Analyzer → Eligibility → Matching → Resume → Cover Letter → Screening Q&A
            </span>
          </div>

          {analyzeError && (
            <div className="px-3.5 py-2.5 rounded-md bg-[#FEF2F2] border border-[#FECACA] text-xs text-[#B91C1C]">
              {analyzeError}
            </div>
          )}

          {draftSavedMsg && (
            <div className="px-3.5 py-2.5 rounded-md bg-[#F0FDF4] border border-[#BBF7D0] text-xs text-[#15803D]">
              {draftSavedMsg}
            </div>
          )}

          {analysis && (
            <div className="space-y-4 pt-4 border-t border-[#E2E8F0]">
              {/* Score & Separate Eligibility Header */}
              <div className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0]">
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xl font-semibold font-mono tabular-nums text-[#0F172A]">
                      {analysis.scores.total}/100
                    </span>
                    <span className="text-xs font-medium text-[#1D4ED8]">
                      {analysis.scores.priority}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium ${
                        analysis.eligibility.eligible
                          ? 'bg-[#F0FDF4] text-[#15803D]'
                          : 'bg-[#FEF2F2] text-[#B91C1C]'
                      }`}
                    >
                      {analysis.eligibility.eligible ? (
                        <CheckCircle2 className="w-3.5 h-3.5" />
                      ) : (
                        <XCircle className="w-3.5 h-3.5" />
                      )}
                      {analysis.eligibility.eligible ? 'ELIGIBLE' : 'NOT ELIGIBLE'}
                    </span>
                  </div>
                  <p className="text-xs text-[#475569]">{analysis.eligibility.verdict}</p>
                </div>

                {selectedAppId !== 'custom' && (
                  <button
                    type="button"
                    onClick={handleApplyDraftToApplication}
                    disabled={savingDraft}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#0F172A] text-white text-xs font-medium hover:bg-[#1E293B] disabled:opacity-60"
                  >
                    <Save className="w-3.5 h-3.5" />
                    {savingDraft ? 'Saving...' : 'Apply AI Draft to Application'}
                  </button>
                )}
              </div>

              {/* 6-Category Score Bars */}
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
                {[
                  { label: 'Skills', val: analysis.scores.technicalSkills, max: 30 },
                  { label: 'Experience', val: analysis.scores.experience, max: 20 },
                  { label: 'Title Fit', val: analysis.scores.jobTitleRelevance, max: 15 },
                  { label: 'Salary', val: analysis.scores.salary, max: 15 },
                  { label: 'Location', val: analysis.scores.location, max: 10 },
                  { label: 'Education', val: analysis.scores.education, max: 10 },
                ].map((b) => {
                  const pct = Math.min(100, Math.round((b.val / b.max) * 100));
                  return (
                    <div key={b.label} className="space-y-1">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-[#64748B]">{b.label}</span>
                        <span className="font-mono font-medium text-[#0F172A]">
                          {b.val}/{b.max}
                        </span>
                      </div>
                      <div className="h-1.5 rounded-full bg-[#F1F5F9] overflow-hidden">
                        <div
                          className={`h-full rounded-full ${
                            pct >= 80 ? 'bg-[#15803D]' : pct >= 55 ? 'bg-[#1D4ED8]' : 'bg-[#B45309]'
                          }`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Eligibility Block Reasons */}
              {!analysis.eligibility.eligible && analysis.eligibility.reasons.length > 0 && (
                <div className="p-3 rounded-md bg-[#FEF2F2] border border-[#FECACA] text-xs text-[#B91C1C] space-y-1">
                  {analysis.eligibility.reasons.map((r) => (
                    <div key={r} className="flex items-start gap-1.5">
                      <ShieldAlert className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>{r}</span>
                    </div>
                  ))}
                </div>
              )}

              {/* Extracted Requirements & Fit */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
                <div className="p-4 rounded-md border border-[#E2E8F0] space-y-2">
                  <h4 className="font-semibold text-[#0F172A]">Job Analyzer Summary</h4>
                  <p className="text-[#475569]">{analysis.extractedRequirements.roleSummary}</p>
                  <div className="text-[#475569] space-y-1 pt-1">
                    <div>
                      <span className="font-medium text-[#0F172A]">Experience asked:</span>{' '}
                      {analysis.extractedRequirements.minYearsRequired || 'Not specified'}
                    </div>
                    <div>
                      <span className="font-medium text-[#0F172A]">Education asked:</span>{' '}
                      {analysis.extractedRequirements.educationRequired || 'Not specified'}
                    </div>
                    <div>
                      <span className="font-medium text-[#0F172A]">Salary disclosed:</span>{' '}
                      {analysis.extractedRequirements.salaryMentioned || 'Not disclosed'}
                    </div>
                    <div>
                      <span className="font-medium text-[#0F172A]">Must-have skills:</span>{' '}
                      {analysis.extractedRequirements.mustHaveSkills.join(', ') || 'None listed'}
                    </div>
                    {analysis.extractedRequirements.niceToHaveSkills.length > 0 && (
                      <div>
                        <span className="font-medium text-[#0F172A]">Nice to have:</span>{' '}
                        {analysis.extractedRequirements.niceToHaveSkills.join(', ')}
                      </div>
                    )}
                  </div>
                </div>

                <div className="p-4 rounded-md border border-[#E2E8F0] space-y-2">
                  <h4 className="font-semibold text-[#0F172A]">Fit, Gaps & Risks</h4>
                  {analysis.fitAnalysis.strengths.length > 0 && (
                    <div>
                      <span className="font-medium text-[#15803D]">Strengths:</span>
                      <ul className="list-disc list-inside text-[#475569] mt-0.5 space-y-0.5">
                        {analysis.fitAnalysis.strengths.map((s) => (
                          <li key={s}>{s}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {analysis.fitAnalysis.gaps.length > 0 && (
                    <div>
                      <span className="font-medium text-[#B45309]">Gaps:</span>
                      <ul className="list-disc list-inside text-[#475569] mt-0.5 space-y-0.5">
                        {analysis.fitAnalysis.gaps.map((g) => (
                          <li key={g}>{g}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {analysis.fitAnalysis.missingInfoWarnings.length > 0 && (
                    <div className="flex items-start gap-1.5 text-[#B45309] bg-[#FFFBEB] border border-[#FDE68A] rounded p-2">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>{analysis.fitAnalysis.missingInfoWarnings.join(' · ')}</span>
                    </div>
                  )}
                </div>
              </div>

              {/* Tailored Resume Highlights */}
              <div className="p-4 rounded-md border border-[#E2E8F0] space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="font-semibold text-[#0F172A]">
                    Resume Agent (Grounded in Your Real Experience)
                  </h4>
                  <button
                    type="button"
                    onClick={() =>
                      void handleCopy(
                        'resume_hl',
                        `${analysis.tailoredResume.headline}\n\n${analysis.tailoredResume.summary}\n\n${analysis.tailoredResume.highlightedBullets.map((b) => `- ${b}`).join('\n')}`
                      )
                    }
                    className="inline-flex items-center gap-1 text-[#1D4ED8] font-medium"
                  >
                    {copiedKey === 'resume_hl' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedKey === 'resume_hl' ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <p className="font-medium text-[#0F172A]">{analysis.tailoredResume.headline}</p>
                <p className="text-[#475569]">{analysis.tailoredResume.summary}</p>
                <ul className="list-disc list-inside text-[#334155] space-y-1">
                  {analysis.tailoredResume.highlightedBullets.map((b) => (
                    <li key={b}>{b}</li>
                  ))}
                </ul>
              </div>

              {/* Tailored Cover Letter */}
              <div className="p-4 rounded-md border border-[#E2E8F0] space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="font-semibold text-[#0F172A]">Cover Letter Agent (Editable)</h4>
                  <button
                    type="button"
                    onClick={() => void handleCopy('cover_letter', editableCoverLetter)}
                    className="inline-flex items-center gap-1 text-[#1D4ED8] font-medium"
                  >
                    {copiedKey === 'cover_letter' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedKey === 'cover_letter' ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <textarea
                  rows={6}
                  value={editableCoverLetter}
                  onChange={(e) => setEditableCoverLetter(e.target.value)}
                  className="w-full px-3 py-2 rounded-md border border-[#CBD5E1] text-xs text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#93C5FD]"
                />
              </div>

              {/* Generated Screening Q&A */}
              <div className="space-y-2">
                <h4 className="text-xs font-semibold text-[#0F172A]">
                  Screening Answer Agent ({analysis.screeningAnswers.length} pre-answered questions)
                </h4>
                <div className="divide-y divide-[#E2E8F0] border border-[#E2E8F0] rounded-md">
                  {analysis.screeningAnswers.map((item, idx) => {
                    const badge = confidenceBadge(item.confidence);
                    const cKey = `ana_q_${idx}`;
                    return (
                      <div key={cKey} className="p-3 space-y-1.5 text-xs">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <span className="font-medium text-[#0F172A]">{item.question}</span>
                          <div className="flex items-center gap-2 shrink-0">
                            <span className={`px-2 py-0.5 rounded text-[11px] font-medium ${badge.cls}`}>
                              {badge.label}
                            </span>
                            <button
                              type="button"
                              onClick={() => void handleCopy(cKey, item.answer)}
                              className="text-[#1D4ED8] hover:underline font-medium"
                            >
                              {copiedKey === cKey ? 'Copied' : 'Copy'}
                            </button>
                          </div>
                        </div>
                        <p className="text-[#334155]">{item.answer}</p>
                        <p className="text-[11px] text-[#64748B]">
                          Evidence: {item.evidence}
                        </p>
                        {item.warning && (
                          <p className="text-[11px] text-[#B45309] font-medium">
                            Verify: {item.warning}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Mode 2: Real AI Screening Question Solver */}
      {mode === 'qa' && (
        <div className="p-5 space-y-4">
          <div className="grid grid-cols-1 gap-3">
            <label className="block space-y-1">
              <span className="text-xs font-medium text-[#334155]">
                Optional job context (helps tailor open-ended answers)
              </span>
              <select
                value={qaAppId}
                onChange={(e) => setQaAppId(e.target.value)}
                className="w-full px-3 py-2 rounded-md border border-[#CBD5E1] text-xs bg-white text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#93C5FD]"
              >
                <option value="none">General — answer from my verified resume & profile</option>
                {applications.map((app) => (
                  <option key={app.id} value={app.id}>
                    {app.role} — {app.company}
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-[#334155]">
                Paste screening questions (1 to 12 questions, one per line)
              </span>
              <textarea
                rows={5}
                value={questionsText}
                onChange={(e) => setQuestionsText(e.target.value)}
                placeholder={'How many years of experience do you have with React.js and TypeScript?\nDescribe a challenging UI performance problem you solved.\nWhat is your current CTC, expected CTC, and notice period?\nDo you have experience with Kubernetes in production?'}
                className="w-full px-3 py-2 rounded-md border border-[#CBD5E1] text-xs text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#93C5FD]"
              />
            </label>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleAnswerQuestions}
                disabled={answering}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#1D4ED8] text-white text-xs font-medium hover:bg-[#1E40AF] disabled:opacity-60 transition-colors"
              >
                <MessageSquareText className="w-3.5 h-3.5" />
                {answering ? 'Answering with Gemini...' : 'Answer Questions with AI'}
              </button>
              <button
                type="button"
                onClick={() =>
                  setQuestionsText(
                    [
                      'How many years of React.js and Next.js experience do you have?',
                      'Describe a challenging frontend or UI engineering project you led.',
                      'What is your notice period and are you comfortable relocating to Bengaluru or Chennai?',
                      'Do you have production experience with Java Spring Boot?',
                    ].join('\n')
                  )
                }
                className="px-3 py-2 rounded-md border border-[#E2E8F0] text-xs text-[#475569] hover:bg-[#F8FAFC]"
              >
                Load sample questions
              </button>
            </div>
          </div>

          {qaError && (
            <div className="px-3.5 py-2.5 rounded-md bg-[#FEF2F2] border border-[#FECACA] text-xs text-[#B91C1C]">
              {qaError}
            </div>
          )}

          {qaAnswers.length > 0 && (
            <div className="space-y-2.5 pt-3 border-t border-[#E2E8F0]">
              {qaAnswers.map((item, idx) => {
                const badge = confidenceBadge(item.confidence);
                const cKey = `batch_q_${idx}`;
                const saveKey = `${idx}_${item.question}`;
                const isSaved = Boolean(savedQaKeys[saveKey]);
                return (
                  <article
                    key={saveKey}
                    className="p-3.5 rounded-md border border-[#E2E8F0] space-y-2 text-xs"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <h4 className="font-semibold text-[#0F172A]">{item.question}</h4>
                      <span className={`px-2 py-0.5 rounded text-[11px] font-medium shrink-0 ${badge.cls}`}>
                        {badge.label}
                      </span>
                    </div>

                    {item.shortAnswer && (
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[#64748B]">Short form value:</span>
                        <span className="px-2 py-0.5 rounded bg-[#F1F5F9] font-mono font-medium text-[#0F172A]">
                          {item.shortAnswer}
                        </span>
                      </div>
                    )}

                    <p className="text-[#334155] leading-relaxed">{item.answer}</p>

                    <div className="text-[11px] text-[#64748B]">
                      Evidence: {item.evidence}
                    </div>

                    {item.warning && (
                      <div className="flex items-start gap-1.5 text-[11px] text-[#B45309] bg-[#FFFBEB] border border-[#FDE68A] rounded p-2">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                        <span>{item.warning}</span>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => void handleCopy(cKey, item.answer)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#E2E8F0] text-[#334155] hover:bg-[#F8FAFC]"
                      >
                        {copiedKey === cKey ? <Check className="w-3 h-3 text-[#15803D]" /> : <Copy className="w-3 h-3" />}
                        {copiedKey === cKey ? 'Copied' : 'Copy answer'}
                      </button>

                      {item.confidence !== 'needs_input' && (
                        <button
                          type="button"
                          onClick={() => void handleSaveToQABank(item, idx)}
                          disabled={isSaved}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#CBD5E1] text-[#1D4ED8] hover:bg-[#EFF6FF] disabled:text-[#15803D] disabled:border-[#BBF7D0]"
                        >
                          {isSaved ? <CheckCircle2 className="w-3 h-3" /> : <BookmarkPlus className="w-3 h-3" />}
                          {isSaved ? 'Saved to Q&A Bank' : 'Save to Q&A Bank'}
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
