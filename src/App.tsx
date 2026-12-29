import { useCallback, useEffect, useState } from 'react';
import { onAuthStateChanged, signOut, type User } from 'firebase/auth';
import { collection, limit, orderBy, query, getDocs } from 'firebase/firestore';
import { BarChart3, Bot, CheckCircle2, FileText, LogOut } from 'lucide-react';
import { AIAgentView } from './components/AIAgentView';
import { ApplicationsView } from './components/ApplicationsView';
import { AuthGate } from './components/AuthGate';
import { IntelligenceHubView } from './components/IntelligenceHubView';
import { ErrorBoundary } from './components/ErrorBoundary';
import { OfflineIndicator } from './components/OfflineIndicator';
import { ProfileView } from './components/ProfileView';
import { PWAInstallButton } from './components/PWAInstallButton';
import {
  auth,
  db,
  handleFirestoreError,
  isOfflineError,
  OperationType,
  testConnection,
} from './lib/firebase';
import {
  fetchProfile,
  fetchQABank,
  saveProfile,
  withOfflineRetry,
} from './lib/firestoreService';
import { buildDefaultProfile } from './lib/sampleData';
import type {
  CandidateProfile,
  JobApplication,
  NavView,
  ScreeningQA,
} from './types';

const VIEW_TITLES: Record<NavView, string> = {
  agent: 'Agent',
  intelligence: 'Intelligence',
  jobs: 'Applied',
  profile: 'Resume',
};

