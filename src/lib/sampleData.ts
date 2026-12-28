import type {
  ApplyMode,
  ApplicationPriority,
  CandidateProfile,
  JobPlatform,
  PlatformScope,
  WorkplaceType,
} from '../types';

export const ATTACHED_RESUME_PUBLIC_URL = '/assets/aistudio/Mohamed_Ashiq_A_Resume_e3ae3857.pdf';
export const ATTACHED_RESUME_FILENAME = 'Mohamed_Ashiq_A_Resume_e3ae3857.pdf';

export interface SampleJobTemplate {
  company: string;
  role: string;
  platform: JobPlatform;
  applyMode: ApplyMode;
  atsProvider: string;
  jobUrl: string;
  location: string;
  workplaceType: WorkplaceType;
  salaryRange: string;
  priority: ApplicationPriority;
  jobDescription: string;
  customQuestions: string[];
}

export const ASHIQ_RESUME_TEXT = `MOHAMED ASHIQ A
Frontend Engineer | React.js, Next.js, TypeScript | Fintech & Banking
Chennai, India | +91-9585486743 | ashiiqash@gmail.com

SUMMARY
Lead UI Engineer with 3+ years of experience building banking and fintech web applications in React.js, Next.js and TypeScript. Work includes ATM/POS transaction reconciliation, debit card management and mPOS merchant portals. Mentor developers, review code and define frontend architecture and coding standards.

SKILLS
Frontend: React.js, Next.js, TypeScript, JavaScript (ES6+), HTML5, CSS3, React Hooks, State Management, Responsive Design, Cross-Browser Compatibility, Accessibility (WCAG)
Backend: Node.js, REST API Design and Integration, MongoDB
Libraries and tools: Tailwind CSS, Material UI, AG Grid, Formik, React Hook Form, Git
Practices: Frontend Architecture, Component-Based Architecture, Performance Optimization, Code Reviews, Mentorship, Agile/Scrum

EXPERIENCE
Lead UI Engineer | Techswing Solutions | May 2026 - Present
- Define frontend architecture and coding standards for React.js, Next.js and TypeScript banking and fintech products.
- Mentor frontend developers and review code to keep component design consistent across product teams.
- Plan technical roadmaps with product, design and backend stakeholders, and own delivery timelines for key UI work.
- Drive performance optimization and technical debt reduction to improve reliability.

Software Developer | Techswing Solutions | Jan 2024 - Apr 2026
- Built the frontend for a debit card management product covering card lifecycle, PIN configuration and card number customization.
- Led end-to-end frontend development of mPOS merchant and operations portals with real-time transaction management.
- Designed and built a dispute resolution module that streamlined merchant complaint handling.
- Created reusable component libraries that reduced development time across multiple product teams.

Software Developer Intern | Sacrosys Technology | Oct 2023 - Jan 2024
- Developed a billing web application for a commercial client with responsive React.js components and third-party REST API integration.

KEY PROJECTS
- Reconciliation System (React.js, REST APIs, Apr 2026 - Present): UI modules comparing Switch, Electronic Journal (EJ) and settlement files with advanced search, filtering and file upload status monitoring.
- Debit Card Management System (React.js, TypeScript, Aug 2024 - Present): Type-safe, WCAG-compliant interfaces for desktop and mobile supporting multiple card operations.
- Novatrack mPOS Merchant Portal (React.js, REST APIs, Apr 2024 - Sep 2024): Integrated merchant and operations portals with mPOS hardware and APIs.
- Digital Revenue Collection System (React.js, Feb 2024 - Apr 2024): Role-based reporting dashboards and multi-step activity tracking.

EDUCATION
MCA | Narayanaguru College of Engineering, Anna University | Aug 2020 - Sep 2022 | CGPA 7.8
BCA | Noorul Islam College of Arts and Science, MS University | Jun 2017 - May 2020 | CGPA 8.51`;

