import { useState } from 'react';
import { ArrowRight, CheckCircle2, FileCheck2, ShieldCheck } from 'lucide-react';
import { signInWithPopup } from 'firebase/auth';
import { auth, googleProvider } from '../lib/firebase';

const HERO_IMAGE = '/src/assets/images/career_desk_hero_1798358977979.jpg';

export function AuthGate() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [imgFailed, setImgFailed] = useState(false);

  const handleSignIn = async () => {
    setError('');
    setLoading(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Sign-in was cancelled or blocked.';
      setError(msg.includes('popup-closed') ? 'Sign-in popup was closed before completing.' : msg);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] grid lg:grid-cols-12 items-stretch">
      <div className="lg:col-span-6 flex flex-col justify-between p-8 sm:p-12 lg:p-16 bg-white border-r border-[#E2E8F0]">
        <div className="flex items-center justify-between">
          <span className="text-xl font-semibold tracking-tight text-[#0F172A] whitespace-nowrap shrink-0">
            ApplyPilot
          </span>
        </div>

        <div className="max-w-lg my-14">
          <p className="text-sm font-medium text-[#1D4ED8] mb-3">
            Naukri · LinkedIn · Indeed · Company Websites
          </p>
          <h1
            className="text-3xl sm:text-4xl font-semibold tracking-tight text-[#0F172A] leading-tight"
            style={{ textWrap: 'balance' }}
          >
            Auto-fill every job application. Approve before anything submits.
          </h1>
          <p className="text-[15px] leading-relaxed text-[#475569] mt-4">
            Keep one structured candidate profile, auto-populate Easy Apply and external company career forms accurately, inspect every field in a mandatory pre-submit review queue, and track every stage in one dashboard.
          </p>

          <div className="mt-8 space-y-3 border-t border-[#E2E8F0] pt-6">
            <div className="flex items-start gap-3 text-sm text-[#334155]">
              <FileCheck2 className="w-4 h-4 text-[#1D4ED8] shrink-0 mt-0.5" />
              <span>Maps profile details, CTC, notice period, resume, and screening answers across Easy Apply and ATS portals.</span>
            </div>
            <div className="flex items-start gap-3 text-sm text-[#334155]">
              <ShieldCheck className="w-4 h-4 text-[#1D4ED8] shrink-0 mt-0.5" />
              <span>Blocks submission until you explicitly review and approve every individual application.</span>
            </div>
            <div className="flex items-start gap-3 text-sm text-[#334155]">
              <CheckCircle2 className="w-4 h-4 text-[#1D4ED8] shrink-0 mt-0.5" />
              <span>Exports a ready-to-run local Playwright automation script that pauses right before clicking Submit.</span>
            </div>
          </div>

          <div className="mt-8">
            <button
              type="button"
              onClick={handleSignIn}
              disabled={loading}
              className="inline-flex items-center justify-center gap-2.5 px-6 py-3 bg-[#1D4ED8] text-white text-sm font-medium rounded-md hover:bg-[#1E40AF] transition-colors disabled:opacity-60 whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
            >
              <span>{loading ? 'Signing in...' : 'Continue with Google'}</span>
              <ArrowRight className="w-4 h-4" />
            </button>
            {error && <p className="text-sm text-[#B91C1C] mt-3">{error}</p>}
          </div>
        </div>

        <p className="text-xs text-[#64748B]">
          Your profile, resume details, and application history are isolated per account. ApplyPilot never stores your job-portal passwords.
        </p>
      </div>

      <div className="hidden lg:flex lg:col-span-6 relative bg-[#E2E8F0] overflow-hidden">
        {!imgFailed ? (
          <img
            src={HERO_IMAGE}
            alt="Minimalist desk prepared for focused job application review"
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="w-full h-full object-cover object-center"
          />
        ) : (
          <div className="w-full h-full bg-gradient-to-br from-[#0F172A] via-[#1E293B] to-[#334155] flex items-center justify-center p-12 text-white">
            <p className="text-xl font-medium">ApplyPilot Workspace</p>
          </div>
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-[#0F172A]/80 via-[#0F172A]/20 to-transparent flex flex-col justify-end p-12">
          <div className="max-w-md text-white">
            <p className="text-xs font-medium tracking-wide text-slate-200 mb-2">
              Approval-first workflow
            </p>
            <p className="text-xl font-medium leading-snug">
              Every field filled accurately from your Master Profile. Every application reviewed by you before it leaves your desk.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