function WorkspaceApp() {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [loadingData, setLoadingData] = useState(false);
  const [connectionError, setConnectionError] = useState<string | null>(null);

  const [view, setView] = useState<NavView>('agent');
  const [profile, setProfile] = useState<CandidateProfile | null>(null);
  const [qaBank, setQaBank] = useState<ScreeningQA[]>([]);
  const [applications, setApplications] = useState<JobApplication[]>([]);
  const [selectedDrawerApp, setSelectedDrawerApp] = useState<JobApplication | null>(null);

  const [agentToken, setAgentToken] = useState<string>(() => {
    try {
      return sessionStorage.getItem('applypilot_agent_token') || '';
    } catch {
      return '';
    }
  });

  useEffect(() => {
    const hash = window.location.hash || '';
    if (hash.includes('agent_token=')) {
      const params = new URLSearchParams(hash.replace(/^#/, ''));
      const tok = (params.get('agent_token') || '').trim();
      if (/^[a-f0-9]{16,128}$/i.test(tok)) {
        setAgentToken(tok);
        try {
          sessionStorage.setItem('applypilot_agent_token', tok);
        } catch {
          // ignore storage restrictions
        }
        setView('agent');
      }
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
  }, []);

  const handleSetAgentToken = useCallback((token: string) => {
    const clean = token.trim();
    setAgentToken(clean);
    try {
      if (clean) sessionStorage.setItem('applypilot_agent_token', clean);
      else sessionStorage.removeItem('applypilot_agent_token');
    } catch {
      // ignore storage restrictions
    }
  }, []);

  useEffect(() => {
    testConnection();
    const unsub = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
    });
    return unsub;
  }, []);

  const loadWorkspaceData = useCallback(
    async (uid: string, displayName: string | null, email: string | null) => {
      setLoadingData(true);
      setConnectionError(null);
      try {
        let existingProfile = await fetchProfile(uid);
        if (!existingProfile && email) {
          const defaults = buildDefaultProfile(uid, displayName, email);
          await saveProfile(uid, defaults, false);
          existingProfile = defaults;
        }
        setProfile(existingProfile);

        const [qaList, appsSnap] = await Promise.all([
          fetchQABank(uid),
          withOfflineRetry(() =>
            getDocs(
              query(
                collection(db, 'users', uid, 'applications'),
                orderBy('updatedAt', 'desc'),
                limit(100)
              )
            )
          ).catch((err) =>
            handleFirestoreError(err, OperationType.LIST, `users/${uid}/applications`)
          ),
        ]);

        setQaBank(qaList);
        setApplications(
          appsSnap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<JobApplication, 'id'>),
          }))
        );
      } catch (err) {
        if (isOfflineError(err)) {
          setConnectionError(
            'Could not reach the database right now. Check your internet connection and tap Retry.'
          );
        } else {
          setConnectionError(
            'Unable to load your saved workspace data. Please tap Retry.'
          );
        }
      } finally {
        setLoadingData(false);
      }
    },
    []
  );

  useEffect(() => {
    if (authReady && user) {
      loadWorkspaceData(user.uid, user.displayName, user.email);
    }
  }, [authReady, user, loadWorkspaceData]);

  useEffect(() => {
    if (!connectionError || !user) return;
    const handleBackOnline = () => {
      loadWorkspaceData(user.uid, user.displayName, user.email);
    };
    window.addEventListener('online', handleBackOnline);
    return () => window.removeEventListener('online', handleBackOnline);
  }, [connectionError, user, loadWorkspaceData]);

  const refreshData = useCallback(async () => {
    if (!user) return;
    try {
      const [qaList, appsSnap] = await Promise.all([
        fetchQABank(user.uid),
        withOfflineRetry(() =>
          getDocs(
            query(
              collection(db, 'users', user.uid, 'applications'),
              orderBy('updatedAt', 'desc'),
              limit(100)
            )
          )
        ).catch((err) =>
          handleFirestoreError(err, OperationType.LIST, `users/${user.uid}/applications`)
        ),
      ]);

      setQaBank(qaList);
      setApplications(
        appsSnap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<JobApplication, 'id'>),
        }))
      );
      setConnectionError(null);
    } catch (err) {
      if (isOfflineError(err)) {
        setConnectionError(
          'Could not refresh from the database right now. Showing last loaded data.'
        );
      } else {
        setConnectionError('Unable to refresh workspace data. Please tap Retry.');
      }
    }
  }, [user]);

  if (!authReady) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center">
        <p className="text-sm text-[#64748B]">Loading workspace...</p>
      </div>
    );
  }

  if (!user) {
    return <AuthGate />;
  }

  const submittedCount = applications.filter((a) =>
    ['submitted', 'screening', 'assessment', 'interview', 'offer'].includes(a.status)
  ).length;

  const navItems: Array<{
    id: NavView;
    label: string;
    shortLabel: string;
    icon: typeof Bot;
    count?: number;
  }> = [
    { id: 'agent', label: 'Agent', shortLabel: 'Agent', icon: Bot },
    { id: 'intelligence', label: 'Intelligence', shortLabel: 'Hub', icon: BarChart3 },
    {
      id: 'jobs',
      label: 'Applied',
      shortLabel: 'Applied',
      icon: CheckCircle2,
      count: submittedCount,
    },
    { id: 'profile', label: 'Resume', shortLabel: 'Resume', icon: FileText },
  ];

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-60 lg:flex-col lg:fixed lg:inset-y-0 bg-white border-r border-[#E2E8F0]">
        <div className="h-16 px-6 flex items-center border-b border-[#E2E8F0]">
          <span className="text-lg font-semibold tracking-tight text-[#0F172A] whitespace-nowrap">
            ApplyPilot
          </span>
        </div>

        <nav className="flex-1 p-3 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = view === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setView(item.id)}
                className={`w-full flex items-center justify-between px-3 py-2 text-sm rounded-md transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-[#EFF6FF] text-[#1D4ED8] font-medium'
                    : 'text-[#475569] hover:bg-[#F8FAFC] hover:text-[#0F172A]'
                }`}
              >
                <span className="inline-flex items-center gap-2.5">
                  <Icon className="w-4 h-4 shrink-0" />
                  {item.label}
                </span>
                {typeof item.count === 'number' && item.count > 0 && (
                  <span className="text-xs font-mono tabular-nums text-[#64748B]">
                    {item.count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-[#E2E8F0] space-y-3">
          <div className="min-w-0">
            <p className="text-xs font-medium text-[#0F172A] truncate">
              {profile?.fullName || user.displayName || 'Account'}
            </p>
            <p className="text-[11px] text-[#64748B] truncate">{user.email}</p>
          </div>
          <button
            type="button"
            onClick={() => signOut(auth)}
            className="inline-flex items-center gap-2 text-xs font-medium text-[#475569] hover:text-[#0F172A] whitespace-nowrap"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign out
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 lg:pl-60 min-w-0 flex flex-col">
        <header className="h-16 bg-white border-b border-[#E2E8F0] px-4 sm:px-8 flex items-center justify-between gap-4 sticky top-0 z-30">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="lg:hidden text-sm font-semibold text-[#1D4ED8] whitespace-nowrap">
              ApplyPilot
            </span>
            <span className="lg:hidden text-[#CBD5E1]">/</span>
            <h1 className="text-base font-semibold text-[#0F172A] truncate">
              {VIEW_TITLES[view]}
            </h1>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <PWAInstallButton />
            <button
              type="button"
              onClick={() => signOut(auth)}
              aria-label="Sign out"
              className="lg:hidden p-2 text-[#475569] hover:text-[#0F172A]"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 pb-24 sm:p-8 sm:pb-24 lg:pb-8 max-w-[1200px] w-full space-y-4">
          {connectionError && (
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-lg bg-[#FFFBEB] border border-[#FDE68A] text-xs text-[#92400E]">
              <span>{connectionError}</span>
              <button
                type="button"
                onClick={() => loadWorkspaceData(user.uid, user.displayName, user.email)}
                className="px-3 py-1.5 rounded-md bg-[#92400E] text-white font-medium hover:bg-[#78350F] transition-colors shrink-0"
              >
                Retry
              </button>
            </div>
          )}

          {loadingData && applications.length === 0 ? (
            <div className="space-y-4">
              <div className="h-20 bg-white border border-[#E2E8F0] rounded-lg animate-pulse" />
              <div className="h-64 bg-white border border-[#E2E8F0] rounded-lg animate-pulse" />
            </div>
          ) : (
            <>
              {view === 'agent' && (
                <AIAgentView
                  userId={user.uid}
                  profile={profile}
                  qaBank={qaBank}
                  applications={applications}
                  agentToken={agentToken}
                  onSetAgentToken={handleSetAgentToken}
                  onRefresh={refreshData}
                  onOpenProfile={() => setView('profile')}
                  onOpenJobs={() => setView('jobs')}
                />
              )}

              {view === 'intelligence' && (
                <IntelligenceHubView
                  userId={user.uid}
                  profile={profile}
                  qaBank={qaBank}
                  applications={applications}
                  onRefresh={refreshData}
                  onOpenProfile={() => setView('profile')}
                />
              )}

              {view === 'jobs' && (
                <ApplicationsView
                  userId={user.uid}
                  applications={applications}
                  initialSelectedApp={selectedDrawerApp}
                  onClearInitialSelected={() => setSelectedDrawerApp(null)}
                  onRefresh={refreshData}
                  onJumpToApproval={() => setView('agent')}
                />
              )}

              {view === 'profile' && (
                <ProfileView
                  userId={user.uid}
                  initialProfile={profile}
                  defaultEmail={user.email || ''}
                  defaultName={user.displayName || ''}
                  qaBank={qaBank}
                  onProfileSaved={(updated) => setProfile(updated)}
                  onQAChanged={refreshData}
                />
              )}
            </>
          )}
        </main>

        {/* Mobile Bottom Navigation Bar */}
        <nav
          aria-label="Mobile navigation"
          className="lg:hidden fixed bottom-0 inset-x-0 z-40 bg-white border-t border-[#E2E8F0] grid grid-cols-4 h-16 px-2"
        >
          {navItems.map((tab) => {
            const Icon = tab.icon;
            const active = view === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setView(tab.id)}
                className={`flex flex-col items-center justify-center gap-1 text-[11px] font-medium transition-colors ${
                  active ? 'text-[#1D4ED8]' : 'text-[#64748B]'
                }`}
              >
                <Icon className="w-5 h-5" />
                <span>{tab.shortLabel}</span>
              </button>
            );
          })}
        </nav>

        <OfflineIndicator />
      </div>
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <WorkspaceApp />
    </ErrorBoundary>
  );
}
