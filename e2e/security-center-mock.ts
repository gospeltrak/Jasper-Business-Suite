// Isolated synthetic data. No authentication tokens, network calls, real IPs or production data.
const summary = {
  checkedAt: '2026-12-28T03:00:00.000Z',
  mfaVerified: true,
  database: { publicTables: 113, rlsEnabled: 113, affiliateGuards: 2, promoRpcBlocked: true,
    authenticatedDefinerRpcs: 71, anonymousDefinerRpcs: 0, activeSessions: 3, recentAuditEvents: 5 },
};
const mockIp = '192.0.2.10';
let blocked: any[] = [];
export async function loadSecurityEvidence() { return summary; }
export async function loadSecurityEvents() { return [{id:'test-event',event_type:'super_admin_mfa_rejected',ip_address:mockIp,identifier:'Synthetic test',details:{},created_at:summary.checkedAt}]; }
export async function loadIpBlocklist() { return blocked; }
export async function blockIpAddress(ip: string, reason: string) { blocked = [{ip_address: ip, reason, blocked_by:'fixture',blocked_at:summary.checkedAt,unblocked_at:null}]; }
export async function unblockIpAddress(ip: string) { blocked = blocked.filter(item => item.ip_address !== ip); }
export async function loadIpGeo() { return null; }
