import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import { db, handleFirestoreError, isOfflineError, OperationType } from './firebase';
import {
  buildAutoFilledFields,
  buildTailoredCoverLetter,
  computeFieldCounts,
  sanitizeUrl,
} from './autoFill';
import { DEFAULT_QA_SEEDS, SAMPLE_JOBS } from './sampleData';
import type {
  ApplicationEvent,
  ApplicationEventType,
  ApplicationPriority,
  ApplicationStatus,
  ApplyMode,
  AutomationRun,
  CandidateProfile,
  FilledField,
  JobApplication,
  JobPlatform,
  PlatformScope,
  ScreeningQA,
  WorkplaceType,
} from '../types';

function makeId(prefix: string): string {
  const random = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${random}`.replace(/[^a-zA-Z0-9_\-]/g, '');
}

function cleanFilledFields(fields: FilledField[]): FilledField[] {
  return fields.slice(0, 40).map((f) => ({
    key: String(f.key || 'field').slice(0, 80),
    label: String(f.label || 'Field').slice(0, 160),
    value: String(f.value || '').slice(0, 2000),
    source: String(f.source || 'Manual').slice(0, 60),
    required: Boolean(f.required),
    ...(f.fieldType ? { fieldType: String(f.fieldType).slice(0, 40) } : {}),
  }));
}

export async function withOfflineRetry<T>(
  operation: () => Promise<T>,
  delaysMs: number[] = [700, 1500]
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= delaysMs.length; attempt++) {
    try {
      return await operation();
    } catch (err) {
      lastError = err;
      if (!isOfflineError(err) || attempt === delaysMs.length) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, delaysMs[attempt]));
    }
  }
  throw lastError;
}

export async function fetchProfile(userId: string): Promise<CandidateProfile | null> {
  const path = `users/${userId}/profile/main`;
  try {
    const snap = await withOfflineRetry(() =>
      getDoc(doc(db, 'users', userId, 'profile', 'main'))
    );
    return snap.exists() ? (snap.data() as CandidateProfile) : null;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function saveProfile(
  userId: string,
  profile: Omit<CandidateProfile, 'ownerId' | 'createdAt' | 'updatedAt'>,
  isExisting: boolean
): Promise<void> {
  const path = `users/${userId}/profile/main`;
  const payload = {
    ownerId: userId,
    fullName: (profile.fullName || 'Candidate').trim().slice(0, 120),
    email: profile.email.trim().slice(0, 160),
    phone: (profile.phone || '').trim().slice(0, 40),
    currentLocation: (profile.currentLocation || '').trim().slice(0, 120),
    preferredLocations: (profile.preferredLocations || '').trim().slice(0, 240),
    willingToRelocate: Boolean(profile.willingToRelocate),
    headline: (profile.headline || '').trim().slice(0, 180),
    summary: (profile.summary || '').trim().slice(0, 3000),
    totalExperienceYears: Math.min(60, Math.max(0, Number(profile.totalExperienceYears) || 0)),
    currentCompany: (profile.currentCompany || '').trim().slice(0, 120),
    currentTitle: (profile.currentTitle || '').trim().slice(0, 120),
    currentCtc: (profile.currentCtc || '').trim().slice(0, 60),
    expectedCtc: (profile.expectedCtc || '').trim().slice(0, 60),
    noticePeriodDays: Math.min(365, Math.max(0, Number(profile.noticePeriodDays) || 0)),
    currency: profile.currency,
    workAuthorization: (profile.workAuthorization || '').trim().slice(0, 160),
    requiresSponsorship: Boolean(profile.requiresSponsorship),
    highestDegree: (profile.highestDegree || '').trim().slice(0, 140),
    university: (profile.university || '').trim().slice(0, 160),
    graduationYear: (profile.graduationYear || '').trim().slice(0, 10),
    linkedinUrl: sanitizeUrl(profile.linkedinUrl || '').slice(0, 300),
    naukriUrl: sanitizeUrl(profile.naukriUrl || '').slice(0, 300),
    indeedUrl: sanitizeUrl(profile.indeedUrl || '').slice(0, 300),
    githubUrl: sanitizeUrl(profile.githubUrl || '').slice(0, 300),
    portfolioUrl: sanitizeUrl(profile.portfolioUrl || '').slice(0, 300),
    resumeFileName: (profile.resumeFileName || '').trim().slice(0, 180),
    resumeUrl: sanitizeUrl(profile.resumeUrl || '').slice(0, 400),
    resumeText: (profile.resumeText || '').slice(0, 12000),
    skillsText: (profile.skillsText || '').trim().slice(0, 1000),
    defaultCoverLetter: (profile.defaultCoverLetter || '').slice(0, 4000),
    autoPauseBeforeSubmit: Boolean(profile.autoPauseBeforeSubmit),
    updatedAt: serverTimestamp(),
  };

  try {
    const ref = doc(db, 'users', userId, 'profile', 'main');
    if (isExisting) {
      await updateDoc(ref, payload);
    } else {
      await setDoc(ref, { ...payload, createdAt: serverTimestamp() });
    }
  } catch (err) {
    handleFirestoreError(err, isExisting ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export async function fetchQABank(userId: string): Promise<ScreeningQA[]> {
  const path = `users/${userId}/qaBank`;
  try {
    const q = query(collection(db, 'users', userId, 'qaBank'), limit(100));
    const snap = await withOfflineRetry(() => getDocs(q));
    return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<ScreeningQA, 'id'>) }));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function saveQAEntry(
  userId: string,
  entry: { question: string; keywords: string; answer: string; platformScope: PlatformScope },
  existingId?: string
): Promise<string> {
  const id = existingId || makeId('qa');
  const path = `users/${userId}/qaBank/${id}`;
  const data = {
    question: entry.question.trim().slice(0, 300),
    keywords: entry.keywords.trim().slice(0, 200),
    answer: entry.answer.trim().slice(0, 2000),
    platformScope: entry.platformScope,
    updatedAt: serverTimestamp(),
  };
  try {
    const ref = doc(db, 'users', userId, 'qaBank', id);
    if (existingId) {
      await updateDoc(ref, data);
    } else {
      await setDoc(ref, { ...data, ownerId: userId, createdAt: serverTimestamp() });
    }
    return id;
  } catch (err) {
    handleFirestoreError(err, existingId ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export async function deleteQAEntry(userId: string, qaId: string): Promise<void> {
  const path = `users/${userId}/qaBank/${qaId}`;
  try {
    await deleteDoc(doc(db, 'users', userId, 'qaBank', qaId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function logApplicationEvent(
  userId: string,
  appId: string,
  eventType: ApplicationEventType,
  summary: string,
  detail = ''
): Promise<void> {
  const eventId = makeId('ev');
  const path = `users/${userId}/applications/${appId}/events/${eventId}`;
  try {
    await setDoc(doc(db, 'users', userId, 'applications', appId, 'events', eventId), {
      ownerId: userId,
      applicationId: appId,
      eventType,
      summary: summary.slice(0, 300),
      detail: detail.slice(0, 800),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function fetchApplicationEvents(
  userId: string,
  appId: string
): Promise<ApplicationEvent[]> {
  const path = `users/${userId}/applications/${appId}/events`;
  try {
    const q = query(
      collection(db, 'users', userId, 'applications', appId, 'events'),
      orderBy('createdAt', 'desc'),
      limit(40)
    );
    const snap = await withOfflineRetry(() => getDocs(q));
    return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<ApplicationEvent, 'id'>) }));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function createApplication(
  userId: string,
  input: {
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
    priority: ApplicationPriority;
    filledFields: FilledField[];
    status?: 'draft' | 'pending_approval';
  }
): Promise<string> {
  const appId = makeId('app');
  const path = `users/${userId}/applications/${appId}`;
  const cleanedFields = cleanFilledFields(input.filledFields);
  const { totalFieldsCount, completedFieldsCount } = computeFieldCounts(cleanedFields);

  try {
    await setDoc(doc(db, 'users', userId, 'applications', appId), {
      ownerId: userId,
      company: input.company.trim().slice(0, 140),
      role: input.role.trim().slice(0, 180),
      platform: input.platform,
      applyMode: input.applyMode,
      atsProvider: (input.atsProvider || '').trim().slice(0, 60),
      jobUrl: input.jobUrl.trim().slice(0, 600),
      location: (input.location || '').trim().slice(0, 140),
      workplaceType: input.workplaceType,
      salaryRange: (input.salaryRange || '').trim().slice(0, 100),
      jobDescription: (input.jobDescription || '').slice(0, 8000),
      coverLetter: (input.coverLetter || '').slice(0, 4000),
      status: input.status || 'pending_approval',
      priority: input.priority,
      filledFields: cleanedFields,
      totalFieldsCount,
      completedFieldsCount,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await logApplicationEvent(
      userId,
      appId,
      'created',
      `Added ${input.role} at ${input.company}`,
      `Auto-filled ${completedFieldsCount}/${totalFieldsCount} fields via ${input.atsProvider || input.platform}.`
    );
    return appId;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function approveApplication(
  userId: string,
  appId: string,
  fields: FilledField[],
  coverLetter: string,
  approvalNote: string
): Promise<void> {
  const path = `users/${userId}/applications/${appId}`;
  const cleanedFields = cleanFilledFields(fields);
  const { totalFieldsCount, completedFieldsCount } = computeFieldCounts(cleanedFields);
  try {
    await updateDoc(doc(db, 'users', userId, 'applications', appId), {
      status: 'approved',
      filledFields: cleanedFields,
      totalFieldsCount,
      completedFieldsCount,
      coverLetter: coverLetter.slice(0, 4000),
      approvalNote: approvalNote.trim().slice(0, 600),
      approvedByUid: userId,
      approvedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await logApplicationEvent(
      userId,
      appId,
      'approved',
      'Pre-submit approval granted',
      approvalNote.trim() || `Verified ${completedFieldsCount}/${totalFieldsCount} filled fields.`
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function requestApplicationChanges(
  userId: string,
  appId: string,
  approvalNote: string
): Promise<void> {
  const path = `users/${userId}/applications/${appId}`;
  try {
    await updateDoc(doc(db, 'users', userId, 'applications', appId), {
      status: 'changes_requested',
      approvalNote: approvalNote.trim().slice(0, 600),
      updatedAt: serverTimestamp(),
    });
    await logApplicationEvent(
      userId,
      appId,
      'changes_requested',
      'Held for edits before submission',
      approvalNote.trim() || 'Marked as needing review.'
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function updateApplicationFieldsDraft(
  userId: string,
  appId: string,
  fields: FilledField[],
  coverLetter: string,
  status: 'draft' | 'pending_approval' | 'changes_requested' = 'pending_approval'
): Promise<void> {
  const path = `users/${userId}/applications/${appId}`;
  const cleanedFields = cleanFilledFields(fields);
  const { totalFieldsCount, completedFieldsCount } = computeFieldCounts(cleanedFields);
  try {
    await updateDoc(doc(db, 'users', userId, 'applications', appId), {
      filledFields: cleanedFields,
      totalFieldsCount,
      completedFieldsCount,
      coverLetter: coverLetter.slice(0, 4000),
      status,
      updatedAt: serverTimestamp(),
    });
    await logApplicationEvent(
      userId,
      appId,
      'edited',
      'Updated auto-filled form answers',
      `Saved ${completedFieldsCount}/${totalFieldsCount} completed fields.`
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function markApplicationSubmitted(
  userId: string,
  appId: string,
  confirmationRef: string,
  notes: string
): Promise<void> {
  const path = `users/${userId}/applications/${appId}`;
  try {
    await updateDoc(doc(db, 'users', userId, 'applications', appId), {
      status: 'submitted',
      submittedAt: serverTimestamp(),
      confirmationRef: confirmationRef.trim().slice(0, 160),
      notes: notes.trim().slice(0, 2000),
      updatedAt: serverTimestamp(),
    });
    await logApplicationEvent(
      userId,
      appId,
      'submitted',
      'Application marked as submitted',
      confirmationRef.trim() ? `Ref: ${confirmationRef.trim()}` : 'Confirmed after pre-submit approval.'
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function updatePostSubmitStatus(
  userId: string,
  appId: string,
  nextStatus: ApplicationStatus,
  notes: string,
  followUpDate: string,
  confirmationRef = ''
): Promise<void> {
  const path = `users/${userId}/applications/${appId}`;
  try {
    await updateDoc(doc(db, 'users', userId, 'applications', appId), {
      status: nextStatus,
      notes: notes.trim().slice(0, 2000),
      followUpDate: followUpDate.trim().slice(0, 40),
      confirmationRef: confirmationRef.trim().slice(0, 160),
      updatedAt: serverTimestamp(),
    });
    await logApplicationEvent(
      userId,
      appId,
      'status_changed',
      `Status updated to ${nextStatus.replace(/_/g, ' ')}`,
      notes.trim().slice(0, 240)
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function withdrawApplication(
  userId: string,
  appId: string,
  reason: string
): Promise<void> {
  const path = `users/${userId}/applications/${appId}`;
  try {
    await updateDoc(doc(db, 'users', userId, 'applications', appId), {
      status: 'withdrawn',
      notes: reason.trim().slice(0, 2000),
      updatedAt: serverTimestamp(),
    });
    await logApplicationEvent(userId, appId, 'status_changed', 'Application withdrawn', reason.trim());
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteApplication(userId: string, appId: string): Promise<void> {
  const path = `users/${userId}/applications/${appId}`;
  try {
    await deleteDoc(doc(db, 'users', userId, 'applications', appId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function recordAutomationRun(
  userId: string,
  run: {
    label: string;
    runType: AutomationRun['runType'];
    applicationCount: number;
    platformsSummary: string;
    pauseBeforeSubmit: boolean;
  }
): Promise<void> {
  const id = makeId('run');
  const path = `users/${userId}/runs/${id}`;
  try {
    await setDoc(doc(db, 'users', userId, 'runs', id), {
      ownerId: userId,
      label: run.label.slice(0, 140),
      runType: run.runType,
      applicationCount: Math.max(1, Math.min(100, run.applicationCount)),
      platformsSummary: run.platformsSummary.slice(0, 200),
      pauseBeforeSubmit: Boolean(run.pauseBeforeSubmit),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function seedSampleQueue(
  userId: string,
  profile: CandidateProfile | null,
  qaBank: ScreeningQA[]
): Promise<number> {
  const batch = writeBatch(db);
  const path = `users/${userId}/applications`;

  try {
    // Add default Q&A entries only if bank is empty
    if (qaBank.length === 0) {
      for (const qa of DEFAULT_QA_SEEDS) {
        const qaId = makeId('qa');
        batch.set(doc(db, 'users', userId, 'qaBank', qaId), {
          ownerId: userId,
          question: qa.question,
          keywords: qa.keywords,
          answer: qa.answer,
          platformScope: qa.platformScope,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    }

    for (const sample of SAMPLE_JOBS) {
      const appId = makeId('app');
      const filledFields = cleanFilledFields(
        buildAutoFilledFields(
          sample.platform,
          sample.applyMode,
          profile,
          qaBank,
          sample.customQuestions
        )
      );
      const { totalFieldsCount, completedFieldsCount } = computeFieldCounts(filledFields);
      const coverLetter = buildTailoredCoverLetter(sample.company, sample.role, profile);

      batch.set(doc(db, 'users', userId, 'applications', appId), {
        ownerId: userId,
        company: sample.company,
        role: sample.role,
        platform: sample.platform,
        applyMode: sample.applyMode,
        atsProvider: sample.atsProvider,
        jobUrl: sample.jobUrl,
        location: sample.location,
        workplaceType: sample.workplaceType,
        salaryRange: sample.salaryRange,
        jobDescription: sample.jobDescription,
        coverLetter,
        status: 'pending_approval',
        priority: sample.priority,
        filledFields,
        totalFieldsCount,
        completedFieldsCount,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    await batch.commit();
    return SAMPLE_JOBS.length;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}
