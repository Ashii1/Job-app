import { useState } from 'react';
import { Check, Copy, Download, ExternalLink, Share2, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

export function PWAInstallButton() {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  if (isInstalled) return null;

  const appUrl =
    typeof window !== 'undefined'
      ? window.location.origin
      : 'https://ais-pre-32qvvhw7bbanmewfou3ran-675479907875.asia-southeast1.run.app';

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(appUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked in restricted iframe
    }
  };

  const handleShareLink = async () => {
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: 'ApplyPilot Mobile App',
          text: 'Open ApplyPilot on your phone and tap Add to Home Screen.',
          url: appUrl,
        });
        return;
      } catch {
        // User cancelled share sheet
      }
    }
    await handleCopyLink();
  };

  const handlePrimaryClick = async () => {
    if (isInstallable) {
      await install();
      return;
    }
    setOpen(true);
  };

  return (
    <>
      <button
        type="button"
        onClick={() => void handlePrimaryClick()}
        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-[#CBD5E1] text-[#0F172A] rounded-md hover:border-[#1D4ED8] hover:text-[#1D4ED8] transition-colors whitespace-nowrap shrink-0"
      >
        <Smartphone className="w-3.5 h-3.5" />
        <span className="hidden sm:inline">{isInstallable ? 'Install App' : 'Get Mobile App'}</span>
        <span className="sm:hidden">{isInstallable ? 'Install' : 'App'}</span>
      </button>

      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#0F172A]/40 p-4">
          <div className="w-full max-w-md rounded-lg bg-white border border-[#E2E8F0] p-6 space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold text-[#0F172A]">
                  Install ApplyPilot on Your Phone
                </h3>
                <p className="text-xs text-[#64748B] mt-1">
                  Works directly as a full-screen mobile app on Android and iPhone with no APK or App Store required.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="p-1 text-[#64748B] hover:text-[#0F172A]"
                aria-label="Close install guide"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {isInstallable && (
              <button
                type="button"
                onClick={() => void install().then((ok) => { if (ok) setOpen(false); })}
                className="w-full inline-flex items-center justify-center gap-2 py-2.5 text-sm font-medium bg-[#1D4ED8] text-white rounded-md hover:bg-[#1E40AF]"
              >
                <Download className="w-4 h-4" />
                Install App Now
              </button>
            )}

            <div className="space-y-3 text-xs text-[#334155]">
              <div className="p-3.5 bg-[#F8FAFC] border border-[#E2E8F0] rounded-md space-y-1">
                <p className="font-semibold text-[#0F172A]">Android (Chrome)</p>
                <ol className="list-decimal pl-4 space-y-1 text-[#475569]">
                  <li>Open the app link below in <strong>Chrome</strong> on your phone.</li>
                  <li>Tap the <strong>⋮ menu</strong> at top-right.</li>
                  <li>Tap <strong>Install app</strong> (or <strong>Add to Home screen</strong>).</li>
                </ol>
              </div>

              <div className="p-3.5 bg-[#F8FAFC] border border-[#E2E8F0] rounded-md space-y-1">
                <p className="font-semibold text-[#0F172A]">
                  iPhone / iPad (Safari){isIOS ? ' — Your Device' : ''}
                </p>
                <ol className="list-decimal pl-4 space-y-1 text-[#475569]">
                  <li>Open the app link below in <strong>Safari</strong>.</li>
                  <li>Tap the <strong>Share</strong> icon in the toolbar.</li>
                  <li>Scroll down and tap <strong>Add to Home Screen</strong>.</li>
                </ol>
              </div>

              <div className="p-3.5 bg-[#F8FAFC] border border-[#E2E8F0] rounded-md space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="font-semibold text-[#0F172A]">Package as Android APK</p>
                  <a
                    href="https://www.pwabuilder.com/"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-[#1D4ED8] hover:text-[#1E40AF] whitespace-nowrap"
                  >
                    Open PWABuilder
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
                <p className="text-[#475569] leading-relaxed">
                  Paste your published HTTPS URL into <strong>PWABuilder</strong>, then pick <strong>Android → Download APK</strong>. Note: an APK wrapper installs the app icon, but still cannot tap inside Naukri/LinkedIn/Indeed without the Browser Worker.
                </p>
              </div>
            </div>

            <div className="space-y-2 pt-1 border-t border-[#E2E8F0]">
              <p className="text-[11px] font-medium text-[#64748B]">Mobile app link</p>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  readOnly
                  value={appUrl}
                  className="flex-1 px-3 py-2 text-xs font-mono bg-[#F8FAFC] border border-[#CBD5E1] rounded-md text-[#0F172A] min-w-0"
                />
                <button
                  type="button"
                  onClick={() => void handleCopyLink()}
                  className="inline-flex items-center gap-1 px-3 py-2 text-xs font-medium bg-white border border-[#CBD5E1] text-[#0F172A] rounded-md hover:bg-[#F8FAFC] shrink-0"
                >
                  {copied ? <Check className="w-3.5 h-3.5 text-[#15803D]" /> : <Copy className="w-3.5 h-3.5" />}
                  {copied ? 'Copied' : 'Copy'}
                </button>
              </div>
              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => void handleShareLink()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-[#1D4ED8] text-white rounded-md hover:bg-[#1E40AF]"
                >
                  <Share2 className="w-3.5 h-3.5" />
                  Send to Phone
                </button>
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  className="px-4 py-2 text-xs font-medium text-[#475569] hover:text-[#0F172A]"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
