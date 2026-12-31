// @ts-nocheck -- This legacy Express entrypoint is bundled by esbuild; Vercel's
// function type-check otherwise reports unrelated generated Supabase `never`
// types when a route imports the shared app.
import express from 'express';
import path from 'path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { GoogleGenAI, Type } from '@google/genai';
import { createClient } from '@supabase/supabase-js';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  type SafeErrorCode,
  type SafeErrorContext,
  makeSafeErrorResponse,
  normalizeSafeErrorLanguage,
} from './shared/safeErrors.js';
import { createSafeServerError } from './serverSafeErrors.js';
import { isStrictPlatformAdminProfile } from './shared/platformAdminAuth.js';
import { Pool } from 'pg';
import { mountNativeOfflineRoutes, readNativeOfflinePilotScope } from './src/server/nativeOfflineRoutes.js';
import { assertSafePrismaConnectionUrls, getPrismaClient, isPrismaConfigured } from './src/server/prisma.js';
import { processWorkspaceNormalizationQueue } from './src/server/workspaceNormalizationWorker.js';
import { sendTelegramAlert } from './src/server/telegramAlerts.js';
import { mountAccountDeletionRoutes } from './src/server/accountDeletion.js';
import { resetExistingStaffPassword } from './src/server/staffPasswordReset.js';

dotenv.config();

// Initialize Supabase Server-Side Client
// This ensures that the Suppabase keys are strictly kept on the server.
let supabaseAdmin: any = null;
const supabaseUrl = process.env.SUPABASE_URL;
const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const supabaseAnonKey = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY;
const multiBranchFeatureEnabled = ['1', 'true', 'yes', 'on'].includes(
  String(process.env.MULTIBRANCH_FEATURE_ENABLED || '').trim().toLowerCase()
);
let geminiHealthCache: { checkedAt: number; ok: boolean } | null = null;
if (supabaseUrl && supabaseServiceRoleKey) {
  supabaseAdmin = createClient(supabaseUrl, supabaseServiceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false }
  });
  console.log('[Server] Supabase service client connected successfully on backend.');
} else {
  console.warn('[Server] Supabase service client unavailable. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.');
}

const getBearerToken = (req: express.Request) => {
  const header = req.headers.authorization || '';
  const [scheme, token] = header.split(' ');
  return scheme?.toLowerCase() === 'bearer' && token ? token : null;
};

const readVerifiedTokenAal = (token: string | null): string | null => {
  if (!token) return null;
  try {
    const payload = token.split('.')[1];
    if (!payload) return null;
    return String(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))?.aal || '');
  } catch {
    return null;
  }
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SAFE_RECORD_RE = /^[a-zA-Z0-9_-]{1,80}$/;
const PUBLIC_PLATFORM_RECORD_TYPES = new Set([
  'ad_placements',
  'global_ad_placement',
  'promotional_banners',
  'training_tutorials',
  'public_landing_settings'
]);

const PUBLIC_LANDING_TEXT_KEYS = new Set([
  'coreBadge', 'headlinePre', 'headlinePost', 'tagline', 'aboutTitle', 'aboutDesc',
  'aboutSupport', 'aboutCurrency', 'aboutEndpoints', 'contactPhone', 'contactPhoneLabel',
  'contactEmail', 'contactEmailLabel', 'footerCol1Title', 'footerHome', 'footerFaq',
  'footerPrivacy', 'footerTerms', 'footerContact', 'footerCol2Title', 'footerJoinAffiliate',
  'footerAffiliateLogin', 'footerCol3Title', 'footerBecomePartner', 'footerPartnerLogin',
  'footerCol4Title', 'socialYoutube', 'socialInstagram', 'socialTiktok', 'socialFacebook',
  'footerCopyright'
]);
const PUBLIC_LANDING_SECTION_IDS = new Set([
  'landing-hero', 'checkout', 'marquee-partners', 'business-fit', 'lucy', 'pricing', 'contact',
  'about', 'testimonials', 'faqs'
]);

const sanitizePublicLandingSettings = (value: unknown) => {
  const source = value && typeof value === 'object' ? value as Record<string, any> : {};
  const customValues = Object.fromEntries(
    Object.entries(source.customValues || {})
      .filter(([key, item]) => PUBLIC_LANDING_TEXT_KEYS.has(key) && typeof item === 'string')
      .map(([key, item]) => [key, normalizeText(item, 500)])
  );
  const sectionsOrder = Array.isArray(source.sectionsOrder)
    ? source.sectionsOrder.filter((id: unknown) => PUBLIC_LANDING_SECTION_IDS.has(String(id))).slice(0, 12)
    : [];
  const hiddenSections = Object.fromEntries(
    Object.entries(source.hiddenSections || {})
      .filter(([key, item]) => PUBLIC_LANDING_SECTION_IDS.has(key) && typeof item === 'boolean')
  );
  const featuredLogos = (Array.isArray(source.featuredLogos) ? source.featuredLogos : [])
    .slice(0, 20)
    .map((item: any) => {
      const logoUrl = normalizeText(item?.logoUrl || item?.logo || item?.src, 2048);
      let safeLogoUrl = '';
      try {
        const parsed = new URL(logoUrl);
        if (parsed.protocol === 'https:') safeLogoUrl = parsed.toString();
      } catch { /* invalid or non-HTTPS logo URL */ }
      return {
        id: normalizeText(item?.id || item?.tenantId, 80),
        name: normalizeText(item?.name || item?.label || item?.companyName, 100),
        logoUrl: safeLogoUrl,
        initials: normalizeText(item?.initials, 4).toUpperCase(),
      };
    })
    .filter((item: any) => item.id && item.name && item.logoUrl);

  return { sectionsOrder, hiddenSections, customValues, featuredLogos };
};

const isUuid = (value: unknown) => UUID_RE.test(String(value || ''));
const isSafeRecordToken = (value: unknown) => SAFE_RECORD_RE.test(String(value || ''));
const sanitizeScopeId = (value: unknown) => String(value || 'global').trim() || 'global';
const sanitizeRecordType = (value: unknown) => String(value || '').trim();
const normalizeEmail = (value: unknown) => String(value || '').trim().toLowerCase();
const normalizeText = (value: unknown, max = 180) => String(value || '').trim().slice(0, max);
const normalizeHost = (value: unknown) => String(value || '').trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0].split(':')[0];

// Mirrors src/utils/profilePermissions.ts's resolveProfileRolePermissions.
// An empty {} in role_permissions/invitation.permissions means no real
// per-user override was ever resolved (e.g. the role name didn't match any
// customRole when a staff invitation was created). Passing that empty object
// through as-is short-circuits the client's getSimulatedPermissions() before
// it can fall back to looking up the tenant's real named role, silently
// denying every module on that Google login. A non-empty but incomplete
// object (missing one of these module keys -- found in production for a
// tenant's Admin role) is just as unreliable: that module silently denies
// access everywhere it's checked. Returning undefined for either case lets
// the client fall back to the tenant's named role lookup correctly.
const ROLE_PERMISSION_MODULE_KEYS = [
  'pos', 'products', 'purchases', 'suppliers', 'expenses',
  'reportsSalesExpenses', 'reportsProfitCogs', 'sync', 'settings',
];
const resolveRolePermissionsForResponse = (value: unknown): Record<string, unknown> | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).length === 0) return undefined;
  const wellFormed = ROLE_PERMISSION_MODULE_KEYS.every((key) => {
    const module = record[key];
    return Boolean(module) && typeof module === 'object' && !Array.isArray(module) && typeof (module as any).read === 'boolean';
  });
  return wellFormed ? record : undefined;
};

const getRequestSafeErrorLanguage = (req: express.Request) => normalizeSafeErrorLanguage(
  req.headers['x-jasper-language'] || req.headers['accept-language']
);

const sendExpectedSafeApiError = (
  req: express.Request,
  res: express.Response,
  code: SafeErrorCode,
  status: number,
  context: SafeErrorContext,
  extra: Record<string, unknown> = {},
) => res.status(status).json({
  ...extra,
  ...makeSafeErrorResponse(code, getRequestSafeErrorLanguage(req), undefined, context),
});

