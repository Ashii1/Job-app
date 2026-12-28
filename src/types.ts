export type JobPlatform = 'naukri' | 'linkedin' | 'indeed' | 'company';

export type ApplyMode = 'easy_apply' | 'company_website';

export type WorkplaceType = 'remote' | 'hybrid' | 'onsite';

export type ApplicationPriority = 'high' | 'medium' | 'low';

export type ApplicationStatus =
  | 'draft'
  | 'pending_approval'
  | 'changes_requested'
  | 'approved'
  | 'submitted'
  | 'screening'
  | 'assessment'
  | 'interview'
  | 'offer'
  | 'rejected'
  | 'withdrawn';

export type CurrencyCode = 'INR' | 'USD' | 'EUR' | 'GBP';

export type PlatformScope = 'all' | 'naukri' | 'linkedin' | 'indeed' | 'company';

export interface FilledField {
  key: string;
  label: string;
  value: string;
  source: string;
  required: boolean;
  fieldType?: string;
}

export interface CandidateProfile {
  ownerId: string;
  fullName: string;
  email: string;
  phone: string;
  currentLocation: string;
  preferredLocations: string;
  willingToRelocate: boolean;
  headline: string;
  summary: string;
  totalExperienceYears: number;
  currentCompany: string;
  currentTitle: string;
  currentCtc: string;
  expectedCtc: string;
  noticePeriodDays: number;
  currency: CurrencyCode;
  workAuthorization: string;
  requiresSponsorship: boolean;
  highestDegree: string;
  university: string;
  graduationYear: string;
  linkedinUrl: string;
  naukriUrl: string;
  indeedUrl: string;
  githubUrl: string;
  portfolioUrl: string;
  resumeFileName: string;
  resumeUrl: string;
  resumeText: string;
  skillsText: string;
  defaultCoverLetter: string;
  autoPauseBeforeSubmit: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ScreeningQA {
  id: string;
  ownerId: string;
  question: string;
  keywords: string;
  answer: string;
  platformScope: PlatformScope;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface JobApplication {
  id: string;
  ownerId: string;
  company: string;
  role: string;
  platform: JobPlatform;
  applyMode: ApplyMode;
  atsProvider: string;
  jobUrl: string;
  location: string;
  workplaceType: WorkplaceType;
  salaryRange: string;
  jobDescription: string;
  coverLetter: string;
  status: ApplicationStatus;
  priority: ApplicationPriority;
  filledFields: FilledField[];
  totalFieldsCount: number;
  completedFieldsCount: number;
  approvalNote?: string;
  approvedByUid?: string;
  approvedAt?: unknown;
  submittedAt?: unknown;
  confirmationRef?: string;
  followUpDate?: string;
  notes?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type ApplicationEventType =
  | 'created'
  | 'autofilled'
  | 'edited'
  | 'approved'
  | 'changes_requested'
  | 'submitted'
  | 'status_changed'
  | 'runner_exported'
  | 'note_added';

export interface ApplicationEvent {
  id: string;
  ownerId: string;
  applicationId: string;
  eventType: ApplicationEventType;
  summary: string;
  detail?: string;
  createdAt?: unknown;
}

export interface AutomationRun {
  id: string;
  ownerId: string;
  label: string;
  runType: 'playwright_bundle' | 'dry_run_preview' | 'bookmarklet';
  applicationCount: number;
  platformsSummary: string;
  pauseBeforeSubmit: boolean;
  createdAt?: unknown;
}

export type NavView = 'agent' | 'intelligence' | 'jobs' | 'profile';

export const PLATFORM_LABELS: Record<JobPlatform, string> = {
  naukri: 'Naukri',
  linkedin: 'LinkedIn',
  indeed: 'Indeed',
  company: 'Company Website',
};

export const APPLY_MODE_LABELS: Record<ApplyMode, string> = {
  easy_apply: 'Easy Apply',
  company_website: 'Company Website',
};

export const STATUS_LABELS: Record<ApplicationStatus, string> = {
  draft: 'Draft',
  pending_approval: 'Awaiting Approval',
  changes_requested: 'Needs Review',
  approved: 'Ready to Apply',
  submitted: 'Submitted',
  screening: 'Screening',
  assessment: 'Assessment',
  interview: 'Interview',
  offer: 'Offer',
  rejected: 'Rejected',
  withdrawn: 'Withdrawn',
};

export const STATUS_COLORS: Record<ApplicationStatus, string> = {
  draft: 'text-[#64748B]',
  pending_approval: 'text-[#B45309]',
  changes_requested: 'text-[#B45309]',
  approved: 'text-[#1D4ED8]',
  submitted: 'text-[#0F172A]',
  screening: 'text-[#1D4ED8]',
  assessment: 'text-[#1D4ED8]',
  interview: 'text-[#15803D]',
  offer: 'text-[#15803D]',
  rejected: 'text-[#B91C1C]',
  withdrawn: 'text-[#64748B]',
};

export const POST_SUBMIT_STATUSES: ApplicationStatus[] = [
  'submitted',
  'screening',
  'assessment',
  'interview',
  'offer',
  'rejected',
  'withdrawn',
];
