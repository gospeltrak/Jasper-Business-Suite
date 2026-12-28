import { useEffect, useRef, useState } from 'react';
import {
  Shield, ShieldAlert, ShieldCheck, Ban, RefreshCw, MapPin, ChevronDown,
  LockKeyhole, Database, Fingerprint, Code2, Globe, Clock, HardDrive, Layers,
  Wallet, FileLock2, Activity, ArrowUpRight,
} from 'lucide-react';
import {
  loadSecurityEvidence, loadSecurityEvents, loadIpBlocklist, blockIpAddress,
  unblockIpAddress, loadIpGeo, type SecurityEvidenceSummary, type SecurityThreatEvent, type BlockedIp,
} from '../utils/superAdminData';
import type { SuperAdminWorkspaceTab } from './SuperSaaSAdminView';

const checks = [
  { id: 'authentication', title: 'Authentication', icon: LockKeyhole },
  { id: 'database', title: 'Database security', icon: Database },
  { id: 'rls', title: 'RLS & tenant isolation', icon: Fingerprint },
  { id: 'api', title: 'API protection', icon: Code2 },
  { id: 'network', title: 'Network protection', icon: Globe },
  { id: 'sessions', title: 'Sessions', icon: Clock },
  { id: 'storage', title: 'Storage security', icon: HardDrive },
  { id: 'application', title: 'Application security', icon: Layers },
  { id: 'payments', title: 'Payment security', icon: Wallet },
  { id: 'admin', title: 'Admin security', icon: Shield },
  { id: 'data', title: 'Data protection', icon: FileLock2 },
  { id: 'threats', title: 'Threat monitoring', icon: Activity },
  { id: 'ip', title: 'IP control', icon: Ban },
] as const;
type CheckId = typeof checks[number]['id'];
type Geo = { city: string | null; region: string | null; country: string | null; isp: string | null } | null;
type Badge = { label: string; tone: 'neutral' | 'good' | 'warn' };
const unverified: Badge = { label: 'Not verified', tone: 'neutral' };
const EVENT_LABELS: Record<string, { label: string; tone: string }> = {
  super_admin_session_revoked_after_three_attempts: { label: 'Super Admin locked out (3 failed attempts)', tone: '#ef4444' },
  super_admin_mfa_rejected: { label: 'Super Admin verification code rejected', tone: '#f59e0b' },
  blocked_ip_attempt: { label: 'Blocked IP attempted access', tone: '#ef4444' },
  ip_blocked_by_admin: { label: 'IP blocked by administrator', tone: '#64748b' },
  ip_unblocked_by_admin: { label: 'IP unblocked by administrator', tone: '#64748b' },
};
const eventMeta = (eventType: string) => EVENT_LABELS[eventType] || { label: eventType.replace(/_/g, ' '), tone: '#64748b' };
const badgeClass = { neutral: 'text-slate-400 bg-slate-800', good: 'text-emerald-300 bg-emerald-500/10', warn: 'text-amber-300 bg-amber-500/10' };

function EvidenceBadge({ value }: { value: Badge }) {
  return <span className={`shrink-0 rounded-md px-2 py-1 text-[10px] font-medium ${badgeClass[value.tone]}`}>{value.label}</span>;
}
function Metric({ label, value }: { label: string; value: string | number }) {
  return <div className="min-w-0 rounded-lg border border-slate-800 bg-slate-950/50 px-3 py-2.5">
    <p className="text-lg font-semibold tabular-nums text-white leading-tight break-words">{value}</p>
    <p className="mt-1 text-[11px] leading-tight text-slate-400">{label}</p>
  </div>;
}
function EvidenceLink({ children, onClick }: { children: string; onClick: () => void }) {
  return <button type="button" onClick={onClick}
    className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-300 hover:text-emerald-200 focus-visible:outline focus-visible:outline-emerald-400 bg-transparent border-none cursor-pointer p-0">
    {children}<ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
  </button>;
}

