import type { CandidateProfile, JobApplication } from '../types';

export interface ScoreBreakdown {
  technicalSkills: number; // /30
  experience: number; // /20
  jobTitleRelevance: number; // /15
  salary: number; // /15
  location: number; // /10
  education: number; // /10
  total: number; // /100
}

export type PriorityTier =
  | 'Priority 1'
  | 'Priority 2'
  | 'Priority 3'
  | 'Not recommended';

export interface JobIntelligenceResult {
  breakdown: ScoreBreakdown;
  priority: PriorityTier;
  eligible: boolean;
  eligibilityReasons: string[];
  matchedSkills: string[];
  missingSkills: string[];
  missingInfoWarnings: string[];
  requiredYearsDetected: number | null;
  salaryFitLabel: string;
  contentHash: string;
}

export const JOBPILOT_CONFIG = {
  targetRoles: ['React JS', 'Frontend', 'UI Developer'],
  locations: ['Bangalore', 'Chennai', 'Coimbatore', 'Remote'],
  expectedSalaryMinLpa: 7,
  expectedSalaryMaxLpa: 10,
  expectedSalaryLabel: '₹7–10 LPA',
  experienceFilterYears: 3,
  platforms: ['Indeed', 'Naukri', 'LinkedIn'],
  searchIntervalHours: 3,
  timezone: 'Asia/Kolkata',
  scheduleIstHours: [0, 3, 6, 9, 12, 15, 18, 21] as const,
};

function tokenizeSkills(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .toLowerCase()
        .split(/[,/|;\n]+/)
        .map((s) => s.trim())
        .filter((s) => s.length >= 2)
    )
  );
}

const KNOWN_TECH_KEYWORDS = [
  'react',
  'react.js',
  'next.js',
  'nextjs',
  'typescript',
  'javascript',
  'html',
  'css',
  'tailwind',
  'material ui',
  'mui',
  'redux',
  'ag grid',
  'rest api',
  'graphql',
  'node.js',
  'mongodb',
  'git',
  'jest',
  'wcag',
  'accessibility',
  'formik',
  'react hook form',
  'angular',
  'vue',
  'python',
  'java',
  'aws',
  'kubernetes',
  'docker',
];

function parseRequiredYears(text: string): number | null {
  const low = text.toLowerCase();
  const patterns = [
    /(\d{1,2})\s*\+\s*(?:years?|yrs?)\s+(?:of\s+)?(?:experience|exp)?/,
    /(?:minimum|at\s+least|min\.?)\s+(\d{1,2})\s*(?:years?|yrs?)/,
    /(\d{1,2})\s*[-–to]+\s*\d{1,2}\s*(?:years?|yrs?)/,
  ];
  for (const re of patterns) {
    const m = low.match(re);
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n >= 0 && n <= 20) return n;
    }
  }
  return null;
}

function parseSalaryRangeLpa(salaryText: string): { min: number; max: number } | null {
  if (!salaryText || !salaryText.trim()) return null;
  const low = salaryText.toLowerCase().replace(/,/g, '');
  const lpaMatch = low.match(/(\d+(?:\.\d+)?)\s*(?:[-–to]+)\s*(\d+(?:\.\d+)?)\s*(?:lpa|lakhs?|l\b)/);
  if (lpaMatch) {
    return { min: Number(lpaMatch[1]), max: Number(lpaMatch[2]) };
  }
  const singleLpa = low.match(/(\d+(?:\.\d+)?)\s*(?:lpa|lakhs?)/);
  if (singleLpa) {
    const v = Number(singleLpa[1]);
    return { min: v, max: v };
  }
  const inrMatch = low.match(/(?:₹|inr|rs\.?)\s*(\d{5,7})\s*[-–to]+\s*(\d{5,7})/);
  if (inrMatch) {
    return { min: Number(inrMatch[1]) / 100000, max: Number(inrMatch[2]) / 100000 };
  }
  return null;
}

/**
 * Deterministic 64-bit hex digest (synchronous, works in browsers without async overhead)
 * used to detect any change in job URL, resume, cover letter, or answers after approval.
 */