export function buildResumeProfileFields(
  ownerId: string,
  fallbackEmail?: string | null
): Omit<CandidateProfile, 'createdAt' | 'updatedAt'> {
  return {
    ownerId,
    fullName: 'Mohamed Ashiq A',
    email: 'ashiiqash@gmail.com'.slice(0, 160) || (fallbackEmail || '').slice(0, 160),
    phone: '+91-9585486743',
    currentLocation: 'Chennai, India',
    preferredLocations: 'Chennai, Bengaluru (Bangalore), Tamil Nadu (Anywhere), Kerala (Kochi, Trivandrum)',
    willingToRelocate: true,
    headline: 'Frontend Engineer | React.js, Next.js, TypeScript | Fintech & Banking',
    summary:
      'Lead UI Engineer with 3+ years of experience building banking and fintech web applications in React.js, Next.js and TypeScript. Work includes ATM/POS transaction reconciliation, debit card management and mPOS merchant portals. Mentor developers, review code and define frontend architecture and coding standards.',
    totalExperienceYears: 3.2,
    currentCompany: 'Techswing Solutions',
    currentTitle: 'Lead UI Engineer',
    currentCtc: '',
    expectedCtc: '',
    noticePeriodDays: 30,
    currency: 'INR',
    workAuthorization: 'Authorized to work in India',
    requiresSponsorship: false,
    highestDegree: 'MCA (Master of Computer Applications)',
    university: 'Narayanaguru College of Engineering, Anna University',
    graduationYear: '2022',
    linkedinUrl: '',
    naukriUrl: '',
    indeedUrl: '',
    githubUrl: '',
    portfolioUrl: '',
    resumeFileName: ATTACHED_RESUME_FILENAME,
    resumeUrl: '',
    resumeText: ASHIQ_RESUME_TEXT,
    skillsText:
      'React.js, Next.js, TypeScript, JavaScript (ES6+), HTML5, CSS3, React Hooks, Tailwind CSS, Material UI, AG Grid, Formik, React Hook Form, Node.js, REST APIs, MongoDB, WCAG Accessibility, Frontend Architecture',
    defaultCoverLetter: `Dear {{company}} Hiring Team,

I am writing to apply for the {{role}} role. I am a Lead UI Engineer with 3+ years of experience building banking and fintech web applications in React.js, Next.js, and TypeScript at Techswing Solutions.

My recent work includes ATM/POS transaction reconciliation dashboards (Switch, EJ, and settlement matching), a WCAG-compliant debit card management platform, and real-time mPOS merchant and operations portals using React.js, AG Grid, Material UI, Tailwind CSS, Formik, React Hook Form, and REST APIs. I also mentor frontend engineers, run code reviews, and define component-based architecture standards.

I hold an MCA from Anna University and am based in Chennai, India. I am open to roles in Chennai, Bengaluru, anywhere in Tamil Nadu, and anywhere in Kerala (Kochi, Trivandrum / Thiruvananthapuram), as well as remote positions.

Best regards,
{{name}}
+91-9585486743 | ashiiqash@gmail.com`,
    autoPauseBeforeSubmit: true,
  };
}

