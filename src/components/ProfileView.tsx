import { useEffect, useState } from 'react';
import { Check, ExternalLink, FileText, Plus, Trash2 } from 'lucide-react';
import { deleteQAEntry, saveProfile, saveQAEntry } from '../lib/firestoreService';
import {
  ATTACHED_RESUME_FILENAME,
  ATTACHED_RESUME_PUBLIC_URL,
  buildResumeProfileFields,
} from '../lib/sampleData';
import type { CandidateProfile, CurrencyCode, PlatformScope, ScreeningQA } from '../types';

interface ProfileViewProps {
  userId: string;
  initialProfile: CandidateProfile | null;
  defaultEmail: string;
  defaultName: string;
  qaBank: ScreeningQA[];
  onProfileSaved: (profile: CandidateProfile) => void;
  onQAChanged: () => Promise<void>;
}

export function ProfileView({
  userId,
  initialProfile,
  defaultEmail,
  defaultName,
  qaBank,
  onProfileSaved,
  onQAChanged,
}: ProfileViewProps) {
  const [form, setForm] = useState({
    fullName: initialProfile?.fullName ?? defaultName,
    email: initialProfile?.email ?? defaultEmail,
    phone: initialProfile?.phone ?? '',
    currentLocation: initialProfile?.currentLocation ?? 'Bengaluru, India',
    preferredLocations: initialProfile?.preferredLocations ?? 'Bengaluru, Hyderabad, Remote',
    willingToRelocate: initialProfile?.willingToRelocate ?? true,
    headline: initialProfile?.headline ?? 'Full Stack Software Engineer',
    summary: initialProfile?.summary ?? '',
    totalExperienceYears: initialProfile?.totalExperienceYears ?? 3,
    currentCompany: initialProfile?.currentCompany ?? '',
    currentTitle: initialProfile?.currentTitle ?? '',
    currentCtc: initialProfile?.currentCtc ?? '',
    expectedCtc: initialProfile?.expectedCtc ?? '',
    noticePeriodDays: initialProfile?.noticePeriodDays ?? 30,
    currency: (initialProfile?.currency ?? 'INR') as CurrencyCode,
    workAuthorization: initialProfile?.workAuthorization ?? 'Authorized to work in India',
    requiresSponsorship: initialProfile?.requiresSponsorship ?? false,
    highestDegree: initialProfile?.highestDegree ?? '',
    university: initialProfile?.university ?? '',
    graduationYear: initialProfile?.graduationYear ?? '',
    linkedinUrl: initialProfile?.linkedinUrl ?? '',
    naukriUrl: initialProfile?.naukriUrl ?? '',
    indeedUrl: initialProfile?.indeedUrl ?? '',
    githubUrl: initialProfile?.githubUrl ?? '',
    portfolioUrl: initialProfile?.portfolioUrl ?? '',
    resumeFileName: initialProfile?.resumeFileName ?? 'resume.pdf',
    resumeUrl: initialProfile?.resumeUrl ?? '',
    resumeText: initialProfile?.resumeText ?? '',
    skillsText: initialProfile?.skillsText ?? '',
    defaultCoverLetter: initialProfile?.defaultCoverLetter ?? '',
    autoPauseBeforeSubmit: initialProfile?.autoPauseBeforeSubmit ?? true,
  });

  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [error, setError] = useState('');

  const [qaQuestion, setQaQuestion] = useState('');
  const [qaKeywords, setQaKeywords] = useState('');
  const [qaAnswer, setQaAnswer] = useState('');
  const [qaScope, setQaScope] = useState<PlatformScope>('all');
  const [qaBusy, setQaBusy] = useState(false);

  useEffect(() => {
    if (initialProfile) {
      setForm({
        fullName: initialProfile.fullName,
        email: initialProfile.email,
        phone: initialProfile.phone || '',
        currentLocation: initialProfile.currentLocation || '',
        preferredLocations: initialProfile.preferredLocations || '',
        willingToRelocate: initialProfile.willingToRelocate,
        headline: initialProfile.headline || '',
        summary: initialProfile.summary || '',
        totalExperienceYears: initialProfile.totalExperienceYears ?? 0,
        currentCompany: initialProfile.currentCompany || '',
        currentTitle: initialProfile.currentTitle || '',
        currentCtc: initialProfile.currentCtc || '',
        expectedCtc: initialProfile.expectedCtc || '',
        noticePeriodDays: initialProfile.noticePeriodDays ?? 30,
        currency: initialProfile.currency,
        workAuthorization: initialProfile.workAuthorization || '',
        requiresSponsorship: initialProfile.requiresSponsorship,
        highestDegree: initialProfile.highestDegree || '',
        university: initialProfile.university || '',
        graduationYear: initialProfile.graduationYear || '',
        linkedinUrl: initialProfile.linkedinUrl || '',
        naukriUrl: initialProfile.naukriUrl || '',
        indeedUrl: initialProfile.indeedUrl || '',
        githubUrl: initialProfile.githubUrl || '',
        portfolioUrl: initialProfile.portfolioUrl || '',
        resumeFileName: initialProfile.resumeFileName || 'resume.pdf',
        resumeUrl: initialProfile.resumeUrl || '',
        resumeText: initialProfile.resumeText || '',
        skillsText: initialProfile.skillsText || '',
        defaultCoverLetter: initialProfile.defaultCoverLetter || '',
        autoPauseBeforeSubmit: initialProfile.autoPauseBeforeSubmit ?? true,
      });
    }
  }, [initialProfile]);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSavedNotice(false);
    if (!form.fullName.trim() || !form.email.trim()) {
      setError('Full name and email are required.');
      return;
    }
    setSaving(true);
    try {
      await saveProfile(userId, form, Boolean(initialProfile));
      onProfileSaved({ ownerId: userId, ...form });
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 3000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save profile.');
    } finally {
      setSaving(false);
    }
  };

  const handleAddQA = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!qaQuestion.trim() || !qaAnswer.trim()) return;
    setQaBusy(true);
    try {
      await saveQAEntry(userId, {
        question: qaQuestion,
        keywords: qaKeywords,
        answer: qaAnswer,
        platformScope: qaScope,
      });
      setQaQuestion('');
      setQaKeywords('');
      setQaAnswer('');
      setQaScope('all');
      await onQAChanged();
    } finally {
      setQaBusy(false);
    }
  };

  const handleDeleteQA = async (id: string) => {
    setQaBusy(true);
    try {
      await deleteQAEntry(userId, id);
      await onQAChanged();
    } finally {
      setQaBusy(false);
    }
  };

  const inputCls =
    'w-full px-3 py-2 text-sm bg-white border border-[#CBD5E1] rounded-md text-[#0F172A] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#1D4ED8] focus:ring-1 focus:ring-[#1D4ED8]/20';
  const labelCls = 'block text-xs font-medium text-[#334155] mb-1.5';

  const handleApplyResumeDefaults = () => {
    const r = buildResumeProfileFields(userId, defaultEmail);
    setForm((prev) => ({
      ...prev,
      fullName: r.fullName,
      email: r.email,
      phone: r.phone,
      currentLocation: r.currentLocation,
      preferredLocations: r.preferredLocations,
      willingToRelocate: r.willingToRelocate,
      headline: r.headline,
      summary: r.summary,
      totalExperienceYears: r.totalExperienceYears,
      currentCompany: r.currentCompany,
      currentTitle: r.currentTitle,
      workAuthorization: r.workAuthorization,
      requiresSponsorship: r.requiresSponsorship,
      highestDegree: r.highestDegree,
      university: r.university,
      graduationYear: r.graduationYear,
      resumeFileName: r.resumeFileName,
      resumeText: r.resumeText,
      skillsText: r.skillsText,
      defaultCoverLetter: r.defaultCoverLetter,
    }));
    setSavedNotice(false);
    setError('');
  };

  return (
    <div className="space-y-8 max-w-5xl">
      {/* Attached Resume PDF */}
      <div className="bg-white border border-[#E2E8F0] rounded-lg px-6 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="flex items-start gap-3 min-w-0">
          <FileText className="w-5 h-5 text-[#1D4ED8] shrink-0 mt-0.5" />
          <div className="min-w-0">
            <p className="text-sm font-semibold text-[#0F172A] truncate">
              {ATTACHED_RESUME_FILENAME}
            </p>
            <p className="text-xs text-[#64748B] mt-0.5">
              Mohamed Ashiq A · Lead UI Engineer · React.js, Next.js, TypeScript · 3+ yrs · Chennai
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <a
            href={ATTACHED_RESUME_PUBLIC_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-white border border-[#CBD5E1] text-[#0F172A] rounded-md hover:bg-[#F8FAFC] whitespace-nowrap"
          >
            View PDF
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
          <button
            type="button"
            onClick={handleApplyResumeDefaults}
            className="px-3.5 py-2 text-xs font-medium bg-[#0F172A] text-white rounded-md hover:bg-[#1E293B] whitespace-nowrap"
          >
            Sync resume to form
          </button>
        </div>
      </div>

      <form onSubmit={handleSaveProfile} className="bg-white border border-[#E2E8F0] rounded-lg divide-y divide-[#E2E8F0]">
        <div className="p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-[#0F172A]">Master Candidate Profile</h2>
            <p className="text-xs text-[#64748B] mt-1">
              Every job form across Naukri, LinkedIn Easy Apply, Indeed Easy Apply, and company sites auto-fills from these fields.
            </p>
          </div>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center justify-center gap-2 px-5 py-2 text-sm font-medium bg-[#1D4ED8] text-white rounded-md hover:bg-[#1E40AF] transition-colors disabled:opacity-60 whitespace-nowrap shrink-0"
          >
            {savedNotice ? <Check className="w-4 h-4" /> : null}
            {saving ? 'Saving...' : savedNotice ? 'Saved' : 'Save profile'}
          </button>
        </div>

        {error && (
          <div className="px-6 py-3 bg-[#FEF2F2] text-sm text-[#B91C1C]">{error}</div>
        )}

        {/* Section 1: Personal */}
        <div className="p-6 space-y-4">
          <h3 className="text-sm font-semibold text-[#0F172A]">Personal & contact</h3>
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div>
              <label className={labelCls}>Full name *</label>
              <input
                className={inputCls}
                value={form.fullName}
                onChange={(e) => setForm({ ...form, fullName: e.target.value })}
                required
              />
            </div>
            <div>
              <label className={labelCls}>Email address *</label>
              <input
                type="email"
                className={inputCls}
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                required
              />
            </div>
            <div>
              <label className={labelCls}>Mobile / phone number</label>
              <input
                className={inputCls}
                placeholder="+91 98765 43210"
                value={form.phone}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
              />
            </div>
            <div>
              <label className={labelCls}>Current city</label>
              <input
                className={inputCls}
                value={form.currentLocation}
                onChange={(e) => setForm({ ...form, currentLocation: e.target.value })}
              />
            </div>
            <div className="sm:col-span-2">
              <label className={labelCls}>Preferred locations</label>
              <input
                className={inputCls}
                placeholder="Bengaluru, Hyderabad, Remote"
                value={form.preferredLocations}
                onChange={(e) => setForm({ ...form, preferredLocations: e.target.value })}
              />
            </div>
          </div>
          <label className="inline-flex items-center gap-2 text-sm text-[#334155] cursor-pointer pt-1">
            <input
              type="checkbox"
              checked={form.willingToRelocate}
              onChange={(e) => setForm({ ...form, willingToRelocate: e.target.checked })}
              className="rounded border-[#CBD5E1] text-[#1D4ED8]"
            />
            Willing to relocate for hybrid or onsite roles
          </label>
        </div>

        {/* Section 2: Experience & Compensation */}
        <div className="p-6 space-y-4">
          <h3 className="text-sm font-semibold text-[#0F172A]">Experience, compensation & availability</h3>
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div>
              <label className={labelCls}>Current company</label>
              <input
                className={inputCls}
                value={form.currentCompany}
                onChange={(e) => setForm({ ...form, currentCompany: e.target.value })}
              />
            </div>
            <div>
              <label className={labelCls}>Current job title</label>
              <input
                className={inputCls}
                value={form.currentTitle}
                onChange={(e) => setForm({ ...form, currentTitle: e.target.value })}
              />
            </div>
            <div>
              <label className={labelCls}>Total experience (years)</label>
              <input
                type="number"
                step="0.5"
                min="0"
                max="60"
                className={`${inputCls} tabular-nums`}
                value={form.totalExperienceYears}
                onChange={(e) => setForm({ ...form, totalExperienceYears: Number(e.target.value) })}
              />
            </div>
            <div>
              <label className={labelCls}>Currency</label>
              <select
                className={inputCls}
                value={form.currency}
                onChange={(e) => setForm({ ...form, currency: e.target.value as CurrencyCode })}
              >
                <option value="INR">INR (LPA)</option>
                <option value="USD">USD</option>
                <option value="EUR">EUR</option>
                <option value="GBP">GBP</option>
              </select>
            </div>
            <div>
              <label className={labelCls}>Current CTC / compensation</label>
              <input
                className={inputCls}
                placeholder="18 LPA"
                value={form.currentCtc}
                onChange={(e) => setForm({ ...form, currentCtc: e.target.value })}
              />
            </div>
            <div>
              <label className={labelCls}>Expected CTC / compensation</label>
              <input
                className={inputCls}
                placeholder="26 LPA"
                value={form.expectedCtc}
                onChange={(e) => setForm({ ...form, expectedCtc: e.target.value })}
              />
            </div>
            <div>
              <label className={labelCls}>Notice period (days)</label>
              <input
                type="number"
                min="0"
                max="365"
                className={`${inputCls} tabular-nums`}
                value={form.noticePeriodDays}
                onChange={(e) => setForm({ ...form, noticePeriodDays: Number(e.target.value) })}
              />
            </div>
            <div className="sm:col-span-2">
              <label className={labelCls}>Work authorization</label>
              <input
                className={inputCls}
                value={form.workAuthorization}
                onChange={(e) => setForm({ ...form, workAuthorization: e.target.value })}
              />
            </div>
          </div>
          <label className="inline-flex items-center gap-2 text-sm text-[#334155] cursor-pointer pt-1">
            <input
              type="checkbox"
              checked={form.requiresSponsorship}
              onChange={(e) => setForm({ ...form, requiresSponsorship: e.target.checked })}
              className="rounded border-[#CBD5E1] text-[#1D4ED8]"
            />
            Requires employer visa sponsorship
          </label>
        </div>

        {/* Section 3: Education, Links & Resume */}
        <div className="p-6 space-y-4">
          <h3 className="text-sm font-semibold text-[#0F172A]">Education, links & resume vault</h3>
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div>
              <label className={labelCls}>Highest degree</label>
              <input
                className={inputCls}
                placeholder="B.Tech Computer Science"
                value={form.highestDegree}
                onChange={(e) => setForm({ ...form, highestDegree: e.target.value })}
              />
            </div>
            <div>
              <label className={labelCls}>University / college</label>
              <input
                className={inputCls}
                value={form.university}
                onChange={(e) => setForm({ ...form, university: e.target.value })}
              />
            </div>
            <div>
              <label className={labelCls}>Graduation year</label>
              <input
                className={`${inputCls} tabular-nums`}
                placeholder="2022"
                value={form.graduationYear}
                onChange={(e) => setForm({ ...form, graduationYear: e.target.value })}
              />
            </div>
            <div>
              <label className={labelCls}>LinkedIn URL</label>
              <input
                type="url"
                className={inputCls}
                placeholder="https://www.linkedin.com/in/..."
                value={form.linkedinUrl}
                onChange={(e) => setForm({ ...form, linkedinUrl: e.target.value })}
              />
            </div>
            <div>
              <label className={labelCls}>Naukri profile URL</label>
              <input
                type="url"
                className={inputCls}
                placeholder="https://www.naukri.com/..."
                value={form.naukriUrl}
                onChange={(e) => setForm({ ...form, naukriUrl: e.target.value })}
              />
            </div>
            <div>
              <label className={labelCls}>GitHub URL</label>
              <input
                type="url"
                className={inputCls}
                placeholder="https://github.com/..."
                value={form.githubUrl}
                onChange={(e) => setForm({ ...form, githubUrl: e.target.value })}
              />
            </div>
            <div>
              <label className={labelCls}>Portfolio URL</label>
              <input
                type="url"
                className={inputCls}
                placeholder="https://..."
                value={form.portfolioUrl}
                onChange={(e) => setForm({ ...form, portfolioUrl: e.target.value })}
              />
            </div>
            <div>
              <label className={labelCls}>Resume filename (for runner upload)</label>
              <input
                className={`${inputCls} font-mono text-xs`}
                placeholder="Ashiq_Resume_2026.pdf"
                value={form.resumeFileName}
                onChange={(e) => setForm({ ...form, resumeFileName: e.target.value })}
              />
            </div>
            <div>
              <label className={labelCls}>Resume hosted URL (optional)</label>
              <input
                type="url"
                className={inputCls}
                placeholder="https://drive.google.com/..."
                value={form.resumeUrl}
                onChange={(e) => setForm({ ...form, resumeUrl: e.target.value })}
              />
            </div>
          </div>

          <div>
            <label className={labelCls}>Key skills (comma-separated)</label>
            <input
              className={inputCls}
              placeholder="React, TypeScript, Node.js, PostgreSQL, AWS, System Design"
              value={form.skillsText}
              onChange={(e) => setForm({ ...form, skillsText: e.target.value })}
            />
          </div>

          <div>
            <label className={labelCls}>
              Default cover letter template (supports {'{{company}}'}, {'{{role}}'}, {'{{name}}'})
            </label>
            <textarea
              rows={4}
              className={inputCls}
              placeholder="Leave blank to generate a clean role-specific cover letter automatically from your profile."
              value={form.defaultCoverLetter}
              onChange={(e) => setForm({ ...form, defaultCoverLetter: e.target.value })}
            />
          </div>

          <label className="inline-flex items-center gap-2 text-sm text-[#0F172A] cursor-pointer pt-1">
            <input
              type="checkbox"
              checked={form.autoPauseBeforeSubmit}
              onChange={(e) => setForm({ ...form, autoPauseBeforeSubmit: e.target.checked })}
              className="rounded border-[#CBD5E1] text-[#1D4ED8]"
            />
            Always pause Playwright runner right before clicking Submit for final human confirmation
          </label>
        </div>
      </form>

      {/* Screening Q&A Bank */}
      <div className="bg-white border border-[#E2E8F0] rounded-lg divide-y divide-[#E2E8F0]">
        <div className="p-6">
          <h2 className="text-base font-semibold text-[#0F172A]">Screening Q&A Bank</h2>
          <p className="text-xs text-[#64748B] mt-1">
            Reusable answers auto-match custom questions on LinkedIn Easy Apply, Indeed, Naukri, and Workday/Greenhouse forms.
          </p>
        </div>

        <form onSubmit={handleAddQA} className="p-6 space-y-4 bg-[#F8FAFC]/60">
          <div className="grid sm:grid-cols-12 gap-4">
            <div className="sm:col-span-6">
              <label className={labelCls}>Question prompt</label>
              <input
                className={inputCls}
                placeholder="How many years of React experience do you have?"
                value={qaQuestion}
                onChange={(e) => setQaQuestion(e.target.value)}
                required
              />
            </div>
            <div className="sm:col-span-4">
              <label className={labelCls}>Match keywords (comma-separated)</label>
              <input
                className={inputCls}
                placeholder="react, frontend, typescript"
                value={qaKeywords}
                onChange={(e) => setQaKeywords(e.target.value)}
              />
            </div>
            <div className="sm:col-span-2">
              <label className={labelCls}>Platform</label>
              <select
                className={inputCls}
                value={qaScope}
                onChange={(e) => setQaScope(e.target.value as PlatformScope)}
              >
                <option value="all">All sites</option>
                <option value="naukri">Naukri</option>
                <option value="linkedin">LinkedIn</option>
                <option value="indeed">Indeed</option>
                <option value="company">Company</option>
              </select>
            </div>
          </div>
          <div>
            <label className={labelCls}>Default answer</label>
            <textarea
              rows={2}
              className={inputCls}
              placeholder="3+ years building production React and TypeScript applications."
              value={qaAnswer}
              onChange={(e) => setQaAnswer(e.target.value)}
              required
            />
          </div>
          <button
            type="submit"
            disabled={qaBusy}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-[#0F172A] text-white rounded-md hover:bg-[#1E293B] transition-colors disabled:opacity-60 whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            Add reusable answer
          </button>
        </form>

        <div className="divide-y divide-[#E2E8F0]">
          {qaBank.length === 0 ? (
            <p className="p-6 text-sm text-[#64748B]">
              No saved screening answers yet. Add answers above so custom recruiter questions auto-fill automatically.
            </p>
          ) : (
            qaBank.map((qa) => (
              <div key={qa.id} className="px-6 py-4 flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-[#0F172A]">{qa.question}</p>
                  <p className="text-sm text-[#475569] mt-1">{qa.answer}</p>
                  <p className="text-xs text-[#64748B] mt-1">
                    Scope: {qa.platformScope === 'all' ? 'All platforms' : qa.platformScope}
                    {qa.keywords ? ` · Keywords: ${qa.keywords}` : ''}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => handleDeleteQA(qa.id)}
                  disabled={qaBusy}
                  aria-label={`Delete ${qa.question}`}
                  className="p-2 text-[#64748B] hover:text-[#B91C1C] transition-colors shrink-0"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