export function computeApprovalHash(payload: {
  jobUrl: string;
  company: string;
  role: string;
  coverLetter: string;
  resumeText: string;
  answersSignature: string;
}): string {
  const input = JSON.stringify({
    u: payload.jobUrl.trim().toLowerCase(),
    c: payload.company.trim(),
    r: payload.role.trim(),
    cl: payload.coverLetter.trim(),
    rt: payload.resumeText.trim().slice(0, 2000),
    a: payload.answersSignature,
  });
  let h1 = 0xdeadbeef ^ input.length;
  let h2 = 0x41c6ce57 ^ input.length;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h2 >>> 0).toString(16).padStart(8, '0')}${(h1 >>> 0).toString(16).padStart(8, '0')}`;
}

export function getStoredApprovalHash(userId: string, appId: string): string | null {
  try {
    return localStorage.getItem(`jobpilot_approval_hash_${userId}_${appId}`);
  } catch {
    return null;
  }
}

export function storeApprovalHash(userId: string, appId: string, hash: string): void {
  try {
    localStorage.setItem(`jobpilot_approval_hash_${userId}_${appId}`, hash);
  } catch {
    // ignore storage errors
  }
}

export function evaluateJobIntelligence(
  job: Pick<
    JobApplication,
    'company' | 'role' | 'location' | 'workplaceType' | 'salaryRange' | 'jobDescription' | 'jobUrl' | 'coverLetter' | 'filledFields'
  >,
  profile: CandidateProfile | null
): JobIntelligenceResult {
  const realYears = Number(profile?.totalExperienceYears ?? 0);
  const candidateSkillsRaw = `${profile?.skillsText || ''} ${profile?.resumeText || ''}`.toLowerCase();
  const candidateTokens = tokenizeSkills(profile?.skillsText || '');
  const titleLow = (job.role || '').toLowerCase();
  const jdLow = `${job.role || ''} ${job.jobDescription || ''}`.toLowerCase();
  const locLow = `${job.location || ''} ${job.workplaceType || ''}`.toLowerCase();

  // 1. Technical Skills (30 pts)
  const jdTech = KNOWN_TECH_KEYWORDS.filter((kw) => jdLow.includes(kw));
  const matchedSkills: string[] = [];
  const missingSkills: string[] = [];
  if (jdTech.length > 0) {
    for (const kw of jdTech) {
      if (candidateSkillsRaw.includes(kw) || candidateTokens.some((t) => t.includes(kw))) {
        matchedSkills.push(kw);
      } else {
        missingSkills.push(kw);
      }
    }
  } else {
    for (const tok of candidateTokens.slice(0, 8)) {
      if (jdLow.includes(tok) || ['react.js', 'next.js', 'typescript', 'javascript'].includes(tok)) {
        matchedSkills.push(tok);
      }
    }
  }
  const technicalSkills =
    jdTech.length > 0
      ? Math.round((matchedSkills.length / jdTech.length) * 30)
      : matchedSkills.length >= 2
      ? 22
      : 16;

  // 2. Experience (20 pts) — strictly compares candidate's REAL experience (never fabricated!)
  const requiredYearsDetected = parseRequiredYears(jdLow);
  let experience = 15;
  if (requiredYearsDetected !== null) {
    if (realYears >= requiredYearsDetected) {
      experience = 20;
    } else if (requiredYearsDetected - realYears <= 1) {
      experience = 13;
    } else if (requiredYearsDetected - realYears <= 2) {
      experience = 7;
    } else {
      experience = 2;
    }
  } else if (realYears >= 2.5) {
    experience = 17;
  }

  // 3. Job Title Relevance (15 pts)
  let jobTitleRelevance = 5;
  if (/\b(react(\.js)?|next(\.js)?)\b/.test(titleLow)) jobTitleRelevance = 15;
  else if (/\b(frontend|front-end|front end|ui developer|ui engineer)\b/.test(titleLow)) jobTitleRelevance = 14;
  else if (/\b(web developer|javascript|typescript)\b/.test(titleLow)) jobTitleRelevance = 11;
  else if (/\b(full\s*stack|software engineer|software developer)\b/.test(titleLow)) jobTitleRelevance = 8;

  // 4. Salary Fit (15 pts) against target ₹7–10 LPA
  const parsedSal = parseSalaryRangeLpa(job.salaryRange || '');
  let salary = 8; // undisclosed -> neutral partial credit
  let salaryFitLabel = 'Not disclosed (verify before submit)';
  if (parsedSal) {
    const overlaps =
      parsedSal.max >= JOBPILOT_CONFIG.expectedSalaryMinLpa &&
      parsedSal.min <= JOBPILOT_CONFIG.expectedSalaryMaxLpa;
    if (overlaps) {
      salary = 15;
      salaryFitLabel = `Fits ${JOBPILOT_CONFIG.expectedSalaryLabel}`;
    } else if (parsedSal.max >= 5 && parsedSal.min <= 14) {
      salary = 10;
      salaryFitLabel = `Near target (${job.salaryRange})`;
    } else {
      salary = 3;
      salaryFitLabel = `Outside ${JOBPILOT_CONFIG.expectedSalaryLabel} (${job.salaryRange})`;
    }
  }

  // 5. Location (10 pts) — Bangalore, Chennai, Coimbatore, Remote
  let location = 4;
  if (/\b(chennai|bengaluru|bangalore|coimbatore|remote|work from home|wfh)\b/.test(locLow)) {
    location = 10;
  } else if (/\b(kochi|trivandrum|thiruvananthapuram|tamil nadu|kerala|hybrid)\b/.test(locLow)) {
    location = 8;
  } else if (/\b(india|hyderabad|pune|mumbai|noida|gurgaon)\b/.test(locLow)) {
    location = 6;
  }

  // 6. Education (10 pts)
  const degreeLow = `${profile?.highestDegree || ''} ${profile?.resumeText || ''}`.toLowerCase();
  const hasTechDegree = /\b(mca|bca|b\.tech|b\.e|m\.sc|computer|software|it|anna university)\b/.test(degreeLow);
  const needsPhd = /\bph\.?d\b/.test(jdLow);
  const education = needsPhd ? 2 : hasTechDegree ? 10 : 6;

  const total = Math.max(
    0,
    Math.min(100, technicalSkills + experience + jobTitleRelevance + salary + location + education)
  );

  const priority: PriorityTier =
    total >= 90
      ? 'Priority 1'
      : total >= 80
      ? 'Priority 2'
      : total >= 70
      ? 'Priority 3'
      : 'Not recommended';

  // Separate MANDATORY ELIGIBILITY CHECK (cannot be overridden by a high total score!)
  const eligibilityReasons: string[] = [];
  if (requiredYearsDetected !== null && realYears + 0.5 < requiredYearsDetected) {
    eligibilityReasons.push(
      `Requires ${requiredYearsDetected}+ yrs; your verified profile has ${realYears} yrs.`
    );
  }
  if (needsPhd) {
    eligibilityReasons.push('Requires Ph.D. qualification not listed in your profile.');
  }
  if (
    /\b(mandatory|required)\b/.test(jdLow) &&
    /\b(java spring|ios swift|sap abap|golang only|rust only)\b/.test(jdLow) &&
    !candidateSkillsRaw.includes('spring') &&
    !candidateSkillsRaw.includes('swift')
  ) {
    eligibilityReasons.push('Mandatory non-matching core stack detected in job description.');
  }
  if (/\b(us citizen|green card|security clearance)\b/.test(jdLow)) {
    eligibilityReasons.push('Restricted work authorization required.');
  }
  const eligible = eligibilityReasons.length === 0;

  // Missing-information warnings
  const missingInfoWarnings: string[] = [];
  if (!profile?.currentCtc?.trim()) missingInfoWarnings.push('Current CTC missing in Resume profile.');
  if (!profile?.expectedCtc?.trim()) missingInfoWarnings.push('Expected CTC missing (target ₹7–10 LPA).');
  if (!profile?.linkedinUrl?.trim()) missingInfoWarnings.push('LinkedIn profile URL missing.');
  if (!parsedSal) missingInfoWarnings.push('Posting does not disclose salary range.');
  const blankRequired = (job.filledFields || []).filter((f) => f.required && !f.value.trim());
  if (blankRequired.length > 0) {
    missingInfoWarnings.push(`${blankRequired.length} required application field(s) still blank.`);
  }

  const answersSignature = (job.filledFields || [])
    .map((f) => `${f.key}=${f.value.trim()}`)
    .sort()
    .join('|');

  const contentHash = computeApprovalHash({
    jobUrl: job.jobUrl || '',
    company: job.company || '',
    role: job.role || '',
    coverLetter: job.coverLetter || '',
    resumeText: profile?.resumeText || '',
    answersSignature,
  });

  return {
    breakdown: {
      technicalSkills,
      experience,
      jobTitleRelevance,
      salary,
      location,
      education,
      total,
    },
    priority,
    eligible,
    eligibilityReasons,
    matchedSkills,
    missingSkills,
    missingInfoWarnings,
    requiredYearsDetected,
    salaryFitLabel,
    contentHash,
  };
}