export const DEFAULT_QA_SEEDS: Array<{
  question: string;
  keywords: string;
  answer: string;
  platformScope: PlatformScope;
}> = [
  {
    question: 'How many years of production experience do you have with React.js, Next.js, and TypeScript?',
    keywords: 'react, next, typescript, frontend, ui, experience',
    answer:
      '3+ years of production experience building banking and fintech web applications with React.js, Next.js, TypeScript, JavaScript (ES6+), Tailwind CSS, Material UI, and AG Grid.',
    platformScope: 'all',
  },
  {
    question: 'Describe a frontend architecture or complex UI project you built in production.',
    keywords: 'project, architecture, system, fintech, banking, complex',
    answer:
      'Led end-to-end UI architecture for an ATM/POS transaction reconciliation platform and a WCAG-compliant debit card management product at Techswing Solutions using React.js, TypeScript, AG Grid, Formik, and REST APIs.',
    platformScope: 'all',
  },
  {
    question: 'What is your official notice period or earliest start date?',
    keywords: 'notice, join, availability, start date',
    answer: '30 days official notice period (negotiable based on handover schedule).',
    platformScope: 'all',
  },
  {
    question: 'Are you comfortable working hybrid or relocating?',
    keywords: 'relocate, hybrid, location, onsite, commute',
    answer:
      'Yes, I am based in Chennai and open to relocating or working hybrid across Chennai, Bengaluru, anywhere in Tamil Nadu, and Kerala (Kochi, Trivandrum / Thiruvananthapuram), as well as remote roles.',
    platformScope: 'all',
  },
  {
    question: 'Do you require visa sponsorship to work in India?',
    keywords: 'visa, sponsorship, authorized, work authorization',
    answer: 'No, I am fully authorized to work in India without employer sponsorship.',
    platformScope: 'all',
  },
  {
    question: 'What is your highest educational qualification?',
    keywords: 'education, degree, mca, bca, graduation',
    answer:
      'MCA from Narayanaguru College of Engineering, Anna University (2022, CGPA 7.8) and BCA from MS University (2020, CGPA 8.51).',
    platformScope: 'all',
  },
];

export const SAMPLE_JOBS: SampleJobTemplate[] = [
  {
    company: 'Razorpay',
    role: 'Senior Frontend Engineer (React & TypeScript)',
    platform: 'linkedin',
    applyMode: 'easy_apply',
    atsProvider: 'LinkedIn Easy Apply',
    jobUrl: 'https://www.linkedin.com/jobs/view/senior-frontend-engineer-razorpay-40129011',
    location: 'Bengaluru, India',
    workplaceType: 'hybrid',
    salaryRange: 'INR 28 - 38 LPA',
    priority: 'high',
    jobDescription:
      'Build high-throughput checkout and merchant dashboard interfaces using React.js, TypeScript, and modern performance tooling. Specify your notice period and React production experience.',
    customQuestions: [
      'How many years of production experience do you have with React and TypeScript?',
      'What is your official notice period or earliest start date?',
    ],
  },
  {
    company: 'Swiggy',
    role: 'UI Developer — React.js & Next.js',
    platform: 'naukri',
    applyMode: 'easy_apply',
    atsProvider: 'Naukri Quick Apply',
    jobUrl: 'https://www.naukri.com/job-listings-ui-developer-react-swiggy-bengaluru-3-to-6-years-091226',
    location: 'Bengaluru, India',
    workplaceType: 'hybrid',
    salaryRange: 'INR 24 - 34 LPA',
    priority: 'high',
    jobDescription:
      'Design and ship consumer web and merchant dashboards in React.js and Next.js. Please share current CTC, expected CTC, and notice period.',
    customQuestions: [
      'What are your current and expected compensation details?',
      'Are you comfortable working from the specified office location or relocating?',
    ],
  },
  {
    company: 'Zoho',
    role: 'Frontend UI Developer (React.js)',
    platform: 'indeed',
    applyMode: 'easy_apply',
    atsProvider: 'Indeed Easy Apply',
    jobUrl: 'https://in.indeed.com/viewjob?jk=zoho-frontend-ui-chennai-2026',
    location: 'Chennai, India',
    workplaceType: 'onsite',
    salaryRange: 'INR 16 - 24 LPA',
    priority: 'high',
    jobDescription:
      'Build responsive SaaS productivity apps with clean JavaScript, React.js, REST APIs, and WCAG accessibility.',
    customQuestions: [
      'Are you comfortable working from the specified office location or relocating?',
    ],
  },
];

export function buildDefaultProfile(
  userId: string,
  _displayName: string | null,
  email: string | null
): Omit<CandidateProfile, 'createdAt' | 'updatedAt'> {
  return buildResumeProfileFields(userId, email);
}
