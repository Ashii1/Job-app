import type {
  ApplyMode,
  CandidateProfile,
  FilledField,
  JobPlatform,
  ScreeningQA,
} from '../types';

export interface FormFieldTemplate {
  key: string;
  label: string;
  required: boolean;
  fieldType: string;
}

export function isSafeHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function sanitizeUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  return isSafeHttpUrl(trimmed) ? trimmed : '';
}

export function formatFirestoreTimestamp(ts: unknown): string {
  if (!ts) return '—';
  if (typeof ts === 'object' && ts !== null && 'toDate' in ts && typeof (ts as { toDate: () => Date }).toDate === 'function') {
    const d = (ts as { toDate: () => Date }).toDate();
    return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  }
  if (ts instanceof Date) {
    return ts.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  }
  if (typeof ts === 'string') {
    const d = new Date(ts);
    if (!Number.isNaN(d.getTime())) {
      return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
    }
  }
  return '—';
}

export function formatFirestoreDateTime(ts: unknown): string {
  if (!ts) return '—';
  if (typeof ts === 'object' && ts !== null && 'toDate' in ts && typeof (ts as { toDate: () => Date }).toDate === 'function') {
    const d = (ts as { toDate: () => Date }).toDate();
    return d.toLocaleString('en-IN', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  }
  return '—';
}

export function detectPlatformFromUrl(rawUrl: string): {
  platform: JobPlatform;
  applyMode: ApplyMode;
  atsProvider: string;
} {
  let hostname = '';
  try {
    hostname = new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return { platform: 'company', applyMode: 'company_website', atsProvider: 'Company Portal' };
  }

  if (hostname.includes('naukri.com')) {
    return { platform: 'naukri', applyMode: 'easy_apply', atsProvider: 'Naukri Quick Apply' };
  }
  if (hostname.includes('linkedin.com')) {
    return { platform: 'linkedin', applyMode: 'easy_apply', atsProvider: 'LinkedIn Easy Apply' };
  }
  if (hostname.includes('indeed.')) {
    return { platform: 'indeed', applyMode: 'easy_apply', atsProvider: 'Indeed Easy Apply' };
  }
  if (hostname.includes('greenhouse.io')) {
    return { platform: 'company', applyMode: 'company_website', atsProvider: 'Greenhouse' };
  }
  if (hostname.includes('lever.co')) {
    return { platform: 'company', applyMode: 'company_website', atsProvider: 'Lever' };
  }
  if (hostname.includes('myworkdayjobs.com') || hostname.includes('workday.com')) {
    return { platform: 'company', applyMode: 'company_website', atsProvider: 'Workday' };
  }
  if (hostname.includes('ashbyhq.com')) {
    return { platform: 'company', applyMode: 'company_website', atsProvider: 'Ashby' };
  }
  if (hostname.includes('smartrecruiters.com')) {
    return { platform: 'company', applyMode: 'company_website', atsProvider: 'SmartRecruiters' };
  }
  if (hostname.includes('icims.com')) {
    return { platform: 'company', applyMode: 'company_website', atsProvider: 'iCIMS' };
  }
  if (hostname.includes('bamboohr.com')) {
    return { platform: 'company', applyMode: 'company_website', atsProvider: 'BambooHR' };
  }
  return { platform: 'company', applyMode: 'company_website', atsProvider: 'Company Portal' };
}

export function getPlatformFieldTemplates(
  platform: JobPlatform,
  applyMode: ApplyMode
): FormFieldTemplate[] {
  const baseFields: FormFieldTemplate[] = [
    { key: 'full_name', label: 'Full Name', required: true, fieldType: 'text' },
    { key: 'email', label: 'Email Address', required: true, fieldType: 'email' },
    { key: 'phone', label: 'Mobile / Phone Number', required: true, fieldType: 'tel' },
    { key: 'current_location', label: 'Current Location / City', required: true, fieldType: 'text' },
    { key: 'resume_file', label: 'Resume Attachment', required: true, fieldType: 'file' },
  ];

  if (platform === 'naukri') {
    return [
      ...baseFields,
      { key: 'total_experience', label: 'Total Experience (Years)', required: true, fieldType: 'number' },
      { key: 'current_company', label: 'Current / Last Employer', required: true, fieldType: 'text' },
      { key: 'current_ctc', label: 'Current Annual CTC', required: true, fieldType: 'text' },
      { key: 'expected_ctc', label: 'Expected Annual CTC', required: true, fieldType: 'text' },
      { key: 'notice_period', label: 'Notice Period (Days)', required: true, fieldType: 'number' },
      { key: 'willing_relocate', label: 'Willing to Relocate', required: true, fieldType: 'select' },
      { key: 'key_skills', label: 'Key Skills Summary', required: true, fieldType: 'textarea' },
    ];
  }

  if (platform === 'linkedin' && applyMode === 'easy_apply') {
    return [
      ...baseFields,
      { key: 'linkedin_url', label: 'LinkedIn Profile URL', required: true, fieldType: 'url' },
      { key: 'total_experience', label: 'Years of Relevant Experience', required: true, fieldType: 'number' },
      { key: 'work_authorization', label: 'Authorized to Work in Target Country', required: true, fieldType: 'select' },
      { key: 'requires_sponsorship', label: 'Requires Visa Sponsorship', required: true, fieldType: 'select' },
      { key: 'notice_period', label: 'Notice Period (Days)', required: true, fieldType: 'number' },
      { key: 'expected_ctc', label: 'Expected Compensation', required: false, fieldType: 'text' },
      { key: 'portfolio_url', label: 'GitHub / Portfolio Link', required: false, fieldType: 'url' },
    ];
  }

  if (platform === 'indeed' && applyMode === 'easy_apply') {
    return [
      ...baseFields,
      { key: 'current_title', label: 'Most Recent Job Title', required: true, fieldType: 'text' },
      { key: 'current_company', label: 'Most Recent Company', required: true, fieldType: 'text' },
      { key: 'total_experience', label: 'Relevant Experience (Years)', required: true, fieldType: 'number' },
      { key: 'expected_ctc', label: 'Expected Pay', required: true, fieldType: 'text' },
      { key: 'willing_relocate', label: 'Available to Relocate / Commute', required: true, fieldType: 'select' },
      { key: 'highest_degree', label: 'Highest Education', required: false, fieldType: 'text' },
    ];
  }

  // Company career website (Greenhouse, Lever, Workday, Ashby, custom portal)
  return [
    ...baseFields,
    { key: 'linkedin_url', label: 'LinkedIn Profile URL', required: true, fieldType: 'url' },
    { key: 'github_url', label: 'GitHub Profile URL', required: false, fieldType: 'url' },
    { key: 'portfolio_url', label: 'Portfolio / Website URL', required: false, fieldType: 'url' },
    { key: 'current_company', label: 'Current Company', required: true, fieldType: 'text' },
    { key: 'current_title', label: 'Current Role Title', required: true, fieldType: 'text' },
    { key: 'total_experience', label: 'Total Years of Experience', required: true, fieldType: 'number' },
    { key: 'expected_ctc', label: 'Salary Expectations', required: true, fieldType: 'text' },
    { key: 'notice_period', label: 'Availability / Notice Period', required: true, fieldType: 'text' },
    { key: 'work_authorization', label: 'Work Authorization Status', required: true, fieldType: 'text' },
    { key: 'requires_sponsorship', label: 'Visa Sponsorship Required', required: true, fieldType: 'select' },
    { key: 'highest_degree', label: 'Degree & University', required: false, fieldType: 'text' },
  ];
}

export function extractCustomQuestionsFromDescription(description: string): string[] {
  if (!description.trim()) return [];
  const lower = description.toLowerCase();
  const discovered: string[] = [];

  if (lower.includes('notice period') || lower.includes('how soon can you join')) {
    discovered.push('What is your official notice period or earliest start date?');
  }
  if (lower.includes('ctc') || lower.includes('salary expectation') || lower.includes('compensation')) {
    discovered.push('What are your current and expected compensation details?');
  }
  if (lower.includes('react') || lower.includes('typescript') || lower.includes('next.js')) {
    discovered.push('How many years of production experience do you have with React and TypeScript?');
  }
  if (lower.includes('node') || lower.includes('python') || lower.includes('java') || lower.includes('golang')) {
    discovered.push('Describe a backend system or API you built in production.');
  }
  if (lower.includes('relocate') || lower.includes('on-site') || lower.includes('hybrid')) {
    discovered.push('Are you comfortable working from the specified office location or relocating?');
  }
  if (lower.includes('sponsorship') || lower.includes('visa')) {
    discovered.push('Do you now or in the future require employer visa sponsorship?');
  }
  return discovered.slice(0, 5);
}

function findMatchingQA(
  questionLabel: string,
  platform: JobPlatform,
  qaBank: ScreeningQA[]
): ScreeningQA | undefined {
  const target = questionLabel.toLowerCase();
  return qaBank.find((qa) => {
    if (qa.platformScope !== 'all' && qa.platformScope !== platform) return false;
    const kwList = qa.keywords
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (kwList.some((kw) => target.includes(kw))) return true;
    const qWords = qa.question
      .toLowerCase()
      .split(/\s+/)
      .filter((w) => w.length >= 4);
    const hits = qWords.filter((w) => target.includes(w)).length;
    return hits >= 2;
  });
}

export function buildAutoFilledFields(
  platform: JobPlatform,
  applyMode: ApplyMode,
  profile: CandidateProfile | null,
  qaBank: ScreeningQA[],
  customQuestions: string[] = []
): FilledField[] {
  const templates = getPlatformFieldTemplates(platform, applyMode);

  const profileMap: Record<string, { value: string; source: string }> = profile
    ? {
        full_name: { value: profile.fullName || '', source: 'Profile' },
        email: { value: profile.email || '', source: 'Profile' },
        phone: { value: profile.phone || '', source: 'Profile' },
        current_location: { value: profile.currentLocation || '', source: 'Profile' },
        resume_file: {
          value: profile.resumeFileName || profile.resumeUrl || '',
          source: 'Resume Vault',
        },
        linkedin_url: { value: profile.linkedinUrl || '', source: 'Profile Links' },
        naukri_url: { value: profile.naukriUrl || '', source: 'Profile Links' },
        github_url: { value: profile.githubUrl || '', source: 'Profile Links' },
        portfolio_url: { value: profile.portfolioUrl || '', source: 'Profile Links' },
        current_company: { value: profile.currentCompany || '', source: 'Experience' },
        current_title: { value: profile.currentTitle || '', source: 'Experience' },
        total_experience: {
          value: profile.totalExperienceYears ? `${profile.totalExperienceYears}` : '',
          source: 'Experience',
        },
        current_ctc: {
          value: profile.currentCtc ? `${profile.currency} ${profile.currentCtc}` : '',
          source: 'Compensation',
        },
        expected_ctc: {
          value: profile.expectedCtc ? `${profile.currency} ${profile.expectedCtc}` : '',
          source: 'Compensation',
        },
        notice_period: {
          value:
            typeof profile.noticePeriodDays === 'number'
              ? `${profile.noticePeriodDays} days`
              : '',
          source: 'Availability',
        },
        willing_relocate: {
          value: profile.willingToRelocate ? 'Yes' : 'No',
          source: 'Preferences',
        },
        work_authorization: {
          value: profile.workAuthorization || '',
          source: 'Work Auth',
        },
        requires_sponsorship: {
          value: profile.requiresSponsorship ? 'Yes' : 'No',
          source: 'Work Auth',
        },
        highest_degree: {
          value: [profile.highestDegree, profile.university, profile.graduationYear]
            .filter(Boolean)
            .join(', '),
          source: 'Education',
        },
        key_skills: { value: profile.skillsText || '', source: 'Skills' },
      }
    : {};

  const fields: FilledField[] = templates.map((tpl) => {
    const direct = profileMap[tpl.key];
    if (direct && direct.value.trim()) {
      return {
        key: tpl.key,
        label: tpl.label,
        value: direct.value.trim().slice(0, 2000),
        source: direct.source,
        required: tpl.required,
        fieldType: tpl.fieldType,
      };
    }

    const matched = findMatchingQA(tpl.label, platform, qaBank);
    if (matched) {
      return {
        key: tpl.key,
        label: tpl.label,
        value: matched.answer.trim().slice(0, 2000),
        source: 'Q&A Bank',
        required: tpl.required,
        fieldType: tpl.fieldType,
      };
    }

    return {
      key: tpl.key,
      label: tpl.label,
      value: '',
      source: 'Needs input',
      required: tpl.required,
      fieldType: tpl.fieldType,
    };
  });

  customQuestions
    .map((q) => q.trim())
    .filter(Boolean)
    .slice(0, 12)
    .forEach((question, index) => {
      const matched = findMatchingQA(question, platform, qaBank);
      let fallback = '';
      let source = 'Needs input';

      if (matched) {
        fallback = matched.answer;
        source = 'Q&A Bank';
      } else if (profile) {
        const lower = question.toLowerCase();
        if (lower.includes('notice')) {
          fallback = `${profile.noticePeriodDays} days`;
          source = 'Availability';
        } else if (lower.includes('ctc') || lower.includes('salary') || lower.includes('compensation')) {
          fallback = `Current: ${profile.currency} ${profile.currentCtc || 'N/A'}, Expected: ${profile.currency} ${profile.expectedCtc || 'Negotiable'}`;
          source = 'Compensation';
        } else if (lower.includes('relocat') || lower.includes('location')) {
          fallback = profile.willingToRelocate
            ? `Yes, open to relocating (${profile.preferredLocations || profile.currentLocation}).`
            : `Currently based in ${profile.currentLocation}; prefer remote or local roles.`;
          source = 'Preferences';
        } else if (lower.includes('sponsor') || lower.includes('visa')) {
          fallback = profile.requiresSponsorship ? 'Yes, requires sponsorship' : 'No sponsorship required';
          source = 'Work Auth';
        }
      }

      fields.push({
        key: `custom_q_${index + 1}`,
        label: question.slice(0, 160),
        value: fallback.trim().slice(0, 2000),
        source,
        required: true,
        fieldType: 'textarea',
      });
    });

  return fields.slice(0, 40);
}

export function buildTailoredCoverLetter(
  company: string,
  role: string,
  profile: CandidateProfile | null
): string {
  if (!profile) return '';
  if (profile.defaultCoverLetter?.trim()) {
    return profile.defaultCoverLetter
      .replace(/\{\{company\}\}/gi, company)
      .replace(/\{\{role\}\}/gi, role)
      .replace(/\{\{name\}\}/gi, profile.fullName)
      .slice(0, 4000);
  }
  const skillHighlight = profile.skillsText
    ? profile.skillsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 5)
        .join(', ')
    : 'modern full-stack engineering';

  return `Dear ${company} Hiring Team,

I am applying for the ${role} position. With ${profile.totalExperienceYears || 0}+ years of experience${profile.currentCompany ? ` including my current role as ${profile.currentTitle || 'Engineer'} at ${profile.currentCompany}` : ''}, I bring hands-on expertise in ${skillHighlight}.

I am available to join within ${profile.noticePeriodDays} days and am currently based in ${profile.currentLocation || 'India'}. I look forward to sharing how my background can contribute to ${company}.

Best regards,
${profile.fullName}
${profile.email}${profile.phone ? ` | ${profile.phone}` : ''}${profile.linkedinUrl ? `\n${profile.linkedinUrl}` : ''}`.slice(0, 4000);
}

export function computeFieldCounts(fields: FilledField[]): {
  totalFieldsCount: number;
  completedFieldsCount: number;
  missingRequired: FilledField[];
} {
  const totalFieldsCount = fields.length;
  const completedFieldsCount = fields.filter((f) => f.value.trim().length > 0).length;
  const missingRequired = fields.filter((f) => f.required && f.value.trim().length === 0);
  return { totalFieldsCount, completedFieldsCount, missingRequired };
}