const sendUnexpectedSafeApiError = (
  req: express.Request,
  res: express.Response,
  error: unknown,
  options: {
    fallbackCode: SafeErrorCode;
    context: SafeErrorContext;
    operation: string;
    status?: number;
    extra?: Record<string, unknown>;
  },
) => {
  const safeError = createSafeServerError(error, {
    fallbackCode: options.fallbackCode,
    context: options.context,
    language: getRequestSafeErrorLanguage(req),
    operation: options.operation,
    status: options.status,
    metadata: { route: req.path, method: req.method },
  });
  return res.status(safeError.status).json({
    ...(options.extra || {}),
    ...safeError.body,
  });
};
const BRANCH_SELECTION_SCOPES = new Set(['branch', 'all_branches', 'compatibility_primary']);
const BRANCH_RELATIONSHIP_TYPES = new Set(['same_business', 'independent_business']);
const SUBSCRIPTION_PACKAGE_IDS = new Set(['ruby', 'diamond', 'tanzanite']);
const SUBSCRIPTION_PACKAGE_PRICES = new Map([
  ['ruby', 15000],
  ['diamond', 30000],
  ['tanzanite', 50000],
]);
const isIsoCalendarDate = (value: unknown) => {
  const date = String(value || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(`${date}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
};

const isBranchRpcUnavailable = (error: any) => {
  const code = String(error?.code || '').toUpperCase();
  const message = String(error?.message || '').toLowerCase();
  return ['PGRST202', 'PGRST204', '42883'].includes(code)
    || message.includes('could not find the function')
    || (message.includes('function public.') && message.includes('does not exist'));
};
const isStrongPassword = (value: unknown) => {
  const password = String(value || '');
  return password.length >= 10 && /[A-Za-z]/.test(password) && /\d/.test(password);
};
const MAX_AFFILIATE_PARTNERS = 10;

const verifyTurnstileToken = async (token: unknown, remoteIp?: string): Promise<boolean> => {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret) {
    const isProduction = process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL_ENV);
    console.warn(`[Turnstile] TURNSTILE_SECRET_KEY is not set; verification ${isProduction ? 'denied' : 'skipped in local development'}.`);
    return !isProduction;
  }
  if (!token || typeof token !== 'string') return false;
  try {
    const body = new URLSearchParams({ secret, response: token });
    if (remoteIp) body.set('remoteip', remoteIp);
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      signal: AbortSignal.timeout(10000),
      body,
    });
    if (!res.ok) {
      console.warn('[Turnstile] Siteverify endpoint unavailable:', res.status);
      return false;
    }
    const data = await res.json();
    if (data?.success !== true) {
      // Log only non-secret error categories: never log the token, IP or secret.
      const codes = Array.isArray(data?.['error-codes'])
        ? data['error-codes'].map((code: unknown) => String(code).slice(0, 48)).slice(0, 4)
        : [];
      console.warn('[Turnstile] Siteverify declined:', codes.join(',') || 'unknown');
      return false;
    }
    return true;
  } catch (err) {
    console.error('[Turnstile] Verification request failed:', err);
    return false;
  }
};

const getPhoneIdentityCandidates = (value: unknown) => {
  let digits = String(value || '').replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (!digits) return [];
  const candidates = new Set([digits]);
  if (digits.startsWith('0') && digits.length > 1) candidates.add(digits.slice(1));
  if (digits.length >= 9) candidates.add(digits.slice(-9));
  return Array.from(candidates).filter(Boolean);
};

const phoneIdentifiersMatch = (left: unknown, right: unknown) => {
  const leftCandidates = new Set(getPhoneIdentityCandidates(left));
  return getPhoneIdentityCandidates(right).some((candidate) => leftCandidates.has(candidate));
};

const safeSecretEquals = (left: unknown, right: unknown) => {
  const leftDigest = createHash('sha256').update(String(left || '')).digest();
  const rightDigest = createHash('sha256').update(String(right || '')).digest();
  return timingSafeEqual(leftDigest, rightDigest);
};

const DEFAULT_BASE_DOMAIN = 'orvix.africa';
const RESERVED_TENANT_SLUGS = new Set([
  'www', 'app', 'admin', 'superadmin', 'super-admin', 'api', 'auth', 'login', 'signup', 'register',
  'dashboard', 'support', 'help', 'mail', 'smtp', 'static', 'assets', 'cdn', 'root',
  'affiliate', 'partner', 'partners', 'academy', 'developers', 'community', 'billing',
  'status', 'docs', 'blog', 'demo', 'files', 'storage', 'system'
]);

const getBaseDomain = () => normalizeHost(process.env.APP_BASE_DOMAIN || process.env.NDIVA_BASE_DOMAIN || DEFAULT_BASE_DOMAIN) || DEFAULT_BASE_DOMAIN;
const cleanTenantSlug = (value: unknown) => String(value || '')
  .toLowerCase()
  .normalize('NFKD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/[^a-z0-9\s-]/g, '')
  .trim()
  .replace(/\s+/g, '-')
  .replace(/-+/g, '-')
  .replace(/^-|-$/g, '')
  .slice(0, 63);
const isTenantSlugValid = (value: unknown) => {
  const slug = cleanTenantSlug(value);
  return slug.length >= 2 && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(slug) && !RESERVED_TENANT_SLUGS.has(slug);
};
// A Host header should only ever be a valid hostname. Rejecting anything else before
// it reaches a PostgREST `.or()` filter string prevents a crafted host value containing
// `,` or `(`/`)` from injecting extra filter clauses into the tenant lookup query.
const SAFE_HOST_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;
const isSafeHostFormat = (value: unknown) => SAFE_HOST_RE.test(String(value || ''));
const getBusinessNameSlugCandidates = (businessName: unknown) => {
  const words = String(businessName || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const candidates = [words.slice(0, 1), words.slice(0, 2), words.slice(0, 3)]
    .map(parts => cleanTenantSlug(parts.join('-')))
    .filter(Boolean);
  return Array.from(new Set(candidates.length ? candidates : ['business']));
};
const tenantDomainSelect = [
  'id',
  'name',
  'country',
  'city',
  'currency',
  'currency_code',
  'tax_rate',
  'business_type',
  'company_settings',
  'business_settings',
  'invoice_settings',
  'selected_package_id',
  'active_package_id',
  'subscription_status',
  'subscription_start_date',
  'subscription_end_date',
  'business_name',
  'business_name_slug',
  'subdomain_slug',
  'custom_domain',
  'primary_domain',
  'domain_status',
  'is_domain_active'
].join(', ');

const readClientIp = (req: express.Request) =>
  String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown').split(',')[0].trim();

// Records a row on the Super Admin "Security Activity" screen and, when a
// message is given, pings the owner's Telegram immediately. Best-effort:
// never throws, so a logging failure can't break the request that triggered it.
const logSecurityThreatEvent = async (input: {
  eventType: string;
  ipAddress?: string;
  identifier?: string;
  details?: Record<string, unknown>;
  telegramMessage?: string;
}) => {
  try {
    await adminTable('security_threat_events').insert({
      event_type: input.eventType,
      ip_address: input.ipAddress || null,
      identifier: input.identifier || null,
      details: input.details || {},
    });
  } catch (err: any) {
    console.error('[SecurityThreatEvent] insert failed:', err?.message || err);
  }
  if (input.telegramMessage) {
    void sendTelegramAlert(input.telegramMessage);
  }
};

// In-memory cache of blocked IPs so the check on every request is a cheap Set
// lookup instead of a database round trip. Refreshed periodically and updated
// immediately whenever the block/unblock endpoints run.
const blockedIpCache = new Set<string>();
let blockedIpCacheLoadedAt = 0;
const BLOCKED_IP_CACHE_TTL_MS = 30_000;

let blockedIpRefreshInFlight: Promise<void> | null = null;
const refreshBlockedIpCache = async () => {
  try {
    const { data, error } = await adminTable('ip_blocklist')
      .select('ip_address')
      .is('unblocked_at', null);
    if (error) throw error;
    blockedIpCache.clear();
    (data || []).forEach((row: any) => {
      if (row?.ip_address) blockedIpCache.add(String(row.ip_address));
    });
    blockedIpCacheLoadedAt = Date.now();
  } catch (err: any) {
    console.error('[IpBlocklist] cache refresh failed:', err?.message || err);
  }
};

const blockIpMiddleware = async (req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (Date.now() - blockedIpCacheLoadedAt > BLOCKED_IP_CACHE_TTL_MS) {
    // Share an in-flight refresh instead of issuing one blocking DB query per
    // request. The same blocklist, expiry and failure policy are retained.
    if (!blockedIpRefreshInFlight) {
      const refresh = refreshBlockedIpCache().finally(() => {
        if (blockedIpRefreshInFlight === refresh) blockedIpRefreshInFlight = null;
      });
      blockedIpRefreshInFlight = refresh;
    }
    await blockedIpRefreshInFlight;
  }
  const ip = readClientIp(req);
  if (ip !== 'unknown' && blockedIpCache.has(ip)) {
    void logSecurityThreatEvent({
      eventType: 'blocked_ip_attempt',
      ipAddress: ip,
      details: { path: req.path, method: req.method },
    });
    return res.status(403).json({ error: 'Access denied.' });
  }
  next();
};

const rateBuckets = new Map<string, { count: number; resetAt: number }>();
const rateLimit = (options: { windowMs: number; max: number; prefix: string }) =>
  (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const now = Date.now();
    const key = `${options.prefix}:${readClientIp(req)}`;
    const bucket = rateBuckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      rateBuckets.set(key, { count: 1, resetAt: now + options.windowMs });
      return next();
    }
    bucket.count += 1;
    if (bucket.count > options.max) {
      res.setHeader('Retry-After', Math.ceil((bucket.resetAt - now) / 1000));
      return res.status(429).json({ error: 'Too many requests. Please wait and try again.' });
    }
    return next();
  };

const securityHeaders = (req: express.Request, res: express.Response, next: express.NextFunction) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // The public landing page (public/orvix-landing/index.html) is embedded via a
  // same-origin <iframe> inside LandingPage.tsx. X-Frame-Options: DENY blocks ALL
  // framing, including same-origin, so it must use SAMEORIGIN here or the iframe
  // fails to load and the whole "/" route appears broken. Every other route keeps
  // the stricter DENY to prevent third-party clickjacking.
  res.setHeader('X-Frame-Options', req.path.startsWith('/orvix-landing/') ? 'SAMEORIGIN' : 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (req.path.startsWith('/orvix-landing/')) {
    res.setHeader('Content-Security-Policy', [
      "default-src 'self'",
      "base-uri 'self'",
      "frame-ancestors 'self'",
      "form-action 'self'",
      "object-src 'none'",
      "script-src 'self' 'sha256-+4ZACLmWNrkCmdB9Fqi4malsKm2fp80y5Pri+gSPmoU='",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com",
      "img-src 'self' data: https://cdn.simpleicons.org",
      "connect-src 'self'",
    ].join('; '));
  }
  if (req.secure || req.headers['x-forwarded-proto'] === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
  }
  next();
};

const isTrustedBrowserOrigin = (originValue: unknown) => {
  const origin = String(originValue || '').trim().toLowerCase();
  if (!origin) return true;
  try {
    const url = new URL(origin);
    const hostname = url.hostname.toLowerCase();
    if (url.protocol === 'https:' && (hostname === getBaseDomain() || hostname.endsWith(`.${getBaseDomain()}`))) return true;
    return process.env.NODE_ENV !== 'production' &&
      (hostname === 'localhost' || hostname === '127.0.0.1') &&
      (url.protocol === 'http:' || url.protocol === 'https:');
  } catch {
    return false;
  }
};

const protectBrowserApiMutations = (req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const fetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (fetchSite === 'cross-site' || !isTrustedBrowserOrigin(req.headers.origin)) {
    return res.status(403).json({ error: 'Cross-site API request denied.' });
  }
  return next();
};

async function requirePlatformAdmin(req: express.Request) {
  if (!supabaseUrl || !supabaseAnonKey) throw new Error('Supabase backend client is not configured');
  const token = getBearerToken(req);
  if (!token) {
    const error: any = new Error('Authentication required');
    error.status = 401;
    throw error;
  }

  const authenticatedClient = createClient(supabaseUrl, supabaseAnonKey, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  const authVerifier = supabaseAdmin || authenticatedClient;
  const { data: authData, error: authError } = await authVerifier.auth.getUser(token);
  if (authError || !authData.user) {
    const error: any = new Error('Invalid administrator session');
    error.status = 401;
    throw error;
  }

  const { data: adminProfile, error: profileError } = await (supabaseAdmin || authenticatedClient)
    .from('users')
    .select('id, tenant_id, active_tenant, account_type, role, role_key, is_active')
    .eq('id', authData.user.id)
    .maybeSingle();

  const isPlatformAdmin = isStrictPlatformAdminProfile(adminProfile);

  if (profileError || !isPlatformAdmin) {
    const error: any = new Error('Super SaaS administrator access required');
    error.status = 403;
    throw error;
  }

  return authData.user;
}

const createAuthenticatedSupabaseClient = (req: express.Request) => {
  const token = getBearerToken(req);
  if (!supabaseUrl || !supabaseAnonKey || !token) return null;
  return createClient(supabaseUrl, supabaseAnonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { Authorization: `Bearer ${token}` } }
  });
};

async function requireTenantUser(req: express.Request, tenantId: string) {
  if (!supabaseAdmin) throw new Error('Supabase backend client is not configured');
  if (!isUuid(tenantId)) {
    const error: any = new Error('Invalid tenant identifier');
    error.status = 400;
    throw error;
  }

  const token = getBearerToken(req);
  if (!token) {
    const error: any = new Error('Authentication required');
    error.status = 401;
    throw error;
  }

  const { data: authData, error: authError } = await supabaseAdmin.auth.getUser(token);
  if (authError || !authData.user) {
    const error: any = new Error('Invalid session');
    error.status = 401;
    throw error;
  }

  const { data: profile, error: profileError } = await supabaseAdmin
    .from('users')
    .select('id, tenant_id, active_tenant, account_type, role, role_key, is_active')
    .eq('id', authData.user.id)
    .maybeSingle();

  const isPlatformAdmin = isStrictPlatformAdminProfile(profile);
  const belongsToTenant = String((profile as any)?.tenant_id || '') === tenantId || String((profile as any)?.active_tenant || '') === tenantId;

  if (profileError || !(isPlatformAdmin || belongsToTenant)) {
    const error: any = new Error('Tenant access denied');
    error.status = 403;
    throw error;
  }

  return authData.user;
}

async function requireActiveUser(req: express.Request) {
  if (!supabaseAdmin) throw new Error('Supabase backend client is not configured');
  const token = getBearerToken(req);
  if (!token) {
    const error: any = new Error('Authentication required');
    error.status = 401;
    throw error;
  }
  const { data: authData, error: authError } = await supabaseAdmin.auth.getUser(token);
  if (authError || !authData.user) {
    const error: any = new Error('Invalid session');
    error.status = 401;
    throw error;
  }
  const { data: profile, error: profileError } = await supabaseAdmin
    .from('users')
    .select('id,is_active')
    .eq('id', authData.user.id)
    .maybeSingle();
  if (profileError || !profile || (profile as any).is_active === false) {
    const error: any = new Error('Active account required');
    error.status = 403;
    throw error;
  }
  return authData.user;
}

async function requireNotificationInboxUser(req: express.Request) {
  if (!supabaseAdmin) throw new Error('Supabase backend client is not configured');
  const user = await requireActiveUser(req);
  const { data: profile, error } = await supabaseAdmin
    .from('users')
    .select('id, tenant_id, active_tenant, account_type, role, role_key, is_active')
    .eq('id', user.id)
    .maybeSingle();
  if (error || !profile) {
    const denied: any = new Error('Notification access denied');
    denied.status = 403;
    throw denied;
  }
  const isPlatformAdmin = isStrictPlatformAdminProfile(profile);
  const profileRoles = [(profile as any).role, (profile as any).role_key]
    .map(value => String(value || '').trim().toLowerCase());
  const isTenantAdmin = profileRoles.some(role => ['admin', 'owner', 'tenant_admin'].includes(role));
  if (!isPlatformAdmin && !isTenantAdmin) {
    const denied: any = new Error('Tenant administrator notification access required');
    denied.status = 403;
    throw denied;
  }
  return {
    user,
    profile,
    isPlatformAdmin,
    tenantId: String((profile as any).active_tenant || (profile as any).tenant_id || ''),
  };
}

const platformAdminError = (res: express.Response, error: any) => {
  const status = Number(error?.status || 500);
  const code: SafeErrorCode = status === 401
    ? 'AUTH_ERROR'
    : status === 403 ? 'PERMISSION_ERROR'
      : status === 404 ? 'NOT_FOUND' : status < 500 ? 'VALIDATION_ERROR' : 'UNKNOWN_ERROR';
  return res.status(status).json(makeSafeErrorResponse(code, getRequestSafeErrorLanguage(res.req)));
};

const adminTable = (tableName: string) => {
  if (!supabaseAdmin) throw new Error('Supabase backend client is not configured');
  return supabaseAdmin.from(tableName as any) as any;
};

const tenantSlugExists = async (slug: string, excludeTenantId?: string) => {
  if (!supabaseAdmin) return false;
  let query = adminTable('tenants').select('id').eq('subdomain_slug', slug).limit(1);
  if (excludeTenantId && isUuid(excludeTenantId)) query = query.neq('id', excludeTenantId);
  const { data, error } = await query;
  if (error) throw error;
  return Array.isArray(data) && data.length > 0;
};

const generateUniqueTenantSlug = async (businessName: unknown, requestedSlug?: unknown, excludeTenantId?: string) => {
  if (requestedSlug !== undefined && String(requestedSlug || '').trim()) {
    const manualSlug = cleanTenantSlug(requestedSlug);
    if (!isTenantSlugValid(manualSlug)) {
      throw new Error('Business Name Slug is invalid or reserved. Use lowercase letters, numbers, and hyphens only.');
    }
    if (await tenantSlugExists(manualSlug, excludeTenantId)) {
      throw new Error(`Business Name Slug "${manualSlug}" is already taken.`);
    }
    return manualSlug;
  }

  const candidates = getBusinessNameSlugCandidates(businessName).filter(isTenantSlugValid);
  for (const candidate of candidates) {
    if (!(await tenantSlugExists(candidate, excludeTenantId))) return candidate;
  }

  const base = candidates[0] || cleanTenantSlug(businessName) || 'business';
  for (let index = 2; index < 1000; index += 1) {
    const candidate = cleanTenantSlug(`${base}-${index}`);
    if (isTenantSlugValid(candidate) && !(await tenantSlugExists(candidate, excludeTenantId))) return candidate;
  }

  throw new Error('Unable to generate a unique business slug. Please choose another business name.');
};

const mapTenantDomainRecord = (tenant: any) => {
  if (!tenant) return null;
  return {
    id: tenant.id,
    name: tenant.name || tenant.business_name || 'Business',
    country: tenant.country,
    city: tenant.city,
    currency: tenant.currency,
    currencyCode: tenant.currency_code,
    taxRate: tenant.tax_rate,
    businessType: tenant.business_type,
    selectedPackageId: tenant.selected_package_id,
    activePackageId: tenant.active_package_id,
    subscriptionStatus: tenant.subscription_status,
    subscriptionStartDate: tenant.subscription_start_date,
    subscriptionEndDate: tenant.subscription_end_date,
    company_settings: tenant.company_settings || {},
    business_settings: tenant.business_settings || {},
    invoice_settings: tenant.invoice_settings || {},
    businessName: tenant.business_name || tenant.name,
    businessNameSlug: tenant.business_name_slug || tenant.subdomain_slug || null,
    subdomainSlug: tenant.subdomain_slug || null,
    customDomain: tenant.custom_domain || null,
    primaryDomain: tenant.primary_domain || (tenant.subdomain_slug ? `${tenant.subdomain_slug}.${getBaseDomain()}` : null),
    domainStatus: tenant.domain_status || 'active',
    isDomainActive: tenant.is_domain_active !== false
  };
};

const resolveTenantDomain = async (rawHost: unknown) => {
  const host = normalizeHost(rawHost);
  const baseDomain = getBaseDomain();
  const localHosts = new Set(['localhost', '127.0.0.1', '0.0.0.0', '::1']);

  if (!host || localHosts.has(host) || host.endsWith('.localhost')) {
    return { kind: 'app', host, baseDomain };
  }
  if (host === baseDomain || host === `www.${baseDomain}`) {
    return { kind: 'landing', host, baseDomain };
  }
  if (host === `app.${baseDomain}`) {
    return { kind: 'app', host, baseDomain };
  }

  const subdomain = host.endsWith(`.${baseDomain}`) ? host.slice(0, -(baseDomain.length + 1)) : '';
  if (!subdomain && !host.endsWith(`.${baseDomain}`)) {
    return { kind: 'app', host, baseDomain };
  }
  if (!isTenantSlugValid(subdomain) || !isSafeHostFormat(host)) {
    return { kind: 'tenant-not-found', host, baseDomain, subdomain, message: 'Tenant not found.' };
  }

  const safeSlug = cleanTenantSlug(subdomain);
  const { data: tenant, error } = await adminTable('tenants')
    .select(tenantDomainSelect)
    .or(`subdomain_slug.eq.${safeSlug},primary_domain.eq.${host},custom_domain.eq.${host}`)
    .maybeSingle();
  if (error) throw error;
  if (!tenant) {
    return { kind: 'tenant-not-found', host, baseDomain, subdomain, message: 'Tenant not found.' };
  }

  const mappedTenant = mapTenantDomainRecord(tenant);
  if (mappedTenant && mappedTenant.isDomainActive === false) {
    return { kind: 'tenant-inactive', host, baseDomain, subdomain, tenant: mappedTenant, message: 'This business domain is not active.' };
  }
  return { kind: 'tenant', host, baseDomain, subdomain, tenant: mappedTenant };
};

const tenantDomainCache = new Map<string, { expiresAt: number; value: any }>();
const SUPER_ADMIN_OVERVIEW_CACHE_TTL_MS = 5_000;
let superAdminOverviewCache: { expiresAt: number; value: Record<string, any[]> } | null = null;
let superAdminOverviewRequest: Promise<Record<string, any[]>> | null = null;

const invalidateSuperAdminOverviewCache = () => {
  superAdminOverviewCache = null;
};

const resolveTenantDomainCached = async (rawHost: unknown) => {
  const key = normalizeHost(rawHost);
  const cached = tenantDomainCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  const value = await resolveTenantDomain(rawHost);
  tenantDomainCache.set(key, { expiresAt: Date.now() + 60_000, value });
  if (tenantDomainCache.size > 500) {
    for (const [host, entry] of tenantDomainCache) {
      if (entry.expiresAt <= Date.now()) tenantDomainCache.delete(host);
    }
  }
  return value;
};

const createInitialTenantSettings = (tenant: any) => ({
  business: {
    name: tenant.name || '',
    type: tenant.business_type || 'retail',
    country: tenant.country || 'Tanzania',
    city: tenant.city || '',
    currency: tenant.currency || 'TSh',
    currencyCode: tenant.currency_code || 'TZS',
    taxRate: Number(tenant.tax_rate || 0),
    mobileMoneyProviders: []
  },
  company: {},
  invoice: {},
  paymentMethods: [],
  units: [],
  categories: [],
  brands: []
});

const createInitialTenantWorkspace = (tenant: any) => ({
  products: [],
  sales: [],
  expenses: [],
  settings: createInitialTenantSettings(tenant),
  deliveries: [],
  pendingDeliveryNotes: []
});

// Helper for local inventory forecast fallback when API is busy or offline
function generateLocalForecast(products: any[], salesHistory: any[], tenant: any) {
  const forecasts = products.map((p) => {
    // calculate actual quantity sold for this product
    let totalQtySold = 0;
    if (salesHistory && Array.isArray(salesHistory)) {
      salesHistory.forEach((sale) => {
        if (sale.items && Array.isArray(sale.items)) {
          sale.items.forEach((it) => {
            if (it.productName === p.name || it.productId === p.id) {
              totalQtySold += (it.qty || 0);
            }
          });
        }
      });
    }

    // demand calculation
    const projectedDemand30Days = Math.max(1, totalQtySold > 0 ? Math.round(totalQtySold * 1.5) : (p.alertQty || 3));
    const recommendedReorderQty = Math.max(0, projectedDemand30Days - (p.stockQty || 0));
    
    // risk level estimation
    let riskLevel = 'Low';
    if ((p.stockQty || 0) <= 0) {
      riskLevel = 'High';
    } else if ((p.stockQty || 0) <= (p.alertQty || 2)) {
      riskLevel = 'High';
    } else if ((p.stockQty || 0) <= projectedDemand30Days * 0.5) {
      riskLevel = 'Medium';
    }

    // confidence score based on sales volume presence
    const confidenceScore = totalQtySold > 0 ? 0.88 : 0.72;

    // localized market reasoning
    const currency = tenant?.currency || 'TZS';
    const city = tenant?.city || 'Dar es Salaam';
    const marketReasoning = `Standard customer demand patterns observed around ${city}. Current velocity shows ${totalQtySold} items sold. Maintaining stock levels prevents delivery bottlenecks and local cashflow constraints under ${currency} regional commerce.`;

    return {
      sku: p.sku || `SKU-${p.id || Math.random().toString(36).substr(2, 5).toUpperCase()}`,
      productName: p.name,
      projectedDemand30Days,
      recommendedReorderQty,
      confidenceScore,
      riskLevel,
      marketReasoning,
    };
  });

  const generalInsights = {
    seasonalityNotes: `Based on automated local analysis in ${tenant?.city || 'Dar es Salaam'}, demand peaks generally occur in pay-period cycles and payday weekends. Macro seasonality profiles look stable.`,
    procurementTips: `To optimize delivery logistics, coordinate orders with Kariakoo wholesale supplier circles to reduce transport expenses and secure bulk procurement pricing buffers.`
  };

  // Pre-calculate baseline metrics for dynamic timeline projections
  let totalSalesVolume = 0;
  let totalCostOfGoodsSold = 0;
  if (salesHistory && Array.isArray(salesHistory)) {
    salesHistory.forEach((sale) => {
      totalSalesVolume += (sale.total || 0);
      if (sale.items && Array.isArray(sale.items)) {
        sale.items.forEach((item) => {
          const matching = products.find(p => p.name === item.productName || p.id === item.productId);
          if (matching) {
            totalCostOfGoodsSold += (matching.costPrice || 0) * (item.qty || 0);
          }
        });
      }
    });
  }

  // fallback to default minimum sales projection if user has empty sales history
  const monthlySalesBase = Math.max(totalSalesVolume, Math.max(250000, products.length * 15000));
  const monthlyCOGSBase = Math.max(totalCostOfGoodsSold, Math.max(120000, products.length * 8000));
  const monthlyExpensesBase = 80000; // estimated local business rent/internet/power

  const projections = {
    oneMonth: {
      sales: Math.round(monthlySalesBase),
      expenses: Math.round(monthlyExpensesBase),
      purchases: Math.round(monthlyCOGSBase * 1.1), // includes safety stock restocking buffer
      profit: Math.round(monthlySalesBase - monthlyExpensesBase - monthlyCOGSBase),
      reasoning: `Sales for the upcoming 1 month are predicted to remain stable. Demand in ${tenant?.city || 'Dar es Salaam'} shows consistent baseline velocity across active inventories. Restocking is advised early to capitalize on payday weekends.`
    },
    threeMonths: {
      sales: Math.round(monthlySalesBase * 3.15), // slightly scaled
      expenses: Math.round(monthlyExpensesBase * 3.0),
      purchases: Math.round(monthlyCOGSBase * 3.05 * 1.1),
      profit: Math.round((monthlySalesBase * 3.15) - (monthlyExpensesBase * 3.0) - (monthlyCOGSBase * 3.05)),
      reasoning: `Quarterly outlook indicates a 5% seasonal trend lift. Expected bulk order demands are high due to back-to-school and local agricultural trading cycles in the region.`
    },
    oneYear: {
      sales: Math.round(monthlySalesBase * 13.2), // scaled for compound annual growth rate
      expenses: Math.round(monthlyExpensesBase * 12.0),
      purchases: Math.round(monthlyCOGSBase * 12.2 * 1.15),
      profit: Math.round((monthlySalesBase * 13.2) - (monthlyExpensesBase * 12.0) - (monthlyCOGSBase * 12.2)),
      reasoning: `Compounded 1 year trajectory indicates expansion opportunity. Business is on a solid cash-flow generation path, with optimal capital buffer to support catalog diversifications.`
    }
  };

  // Compile best sellers based on sales volume
  const itemSalesCounts: Record<string, { name: string, count: number, revenue: number }> = {};
  if (salesHistory && Array.isArray(salesHistory)) {
    salesHistory.forEach((sale) => {
      if (sale.items && Array.isArray(sale.items)) {
        sale.items.forEach((item) => {
          const k = item.productName || 'Unknown';
          if (!itemSalesCounts[k]) {
            itemSalesCounts[k] = { name: k, count: 0, revenue: 0 };
          }
          itemSalesCounts[k].count += (item.qty || 0);
          itemSalesCounts[k].revenue += (item.qty || 0) * (item.price || 0);
        });
      }
    });
  }

  // Generate top sellers list
  const sortedSellers = Object.values(itemSalesCounts).sort((a,b) => b.count - a.count);
  const bestSellers = sortedSellers.slice(0, 3).map((s, idx) => ({
    productName: s.name,
    qtySold: s.count,
    growthRatePercent: 12 - idx * 3,
    trendRating: 'High'
  }));

  // If empty, supply mock placeholders
  if (bestSellers.length === 0 && products.length > 0) {
    products.slice(0, 2).forEach((p, idx) => {
      bestSellers.push({
        productName: p.name,
        qtySold: 5 - idx * 2,
        growthRatePercent: 8 - idx * 2,
        trendRating: 'Medium'
      });
    });
  }

  // Compile trending products
  const trendingProducts = products.slice(0, 3).map((p, idx) => ({
    productName: p.name,
    category: p.category || 'General',
    currentMarketTrendScore: 92 - idx * 4,
    reason: `Increasing local query count in local markets. Supply chain shows strong velocity triggers.`
  }));

  // Contextual smart suggestions on new products to add based on industry/niche
  const niche = tenant?.businessType || 'retail';
  const newCatalogSuggestions = [];

  if (niche === 'pharmacy') {
    newCatalogSuggestions.push(
      {
        name: 'Digital Blood Pressure Monitors & Pulse Oximeters',
        niche: 'Pharmacy Healthcare Tech',
        demandVolume: 'Worldwide Trend: High',
        rationale: 'High profit margin wellness appliances. Aging populations and increased health literacy in cities increase home diagnostic purchases.',
        infoLink: 'https://en.wikipedia.org/wiki/Sphygmomanometer'
      },
      {
        name: 'Organic Herbal Teas & Immune Boosters',
        niche: 'Pharmacy Preventive Wellness',
        demandVolume: 'Regional Best Seller',
        rationale: 'Strong secondary consumer wellness trend with great markup capacity. Fast-moving pharmacy shelf items that require no prescriptions.',
        infoLink: 'https://www.who.int/health-topics/traditional-complementary-and-integrative-medicine'
      }
    );
  } else {
    // Retail or General
    newCatalogSuggestions.push(
      {
        name: 'Wireless Multi-device Charging Stands',
        niche: 'Electronics Accessories Retail',
        demandVolume: 'Global Best Seller',
        rationale: 'High stock velocity and low weight, small footprint saves store shelf space. Perfect impulse purchase at cashier checkouts.',
        infoLink: 'https://www.grandviewresearch.com/industry-analysis/wireless-charging-market'
      },
      {
        name: 'Reusable Plant-Fiber Thermal Water Bottles',
        niche: 'Eco Houseware Merchandising',
        demandVolume: 'Worldwide Viral Trend',
        rationale: 'Massive consumer resonance with sustainability. Excellent aesthetic appeal and solid markup opportunities for boutique storefronts.',
        infoLink: 'https://www.marketsandmarkets.com/Market-Reports/reusable-water-bottle-market-23640244.html'
      }
    );
  }

  return { 
    forecasts, 
    generalInsights,
    projections,
    bestSellers,
    trendingProducts,
    newCatalogSuggestions
  };
}

// Resilient GenAI Content generator with retries and lite-model fallbacks
async function generateResilientContent(ai: GoogleGenAI, params: any) {
  const originalModel = params.model || 'gemini-3.6-flash';
  
  try {
    console.log(`[Resilient Gemini API] Attempting tool request to ${originalModel}...`);
    return await ai.models.generateContent(params);
  } catch (err: any) {
    const errorMessage = String(err?.message || '');
    const isRetryableModelFailure =
      err?.status === 404 ||
      err?.status === 503 || 
      err?.status === 429 || 
      errorMessage.includes('404') ||
      errorMessage.includes('429') ||
      errorMessage.includes('503') ||
      errorMessage.includes('NOT_FOUND') ||
      errorMessage.includes('UNAVAILABLE') ||
      errorMessage.includes('no longer available') ||
      errorMessage.includes('not found') ||
      errorMessage.includes('demand');

    if (isRetryableModelFailure) {
      console.warn(`[Resilient Gemini API] Retryable model failure on ${originalModel}. Retrying with fallback model...`);
      // Wait a short moment before trying the current stable Flash-Lite model.
      await new Promise(resolve => setTimeout(resolve, 1000));
      
      try {
        const fallbackParams = {
          ...params,
          model: 'gemini-3.5-flash-lite'
        };
        console.log(`[Resilient Gemini API] Invoking secondary fallback model gemini-3.5-flash-lite...`);
        return await ai.models.generateContent(fallbackParams);
      } catch (fallbackError: any) {
        console.error('[Resilient Gemini API] Fallback model failed.', {
          code: String(fallbackError?.code || 'GEMINI_ERROR').slice(0, 40),
          status: Number(fallbackError?.status || 0) || undefined,
        });
        throw fallbackError;
      }
    } else {
      console.error(`[Resilient Gemini API] Non-retryable error encountered on ${originalModel}:`, err);
      throw err;
    }
  }
}

export async function createApp(options: { serveClient?: boolean } = {}) {
  const { serveClient = true } = options;
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use(securityHeaders);
  app.use(blockIpMiddleware);
  app.use('/api/auth/register', rateLimit({ prefix: 'tenant-register', windowMs: 15 * 60 * 1000, max: 12 }));
  app.use('/api/auth/turnstile', rateLimit({ prefix: 'auth-turnstile', windowMs: 15 * 60 * 1000, max: 30 }));
  app.use('/api/auth/staff-login', rateLimit({ prefix: 'staff-login', windowMs: 15 * 60 * 1000, max: 20 }));
  app.use('/api/auth/lookup-phone', rateLimit({ prefix: 'phone-lookup', windowMs: 15 * 60 * 1000, max: 10 }));
  app.use('/api/super-admin', rateLimit({ prefix: 'super-admin-api', windowMs: 60 * 1000, max: 90 }));
  app.use('/api/super-admin', (req, res, next) => {
    if (req.method !== 'GET') {
      res.on('finish', () => {
        if (res.statusCode >= 200 && res.statusCode < 400) invalidateSuperAdminOverviewCache();
      });
    }
    next();
  });
  app.use('/api/affiliate/register', rateLimit({ prefix: 'affiliate-register', windowMs: 15 * 60 * 1000, max: 12 }));
  app.use('/api/forecast', rateLimit({ prefix: 'forecast', windowMs: 60 * 1000, max: 20 }));
  app.use('/api/tools/remove-bg', rateLimit({ prefix: 'remove-bg', windowMs: 60 * 1000, max: 10 }));
  app.use('/api/branches', rateLimit({ prefix: 'branches', windowMs: 60 * 1000, max: 120 }));
  app.use('/api', rateLimit({ prefix: 'api', windowMs: 60 * 1000, max: 240 }));
  app.use('/api', protectBrowserApiMutations);

  app.use(express.json({ limit: '8mb' }));

  // Intentionally disabled unless the Android offline release is enabled.
  // Uses the existing ORVIX Supabase pooler; no paid add-on or polling job.
  const nativeOfflinePilotScope = readNativeOfflinePilotScope(process.env);
  if (nativeOfflinePilotScope && process.env.DATABASE_URL?.trim() && supabaseAdmin) {
    const connectionString = process.env.DATABASE_URL.trim();
    assertSafePrismaConnectionUrls(connectionString);
    const pool = new Pool({
      connectionString,
      max: 2,
      connectionTimeoutMillis: 5_000,
      idleTimeoutMillis: 10_000,
      allowExitOnIdle: true,
    });
    mountNativeOfflineRoutes(app, {
      pool,
      pilotScope: nativeOfflinePilotScope,
      async verifyActor(req) {
        const token = getBearerToken(req);
        if (!token) return null;
        const { data, error } = await supabaseAdmin.auth.getUser(token);
        return error ? null : data?.user?.id ?? null;
      },
    });
  }

  // Affiliate-only, read-only tenant activity aggregate. Never return raw sessions,
  // user agents, device IDs, IPs or tenants outside this affiliate's verified referrals.
  app.get('/api/affiliate/subscriber-last-activity', async (req, res) => {
    try {
      if (!supabaseAdmin) throw new Error('Supabase backend client is not configured');
      const token = getBearerToken(req);
      if (!token) return res.status(401).json({ error: 'Authentication required' });
      const { data: auth, error: authError } = await supabaseAdmin.auth.getUser(token);
      if (authError || !auth.user) return res.status(401).json({ error: 'Invalid session' });
      const { data: affiliate, error: affiliateError } = await adminTable('affiliates')
        .select('id,referral_code,promo_code,user_id')
        .eq('user_id', auth.user.id).maybeSingle();
      if (affiliateError) throw affiliateError;
      if (!affiliate) return res.status(403).json({ error: 'Affiliate access required' });

      const affiliateId = String(affiliate.id);
      // One scoped query per source table rather than separate queries for
      // each identifier/code. Do not embed untrusted code in a PostgREST OR.
      const codeValues = Array.from(new Set([affiliate.promo_code, affiliate.referral_code]
        .map((value: unknown) => String(value || '').trim())
        .filter(code => /^[A-Za-z0-9_-]{1,40}$/.test(code))));
      const conditions = [
        `affiliate_id.eq.${affiliateId}`,
        `sub_affiliate_id.eq.${affiliateId}`,
        ...codeValues.flatMap(code => [`promo_code_used.eq.${code}`, `referral_code_used.eq.${code}`]),
      ].join(',');
      const results = await Promise.all([
        adminTable('subscriber_source_tracking').select('tenant_id').or(conditions).limit(1000),
        adminTable('referred_customers').select('tenant_id').or(conditions).limit(1000),
      ]);
      for (const result of results) if (result.error) throw result.error;
      const tenantIds = Array.from(new Set(results.flatMap(result => (result.data || [])
        .map((row: any) => String(row.tenant_id || '').toLowerCase())
        .filter(isUuid)))).slice(0, 1000);
      if (!tenantIds.length) {
        res.setHeader('Cache-Control', 'private, no-store');
        return res.json({ activity: [] });
      }

      const lastByTenant = new Map<string, string>();
      // Page session summaries to avoid silently dropping tenants when a large
      // affiliate network contains more sessions than the PostgREST page limit.
      for (let offset = 0; offset < 10000; offset += 1000) {
        const { data: sessions, error } = await adminTable('user_sessions')
          .select('tenant_id,last_activity_at')
          .in('tenant_id', tenantIds)
          .not('last_activity_at', 'is', null)
          .order('last_activity_at', { ascending: false })
          .range(offset, offset + 999);
        if (error) throw error;
        for (const row of sessions || []) {
          const tenantId = String(row.tenant_id || '').toLowerCase();
          if (tenantIds.includes(tenantId) && row.last_activity_at && !lastByTenant.has(tenantId)) {
            lastByTenant.set(tenantId, String(row.last_activity_at));
          }
        }
        if (!sessions || sessions.length < 1000 || lastByTenant.size >= tenantIds.length) break;
      }
      res.setHeader('Cache-Control', 'private, no-store');
      return res.json({ activity: [...lastByTenant].map(([tenant_id, last_activity_at]) => ({ tenant_id, last_activity_at })) });
    } catch (error: any) {
      console.error('[Affiliate Activity] Scoped summary failed:', error?.message || error);
      return res.status(500).json({ error: 'Subscriber activity is temporarily unavailable' });
    }
  });

  // Lightweight read-only Super Admin network overview. Heavy affiliate details,
  // commissions, actions and full transaction ledgers remain in the Agent desk.
  // One bounded request, fixed number of narrow queries, no tenant workspace scan.
  app.get('/api/platform/affiliate-network-overview', async (req, res) => {
    try {
      await requirePlatformAdmin(req);
      const limit = 201; // last row is an explicit partial-data sentinel
      const [agentsResult, affiliatesResult, assignmentsResult, referredResult, sourcesResult, payoutsResult] = await Promise.all([
        adminTable('affiliate_partners').select('id,user_id,display_name,country,region,district,location,status,is_disabled').order('created_at',{ascending:false}).limit(limit),
        adminTable('affiliates').select('id,display_name,country,region,district,location,status').order('created_at',{ascending:false}).limit(limit),
        adminTable('affiliate_agent_assignments').select('affiliate_id,agent_user_id').is('ended_at',null).limit(limit),
        adminTable('referred_customers').select('id,tenant_id,affiliate_id,sub_affiliate_id,customer_name,location,payment_status,amount_paid,created_at').order('created_at',{ascending:false}).limit(limit),
        adminTable('subscriber_source_tracking').select('tenant_id,affiliate_id,sub_affiliate_id,status,created_at').order('created_at',{ascending:false}).limit(limit),
        adminTable('affiliate_payouts').select('id,affiliate_id,amount,net_payout,status,notes,payout_reference,requested_at').order('requested_at',{ascending:false}).limit(31),
      ]);
      for (const result of [agentsResult,affiliatesResult,assignmentsResult,referredResult,sourcesResult,payoutsResult]) {
        if (result.error) throw result.error;
      }
      const partial = [agentsResult,affiliatesResult,assignmentsResult,referredResult,sourcesResult].some(result=>(result.data||[]).length >= limit);
      const agents = (agentsResult.data||[]).slice(0,200);
      const affiliates = (affiliatesResult.data||[]).slice(0,200);
      const assignments = (assignmentsResult.data||[]).slice(0,200);
      const referred = (referredResult.data||[]).slice(0,200);
      const sources = (sourcesResult.data||[]).slice(0,200);
      const agentByUser = new Map(agents.map((row:any)=>[String(row.user_id),row]));
      const ownerByAffiliate = new Map<string,string>();
      for(const assignment of assignments) {
        const affiliateId=String(assignment.affiliate_id||'');
        if (isUuid(affiliateId) && agentByUser.has(String(assignment.agent_user_id))) {
          ownerByAffiliate.set(affiliateId,String(assignment.agent_user_id));
        }
      }
      const affiliateById=new Map(affiliates.map((row:any)=>[String(row.id),row]));
      // Resolve the actual registered businesses in one bounded read.
      // Tracking rows do not contain customer names or locations.
      const tenantIds=[...new Set([...referred,...sources].map((row:any)=>String(row.tenant_id||'')).filter(isUuid))];
      const tenantLookup=tenantIds.length
        ? await adminTable('tenants').select('id,name,business_name,city,country,subscription_status,active_package_id').in('id',tenantIds).limit(limit*2)
        : {data:[],error:null};
      if(tenantLookup.error)throw tenantLookup.error;
      const tenantById=new Map((tenantLookup.data||[]).map((tenant:any)=>[String(tenant.id),tenant]));
      type CustomerSummary={name:string;affiliateId:string;location:string;status:string;tenantId:string;createdAt:string};
      const customerByTenant=new Map<string,CustomerSummary>();
      // Use tracked attribution as the canonical source, never infer affiliates from names.
      for(const row of sources){
        const tenantId=String(row.tenant_id||'');
        const affiliateId=String(row.sub_affiliate_id||row.affiliate_id||'');
        const tenant:any=tenantById.get(tenantId);
        if(!isUuid(tenantId)||!affiliateById.has(affiliateId)||!tenant)continue;
        customerByTenant.set(tenantId,{
          tenantId,affiliateId,
          name:String(tenant.business_name||tenant.name||'').trim()||'Unnamed registered business',
          location:String(tenant.city||tenant.country||'').trim()||'Location not recorded',
          status:String(tenant.subscription_status||'Unknown'),
          createdAt:String(row.created_at||''),
        });
      }
      for(const row of referred){
        const tenantId=String(row.tenant_id||'');
        const affiliateId=String(row.sub_affiliate_id||row.affiliate_id||'');
        const tenant:any=tenantById.get(tenantId);
        if(!isUuid(tenantId)||!affiliateById.has(affiliateId)||!tenant||customerByTenant.has(tenantId))continue;
        customerByTenant.set(tenantId,{
          tenantId,affiliateId,
          name:String(tenant.business_name||tenant.name||row.customer_name||'').trim()||'Unnamed registered business',
          location:String(tenant.city||tenant.country||row.location||'').trim()||'Location not recorded',
          status:String(tenant.subscription_status||'Unknown'),
          createdAt:String(row.created_at||''),
        });
      }
      const customers=[...customerByTenant.values()].sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
      const agentAffiliateCounts=new Map<string,number>();
      for(const userId of ownerByAffiliate.values())agentAffiliateCounts.set(userId,(agentAffiliateCounts.get(userId)||0)+1);
      const affiliatesForAgent=(userId:string)=>agentAffiliateCounts.get(userId)||0;
      const customerCounts=new Map<string,number>();
      for(const customer of customers)customerCounts.set(customer.affiliateId,(customerCounts.get(customer.affiliateId)||0)+1);
      const agentCustomerCounts=new Map<string,number>();
      for(const customer of customers){
        const agentUser=ownerByAffiliate.get(customer.affiliateId);
        if(agentUser)agentCustomerCounts.set(agentUser,(agentCustomerCounts.get(agentUser)||0)+1);
      }
      // Historical records without a verified tenant ID must not be counted as registrations.
      const unlinkedLegacyReferrals=referred.filter((row:any)=>!isUuid(String(row.tenant_id||''))&&affiliateById.has(String(row.sub_affiliate_id||row.affiliate_id||''))).map((row:any)=>({
        name:String(row.customer_name||'Historical referral'),
        affiliate:affiliateById.get(String(row.sub_affiliate_id||row.affiliate_id||''))?.display_name||'Affiliate',
        location:String(row.location||'Location not recorded'),
        status:'Historical referral · tenant unlinked',
      }));
      const latestPayouts=(payoutsResult.data||[]).slice(0,30).map((p:any)=>({
        status:p.status,amount:Number(p.amount ?? p.net_payout ?? 0),reason:p.status==='rejected'?p.notes||null:null,
        affiliate:affiliateById.get(String(p.affiliate_id))?.display_name||'Affiliate',
        reference:p.status==='paid'?p.payout_reference||null:null,
        requested_at:p.requested_at,
      }));
      res.setHeader('Cache-Control','private, no-store');
      return res.json({
        partial, agents:agents.map((row:any)=>({
          name:row.display_name||'Agent',status:row.is_disabled?'inactive':row.status,
          location:[row.location,row.district,row.region,row.country].filter(Boolean).join(', ')||'Not provided',
          affiliates:affiliatesForAgent(String(row.user_id)),
          customers:agentCustomerCounts.get(String(row.user_id))||0,
        })),
        affiliate_total:affiliates.length,
        assigned_affiliates:ownerByAffiliate.size,
        unassigned_affiliates:affiliates.filter((a:any)=>!ownerByAffiliate.has(String(a.id))).length,
        referred_customer_total:customers.length,
        affiliates:affiliates.map((a:any)=>({
          name:a.display_name||'Affiliate', location:[a.location,a.district,a.region,a.country].filter(Boolean).join(', ')||'Not provided',
          agent:agentByUser.get(ownerByAffiliate.get(String(a.id))||'')?.display_name||'Unassigned',
          customers:customerCounts.get(String(a.id))||0,
        })),
        customer_sources:[...customers.map(c=>({
          name:c.name,affiliate:affiliateById.get(c.affiliateId)?.display_name||'Affiliate',
          location:c.location,status:c.status,
        })),...unlinkedLegacyReferrals].slice(0,50),
        payout_audit:latestPayouts,
        payout_audit_more:(payoutsResult.data||[]).length>30,
      });
    } catch(error:any) { return platformAdminError(res,error); }
  });

  // One read/write service for Agent and Super Admin: identical payout source,
  // filtered by authenticated role. No cross-user cache of financial records.
  const resolveAffiliatePayoutAccess = async (req: express.Request) => {
    if (!supabaseAdmin) throw new Error('Supabase backend client is not configured');
    const token = getBearerToken(req);
    if (!token) {
      const denied: any = new Error('Authentication required');
      denied.status = 401;
      throw denied;
    }
    const { data: auth, error: authError } = await supabaseAdmin.auth.getUser(token);
    if (authError || !auth.user) {
      const denied: any = new Error('Invalid session');
      denied.status = 401;
      throw denied;
    }
    const user = auth.user;
    const { data: profile, error: profileError } = await adminTable('users')
      .select('id, tenant_id, active_tenant, account_type, role, role_key, is_active')
      .eq('id', user.id).maybeSingle();
    if (profileError) throw profileError;
    if (profile?.is_active === false) {
      const denied: any = new Error('Inactive account');
      denied.status = 403;
      throw denied;
    }
    if (isStrictPlatformAdminProfile(profile)) {
      return { userId: user.id, role: 'admin' as const, affiliateIds: [] as string[] };
    }

    // No trusted client-supplied affiliate, partner, or payout scope.
    const { data: partner, error: partnerError } = await adminTable('affiliate_partners')
      .select('id,status,is_disabled')
      .eq('user_id', user.id).maybeSingle();
    if (partnerError) throw partnerError;
    if (!partner || partner.is_disabled || partner.status !== 'active') {
      const denied: any = new Error('Active affiliate agent access required');
      denied.status = 403;
      throw denied;
    }
    const { data: assignments, error: assignmentError } = await adminTable('affiliate_agent_assignments')
      .select('affiliate_id')
      .eq('agent_user_id', user.id)
      .is('ended_at', null).limit(1000);
    if (assignmentError) throw assignmentError;
    const affiliateIds = [...new Set((assignments || []).map((row: any) => String(row.affiliate_id || '')).filter(isUuid))];
    return { userId: user.id, role: 'agent' as const, affiliateIds };
  };

  const readAffiliatePayouts = async (req: express.Request, res: express.Response) => {
    try {
      const access = await resolveAffiliatePayoutAccess(req);
      if (access.role === 'agent' && access.affiliateIds.length === 0) {
        res.setHeader('Cache-Control', 'private, no-store');
        return res.json({ role: access.role, page: 0, has_more: false, payouts: [], needs_assignment: true });
      }
      const pageParam = Number(req.query.page ?? 0);
      const page = Number.isInteger(pageParam) && pageParam >= 0 && pageParam < 100 ? pageParam : 0;
      const pageSize = 50;
      let query = adminTable('affiliate_payouts')
        // FK join avoids a second read of ALL affiliate profiles for every page.
        .select('id,affiliate_id,amount,net_payout,payout_month,payout_method,payout_phone,status,requested_at,processed_at,payout_reference,notes,provider_fee_tzs,affiliate:affiliates!affiliate_payouts_affiliate_id_fkey(display_name)')
        .order('requested_at', { ascending: false })
        .range(page * pageSize, page * pageSize + pageSize);
      if (access.role === 'agent') query = query.in('affiliate_id', access.affiliateIds);
      const { data, error } = await query;
      if (error) throw error;
      res.setHeader('Cache-Control', 'private, no-store');
      const pageRows = (data || []).slice(0, pageSize);
      return res.json({ role: access.role, page, has_more: (data || []).length > pageSize,
        payouts: pageRows.map((row: any) => ({
          ...row,
          affiliate_name: row.affiliate?.display_name || 'Affiliate',
          affiliate: undefined,
        })) });
    } catch (error: any) {
      return platformAdminError(res, error);
    }
  };

  const decideAffiliatePayout = async (req: express.Request, res: express.Response) => {
    try {
      const access = await resolveAffiliatePayoutAccess(req);
      if (access.role !== 'agent') return res.status(403).json({ error: 'Agent decision required; Super Admin reviews only.' });
      const payoutId = String(req.params.payoutId || '');
      const action = String(req.body?.action || '').trim();
      const reason = String(req.body?.reason || '').trim();
      const reference = String(req.body?.reference || '').trim();
      if (!isUuid(payoutId) || !['approve','reject','mark_paid'].includes(action)) {
        return res.status(400).json({ error: 'Invalid payout decision.' });
      }
      if (action === 'reject' && (reason.length < 10 || reason.length > 500)) {
        return res.status(400).json({ error: 'A rejection reason of 10 to 500 characters is required.' });
      }
      if (action === 'mark_paid' && (reference.length < 5 || reference.length > 120)) {
        return res.status(400).json({ error: 'Verified manual transfer reference required.' });
      }
      if (!access.affiliateIds.length) return res.status(403).json({ error: 'No assigned affiliates.' });

      // A state change must target an existing, unprocessed V2 request from
      // this agent's ACTIVE assignment; no blind updates by arbitrary payout ID.
      const expectedStatus = action === 'approve' ? ['requested']
        : action === 'mark_paid' ? ['processing'] : ['requested','processing'];
      const changes = action === 'approve'
        ? { status: 'processing', agent_id: access.userId }
        : action === 'reject'
          ? { status: 'rejected', notes: reason, processed_at: new Date().toISOString(), processed_by: access.userId, agent_id: access.userId }
          : { status: 'paid', payout_reference: reference, processed_at: new Date().toISOString(), processed_by: access.userId, agent_id: access.userId };
      const { data: payout, error } = await adminTable('affiliate_payouts')
        .update(changes).eq('id', payoutId)
        .in('affiliate_id', access.affiliateIds)
        .in('status', expectedStatus)
        .not('payout_month', 'is', null)
        .select('id,status,notes,payout_reference,processed_at').maybeSingle();
      if (error) throw error;
      if (!payout) return res.status(409).json({ error: 'Not assigned, invalid state, or already processed.' });
      res.setHeader('Cache-Control', 'no-store');
      return res.json({ payout });
    } catch (error: any) {
      return platformAdminError(res, error);
    }
  };

  // Shared endpoints. Legacy Super Admin GET stays as an alias, using the
  // same read service; its legacy decision URL now enforces agent-only rules.
  app.get('/api/affiliate-operations/payouts', readAffiliatePayouts);
  app.post('/api/affiliate-operations/payouts/:payoutId/decision', decideAffiliatePayout);
  app.get('/api/platform/affiliate-payouts', readAffiliatePayouts);
  app.post('/api/platform/affiliate-payouts/:payoutId/decision', decideAffiliatePayout);

  // Lightweight task review: one bounded fetch when the Agent opens Tasks.
  // Existing affiliate_tasks statuses are reused; no polling or tracking table.
  app.get('/api/affiliate-operations/task-reviews', async (req, res) => {
    try {
      const access = await resolveAffiliatePayoutAccess(req);
      if (access.role !== 'agent') return res.status(403).json({ error: 'Agent review access required.' });
      if (!access.affiliateIds.length) {
        res.setHeader('Cache-Control','private, no-store');
        return res.json({ tasks: [], needs_assignment: true });
      }
      const { data, error } = await adminTable('affiliate_tasks')
        .select('id,affiliate_id,title,status,created_at,due_at')
        .in('affiliate_id',access.affiliateIds)
        .eq('status','completed')
        .order('created_at',{ascending:false}).limit(50);
      if (error) throw error;
      res.setHeader('Cache-Control','private, no-store');
      return res.json({ tasks: data || [], needs_assignment: false });
    } catch (error: any) {
      return platformAdminError(res,error);
    }
  });

  app.post('/api/affiliate-operations/task-reviews/:taskId/decision', async (req, res) => {
    try {
      const access = await resolveAffiliatePayoutAccess(req);
      if (access.role !== 'agent' || !access.affiliateIds.length) {
        return res.status(403).json({ error: 'Assigned Agent access required.' });
      }
      const taskId = String(req.params.taskId || '');
      const action = String(req.body?.action || '');
      if (!isUuid(taskId) || !['approve','return'].includes(action)) {
        return res.status(400).json({ error: 'Invalid task decision.' });
      }
      const { data, error } = await adminTable('affiliate_tasks')
        .update({status: action === 'approve' ? 'reviewed' : 'pending',updated_at:new Date().toISOString()})
        .eq('id',taskId)
        .in('affiliate_id',access.affiliateIds)
        .eq('status','completed')
        .select('id,status').maybeSingle();
      if (error) throw error;
      if (!data) return res.status(409).json({ error: 'Task is not assigned, submitted or is already reviewed.' });
      res.setHeader('Cache-Control','no-store');
      return res.json({ task:data });
    } catch (error: any) {
      return platformAdminError(res,error);
    }
  });

  app.get('/api/notifications/inbox', async (req, res) => {
    try {
      const access = await requireNotificationInboxUser(req);
      if (access.isPlatformAdmin) {
        const [{ data: events, error: eventsError }, { data: reads, error: readsError }] = await Promise.all([
          supabaseAdmin!.from('platform_notification_events')
            .select('id, event_type, module_name, title, message, priority, entity_type, entity_id, target_tenant_id, payload, created_at')
            .order('created_at', { ascending: false })
            .limit(150),
          supabaseAdmin!.from('platform_notification_reads')
            .select('event_id, read_at')
            .eq('user_id', access.user.id),
        ]);
        if (eventsError) throw eventsError;
        if (readsError) throw readsError;
        const readIds = new Set((reads || []).map((row: any) => String(row.event_id)));
        return res.json({
          scope: 'platform',
          notifications: (events || []).map((event: any) => ({
            id: event.id,
            tenantId: event.target_tenant_id || '',
            moduleName: event.module_name,
            title: event.title,
            message: event.message,
            notificationType: 'system_alert',
            deliveryChannel: 'in_app',
            status: 'sent',
            isRead: readIds.has(String(event.id)),
            createdAt: event.created_at,
          })),
        });
      }
      if (!isUuid(access.tenantId)) return res.status(403).json({ error: 'Active tenant is required.' });

      const { data, error } = await supabaseAdmin!
        .from('branch_notification_recipients')
        .select('id, tenant_id, event_id, delivery_status, read_at, created_at, branch_notification_events!inner(id, tenant_id, module_name, event_type, title, message, payload, created_at)')
        .eq('tenant_id', access.tenantId)
        .eq('recipient_user_id', access.user.id)
        .eq('delivery_channel', 'in_app')
        .order('created_at', { ascending: false })
        .limit(100);
      if (error) throw error;

      // Fetch sale details in ONE tenant-scoped query. Existing DB trigger
      // publishes a single, idempotent event per sale but its prebuilt message
      // mixed English/Swahili and did not contain the sold product names.
      // Never send the full source_record to the browser (customer PII etc).
      const eventsForSales = (data || [])
        .map((row: any) => Array.isArray(row.branch_notification_events)
          ? row.branch_notification_events[0] : row.branch_notification_events)
        .filter((event: any) => event?.event_type === 'sale');
      const saleIds = [...new Set(eventsForSales
        .map((event: any) => String(event.payload?.saleId || ''))
        .filter(id => /^sl-[a-z0-9_-]{3,80}$/i.test(id)))].slice(0, 100);
      const saleDetailsById = new Map<string, any>();
      if (saleIds.length > 0) {
        const { data: saleRows, error: saleError } = await supabaseAdmin!
          .from('sales')
          .select('legacy_id, cashier_name, total, delivery_cost, payment_method, delivery_payment_method, reference, source_record')
          .eq('tenant_id', access.tenantId)
          .in('legacy_id', saleIds)
          .limit(100);
        if (!saleError) {
          for (const row of saleRows || []) {
            const source: any = row.source_record && typeof row.source_record === 'object' ? row.source_record : {};
            const items = (Array.isArray(source.items) ? source.items : []).slice(0, 30)
              .map((item: any) => ({
                name: String(item.productName || item.name || '').slice(0, 100),
                qty: Math.max(0, Number(item.qty ?? item.quantity ?? 0) || 0),
              }))
              .filter((item: any) => item.name && item.qty > 0);
            const payments = (Array.isArray(source.paymentBreakdown) ? source.paymentBreakdown : []).slice(0, 8)
              .map((item: any) => ({
                method: String(item.method || '').slice(0, 50),
                amount: Math.max(0, Number(item.amount) || 0),
              }))
              .filter((item: any) => item.method && item.amount > 0);
            saleDetailsById.set(String(row.legacy_id), {
              seller: String(row.cashier_name || source.cashierName || '').slice(0, 100),
              productAmount: Math.max(0, Number(row.total || 0) - Number(row.delivery_cost || 0)),
              deliveryAmount: Math.max(0, Number(row.delivery_cost) || 0),
              total: Math.max(0, Number(row.total) || 0),
              productPaymentMethod: String(row.payment_method || '').slice(0, 50),
              deliveryPaymentMethod: String(row.delivery_payment_method || '').slice(0, 50),
              reference: String(row.reference || '').slice(0, 80),
              items,
              payments,
            });
          }
        } else {
          console.warn('[notifications] Sale detail lookup unavailable; inbox remains readable.');
        }
      }

      const notifications = (data || [])
        .map((recipient: any) => {
          const event = Array.isArray(recipient.branch_notification_events)
            ? recipient.branch_notification_events[0]
            : recipient.branch_notification_events;
          return {
            id: recipient.id,
            tenantId: recipient.tenant_id,
            moduleName: event?.module_name || 'system',
            title: event?.title || 'System notification',
            message: event?.message || '',
            notificationType: event?.event_type || 'system_alert',
            ...(event?.event_type === 'sale' && saleDetailsById.has(String(event?.payload?.saleId || ''))
              ? { saleDetails: saleDetailsById.get(String(event?.payload?.saleId)) } : {}),
            deliveryChannel: 'in_app',
            status: recipient.delivery_status === 'delivered' ? 'sent' : 'pending',
            isRead: Boolean(recipient.read_at),
            createdAt: event?.created_at || recipient.created_at,
          };
        })
        // "Primary Branch ready" was retired (20261014090000): it only ever
        // mirrored a single-branch tenant's own existing setup and confused
        // more than it informed. A handful of tenants already had this event
        // enqueued before the fix landed -- filter those stale rows out here
        // rather than relying on a DB cleanup, which needs approval this
        // environment keeps blocking.
        .filter((n) => n.title !== 'Primary Branch ready');
      return res.json({ scope: 'tenant_admin', notifications });
    } catch (error: any) {
      const status = Number(error?.status || 500);
      return res.status(status).json({ error: status < 500 ? error.message : 'Notification inbox is temporarily unavailable.' });
    }
  });

  app.patch('/api/notifications/:recipientId/read', async (req, res) => {
    try {
      const access = await requireNotificationInboxUser(req);
      if (!isUuid(req.params.recipientId)) {
        return res.status(403).json({ error: 'Notification access denied.' });
      }
      if (access.isPlatformAdmin) {
        const { data: event, error: eventError } = await supabaseAdmin!
          .from('platform_notification_events').select('id').eq('id', req.params.recipientId).maybeSingle();
        if (eventError) throw eventError;
        if (!event) return res.status(404).json({ error: 'Notification not found.' });
        const { error } = await supabaseAdmin!.from('platform_notification_reads').upsert({
          event_id: event.id,
          user_id: access.user.id,
          read_at: new Date().toISOString(),
        }, { onConflict: 'event_id,user_id' });
        if (error) throw error;
        return res.json({ success: true });
      }
      if (!isUuid(access.tenantId)) return res.status(403).json({ error: 'Notification access denied.' });
      const now = new Date().toISOString();
      const { data, error } = await supabaseAdmin!
        .from('branch_notification_recipients')
        .update({ delivery_status: 'delivered', delivered_at: now, read_at: now, updated_at: now })
        .eq('id', req.params.recipientId)
        .eq('tenant_id', access.tenantId)
        .eq('recipient_user_id', access.user.id)
        .eq('delivery_channel', 'in_app')
        .select('id')
        .maybeSingle();
      if (error) throw error;
      if (!data) return res.status(404).json({ error: 'Notification not found.' });
      return res.json({ success: true });
    } catch (error: any) {
      const status = Number(error?.status || 500);
      return res.status(status).json({ error: status < 500 ? error.message : 'Notification could not be updated.' });
    }
  });

  app.patch('/api/notifications/read-all', async (req, res) => {
    try {
      const access = await requireNotificationInboxUser(req);
      if (access.isPlatformAdmin) {
        const { data: events, error: eventsError } = await supabaseAdmin!
          .from('platform_notification_events').select('id').order('created_at', { ascending: false }).limit(500);
        if (eventsError) throw eventsError;
        const readAt = new Date().toISOString();
        const rows = (events || []).map((event: any) => ({ event_id: event.id, user_id: access.user.id, read_at: readAt }));
        if (rows.length) {
          const { error } = await supabaseAdmin!.from('platform_notification_reads').upsert(rows, { onConflict: 'event_id,user_id' });
          if (error) throw error;
        }
        return res.json({ success: true });
      }
      if (!isUuid(access.tenantId)) {
        return res.status(403).json({ error: 'Notification access denied.' });
      }
      const now = new Date().toISOString();
      const { error } = await supabaseAdmin!
        .from('branch_notification_recipients')
        .update({ delivery_status: 'delivered', delivered_at: now, read_at: now, updated_at: now })
        .eq('tenant_id', access.tenantId)
        .eq('recipient_user_id', access.user.id)
        .eq('delivery_channel', 'in_app')
        .is('read_at', null);
      if (error) throw error;
      return res.json({ success: true });
    } catch (error: any) {
      const status = Number(error?.status || 500);
      return res.status(status).json({ error: status < 500 ? error.message : 'Notifications could not be updated.' });
    }
  });

  // Deny unauthenticated requests to the new read-only Security Center
  // before a missing Preview auth configuration can produce a server error.
  // Authenticated requests still pass through the full Super Admin middleware.
  app.use('/api/super-admin/account-deletion', (req, res, next) => {
    if (!getBearerToken(req)) return platformAdminError(res, Object.assign(new Error('Authentication required'), { status: 401 }));
    return next();
  });

  app.use('/api/super-admin/security/summary', (req, res, next) => {
    if (req.method === 'GET' && !getBearerToken(req)) {
      return platformAdminError(res, Object.assign(new Error('Authentication required'), { status: 401 }));
    }
    return next();
  });

  app.use('/api/super-admin', async (req, res, next) => {
    if (req.method === 'OPTIONS') return next();
    try {
      await requirePlatformAdmin(req);
      if (!['GET', 'HEAD'].includes(req.method) && readVerifiedTokenAal(getBearerToken(req)) !== 'aal2') {
        return res.status(403).json({ error: 'Super Admin MFA verification is required.', code: 'MFA_REQUIRED' });
      }
      return next();
    } catch (error: any) {
      return platformAdminError(res, error);
    }
  });

  mountAccountDeletionRoutes(app, { db:()=>supabaseAdmin, token:getBearerToken, admin:requirePlatformAdmin, aal:readVerifiedTokenAal, limit:(prefix,max)=>rateLimit({windowMs:60_000,max,prefix}) });

  // Supabase Database Verification Route
  app.get('/api/db/test', async (req, res) => {
    if (!supabaseAdmin) {
      return res.status(503).json({ error: 'Supabase client is not initialized. Keys missing.' });
    }
    
    try {
      await requirePlatformAdmin(req);
      const { error } = await supabaseAdmin.from('tenants').select('id', { count: 'exact', head: true });
      
      if (error) {
        throw error;
      }
      
      return res.json({ success: true, message: 'Database connection active.' });
    } catch (err: any) {
      return platformAdminError(res, err);
    }
  });

  // Public configuration endpoint for runtime frontend initialization
  // Phone → email lookup (uses service role to bypass RLS)
  // Called by LoginPage when phone login fails with synthetic email
  app.post('/api/auth/lookup-phone', async (req, res) => {
    if (!supabaseAdmin) return res.status(503).json({ email: null });
    const { phone } = req.body || {};
    if (!phone || typeof phone !== 'string') return res.json({ email: null });
    
    const digits = phone.replace(/\D/g, '');
    const norm = digits.startsWith('0') ? `255${digits.slice(1)}` : digits;
    const local = norm.startsWith('255') ? `0${norm.slice(3)}` : digits;
    const formats = [...new Set([phone.trim(), digits, norm, `+${norm}`, local, norm.slice(-9)])].filter(Boolean);
    
    try {
      // Resolve all normalized phone formats in one indexed request. The old
      // per-format loop could make six sequential database round trips before
      // authentication even started.
      const { data, error } = await supabaseAdmin
        .from('users')
        .select('email, account_type, tenant_id, is_active, role_key, phone')
        .in('phone', formats)
        .or('is_active.eq.true,is_active.is.null')
        .limit(20);
      if (error) throw error;

      const candidates = (data || []) as Array<{ email?: string; role_key?: string; phone?: string }>;
      const uniqueByEmail = Array.from(new Map(
        candidates.filter(candidate => candidate.email).map(candidate => [candidate.email!.toLowerCase(), candidate])
      ).values());
      const exactMatches = uniqueByEmail.filter(candidate => phoneIdentifiersMatch(candidate.phone, phone));
      const eligible = exactMatches.length ? exactMatches : uniqueByEmail;
      const matchedUser = eligible.length === 1
        ? eligible[0]
        : eligible.find((candidate) => {
            const role = String(candidate.role_key || '').toLowerCase();
            return role.includes('owner') || role.includes('admin');
          });
      if (matchedUser?.email) return res.json({ email: matchedUser.email });
      return res.json({ email: null });
    } catch {
      return res.json({ email: null });
    }
  });

  // Existing business staff are stored inside their tenant workspace. On the
  // first valid login, provision a normal Supabase Auth account and users row
  // so all later requests use the same authenticated, tenant-isolated path as
  // owner accounts. Invalid phone and password attempts share one response.
  const purgeLegacyWorkspaceStaffPassword = async (options: {
    tenantId: string; staffId?: string; phone?: string; authUserId: string; authEmail: string;
  }) => {
    const { data: workspace, error: workspaceError } = await adminTable('tenant_workspaces')
      .select('payload').eq('tenant_id', options.tenantId).maybeSingle();
    if (workspaceError) throw workspaceError;
    const payload = (workspace as any)?.payload;
    const settings = payload?.settings;
    const staffs = Array.isArray(settings?.staffs) ? settings.staffs : [];
    let changed = false;
    const safeStaffs = staffs.map((item: any) => {
      const matchesId = options.staffId && String(item?.id || '') === options.staffId;
      const matchesPhone = options.phone && phoneIdentifiersMatch(item?.phone, options.phone);
      if (!matchesId && !matchesPhone) return item;
      const { password: _removedPassword, ...safeStaff } = item || {};
      changed = changed || Object.prototype.hasOwnProperty.call(item || {}, 'password')
        || safeStaff.authUserId !== options.authUserId || safeStaff.authEmail !== options.authEmail;
      return {
        ...safeStaff,
        authUserId: options.authUserId,
        authEmail: options.authEmail,
        passwordUpdatedAt: new Date().toISOString(),
      };
    });
    if (!changed) return;
    const { error: updateError } = await adminTable('tenant_workspaces').update({
      payload: { ...(payload || {}), settings: { ...(settings || {}), staffs: safeStaffs } },
      updated_at: new Date().toISOString(),
    }).eq('tenant_id', options.tenantId);
    if (updateError) throw updateError;
  };

  const handleStaffLogin = async (req: express.Request, res: express.Response) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    if (!supabaseAdmin) {
      return sendExpectedSafeApiError(req, res, 'LOAD_ERROR', 503, 'sign_in', { email: null });
    }

    const phone = normalizeText(req.body?.phone, 40);
    const password = String(req.body?.password || '');
    if (!phone || password.length < 4 || password.length > 256) {
      return sendExpectedSafeApiError(req, res, 'AUTH_ERROR', 401, 'sign_in', { email: null });
    }

    try {
      // Provisioned staff credentials live only in Supabase Auth. Resolve the
      // phone to an active staff profile, then let Auth verify the password.
      const { data: provisionedProfiles, error: provisionedError } = await adminTable('users')
        .select('id,email,phone,tenant_id,account_type,is_active')
        .eq('account_type', 'business_staff')
        .eq('is_active', true);
      if (provisionedError) throw provisionedError;
      const provisionedCandidates = (provisionedProfiles || []).filter((profile: any) => profile?.email && profile?.phone && phoneIdentifiersMatch(profile.phone, phone));
      if (provisionedCandidates.length === 0) return sendExpectedSafeApiError(req, res, "AUTH_ERROR", 401, "sign_in", { email: null });
      const profile = provisionedCandidates[0];
      const verifier = createClient(supabaseUrl!, (supabaseAnonKey || supabaseServiceRoleKey)!, { auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false } });
      const { error: signInError } = await verifier.auth.signInWithPassword({ email: normalizeEmail(profile.email), password });
      if (signInError) return sendExpectedSafeApiError(req, res, "AUTH_ERROR", 401, "sign_in", { email: null });
      await verifier.auth.signOut();
      const verified = profile;
      await purgeLegacyWorkspaceStaffPassword({
        tenantId: String(verified.tenant_id), phone: String(verified.phone),
        authUserId: String(verified.id), authEmail: normalizeEmail(verified.email),
      });
      return res.json({ email: normalizeEmail(verified.email) });
    } catch (error: any) {
      createSafeServerError(error, {
        fallbackCode: 'LOAD_ERROR',
        context: 'sign_in',
        language: getRequestSafeErrorLanguage(req),
        operation: 'staff_login_provision',
        metadata: { route: req.path, method: req.method },
      });
      // Keep one response for invalid credentials and provisioning failures so
      // the endpoint cannot be used to enumerate staff or tenant accounts.
      return sendExpectedSafeApiError(req, res, 'AUTH_ERROR', 401, 'sign_in', { email: null });
    }
  };
  app.post('/api/auth/staff-login', handleStaffLogin);

  // Return the signed-in user's own profile through the trusted backend.
  // This prevents a slow browser-side profile query from leaving login stuck.
  app.get('/api/auth/profile', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    if (!supabaseUrl || !supabaseAnonKey) {
      return sendExpectedSafeApiError(req, res, 'LOAD_ERROR', 503, 'sign_in', { profile: null });
    }
    const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    if (!token) {
      return sendExpectedSafeApiError(req, res, 'AUTH_ERROR', 401, 'session', { profile: null });
    }
    try {
      const authenticatedClient = createClient(supabaseUrl, supabaseAnonKey, {
        auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
        global: { headers: { Authorization: `Bearer ${token}` } },
      });
      const backendClient = supabaseAdmin || authenticatedClient;
      const { data: authData, error: authError } = await backendClient.auth.getUser(token);
      if (authError || !authData.user?.id) {
        return sendExpectedSafeApiError(req, res, 'AUTH_ERROR', 401, 'session', { profile: null });
      }
      const { data: profile, error: profileError } = await backendClient
        .from('users')
        .select('id,email,name,role,role_key,account_type,tenant_id,active_tenant,phone,is_active,is_saas_staff,role_permissions,profile_image_url')
        .eq('id', authData.user.id)
        .maybeSingle();
      if (profileError) throw profileError;
      return res.json({ profile: profile || null });
    } catch (error: any) {
      return sendUnexpectedSafeApiError(req, res, error, {
        fallbackCode: 'LOAD_ERROR',
        context: 'sign_in',
        operation: 'auth_profile_load',
        extra: { profile: null },
      });
    }
  });

  const getAuthenticatedBackendUser = async (req: express.Request) => {
    if (!supabaseAdmin) return null;
    const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    if (!token) return null;
    const { data, error } = await supabaseAdmin.auth.getUser(token);
    return error ? null : data.user || null;
  };

  const getAuthenticatedBranchRpcClient = async (req: express.Request) => {
    if (!supabaseAdmin || !supabaseUrl || !supabaseAnonKey) {
      return { client: null, status: 503, error: 'Branch service is not configured for this app build.' };
    }

    const token = getBearerToken(req);
    if (!token) {
      return { client: null, status: 401, error: 'A valid login session is required.' };
    }

    try {
      const { data, error } = await supabaseAdmin.auth.getUser(token);
      if (error || !data.user?.id) {
        return { client: null, status: 401, error: 'Your login session is invalid or has expired.' };
      }

      return {
        client: createClient(supabaseUrl, supabaseAnonKey, {
          auth: {
            autoRefreshToken: false,
            persistSession: false,
            detectSessionInUrl: false,
          },
          global: {
            headers: { Authorization: `Bearer ${token}` },
          },
        }),
        userId: data.user.id,
        status: 200,
        error: null,
      };
    } catch (error: any) {
      console.warn('[Branch API] Login verification unavailable:', normalizeText(error?.message, 180));
      return { client: null, status: 503, error: 'Branch authentication is temporarily unavailable.' };
    }
  };

  const sendBranchRpcError = (res: express.Response, error: any) => {
    const code = String(error?.code || '').toUpperCase();
    const safeMessage = normalizeText(error?.message, 240);

    if (isBranchRpcUnavailable(error)) {
      return res.status(503).json({
        error: 'Branch service is not available for this app build.',
        reasonCode: 'branch_service_unavailable',
      });
    }
    if (code === '42501') {
      return res.status(403).json({ error: safeMessage || 'Branch access is not permitted.', reasonCode: 'branch_access_denied' });
    }
    if (['22007', '22023', '22P02'].includes(code)) {
      return res.status(400).json({ error: safeMessage || 'Invalid branch request.', reasonCode: 'invalid_branch_request' });
    }
    if (['23505', '23514'].includes(code)) {
      return res.status(409).json({ error: safeMessage || 'The branch request conflicts with the current account state.', reasonCode: 'branch_conflict' });
    }
    if (code === 'P0002') {
      return res.status(404).json({ error: safeMessage || 'Branch record was not found.', reasonCode: 'branch_not_found' });
    }

    console.warn('[Branch API] RPC failed:', code || 'unknown', safeMessage || 'No error message');
    return res.status(500).json({ error: 'Branch request could not be completed.', reasonCode: 'branch_request_failed' });
  };

  const requireBranchRpcClient = async (req: express.Request, res: express.Response) => {
    const auth = await getAuthenticatedBranchRpcClient(req);
    if (!auth.client) {
      res.status(auth.status).json({ error: auth.error });
      return null;
    }
    return auth.client;
  };

  const requireMultiBranchFeature = (res: express.Response) => {
    if (multiBranchFeatureEnabled) return true;
    res.status(403).json({
      error: 'Branches is not enabled for this app rollout yet.',
      reasonCode: 'branch_feature_disabled',
    });
    return false;
  };

  app.use('/api/branches', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    next();
  });

  const enrichBranchContacts = async (branchClient: any, value: any) => {
    const branches = Array.isArray(value?.branches) ? value.branches : [];
    const ids = branches.map((branch: any) => branch?.id).filter(isUuid);
    if (!ids.length) return value;
    const { data, error } = await branchClient
      .from('branches')
      .select('id,address,phone,email')
      .in('id', ids);
    if (error || !Array.isArray(data)) return value;
    const contacts = new Map(data.map((branch: any) => [String(branch.id), branch]));
    const enrichedBranches = branches.map((branch: any) => ({
      ...branch,
      address: contacts.get(String(branch.id))?.address ?? branch.address ?? null,
      phone: contacts.get(String(branch.id))?.phone ?? branch.phone ?? null,
      email: contacts.get(String(branch.id))?.email ?? branch.email ?? null,
    }));
    const selectedId = value?.selectedBranch?.id;
    return {
      ...value,
      branches: enrichedBranches,
      selectedBranch: selectedId
        ? enrichedBranches.find((branch: any) => branch.id === selectedId) || value.selectedBranch
        : value?.selectedBranch,
    };
  };

  // Read-only Pro directory for VERIFIED platform administrators. No
  // provisioning, subscription renewal, payments or tenant mutations.
  // The queried entitlement rows are private, never exposed to browsers
  // via the direct Supabase Data API.
  app.get('/api/orvix-pro/admin/clients', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, private');
    try {
      await requirePlatformAdmin(req);
      if (!supabaseAdmin) return res.status(503).json({ error: 'Pro admin service unavailable.' });
      const { data: records, error: listError, count } = await supabaseAdmin
        .from('orvix_pro_entitlements')
        .select('tenant_id,status,starts_at,expires_at,settle_enabled,shift_reports_enabled,cashier_accountability_enabled,park_sale_enabled,updated_at', { count: 'exact' })
        .order('updated_at', { ascending: false })
        .range(0, 49);
      if (listError) {
        console.warn('[Orvix Pro] private admin directory unavailable:', String(listError.code || 'unknown'));
        return res.status(503).json({ error: 'Pro client directory is not configured yet.' });
      }
      const ids = (records || []).map((item: any) => String(item.tenant_id)).filter(isUuid);
      let names = new Map<string, string>();
      if (ids.length) {
        const { data: tenants, error: tenantError } = await supabaseAdmin
          .from('tenants').select('id,name').in('id', ids);
        if (tenantError) return res.status(503).json({ error: 'Could not verify Pro client names.' });
        names = new Map((tenants || []).map((item: any) => [String(item.id), String(item.name || 'Unnamed business')]));
      }
      const nowMs = Date.now();
      return res.json({
        clients: (records || []).map((entry: any) => {
          const startsMs = entry.starts_at ? new Date(entry.starts_at).getTime() : null;
          const expiresMs = entry.expires_at ? new Date(entry.expires_at).getTime() : null;
          const expired = expiresMs !== null && (!Number.isFinite(expiresMs) || nowMs >= expiresMs);
          const notStarted = startsMs !== null && (!Number.isFinite(startsMs) || nowMs < startsMs);
          const boundedTrial = entry.status !== 'trial' || (startsMs !== null && expiresMs !== null);
          const active = (entry.status === 'trial' || entry.status === 'active')
            && !expired && !notStarted && boundedTrial;
          return {
            tenantId: entry.tenant_id,
            businessName: names.get(String(entry.tenant_id)) || 'Business unavailable',
            status: expired ? 'expired' : notStarted ? 'inactive' : entry.status,
            startsAt: entry.starts_at,
            expiresAt: entry.expires_at,
            updatedAt: entry.updated_at,
            features: {
              settle: active && entry.settle_enabled === true,
              shiftReports: active && entry.shift_reports_enabled === true,
              cashierAccountability: active && entry.cashier_accountability_enabled === true,
              parkSale: active && entry.park_sale_enabled === true,
            },
          };
        }),
        total: Number(count || 0),
        hasMore: Number(count || 0) > 50,
      });
    } catch (error: any) {
      return platformAdminError(res, error);
    }
  });

  // Orvix Pro is a separately provisioned entitlement, not inherited from
  // Tanzanite (or free trials). Enforce entitlement on the server.
  // This read endpoint is scoped exclusively to the authenticated user tenant.
  app.get('/api/orvix-pro/entitlement', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, private');
    if (!supabaseAdmin) return res.status(503).json({ error: 'Pro entitlement service unavailable.' });
    const token = getBearerToken(req);
    if (!token) return res.status(401).json({ error: 'Sign in required.' });
    try {
      const { data: identity, error: authError } = await supabaseAdmin.auth.getUser(token);
      if (authError || !identity?.user?.id) {
        return res.status(401).json({ error: 'Sign in required.' });
      }
      // Never accept tenant_id in query/body: this tenant must come from a
      // verified users row, not any client-editable identifier or JWT metadata.
      const { data: appUser, error: userError } = await supabaseAdmin
        .from('users')
        .select('tenant_id,is_active')
        .eq('id', identity.user.id)
        .maybeSingle();
      if (userError) return res.status(503).json({ error: 'Unable to verify tenant access.' });
      if (!appUser?.tenant_id || appUser.is_active === false) return res.status(403).json({ error: 'Active tenant account required.' });
      const { data: entitlement, error: entitlementError } = await supabaseAdmin
        .from('orvix_pro_entitlements')
        .select('tier,status,starts_at,expires_at,settle_enabled,shift_reports_enabled,cashier_accountability_enabled,park_sale_enabled')
        .eq('tenant_id', appUser.tenant_id)
        .maybeSingle();
      if (entitlementError) return res.status(503).json({ error: 'Pro entitlement service unavailable.' });
      const now = Date.now();
      const start = entitlement?.starts_at ? new Date(entitlement.starts_at).getTime() : null;
      const expiry = entitlement?.expires_at ? new Date(entitlement.expires_at).getTime() : null;
      const validWindow = (start === null || (Number.isFinite(start) && start <= now))
        && (expiry === null || (Number.isFinite(expiry) && now < expiry));
      const hasBoundedTrial = entitlement?.status !== 'trial' || (start !== null && expiry !== null);
      const enabled = entitlement?.tier === 'pro'
        && (entitlement?.status === 'trial' || entitlement?.status === 'active')
        && validWindow && hasBoundedTrial;
      return res.json({
        package: 'orvix_pro',
        tenantId: appUser.tenant_id,
        name: 'Orvix Pro',
        registered: Boolean(entitlement),
        enabled,
        // Contract amounts are individualized and are never inferred from a
        // flat-rate package; no Pro billing endpoint is live at this stage.
        features: {
          settle: enabled && entitlement?.settle_enabled === true,
          shiftReports: enabled && entitlement?.shift_reports_enabled === true,
          cashierAccountability: enabled && entitlement?.cashier_accountability_enabled === true,
          parkSale: enabled && entitlement?.park_sale_enabled === true,
        },
      });
    } catch (error) {
      console.error('[Orvix Pro] entitlement lookup failed:', (error as Error)?.message);
      return res.status(503).json({ error: 'Pro entitlement service unavailable.' });
    }
  });

  // Pro shift data is a branch-scoped CASH-COUNT AUDIT, not a treasury
  // transfer, sale verification, cash balance, or settlement posting.
  const resolveProShiftActor = async (req: any, res: any, requiredFlag = 'settle_enabled') => {
    if (!supabaseAdmin) { res.status(503).json({ error: 'Shift service unavailable.' }); return null; }
    const token = getBearerToken(req);
    if (!token) { res.status(401).json({ error: 'Please sign in again.' }); return null; }
    const { data: auth, error: authError } = await supabaseAdmin.auth.getUser(token);
    if (authError || !auth?.user?.id) { res.status(401).json({ error: 'Invalid session.' }); return null; }
    const { data: account, error: profileError } = await supabaseAdmin
      .from('users').select('id,name,tenant_id,role,is_active,account_type')
      .eq('id', auth.user.id).maybeSingle();
    if (profileError || !account?.tenant_id || account.is_active === false) {
      res.status(403).json({ error: 'An active business account is required.' }); return null;
    }
    const { data: grant, error: grantError } = await supabaseAdmin
      .from('orvix_pro_entitlements')
      .select('tier,status,starts_at,expires_at,settle_enabled,shift_reports_enabled,cashier_accountability_enabled')
      .eq('tenant_id',account.tenant_id).maybeSingle();
    if (grantError) { res.status(503).json({ error: 'Pro entitlement unavailable.' }); return null; }
    const now = Date.now();
    const from = grant?.starts_at ? Date.parse(grant.starts_at) : null;
    const until = grant?.expires_at ? Date.parse(grant.expires_at) : null;
    const active = grant?.tier === 'pro' && ['trial','active'].includes(grant?.status)
      && (from === null || (Number.isFinite(from) && from <= now))
      && (until === null || (Number.isFinite(until) && until > now))
      && (grant.status !== 'trial' || (from !== null && until !== null))
      && grant[requiredFlag] === true;
    if (!active) { res.status(403).json({ error: 'Orvix Pro shift access is not active.' }); return null; }
    const branchId = String(req.method === 'GET' ? req.query.branchId || '' : req.body?.branchId || '').trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(branchId)) {
      res.status(400).json({ error: 'Select a valid branch first.' }); return null;
    }
    const { data: branch, error: branchError } = await supabaseAdmin
      .from('branches').select('id,tenant_id,branch_name,status,is_locked')
      .eq('id',branchId).eq('tenant_id',account.tenant_id).maybeSingle();
    if (branchError || !branch || branch.status !== 'active' || branch.is_locked === true) {
      res.status(403).json({ error: 'This branch is not available to your account.' }); return null;
    }
    const manager = ['Admin','Manager'].includes(String(account.role || ''));
    if (!manager) {
      const { data: assignment, error: assignmentError } = await supabaseAdmin
        .from('branch_staff_assignments').select('id')
        .eq('tenant_id',account.tenant_id).eq('branch_id',branchId)
        .eq('staff_id',account.id).eq('status','active').limit(1).maybeSingle();
      if (assignmentError || !assignment) { res.status(403).json({ error: 'You are not assigned to this branch.' }); return null; }
    }
    return { account, branch, manager };
  };
  const proCashAmount = (value: unknown, allowZero = true) => {
    const parsed = typeof value === 'string' && value.trim() === '' ? NaN : Number(value);
    return Number.isFinite(parsed) && parsed >= (allowZero ? 0 : 0.01)
      && parsed <= 1000000000000 && Math.abs(Math.round(parsed * 100) - parsed * 100) < 0.000001
      ? parsed : null;
  };
  // All shifts are always scoped to the verified user tenant AND selected branch.
  app.get('/api/orvix-pro/shifts', async (req, res) => {
    res.setHeader('Cache-Control','no-store, private');
    try {
      const ctx = await resolveProShiftActor(req,res,'shift_reports_enabled');
      if (!ctx) return;
      let query = supabaseAdmin!.from('orvix_pro_shift_sessions')
        .select('id,tenant_id,branch_id,cashier_id,cashier_name,currency_code,opening_float,counted_cash,status,opened_at,submitted_at,reviewed_at,review_note,cashier_note')
        .eq('tenant_id',ctx.account.tenant_id).eq('branch_id',ctx.branch.id)
        .order('opened_at',{ascending:false}).limit(75);
      if (!ctx.manager) query = query.eq('cashier_id',ctx.account.id);
      const { data, error } = await query;
      if (error) throw error;
      return res.json({ records:data || [], branchId:ctx.branch.id,
        manager:ctx.manager, note:'Cash counts are self-declared; no financial ledger reconciliation or fund movement is performed.' });
    } catch (e:any) {
      console.error('[Pro Shift] list error:',e?.message);
      return res.status(503).json({error:'Unable to load branch shift records.'});
    }
  });
  app.post('/api/orvix-pro/shifts/open', async (req, res) => {
    res.setHeader('Cache-Control','no-store, private');
    try {
      const ctx = await resolveProShiftActor(req,res);
      if (!ctx) return;
      const openingFloat = proCashAmount(req.body?.openingFloat);
      if (openingFloat === null) return res.status(400).json({error:'Enter a valid opening float.'});
      const { data: shift, error } = await supabaseAdmin!.from('orvix_pro_shift_sessions')
        .insert({tenant_id:ctx.account.tenant_id,branch_id:ctx.branch.id,
          cashier_id:ctx.account.id,cashier_name:ctx.account.name || 'Cashier',
          currency_code:'TZS',opening_float:openingFloat})
        .select('id,status,opening_float,opened_at').single();
      if (error?.code === '23505') return res.status(409).json({error:'An open shift already exists for this cashier and branch.'});
      if (error) throw error;
      return res.status(201).json({shift});
    } catch (e:any) {
      console.error('[Pro Shift] open error:',e?.message);
      return res.status(503).json({error:'Could not open shift.'});
    }
  });
  app.post('/api/orvix-pro/shifts/submit', async (req, res) => {
    res.setHeader('Cache-Control','no-store, private');
    try {
      const ctx = await resolveProShiftActor(req,res);
      if (!ctx) return;
      const cashCount = proCashAmount(req.body?.countedCash);
      const shiftId = String(req.body?.shiftId || '');
      if (cashCount === null || !/^[0-9a-f-]{36}$/i.test(shiftId)) return res.status(400).json({error:'Valid shift and physical cash count required.'});
      const { data, error } = await supabaseAdmin!.from('orvix_pro_shift_sessions')
        .update({status:'submitted',counted_cash:cashCount,submitted_at:new Date().toISOString(),
          cashier_note:String(req.body?.note || '').trim().slice(0,500),updated_at:new Date().toISOString()})
        .eq('id',shiftId).eq('tenant_id',ctx.account.tenant_id)
        .eq('branch_id',ctx.branch.id).eq('cashier_id',ctx.account.id).eq('status','open')
        .select('id,status,counted_cash,submitted_at').maybeSingle();
      if (error) throw error;
      if (!data) return res.status(409).json({error:'This shift has already been submitted or belongs to a different cashier.'});
      return res.json({shift:data,note:'Cash count submitted for independent manager review; no transfer posted.'});
    } catch(e:any) {
      console.error('[Pro Shift] submit error:',e?.message);
      return res.status(503).json({error:'Could not submit cash count.'});
    }
  });
  app.post('/api/orvix-pro/shifts/review', async(req,res)=>{
    res.setHeader('Cache-Control','no-store, private');
    try {
      const ctx = await resolveProShiftActor(req,res,'cashier_accountability_enabled');
      if(!ctx) return;
      if(!ctx.manager) return res.status(403).json({error:'Only managers may review submitted shifts.'});
      const shiftId=String(req.body?.shiftId||'');
      const decision=String(req.body?.decision||'');
      if(!/^[0-9a-f-]{36}$/i.test(shiftId) || !['reviewed','flagged'].includes(decision)) return res.status(400).json({error:'Valid review decision required.'});
      const {data,error}=await supabaseAdmin!.from('orvix_pro_shift_sessions')
        .update({status:decision,reviewed_by:ctx.account.id,reviewed_at:new Date().toISOString(),
          review_note:String(req.body?.note||'').trim().slice(0,500),updated_at:new Date().toISOString()})
        .eq('id',shiftId).eq('tenant_id',ctx.account.tenant_id)
        .eq('branch_id',ctx.branch.id).eq('status','submitted')
        .neq('cashier_id',ctx.account.id)
        .select('id,status,reviewed_at').maybeSingle();
      if(error)throw error;
      if(!data)return res.status(409).json({error:'Review requires a different manager from the cashier and a submitted shift.'});
      return res.json({shift:data});
    }catch(e:any){
      console.error('[Pro Shift] review error:',e?.message);
      return res.status(503).json({error:'Unable to review shift.'});
    }
  });

  // Private, branch-isolated Pro manager read model. These are recorded
  // activities, not verified cash settlements or payroll/commission results.
  app.get('/api/orvix-pro/accountability', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, private');
    try {
      const ctx = await resolveProShiftActor(req, res, 'cashier_accountability_enabled');
      if (!ctx) return;
      if (!ctx.manager) return res.status(403).json({ error: 'Manager access required.' });
      const { account, branch } = ctx;
      const scope = (table: string) => supabaseAdmin!.from(table)
        .select(table === 'sales'
          ? 'id,staff_name,cashier_name,reference,total,amount_paid,payment_method,created_at,source_active'
          : 'id,sale_id,customer_name,status,delivery_cost,delivery_payment_method,rider_details,created_at,source_active')
        .eq('tenant_id', account.tenant_id).eq('branch_id', branch.id)
        .order('created_at', { ascending: false }).limit(125);
      const [salesResult, deliveryResult, usersResult] = await Promise.all([
        scope('sales'),
        scope('deliveries'),
        supabaseAdmin!.from('users')
          .select('id,name,role,is_active,created_at')
          .eq('tenant_id', account.tenant_id).eq('is_active', true).limit(150),
      ]);
      if (salesResult.error || deliveryResult.error || usersResult.error) {
        throw salesResult.error || deliveryResult.error || usersResult.error;
      }
      const sales = (salesResult.data || []).filter((item: any) => item.source_active !== false);
      const deliveries = (deliveryResult.data || []).filter((item: any) => item.source_active !== false);
      return res.json({
        branch: { id: branch.id, name: branch.branch_name },
        staff: usersResult.data || [],
        sales,
        deliveries,
        limitations: 'Read-only latest 125 branch sales/deliveries; employee matching by recorded name is indicative, not a payroll/commission or cash reconciliation ledger.',
      });
    } catch (error: any) {
      console.error('[Orvix Pro] accountability load failed:', error?.message);
      return res.status(503).json({ error: 'Could not load Pro activity records.' });
    }
  });

  app.get('/api/branches/bootstrap', async (req, res) => {
    const branchClient = await requireBranchRpcClient(req, res);
    if (!branchClient) return;

    const bootstrap = await branchClient.rpc('get_current_branch_bootstrap');
    const missingBootstrapRpc = isBranchRpcUnavailable(bootstrap.error);
    if (!bootstrap.error) {
      const context = await enrichBranchContacts(branchClient, bootstrap.data?.context);
      const directory = {
        ...bootstrap.data?.directory,
        branches: context?.branches || bootstrap.data?.directory?.branches || [],
      };
      return res.json({
        entitlement: bootstrap.data?.entitlement,
        serverRolloutEnabled: multiBranchFeatureEnabled,
        directory,
        context,
      });
    }
    if (!missingBootstrapRpc) return sendBranchRpcError(res, bootstrap.error);

    // Backward-compatible rollout path: still use one HTTP authentication
    // verification and avoid the old duplicate directory RPC.
    const [entitlementResult, contextResult] = await Promise.all([
      branchClient.rpc('get_current_branch_entitlement'),
      branchClient.rpc('get_current_branch_context'),
    ]);
    if (entitlementResult.error) return sendBranchRpcError(res, entitlementResult.error);
    if (contextResult.error) return sendBranchRpcError(res, contextResult.error);
    const context = await enrichBranchContacts(branchClient, contextResult.data);
    return res.json({
      entitlement: entitlementResult.data,
      serverRolloutEnabled: multiBranchFeatureEnabled,
      directory: context,
      context,
    });
  });

  app.get('/api/branches/entitlement', async (req, res) => {
    const branchClient = await requireBranchRpcClient(req, res);
    if (!branchClient) return;

    const { data, error } = await branchClient.rpc('get_current_branch_entitlement');
    if (error) return sendBranchRpcError(res, error);
    return res.json({
      entitlement: data,
      serverRolloutEnabled: multiBranchFeatureEnabled,
    });
  });

  app.get('/api/branches/context', async (req, res) => {
    const branchClient = await requireBranchRpcClient(req, res);
    if (!branchClient) return;

    const { data, error } = await branchClient.rpc('get_current_branch_context');
    if (error) return sendBranchRpcError(res, error);
    return res.json({ context: data });
  });

  app.get('/api/branches', async (req, res) => {
    const branchClient = await requireBranchRpcClient(req, res);
    if (!branchClient) return;

    const { data, error } = await branchClient.rpc('list_current_user_branches');
    if (error) return sendBranchRpcError(res, error);
    return res.json({ branchDirectory: data });
  });

  app.get('/api/branches/document-sources', async (req, res) => {
    const branchClient = await requireBranchRpcClient(req, res);
    if (!branchClient) return;
    const { data, error } = await branchClient.rpc('list_cross_branch_document_sources');
    if (error) return sendBranchRpcError(res, error);
    return res.json({ sources: data });
  });

  app.get('/api/sales/documents', async (req, res) => {
    const branchClient = await requireBranchRpcClient(req, res);
    if (!branchClient) return;
    const { data, error } = await branchClient.rpc('list_current_commercial_documents');
    if (error) return sendBranchRpcError(res, error);
    return res.json({ documents: Array.isArray(data) ? data : [] });
  });

  app.post('/api/sales/documents', async (req, res) => {
    const branchClient = await requireBranchRpcClient(req, res);
    if (!branchClient) return;
    const documentPayload = req.body?.document;
    if (!documentPayload || typeof documentPayload !== 'object' || Array.isArray(documentPayload)) {
      return res.status(400).json({ error: 'A sales document payload is required.' });
    }
    if (!Array.isArray(documentPayload.items) || documentPayload.items.length < 1 || documentPayload.items.length > 500) {
      return res.status(400).json({ error: 'A sales document requires between 1 and 500 items.' });
    }
    if (Buffer.byteLength(JSON.stringify(documentPayload), 'utf8') > 512_000) {
      return res.status(413).json({ error: 'Sales document payload is too large.' });
    }
    const { data, error } = await branchClient.rpc('save_current_sales_document', { p_document: documentPayload });
    if (error) return sendBranchRpcError(res, error);
    return res.status(201).json({ document: data });
  });

  app.patch('/api/sales/documents/:documentId', async (req, res) => {
    const branchClient = await requireBranchRpcClient(req, res);
    if (!branchClient) return;
    const documentId = String(req.params.documentId || '');
    const patch = req.body?.patch;
    if (!isUuid(documentId)) return res.status(400).json({ error: 'A valid sales document ID is required.' });
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      return res.status(400).json({ error: 'A sales document patch is required.' });
    }
    const { data, error } = await branchClient.rpc('update_current_sales_document', {
      p_document_id: documentId,
      p_patch: patch,
    });
    if (error) return sendBranchRpcError(res, error);
    return res.json({ document: data });
  });

  app.post('/api/branches/commercial-documents', async (req, res) => {
    const branchClient = await requireBranchRpcClient(req, res);
    if (!branchClient) return;
    if (!requireMultiBranchFeature(res)) return;

    const documentPayload = req.body?.document;
    if (!documentPayload || typeof documentPayload !== 'object' || Array.isArray(documentPayload)) {
      return res.status(400).json({ error: 'A commercial document payload is required.' });
    }
    if (!Array.isArray(documentPayload.items) || documentPayload.items.length < 1 || documentPayload.items.length > 500) {
      return res.status(400).json({ error: 'A document requires between 1 and 500 items.' });
    }
    const serializedBytes = Buffer.byteLength(JSON.stringify(documentPayload), 'utf8');
    if (serializedBytes > 512_000) {
      return res.status(413).json({ error: 'Commercial document payload is too large.' });
    }

    const { data, error } = await branchClient.rpc('create_cross_branch_commercial_document', {
      p_document: documentPayload,
    });
    if (error) return sendBranchRpcError(res, error);
    return res.status(201).json({ document: data });
  });

  app.patch('/api/branches/commercial-documents/:documentId', async (req, res) => {
    const branchClient = await requireBranchRpcClient(req, res);
    if (!branchClient) return;
    if (!requireMultiBranchFeature(res)) return;

    const documentId = String(req.params.documentId || '');
    if (!isUuid(documentId)) return res.status(400).json({ error: 'A valid document ID is required.' });

    const documentPayload = req.body?.document;
    if (!documentPayload || typeof documentPayload !== 'object' || Array.isArray(documentPayload)) {
      return res.status(400).json({ error: 'A commercial document payload is required.' });
    }
    if (!Array.isArray(documentPayload.items) || documentPayload.items.length < 1 || documentPayload.items.length > 500) {
      return res.status(400).json({ error: 'A document requires between 1 and 500 items.' });
    }
    const serializedBytes = Buffer.byteLength(JSON.stringify(documentPayload), 'utf8');
    if (serializedBytes > 512_000) {
      return res.status(413).json({ error: 'Commercial document payload is too large.' });
    }

    const { data, error } = await branchClient.rpc('update_cross_branch_commercial_document', {
      p_document_id: documentId,
      p_document: documentPayload,
    });
    if (error) return sendBranchRpcError(res, error);
    return res.json({ document: data });
  });

  app.post('/api/branches/commercial-documents/:documentId/convert', async (req, res) => {
    const branchClient = await requireBranchRpcClient(req, res);
    if (!branchClient) return;
    if (!requireMultiBranchFeature(res)) return;
    const documentId = String(req.params.documentId || '');
    const idempotencyKey = normalizeText(req.body?.idempotencyKey, 180);
    if (!isUuid(documentId)) return res.status(400).json({ error: 'A valid document ID is required.' });
    if (!idempotencyKey) return res.status(400).json({ error: 'A conversion idempotency key is required.' });

    const { data, error } = await branchClient.rpc('convert_cross_branch_document_to_sales', {
      p_document_id: documentId,
      p_idempotency_key: idempotencyKey,
    });
    if (error) return sendBranchRpcError(res, error);
    return res.json({ conversion: data });
  });

  app.post('/api/branches/stock-transfers', async (req, res) => {
    const branchClient = await requireBranchRpcClient(req, res);
    if (!branchClient) return;
    if (!requireMultiBranchFeature(res)) return;
    const fromBranchId = String(req.body?.fromBranchId || '');
    const toBranchId = String(req.body?.toBranchId || '');
    const productId = normalizeText(req.body?.productId, 180);
    const quantity = Number(req.body?.quantity);
    const idempotencyKey = normalizeText(req.body?.idempotencyKey, 180);
    const notes = normalizeText(req.body?.notes, 500);
    if (!isUuid(fromBranchId) || !isUuid(toBranchId) || fromBranchId === toBranchId) {
      return res.status(400).json({ error: 'Choose two valid, different branches.' });
    }
    if (!productId || !Number.isFinite(quantity) || quantity <= 0 || !idempotencyKey) {
      return res.status(400).json({ error: 'Product, positive quantity and idempotency key are required.' });
    }
    const { data, error } = await branchClient.rpc('transfer_stock_between_current_tenant_branches', {
      p_from_branch_id: fromBranchId,
      p_to_branch_id: toBranchId,
      p_product_id: productId,
      p_quantity: quantity,
      p_idempotency_key: idempotencyKey,
      p_notes: notes || null,
    });
    if (error) return sendBranchRpcError(res, error);
    return res.status(201).json({ transfer: data });
  });

  app.post('/api/branches/select', async (req, res) => {
    const branchClient = await requireBranchRpcClient(req, res);
    if (!branchClient) return;

    const scope = String(req.body?.scope || '').trim().toLowerCase();
    const branchId = req.body?.branchId == null || req.body?.branchId === ''
      ? null
      : String(req.body.branchId).trim();

    if (!BRANCH_SELECTION_SCOPES.has(scope)) {
      return res.status(400).json({ error: 'A valid branch selection scope is required.' });
    }
    if (branchId !== null && !isUuid(branchId)) {
      return res.status(400).json({ error: 'A valid branch ID is required.' });
    }
    if (scope === 'branch' && branchId === null) {
      return res.status(400).json({ error: 'A branch ID is required for branch selection.' });
    }

    const { data, error } = await branchClient.rpc('select_current_branch', {
      p_branch_id: branchId,
      p_scope: scope,
    });
    if (error) return sendBranchRpcError(res, error);
    return res.json({ context: data });
  });

  app.post('/api/branches/activate-primary', async (req, res) => {
    const branchClient = await requireBranchRpcClient(req, res);
    if (!branchClient) return;
    if (!requireMultiBranchFeature(res)) return;

    const { data, error } = await branchClient.rpc('activate_current_tenant_primary_branch');
    if (error) return sendBranchRpcError(res, error);
    return res.json({ context: data });
  });

  app.post('/api/branches', async (req, res) => {
    const branchClient = await requireBranchRpcClient(req, res);
    if (!branchClient) return;
    if (!requireMultiBranchFeature(res)) return;

    const textFields: Array<[string, unknown, number]> = [
      ['Branch name', req.body?.branchName, 120],
      ['Branch code', req.body?.branchCode, 20],
      ['Relationship type', req.body?.relationshipType, 40],
      ['Business name', req.body?.businessName, 160],
      ['Address', req.body?.address, 500],
      ['City', req.body?.city, 100],
      ['Region', req.body?.region, 100],
      ['District', req.body?.district, 100],
      ['Country', req.body?.country, 100],
      ['Phone', req.body?.phone, 40],
      ['Email', req.body?.email, 254],
      ['Opening date', req.body?.openingDate, 10],
    ];
    const invalidTextField = textFields.find(([, value]) => value != null && typeof value !== 'string');
    if (invalidTextField) {
      return res.status(400).json({ error: `${invalidTextField[0]} must be text.` });
    }
    if (req.body?.managerId != null && typeof req.body.managerId !== 'string') {
      return res.status(400).json({ error: 'Branch manager ID must be text.' });
    }
    const oversizedField = textFields.find(([, value, max]) => String(value || '').trim().length > max);
    if (oversizedField) {
      return res.status(400).json({ error: `${oversizedField[0]} is too long.` });
    }

    const branchName = normalizeText(req.body?.branchName, 120);
    const branchCode = normalizeText(req.body?.branchCode, 20).toUpperCase() || null;
    const relationshipType = String(req.body?.relationshipType || '').trim().toLowerCase();
    const managerId = req.body?.managerId == null || req.body?.managerId === ''
      ? null
      : String(req.body.managerId).trim();
    const openingDate = String(req.body?.openingDate || '').trim() || null;

    if (!branchName) {
      return res.status(400).json({ error: 'Branch name is required.' });
    }
    if (!BRANCH_RELATIONSHIP_TYPES.has(relationshipType)) {
      return res.status(400).json({ error: 'A valid branch relationship type is required.' });
    }
    if (managerId !== null && !isUuid(managerId)) {
      return res.status(400).json({ error: 'A valid branch manager ID is required.' });
    }
    if (openingDate !== null && !isIsoCalendarDate(openingDate)) {
      return res.status(400).json({ error: 'Opening date must be a valid YYYY-MM-DD date.' });
    }

    const { data, error } = await branchClient.rpc('create_current_tenant_branch', {
      p_branch_name: branchName,
      p_branch_code: branchCode,
      p_relationship_type: relationshipType,
      p_business_name: normalizeText(req.body?.businessName, 160) || null,
      p_address: normalizeText(req.body?.address, 500) || null,
      p_city: normalizeText(req.body?.city, 100) || null,
      p_region: normalizeText(req.body?.region, 100) || null,
      p_district: normalizeText(req.body?.district, 100) || null,
      p_country: normalizeText(req.body?.country, 100) || null,
      p_phone: normalizeText(req.body?.phone, 40) || null,
      p_email: normalizeEmail(req.body?.email) || null,
      p_opening_date: openingDate,
      p_manager_id: managerId,
    });
    if (error) return sendBranchRpcError(res, error);
    return res.status(201).json({ branch: data });
  });

  app.post('/api/branches/:branchId/logo', async (req, res) => {
    const branchClient = await requireBranchRpcClient(req, res);
    if (!branchClient) return;
    if (!requireMultiBranchFeature(res)) return;

    const branchId = String(req.params.branchId || '');
    if (!isUuid(branchId)) {
      return res.status(400).json({ error: 'A valid branch ID is required.' });
    }
    if (req.body?.logoLightUrl != null && typeof req.body.logoLightUrl !== 'string') {
      return res.status(400).json({ error: 'Light logo URL must be text.' });
    }
    if (req.body?.logoDarkUrl != null && typeof req.body.logoDarkUrl !== 'string') {
      return res.status(400).json({ error: 'Dark logo URL must be text.' });
    }

    const { data, error } = await branchClient.rpc('update_current_tenant_branch_logo', {
      p_branch_id: branchId,
      p_logo_light_url: normalizeText(req.body?.logoLightUrl, 2048) || null,
      p_logo_dark_url: normalizeText(req.body?.logoDarkUrl, 2048) || null,
    });
    if (error) return sendBranchRpcError(res, error);
    return res.json({ branch: data });
  });

  app.post('/api/branches/:branchId/logo-upload', async (req, res) => {
    const branchClient = await requireBranchRpcClient(req, res);
    if (!branchClient) return;
    if (!requireMultiBranchFeature(res)) return;
    if (!supabaseAdmin) return res.status(503).json({ error: 'Secure logo storage is unavailable.' });

    const branchId = String(req.params.branchId || '');
    const variant = String(req.body?.variant || '');
    const logoBase64 = String(req.body?.logoBase64 || '');
    if (!isUuid(branchId)) return res.status(400).json({ error: 'A valid branch ID is required.' });
    if (!['light', 'dark'].includes(variant)) return res.status(400).json({ error: 'A valid logo variant is required.' });
    const encoded = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(logoBase64)?.[1];
    if (!encoded) return res.status(400).json({ error: 'The branch logo must be a valid image.' });
    const buffer = Buffer.from(encoded, 'base64');
    if (!buffer.length || buffer.length > 1_000_000 || buffer[0] !== 0xff || buffer[1] !== 0xd8 || buffer[2] !== 0xff) {
      return res.status(400).json({ error: 'The optimized branch logo is invalid or too large.' });
    }

    const current = await branchClient
      .from('branches')
      .select('id,tenant_id,logo_light_url,logo_dark_url')
      .eq('id', branchId)
      .maybeSingle();
    if (current.error) return sendBranchRpcError(res, current.error);
    if (!current.data) return res.status(404).json({ error: 'Branch record was not found.' });

    // Authorize the exact branch-management operation before using the
    // server-side storage client. Supplying the current values makes this a
    // no-op permission probe and cannot alter another tenant's branding.
    const permission = await branchClient.rpc('update_current_tenant_branch_logo', {
      p_branch_id: branchId,
      p_logo_light_url: current.data.logo_light_url,
      p_logo_dark_url: current.data.logo_dark_url,
    });
    if (permission.error) return sendBranchRpcError(res, permission.error);

    const objectPath = `${current.data.tenant_id}/branches/${branchId}/logo-${variant}-${Date.now()}.jpg`;
    const upload = await supabaseAdmin.storage.from('tenant-logos').upload(objectPath, buffer, {
      contentType: 'image/jpeg',
      cacheControl: '31536000',
      upsert: false,
    });
    if (upload.error) {
      console.warn('[Branch API] Logo storage upload failed:', normalizeText(upload.error.message, 180));
      return res.status(502).json({ error: 'Branch logo could not be uploaded. Please try again.' });
    }
    const publicUrl = supabaseAdmin.storage.from('tenant-logos').getPublicUrl(objectPath).data?.publicUrl || '';
    if (!publicUrl.startsWith('https://')) return res.status(502).json({ error: 'Branch logo URL could not be created.' });

    const saved = await branchClient.rpc('update_current_tenant_branch_logo', {
      p_branch_id: branchId,
      p_logo_light_url: variant === 'light' ? publicUrl : current.data.logo_light_url,
      p_logo_dark_url: variant === 'dark' ? publicUrl : current.data.logo_dark_url,
    });
    if (saved.error) return sendBranchRpcError(res, saved.error);
    return res.json({ branch: saved.data });
  });

  app.get('/api/branches/:branchId/profile', async (req, res) => {
    const branchClient = await requireBranchRpcClient(req, res);
    if (!branchClient) return;
    const branchId = String(req.params.branchId || '');
    if (!isUuid(branchId)) return res.status(400).json({ error: 'A valid branch ID is required.' });
    const { data, error } = await branchClient
      .from('branches')
      .select('id,address,phone,email,logo_light_url,logo_dark_url')
      .eq('id', branchId)
      .maybeSingle();
    if (error) return sendBranchRpcError(res, error);
    if (!data) return res.status(404).json({ error: 'Branch not found.' });
    return res.json({ branch: {
      id: data.id,
      address: data.address,
      phone: data.phone,
      email: data.email,
      logoLightUrl: data.logo_light_url,
      logoDarkUrl: data.logo_dark_url,
    } });
  });

  app.patch('/api/branches/:branchId/profile', async (req, res) => {
    const branchClient = await requireBranchRpcClient(req, res);
    if (!branchClient) return;
    if (!requireMultiBranchFeature(res)) return;
    const branchId = String(req.params.branchId || '');
    if (!isUuid(branchId)) return res.status(400).json({ error: 'A valid branch ID is required.' });
    for (const [label, value, max] of [
      ['Address', req.body?.address, 500],
      ['Phone', req.body?.phone, 40],
      ['Email', req.body?.email, 254],
    ] as const) {
      if (value != null && typeof value !== 'string') return res.status(400).json({ error: `${label} must be text.` });
      if (String(value || '').trim().length > max) return res.status(400).json({ error: `${label} is too long.` });
    }
    const { data, error } = await branchClient.rpc('update_current_tenant_branch_profile', {
      p_branch_id: branchId,
      p_address: normalizeText(req.body?.address, 500) || null,
      p_phone: normalizeText(req.body?.phone, 40) || null,
      p_email: normalizeEmail(req.body?.email) || null,
    });
    if (error) return sendBranchRpcError(res, error);
    return res.json({ branch: data });
  });

  // Strict two-device control. A third device is rejected with a clear reason;
  // the server never silently removes a recently active device.
  app.post('/api/auth/session/start', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    if (!supabaseAdmin) {
      return sendExpectedSafeApiError(req, res, 'LOAD_ERROR', 503, 'session', {
        allowed: false,
        reasonCode: 'service_unavailable',
      });
    }
    const authUser = await getAuthenticatedBackendUser(req);
    if (!authUser?.id) {
      return sendExpectedSafeApiError(req, res, 'AUTH_ERROR', 401, 'session', {
        allowed: false,
        reasonCode: 'not_authenticated',
      });
    }
    const { deviceId, deviceLabel, userAgent } = req.body || {};
    if (!deviceId) {
      return sendExpectedSafeApiError(req, res, 'VALIDATION_ERROR', 400, 'session', {
        allowed: false,
        reasonCode: 'missing_device',
      });
    }

    try {
      let { data: profile } = await supabaseAdmin.from('users').select('id,tenant_id,account_type,role_key,role,is_active').eq('id', authUser.id).maybeSingle();

      // Older affiliate/partner accounts may predate the unified public.users
      // profile. Backfill that profile at their next authenticated login so the
      // user_sessions FK can record their real cloud presence as well.
      if (!profile) {
        const [{ data: partnerProfile }, { data: affiliateProfile }] = await Promise.all([
          supabaseAdmin.from('affiliate_partners')
            .select('display_name,phone_whatsapp,is_disabled')
            .eq('user_id', authUser.id)
            .maybeSingle(),
          supabaseAdmin.from('affiliates')
            .select('display_name,phone_whatsapp,is_disabled')
            .eq('user_id', authUser.id)
            .maybeSingle(),
        ]);
        const platformProfile = partnerProfile || affiliateProfile;
        if (platformProfile) {
          const accountType = partnerProfile ? 'partner' : 'affiliate';
          const { data: createdProfile, error: profileCreateError } = await supabaseAdmin
            .from('users')
            .upsert({
              id: authUser.id,
              email: authUser.email || null,
              name: platformProfile.display_name || authUser.email || accountType,
              role: 'Admin',
              role_key: accountType,
              account_type: accountType,
              phone: platformProfile.phone_whatsapp || null,
              username_phone: platformProfile.phone_whatsapp || null,
              password_hash: 'managed-by-supabase-auth',
              tenant_id: null,
              active_tenant: null,
              is_saas_staff: false,
              is_active: !platformProfile.is_disabled,
            }, { onConflict: 'id' })
            .select('id,tenant_id,account_type,role_key,role,is_active')
            .single();
          if (profileCreateError) throw profileCreateError;
          profile = createdProfile;
        }
      }

      // If no profile row exists yet, allow login (new user or staff without profile row)
      // If profile exists but is_active is explicitly false, block
      if (profile && profile.is_active === false) {
        return res.json({ allowed: false, reasonCode: 'account_inactive', reason: 'This account is not active.' });
      }

      const now = new Date().toISOString();

      // Check if this exact device already has an active session → reuse it
      const { data: sameDevice } = await supabaseAdmin.from('user_sessions').select('id')
        .eq('user_id', authUser.id).eq('device_id', String(deviceId)).eq('is_active', true).maybeSingle();
      if (sameDevice?.id) {
        await supabaseAdmin.from('user_sessions').update({ last_activity_at: now, device_label: deviceLabel || null, user_agent: String(userAgent || '').slice(0, 500), updated_at: now }).eq('id', sameDevice.id);
        return res.json({ allowed: true, sessionId: sameDevice.id });
      }

      // Count active sessions for this user
      const { count } = await supabaseAdmin.from('user_sessions').select('id', { count: 'exact', head: true })
        .eq('user_id', authUser.id).eq('is_active', true);

      if ((count || 0) >= 2) {
        // Auto-clean stale sessions older than 24h before blocking
        const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
        await supabaseAdmin.from('user_sessions')
          .update({ is_active: false, updated_at: now })
          .eq('user_id', authUser.id)
          .eq('is_active', true)
          .lt('last_activity_at', cutoff);

        // Recount after cleanup
        const { count: countAfter } = await supabaseAdmin.from('user_sessions').select('id', { count: 'exact', head: true })
          .eq('user_id', authUser.id).eq('is_active', true);

        if ((countAfter || 0) >= 2) {
          return res.json({
            allowed: false,
            reasonCode: 'device_limit',
            reason: 'This account is open on two devices. Log out from one device, then try again.'
          });
        }
      }

      const { data: created, error: createError } = await supabaseAdmin.from('user_sessions').insert({
        user_id: authUser.id,
        tenant_id: profile?.tenant_id || null,
        device_id: String(deviceId),
        device_label: deviceLabel || null,
        user_agent: String(userAgent || '').slice(0, 500),
        account_type: profile?.account_type || 'business_user',
        role_key: profile?.role_key || profile?.role || 'business_user',
        is_active: true,
        last_activity_at: now
      }).select('id').single();
      if (createError) throw createError;
      return res.json({ allowed: true, sessionId: created.id });
    } catch (error: any) {
      const safeError = createSafeServerError(error, {
        fallbackCode: 'LOAD_ERROR',
        context: 'session',
        language: getRequestSafeErrorLanguage(req),
        operation: 'cloud_session_start',
        metadata: { route: req.path, method: req.method },
      });
      return res.status(safeError.status).json({
        allowed: false,
        reasonCode: 'session_error',
        reason: safeError.body.message,
        ...safeError.body,
      });
    }
  });

  app.post('/api/auth/session/end', async (req, res) => {
    if (!supabaseAdmin) {
      return sendExpectedSafeApiError(req, res, 'LOAD_ERROR', 503, 'session', { ended: false });
    }
    const authUser = await getAuthenticatedBackendUser(req);
    if (!authUser?.id) {
      return sendExpectedSafeApiError(req, res, 'AUTH_ERROR', 401, 'session', { ended: false });
    }
    const sessionId = String(req.body?.sessionId || '');
    const now = new Date().toISOString();
    const { error } = await supabaseAdmin.from('user_sessions')
      .update({ is_active: false, logout_at: now, updated_at: now })
      .eq('id', sessionId).eq('user_id', authUser.id).eq('is_active', true);
    if (error) {
      return sendUnexpectedSafeApiError(req, res, error, {
        fallbackCode: 'LOAD_ERROR',
        context: 'session',
        operation: 'cloud_session_end',
        extra: { ended: false },
      });
    }
    return res.json({ ended: true });
  });

  app.post('/api/auth/session/touch', async (req, res) => {
    if (!supabaseAdmin) {
      return sendExpectedSafeApiError(req, res, 'LOAD_ERROR', 503, 'session', { touched: false });
    }
    const authUser = await getAuthenticatedBackendUser(req);
    if (!authUser?.id) {
      return sendExpectedSafeApiError(req, res, 'AUTH_ERROR', 401, 'session', { touched: false });
    }
    const now = new Date().toISOString();
    const { error } = await supabaseAdmin.from('user_sessions')
      .update({ last_activity_at: now, updated_at: now })
      .eq('id', String(req.body?.sessionId || '')).eq('user_id', authUser.id).eq('is_active', true);
    if (error) {
      return sendUnexpectedSafeApiError(req, res, error, {
        fallbackCode: 'LOAD_ERROR',
        context: 'session',
        operation: 'cloud_session_touch',
        extra: { touched: false },
      });
    }
    return res.json({ touched: true });
  });

  app.get('/api/auth/config', (req, res) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    return res.json({
      supabaseUrl: process.env.SUPABASE_URL || null,
      supabaseAnonKey: process.env.SUPABASE_ANON_KEY || null
    });
  });

  app.post('/api/subscriptions/azam-checkout', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    try {
      const tenantId = String(req.body?.tenantId || '');
      const planId = String(req.body?.planId || '').trim().toLowerCase();

      const authenticatedUser = await getAuthenticatedBackendUser(req);
      if (!authenticatedUser?.id) {
        return res.status(401).json({ error: 'Authentication required.' });
      }
      if (!SUBSCRIPTION_PACKAGE_IDS.has(planId) || !SUBSCRIPTION_PACKAGE_PRICES.has(planId)) {
        return res.status(400).json({ error: 'Choose Ruby, Diamond, or Tanzanite.' });
      }
      const exactAmount = SUBSCRIPTION_PACKAGE_PRICES.get(planId);
      const gatewayConfigured = Boolean(
        process.env.AZAMPAY_APP_NAME
        && process.env.AZAMPAY_CLIENT_ID
        && process.env.AZAMPAY_CLIENT_SECRET
      );

      if (!gatewayConfigured) {
        return res.status(503).json({
          error: 'Online payment is not active yet. Your package and amount are preserved; use the offline receipt option for manual verification.',
          reasonCode: 'gateway_not_configured',
          offlineAvailable: true,
          planId,
          exactAmount,
          currency: 'TZS',
        });
      }

      await requireTenantUser(req, tenantId);

      // Do not charge a customer until the merchant-specific AzamPay callback
      // signing contract has been configured and verified. This prevents a UI
      // success state from activating a package without trusted settlement.
      return res.status(503).json({
        error: 'AzamPay credentials are present, but verified callback activation is not enabled yet. Use the offline receipt option.',
        reasonCode: 'verified_callback_not_enabled',
        offlineAvailable: true,
        planId,
        exactAmount,
        currency: 'TZS',
      });
    } catch (error: any) {
      const status = Number(error?.status || 500);
      return res.status(status).json({
        error: error?.message || 'Online subscription checkout could not be started.',
        offlineAvailable: status >= 500,
      });
    }
  });

  app.post('/api/subscriptions/payment-proof-file', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    try {
      if (!supabaseAdmin) return res.status(503).json({ error: 'Storage service is unavailable.' });
      if (!req.is('application/json')) return res.status(415).json({ error: 'Content-Type application/json is required.' });
      const tenantId = String(req.body?.tenantId || '');
      const fileName = normalizeText(req.body?.fileName, 160);
      const fileType = String(req.body?.fileType || '').trim().toLowerCase();
      const receiptBase64 = String(req.body?.receiptBase64 || '');
      const originalFileSize = Number(req.body?.originalFileSize || 0);
      const requestedPackageId = String(req.body?.requestedPackageId || '').trim().toLowerCase();
      const note = normalizeText(req.body?.note, 500);
      const hasReceipt = receiptBase64.length > 0;
      const allowedTypes = new Map([['image/webp', 'webp']]);

      const submittingUser = await requireTenantUser(req, tenantId);
      if (!SUBSCRIPTION_PACKAGE_IDS.has(requestedPackageId) || !SUBSCRIPTION_PACKAGE_PRICES.has(requestedPackageId)) {
        return res.status(400).json({ error: 'Choose Ruby, Diamond, or Tanzanite.' });
      }
      if (!note && !hasReceipt) {
        return res.status(400).json({ error: 'Attach a receipt image or add the transaction reference/payment details.' });
      }

      let receiptPath: string | null = null;
      let fileBuffer: Buffer | null = null;
      if (hasReceipt) {
        if (!Number.isFinite(originalFileSize) || originalFileSize <= 0 || originalFileSize > 10 * 1024 * 1024) {
          return res.status(413).json({ error: 'Original receipt must be 10 MB or smaller.' });
        }
        if (!allowedTypes.has(fileType)) {
          return res.status(400).json({ error: 'Receipt must be converted to WebP before upload.' });
        }
        const dataUrlPrefix = `data:${fileType};base64,`;
        if (!receiptBase64.startsWith(dataUrlPrefix)) {
          return res.status(400).json({ error: 'Receipt content does not match its file type.' });
        }
        const encoded = receiptBase64.slice(dataUrlPrefix.length);
        fileBuffer = Buffer.from(encoded, 'base64');
        if (!fileBuffer.length || fileBuffer.length > 14 * 1024) {
          return res.status(413).json({ error: 'Optimized receipt must be 14 KB or smaller.' });
        }
        const signatureMatches = fileBuffer.length >= 12
          && fileBuffer.toString('ascii', 0, 4) === 'RIFF'
          && fileBuffer.toString('ascii', 8, 12) === 'WEBP';
        if (!signatureMatches) return res.status(400).json({ error: 'Receipt content does not match its declared file type.' });

        const { data: buckets, error: bucketsError } = await supabaseAdmin.storage.listBuckets();
        if (bucketsError) throw bucketsError;
        if (!buckets.some((bucket: any) => bucket.name === 'payment-proofs')) {
          const { error: bucketError } = await supabaseAdmin.storage.createBucket('payment-proofs', {
            public: false,
            fileSizeLimit: 2 * 1024 * 1024,
            allowedMimeTypes: Array.from(allowedTypes.keys()),
          });
          if (bucketError) throw bucketError;
        }

        const extension = allowedTypes.get(fileType);
        receiptPath = `${tenantId}/${Date.now()}-${randomUUID()}.${extension}`;
        const { error: uploadError } = await supabaseAdmin.storage
          .from('payment-proofs')
          .upload(receiptPath, fileBuffer, {
            contentType: fileType,
            upsert: false,
          });
        if (uploadError) throw uploadError;
      }

      const { data: tenant, error: tenantError } = await adminTable('tenants')
        .select('id, name, currency, currency_code')
        .eq('id', tenantId)
        .maybeSingle();
      if (tenantError || !tenant) {
        if (receiptPath) await supabaseAdmin.storage.from('payment-proofs').remove([receiptPath]);
        throw tenantError || new Error('Tenant account was not found.');
      }
      const submittedAt = new Date().toISOString();
      const proofRecord = {
        id: randomUUID(),
        tenant_id: tenantId,
        tenant_name: normalizeText(tenant.name, 160),
        requested_package_id: requestedPackageId,
        requested_package_name: requestedPackageId.charAt(0).toUpperCase() + requestedPackageId.slice(1),
        amount: SUBSCRIPTION_PACKAGE_PRICES.get(requestedPackageId),
        currency: normalizeText(tenant.currency_code || tenant.currency, 10) || 'TZS',
        status: 'pending',
        receipt_file_name: hasReceipt ? fileName : null,
        receipt_file_type: hasReceipt ? fileType : null,
        receipt_file_size: fileBuffer ? fileBuffer.length : null,
        receipt_file_url: receiptPath,
        note: note || null,
        submitted_by: submittingUser.id,
        submitted_at: submittedAt,
        created_at: submittedAt,
        updated_at: submittedAt,
      };
      const { data: proof, error: proofError } = await adminTable('tenant_payment_proofs')
        .insert(proofRecord)
        .select('id, status, requested_package_id, submitted_at')
        .single();
      if (proofError || !proof) {
        if (receiptPath) await supabaseAdmin.storage.from('payment-proofs').remove([receiptPath]);
        throw proofError || new Error('Payment request was not created.');
      }

      void sendTelegramAlert(
        `💰 <b>Payment approval needed</b>\n${normalizeText(tenant.name, 160)} submitted ${hasReceipt ? 'a receipt' : 'payment details'} for the ${proofRecord.requested_package_name} plan.\nAmount: ${proofRecord.currency} ${proofRecord.amount}\nOpen Super Admin → Approvals to review.`
      );

      return res.status(201).json({ proof, receiptPath, fileName });
    } catch (error: any) {
      return res.status(Number(error?.status || 500)).json({ error: error?.message || 'Receipt upload failed.' });
    }
  });

  // Platform-admin-only source of truth for Payment Approvals. Direct
  // browser SELECT on the RLS table can silently appear empty.
  app.get('/api/super-admin/payment-proofs', async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store, max-age=0, must-revalidate');
    res.setHeader('Vary', 'Authorization');
    try {
      await requirePlatformAdmin(req);
      const fields = 'id, tenant_id, tenant_name, requested_package_id, requested_package_name, amount, currency, status, receipt_file_name, receipt_file_type, receipt_file_url, note, submitted_by, submitted_at, reviewed_at, reviewed_by, rejected_reason';
      const [pending, recent] = await Promise.all([
        adminTable('tenant_payment_proofs').select(fields).eq('status', 'pending').order('submitted_at', { ascending: false }).limit(250),
        adminTable('tenant_payment_proofs').select(fields).order('submitted_at', { ascending: false }).limit(100),
      ]);
      if (pending.error) throw pending.error;
      if (recent.error) throw recent.error;
      const byId = new Map<string, any>();
      for (const proof of [...(pending.data || []), ...(recent.data || [])]) {
        byId.set(String(proof.id), proof);
      }
      return res.json({
        proofs: Array.from(byId.values()).sort((a, b) =>
          String(b.submitted_at || '').localeCompare(String(a.submitted_at || ''))),
        pendingCount: (pending.data || []).length,
      });
    } catch (error: any) {
      return platformAdminError(res, error);
    }
  });

  app.get('/api/super-admin/payment-proofs/:proofId/receipt', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    try {
      const adminUser = await requirePlatformAdmin(req);
      const proofId = String(req.params.proofId || '');
      if (!isUuid(proofId)) return res.status(400).json({ error: 'Invalid payment proof identifier.' });
      const { data: proof, error: proofError } = await adminTable('tenant_payment_proofs')
        .select('id, tenant_id, receipt_file_url')
        .eq('id', proofId)
        .maybeSingle();
      if (proofError) throw proofError;
      if (!proof?.receipt_file_url) return res.status(404).json({ error: 'Receipt file is not available for this request.' });
      const expectedPrefix = `${proof.tenant_id}/`;
      if (!String(proof.receipt_file_url).startsWith(expectedPrefix)) {
        return res.status(400).json({ error: 'Receipt path failed tenant validation.' });
      }
      const { data, error } = await supabaseAdmin!.storage
        .from('payment-proofs')
        .createSignedUrl(String(proof.receipt_file_url), 300);
      if (error || !data?.signedUrl) throw error || new Error('Signed receipt link was not created.');

      await adminTable('super_admin_audit_logs').insert({
        actor_user_id: adminUser.id,
        target_tenant_id: proof.tenant_id,
        action: 'tenant_payment_receipt_viewed',
        metadata: { paymentProofId: proof.id },
      });
      return res.json({ signedUrl: data.signedUrl, expiresIn: 300 });
    } catch (error: any) {
      return platformAdminError(res, error);
    }
  });

  app.post('/api/super-admin/payment-proofs/:proofId/reject', async (req, res) => {
    try {
      const adminUser = await requirePlatformAdmin(req);
      const proofId = String(req.params.proofId || '');
      const reason = normalizeText(req.body?.reason, 500);
      if (!isUuid(proofId)) return res.status(400).json({ error: 'Invalid payment proof identifier.' });
      if (!reason) return res.status(400).json({ error: 'A rejection reason is required.' });
      const now = new Date().toISOString();
      const { data: proof, error } = await adminTable('tenant_payment_proofs')
        .update({
          status: 'rejected',
          rejected_reason: reason,
          reviewed_at: now,
          reviewed_by: adminUser.id,
          updated_at: now,
        })
        .eq('id', proofId)
        .eq('status', 'pending')
        .select('id, tenant_id, tenant_name, status, rejected_reason, reviewed_at')
        .maybeSingle();
      if (error) throw error;
      if (!proof) return res.status(409).json({ error: 'This payment request is no longer pending.' });
      void sendTelegramAlert(`❌ <b>Payment rejected</b>\n${proof.tenant_name} — ${reason}`);
      return res.json({ proof });
    } catch (error: any) {
      return platformAdminError(res, error);
    }
  });

  app.get('/api/tenant/resolve', async (req, res) => {
    res.setHeader('Cache-Control', 'private, max-age=60, stale-while-revalidate=300');
    try {
      if (!supabaseAdmin) {
        return res.json({ kind: 'app', host: normalizeHost(req.query.host || req.headers['x-forwarded-host'] || req.headers.host), baseDomain: getBaseDomain() });
      }
      const host = req.query.host || req.headers['x-forwarded-host'] || req.headers.host;
      return res.json(await resolveTenantDomainCached(host));
    } catch (error: any) {
      console.warn('[Tenant Domain Resolve] Falling back to app mode:', error?.message || error);
      return res.status(200).json({
        kind: 'app',
        host: normalizeHost(req.query.host || req.headers['x-forwarded-host'] || req.headers.host),
        baseDomain: getBaseDomain(),
        warning: 'Tenant domain resolver is not fully configured yet.'
      });
    }
  });

  app.get('/api/tenant/slug/check', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    try {
      if (!supabaseAdmin) return res.status(503).json({ error: 'Supabase backend client is not configured' });
      const slug = cleanTenantSlug(req.query.slug);
      const tenantId = String(req.query.tenantId || '');
      if (!isTenantSlugValid(slug)) {
        return res.status(400).json({ available: false, slug, error: 'Slug is invalid or reserved.' });
      }
      const exists = await tenantSlugExists(slug, tenantId);
      return res.json({ available: !exists, slug, domain: `${slug}.${getBaseDomain()}` });
    } catch (error: any) {
      return res.status(400).json({ available: false, error: error?.message || 'Unable to check slug.' });
    }
  });

  // With no ?slug=, this shared handler returns
  // this tenant's own already-assigned (immutable-after-registration) domain instead
  // of an availability check. Public info -- same as what /api/tenant/resolve exposes.
  app.get('/api/tenant/slug', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    if (!supabaseAdmin) return res.status(503).json({ error: 'Supabase backend client is not configured' });
    const tenantId = String(req.query?.tenantId || '');
    if (!req.query?.slug && isUuid(tenantId)) {
      const { data: tenant, error } = await adminTable('tenants')
        .select('subdomain_slug, business_name_slug, primary_domain, is_domain_active')
        .eq('id', tenantId)
        .maybeSingle();
      if (error) return res.status(400).json({ error: error.message });
      const subdomainSlug = (tenant as any)?.subdomain_slug || null;
      return res.status(200).json({
        subdomainSlug,
        businessNameSlug: (tenant as any)?.business_name_slug || null,
        primaryDomain: (tenant as any)?.primary_domain || (subdomainSlug ? `${subdomainSlug}.${getBaseDomain()}` : null),
        isDomainActive: (tenant as any)?.is_domain_active !== false,
      });
    }
    const slug = cleanTenantSlug(req.query?.slug);
    if (!isTenantSlugValid(slug)) return res.status(400).json({ available: false, slug, error: 'Slug is invalid or reserved.' });
    const exists = await tenantSlugExists(slug, tenantId);
    return res.json({ available: !exists, slug, domain: `${slug}.${getBaseDomain()}` });
  });

  // activeTenant on the client bootstraps from a local cache written once at
  // registration time and otherwise never re-synced -- a Super Admin business
  // type correction only reaches an already-open tab via Realtime. This gives
  // every fresh session a one-time, authoritative check against the database
  // so a closed/reopened tab always ends up correct too.
  app.get('/api/tenant/business-type', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    try {
      const tenantId = String(req.query?.tenantId || '');
      await requireTenantUser(req, tenantId);
      const { data: tenant, error } = await adminTable('tenants')
        .select('business_type')
        .eq('id', tenantId)
        .maybeSingle();
      if (error) throw error;
      return res.json({ businessType: (tenant as any)?.business_type === 'pharmacy' ? 'pharmacy' : 'retail' });
    } catch (error: any) {
      return res.status(error?.status || 500).json({ error: error?.message || 'Unable to load business type.' });
    }
  });

  app.post('/api/tenant/slug', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    try {
      if (!supabaseAdmin) return res.status(503).json({ error: 'Supabase backend client is not configured' });
      const tenantId = String(req.body?.tenantId || '');
      const requestedSlug = req.body?.slug;
      if (!isUuid(tenantId)) return res.status(400).json({ error: 'Invalid tenant identifier.' });
      await requireTenantUser(req, tenantId);

      const { data: currentTenant, error: tenantError } = await adminTable('tenants')
        .select('id, name, business_name, business_name_slug, subdomain_slug')
        .eq('id', tenantId)
        .maybeSingle();
      if (tenantError) throw tenantError;
      if (!currentTenant) return res.status(404).json({ error: 'Tenant not found.' });
      if (currentTenant.subdomain_slug || currentTenant.business_name_slug) {
        return res.status(409).json({
          error: 'Business Name Slug is already saved and cannot be changed.',
          slug: currentTenant.subdomain_slug || currentTenant.business_name_slug,
          domain: `${currentTenant.subdomain_slug || currentTenant.business_name_slug}.${getBaseDomain()}`
        });
      }

      const slug = await generateUniqueTenantSlug(currentTenant.business_name || currentTenant.name, requestedSlug, tenantId);
      const domain = `${slug}.${getBaseDomain()}`;
      const { data: updatedTenant, error: updateError } = await adminTable('tenants')
        .update({
          business_name: currentTenant.business_name || currentTenant.name,
          business_name_slug: slug,
          subdomain_slug: slug,
          primary_domain: domain,
          domain_status: 'active',
          is_domain_active: true,
          updated_at: new Date().toISOString()
        })
        .eq('id', tenantId)
        .select(tenantDomainSelect)
        .single();
      if (updateError) throw updateError;
      return res.json({ success: true, slug, domain, tenant: mapTenantDomainRecord(updatedTenant) });
    } catch (error: any) {
      const isRawDbError = Boolean(error?.code || error?.details || error?.hint);
      return res.status(400).json({
        error: isRawDbError ? 'Unable to save Business Name Slug. Please try again.' : (error?.message || 'Unable to save Business Name Slug.')
      });
    }
  });

  app.get('/api/platform-records/:type/:scope?', async (req, res) => {
    try {
      const recordType = sanitizeRecordType(req.params.type);
      const scopeId = sanitizeScopeId(req.params.scope);
      if (!isSafeRecordToken(recordType) || !isSafeRecordToken(scopeId)) {
        return res.status(400).json({ error: 'Invalid platform record request.' });
      }
      if (!PUBLIC_PLATFORM_RECORD_TYPES.has(recordType)) {
        return res.status(403).json({ error: 'This platform record is not public.' });
      }
      if (!supabaseAdmin) return res.status(503).json({ error: 'Supabase backend client is not configured' });

      const { data: platformRecord, error: platformError } = await adminTable('super_admin_platform_records')
        .select('payload, updated_at')
        .eq('record_type', recordType)
        .eq('scope_id', scopeId)
        .maybeSingle();
      if (platformError) throw platformError;
      if (platformRecord?.payload !== undefined) {
        res.setHeader('Cache-Control', recordType === 'public_landing_settings'
          ? 'public, max-age=60, stale-while-revalidate=300'
          : 'no-store, max-age=0');
        return res.json({ payload: platformRecord.payload, updatedAt: platformRecord.updated_at || null });
      }

      if (recordType === 'public_landing_settings') {
        res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
        return res.json({ payload: null, updatedAt: null });
      }

      const { data: legacyRecord, error: legacyError } = await adminTable('tenant_data')
        .select('payload, updated_at')
        .eq('tenant_id', 'saas-global')
        .eq('data_key', `${recordType}__${scopeId}`)
        .maybeSingle();
      if (legacyError) throw legacyError;
      res.setHeader('Cache-Control', 'no-store, max-age=0');
      return res.json({ payload: legacyRecord?.payload ?? null, updatedAt: legacyRecord?.updated_at || null });
    } catch (error: any) {
      return res.status(Number(error?.status || 500)).json({ error: error?.message || 'Platform record request failed' });
    }
  });

  app.get('/api/super-admin/overview', async (req, res) => {
    try {
      await requirePlatformAdmin(req);
      // This payload changes continuously (sessions, subscribers, payments).
      // Prevent browser/edge ETag revalidation from returning an empty 304 body
      // to the dashboard's JSON loader.
      res.setHeader('Cache-Control', 'private, no-store, max-age=0, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Vary', 'Authorization');
      if (superAdminOverviewCache && superAdminOverviewCache.expiresAt > Date.now()) {
        return res.json(superAdminOverviewCache.value);
      }
      const requiredSelect = async (label: string, query: PromiseLike<any>) => {
        const result = await query;
        if (result?.error) {
          console.error(`[Super Admin Overview] ${label} unavailable:`, result.error.message || result.error);
          const overviewError: any = new Error(`Live Super Admin data source "${label}" is unavailable.`);
          overviewError.status = 503;
          throw overviewError;
        }
        return result?.data || [];
      };

      if (!superAdminOverviewRequest) {
        superAdminOverviewRequest = (async () => {
          const [
            tenants,
            users,
            sessions,
            onlineSessions,
            affiliates,
            affiliatePartners,
            referrals,
            sourceTracking,
            referredCustomers,
            commissions,
            payouts,
            auditLogs
          ] = await Promise.all([
            requiredSelect('tenants', adminTable('tenants').select('id,name,business_name,created_at,subscription_plan,selected_package_id,active_package_id,subscription_status,subscription_start_date,subscription_end_date,tax_rate,country,city,company_settings,business_settings').order('name', { ascending: true })),
            requiredSelect('users', adminTable('users').select('id,tenant_id,name,email,phone,username_phone,account_type,role,role_key,role_permissions,is_active,is_saas_staff,created_at,profile_image_url,trial_start_date,trial_end_date').order('name', { ascending: true })),
            requiredSelect('user_sessions', adminTable('user_sessions').select('id,user_id,tenant_id,account_type,is_active,login_at,logout_at,last_activity_at,updated_at,device_label,ip_hint').order('last_activity_at', { ascending: false }).limit(500)),
            requiredSelect('online_user_sessions', adminTable('user_sessions').select('id,user_id,tenant_id,account_type,role_key,is_active,login_at,logout_at,last_activity_at,updated_at,device_id,device_label').eq('is_active', true).is('logout_at', null).gte('last_activity_at', new Date(Date.now() - 7 * 60 * 1000).toISOString()).order('last_activity_at', { ascending: false }).limit(2000)),
            requiredSelect('affiliates', adminTable('affiliates').select('id,user_id,display_name,referral_code,promo_code,status,parent_super_agent_id,parent_agent_id,total_revenue,gross_commission,withholding_tax,net_payout,customers_count,is_disabled,created_at').order('created_at', { ascending: false })),
            requiredSelect('affiliate_partners', adminTable('affiliate_partners').select('id,user_id,display_name,promo_code,status,total_revenue,manager_commission,withholding_tax,net_payout,sub_affiliate_count,is_disabled,created_at').order('created_at', { ascending: false })),
            requiredSelect('affiliate_referrals', adminTable('affiliate_referrals').select('id,affiliate_id,registered_user_id,registered_tenant_id,sub_affiliate_id,promo_code_used,referral_code,status,created_at').order('created_at', { ascending: false }).limit(1000)),
            requiredSelect('subscriber_source_tracking', adminTable('subscriber_source_tracking').select('id,subscriber_user_id,tenant_id,affiliate_id,sub_affiliate_id,parent_super_agent_id:parent_agent_id,source_type,promo_code_used,referral_code_used,revenue_generated,status,created_at').order('created_at', { ascending: false }).limit(2000)),
            requiredSelect('referred_customers', adminTable('referred_customers').select('id,tenant_id,customer_id,customer_name,phone_number,package_id,package_name,amount_paid,payment_status,subscription_start_date,subscription_end_date,promo_code_used,referral_code_used,affiliate_id,sub_affiliate_id,parent_super_agent_id,commission_amount,commission_status,created_at').order('created_at', { ascending: false }).limit(2000)),
            requiredSelect('affiliate_commissions', adminTable('affiliate_commissions').select('id,affiliate_id,amount,gross_revenue,gross_commission,withholding_tax,net_payout,payout_status,status,created_at,available_at,paid_at').order('created_at', { ascending: false }).limit(1000)),
            requiredSelect('affiliate_payouts', adminTable('affiliate_payouts').select('id,affiliate_id,amount,net_payout,currency,payout_method,payout_reference,status,requested_at,processed_at,created_at').order('created_at', { ascending: false }).limit(1000)),
            requiredSelect('super_admin_audit_logs', adminTable('super_admin_audit_logs').select('id,actor_user_id,target_user_id,target_tenant_id,action,metadata,created_at').order('created_at', { ascending: false }).limit(250))
          ]);
          const value = {
            tenants, users, workspaces: [], sessions, onlineSessions, affiliates, affiliatePartners,
            referrals, sourceTracking, referredCustomers, commissions, payouts, auditLogs
          };
          superAdminOverviewCache = { value, expiresAt: Date.now() + SUPER_ADMIN_OVERVIEW_CACHE_TTL_MS };
          return value;
        })().finally(() => {
          superAdminOverviewRequest = null;
        });
      }

      return res.json(await superAdminOverviewRequest);
    } catch (error: any) {
      return platformAdminError(res, error);
    }
  });

  app.get('/api/super-admin/tenants/:tenantId/workspace', async (req, res) => {
    try {
      await requirePlatformAdmin(req);
      const tenantId = String(req.params.tenantId || '');
      if (!isUuid(tenantId)) return res.status(400).json({ error: 'Invalid tenant identifier.' });
      res.setHeader('Cache-Control', 'private, no-store, max-age=0');
      res.setHeader('Vary', 'Authorization');
      const { data, error } = await supabaseAdmin!.rpc('get_tenant_workspace_snapshot', { p_tenant_id: tenantId });
      if (error) throw error;
      return res.json({ workspace: data || { tenant_id: tenantId, payload: {}, updated_at: null } });
    } catch (error: any) {
      return platformAdminError(res, error);
    }
  });

  app.get('/api/super-admin/tenants/:tenantId/branch-access', async (req, res) => {
    try {
      await requirePlatformAdmin(req);
      const tenantId = String(req.params.tenantId || '');
      if (!isUuid(tenantId)) return res.status(400).json({ error: 'Invalid tenant identifier.' });

      const [{ data: tenant, error: tenantError }, { data: entitlement, error: entitlementError }, { count, error: countError }, { data: rolloutRecord, error: rolloutError }] = await Promise.all([
        adminTable('tenants')
          .select('id, name, subscription_plan, selected_package_id, active_package_id, subscription_status, subscription_start_date, subscription_end_date')
          .eq('id', tenantId)
          .maybeSingle(),
        adminTable('tenant_branch_entitlements')
          .select('tenant_id, feature_enabled, additional_branch_slots, grant_reason, granted_at, updated_at')
          .eq('tenant_id', tenantId)
          .maybeSingle(),
        adminTable('branches')
          .select('id', { count: 'exact', head: true })
          .eq('tenant_id', tenantId)
          .is('archived_at', null),
        adminTable('super_admin_platform_records')
          .select('payload')
          .eq('record_type', 'feature_flag')
          .eq('scope_id', 'multi_branch')
          .maybeSingle()
      ]);
      if (tenantError) throw tenantError;
      if (!tenant) return res.status(404).json({ error: 'Tenant not found.' });
      if (entitlementError) throw entitlementError;
      if (countError) throw countError;
      if (rolloutError) throw rolloutError;

      const activePackageId = String(tenant.active_package_id || '').toLowerCase() || null;
      const additionalGrantedSlots = Math.max(0, Number(entitlement?.additional_branch_slots || 0));
      const currentPhysicalBranchCount = Number(count || 0);
      const isActiveTanzanite = activePackageId === 'tanzanite' && tenant.subscription_status === 'active';

      return res.json({
        tenant,
        branchAccess: {
          serverRolloutEnabled: multiBranchFeatureEnabled,
          databaseRolloutEnabled: rolloutRecord?.payload?.enabled === true,
          tenantFeatureEnabled: entitlement?.feature_enabled === true,
          additionalGrantedSlots,
          defaultTotalBranches: isActiveTanzanite ? 2 : 1,
          effectiveTotalBranches: isActiveTanzanite ? 2 + additionalGrantedSlots : 1,
          currentPhysicalBranchCount,
          grantReason: entitlement?.grant_reason || '',
          grantedAt: entitlement?.granted_at || null,
          updatedAt: entitlement?.updated_at || null
        }
      });
    } catch (error: any) {
      return platformAdminError(res, error);
    }
  });

  app.post('/api/super-admin/tenants/:tenantId/activate-package', async (req, res) => {
    try {
      const adminUser = await requirePlatformAdmin(req);
      const tenantId = String(req.params.tenantId || '');
      if (!isUuid(tenantId)) return res.status(400).json({ error: 'Invalid tenant identifier.' });

      const packageId = String(req.body?.packageId || '').trim().toLowerCase();
      const reason = normalizeText(req.body?.reason, 500);
      const durationDays = Number(req.body?.durationDays || 30);
      const paymentProofId = req.body?.paymentProofId ? String(req.body.paymentProofId) : null;
      const idempotencyKey = paymentProofId
        ? `payment-proof:${paymentProofId}`
        : normalizeText(req.body?.idempotencyKey, 180);
      const enableBranches = req.body?.enableBranches === true;

      if (!SUBSCRIPTION_PACKAGE_IDS.has(packageId)) {
        return res.status(400).json({ error: 'Ruby, Diamond, or Tanzanite package is required.' });
      }
      if (!reason) return res.status(400).json({ error: 'An administrator reason is required.' });
      if (!Number.isInteger(durationDays) || durationDays < 1 || durationDays > 366) {
        return res.status(400).json({ error: 'Package duration must be between 1 and 366 days.' });
      }
      if (paymentProofId && !isUuid(paymentProofId)) {
        return res.status(400).json({ error: 'Invalid payment proof identifier.' });
      }
      let paidAmount: number | null = null;
      let paidCurrency: string | null = null;
      if (paymentProofId) {
        const { data: proof, error: proofError } = await adminTable('tenant_payment_proofs')
          .select('id, tenant_id, requested_package_id, status, amount, currency')
          .eq('id', paymentProofId)
          .maybeSingle();
        if (proofError) throw proofError;
        if (!proof || proof.tenant_id !== tenantId || proof.status !== 'pending') {
          return res.status(400).json({ error: 'The payment proof is not pending for the selected tenant.' });
        }
        if (String(proof.requested_package_id || '').toLowerCase() !== packageId) {
          return res.status(400).json({ error: 'The activated package must match the package on the payment proof.' });
        }
        paidAmount = Number.isFinite(Number(proof.amount)) && Number(proof.amount) > 0 ? Number(proof.amount) : null;
        paidCurrency = proof.currency || null;
      }
      if (!idempotencyKey) {
        return res.status(400).json({ error: 'An activation idempotency key is required.' });
      }

      void adminUser;
      const rpcClient = createAuthenticatedSupabaseClient(req);
      if (!rpcClient) {
        return res.status(503).json({ error: 'Authenticated Supabase client is not configured.' });
      }
      const { data, error } = await rpcClient.rpc('activate_tenant_package_period', {
        p_tenant_id: tenantId,
        p_package_id: packageId,
        p_duration_days: durationDays,
        p_reason: reason,
        p_enable_branches: enableBranches,
        p_payment_proof_id: paymentProofId,
        p_idempotency_key: idempotencyKey
      });
      if (error) throw error;
      void sendTelegramAlert(`✅ <b>Payment approved</b>\n${packageId.charAt(0).toUpperCase() + packageId.slice(1)} package activated for ${durationDays} days.\nReason: ${reason}`);

      // Commission V2: each independently approved paid subscription (including
      // renewals) yields exactly one 10% event; free trials and grants yield none.
      // A unique payment-proof key inside the database prevents retries from duplicating rewards.
      if (paymentProofId && paidAmount !== null && data?.applied !== false) {
        try {
          const { error: creditError } = await supabaseAdmin!.rpc('credit_affiliate_subscription_v2', {
            p_tenant_id: tenantId,
            p_payment_proof_id: paymentProofId,
          });
          if (creditError) console.warn('[affiliate-v2] Paid renewal credit deferred:', normalizeText(creditError.message, 200));
        } catch (err: any) {
          console.warn('[affiliate-v2] Paid renewal credit unavailable:', normalizeText(err?.message, 200));
        }
      }

      return res.json(data);
    } catch (error: any) {
      return platformAdminError(res, error);
    }
  });

  app.post('/api/super-admin/notifications', async (req, res) => {
    try {
      await requirePlatformAdmin(req);
      const tenantIdsRaw = Array.isArray(req.body?.tenantIds) ? req.body.tenantIds : [];
      const tenantIds = tenantIdsRaw.map((id: unknown) => String(id || '')).filter((id: string) => isUuid(id));
      if (tenantIds.length === 0) {
        return res.status(400).json({ error: 'At least one valid target tenant is required.' });
      }
      const title = normalizeText(req.body?.title, 200);
      const message = normalizeText(req.body?.message, 2000);
      const priority = String(req.body?.priority || 'normal').trim().toLowerCase();
      if (!title) return res.status(400).json({ error: 'A notification title is required.' });
      if (!message) return res.status(400).json({ error: 'A notification message is required.' });

      const rpcClient = createAuthenticatedSupabaseClient(req);
      if (!rpcClient) return res.status(503).json({ error: 'Authenticated Supabase client is not configured.' });
      const { data, error } = await rpcClient.rpc('super_admin_send_notification', {
        p_tenant_ids: tenantIds,
        p_title: title,
        p_message: message,
        p_priority: priority,
      });
      if (error) throw error;
      return res.json(data);
    } catch (error: any) {
      return platformAdminError(res, error);
    }
  });

  app.post('/api/super-admin/affiliate-notifications', async (req, res) => {
    try {
      await requirePlatformAdmin(req);
      const affiliateIdsRaw = Array.isArray(req.body?.affiliateIds) ? req.body.affiliateIds : [];
      const partnerIdsRaw = Array.isArray(req.body?.partnerIds) ? req.body.partnerIds : [];
      const affiliateIds = affiliateIdsRaw.map((id: unknown) => String(id || '')).filter((id: string) => isUuid(id));
      const partnerIds = partnerIdsRaw.map((id: unknown) => String(id || '')).filter((id: string) => isUuid(id));
      if (affiliateIds.length === 0 && partnerIds.length === 0) {
        return res.status(400).json({ error: 'At least one valid target affiliate or partner is required.' });
      }
      const title = normalizeText(req.body?.title, 200);
      const message = normalizeText(req.body?.message, 2000);
      const priority = String(req.body?.priority || 'normal').trim().toLowerCase();
      if (!title) return res.status(400).json({ error: 'A notification title is required.' });
      if (!message) return res.status(400).json({ error: 'A notification message is required.' });

      const rpcClient = createAuthenticatedSupabaseClient(req);
      if (!rpcClient) return res.status(503).json({ error: 'Authenticated Supabase client is not configured.' });
      const { data, error } = await rpcClient.rpc('super_admin_send_affiliate_notification', {
        p_affiliate_ids: affiliateIds,
        p_partner_ids: partnerIds,
        p_title: title,
        p_message: message,
        p_priority: priority,
      });
      if (error) throw error;
      return res.json(data);
    } catch (error: any) {
      return platformAdminError(res, error);
    }
  });

  app.put('/api/super-admin/tenants/:tenantId/branch-capacity', async (req, res) => {
    try {
      await requirePlatformAdmin(req);
      const tenantId = String(req.params.tenantId || '');
      if (!isUuid(tenantId)) return res.status(400).json({ error: 'Invalid tenant identifier.' });
      const additionalBranchSlots = Number(req.body?.additionalBranchSlots);
      const featureEnabled = req.body?.featureEnabled === true;
      const reason = normalizeText(req.body?.reason, 500);
      if (!Number.isInteger(additionalBranchSlots) || additionalBranchSlots < 0 || additionalBranchSlots > 10000) {
        return res.status(400).json({ error: 'Additional branch slots must be a non-negative whole number.' });
      }
      if (!reason) return res.status(400).json({ error: 'An administrator reason is required.' });

      const rpcClient = createAuthenticatedSupabaseClient(req);
      if (!rpcClient) return res.status(503).json({ error: 'Authenticated Supabase client is not configured.' });
      const { data, error } = await rpcClient.rpc('configure_tenant_branch_capacity', {
        p_tenant_id: tenantId,
        p_additional_branch_slots: additionalBranchSlots,
        p_feature_enabled: featureEnabled,
        p_reason: reason
      });
      if (error) throw error;
      return res.json({ branchAccess: data });
    } catch (error: any) {
      return platformAdminError(res, error);
    }
  });

  app.put('/api/super-admin/multibranch-rollout', async (req, res) => {
    try {
      await requirePlatformAdmin(req);
      const enabled = req.body?.enabled;
      const reason = normalizeText(req.body?.reason, 500);
      if (typeof enabled !== 'boolean') return res.status(400).json({ error: 'Enabled state is required.' });
      if (!reason) return res.status(400).json({ error: 'An administrator reason is required.' });
      const rpcClient = createAuthenticatedSupabaseClient(req);
      if (!rpcClient) return res.status(503).json({ error: 'Authenticated Supabase client is not configured.' });
      const { data, error } = await rpcClient.rpc('configure_multibranch_rollout', {
        p_enabled: enabled,
        p_reason: reason
      });
      if (error) throw error;
      return res.json({ rollout: data, serverRolloutEnabled: multiBranchFeatureEnabled });
    } catch (error: any) {
      return platformAdminError(res, error);
    }
  });

  app.patch('/api/super-admin/users/:id', async (req, res) => {
    try {
      const adminUser = await requirePlatformAdmin(req);
      const targetUserId = String(req.params.id || '');
      if (!isUuid(targetUserId)) return res.status(400).json({ error: 'Invalid user identifier.' });
      const { name, email, phone, roleKey, rolePermissions, isActive, businessType } = req.body || {};
      const updates: Record<string, any> = {};
      if (typeof name === 'string') updates.name = normalizeText(name);
      if (typeof email === 'string') updates.email = normalizeEmail(email);
      if (typeof phone === 'string') {
        updates.phone = normalizeText(phone, 40);
        updates.username_phone = phone.replace(/\D/g, '') || normalizeText(phone, 40);
      }
      if (typeof roleKey === 'string') updates.role_key = normalizeText(roleKey, 80);
      if (rolePermissions && typeof rolePermissions === 'object') updates.role_permissions = rolePermissions;
      if (typeof isActive === 'boolean') updates.is_active = isActive;

      const normalizedBusinessType = typeof businessType === 'string' && ['retail', 'pharmacy'].includes(businessType)
        ? businessType
        : undefined;
      if (typeof businessType === 'string' && !normalizedBusinessType) {
        return res.status(400).json({ error: 'Business type must be "retail" or "pharmacy".' });
      }

      if (Object.keys(updates).length === 0 && !normalizedBusinessType) {
        return res.status(400).json({ error: 'No user fields supplied.' });
      }

      let data: any = null;
      if (Object.keys(updates).length > 0) {
        const { data: updatedUser, error } = await adminTable('users')
          .update(updates)
          .eq('id', targetUserId)
          .select('*')
          .single();
        if (error) throw error;
        data = updatedUser;
      } else {
        const { data: existingUser, error } = await adminTable('users')
          .select('*')
          .eq('id', targetUserId)
          .single();
        if (error) throw error;
        data = existingUser;
      }

      if (typeof email === 'string' && normalizeEmail(email)) {
        await supabaseAdmin!.auth.admin.updateUserById(targetUserId, { email: normalizeEmail(email), email_confirm: true });
      }

      const targetTenantId = (data as any)?.tenant_id || null;
      if (normalizedBusinessType && targetTenantId) {
        const { error: tenantError } = await adminTable('tenants')
          .update({ business_type: normalizedBusinessType })
          .eq('id', targetTenantId);
        if (tenantError) throw tenantError;
      }

      await adminTable('super_admin_audit_logs').insert({
        actor_user_id: adminUser.id,
        target_user_id: targetUserId,
        target_tenant_id: targetTenantId,
        action: 'user_updated',
        metadata: normalizedBusinessType ? { ...updates, business_type: normalizedBusinessType } : updates
      });

      return res.json({ user: data, businessType: normalizedBusinessType || undefined });
    } catch (error: any) {
      return platformAdminError(res, error);
    }
  });

  app.post('/api/super-admin/users/:id/reset-password', async (req, res) => {
    try {
      const adminUser = await requirePlatformAdmin(req);
      const targetUserId = String(req.params.id || '');
      if (!isUuid(targetUserId)) return res.status(400).json({ error: 'Invalid user identifier.' });
      const password = String(req.body?.password || '');
      if (!isStrongPassword(password)) return res.status(400).json({ error: 'Password must be 10+ characters and include letters and numbers.' });

      const { data: targetUser } = await adminTable('users')
        .select('tenant_id')
        .eq('id', targetUserId)
        .maybeSingle();
      const { error } = await supabaseAdmin!.auth.admin.updateUserById(targetUserId, { password });
      if (error) throw error;

      await adminTable('super_admin_audit_logs').insert({
        actor_user_id: adminUser.id,
        target_user_id: targetUserId,
        target_tenant_id: (targetUser as any)?.tenant_id || null,
        action: 'password_reset',
        metadata: { source: 'super_admin_dashboard' }
      });

      return res.json({ success: true });
    } catch (error: any) {
      return platformAdminError(res, error);
    }
  });

  app.delete('/api/super-admin/users/:id', async (req, res) => {
    try {
      const adminUser = await requirePlatformAdmin(req);
      const targetUserId = String(req.params.id || '');
      if (!isUuid(targetUserId)) return res.status(400).json({ error: 'Invalid user identifier.' });
      if (targetUserId === adminUser.id) return res.status(400).json({ error: 'You cannot delete your own Super Admin account.' });

      const { data: targetUser, error: targetError } = await adminTable('users')
        .select('id, tenant_id, account_type')
        .eq('id', targetUserId)
        .maybeSingle();
      if (targetError) throw targetError;
      if (!targetUser) return res.status(404).json({ error: 'User not found.' });

      const tenantId = (targetUser as any).tenant_id || null;
      const tenantOwnedUsers = tenantId
        ? await adminTable('users').select('id').eq('tenant_id', tenantId)
        : { data: [] as any[], error: null };
      if (tenantOwnedUsers.error) throw tenantOwnedUsers.error;

      for (const tenantUser of tenantOwnedUsers.data || [{ id: targetUserId }]) {
        await supabaseAdmin!.auth.admin.deleteUser((tenantUser as any).id);
      }
      if (tenantId) {
        await adminTable('tenants').delete().eq('id', tenantId);
      } else {
        await adminTable('users').delete().eq('id', targetUserId);
      }

      await adminTable('super_admin_audit_logs').insert({
        actor_user_id: adminUser.id,
        target_user_id: null,
        target_tenant_id: tenantId,
        action: 'tenant_or_user_deleted',
        metadata: { deleted_user_id: targetUserId, deleted_tenant_id: tenantId }
      });

      return res.json({ success: true });
    } catch (error: any) {
      return platformAdminError(res, error);
    }
  });

  app.post('/api/super-admin/staff', async (req, res) => {
    try {
      const adminUser = await requirePlatformAdmin(req);
      const { name, email, password, profileImageUrl, permissions } = req.body || {};
      if (!String(name || '').trim() || !String(email || '').trim()) {
        return res.status(400).json({ error: 'Name and email are required.' });
      }
      if (password && !isStrongPassword(password)) {
        return res.status(400).json({ error: 'Password must be 10+ characters and include letters and numbers.' });
      }

      const emailValue = normalizeEmail(email);
      const userPayload: Record<string, any> = {
        email: emailValue,
        email_confirm: true,
        user_metadata: { full_name: normalizeText(name), account_type: 'super_admin_staff' }
      };
      if (String(password || '')) userPayload.password = String(password);

      const { data: authData, error: authError } = await supabaseAdmin!.auth.admin.createUser(userPayload as any);
      if (authError || !authData.user) throw new Error(authError?.message || 'Unable to create SaaS staff account.');

      const { data, error } = await adminTable('users').insert({
        id: authData.user.id,
        email: emailValue,
        name: normalizeText(name),
        role: 'Admin',
        account_type: 'super_admin',
        role_key: 'super_admin_staff',
        role_permissions: permissions || {},
        profile_image_url: profileImageUrl || null,
        is_active: true,
        is_saas_staff: true
      }).select('*').single();
      if (error) {
        await supabaseAdmin!.auth.admin.deleteUser(authData.user.id);
        throw error;
      }

      await adminTable('super_admin_audit_logs').insert({
        actor_user_id: adminUser.id,
        target_user_id: authData.user.id,
        action: 'saas_staff_created',
        metadata: { permissions: permissions || {} }
      });
      return res.status(201).json({ staff: data });
    } catch (error: any) {
      return platformAdminError(res, error);
    }
  });

  app.patch('/api/super-admin/staff/:id', async (req, res) => {
    try {
      const adminUser = await requirePlatformAdmin(req);
      const staffId = String(req.params.id || '');
      if (!isUuid(staffId)) return res.status(400).json({ error: 'Invalid staff identifier.' });
      const { name, email, password, profileImageUrl, permissions, isActive } = req.body || {};
      const updates: Record<string, any> = {};
      if (typeof name === 'string') updates.name = normalizeText(name);
      if (typeof email === 'string') updates.email = normalizeEmail(email);
      if (typeof profileImageUrl === 'string') updates.profile_image_url = normalizeText(profileImageUrl, 1000);
      if (permissions && typeof permissions === 'object') updates.role_permissions = permissions;
      if (typeof isActive === 'boolean') updates.is_active = isActive;

      const { data, error } = await adminTable('users')
        .update(updates)
        .eq('id', staffId)
        .eq('is_saas_staff', true)
        .select('*')
        .single();
      if (error) throw error;

      const authUpdates: Record<string, any> = {};
      if (typeof email === 'string' && normalizeEmail(email)) {
        authUpdates.email = normalizeEmail(email);
        authUpdates.email_confirm = true;
      }
      if (String(password || '')) {
        if (!isStrongPassword(password)) return res.status(400).json({ error: 'Password must be 10+ characters and include letters and numbers.' });
        authUpdates.password = String(password);
      }
      if (Object.keys(authUpdates).length) await supabaseAdmin!.auth.admin.updateUserById(staffId, authUpdates);

      await adminTable('super_admin_audit_logs').insert({
        actor_user_id: adminUser.id,
        target_user_id: staffId,
        action: 'saas_staff_updated',
        metadata: updates
      });
      return res.json({ staff: data });
    } catch (error: any) {
      return platformAdminError(res, error);
    }
  });

  app.delete('/api/super-admin/staff/:id', async (req, res) => {
    try {
      const adminUser = await requirePlatformAdmin(req);
      const staffId = String(req.params.id || '');
      if (!isUuid(staffId)) return res.status(400).json({ error: 'Invalid staff identifier.' });
      if (staffId === adminUser.id) return res.status(400).json({ error: 'You cannot delete your own account.' });
      const { error } = await supabaseAdmin!.auth.admin.deleteUser(staffId);
      if (error) throw error;
      await adminTable('users').delete().eq('id', staffId).eq('is_saas_staff', true);
      await adminTable('super_admin_audit_logs').insert({
        actor_user_id: adminUser.id,
        action: 'saas_staff_deleted',
        metadata: { staff_id: staffId }
      });
      return res.json({ success: true });
    } catch (error: any) {
      return platformAdminError(res, error);
    }
  });

  app.get('/api/super-admin/platform-records', async (req, res) => {
    try {
      await requirePlatformAdmin(req);
      const recordType = sanitizeRecordType(req.query.type);
      const scopeId = String(req.query.scope || '').trim();
      if (recordType && !isSafeRecordToken(recordType)) return res.status(400).json({ error: 'Invalid record type.' });
      if (scopeId && !isSafeRecordToken(scopeId)) return res.status(400).json({ error: 'Invalid record scope.' });
      let query = adminTable('super_admin_platform_records')
        .select('*')
        .order('updated_at', { ascending: false });
      if (recordType) query = query.eq('record_type', recordType);
      if (scopeId) query = query.eq('scope_id', scopeId);
      const { data, error } = await query;
      if (error) throw error;
      return res.json({ records: data || [] });
    } catch (error: any) {
      return platformAdminError(res, error);
    }
  });

  app.post('/api/super-admin/landing-customer-logo', async (req, res) => {
    try {
      const adminUser = await requirePlatformAdmin(req);
      if (!req.is('application/json')) {
        return res.status(415).json({ error: 'Content-Type application/json is required.' });
      }
      if (!supabaseAdmin) return res.status(503).json({ error: 'Secure storage is unavailable.' });

      const customerName = normalizeText(req.body?.customerName, 100);
      const originalFileSize = Number(req.body?.originalFileSize || 0);
      const logoWebp = String(req.body?.logoWebp || '');
      if (!customerName) return res.status(400).json({ error: 'Customer name is required.' });
      if (!Number.isFinite(originalFileSize) || originalFileSize <= 0 || originalFileSize > 2 * 1024 * 1024) {
        return res.status(413).json({ error: 'Logo must not exceed 2 MB.' });
      }

      const encodedLogo = /^data:image\/webp;base64,([A-Za-z0-9+/=]+)$/.exec(logoWebp)?.[1];
      if (!encodedLogo) return res.status(400).json({ error: 'Logo must be a valid WebP image.' });
      const buffer = Buffer.from(encodedLogo, 'base64');
      const isWebp = buffer.length >= 12
        && buffer.subarray(0, 4).toString('ascii') === 'RIFF'
        && buffer.subarray(8, 12).toString('ascii') === 'WEBP';
      if (!buffer.length || buffer.length > 750 * 1024 || !isWebp) {
        return res.status(400).json({ error: 'Optimized logo content is invalid or too large.' });
      }

      const bucketName = 'tenant-logos';
      const { data: buckets, error: bucketListError } = await supabaseAdmin.storage.listBuckets();
      if (bucketListError) throw bucketListError;
      if (!(buckets || []).some((bucket: any) => bucket.name === bucketName)) {
        const { error: createBucketError } = await supabaseAdmin.storage.createBucket(bucketName, {
          public: true,
          fileSizeLimit: 2 * 1024 * 1024,
          allowedMimeTypes: ['image/webp', 'image/png', 'image/jpeg'],
        });
        if (createBucketError) throw createBucketError;
      }

      const logoId = randomUUID();
      const objectPath = `landing-customers/${logoId}.webp`;
      const { error: uploadError } = await supabaseAdmin.storage.from(bucketName).upload(objectPath, buffer, {
        contentType: 'image/webp',
        cacheControl: '31536000',
        upsert: false,
      });
      if (uploadError) throw uploadError;
      const { data: publicUrlData } = supabaseAdmin.storage.from(bucketName).getPublicUrl(objectPath);
      const logoUrl = publicUrlData?.publicUrl || '';
      if (!logoUrl.startsWith('https://')) throw new Error('Secure logo URL was not created.');

      await adminTable('super_admin_audit_logs').insert({
        actor_user_id: adminUser.id,
        action: 'landing_customer_logo_uploaded',
        metadata: { logo_id: logoId, customer_name: customerName, object_path: objectPath },
      });
      return res.status(201).json({ logo: { id: `custom-${logoId}`, name: customerName, logoUrl } });
    } catch (error: any) {
      return platformAdminError(res, error);
    }
  });

  app.put('/api/super-admin/platform-records/:type/:scope', async (req, res) => {
    try {
      const adminUser = await requirePlatformAdmin(req);
      if (!req.is('application/json')) {
        return res.status(415).json({ error: 'Content-Type application/json is required.' });
      }
      const recordType = sanitizeRecordType(req.params.type);
      const scopeId = sanitizeScopeId(req.params.scope);
      if (!isSafeRecordToken(recordType)) return res.status(400).json({ error: 'Invalid record type.' });
      if (!isSafeRecordToken(scopeId)) return res.status(400).json({ error: 'Invalid record scope.' });

      const payload = req.body?.payload ?? {};
      const { data, error } = await adminTable('super_admin_platform_records')
        .upsert({
          record_type: recordType,
          scope_id: scopeId,
          payload,
          updated_by: adminUser.id,
          created_by: adminUser.id,
          updated_at: new Date().toISOString()
        }, { onConflict: 'record_type,scope_id' })
        .select('*')
        .single();
      if (error) throw error;

      if (recordType === 'web_editor_settings') {
        const publicPayload = sanitizePublicLandingSettings(payload);
        const { error: publicRecordError } = await adminTable('super_admin_platform_records')
          .upsert({
            record_type: 'public_landing_settings',
            scope_id: scopeId,
            payload: publicPayload,
            updated_by: adminUser.id,
            created_by: adminUser.id,
            updated_at: new Date().toISOString()
          }, { onConflict: 'record_type,scope_id' });
        if (publicRecordError) throw publicRecordError;
      }

      await adminTable('super_admin_audit_logs').insert({
        actor_user_id: adminUser.id,
        action: 'platform_record_saved',
        metadata: { record_type: recordType, scope_id: scopeId }
      });
      return res.json({ record: data });
    } catch (error: any) {
      return platformAdminError(res, error);
    }
  });

  app.delete('/api/super-admin/platform-records/:type/:scope', async (req, res) => {
    try {
      const adminUser = await requirePlatformAdmin(req);
      const recordType = sanitizeRecordType(req.params.type);
      const scopeId = sanitizeScopeId(req.params.scope);
      if (!isSafeRecordToken(recordType)) return res.status(400).json({ error: 'Invalid record type.' });
      if (!isSafeRecordToken(scopeId)) return res.status(400).json({ error: 'Invalid record scope.' });
      const { error } = await adminTable('super_admin_platform_records')
        .delete()
        .eq('record_type', recordType)
        .eq('scope_id', scopeId);
      if (error) throw error;
      await adminTable('super_admin_audit_logs').insert({
        actor_user_id: adminUser.id,
        action: 'platform_record_deleted',
        metadata: { record_type: recordType, scope_id: scopeId }
      });
      return res.json({ success: true });
    } catch (error: any) {
      return platformAdminError(res, error);
    }
  });

  // Affiliate registration is deliberately server-side: browser clients never
  // receive the service role and cannot create a profile for another account.
  app.post('/api/affiliate/register', async (req, res) => {
    if (!supabaseAdmin) return res.status(503).json({ error: 'Supabase backend client is not configured' });

    const {
      name,
      email,
      phone,
      password,
      payoutMethod,
      payoutProvider,
      mobileMoneyNumber,
      referralCode,
      parentSuperCode,
      isPartner,
      nidaNumber,
      tinNumber,
      payoutPhone,
      turnstileToken,
      googleRegistration,
      country,
      region,
      district,
      location,
    } = req.body || {};
    const turnstileOk = googleRegistration ? true : await verifyTurnstileToken(turnstileToken, req.ip);
    if (!turnstileOk) {
      return res.status(400).json({ error: 'Security verification failed. Please refresh the page and try again.' });
    }
    const normalizedLocation = {
      country: String(country || '').trim().slice(0,80),
      region: String(region || '').trim().slice(0,100),
      district: String(district || '').trim().slice(0,100),
      location: String(location || '').trim().slice(0,160),
    };
    if (Object.values(normalizedLocation).some(value => !value)) {
      return res.status(400).json({ error: 'Country, region, district and area are required.' });
    }
    const normalizedPhone = String(phone || '').replace(/\D/g, '');
    const normalizedCode = String(referralCode || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    if (!name?.trim() || normalizedPhone.length < 8 || !normalizedCode) {
      return res.status(400).json({ error: 'Name, phone, and referral code are required.' });
    }
    const googleUser = googleRegistration ? await getGoogleRequestUser(req) : null;
    if (googleRegistration && (!googleUser?.id || !googleUser.email)) {
      return res.status(401).json({ error: 'Verified Google session is required.' });
    }
    const normalizedRegEmail = normalizeEmail(email);
    if (!googleRegistration) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedRegEmail)) {
        return res.status(400).json({ error: 'A valid email address is required.' });
      }
      if (!isStrongPassword(password)) {
        return res.status(400).json({ error: 'Password must be 10+ characters and include letters and numbers.' });
      }
    }

    const authEmail = googleUser?.email ? normalizeEmail(googleUser.email) : normalizedRegEmail;
    try {
      const [{ data: existingAffiliateCode }, { data: existingPartnerCode }] = await Promise.all([
        adminTable('affiliates').select('id').or(`referral_code.eq.${normalizedCode},promo_code.eq.${normalizedCode}`).maybeSingle(),
        adminTable('affiliate_partners').select('id').eq('promo_code', normalizedCode).maybeSingle(),
      ]);
      if (existingAffiliateCode || existingPartnerCode) return res.status(409).json({ error: 'This referral code is already in use.' });

      let parentPartner: any = null;
      if (isPartner) {
        const { count, error: countError } = await adminTable('affiliate_partners')
          .select('id', { count: 'exact', head: true });
        if (countError) throw countError;
        if ((count || 0) >= MAX_AFFILIATE_PARTNERS) {
          return res.status(409).json({ error: `The maximum of ${MAX_AFFILIATE_PARTNERS} Partner accounts has been reached.` });
        }
      } else {
        const normalizedParentCode = String(parentSuperCode || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
        if (!normalizedParentCode) return res.status(400).json({ error: 'Partner code is required for affiliate registration.' });
        const { data, error } = await adminTable('affiliate_partners')
          .select('id, display_name, promo_code, is_disabled, status')
          .eq('promo_code', normalizedParentCode)
          .maybeSingle();
        if (error) throw error;
        if (!data || data.is_disabled || String(data.status || 'active').toLowerCase() !== 'active') {
          return res.status(400).json({ error: `Partner code "${normalizedParentCode}" was not found or is inactive.` });
        }
        parentPartner = data;
      }

      let userId = googleUser?.id || '';
      let createdPasswordUser = false;
      if (!userId) {
        const { data: authData, error: authError } = await supabaseAdmin.auth.admin.createUser({
          email: authEmail,
          password: String(password),
          email_confirm: true,
          user_metadata: { full_name: normalizeText(name), phone: normalizedPhone, account_type: isPartner ? 'partner' : 'affiliate' },
        });
        if (authError || !authData.user) throw new Error(authError?.message || 'Unable to create affiliate account.');
        userId = authData.user.id;
        createdPasswordUser = true;
      } else {
        const { data: conflictingProfile } = await adminTable('users').select('id,account_type').eq('id', userId).maybeSingle();
        if (conflictingProfile) return res.status(409).json({ error: 'This Google account is already linked to an account.' });
      }
      const { error: userError } = await adminTable('users').insert({
        id: userId,
        email: authEmail,
        name: normalizeText(name),
        phone: normalizedPhone,
        role: 'Admin',
        account_type: isPartner ? 'partner' : 'affiliate',
        username_phone: normalizedPhone,
        role_key: isPartner ? 'partner' : 'affiliate',
        role_permissions: {},
        is_active: true,
      });
      if (userError) {
        if (createdPasswordUser) await supabaseAdmin.auth.admin.deleteUser(userId);
        throw userError;
      }

      const referralSlug = normalizedCode.toLowerCase().replace(/_/g, '-');
      const commonProfile = {
        user_id: userId,
        display_name: normalizeText(name),
        ...normalizedLocation,
        phone_whatsapp: normalizedPhone,
        referral_slug: referralSlug,
        status: 'active',
        nida_number: String(nidaNumber || '').trim() || null,
        tin_number: String(tinNumber || '').trim() || null,
        tin_status: tinNumber ? 'submitted' : 'not_submitted',
        payout_method: payoutMethod || null,
        payout_account: String(payoutPhone || mobileMoneyNumber || normalizedPhone).replace(/\D/g, '') || normalizedPhone,
        is_disabled: false,
      };
      const insertQuery = isPartner
        ? adminTable('affiliate_partners').insert({
            ...commonProfile,
            promo_code: normalizedCode,
            phone_whatsapp: normalizedPhone,
            referral_slug: referralSlug,
          }).select('id, display_name, promo_code').single()
        : adminTable('affiliates').insert({
            ...commonProfile,
            referral_code: normalizedCode,
            promo_code: normalizedCode,
            referral_link: `/signup?ref=${referralSlug}`,
            affiliate_type: 'sub_affiliate',
            account_type: 'sub_affiliate',
            parent_super_agent_id: parentPartner.id,
            mobile_money_number: String(mobileMoneyNumber || payoutPhone || '').replace(/\D/g, '') || normalizedPhone,
            mobile_money_provider: payoutProvider || payoutMethod || null,
          }).select('id, display_name, referral_code, promo_code, parent_super_agent_id').single();

      const { data: affiliate, error: affiliateError } = await insertQuery;
      if (affiliateError || !affiliate) {
        await adminTable('users').delete().eq('id', userId);
        if (createdPasswordUser) await supabaseAdmin.auth.admin.deleteUser(userId);
        throw affiliateError || new Error('Affiliate profile was not created.');
      }

      return res.status(201).json({ affiliate, authEmail, userId, isPartner: !!isPartner });
    } catch (error: any) {
      // Supabase/Postgres errors carry code/details/hint; our own validation throws
      // (e.g. "Referral code invalid") are plain Error objects with just a message —
      // only the latter is safe to show verbatim to the client.
      const isRawDbError = Boolean(error?.code || error?.details || error?.hint);
      return res.status(400).json({
        error: isRawDbError ? 'Affiliate registration failed. Please try again.' : (error?.message || 'Affiliate registration failed.')
      });
    }
  });

  const getGoogleRequestUser = async (req: any) => {
    if (!supabaseAdmin) return null;
    const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    if (!token) return null;
    const { data, error } = await supabaseAdmin.auth.getUser(token);
    const authUser = error ? null : data?.user;
    return authUser?.app_metadata?.provider === 'google' || authUser?.identities?.some((identity: any) => identity.provider === 'google')
      ? authUser : null;
  };

  const getTenantAdminRequestProfile = async (req: any) => {
    if (!supabaseAdmin) return null;
    const token = getBearerToken(req);
    if (!token) return null;
    const { data: authData, error: authError } = await supabaseAdmin.auth.getUser(token);
    if (authError || !authData.user?.id) return null;
    const { data: profile } = await adminTable('users')
      .select('id,tenant_id,active_tenant,role,role_key,account_type,is_active')
      .eq('id', authData.user.id).maybeSingle();
    const role = String(profile?.role_key || profile?.role || '').toLowerCase();
    const allowed = profile?.is_active !== false && ['admin', 'owner', 'superadmin', 'super_admin'].some(value => role.includes(value));
    const tenantId = String(profile?.active_tenant || profile?.tenant_id || '');
    return allowed && isUuid(tenantId) ? { authUser: authData.user, profile, tenantId } : null;
  };

  // A staff member's home branch (from their invitation/assignment) always
  // grants read+write there. "All Branches" access additionally needs (1)
  // visibility into every other branch -- branch_staff_access_profiles,
  // checked by private.is_branch_assigned/can_read_branch -- and (2) the
  // matching write permissions there too, since branch_staff_assignments
  // only ever covers their one home branch. branch_permission_grants with
  // branch_id = null is the tenant-wide grant private.has_branch_permission
  // already checks for exactly this case. Only write-capable module
  // permissions are mirrored tenant-wide; branches.manage (branch structure
  // itself) is deliberately never granted this way.
  const ALL_BRANCHES_WRITE_PERMISSION_KEYS: Record<string, string> = {
    pos: 'pos.write',
    products: 'products.write',
    expenses: 'expenses.write',
    deliveries: 'deliveries.write',
    settings: 'settings.write',
  };

  const syncStaffBranchAccessScope = async (options: {
    tenantId: string;
    staffAuthId: string;
    accessScope: 'assigned_branches' | 'all_branches';
    permissions: Record<string, any> | null | undefined;
    homeBranchId: string | null;
    grantedBy: string;
    // Tenant-admin-only grant: lets this staff member see pricing/stock
    // across every branch and issue Tanzanite cross-branch quotes/invoices,
    // not just operate their own branch's data (access_scope already covers
    // that). Defaults to false so callers that don't pass it (e.g. the
    // Google-invitation accept path) keep today's owner-only behavior.
    canViewConsolidated?: boolean;
  }) => {
    const { tenantId, staffAuthId, accessScope, permissions, homeBranchId, grantedBy, canViewConsolidated } = options;
    if (accessScope === 'all_branches') {
      const { error: profileError } = await adminTable('branch_staff_access_profiles').upsert({
        tenant_id: tenantId, staff_id: staffAuthId, access_scope: 'all_branches',
        can_view_consolidated: Boolean(canViewConsolidated), status: 'active', granted_by: grantedBy,
        home_branch_id: homeBranchId || null,
      }, { onConflict: 'tenant_id,staff_id' });
      if (profileError) throw profileError;
    } else {
      const { error: profileError } = await adminTable('branch_staff_access_profiles')
        .delete().eq('tenant_id', tenantId).eq('staff_id', staffAuthId);
      if (profileError) throw profileError;
    }

    const { error: clearGrantsError } = await adminTable('branch_permission_grants')
      .delete().eq('tenant_id', tenantId).eq('staff_id', staffAuthId).is('branch_id', null);
    if (clearGrantsError) throw clearGrantsError;

    if (accessScope === 'all_branches') {
      const grants = Object.entries(ALL_BRANCHES_WRITE_PERMISSION_KEYS)
        .filter(([moduleKey]) => Boolean((permissions as any)?.[moduleKey]?.write))
        .map(([, permissionKey]) => ({
          tenant_id: tenantId, branch_id: null, staff_id: staffAuthId,
          permission_key: permissionKey, effect: 'allow', granted_by: grantedBy,
        }));
      if (grants.length > 0) {
        const { error: grantError } = await adminTable('branch_permission_grants').insert(grants);
        if (grantError) throw grantError;
      }
    }
  };

  // Updates an EXISTING staff member's real permissions directly (their
  // users.role/role_key/role_permissions row) without requiring a fresh
  // invitation link. A brand-new hire has no users row yet (they haven't
  // accepted their first invitation, so no Supabase Auth account exists to
  // update) -- that case still needs the invitation flow below, which is
  // the only way to create their account. An already-active staff member
  // does have a row, and their permissions are resolved fresh from it on
  // every login (getSimulatedPermissions), so updating it here is enough:
  // the new role applies from their next sign-in on, and their current,
  // already-open session is left completely untouched by this write.
  app.post('/api/staff/update-role', rateLimit({ windowMs: 60_000, max: 20, prefix: 'staff-role-update' }), async (req, res) => {
    const admin = await getTenantAdminRequestProfile(req);
    if (!admin) return sendExpectedSafeApiError(req, res, 'AUTH_ERROR', 403, 'registration');
    const email = normalizeEmail(req.body?.email);
    const role = normalizeText(req.body?.role, 80) || 'Cashier';
    const permissions = req.body?.permissions && typeof req.body.permissions === 'object' && !Array.isArray(req.body.permissions)
      ? req.body.permissions : {};
    if (!email || !email.includes('@')) {
      return sendExpectedSafeApiError(req, res, 'VALIDATION_ERROR', 400, 'registration');
    }
    try {
      const { data: existing } = await adminTable('users')
        .select('id,tenant_id,account_type')
        .eq('email', email).eq('tenant_id', admin.tenantId).maybeSingle();
      if (!existing) {
        return res.json({ updated: false, reason: 'no_account_yet' });
      }
      const roleLower = role.toLowerCase();
      const databaseRole = ['admin', 'manager', 'cashier'].includes(roleLower)
        ? `${roleLower.charAt(0).toUpperCase()}${roleLower.slice(1)}` : 'Cashier';
      const { error } = await adminTable('users').update({
        role: databaseRole,
        role_key: role,
        role_permissions: resolveRolePermissionsForResponse(permissions) || null,
      }).eq('id', existing.id).eq('tenant_id', admin.tenantId);
      if (error) throw error;
      return res.json({ updated: true });
    } catch (error) {
      return sendUnexpectedSafeApiError(req, res, error, { fallbackCode: 'SAVE_ERROR', context: 'registration', operation: 'staff_role_update' });
    }
  });

  // Current access scope for every already-active staff member of this
  // tenant, keyed by email (the same identifier the Staff tab already
  // matches on). Staff with no branch_staff_access_profiles row are on the
  // default single-branch scope and are simply absent from the map.
  app.get('/api/staff/branch-access', rateLimit({ windowMs: 60_000, max: 40, prefix: 'staff-branch-access-read' }), async (req, res) => {
    const admin = await getTenantAdminRequestProfile(req);
    if (!admin) return sendExpectedSafeApiError(req, res, 'AUTH_ERROR', 403, 'registration');
    try {
      const { data: profiles, error: profilesError } = await adminTable('branch_staff_access_profiles')
        .select('staff_id,access_scope,can_view_consolidated').eq('tenant_id', admin.tenantId).eq('status', 'active');
      if (profilesError) throw profilesError;
      const staffIds = (profiles || []).map((row: any) => row.staff_id);
      const accessScopes: Record<string, string> = {};
      const consolidatedAccess: Record<string, boolean> = {};
      if (staffIds.length > 0) {
        const { data: staffUsers, error: staffUsersError } = await adminTable('users')
          .select('id,email').in('id', staffIds);
        if (staffUsersError) throw staffUsersError;
        const emailById = new Map((staffUsers || []).map((row: any) => [row.id, normalizeEmail(row.email)]));
        for (const row of profiles || []) {
          const staffEmail = emailById.get(row.staff_id);
          if (staffEmail) {
            accessScopes[staffEmail] = row.access_scope;
            consolidatedAccess[staffEmail] = Boolean(row.can_view_consolidated);
          }
        }
      }
      return res.json({ accessScopes, consolidatedAccess });
    } catch (error) {
      return sendUnexpectedSafeApiError(req, res, error, { fallbackCode: 'LOAD_ERROR', context: 'registration', operation: 'staff_branch_access_read' });
    }
  });

  // Changes an already-active staff member's branch access scope directly
  // (mirrors update-role above). A brand-new hire with no users row yet has
  // no access to change here -- their choice is carried on the invitation
  // itself and applied by accept-staff-invitation below when they join.
  app.post('/api/staff/branch-access', rateLimit({ windowMs: 60_000, max: 20, prefix: 'staff-branch-access-write' }), async (req, res) => {
    const admin = await getTenantAdminRequestProfile(req);
    if (!admin) return sendExpectedSafeApiError(req, res, 'AUTH_ERROR', 403, 'registration');
    const email = normalizeEmail(req.body?.email);
    const accessScope = req.body?.accessScope === 'all_branches' ? 'all_branches' : 'assigned_branches';
    const homeBranchId = isUuid(req.body?.homeBranchId) ? String(req.body.homeBranchId) : null;
    // Automatic, not a separate opt-in: any staff granted "all_branches" can
    // also issue Tanzanite cross-branch (consolidated) invoices.
    const canViewConsolidated = accessScope === 'all_branches';
    const permissions = req.body?.permissions && typeof req.body.permissions === 'object' && !Array.isArray(req.body.permissions)
      ? req.body.permissions : {};
    if (!email || !email.includes('@')) {
      return sendExpectedSafeApiError(req, res, 'VALIDATION_ERROR', 400, 'registration');
    }
    try {
      const { data: existing } = await adminTable('users')
        .select('id,tenant_id,account_type')
        .eq('email', email).eq('tenant_id', admin.tenantId).maybeSingle();
      if (!existing) {
        return res.json({ updated: false, reason: 'no_account_yet' });
      }
      await syncStaffBranchAccessScope({
        tenantId: admin.tenantId, staffAuthId: String(existing.id), accessScope,
        permissions, homeBranchId, grantedBy: admin.authUser.id, canViewConsolidated,
      });
      return res.json({ updated: true });
    } catch (error) {
      return sendUnexpectedSafeApiError(req, res, error, { fallbackCode: 'SAVE_ERROR', context: 'registration', operation: 'staff_branch_access_write' });
    }
  });

  app.post('/api/staff/google-invitations', rateLimit({ windowMs: 60_000, max: 20, prefix: 'staff-invite' }), async (req, res) => {
    const admin = await getTenantAdminRequestProfile(req);
    if (!admin) return sendExpectedSafeApiError(req, res, 'AUTH_ERROR', 403, 'registration');
    const staffId = normalizeText(req.body?.staffId, 180);
    const name = normalizeText(req.body?.name, 160);
    const email = normalizeEmail(req.body?.email);
    const phone = normalizeText(req.body?.phone, 40);
    const role = normalizeText(req.body?.role, 80) || 'Cashier';
    const branchId = isUuid(req.body?.branchId) ? String(req.body.branchId) : null;
    const accessScope = req.body?.accessScope === 'all_branches' ? 'all_branches' : 'assigned_branches';
    const permissions = req.body?.permissions && typeof req.body.permissions === 'object' && !Array.isArray(req.body.permissions)
      ? req.body.permissions : {};
    if (!staffId || !name || !email || !email.includes('@') || !phone) {
      return sendExpectedSafeApiError(req, res, 'VALIDATION_ERROR', 400, 'registration');
    }
    try {
      if (branchId) {
        const { data: branch } = await adminTable('branches').select('id').eq('id', branchId).eq('tenant_id', admin.tenantId).maybeSingle();
        if (!branch) return sendExpectedSafeApiError(req, res, 'VALIDATION_ERROR', 400, 'registration');
      }
      await adminTable('staff_google_invitations').update({ status: 'revoked' })
        .eq('tenant_id', admin.tenantId).eq('staff_workspace_id', staffId).eq('status', 'pending');
      const rawToken = randomBytes(32).toString('base64url');
      const tokenHash = createHash('sha256').update(rawToken).digest('hex');
      const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      const { error } = await adminTable('staff_google_invitations').insert({
        token_hash: tokenHash, tenant_id: admin.tenantId, staff_workspace_id: staffId,
        email, staff_name: name, phone, role_key: role, permissions, branch_id: branchId,
        access_scope: accessScope, created_by: admin.authUser.id, expires_at: expiresAt,
      });
      if (error) throw error;
      const origin = normalizeText(req.headers.origin, 240) || `https://${getBaseDomain()}`;
      return res.status(201).json({ invitationUrl: `${origin}/login?staffInvite=${encodeURIComponent(rawToken)}`, expiresAt });
    } catch (error) {
      return sendUnexpectedSafeApiError(req, res, error, { fallbackCode: 'SAVE_ERROR', context: 'registration', operation: 'staff_google_invitation_create' });
    }
  });

  // The Auth-backed directory is the authoritative source for registered staff.
  // HR settings can be stale or overwritten independently; a valid login must
  // never disappear from the tenant's Staff screen because of settings sync.
  app.get('/api/staff/directory', rateLimit({ windowMs: 60_000, max: 60, prefix: 'staff-directory' }), async (req, res) => {
    const admin = await getTenantAdminRequestProfile(req);
    if (!admin) return sendExpectedSafeApiError(req, res, 'AUTH_ERROR', 403, 'registration');
    try {
      const [usersResult, assignmentsResult, branchesResult] = await Promise.all([
        adminTable('users')
          .select('id, name, email, phone, role_key, role, is_active, created_at')
          .eq('tenant_id', admin.tenantId)
          .eq('account_type', 'business_staff')
          .eq('is_active', true),
        adminTable('branch_staff_assignments')
          .select('staff_id, branch_id, status')
          .eq('tenant_id', admin.tenantId),
        adminTable('branches')
          .select('id, is_default')
          .eq('tenant_id', admin.tenantId),
      ]);
      if (usersResult.error) throw usersResult.error;
      if (assignmentsResult.error) throw assignmentsResult.error;
      if (branchesResult.error) throw branchesResult.error;

      const branches = branchesResult.data || [];
      const primaryBranchId = branches.find((item: any) => item.is_default)?.id || branches[0]?.id || null;
      const activeAssignments = new Map<string, string>();
      for (const assignment of assignmentsResult.data || []) {
        if (assignment.status === 'active' && !activeAssignments.has(String(assignment.staff_id))) {
          activeAssignments.set(String(assignment.staff_id), String(assignment.branch_id));
        }
      }
      const staff = (usersResult.data || [])
        .filter((item: any) => item.is_active !== false)
        .map((item: any) => ({
          authUserId: String(item.id),
          name: String(item.name || ''),
          email: String(item.email || '').trim().toLowerCase(),
          phone: String(item.phone || ''),
          role: String(item.role_key || item.role || 'Seller'),
          branchId: activeAssignments.get(String(item.id)) || primaryBranchId,
          dateJoined: item.created_at ? String(item.created_at).slice(0, 10) : null,
        }));
      return res.set('Cache-Control', 'no-store').json({ staff });
    } catch (error) {
      return sendUnexpectedSafeApiError(req, res, error, {
        fallbackCode: 'LOAD_ERROR', context: 'registration', operation: 'staff_directory',
      });
    }
  });

  // Tenant-admin-driven staff login creation: the admin sets the staff
  // member's email and an initial password directly (no Google invitation,
  // no email sent) and they can sign in with those credentials right away.
  // Mirrors the profile/role/branch-access provisioning that
  // /api/auth/google/accept-staff-invitation performs, since that logic
  // never otherwise runs for a non-Google-provisioned staff account.
  app.post('/api/staff/create-credentials', rateLimit({ windowMs: 60_000, max: 20, prefix: 'staff-credentials' }), async (req, res) => {
    const admin = await getTenantAdminRequestProfile(req);
    if (!admin) return sendExpectedSafeApiError(req, res, 'AUTH_ERROR', 403, 'registration');
    const staffId = normalizeText(req.body?.staffId, 180);
    const name = normalizeText(req.body?.name, 160);
    const email = normalizeEmail(req.body?.email);
    const phone = normalizeText(req.body?.phone, 40);
    const role = normalizeText(req.body?.role, 80) || 'Cashier';
    const password = String(req.body?.password || '');
    const branchId = isUuid(req.body?.branchId) ? String(req.body.branchId) : null;
    const accessScope = req.body?.accessScope === 'all_branches' ? 'all_branches' : 'assigned_branches';
    // Automatic, not a separate opt-in: any staff granted "all_branches" can
    // also issue Tanzanite cross-branch (consolidated) invoices.
    const canViewConsolidated = accessScope === 'all_branches';
    const permissions = req.body?.permissions && typeof req.body.permissions === 'object' && !Array.isArray(req.body.permissions)
      ? req.body.permissions : {};
    if (!staffId || !name || !email || !email.includes('@') || !phone) {
      return sendExpectedSafeApiError(req, res, 'VALIDATION_ERROR', 400, 'registration');
    }
    if (!isStrongPassword(password)) {
      return sendExpectedSafeApiError(req, res, 'VALIDATION_ERROR', 400, 'registration');
    }
    if (!supabaseAdmin) {
      return sendExpectedSafeApiError(req, res, 'SAVE_ERROR', 503, 'registration');
    }
    try {
      if (branchId) {
        const { data: branch } = await adminTable('branches').select('id').eq('id', branchId).eq('tenant_id', admin.tenantId).maybeSingle();
        if (!branch) return sendExpectedSafeApiError(req, res, 'VALIDATION_ERROR', 400, 'registration');
      }
      const { data: existing } = await adminTable('users').select('id').eq('email', email).maybeSingle();
      if (existing) return sendExpectedSafeApiError(req, res, 'DUPLICATE_ERROR', 409, 'registration');

      const { data: authData, error: authError } = await supabaseAdmin.auth.admin.createUser({
        email, password, email_confirm: true,
      });
      if (authError || !authData?.user) throw authError || new Error('Staff login could not be created.');
      const authUserId = authData.user.id;

      try {
        const roleLower = role.toLowerCase();
        const databaseRole = ['admin', 'manager', 'cashier'].includes(roleLower)
          ? `${roleLower.charAt(0).toUpperCase()}${roleLower.slice(1)}` : 'Cashier';
        const profile = {
          id: authUserId, email, name, phone,
          tenant_id: admin.tenantId, active_tenant: admin.tenantId, role: databaseRole,
          account_type: 'business_staff', role_key: role,
          role_permissions: resolveRolePermissionsForResponse(permissions) || null,
          is_active: true, is_saas_staff: false,
        };
        const { error: profileError } = await adminTable('users').upsert(profile, { onConflict: 'id' });
        if (profileError) throw profileError;

        if (branchId) {
          const { error: assignmentError } = await adminTable('branch_staff_assignments').upsert({
            tenant_id: admin.tenantId, branch_id: branchId, staff_id: authUserId,
            role, permissions, status: 'active',
          }, { onConflict: 'tenant_id,branch_id,staff_id' });
          if (assignmentError) throw assignmentError;
        }
        await syncStaffBranchAccessScope({
          tenantId: String(admin.tenantId), staffAuthId: authUserId,
          accessScope, permissions, homeBranchId: branchId, grantedBy: admin.authUser.id, canViewConsolidated,
        });
        await purgeLegacyWorkspaceStaffPassword({
          tenantId: String(admin.tenantId), staffId, phone, authUserId, authEmail: email,
        });
      } catch (provisionError) {
        // The Auth user already exists at this point -- never leave a staff
        // login stranded with no tenant/role profile behind it.
        await supabaseAdmin.auth.admin.deleteUser(authUserId);
        throw provisionError;
      }

      return res.status(201).json({ status: 'created', user: { id: authUserId, email, name, role } });
    } catch (error) {
      return sendUnexpectedSafeApiError(req, res, error, { fallbackCode: 'SAVE_ERROR', context: 'registration', operation: 'staff_credentials_create' });
    }
  });

  // Existing staff passwords are changed in Auth only. Registration remains
  // create-only, so a duplicate registration cannot silently reset a login.
  app.post('/api/staff/reset-password', rateLimit({ windowMs: 60_000, max: 20, prefix: 'staff-password-reset' }), async (req, res) => {
    try {
      const admin = await getTenantAdminRequestProfile(req);
      const result = await resetExistingStaffPassword(
        admin,
        String(req.body?.authUserId || ''),
        normalizeEmail(req.body?.email),
        typeof req.body?.password === 'string' ? req.body.password : '',
        {
          findTarget: async (tenantId, id) => {
            const { data, error } = await adminTable('users')
              .select('id,tenant_id,account_type,is_active,email')
              .eq('id', id).eq('tenant_id', tenantId)
              .eq('account_type', 'business_staff').eq('is_active', true).maybeSingle();
            if (error) throw error;
            return data;
          },
          updatePassword: async (id, password) => {
            const { data, error } = await supabaseAdmin.auth.admin.updateUserById(id, { password });
            if (error || data?.user?.id !== id) throw error || new Error('Staff password change not confirmed.');
          },
        },
      );
      if (result === 'forbidden') return sendExpectedSafeApiError(req, res, 'AUTH_ERROR', 403, 'registration');
      if (result === 'invalid') return sendExpectedSafeApiError(req, res, 'VALIDATION_ERROR', 400, 'registration');
      return res.json({ status: 'updated' });
    } catch (error) {
      return sendUnexpectedSafeApiError(req, res, error, { fallbackCode: 'SAVE_ERROR', context: 'registration', operation: 'staff_password_reset' });
    }
  });

  // Removing a staff member from the Staff menu's HR list (systemSettings.staffs)
  // never touched their actual login -- their auth.users/public.users row kept
  // working indefinitely, just invisible and unmanageable from the UI. This
  // revokes the login side of that removal: always scoped to a business_staff
  // account belonging to the given tenant, so it can never reach an owner or a
  // different tenant, regardless of which of the two routes below calls it.
  async function revokeBusinessStaffLogin(email: string, tenantId: string): Promise<{ status: 'no_login' | 'removed' }> {
    if (!supabaseAdmin) throw new Error('Admin client unavailable.');
    const { data: targetUser, error: targetError } = await adminTable('users')
      .select('id, tenant_id, account_type')
      .eq('email', email)
      .maybeSingle();
    if (targetError) throw targetError;
    // No login was ever created for this staff entry (the common case for a
    // staff member who only exists in the HR list) -- nothing to revoke.
    if (!targetUser) return { status: 'no_login' };
    if ((targetUser as any).tenant_id !== tenantId || (targetUser as any).account_type !== 'business_staff') {
      const scopeError: any = new Error('Target is not a business_staff account of this tenant.');
      scopeError.isScopeViolation = true;
      throw scopeError;
    }
    const targetId = (targetUser as any).id;
    // Revoke the business profile FIRST. Historical deletions removed auth.users
    // but left public.users behind, so the directory later resurrected staff.
    // An inactive profile also blocks RLS while the Auth deletion is in flight.
    const { error: deactivateError } = await adminTable('users')
      .update({ is_active: false })
      .eq('id', targetId)
      .eq('tenant_id', tenantId)
      .eq('account_type', 'business_staff');
    if (deactivateError) throw deactivateError;

    const { error: deleteAuthError } = await supabaseAdmin.auth.admin.deleteUser(targetId);
    // Idempotent: an already-deleted Auth identity must NOT cause a failure
    // that leaves a visible, active ghost record in public.users.
    if (deleteAuthError && Number((deleteAuthError as any).status || 0) !== 404
      && !/user not found|user does not exist/i.test(deleteAuthError.message || '')) throw deleteAuthError;

    // Retain an inactive profile as a tombstone rather than destroying payroll
    // history or other tenant records that may still reference this user.
    // Directory endpoints only return active profiles.
    return { status: 'removed' };
  }

  app.post('/api/staff/remove', rateLimit({ windowMs: 60_000, max: 20, prefix: 'staff-remove' }), async (req, res) => {
    const admin = await getTenantAdminRequestProfile(req);
    if (!admin) return sendExpectedSafeApiError(req, res, 'AUTH_ERROR', 403, 'registration');
    const email = normalizeEmail(req.body?.email);
    if (!email) return sendExpectedSafeApiError(req, res, 'VALIDATION_ERROR', 400, 'registration');
    if (!supabaseAdmin) return sendExpectedSafeApiError(req, res, 'SAVE_ERROR', 503, 'registration');
    try {
      const result = await revokeBusinessStaffLogin(email, admin.tenantId);
      return res.json(result);
    } catch (error: any) {
      if (error?.isScopeViolation) return sendExpectedSafeApiError(req, res, 'AUTH_ERROR', 403, 'registration');
      return sendUnexpectedSafeApiError(req, res, error, { fallbackCode: 'SAVE_ERROR', context: 'registration', operation: 'staff_credentials_remove' });
    }
  });

  // Lets Super Admin see a tenant's staff logins directly (business_staff
  // account_type only -- the owner is never included, same scoping as
  // revokeBusinessStaffLogin), so staff can be found and removed by name
  // instead of having to already know their email.
  app.get('/api/super-admin/tenants/:tenantId/staff', async (req, res) => {
    try {
      await requirePlatformAdmin(req);
      const tenantId = String(req.params.tenantId || '');
      if (!isUuid(tenantId)) return res.status(400).json({ error: 'Invalid tenant identifier.' });

      const { data, error } = await adminTable('users')
        .select('id,name,email,phone,role,role_key,created_at,is_active')
        .eq('tenant_id', tenantId)
        .eq('account_type', 'business_staff')
        .eq('is_active', true)
        .order('created_at', { ascending: true });
      if (error) throw error;
      return res.json({ staff: data || [] });
    } catch (error) {
      return platformAdminError(res, error);
    }
  });

  // Super Admin counterpart of the above: for cleaning up a staff login that
  // is already orphaned (no HR list entry left to click "remove" from, e.g.
  // after a historical bug left the login behind -- see revokeBusinessStaffLogin's
  // comment). Still only ever a business_staff account of the named tenant,
  // never that tenant's owner, regardless of which account_type the request
  // happens to name.
  app.post('/api/super-admin/tenants/:tenantId/staff/remove', async (req, res) => {
    try {
      const adminUser = await requirePlatformAdmin(req);
      const tenantId = String(req.params.tenantId || '');
      if (!isUuid(tenantId)) return res.status(400).json({ error: 'Invalid tenant identifier.' });
      const email = normalizeEmail(req.body?.email);
      if (!email) return res.status(400).json({ error: 'A staff email is required.' });
      if (!supabaseAdmin) return res.status(503).json({ error: 'Admin client unavailable.' });

      const result = await revokeBusinessStaffLogin(email, tenantId);
      await adminTable('super_admin_audit_logs').insert({
        actor_user_id: adminUser.id,
        target_user_id: null,
        target_tenant_id: tenantId,
        action: 'staff_login_removed',
        metadata: { email, result: result.status }
      });
      return res.json(result);
    } catch (error: any) {
      if (error?.isScopeViolation) return res.status(403).json({ error: 'That email is not a staff account of this tenant.' });
      return platformAdminError(res, error);
    }
  });

  app.get('/api/auth/staff-invitation', rateLimit({ windowMs: 60_000, max: 40, prefix: 'staff-invite-read' }), async (req, res) => {
    const rawToken = String(req.query?.token || '');
    if (rawToken.length < 32) return sendExpectedSafeApiError(req, res, 'VALIDATION_ERROR', 400, 'sign_in');
    const tokenHash = createHash('sha256').update(rawToken).digest('hex');
    const { data: invitation } = await adminTable('staff_google_invitations')
      .select('staff_name,email,expires_at,status,tenants(name)').eq('token_hash', tokenHash).maybeSingle();
    if (!invitation || invitation.status !== 'pending' || new Date(invitation.expires_at).getTime() <= Date.now()) {
      return sendExpectedSafeApiError(req, res, 'AUTH_ERROR', 410, 'sign_in');
    }
    return res.json({ staffName: invitation.staff_name, email: invitation.email, businessName: invitation.tenants?.name || 'Business', expiresAt: invitation.expires_at });
  });

  app.post('/api/auth/google/accept-staff-invitation', rateLimit({ windowMs: 60_000, max: 12, prefix: 'staff-invite-accept' }), async (req, res) => {
    const authUser = await getGoogleRequestUser(req);
    const rawToken = String(req.body?.token || '');
    if (!authUser?.id || !authUser.email || rawToken.length < 32) return sendExpectedSafeApiError(req, res, 'AUTH_ERROR', 401, 'sign_in');
    const tokenHash = createHash('sha256').update(rawToken).digest('hex');
    try {
      const { data: invitation } = await adminTable('staff_google_invitations').select('*').eq('token_hash', tokenHash).maybeSingle();
      if (!invitation || invitation.status !== 'pending' || new Date(invitation.expires_at).getTime() <= Date.now()) {
        return sendExpectedSafeApiError(req, res, 'AUTH_ERROR', 410, 'sign_in');
      }
      if (normalizeEmail(authUser.email) !== normalizeEmail(invitation.email)) {
        return sendExpectedSafeApiError(req, res, 'AUTH_ERROR', 403, 'sign_in');
      }
      const { data: existing } = await adminTable('users').select('id,tenant_id,account_type').eq('email', invitation.email).maybeSingle();
      if (existing && String(existing.id) !== authUser.id) return sendExpectedSafeApiError(req, res, 'DUPLICATE_ERROR', 409, 'sign_in');
      const roleLower = String(invitation.role_key || '').toLowerCase();
      const databaseRole = ['admin','manager','cashier'].includes(roleLower)
        ? `${roleLower.charAt(0).toUpperCase()}${roleLower.slice(1)}` : 'Cashier';
      const profile = {
        id: authUser.id, email: invitation.email, name: invitation.staff_name, phone: invitation.phone,
        tenant_id: invitation.tenant_id, active_tenant: invitation.tenant_id, role: databaseRole,
        account_type: 'business_staff', role_key: invitation.role_key,
        role_permissions: resolveRolePermissionsForResponse(invitation.permissions) || null,
        is_active: true, is_saas_staff: false,
      };
      const { error: profileError } = await adminTable('users').upsert(profile, { onConflict: 'id' });
      if (profileError) throw profileError;
      if (invitation.branch_id) {
        const { error: assignmentError } = await adminTable('branch_staff_assignments').upsert({
          tenant_id: invitation.tenant_id, branch_id: invitation.branch_id, staff_id: authUser.id,
          role: invitation.role_key, permissions: invitation.permissions || {}, status: 'active',
        }, { onConflict: 'tenant_id,branch_id,staff_id' });
        if (assignmentError) throw assignmentError;
      }
      // Home branch assignment above always applies; "all_branches" additionally
      // grants visibility + matching write permissions on every other branch.
      await syncStaffBranchAccessScope({
        tenantId: String(invitation.tenant_id), staffAuthId: authUser.id,
        accessScope: invitation.access_scope === 'all_branches' ? 'all_branches' : 'assigned_branches',
        permissions: invitation.permissions, homeBranchId: invitation.branch_id, grantedBy: invitation.created_by,
      });
      const { data: consumed, error: consumeError } = await adminTable('staff_google_invitations')
        .update({ status: 'accepted', accepted_by: authUser.id, accepted_at: new Date().toISOString() })
        .eq('id', invitation.id).eq('status', 'pending').select('id').maybeSingle();
      if (consumeError || !consumed) throw consumeError || new Error('Invitation was already used.');
      await purgeLegacyWorkspaceStaffPassword({
        tenantId: String(invitation.tenant_id), staffId: String(invitation.staff_workspace_id),
        phone: String(invitation.phone || ''), authUserId: authUser.id, authEmail: normalizeEmail(invitation.email),
      });
      return res.json({ status: 'existing', user: {
        id: authUser.id, email: invitation.email, name: invitation.staff_name, role: invitation.role_key,
        tenantId: invitation.tenant_id, activeTenant: invitation.tenant_id, phone: invitation.phone,
        saasPermissions: invitation.permissions || {}, rolePermissions: resolveRolePermissionsForResponse(invitation.permissions),
      }});
    } catch (error) {
      return sendUnexpectedSafeApiError(req, res, error, { fallbackCode: 'AUTH_ERROR', context: 'sign_in', operation: 'staff_google_invitation_accept' });
    }
  });

  app.get('/api/auth/google/resolve', async (req, res) => {
    const authUser = await getGoogleRequestUser(req);
    if (!authUser?.id || !authUser.email) return sendExpectedSafeApiError(req, res, 'AUTH_ERROR', 401, 'sign_in');
    const { data: profile, error } = await supabaseAdmin!
      .from('users')
      .select('id,email,name,role,role_key,account_type,tenant_id,active_tenant,phone,is_active,is_saas_staff,role_permissions,profile_image_url')
      .or(`id.eq.${authUser.id},email.eq.${authUser.email.toLowerCase()}`)
      .limit(2);
    if (error) return sendUnexpectedSafeApiError(req, res, error, { fallbackCode: 'AUTH_ERROR', context: 'sign_in', operation: 'google_account_resolve' });
    if ((profile || []).length > 1) return sendExpectedSafeApiError(req, res, 'AUTH_ERROR', 409, 'sign_in');
    const userProfile: any = profile?.[0];
    if (!userProfile) return res.json({ status: 'onboarding' });
    if (userProfile.is_active === false) return sendExpectedSafeApiError(req, res, 'AUTH_ERROR', 403, 'sign_in');
    // Same verified email can safely adopt the Google Auth UUID after Supabase
    // automatic identity linking. Tenant and role are never derived from OAuth metadata.
    // PROFESSIONAL LINKING: If emails match but IDs differ, we link the Google identity to the existing user.
    if (userProfile.id !== authUser.id) {
      // Link the existing user to the Google Auth ID without changing role or tenant
      await supabaseAdmin!.auth.admin.updateUserById(authUser.id, { user_metadata: { linked_original_id: userProfile.id } });
      // Return the existing user profile to preserve role, tenant, and memberships
    }
    const isBusinessStaff = userProfile.account_type === 'business_staff';
    const resolvedRole = isBusinessStaff && userProfile.role_key ? userProfile.role_key : userProfile.role;
    return res.json({ status: 'existing', user: {
      id: userProfile.id, email: userProfile.email || authUser.email,
      name: userProfile.name || authUser.user_metadata?.full_name || 'User',
      role: userProfile.account_type === 'super_admin' ? 'SuperAdmin' : (resolvedRole || 'Admin'),
      tenantId: userProfile.tenant_id || 'platform-control', activeTenant: userProfile.active_tenant || userProfile.tenant_id || 'platform-control',
      phone: userProfile.phone || null, isSaaSStaff: userProfile.is_saas_staff || false,
      saasPermissions: userProfile.role_permissions || undefined,
      rolePermissions: resolveRolePermissionsForResponse(userProfile.role_permissions),
      profileImage: userProfile.profile_image_url || undefined,
    }});
  });

  app.post('/api/auth/turnstile', async (req, res) => {
    const verified = await verifyTurnstileToken(req.body?.turnstileToken, req.ip);
    if (!verified) return sendExpectedSafeApiError(req, res, 'VALIDATION_ERROR', 400, 'sign_in');
    return res.json({ verified: true });
  });

  app.post('/api/auth/super-admin-security-event', rateLimit({ windowMs: 15 * 60 * 1000, max: 20, prefix: 'super-admin-security-event' }), async (req, res) => {
    try {
      const adminUser = await requirePlatformAdmin(req);
      const event = normalizeText(req.body?.event, 80);
      if (!['google_identity_verified', 'mfa_verified', 'mfa_rejected', 'session_revoked_after_three_attempts'].includes(event)) {
        return sendExpectedSafeApiError(req, res, 'VALIDATION_ERROR', 400, 'sign_in');
      }
      const clientIp = readClientIp(req);
      const userAgent = normalizeText(req.headers['user-agent'], 240);
      await adminTable('super_admin_audit_logs').insert({
        actor_user_id: adminUser.id,
        action: event,
        metadata: { ip: clientIp, user_agent: userAgent },
      });
      if (event === 'mfa_rejected' || event === 'session_revoked_after_three_attempts') {
        void logSecurityThreatEvent({
          eventType: `super_admin_${event}`,
          ipAddress: clientIp,
          identifier: adminUser.email || adminUser.id,
          details: { userAgent },
          telegramMessage: event === 'session_revoked_after_three_attempts'
            ? `🚨 <b>Super Admin login blocked</b>\nSomeone failed the Super Admin sign-in 3 times and was locked out.\nIP: <code>${clientIp}</code>\nTime: ${new Date().toLocaleString('en-GB', { timeZone: 'Africa/Dar_es_Salaam' })}`
            : `⚠️ <b>Super Admin MFA rejected</b>\nA wrong verification code was entered for the Super Admin account.\nIP: <code>${clientIp}</code>\nTime: ${new Date().toLocaleString('en-GB', { timeZone: 'Africa/Dar_es_Salaam' })}`,
        });
      }
      return res.json({ recorded: true });
    } catch (error: any) {
      return platformAdminError(res, error);
    }
  });

  // One on-demand, aggregate-only security evidence check for the platform admin.
  // No customer rows, secrets, scanner claims, mutations or recurring polling.
  app.get('/api/super-admin/security/summary', async (req, res) => {
    try {
      await requirePlatformAdmin(req);
      res.setHeader('Cache-Control', 'private, no-store, max-age=0, must-revalidate');
      res.setHeader('Vary', 'Authorization');
      const mfaVerified = readVerifiedTokenAal(getBearerToken(req)) === 'aal2';
      const checkedAt = new Date().toISOString();
      if (!isPrismaConfigured()) return res.json({ checkedAt, mfaVerified, database: null });
      try {
        const [database] = await getPrismaClient().$queryRaw<Array<{
          publicTables: number; rlsEnabled: number; affiliateGuards: number;
          promoRpcBlocked: boolean | null; authenticatedDefinerRpcs: number;
          anonymousDefinerRpcs: number; activeSessions: number; recentAuditEvents: number;
        }>>`
          SELECT
            (SELECT count(*)::int FROM pg_catalog.pg_class c
              JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
              WHERE n.nspname='public' AND c.relkind IN ('r','p')) AS "publicTables",
            (SELECT count(*)::int FROM pg_catalog.pg_class c
              JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
              WHERE n.nspname='public' AND c.relkind IN ('r','p') AND c.relrowsecurity) AS "rlsEnabled",
            (SELECT count(*)::int FROM pg_catalog.pg_trigger t
              JOIN pg_catalog.pg_class c ON c.oid=t.tgrelid
              JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
              WHERE n.nspname='public' AND t.tgenabled IN ('O','A') AND
                ((c.relname='affiliates' AND t.tgname='a00_affiliate_profile_write_guard') OR
                 (c.relname='affiliate_partners' AND t.tgname='a00_partner_profile_write_guard'))) AS "affiliateGuards",
            (SELECT NOT pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
               AND NOT pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
              FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
              WHERE n.nspname='public' AND p.proname='enforce_affiliate_promo_change_once'
                AND p.pronargs=0) AS "promoRpcBlocked",
            (SELECT count(*)::int FROM pg_catalog.pg_proc p
              JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
              WHERE n.nspname='public' AND p.prosecdef
                AND pg_catalog.has_function_privilege('authenticated',p.oid,'EXECUTE')) AS "authenticatedDefinerRpcs",
            (SELECT count(*)::int FROM pg_catalog.pg_proc p
              JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
              WHERE n.nspname='public' AND p.prosecdef
                AND pg_catalog.has_function_privilege('anon',p.oid,'EXECUTE')) AS "anonymousDefinerRpcs",
            (SELECT count(*)::int FROM public.user_sessions
              WHERE is_active=true AND logout_at IS NULL AND last_activity_at >= now() - interval '7 minutes') AS "activeSessions",
            (SELECT count(*)::int FROM public.super_admin_audit_logs
              WHERE created_at >= now() - interval '7 days') AS "recentAuditEvents"
        `;
        return res.json({ checkedAt, mfaVerified, database: database || null });
      } catch {
        // A missing/unavailable data source is not a clean security assessment.
        return res.json({ checkedAt, mfaVerified, database: null });
      }
    } catch (error: any) {
      return platformAdminError(res, error);
    }
  });

  app.get('/api/super-admin/security/events', async (req, res) => {
    try {
      await requirePlatformAdmin(req);
      const { data, error } = await adminTable('security_threat_events')
        .select('id,event_type,ip_address,identifier,details,created_at')
        .order('created_at', { ascending: false })
        .limit(200);
      if (error) throw error;
      return res.json({ events: data || [] });
    } catch (error: any) {
      return platformAdminError(res, error);
    }
  });

  app.get('/api/super-admin/security/blocklist', async (req, res) => {
    try {
      await requirePlatformAdmin(req);
      const { data, error } = await adminTable('ip_blocklist')
        .select('ip_address,reason,blocked_by,blocked_at,unblocked_at')
        .is('unblocked_at', null)
        .order('blocked_at', { ascending: false });
      if (error) throw error;
      return res.json({ blocked: data || [] });
    } catch (error: any) {
      return platformAdminError(res, error);
    }
  });

  app.post('/api/super-admin/security/block-ip', async (req, res) => {
    try {
      const adminUser = await requirePlatformAdmin(req);
      const ip = normalizeText(req.body?.ip, 64);
      const reason = normalizeText(req.body?.reason, 300) || 'Blocked by Super Admin';
      if (!ip) return sendExpectedSafeApiError(req, res, 'VALIDATION_ERROR', 400, 'session');
      const { error } = await adminTable('ip_blocklist').upsert({
        ip_address: ip,
        reason,
        blocked_by: adminUser.id,
        blocked_at: new Date().toISOString(),
        unblocked_at: null,
      }, { onConflict: 'ip_address' });
      if (error) throw error;
      blockedIpCache.add(ip);
      void logSecurityThreatEvent({
        eventType: 'ip_blocked_by_admin',
        ipAddress: ip,
        identifier: adminUser.email || adminUser.id,
        details: { reason },
      });
      return res.json({ blocked: true });
    } catch (error: any) {
      return platformAdminError(res, error);
    }
  });

  app.post('/api/super-admin/security/unblock-ip', async (req, res) => {
    try {
      const adminUser = await requirePlatformAdmin(req);
      const ip = normalizeText(req.body?.ip, 64);
      if (!ip) return sendExpectedSafeApiError(req, res, 'VALIDATION_ERROR', 400, 'session');
      const { error } = await adminTable('ip_blocklist')
        .update({ unblocked_at: new Date().toISOString() })
        .eq('ip_address', ip);
      if (error) throw error;
      blockedIpCache.delete(ip);
      void logSecurityThreatEvent({
        eventType: 'ip_unblocked_by_admin',
        ipAddress: ip,
        identifier: adminUser.email || adminUser.id,
      });
      return res.json({ unblocked: true });
    } catch (error: any) {
      return platformAdminError(res, error);
    }
  });

  app.get('/api/super-admin/security/geo/:ip', async (req, res) => {
    try {
      await requirePlatformAdmin(req);
      const ip = normalizeText(req.params.ip, 64);
      if (!ip || ip === 'unknown') return res.json({ ip, location: null });
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 4000);
      try {
        const geoRes = await fetch(`https://ipapi.co/${encodeURIComponent(ip)}/json/`, { signal: controller.signal });
        const geoData = await geoRes.json().catch(() => ({}));
        if (geoData?.error) return res.json({ ip, location: null });
        return res.json({
          ip,
          location: {
            city: geoData.city || null,
            region: geoData.region || null,
            country: geoData.country_name || null,
            isp: geoData.org || null,
          },
        });
      } finally {
        clearTimeout(timeout);
      }
    } catch (error: any) {
      return platformAdminError(res, error);
    }
  });

  app.get('/api/auth/google/portal-resolve', async (req, res) => {
    const authUser = await getGoogleRequestUser(req);
    if (!authUser?.id || !authUser.email) return sendExpectedSafeApiError(req, res, 'AUTH_ERROR', 401, 'sign_in');
    const [{ data: partner }, { data: affiliate }] = await Promise.all([
      adminTable('affiliate_partners').select('id,user_id,display_name,promo_code,phone_whatsapp,payout_account,payout_method,tin_number,nida_number,is_disabled').eq('user_id', authUser.id).maybeSingle(),
      adminTable('affiliates').select('id,user_id,display_name,referral_code,promo_code,phone_whatsapp,payout_account,payout_method,tin_number,nida_number,is_disabled').eq('user_id', authUser.id).maybeSingle(),
    ]);
    const profile: any = partner || affiliate;
    if (!profile || profile.is_disabled) return sendExpectedSafeApiError(req, res, 'AUTH_ERROR', 403, 'sign_in');
    return res.json({ portalRole: partner ? 'partner' : 'affiliate', profile });
  });

  app.get('/api/partner/sub-affiliates', async (req, res) => {
    const token = getBearerToken(req);
    if (!token || !supabaseAdmin) return sendExpectedSafeApiError(req, res, 'AUTH_ERROR', 401, 'session');
    try {
      const { data: authData, error: authError } = await supabaseAdmin.auth.getUser(token);
      if (authError || !authData.user?.id) return sendExpectedSafeApiError(req, res, 'AUTH_ERROR', 401, 'session');
      const { data: partner, error: partnerError } = await adminTable('affiliate_partners')
        .select('id,user_id,display_name,promo_code,status,is_disabled')
        .eq('user_id', authData.user.id).maybeSingle();
      if (partnerError || !partner || partner.is_disabled || String(partner.status || 'active').toLowerCase() !== 'active') {
        return sendExpectedSafeApiError(req, res, 'AUTH_ERROR', 403, 'session');
      }
      const { data: affiliates, error } = await adminTable('affiliates')
        .select('id,user_id,display_name,promo_code,referral_code,phone_whatsapp,payout_account,payout_method,tin_number,tin_status,total_revenue,gross_commission,withholding_tax,net_payout,customers_count,is_disabled,status,created_at,parent_super_agent_id,parent_agent_id')
        .eq('parent_super_agent_id', String(partner.id))
        .order('created_at', { ascending: false });
      if (error) throw error;
      return res.json({ partner: { id: partner.id, name: partner.display_name, promoCode: partner.promo_code }, affiliates: affiliates || [] });
    } catch (error) {
      return sendUnexpectedSafeApiError(req, res, error, { fallbackCode: 'LOAD_ERROR', context: 'session', operation: 'partner_sub_affiliates_load' });
    }
  });

  app.post('/api/auth/google/provision', async (req, res) => {
    const authUser = await getGoogleRequestUser(req);
    if (!authUser?.id || !authUser.email) return sendExpectedSafeApiError(req, res, 'AUTH_ERROR', 401, 'registration');
    const businessName = normalizeText(req.body?.businessName, 160);
    const phone = normalizeText(req.body?.phone, 40);
    const city = normalizeText(req.body?.city, 80) || 'Dar es Salaam';
    const requestedType = normalizeText(req.body?.businessType, 60).toLowerCase();
    const businessType = requestedType === 'pharmacy' ? 'pharmacy' : ['retail','wholesale','retail & wholesale','retail and wholesale'].includes(requestedType) ? 'retail' : null;
    if (!businessName || !businessType || getPhoneIdentityCandidates(phone).length === 0) return sendExpectedSafeApiError(req, res, 'VALIDATION_ERROR', 400, 'registration');
    try {
      const [{ data: existingProfile }, { data: phoneProfiles }] = await Promise.all([
        supabaseAdmin!.from('users').select('id,tenant_id').or(`id.eq.${authUser.id},email.eq.${authUser.email.toLowerCase()}`).limit(1),
        supabaseAdmin!.from('users').select('id,phone').in('phone', getPhoneIdentityCandidates(phone)).limit(5),
      ]);
      if (existingProfile?.length || (phoneProfiles || []).some((p: any) => phoneIdentifiersMatch(p.phone, phone))) {
        return sendExpectedSafeApiError(req, res, 'DUPLICATE_ERROR', 409, 'registration');
      }
      const now = new Date(); const end = new Date(now); end.setDate(end.getDate() + (String(req.body?.referralCode || '').trim() ? 20 : 10));
      const slug = await generateUniqueTenantSlug(businessName);
      const { data: tenant, error: tenantError } = await supabaseAdmin!.from('tenants').insert({
        name: businessName, business_name: businessName, business_name_slug: slug, subdomain_slug: slug,
        primary_domain: `${slug}.${getBaseDomain()}`, domain_status: 'active', is_domain_active: true,
        country: 'Tanzania', city, currency: 'TSh', currency_code: 'TZS', tax_rate: 0.18,
        business_type: businessType, mobile_money_providers: [], company_settings: {}, business_settings: {}, invoice_settings: {},
        subscription_status: 'trial', subscription_start_date: now.toISOString(), subscription_end_date: end.toISOString(),
        package_updated_at: now.toISOString(), package_change_type: 'google_registration', package_change_note: 'Google OAuth tenant registration',
      } as any).select(tenantDomainSelect).single();
      if (tenantError || !tenant) throw tenantError || new Error('Tenant creation returned no row.');
      const { error: profileError } = await supabaseAdmin!.from('users').insert({
        id: authUser.id, tenant_id: (tenant as any).id, active_tenant: (tenant as any).id,
        email: authUser.email.toLowerCase(), name: normalizeText(authUser.user_metadata?.full_name, 160) || authUser.email.split('@')[0],
        phone, role: 'Admin', is_saas_staff: false,
      } as any);
      if (profileError) { await supabaseAdmin!.from('tenants').delete().eq('id', (tenant as any).id); throw profileError; }
      const workspace = createInitialTenantWorkspace(tenant);
      const { error: workspaceError } = await supabaseAdmin!.from('tenant_workspaces').upsert({ tenant_id: (tenant as any).id, payload: workspace, updated_at: now.toISOString(), updated_by: authUser.id }, { onConflict: 'tenant_id' });
      if (workspaceError) { await supabaseAdmin!.from('users').delete().eq('id', authUser.id); await supabaseAdmin!.from('tenants').delete().eq('id', (tenant as any).id); throw workspaceError; }
      const tenantDataRows = [
        ['products', []], ['sales', []], ['expenses', []], ['deliveries', []],
        ['pendingDeliveryNotes', []], ['settings', workspace.settings],
      ].map(([data_key, payload]) => ({ tenant_id: String((tenant as any).id), data_key, payload }));
      const { error: tenantDataError } = await adminTable('tenant_data').upsert(tenantDataRows, { onConflict: 'tenant_id,data_key' });
      if (tenantDataError) console.warn('[google registration] legacy tenant_data seed deferred:', tenantDataError.message);
      try { await supabaseAdmin!.rpc('provision_primary_branch_for_new_tenant', { p_tenant_id: (tenant as any).id, p_actor_user_id: authUser.id }); } catch { /* additive compatibility */ }
      // A verified new account earns TZS 2,000 ONCE for its valid referrer, even on trial.
      // Authenticated Google provisioning is authoritative; browser-supplied bonus is never trusted.
      if (String(req.body?.referralCode || '').trim()) {
        try {
          const { error: referralRewardError } = await supabaseAdmin!.rpc('credit_affiliate_signup_v2', {
            p_tenant_id: (tenant as any).id,
            p_user_id: authUser.id,
            p_referral_code: String(req.body.referralCode),
          });
          if (referralRewardError) console.warn('[affiliate-v2] Google signup reward not recorded:', referralRewardError.message);
        } catch (err: any) {
          console.warn('[affiliate-v2] Google signup reward unavailable:', normalizeText(err?.message, 160));
        }
      }
      return res.json({ tenant: { id: (tenant as any).id, name: (tenant as any).name, country: 'Tanzania', city, currency: 'TSh', currencyCode: 'TZS', taxRate: 0.18, mobileMoneyProviders: [], businessType }, user: { id: authUser.id, email: authUser.email, name: normalizeText(authUser.user_metadata?.full_name, 160) || authUser.email.split('@')[0], phone } });
    } catch (error: any) {
      return sendUnexpectedSafeApiError(req, res, error, { fallbackCode: 'SAVE_ERROR', context: 'registration', operation: 'google_tenant_provision' });
    }
  });

  // SaaS Tenant & User Registration Setup Endpoint
  app.post('/api/auth/register', async (req, res) => {
    if (req.query?.mode === 'staff-login') {
      return handleStaffLogin(req, res);
    }

    if (!supabaseAdmin) {
      return sendExpectedSafeApiError(req, res, 'SAVE_ERROR', 503, 'registration');
    }
    
    const { email, password, name, businessName, phone, country, city, currency, currencyCode, taxRate, businessType, referralCode, businessNameSlug, subdomainSlug, turnstileToken } = req.body;
    const turnstileOk = await verifyTurnstileToken(turnstileToken, req.ip);
    if (!turnstileOk) {
      return sendExpectedSafeApiError(req, res, 'VALIDATION_ERROR', 400, 'registration');
    }
    const emailValue = normalizeEmail(email);
    const requestedBusinessType = normalizeText(businessType, 60).toLowerCase();
    const canonicalBusinessType = requestedBusinessType === 'pharmacy'
      ? 'pharmacy'
      : ['retail', 'wholesale', 'retail & wholesale', 'retail and wholesale'].includes(requestedBusinessType)
        ? 'retail'
        : null;
    
    if (!emailValue || !password || !name || !businessName) {
      return sendExpectedSafeApiError(req, res, 'VALIDATION_ERROR', 400, 'registration');
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailValue)) {
      return sendExpectedSafeApiError(req, res, 'VALIDATION_ERROR', 400, 'registration');
    }
    if (!isStrongPassword(password)) {
      return sendExpectedSafeApiError(req, res, 'VALIDATION_ERROR', 400, 'registration');
    }
    if (!canonicalBusinessType) {
      return sendExpectedSafeApiError(req, res, 'VALIDATION_ERROR', 400, 'registration');
    }

    try {
      const trialDays = String(referralCode || '').trim() ? 20 : 10;
      const subscriptionStartDate = new Date();
      const subscriptionEndDate = new Date(subscriptionStartDate);
      subscriptionEndDate.setDate(subscriptionEndDate.getDate() + trialDays);

      // 1. Create the user in Supabase Auth using the Admin API
      // We use the admin API securely on the backend so we can auto-confirm their email for now if desired
      const { data: authData, error: authError } = await supabaseAdmin.auth.admin.createUser({
        email: emailValue,
        password,
        email_confirm: true,
        user_metadata: { full_name: normalizeText(name), phone: normalizeText(phone, 40) }
      });

      if (authError || !authData.user) {
        throw authError || new Error('Auth user creation returned no user.');
      }

      const authUserId = authData.user.id;

      const requestedTenantSlug = subdomainSlug || businessNameSlug;
      let generatedTenantSlug: string | null = null;
      try {
        generatedTenantSlug = await generateUniqueTenantSlug(businessName, requestedTenantSlug);
      } catch (slugError: any) {
        await supabaseAdmin.auth.admin.deleteUser(authUserId);
        return sendUnexpectedSafeApiError(req, res, slugError, {
          fallbackCode: 'VALIDATION_ERROR',
          context: 'registration',
          operation: 'tenant_registration_slug',
          status: 400,
        });
      }

      const tenantBaseInsert = {
        name: normalizeText(businessName),
        country: normalizeText(country, 80) || 'Tanzania',
        city: normalizeText(city, 80),
        currency: normalizeText(currency, 20) || 'TSh',
        currency_code: normalizeText(currencyCode, 10) || 'TZS',
        tax_rate: Number.isFinite(taxRate) ? taxRate : 0,
        business_type: canonicalBusinessType,
        mobile_money_providers: [],
        company_settings: {},
        business_settings: {},
        invoice_settings: {},
        selected_package_id: null,
        active_package_id: null,
        subscription_status: 'trial',
        subscription_start_date: subscriptionStartDate.toISOString(),
        subscription_end_date: subscriptionEndDate.toISOString(),
        package_updated_at: new Date().toISOString(),
        package_change_type: 'registration',
        package_change_note: 'New clean tenant account created on trial status'
      };
      const tenantDomainInsert = generatedTenantSlug ? {
        business_name: normalizeText(businessName),
        business_name_slug: generatedTenantSlug,
        subdomain_slug: generatedTenantSlug,
        primary_domain: `${generatedTenantSlug}.${getBaseDomain()}`,
        domain_status: 'active',
        is_domain_active: true
      } : {};

      // 2. Create the Tenant (Business Account)
      let tenantInsertResult = await supabaseAdmin
        .from('tenants')
        .insert({ ...tenantBaseInsert, ...tenantDomainInsert } as any)
        .select(tenantDomainSelect)
        .single();

      if (tenantInsertResult.error && /business_name|business_name_slug|subdomain_slug|primary_domain|domain_status|is_domain_active/i.test(tenantInsertResult.error.message || '')) {
        console.warn('[Tenant Registration] Domain columns missing. Run supabase_tenant_domains_migration.sql to enable subdomains.');
        tenantInsertResult = await supabaseAdmin
          .from('tenants')
          .insert(tenantBaseInsert as any)
          .select('id, name, country, city, currency, currency_code, tax_rate, business_type, selected_package_id, active_package_id, subscription_status, subscription_start_date, subscription_end_date')
          .single();
      }

      const { data: tenantData, error: tenantError } = tenantInsertResult;

      if (tenantError || !tenantData) {
        // Rollback strategy: delete the auth user since tenant creation failed
        await supabaseAdmin.auth.admin.deleteUser(authUserId);
        throw tenantError || new Error('Tenant creation returned no row.');
      }

      // 3. Create the Custom User Row referencing auth.users.id
      const { error: userError } = await supabaseAdmin
        .from('users')
        .insert({
          id: authUserId, // SAME AS auth.users.id
          tenant_id: (tenantData as any).id,
          active_tenant: (tenantData as any).id,
          email: emailValue,
          name: normalizeText(name),
          phone: normalizeText(phone, 40),
          role: 'Admin', // The creator of the business is the Admin
          is_saas_staff: false
        } as any);

      if (userError) {
        await supabaseAdmin.from('tenants').delete().eq('id', (tenantData as any).id);
        await supabaseAdmin.auth.admin.deleteUser(authUserId);
        throw userError;
      }

      // Record the subscriber source in the database. Unknown codes do not
      // create fake commissions; no-code registrations are marked organic.
      const normalizedReferralCode = String(referralCode || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
      let sourceType = 'organic';
      let sourceAffiliateId: string | null = null;
      let sourceAgentId: string | null = null;
      let sourceSubAffiliateId: string | null = null;
      let sourcePromoCode: string | null = null;
      if (normalizedReferralCode) {
        const { data: affiliateProfile } = await adminTable('affiliates')
          .select('id, affiliate_type, parent_agent_id, promo_code')
          .or(`referral_code.eq.${normalizedReferralCode},promo_code.eq.${normalizedReferralCode}`)
          .maybeSingle();

        if (affiliateProfile?.id) {
          sourceType = affiliateProfile.affiliate_type === 'sub_affiliate' ? 'sub_affiliate' : 'organic_affiliate';
          sourceAffiliateId = affiliateProfile.id;
          sourceSubAffiliateId = affiliateProfile.affiliate_type === 'sub_affiliate' ? affiliateProfile.id : null;
          sourceAgentId = affiliateProfile.parent_agent_id || null;
          sourcePromoCode = affiliateProfile.promo_code || normalizedReferralCode;

          await adminTable('affiliate_referrals').insert({
            affiliate_id: affiliateProfile.id,
            sub_affiliate_id: sourceSubAffiliateId,
            agent_id: sourceAgentId,
            referral_code: normalizedReferralCode,
            promo_code_used: sourcePromoCode,
            registered_tenant_id: (tenantData as any).id,
            registered_user_id: authUserId,
            status: 'registered',
            source: 'business_registration',
            registration_source: 'business_registration',
            revenue_generated: 0,
            registered_at: new Date().toISOString(),
          });
        } else {
          sourceType = 'unknown';
        }
      }

      await adminTable('subscriber_source_tracking').insert({
        subscriber_user_id: authUserId,
        tenant_id: (tenantData as any).id,
        source_type: sourceType,
        referral_code_used: normalizedReferralCode || null,
        promo_code_used: sourcePromoCode || normalizedReferralCode || null,
        affiliate_id: sourceAffiliateId,
        agent_id: sourceAgentId,
        sub_affiliate_id: sourceSubAffiliateId,
        parent_agent_id: sourceAgentId,
        revenue_generated: 0,
        status: 'registered',
        registration_source: 'business_registration',
      });

      const initialWorkspace = createInitialTenantWorkspace(tenantData);
      const { error: workspaceError } = await adminTable('tenant_workspaces').upsert({
        tenant_id: (tenantData as any).id,
        payload: initialWorkspace,
        updated_at: new Date().toISOString(),
        updated_by: authUserId
      }, { onConflict: 'tenant_id' });
      if (workspaceError) {
        await supabaseAdmin.from('users').delete().eq('id', authUserId);
        await supabaseAdmin.from('tenants').delete().eq('id', (tenantData as any).id);
        await supabaseAdmin.auth.admin.deleteUser(authUserId);
        throw workspaceError;
      }

      const tenantDataRows = [
        { tenant_id: String((tenantData as any).id), data_key: 'products', payload: [] },
        { tenant_id: String((tenantData as any).id), data_key: 'sales', payload: [] },
        { tenant_id: String((tenantData as any).id), data_key: 'expenses', payload: [] },
        { tenant_id: String((tenantData as any).id), data_key: 'deliveries', payload: [] },
        { tenant_id: String((tenantData as any).id), data_key: 'pendingDeliveryNotes', payload: [] },
        { tenant_id: String((tenantData as any).id), data_key: 'settings', payload: initialWorkspace.settings },
      ];
      const { error: tenantDataError } = await adminTable('tenant_data').upsert(tenantDataRows, { onConflict: 'tenant_id,data_key' });
      if (tenantDataError) {
        console.warn('[registration] legacy tenant_data seed failed; keeping canonical tenant_workspace intact:', tenantDataError.message);
      }

      // This runs only after the canonical account and workspace are ready.
      // It is intentionally non-fatal so an app deployment can remain
      // backward-compatible while the additive branch migration rolls out.
      try {
        const { error: primaryBranchError } = await supabaseAdmin.rpc(
          'provision_primary_branch_for_new_tenant',
          {
            p_tenant_id: (tenantData as any).id,
            p_actor_user_id: authUserId,
          }
        );
        if (primaryBranchError) {
          const rolloutState = isBranchRpcUnavailable(primaryBranchError)
            ? 'branch migration is not available yet'
            : 'branch provisioning returned an error';
          console.warn(`[registration] Account created; Primary Branch deferred because ${rolloutState}:`, normalizeText(primaryBranchError.message, 240));
        }
      } catch (primaryBranchError: any) {
        console.warn('[registration] Account created; Primary Branch provisioning deferred:', normalizeText(primaryBranchError?.message, 240));
      }

      // The back-end credits a one-time signup bonus only after the new tenant,
      // user and canonical workspace exist. An invalid code cannot earn funds.
      if (normalizedReferralCode) {
        try {
          const { error: referralRewardError } = await supabaseAdmin.rpc('credit_affiliate_signup_v2', {
            p_tenant_id: (tenantData as any).id,
            p_user_id: authUserId,
            p_referral_code: normalizedReferralCode,
          });
          if (referralRewardError) console.warn('[affiliate-v2] Signup reward not recorded:', referralRewardError.message);
        } catch (err: any) {
          console.warn('[affiliate-v2] Signup reward unavailable:', normalizeText(err?.message, 160));
        }
      }

      // Done.
      return res.json({ 
        success: true, 
        message: 'Account provisioned successfully',
        userId: authUserId,
        tenantId: (tenantData as any).id,
        tenant: {
          id: (tenantData as any).id,
          name: (tenantData as any).name,
          country: (tenantData as any).country,
          city: (tenantData as any).city || '',
          currency: (tenantData as any).currency,
          currencyCode: (tenantData as any).currency_code,
          taxRate: Number((tenantData as any).tax_rate || 0),
          mobileMoneyProviders: [],
          businessType: (tenantData as any).business_type || 'retail',
          selectedPackageId: (tenantData as any).selected_package_id || undefined,
          activePackageId: (tenantData as any).active_package_id || undefined,
          subscriptionStatus: (tenantData as any).subscription_status || 'trial',
          subscriptionStartDate: (tenantData as any).subscription_start_date || undefined,
          subscriptionEndDate: (tenantData as any).subscription_end_date || undefined,
          businessName: (tenantData as any).business_name || (tenantData as any).name,
          businessNameSlug: (tenantData as any).business_name_slug || (tenantData as any).subdomain_slug || undefined,
          subdomainSlug: (tenantData as any).subdomain_slug || undefined,
          primaryDomain: (tenantData as any).primary_domain || ((tenantData as any).subdomain_slug ? `${(tenantData as any).subdomain_slug}.${getBaseDomain()}` : undefined),
          customDomain: (tenantData as any).custom_domain || undefined,
          domainStatus: (tenantData as any).domain_status || undefined,
          isDomainActive: (tenantData as any).is_domain_active !== false
        }
      });
      
    } catch (err: any) {
      return sendUnexpectedSafeApiError(req, res, err, {
        fallbackCode: 'SAVE_ERROR',
        context: 'registration',
        operation: 'tenant_registration',
      });
    }
  });

  // API Route: Fetch tenant logo by domain or subdomain dynamically on login screen load.
  // Business Settings is the single source of truth for the tenant's logo (both
  // light- and dark-theme variants) -- the tenants table's company_settings.logo_url
  // is a legacy, separate field that is never read here.
  app.get('/api/tenant/logo-by-domain', async (req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=300, stale-while-revalidate=3600');
    const domain = normalizeHost(req.query.domain);
    try {
      if (!supabaseAdmin) {
        return res.json({ logoUrlLight: null, logoUrlDark: null });
      }

      const resolved = await resolveTenantDomainCached(domain || req.headers.host);
      const resolvedTenant = (resolved as any)?.tenant;
      if (!resolvedTenant?.id) {
        // Never scan or fall back to another tenant's branding. The domain
        // resolver above is the only tenant-scoped source for this public route.
        return res.json({ logoUrlLight: null, logoUrlDark: null });
      }

      const { data: workspace } = await adminTable('tenant_workspaces')
        .select('business:payload->settings->business')
        .eq('tenant_id', resolvedTenant.id)
        .maybeSingle();
      const business = (workspace as any)?.business || {};
      const logoUrlLight = business.businessLogoLight || business.businessLogo || business.businessLogoDark || null;
      const logoUrlDark = business.businessLogoDark || business.businessLogoLight || business.businessLogo || null;
      return res.json({ logoUrlLight, logoUrlDark, tenantName: resolvedTenant?.name || null });
    } catch (err) {
      console.error('[Logo Fetch] Error fetching logo by domain:', err);
      return res.json({ logoUrlLight: null, logoUrlDark: null });
    }
  });

  // Bulk Sales Synchronization Endpoint (Background Sync Target)
  
  // ── IMAGE MIGRATION: base64 → Supabase Storage (server-side, bypasses RLS) ──
  const PRODUCT_IMAGE_MAX_BYTES = 2_000_000; // 2 MB
  const PRODUCT_IMAGE_TYPES: Record<string, { ext: string; magic: (buf: Buffer) => boolean }> = {
    'image/png': { ext: 'png', magic: (b) => b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
    'image/jpeg': { ext: 'jpg', magic: (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
    'image/webp': { ext: 'webp', magic: (b) => b.length >= 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP' },
    'image/gif': { ext: 'gif', magic: (b) => b.length >= 6 && (b.toString('ascii', 0, 6) === 'GIF87a' || b.toString('ascii', 0, 6) === 'GIF89a') },
  };
  app.post('/api/images/migrate-product', async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (!req.is('application/json')) {
      return res.status(415).json({ error: 'Content-Type application/json is required.' });
    }
    if (!supabaseAdmin) return res.status(503).json({ error: 'Storage service unavailable.' });

    const { tenantId, productId, base64DataUrl } = req.body;
    if (!isUuid(tenantId)) {
      return res.status(400).json({ error: 'Invalid tenant identifier.' });
    }
    if (!isSafeRecordToken(productId)) {
      return res.status(400).json({ error: 'Invalid product identifier.' });
    }
    if (!base64DataUrl || typeof base64DataUrl !== 'string' || !base64DataUrl.startsWith('data:image')) {
      return res.status(400).json({ error: 'Invalid image data URL.' });
    }

    try {
      await requireTenantUser(req, String(tenantId));

      // Parse base64
      const [header, data] = base64DataUrl.split(',');
      if (!data) return res.status(400).json({ error: 'Malformed base64 data URL.' });
      const mimeMatch = header.match(/data:(image\/\w+);base64/);
      const mimeType = mimeMatch ? mimeMatch[1] : '';
      const allowed = PRODUCT_IMAGE_TYPES[mimeType];
      if (!allowed) {
        return res.status(400).json({ error: 'Unsupported image type. Only PNG, JPEG, WEBP and GIF are accepted.' });
      }
      if (!/^[A-Za-z0-9+/=]+$/.test(data)) {
        return res.status(400).json({ error: 'Invalid image data.' });
      }

      const buffer = Buffer.from(data, 'base64');
      if (buffer.length > PRODUCT_IMAGE_MAX_BYTES) {
        return res.status(413).json({ error: 'Image is too large. Please upload an image below 2 MB.' });
      }
      if (!allowed.magic(buffer)) {
        return res.status(400).json({ error: 'File content does not match the declared image type.' });
      }

      const path = `${tenantId}/${productId}.${allowed.ext}`;

      const { error } = await supabaseAdmin.storage
        .from('product-images')
        .upload(path, buffer, { contentType: mimeType, upsert: true });

      if (error) {
        console.error('[ImageMigration] Upload error:', error.message);
        return res.status(500).json({ error: 'Image could not be saved. Please try again.' });
      }

      const { data: urlData } = supabaseAdmin.storage
        .from('product-images')
        .getPublicUrl(path);

      return res.json({ success: true, url: urlData.publicUrl });
    } catch (err: any) {
      console.error('[ImageMigration] Exception:', err);
      const status = Number(err?.status || 500);
      return res.status(status).json({ error: status < 500 ? (err?.message || 'Image upload denied.') : 'Image could not be saved securely.' });
    }
  });


  app.post('/api/sales/sync', (req, res) => {
    const sales = Array.isArray(req.body?.sales) ? req.body.sales : [];
    console.warn(
      `[Cloud POS Server] Online-only mode blocked ${sales.length} offline transaction(s). ` +
        'Nothing was written or deleted; local pending records must be reviewed manually.'
    );

    return res.status(409).json({
      success: false,
      onlineOnly: true,
      queuedPreserved: true,
      message:
        'Offline sales sync is disabled. Pending local records were preserved and must be reviewed manually.'
    });
  });

  // API Route: Smart Inventory Forecasting proxy via Gemini 3.5 Flash
  app.post('/api/forecast', async (req, res) => {
    const { products, salesHistory, tenant } = req.body;

    if (!products || !Array.isArray(products)) {
      return res.status(400).json({ error: 'Invalid payload: products is required.' });
    }

    try {
      await requireTenantUser(req, String(tenant?.id || ''));
    } catch (authError: any) {
      return res.status(Number(authError?.status || 401)).json({ error: authError?.message || 'Authentication required.' });
    }

    try {
      const apiKey = process.env.GEMINI_API_KEY;
      if (!apiKey) {
        console.warn('[Forecast API] Missing GEMINI_API_KEY. Defaulting to local deterministic forecasting engine.');
        const localData = generateLocalForecast(products, salesHistory || [], tenant || {});
        return res.json(localData);
      }

      // Lazy initialization of the GoogleGenAI client with standard AI Studio Build options
      const ai = new GoogleGenAI({
        apiKey: apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          }
        }
      });

      // Assemble content request with clear prompts, regional cues, and historical ledger info
      const systemInstruction = 
        `You are a senior supply-chain data scientist and retail economist specializing in retail businesses in Africa. ` +
        `Your task is to analyze historical sales transactions ledger, product catalog, current inventory levels, and location metadata ` +
        `to predict future stock requirements, potential stockouts, and order recommendations for the next 30 days. ` +
        `You must generate detailed sales, expenses, purchases, and net profit projections for 1 month, 3 months, and 1 year. ` +
        `Identify best-selling products from sales history, and products on general trend. ` +
        `Furthermore, suggest 2 or more new high-potential products to add to their inventory based on their specific business type (retail, wholesale, or pharmacy) with links (e.g., Wikipedia, WHO, ICO, Statista) to get more info. ` +
        `Analyze regional metadata (like country/city and local taxes) to infer localized trends such as general paydays, regional seasonal dependencies, local consumer habits, high-demand items, and supply chain constraints.`;

      const prompt = `
Please analyze the following tenant branch details, product listings, and recent sales items count to perform inventory demand forecasting.

=== TENANT / BRANCH INFO ===
Branch Name: ${tenant?.name || 'Main Shop'}
Niche Industry/Business Type: ${tenant?.businessType || 'retail'}
Location: ${tenant?.city || 'Accra'}, ${tenant?.country || 'Ghana'}
Currency: ${tenant?.currency || 'GH₵'} (ISO Code: ${tenant?.currencyCode || 'GHS'})

=== ACTIVE PRODUCT STOCK levels ===
${JSON.stringify(products.map(p => ({
  sku: p.sku,
  name: p.name,
  category: p.category,
  currentStockTotal: p.stockQty,
  stockInShop: p.shopStockQty,
  stockInStore: p.storeStockQty,
  costPrice: p.costPrice,
  sellingPrice: p.sellingPrice,
  alertQty: p.alertQty
})), null, 2)}

=== RECENT SALES LEDGER SUMMARY (Last ${salesHistory?.length || 0} Transactions) ===
${JSON.stringify((salesHistory || []).map((s: any) => ({
  id: s.id,
  timestamp: s.timestamp,
  items: (s.items || []).map((it: any) => ({
    productName: it.productName,
    qty: it.qty,
    price: it.price
  })),
  paymentMethod: s.paymentMethod
})), null, 2)}

Analyze this data. Formulate purchase forecast recommendations, multi-timeline financial projections, top performance lists, and catalog additions with links.
Your output must be in JSON matching the specified Response Schema exactly. All numeric values must be realistic numbers based on current levels and historical transaction counts.
`;

      const response = await generateResilientContent(ai, {
        model: 'gemini-3.6-flash',
        contents: prompt,
        config: {
          systemInstruction,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              forecasts: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    sku: { type: Type.STRING },
                    productName: { type: Type.STRING },
                    projectedDemand30Days: { type: Type.NUMBER },
                    recommendedReorderQty: { type: Type.NUMBER },
                    confidenceScore: { type: Type.NUMBER },
                    riskLevel: { type: Type.STRING, description: '"Low" or "Medium" or "High" risk of selling out' },
                    marketReasoning: { type: Type.STRING, description: 'Brief explanation of product performance, speed, seasonality, or localized payday velocity.' }
                  },
                  required: ['sku', 'productName', 'projectedDemand30Days', 'recommendedReorderQty', 'confidenceScore', 'riskLevel', 'marketReasoning']
                }
              },
              generalInsights: {
                type: Type.OBJECT,
                properties: {
                  seasonalityNotes: { type: Type.STRING, description: 'Macro seasonality outlook for the branch region' },
                  procurementTips: { type: Type.STRING, description: 'Tips to balance wholesale cashflow, negotiate supplier margins, or avoid warehouse bottlenecks.' }
                },
                required: ['seasonalityNotes', 'procurementTips']
              },
              projections: {
                type: Type.OBJECT,
                properties: {
                  oneMonth: {
                    type: Type.OBJECT,
                    properties: {
                      sales: { type: Type.NUMBER },
                      expenses: { type: Type.NUMBER },
                      purchases: { type: Type.NUMBER },
                      profit: { type: Type.NUMBER },
                      reasoning: { type: Type.STRING }
                    },
                    required: ['sales', 'expenses', 'purchases', 'profit', 'reasoning']
                  },
                  threeMonths: {
                    type: Type.OBJECT,
                    properties: {
                      sales: { type: Type.NUMBER },
                      expenses: { type: Type.NUMBER },
                      purchases: { type: Type.NUMBER },
                      profit: { type: Type.NUMBER },
                      reasoning: { type: Type.STRING }
                    },
                    required: ['sales', 'expenses', 'purchases', 'profit', 'reasoning']
                  },
                  oneYear: {
                    type: Type.OBJECT,
                    properties: {
                      sales: { type: Type.NUMBER },
                      expenses: { type: Type.NUMBER },
                      purchases: { type: Type.NUMBER },
                      profit: { type: Type.NUMBER },
                      reasoning: { type: Type.STRING }
                    },
                    required: ['sales', 'expenses', 'purchases', 'profit', 'reasoning']
                  }
                },
                required: ['oneMonth', 'threeMonths', 'oneYear']
              },
              bestSellers: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    productName: { type: Type.STRING },
                    qtySold: { type: Type.NUMBER },
                    growthRatePercent: { type: Type.NUMBER },
                    trendRating: { type: Type.STRING }
                  },
                  required: ['productName', 'qtySold', 'growthRatePercent', 'trendRating']
                }
              },
              trendingProducts: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    productName: { type: Type.STRING },
                    category: { type: Type.STRING },
                    currentMarketTrendScore: { type: Type.NUMBER },
                    reason: { type: Type.STRING }
                  },
                  required: ['productName', 'category', 'currentMarketTrendScore', 'reason']
                }
              },
              newCatalogSuggestions: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    name: { type: Type.STRING },
                    niche: { type: Type.STRING },
                    demandVolume: { type: Type.STRING },
                    rationale: { type: Type.STRING },
                    infoLink: { type: Type.STRING }
                  },
                  required: ['name', 'niche', 'demandVolume', 'rationale', 'infoLink']
                }
              }
            },
            required: ['forecasts', 'generalInsights', 'projections', 'bestSellers', 'trendingProducts', 'newCatalogSuggestions']
          }
        }
      });

      const responseText = response.text || '{}';
      return res.json(JSON.parse(responseText.trim()));

    } catch (error: any) {
      console.warn('[Forecast API] Resilient model call failed or timed out. Falling back to local deterministic forecast engine. Error:', error?.message);
      try {
        const fallbackData = generateLocalForecast(products, salesHistory || [], tenant || {});
        return res.json(fallbackData);
      } catch (fallbackError: any) {
        console.error('[Forecast API Failover Error] Local engine failure:', fallbackError);
        return res.status(500).json({ 
          error: 'GenerationFailed', 
          message: 'Both remote Gemini and local forecast engines failed to analyze your stock levels.' 
        });
      }
    }
  });

  // Premium Tool: Image background removal via Gemini 2.5 Flash Image Model
  app.post('/api/tools/remove-bg', async (req, res) => {
    try {
      const { image, mimeType } = req.body;
      await requireActiveUser(req);
      if (!image || typeof image !== 'string' || image.length > 3_000_000) {
        return res.status(400).json({ error: 'Missing image data (base64 string required)' });
      }
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(String(mimeType || 'image/png'))) {
        return res.status(400).json({ error: 'Unsupported image type.' });
      }

      // Safe check for the standard environment API key
      const apiKey = process.env.GEMINI_API_KEY;
      if (!apiKey) {
        console.warn('[Tools API] Missing GEMINI_API_KEY. Instructing frontend to use local canvas fallback.');
        return res.json({ 
          success: true, 
          useLocalFallback: true, 
          message: 'Using local background segmentation engine (Resilient Client Fallback Mode)' 
        });
      }

      const ai = new GoogleGenAI({
        apiKey: apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          }
        }
      });

      console.log('[Tools API] Submitting background removal request to Gemini edit image engine...');
      const response = await ai.models.generateContent({
        model: 'gemini-2.5-flash-image',
        contents: {
          parts: [
            {
              inlineData: {
                data: image,
                mimeType: mimeType || 'image/png',
              },
            },
            {
              text: 'Please isolate the main subject of this image. Completely remove its background and replace it with a clean, solid, pure white background. Return only the edited image in your inline response.',
            },
          ],
        },
      });

      let outputBase64 = null;
      if (response.candidates?.[0]?.content?.parts) {
        for (const part of response.candidates[0].content.parts) {
          if (part.inlineData?.data) {
            outputBase64 = part.inlineData.data;
            break;
          }
        }
      }

      if (outputBase64) {
        return res.json({
          success: true,
          image: outputBase64,
          mimeType: mimeType || 'image/png',
          source: 'gemini'
        });
      } else {
        console.warn('[Tools API] Gemini did not return inline image bytes. Reverting to local canvas processing.');
        return res.json({
          success: true,
          useLocalFallback: true,
          message: 'Gemini evaluated image characteristics. Defaulting to local canvas seg-mask.'
        });
      }
    } catch (error: any) {
      console.warn('[Tools API] Gemini image request unavailable; using the local canvas fallback.', {
        code: String(error?.code || 'GEMINI_ERROR').slice(0, 40),
        status: Number(error?.status || 0) || undefined,
      });
      return res.json({
        success: true,
        useLocalFallback: true,
        message: 'Request completed in Hybrid offline layout. Using local canvas engine.'
      });
    }
  });

  // Health check route
  app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  app.get('/api/health/prisma', async (req, res) => {
    if (!isPrismaConfigured()) {
      return res.status(503).json({ status: 'unavailable', database: 'postgres', configured: false });
    }
    try {
      await getPrismaClient().$queryRaw`SELECT 1`;
      return res.json({ status: 'ok', database: 'postgres', configured: true });
    } catch {
      return res.status(503).json({ status: 'unavailable', database: 'postgres', configured: true });
    }
  });

  app.all('/api/internal/workspace-normalization/process', async (req, res) => {
    const cronSecret = String(process.env.CRON_SECRET || '');
    const authorization = String(req.headers.authorization || '');
    if (cronSecret.length < 32 || !safeSecretEquals(authorization, `Bearer ${cronSecret}`)) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    if (!['GET', 'POST'].includes(req.method)) {
      return res.status(405).json({ error: 'Method not allowed' });
    }
    try {
      const result = await processWorkspaceNormalizationQueue();
      return res.json({ ok: result.status !== 'failed', ...result });
    } catch (error) {
      return sendUnexpectedSafeApiError(req, res, error, {
        fallbackCode: 'UNKNOWN_ERROR', context: 'default',
        operation: 'workspace_normalization_worker', status: 503,
      });
    }
  });

  app.get('/api/health/gemini', async (req, res) => {
    const now = Date.now();
    if (geminiHealthCache && now - geminiHealthCache.checkedAt < 5 * 60 * 1000) {
      return res.status(geminiHealthCache.ok ? 200 : 503).json({
        status: geminiHealthCache.ok ? 'ok' : 'unavailable',
        provider: 'gemini',
        model: 'gemini-3.6-flash',
        cached: true,
      });
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      geminiHealthCache = { checkedAt: now, ok: false };
      return res.status(503).json({
        status: 'unavailable',
        provider: 'gemini',
        model: 'gemini-3.6-flash',
        configured: false,
      });
    }

    try {
      const ai = new GoogleGenAI({ apiKey });
      await ai.models.get({ model: 'gemini-3.6-flash' });
      geminiHealthCache = { checkedAt: now, ok: true };
      return res.json({
        status: 'ok',
        provider: 'gemini',
        model: 'gemini-3.6-flash',
        configured: true,
      });
    } catch {
      geminiHealthCache = { checkedAt: now, ok: false };
      return res.status(503).json({
        status: 'unavailable',
        provider: 'gemini',
        model: 'gemini-3.6-flash',
        configured: true,
      });
    }
  });

  app.get('/sw.js', (_req, res) => {
    try {
      const productionBuild = process.env.NODE_ENV === 'production';
      const appShellPath = path.join(process.cwd(), productionBuild ? 'dist' : '', 'index.html');
      const workerPath = path.join(process.cwd(), productionBuild ? 'dist' : 'public', 'sw.js');
      const appShell = readFileSync(appShellPath, 'utf8');
      const workerSource = readFileSync(workerPath, 'utf8');
      const deploymentVersion = normalizeText(
        process.env.VERCEL_GIT_COMMIT_SHA
          || process.env.VERCEL_DEPLOYMENT_ID
          || createHash('sha256').update(appShell).digest('hex'),
        80,
      );
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
      res.setHeader('Service-Worker-Allowed', '/');
      return res.send(workerSource.replace('__ORVIX_BUILD_VERSION__', deploymentVersion));
    } catch {
      return res.status(503).type('text').send('PWA update service is temporarily unavailable.');
    }
  });

  app.use('/api', (req, res) => (
    sendExpectedSafeApiError(req, res, 'NOT_FOUND', 404, 'default')
  ));

  app.use((error: unknown, req: express.Request, res: express.Response, _next: express.NextFunction) => (
    sendUnexpectedSafeApiError(req, res, error, {
      fallbackCode: 'UNKNOWN_ERROR',
      context: 'default',
      operation: 'unhandled_api_request',
      status: 500,
    })
  ));

  // Vite Integration & Routing Handler
  if (serveClient && process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR === 'true' ? false : undefined,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (serveClient) {
    const distPath = path.join(process.cwd(), 'dist');
    const appShellHtml = readFileSync(path.join(distPath, 'index.html'), 'utf8');
    // Serves compiled production assets from dist
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      const explicitErrorStatus = new Map<string, number>([
        ['/401', 401], ['/403', 403], ['/404', 404], ['/500', 500],
      ]).get(req.path);
      const knownAppPath = req.path === '/'
        || ['/account-deletion', '/login', '/pro', '/tools', '/admin', '/dashboard', '/sales', '/sales-list', '/reports', '/pos', '/products', '/settings'].includes(req.path)
        || ['/login/', '/dashboard/', '/affiliate', '/partner'].some(prefix => req.path.startsWith(prefix));
      res.status(explicitErrorStatus || (knownAppPath ? 200 : 404)).type('html').send(appShellHtml);
    });
  }

  return app;
}

async function startServer() {
  const app = await createApp({ serveClient: true });
  const parsedPort = Number.parseInt(String(process.env.PORT || '3000'), 10);
  const port = Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535
    ? parsedPort
    : 3000;

  app.listen(port, '0.0.0.0', () => {
    console.log(`Express custom server running on http://0.0.0.0:${port} in ${process.env.NODE_ENV || 'dev'} mode.`);
  });
}

if (!process.env.VERCEL) {
  startServer();
}


