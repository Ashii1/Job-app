import { useEffect, useMemo, useState } from 'react';
import { Download, ExternalLink, Search, Trash2, X } from 'lucide-react';
import {
  formatFirestoreDateTime,
  formatFirestoreTimestamp,
  isSafeHttpUrl,
} from '../lib/autoFill';
import {
  deleteApplication,
  fetchApplicationEvents,
  markApplicationSubmitted,
  updatePostSubmitStatus,
} from '../lib/firestoreService';
import {
  type ApplicationEvent,
  type ApplicationStatus,
  type ApplyMode,
  APPLY_MODE_LABELS,
  type JobApplication,
  type JobPlatform,
  PLATFORM_LABELS,
  POST_SUBMIT_STATUSES,
  STATUS_COLORS,
  STATUS_LABELS,
} from '../types';

interface ApplicationsViewProps {
  userId: string;
  applications: JobApplication[];
  initialSelectedApp: JobApplication | null;
  onClearInitialSelected: () => void;
  onRefresh: () => Promise<void>;
  onJumpToApproval: (appId: string) => void;
}

export function ApplicationsView({
  userId,
  applications,
  initialSelectedApp,
  onClearInitialSelected,
  onRefresh,
  onJumpToApproval,
}: ApplicationsViewProps) {
  const [search, setSearch] = useState('');
  const [platformFilter, setPlatformFilter] = useState<'all' | JobPlatform>('all');
  const [modeFilter, setModeFilter] = useState<'all' | ApplyMode>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | ApplicationStatus>('all');

  const [selected, setSelected] = useState<JobApplication | null>(initialSelectedApp);
  const [events, setEvents] = useState<ApplicationEvent[]>([]);
  const [loadingEvents, setLoadingEvents] = useState(false);

  const [nextStatus, setNextStatus] = useState<ApplicationStatus>('submitted');
  const [confRef, setConfRef] = useState('');
  const [followUpDate, setFollowUpDate] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [drawerMsg, setDrawerMsg] = useState('');

  useEffect(() => {
    if (initialSelectedApp) {
      setSelected(initialSelectedApp);
      onClearInitialSelected();
    }
  }, [initialSelectedApp, onClearInitialSelected]);

  useEffect(() => {
    if (!selected) return;
    setDrawerMsg('');
    setLoadingEvents(true);
    fetchApplicationEvents(userId, selected.id)
      .then(setEvents)
      .catch(() => setEvents([]))
      .finally(() => setLoadingEvents(false));
  }, [selected?.id, userId]);

  useEffect(() => {
    if (!selected) return;
    const latest = applications.find((a) => a.id === selected.id);
    if (latest) {
      setSelected(latest);
      setNextStatus(latest.status);
      setConfRef(latest.confirmationRef || '');
      setFollowUpDate(latest.followUpDate || '');
      setNotes(latest.notes || '');
    }
  }, [applications, selected?.id]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return applications.filter((a) => {
      if (platformFilter !== 'all' && a.platform !== platformFilter) return false;
      if (modeFilter !== 'all' && a.applyMode !== modeFilter) return false;
      if (statusFilter !== 'all' && a.status !== statusFilter) return false;
      if (q) {
        const hay = `${a.company} ${a.role} ${a.location} ${a.atsProvider}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [applications, search, platformFilter, modeFilter, statusFilter]);

  const handleExportCsv = () => {
    const header = ['Company', 'Role', 'Platform', 'Mode', 'ATS', 'Status', 'Fields Filled', 'Location', 'Salary', 'Confirmation Ref', 'Job URL'];
    const rows = filtered.map((a) => [
      a.company,
      a.role,
      PLATFORM_LABELS[a.platform],
      APPLY_MODE_LABELS[a.applyMode],
      a.atsProvider,
      STATUS_LABELS[a.status],
      `${a.completedFieldsCount}/${a.totalFieldsCount}`,
      a.location,
      a.salaryRange,
      a.confirmationRef || '',
      a.jobUrl,
    ]);
    const csv = [header, ...rows]
      .map((row) => row.map((cell) => `"${String(cell || '').replace(/"/g, '""')}"`).join(','))
      .join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `applypilot-applications-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const handleMarkSubmitted = async () => {
    if (!selected || selected.status !== 'approved') return;
    setBusy(true);
    setDrawerMsg('');
    try {
      await markApplicationSubmitted(userId, selected.id, confRef, notes);
      await onRefresh();
      const updatedEvents = await fetchApplicationEvents(userId, selected.id);
      setEvents(updatedEvents);
      setDrawerMsg('Marked as submitted.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveStatusUpdate = async () => {
    if (!selected) return;
    setBusy(true);
    setDrawerMsg('');
    try {
      await updatePostSubmitStatus(userId, selected.id, nextStatus, notes, followUpDate, confRef);
      await onRefresh();
      const updatedEvents = await fetchApplicationEvents(userId, selected.id);
      setEvents(updatedEvents);
      setDrawerMsg('Updated application status.');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!selected) return;
    setBusy(true);
    try {
      await deleteApplication(userId, selected.id);
      setSelected(null);
      await onRefresh();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Filter Toolbar */}
      <div className="bg-white border border-[#E2E8F0] rounded-lg p-4 flex flex-col xl:flex-row xl:items-center xl:justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-[240px]">
            <Search className="w-4 h-4 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              className="w-full pl-9 pr-3 py-1.5 text-sm border border-[#CBD5E1] rounded-md text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
              placeholder="Search company, role, location..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          <div className="inline-flex items-center gap-1 p-1 bg-[#F1F5F9] rounded-md">
            {(['all', 'naukri', 'linkedin', 'indeed', 'company'] as const).map((pf) => (
              <button
                key={pf}
                type="button"
                onClick={() => setPlatformFilter(pf)}
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                  platformFilter === pf ? 'bg-white text-[#0F172A] shadow-sm' : 'text-[#475569] hover:text-[#0F172A]'
                }`}
              >
                {pf === 'all' ? 'All sites' : pf === 'company' ? 'Company' : PLATFORM_LABELS[pf]}
              </button>
            ))}
          </div>

          <select
            className="px-3 py-1.5 text-xs border border-[#CBD5E1] rounded-md bg-white text-[#0F172A]"
            value={modeFilter}
            onChange={(e) => setModeFilter(e.target.value as 'all' | ApplyMode)}
          >
            <option value="all">All modes</option>
            <option value="easy_apply">Easy Apply</option>
            <option value="company_website">Company Website</option>
          </select>

          <select
            className="px-3 py-1.5 text-xs border border-[#CBD5E1] rounded-md bg-white text-[#0F172A]"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'all' | ApplicationStatus)}
          >
            <option value="all">All statuses</option>
            {(Object.keys(STATUS_LABELS) as ApplicationStatus[]).map((st) => (
              <option key={st} value={st}>
                {STATUS_LABELS[st]}
              </option>
            ))}
          </select>
        </div>

        <button
          type="button"
          onClick={handleExportCsv}
          disabled={filtered.length === 0}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium bg-white border border-[#CBD5E1] text-[#0F172A] rounded-md hover:bg-[#F8FAFC] disabled:opacity-50 whitespace-nowrap shrink-0 self-start xl:self-auto"
        >
          <Download className="w-3.5 h-3.5" />
          Export CSV
        </button>
      </div>

      {/* Table */}
      <div className="bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E2E8F0] text-xs font-medium text-[#64748B] bg-[#F8FAFC]/70">
                <th className="py-2.5 px-5">Role & company</th>
                <th className="py-2.5 px-4">Platform & mode</th>
                <th className="py-2.5 px-4">Status</th>
                <th className="py-2.5 px-4 text-right">Fields</th>
                <th className="py-2.5 px-4">Follow-up</th>
                <th className="py-2.5 px-5 text-right">Updated</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0] text-sm">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-sm text-[#64748B]">
                    No applications match the current filters.
                  </td>
                </tr>
              ) : (
                filtered.map((app) => (
                  <tr
                    key={app.id}
                    onClick={() => setSelected(app)}
                    className="hover:bg-[#F8FAFC] cursor-pointer transition-colors"
                  >
                    <td className="py-3 px-5">
                      <p className="font-medium text-[#0F172A] truncate max-w-xs">{app.role}</p>
                      <p className="text-xs text-[#64748B] truncate max-w-xs">
                        {app.company}
                        {app.location ? ` · ${app.location}` : ''}
                      </p>
                    </td>
                    <td className="py-3 px-4 text-xs text-[#475569] whitespace-nowrap">
                      {PLATFORM_LABELS[app.platform]} · {APPLY_MODE_LABELS[app.applyMode]}
                    </td>
                    <td className={`py-3 px-4 text-xs font-medium whitespace-nowrap ${STATUS_COLORS[app.status]}`}>
                      {STATUS_LABELS[app.status]}
                    </td>
                    <td className="py-3 px-4 text-xs font-mono tabular-nums text-[#334155] text-right whitespace-nowrap">
                      {app.completedFieldsCount}/{app.totalFieldsCount}
                    </td>
                    <td className="py-3 px-4 text-xs text-[#64748B] whitespace-nowrap tabular-nums">
                      {app.followUpDate || '—'}
                    </td>
                    <td className="py-3 px-5 text-xs text-[#64748B] text-right whitespace-nowrap tabular-nums">
                      {formatFirestoreTimestamp(app.updatedAt)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Detail Slide-over Drawer */}
      {selected && (
        <div className="fixed inset-0 z-50 bg-[#0F172A]/35 flex justify-end">
          <div className="bg-white w-full max-w-xl h-full border-l border-[#E2E8F0] flex flex-col overflow-hidden">
            <div className="px-6 py-4 border-b border-[#E2E8F0] flex items-start justify-between gap-4">
              <div className="min-w-0">
                <p className="text-xs text-[#64748B]">
                  {PLATFORM_LABELS[selected.platform]} · {APPLY_MODE_LABELS[selected.applyMode]} · {selected.atsProvider}
                </p>
                <h3 className="text-lg font-semibold text-[#0F172A] mt-0.5 truncate">{selected.role}</h3>
                <p className="text-sm text-[#475569]">{selected.company}</p>
              </div>
              <button
                type="button"
                onClick={() => setSelected(null)}
                className="p-1.5 text-[#64748B] hover:text-[#0F172A]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-6 space-y-6">
              {drawerMsg && (
                <div className="px-3.5 py-2.5 bg-[#EFF6FF] border border-[#BFDBFE] rounded-md text-xs text-[#1E40AF]">
                  {drawerMsg}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#E2E8F0]">
                <div>
                  <p className="text-xs text-[#64748B]">Current status</p>
                  <p className={`text-sm font-semibold mt-0.5 ${STATUS_COLORS[selected.status]}`}>
                    {STATUS_LABELS[selected.status]}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {['draft', 'pending_approval', 'changes_requested'].includes(selected.status) && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelected(null);
                        onJumpToApproval(selected.id);
                      }}
                      className="px-3.5 py-1.5 text-xs font-medium bg-[#1D4ED8] text-white rounded-md hover:bg-[#1E40AF] whitespace-nowrap"
                    >
                      Open in approval studio
                    </button>
                  )}
                  {isSafeHttpUrl(selected.jobUrl) && (
                    <a
                      href={selected.jobUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-[#CBD5E1] rounded-md text-[#0F172A] hover:bg-[#F8FAFC] whitespace-nowrap"
                    >
                      Posting
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}
                </div>
              </div>

              {/* Status actions */}
              {selected.status === 'approved' && (
                <div className="p-4 bg-[#EFF6FF]/60 border border-[#BFDBFE] rounded-md space-y-3">
                  <p className="text-sm font-semibold text-[#0F172A]">Ready to submit</p>
                  <p className="text-xs text-[#475569]">
                    Approved on {formatFirestoreDateTime(selected.approvedAt)}. After completing submission via the Automation Runner or browser, record confirmation below.
                  </p>
                  <input
                    className="w-full px-3 py-2 text-sm bg-white border border-[#CBD5E1] rounded-md"
                    placeholder="Confirmation ID or receipt note (optional)"
                    value={confRef}
                    onChange={(e) => setConfRef(e.target.value)}
                  />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleMarkSubmitted}
                    className="px-4 py-2 text-xs font-medium bg-[#1D4ED8] text-white rounded-md hover:bg-[#1E40AF] disabled:opacity-60 whitespace-nowrap"
                  >
                    Mark as submitted
                  </button>
                </div>
              )}

              {POST_SUBMIT_STATUSES.includes(selected.status) && selected.status !== 'withdrawn' && (
                <div className="space-y-3">
                  <h4 className="text-sm font-semibold text-[#0F172A]">Track progress</h4>
                  <div className="grid sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-[#334155] mb-1">Stage</label>
                      <select
                        className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-md bg-white"
                        value={nextStatus}
                        onChange={(e) => setNextStatus(e.target.value as ApplicationStatus)}
                      >
                        {POST_SUBMIT_STATUSES.map((st) => (
                          <option key={st} value={st}>
                            {STATUS_LABELS[st]}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-[#334155] mb-1">Follow-up date</label>
                      <input
                        type="date"
                        className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-md bg-white"
                        value={followUpDate}
                        onChange={(e) => setFollowUpDate(e.target.value)}
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[#334155] mb-1">Confirmation reference</label>
                    <input
                      className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-md bg-white font-mono text-xs"
                      value={confRef}
                      onChange={(e) => setConfRef(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[#334155] mb-1">Interview / recruiter notes</label>
                    <textarea
                      rows={3}
                      className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-md bg-white"
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                    />
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleSaveStatusUpdate}
                    className="px-4 py-2 text-xs font-medium bg-[#0F172A] text-white rounded-md hover:bg-[#1E293B] disabled:opacity-60 whitespace-nowrap"
                  >
                    Save status update
                  </button>
                </div>
              )}

              {/* Filled fields snapshot */}
              <div>
                <h4 className="text-sm font-semibold text-[#0F172A] mb-2">
                  Application fields ({selected.completedFieldsCount}/{selected.totalFieldsCount})
                </h4>
                <div className="divide-y divide-[#E2E8F0] border border-[#E2E8F0] rounded-md">
                  {selected.filledFields.map((f) => (
                    <div key={f.key} className="px-3.5 py-2.5">
                      <p className="text-xs text-[#64748B]">{f.label}</p>
                      <p className="text-xs text-[#0F172A] mt-0.5 break-words">{f.value || '—'}</p>
                    </div>
                  ))}
                </div>
              </div>

              {/* Chronological Audit Trail */}
              <div>
                <h4 className="text-sm font-semibold text-[#0F172A] mb-2">Activity history</h4>
                {loadingEvents ? (
                  <p className="text-xs text-[#64748B]">Loading history...</p>
                ) : events.length === 0 ? (
                  <p className="text-xs text-[#64748B]">No events recorded yet.</p>
                ) : (
                  <div className="divide-y divide-[#E2E8F0] border border-[#E2E8F0] rounded-md">
                    {events.map((ev) => (
                      <div key={ev.id} className="px-3.5 py-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <p className="text-xs font-medium text-[#0F172A]">{ev.summary}</p>
                          <span className="text-[11px] text-[#64748B] tabular-nums whitespace-nowrap">
                            {formatFirestoreDateTime(ev.createdAt)}
                          </span>
                        </div>
                        {ev.detail && <p className="text-xs text-[#475569] mt-0.5">{ev.detail}</p>}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="px-6 py-3.5 border-t border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-between">
              <button
                type="button"
                disabled={busy}
                onClick={handleDelete}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-[#B91C1C] hover:underline whitespace-nowrap"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Delete record
              </button>
              <button
                type="button"
                onClick={() => setSelected(null)}
                className="px-4 py-1.5 text-xs font-medium bg-white border border-[#CBD5E1] text-[#0F172A] rounded-md hover:bg-[#F1F5F9] whitespace-nowrap"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