export default function SecurityActivityView({ onNavigate }: { onNavigate: (tab: SuperAdminWorkspaceTab) => void }) {
  const [selected, setSelected] = useState<CheckId | null>('rls');
  const [summary, setSummary] = useState<SecurityEvidenceSummary | null>(null);
  const [summaryBusy, setSummaryBusy] = useState(true);
  const [summaryError, setSummaryError] = useState('');
  const [events, setEvents] = useState<SecurityThreatEvent[] | null>(null);
  const [blocked, setBlocked] = useState<BlockedIp[] | null>(null);
  const [activityBusy, setActivityBusy] = useState(false);
  const [activityError, setActivityError] = useState('');
  const [actionError, setActionError] = useState('');
  const [geoCache, setGeoCache] = useState<Record<string, Geo>>({});
  const [geoLoading, setGeoLoading] = useState<Record<string, boolean>>({});
  const [busyIp, setBusyIp] = useState<string | null>(null);
  const summarySequence = useRef(0);
  const activitySequence = useRef(0);
  const activityRequested = useRef(false);
  const mounted = useRef(true);

  const refreshSummary = async () => {
    const sequence = ++summarySequence.current;
    setSummaryBusy(true);
    setSummaryError('');
    try {
      const response = await loadSecurityEvidence();
      if (mounted.current && sequence === summarySequence.current) setSummary(response);
    } catch (error) {
      if (mounted.current && sequence === summarySequence.current) {
        setSummary(null);
        setSummaryError(error instanceof Error ? error.message : 'Security evidence unavailable.');
      }
    } finally {
      if (mounted.current && sequence === summarySequence.current) setSummaryBusy(false);
    }
  };

  const refreshActivity = async () => {
    activityRequested.current = true;
    const sequence = ++activitySequence.current;
    setActivityBusy(true);
    setActivityError('');
    const [eventResult, blockResult] = await Promise.allSettled([loadSecurityEvents(), loadIpBlocklist()]);
    if (!mounted.current || sequence !== activitySequence.current) return;
    setEvents(eventResult.status === 'fulfilled' ? eventResult.value : null);
    setBlocked(blockResult.status === 'fulfilled' ? blockResult.value : null);
    if (eventResult.status === 'rejected' || blockResult.status === 'rejected') {
      setActivityError('Some security activity could not be retrieved. Refresh to retry.');
    }
    setActivityBusy(false);
  };

  useEffect(() => {
    mounted.current = true;
    void refreshSummary();
    return () => { mounted.current = false; summarySequence.current++; activitySequence.current++; };
  }, []);

  const selectCheck = (id: CheckId) => {
    setSelected(previous => previous === id ? null : id);
    if ((id === 'ip' || id === 'threats') && !activityRequested.current) void refreshActivity();
  };
  const refresh = () => {
    void refreshSummary();
    if (selected === 'threats' || selected === 'ip') void refreshActivity();
  };
  const showLocation = async (ip: string) => {
    if (geoCache[ip] !== undefined || geoLoading[ip]) return;
    setGeoLoading(prev => ({ ...prev, [ip]: true }));
    try {
      const result = await loadIpGeo(ip);
      if (mounted.current) setGeoCache(prev => ({ ...prev, [ip]: result }));
    } catch {
      if (mounted.current) setGeoCache(prev => ({ ...prev, [ip]: null }));
    } finally {
      if (mounted.current) setGeoLoading(prev => ({ ...prev, [ip]: false }));
    }
  };
  const handleBlock = async (ip: string, unblock = false) => {
    if (!ip || ip === 'unknown' || busyIp) return;
    setBusyIp(ip);
    setActionError('');
    try {
      if (unblock) await unblockIpAddress(ip);
      else await blockIpAddress(ip, 'Blocked from Security Activity');
      if (mounted.current) await refreshActivity();
    } catch (error) {
      if (mounted.current) setActionError(error instanceof Error ? error.message : 'IP action could not be completed.');
    } finally {
      if (mounted.current) setBusyIp(null);
    }
  };

  const db = summary?.database ?? null;
  const badgeFor = (id: CheckId): Badge => {
    if (id === 'authentication' || id === 'admin') {
      return !summary ? unverified : summary.mfaVerified ? { label: 'MFA verified', tone: 'good' } : { label: 'MFA not verified', tone: 'warn' };
    }
    if (id === 'database') return db ? { label: 'Connected', tone: 'good' } : unverified;
    if (id === 'rls' && db) return { label: `${db.rlsEnabled}/${db.publicTables}`, tone: db.publicTables > 0 && db.rlsEnabled === db.publicTables ? 'good' : 'warn' };
    if (id === 'api' && db) return { label: `${db.anonymousDefinerRpcs} anon RPCs`, tone: db.anonymousDefinerRpcs === 0 ? 'neutral' : 'warn' };
    if (id === 'sessions' && db) return { label: `${db.activeSessions} recent`, tone: 'neutral' };
    if (id === 'application' && db) return { label: `${db.affiliateGuards}/2 guards`, tone: db.affiliateGuards === 2 && db.promoRpcBlocked === true ? 'good' : 'warn' };
    if (id === 'threats' && events !== null) return { label: `${events.length} records`, tone: 'neutral' };
    if (id === 'ip' && blocked !== null) return { label: `${blocked.length} blocked`, tone: 'neutral' };
    return unverified;
  };
  const unavailable = <p className="text-xs text-amber-200">Evidence unavailable. This is not a verified security assessment.</p>;
  const details = (id: CheckId) => {
    switch (id) {
      case 'authentication':
        return <><p>Only verified platform administrators can access this evidence. MFA status refers to your current session, not every account.</p><EvidenceLink onClick={() => onNavigate('user-activity')}>View account activity</EvidenceLink></>;
      case 'database':
        return <>{db ? <><p>The PostgreSQL metadata query responded successfully.</p><div className="grid grid-cols-2 gap-2"><Metric label="Public tables checked" value={db.publicTables}/><Metric label="RLS enabled" value={db.rlsEnabled}/></div></> : unavailable}<p>Connection availability is not proof of complete database security.</p></>;
      case 'rls':
        return <>{db ? <div className="grid grid-cols-2 gap-2"><Metric label="RLS enabled" value={db.rlsEnabled}/><Metric label="Public tables" value={db.publicTables}/></div> : unavailable}<p>RLS enables policy enforcement; the counts alone do not prove that every policy or tenant isolation test is correct.</p></>;
      case 'api':
        return <>{db ? <div className="grid grid-cols-2 gap-2"><Metric label="Anon executable privileged RPCs" value={db.anonymousDefinerRpcs}/><Metric label="Signed-in executable privileged RPCs" value={db.authenticatedDefinerRpcs}/></div> : unavailable}<p>Callable RPCs may be intentional. Each needs role/ownership review. This is not a vulnerability scan.</p></>;
      case 'network':
        return <p>Not verified. No independent edge firewall or DDoS telemetry is connected. Application IP controls are listed separately.</p>;
      case 'sessions':
        return <>{db ? <Metric label="Session records active in last 7 minutes" value={db.activeSessions}/> : unavailable}<p>Recorded activity is not proof that every session is secure.</p><EvidenceLink onClick={() => onNavigate('user-activity')}>View sessions and activity</EvidenceLink></>;
      case 'storage':
        return <p>Not verified. No independently verified storage access, backup or recovery evidence is connected to this view.</p>;
      case 'application':
        return <>{db ? <div className="grid grid-cols-2 sm:grid-cols-3 gap-2"><Metric label="Affiliate & Partner guards" value={`${db.affiliateGuards}/2`}/><Metric label="Promo RPC access" value={db.promoRpcBlocked === true ? 'Restricted' : db.promoRpcBlocked === false ? 'Review' : 'Not verified'}/><Metric label="Admin audit events (7 days)" value={db.recentAuditEvents}/></div> : unavailable}<p>The database guard and audit counts are evidence for these specific checks, not a full application audit.</p><EvidenceLink onClick={() => onNavigate('affiliates')}>View affiliate network</EvidenceLink></>;
      case 'payments':
        return <><p>Review payment proofs, subscriptions and affiliate payout records. Gateway security and payment reconciliation are not independently verified here.</p><div className="flex flex-wrap gap-x-5 gap-y-2"><EvidenceLink onClick={() => onNavigate('status')}>View payment proofs</EvidenceLink><EvidenceLink onClick={() => onNavigate('affiliates')}>View payout records</EvidenceLink></div></>;
      case 'admin':
        return <><p>{summary?.mfaVerified ? 'Your current admin session has verified MFA.' : 'Current session MFA not verified.'} Sensitive actions require server-side authorization. Do not share verification codes.</p>{db ? <Metric label="Recorded admin audit events (7 days)" value={db.recentAuditEvents}/> : unavailable}</>;
      case 'data':
        return <><p>RLS and the profile guards are evidence of selected data controls. Backup restoration, data retention and regulatory compliance have not been independently verified here.</p><EvidenceLink onClick={() => setSelected('rls')}>View RLS evidence</EvidenceLink></>;
      case 'threats':
        return <div className="space-y-2">
          <p>Recent recorded events (up to 200). An empty log does not establish the absence of threats.</p>
          {activityBusy ? <p className="text-slate-400">Loading events…</p> : events === null ? unavailable : events.length === 0 ? <p>No security events recorded in the returned list.</p> :
            <div className="space-y-2 max-h-[420px] overflow-auto">{events.map(event => {
              const meta = eventMeta(event.event_type);
              const ip = event.ip_address;
              const geo = ip ? geoCache[ip] : undefined;
              const isBlocked = !!ip && blocked?.some(b => b.ip_address === ip);
              return <div key={event.id} className="rounded-lg border border-slate-800 bg-slate-950/50 p-3" style={{ borderLeftColor: meta.tone, borderLeftWidth: 3 }}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 break-words">
                    <p className="text-xs font-semibold text-slate-100">{meta.label}</p>
                    <p className="mt-1 text-[11px] text-slate-400">{[ip ? `IP: ${ip}` : '', event.identifier, new Date(event.created_at).toLocaleString()].filter(Boolean).join(' · ')}</p>
                    {ip && <div className="mt-2">{geoLoading[ip] ? <span className="text-[11px]">Locating…</span> :
                      geo === undefined ? <button type="button" className="text-[11px] text-slate-300 inline-flex gap-1 items-center" onClick={() => void showLocation(ip)}><MapPin className="w-3 h-3"/> Show location</button> :
                      <span className="text-[11px] text-slate-400">{geo ? [geo.city, geo.region, geo.country].filter(Boolean).join(', ') || 'Unknown' : 'Location unavailable'}</span>}</div>}
                  </div>
                  {ip && ip !== 'unknown' && (blocked === null ? <span className="text-[11px] text-slate-400">Block status not verified</span> : isBlocked ? <EvidenceBadge value={{ label: 'Blocked', tone: 'warn' }}/> :
                    <button type="button" disabled={busyIp !== null} onClick={() => void handleBlock(ip)} className="shrink-0 rounded-md bg-rose-500/15 px-2.5 py-1.5 text-[11px] font-medium text-rose-300 disabled:opacity-50">Block IP</button>)}
                </div>
              </div>;
            })}</div>}
        </div>;
      case 'ip':
        return <div className="space-y-2">
          <p>Application-level IP blocklist. This is not a verified network firewall.</p>
          {activityBusy ? <p>Loading blocklist…</p> : blocked === null ? unavailable : blocked.length === 0 ? <p>No active blocked IP addresses in the returned list.</p> :
            <div className="space-y-2 max-h-[420px] overflow-auto">{blocked.map(item => <div key={item.ip_address} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/50 p-3">
              <div className="min-w-0 break-all"><p className="font-mono text-xs font-medium text-white">{item.ip_address}</p><p className="mt-1 text-[11px] text-slate-400">{item.reason || 'No reason recorded'} · {new Date(item.blocked_at).toLocaleString()}</p></div>
              <button type="button" disabled={busyIp !== null} onClick={() => void handleBlock(item.ip_address, true)} className="shrink-0 rounded-md bg-emerald-500/15 px-2.5 py-1.5 text-[11px] font-medium text-emerald-300 disabled:opacity-50">Unblock</button>
            </div>)}</div>}
        </div>;
    }
  };

  return <section className="w-full min-w-0 space-y-3 text-left">
    <header className="flex items-center justify-between gap-3">
      <div className="min-w-0"><p className="text-[11px] text-slate-400">System &amp; Security</p><h2 className="mt-0.5 flex items-center gap-2 text-lg font-semibold tracking-tight text-white"><ShieldCheck className="w-5 h-5 text-emerald-400"/> Security</h2></div>
      <button type="button" onClick={refresh} disabled={summaryBusy || activityBusy} className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800 disabled:opacity-50">
        <RefreshCw className={`w-3.5 h-3.5 ${summaryBusy || activityBusy ? 'animate-spin' : ''}`}/> Refresh
      </button>
    </header>
    <div className="rounded-xl border border-slate-800 bg-slate-900 px-3 py-3 sm:px-4">
      <div className="flex items-center gap-2"><ShieldAlert className="w-4 h-4 shrink-0 text-amber-300"/><h3 className="text-xs font-semibold text-slate-100">Security evidence</h3></div>
      <p className="mt-1 text-[11px] leading-relaxed text-slate-400">Individual checks only. Overall security is not verified.</p>
      <div className="mt-3 grid grid-cols-3 gap-2">
        <Metric label="RLS tables" value={db ? `${db.rlsEnabled}/${db.publicTables}` : '—'}/>
        <Metric label="Profile guards" value={db ? `${db.affiliateGuards}/2` : '—'}/>
        <Metric label="Current MFA" value={summary ? summary.mfaVerified ? 'Verified' : 'Not verified' : '—'}/>
      </div>
      <p className="mt-2 text-[10px] text-slate-500">{summaryBusy ? 'Checking evidence…' : summary ? `Checked ${new Date(summary.checkedAt).toLocaleString()}` : 'No verified evidence available'}</p>
    </div>
    {summaryError && <p role="alert" className="rounded-lg border border-amber-500/20 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">{summaryError}</p>}
    {actionError && <p role="alert" className="rounded-lg border border-amber-500/20 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">{actionError}</p>}
    <div className="rounded-xl border border-slate-800 bg-slate-900 overflow-hidden">
      <h3 className="px-3 py-3 sm:px-4 text-sm font-semibold text-white border-b border-slate-800">Security checks</h3>
      <div className="divide-y divide-slate-800">
        {checks.map(({ id, title, icon: Icon }) => <div key={id}>
          <button type="button" aria-expanded={selected === id} aria-controls={`security-check-${id}`} onClick={() => selectCheck(id)}
            className={`w-full min-w-0 flex items-center gap-2.5 px-3 py-3 sm:px-4 text-left hover:bg-slate-800/60 focus-visible:outline focus-visible:outline-emerald-400 ${selected === id ? 'bg-slate-800/40' : ''}`}>
            <Icon className="w-4 h-4 shrink-0 text-slate-400" aria-hidden="true"/>
            <span className="min-w-0 flex-1 text-[13px] font-medium leading-tight text-slate-100">{title}</span>
            <EvidenceBadge value={badgeFor(id)}/>
            <ChevronDown aria-hidden="true" className={`w-3.5 h-3.5 shrink-0 text-slate-400 transition-transform ${selected === id ? 'rotate-180' : ''}`}/>
          </button>
          {selected === id && <div id={`security-check-${id}`} className="space-y-2 border-t border-slate-800 bg-slate-950/20 px-3 py-3 sm:px-4 text-xs leading-relaxed text-slate-400">
            {(id === 'ip' || id === 'threats') && activityError && <p role="alert" className="text-amber-200">{activityError} <button type="button" onClick={() => void refreshActivity()} className="font-medium underline">Retry</button></p>}
            {details(id)}
          </div>}
        </div>)}
      </div>
    </div>
  </section>;
}
