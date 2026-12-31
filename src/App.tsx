import { Suspense, useState, useEffect, useRef, useSyncExternalStore } from 'react';
import JasperSplashScreen from './shared/components/JasperSplashScreen';
import { User, Tenant } from './types';
import { useTheme } from './shared/contexts/ThemeContext';
import { useTenantLogo } from './shared/contexts/TenantLogoContext';
import { getSecureDataBridgeClient, isPlaceholderSecureDataBridgeClient, isPasswordRecoverySessionActive, hasPendingSupabaseAuthCallback, subscribeToPasswordRecoverySession } from './shared/dataBridge/secureDataBridge';
import { endCloudSession, startCloudSession, touchCloudSession } from './shared/utils/sessionControl';
import { pullFromCloud, pushToCloud } from './shared/utils/dbSync';
import { configureOnlineStorage, resetOnlineStorage } from './shared/utils/onlineStorage';
import { lazyWithReload } from './shared/utils/lazyWithReload';
import SystemErrorPage, { type SystemErrorStatus } from './shared/components/SystemErrorPage';
import { resolveProfileRolePermissions } from './shared/utils/profilePermissions';
import { preloadBranchWorkspace } from './modules/branches/BranchContext';

// Route-level code splitting keeps the large business workspaces out of the
// login bundle. No feature is removed; it is downloaded only when opened.
const loadLandingPage = () => import('./modules/landing/LandingPage');
const LandingPage = lazyWithReload('LandingPage', loadLandingPage);
if (typeof document !== 'undefined' && document.documentElement.hasAttribute('data-orvix-public-landing')) {
  void loadLandingPage().catch(() => undefined);
}
const AccountDeletionPage = lazyWithReload('AccountDeletionPage', () => import('./modules/account-deletion/AccountDeletionPage'));
const LoginPage = lazyWithReload('LoginPage', () => import('./modules/auth/LoginPage'));
const Dashboard = lazyWithReload('Dashboard', () => import('./components/Dashboard'));
const AffiliatePortal = lazyWithReload('AffiliatePortal', () => import('./modules/affiliate/components/AffiliatePortal'));
const ToolsHub = lazyWithReload('ToolsHub', () => import('./modules/tools/ToolsHub'));
const JASPER_PUBLIC_LANDING_URL = 'https://jasper-business-suite.vercel.app/';
const JASPER_PUBLIC_LANDING_HOST = new URL(JASPER_PUBLIC_LANDING_URL).hostname;

type TenantDomainContext = {
  kind: 'loading' | 'landing' | 'app' | 'auth' | 'admin' | 'affiliate' | 'partner' | 'tenant' | 'tenant-not-found' | 'tenant-inactive' | 'error';
  host?: string;
  baseDomain?: string;
  subdomain?: string;
  tenant?: Tenant | null;
  message?: string;
};

type SplashRequest = {
  mode: 'generic' | 'tenant';
  logoSrc?: string;
  showTagline: boolean;
  pendingPath?: string;
};

export default function App() {
  const normalizePath = (path: string) => {
    const clean = (path || '/').split('?')[0].replace(/\/+$/, '');
    return clean || '/';
  };

  const dashboardRouteMap: Record<string, string | undefined> = {
    '/dashboard': undefined,
    '/sales': 'sales-list',
    '/dashboard/sales': 'sales-list',
    '/sales-list': 'sales-list',
    '/dashboard/sales-list': 'sales-list',
    '/reports': 'reports',
    '/dashboard/reports': 'reports',
    '/pos': 'pos',
    '/dashboard/pos': 'pos',
    '/products': 'products',
    '/dashboard/products': 'products',
    '/settings': 'settings',
    '/dashboard/settings': 'settings'
  };

  const isDashboardRoute = (path: string) => (
    path === '/dashboard' ||
    path.startsWith('/dashboard/') ||
    Object.prototype.hasOwnProperty.call(dashboardRouteMap, path)
  );

  const getDashboardTab = (path: string) => {
    if (Object.prototype.hasOwnProperty.call(dashboardRouteMap, path)) {
      return dashboardRouteMap[path];
    }

    if (path.startsWith('/dashboard/')) {
      const shortPath = `/${path.replace(/^\/dashboard\//, '')}`;
      return dashboardRouteMap[shortPath];
    }

    return undefined;
  };

  const [currentPath, setCurrentPath] = useState<string>(() => normalizePath(window.location.pathname || '/'));
  const isRecoveringPassword = useSyncExternalStore(subscribeToPasswordRecoverySession, isPasswordRecoverySessionActive);

  const [user, setUser] = useState<User | null>(() => {
    if (isPasswordRecoverySessionActive()) return null;
    try {
      // localStorage (not sessionStorage): stays signed in across closing the
      // tab/app/browser, ending only on an explicit Logout.
      const cached = localStorage.getItem('jasper_cashier_user');
      return cached ? JSON.parse(cached) : null;
    } catch (err) {
      console.error('Failed to load saved user session', err);
      localStorage.removeItem('jasper_cashier_user');
      return null;
    }
  });
  useEffect(() => {
    if (!isRecoveringPassword) return;
    // A recovery link can belong to another account than the cached profile.
    // Do not reopen that workspace when the recovery session signs out.
    setUser(null);
    try { localStorage.removeItem('jasper_cashier_user'); } catch { /* Cache is optional. */ }
  }, [isRecoveringPassword]);

  const [workspaceStorageReady, setWorkspaceStorageReady] = useState(() => !user);
  const [authenticatedSessionReady, setAuthenticatedSessionReady] = useState(() => !user);
  const [redirectMessage, setRedirectMessage] = useState<string>('');
  const [tenantDomainContext, setTenantDomainContext] = useState<TenantDomainContext>({ kind: 'loading' });
  
  const { isDark, toggleTheme } = useTheme();
  const { fetchLogoUrl, getLogoUrl } = useTenantLogo();

  // The new Orvix reveal is the only loader shown across public entry,
  // public auth navigation, and the first authenticated workspace entry.
  const [splashRequest, setSplashRequest] = useState<SplashRequest | null>({
    mode: 'generic',
    showTagline: true,
  });
  const splashShownRef = useRef(false);
  const logoutInProgressRef = useRef(false);
  const staffSessionIdRef = useRef<string | null>(null);
  const publicLandingUrl = JASPER_PUBLIC_LANDING_URL;

  const persistSignedInUser = (sessionUser: User) => {
    const serialized = JSON.stringify(sessionUser);
    try {
      localStorage.setItem('jasper_cashier_user', serialized);
    } catch { /* Supabase auth remains the source of truth */ }
  };

  // localStorage is only a UI cache, never proof of authentication. A cached
  // profile can outlive its Supabase session; opening the dashboard in that
  // state makes every protected branch/workspace request fail and looks like
  // the tenant has lost all menus and data.
  useEffect(() => {
    if (!user || isRecoveringPassword) {
      setAuthenticatedSessionReady(true);
      return;
    }

    let cancelled = false;
    setAuthenticatedSessionReady(false);

    const validateCachedSession = async () => {
      try {
        const client: any = await getSecureDataBridgeClient();
        if (isPlaceholderSecureDataBridgeClient(client)) {
          if (!cancelled) setAuthenticatedSessionReady(true);
          return;
        }
        const { data, error } = await client.auth.getSession();
        if (cancelled || isPasswordRecoverySessionActive()) return;
        const authUserId = data?.session?.user?.id;
        if (error || !authUserId || (user.id && authUserId !== user.id)) {
          if (cancelled) return;
          resetOnlineStorage();
          localStorage.removeItem('jasper_cashier_user');
          setUser(null);
          setRedirectMessage('Your secure session ended. Please sign in again to restore your business workspace.');
          window.history.replaceState({}, '', '/login');
          setCurrentPath('/login');
          return;
        }
        if (!cancelled) setAuthenticatedSessionReady(true);
      } catch {
        // A temporary network problem is not proof that the session expired.
        // Keep the authenticated shell gated while the branch/workspace retry
        // path reconnects instead of opening an empty tenant.
        if (!cancelled) setAuthenticatedSessionReady(true);
      }
    };

    void validateCachedSession();
    return () => {
      cancelled = true;
    };
  }, [user?.id, isRecoveringPassword]);

  useEffect(() => {
    if (user?.activeTenant) {
      fetchLogoUrl(user.activeTenant);
    }
  }, [user, fetchLogoUrl]);

  // A cached user is available synchronously on reload, while onlineStorage is
  // in-memory and still empty. Keep the workspace unmounted until that tenant's
  // data has been restored so dashboard components never read a half-ready store.
  useEffect(() => {
    const storageTenantId = user?.activeTenant || user?.tenantId;

    if (isRecoveringPassword || !user || !storageTenantId || storageTenantId === 'platform-control') {
      setWorkspaceStorageReady(true);
      return;
    }

    let cancelled = false;
    setWorkspaceStorageReady(false);

    // These authoritative sources do not depend on legacy application_state.
    // Resolve branch permissions first. Dashboard owns the core/ledger load;
    // do not start a second full workspace read while the route is mounting.
    void preloadBranchWorkspace(storageTenantId).catch(() => undefined);

    configureOnlineStorage(storageTenantId)
      .catch(error => {
        // configureOnlineStorage has its own local fallback. This catch keeps a
        // transient cloud failure from turning a page reload into Error 500.
        console.warn('Workspace storage hydration fell back to local data', error);
      })
      .finally(() => {
        if (!cancelled) setWorkspaceStorageReady(true);
      });

    return () => {
      cancelled = true;
    };
  }, [user?.id, user?.activeTenant, user?.tenantId, isRecoveringPassword]);

  useEffect(() => {
    let cancelled = false;
    const resolveCurrentHost = async () => {
      try {
        // ?portal= is a developer-only override (see the tenant resolver in server.ts) for
        // simulating auth/admin/affiliate/partner subdomains on localhost or a
        // Vercel preview URL, where real wildcard subdomains aren't reachable.
        const portalOverride = new URLSearchParams(window.location.search).get('portal') || '';
        const host = window.location.hostname.toLowerCase();
        // The production root/app hosts and installed native app have fixed
        // routing modes. No tenant lookup is needed to classify them; all
        // authentication and branch permission checks still run normally.
        if (!portalOverride && (host === 'app.orvix.africa' || host === 'orvix.africa' || host === 'www.orvix.africa')) {
          if (!cancelled) setTenantDomainContext({kind: (host === 'orvix.africa' || host === 'www.orvix.africa') ? 'landing' : 'app',host,baseDomain:'orvix.africa'});
          return;
        }
        const resolveUrl = `/api/tenant/resolve?host=${encodeURIComponent(window.location.host)}${portalOverride ? `&portal=${encodeURIComponent(portalOverride)}` : ''}`;
        const cacheKey = `orvix_tenant_resolve:${resolveUrl}`;
        const cached = sessionStorage.getItem(cacheKey);
        if (cached) {
          const parsed = JSON.parse(cached);
          if (Date.now() - Number(parsed?.cachedAt || 0) < 60_000) {
            setTenantDomainContext(parsed.value);
            return;
          }
        }
        const controller = new AbortController();
        let deadline: ReturnType<typeof setTimeout>;
        const timeout = new Promise<never>((_, reject) => { deadline = setTimeout(() => { controller.abort(); reject(new Error('Domain resolver timed out')); }, 12000); });
        const payload = await Promise.race([
          fetch(resolveUrl, { cache: 'default', signal: controller.signal }).then(response => {
            if (!response.ok) throw new Error('Domain resolver unavailable');
            return response.json();
          }), timeout,
        ]).finally(() => clearTimeout(deadline));
        if (cancelled) return;
        const nextContext: TenantDomainContext = {
          kind: payload?.kind || 'app',
          host: payload?.host,
          baseDomain: payload?.baseDomain,
          subdomain: payload?.subdomain,
          tenant: payload?.tenant || null,
          message: payload?.message || payload?.warning || undefined
        };
        sessionStorage.setItem(cacheKey, JSON.stringify({ cachedAt: Date.now(), value: nextContext }));
        setTenantDomainContext(nextContext);
      } catch (error) {
        if (!cancelled) {
          const host = window.location.hostname.toLowerCase();
          setTenantDomainContext({ kind: host.endsWith('.orvix.africa') ? 'error' : 'app', host, message: 'Domain resolver unavailable.' });
        }
      }
    };
    resolveCurrentHost();
    return () => { cancelled = true; };
  }, []);

  // Handle browser back and forward button operations
  useEffect(() => {
    const handlePopState = () => {
      setCurrentPath(normalizePath(window.location.pathname || '/'));
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const commitNavigation = (path: string) => {
    setRedirectMessage('');
    window.history.pushState({}, '', path);
    setCurrentPath(normalizePath(path));
  };

  // Public landing → login/signup always gets the complete Orvix reveal.
  const navigateTo = (path: string) => {
    const nextPath = normalizePath(path);
    const isPublicLanding = currentPath === '/' || currentPath === '/home';
    const isAuthDestination = nextPath === '/login' || nextPath === '/signup';
    if (!user && isPublicLanding && isAuthDestination) {
      setSplashRequest({
        mode: 'generic',
        showTagline: true,
        pendingPath: path,
      });
      return;
    }
    commitNavigation(path);
  };

  const getSessionUserKey = (sessionUser: User) => sessionUser.id || sessionUser.phone || sessionUser.email || sessionUser.name;

  const getSessionTenantId = (sessionUser: User) => sessionUser.tenantId || sessionUser.activeTenant || 'default';

  const getAuthenticatedRoute = (sessionUser: User) => {
    if (sessionUser.role === 'SuperAdmin' || sessionUser.isSaaSStaff) return '/dashboard';
    if (sessionUser.role === 'Partner' || sessionUser.portal_role === 'partner') return '/partner';
    if (sessionUser.role === 'Affiliate' || sessionUser.portal_role === 'affiliate') return '/affiliate';
    if (window.location.pathname === '/login' && new URLSearchParams(window.location.search).get('return') === 'account-deletion') return '/account-deletion';
    if (sessionUser.isProAccount) return '/pro';
    return '/dashboard';
  };

  const getDeviceLabel = () => {
    const width = window.innerWidth;
    if (width < 768) return 'Mobile';
    if (width < 1024) return 'Tablet';
    return 'Desktop';
  };

  const recordStaffLogin = async (sessionUser: User) => {
    const tenantId = getSessionTenantId(sessionUser);
    const userKey = getSessionUserKey(sessionUser);
    const sessionsKey = `jasper_staff_sessions_${tenantId}`;
    const sessionId = `session-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    staffSessionIdRef.current = sessionId;

    try {
      const savedSessions = await pullFromCloud(tenantId, sessionsKey);
      const existingSessions = Array.isArray(savedSessions) ? savedSessions : [];
      const cleanedSessions = existingSessions.map((session: any) => {
        const sameUser = session.staffId === sessionUser.id || session.userId === userKey;
        if (!sameUser || session.logoutAt) return session;
        const logoutAt = new Date().toISOString();
        return {
          ...session,
          logoutAt,
          durationMs: Math.max(0, new Date(logoutAt).getTime() - new Date(session.loginAt).getTime()),
          status: 'offline'
        };
      });

      const nextSession = {
        id: sessionId,
        userId: userKey,
        staffId: sessionUser.id,
        staffName: sessionUser.name,
        phone: sessionUser.phone,
        email: sessionUser.email,
        role: sessionUser.role,
        tenantId,
        loginAt: new Date().toISOString(),
        logoutAt: null,
        durationMs: 0,
        status: 'online',
        device: getDeviceLabel()
      };

      await pushToCloud(tenantId, sessionsKey, [nextSession, ...cleanedSessions].slice(0, 500));
      const statusKey = `jasper_staff_statuses_${tenantId}`;
      const savedStatuses = await pullFromCloud(tenantId, statusKey);
      const statusMap = savedStatuses && typeof savedStatuses === 'object' ? savedStatuses : {};
      statusMap[sessionUser.id] = true;
      await pushToCloud(tenantId, statusKey, statusMap);
    } catch (error) {
      console.warn('Failed to record staff login session', error);
    }
  };

  const recordStaffLogout = async (sessionUser: User | null) => {
    if (!sessionUser) return;
    const tenantId = getSessionTenantId(sessionUser);
    const userKey = getSessionUserKey(sessionUser);
    const sessionsKey = `jasper_staff_sessions_${tenantId}`;

    try {
      const activeSessionId = staffSessionIdRef.current;
      const logoutAt = new Date().toISOString();
      const savedSessions = await pullFromCloud(tenantId, sessionsKey);
      const sessions = Array.isArray(savedSessions) ? savedSessions : [];
      const updatedSessions = sessions.map((session: any) => {
        const sameSession = activeSessionId ? session.id === activeSessionId : session.userId === userKey && !session.logoutAt;
        if (!sameSession) return session;
        return {
          ...session,
          logoutAt,
          durationMs: Math.max(0, new Date(logoutAt).getTime() - new Date(session.loginAt).getTime()),
          status: 'offline'
        };
      });
      await pushToCloud(tenantId, sessionsKey, updatedSessions);
      staffSessionIdRef.current = null;

      const statusKey = `jasper_staff_statuses_${tenantId}`;
      const savedStatuses = await pullFromCloud(tenantId, statusKey);
      const statusMap = savedStatuses && typeof savedStatuses === 'object' ? savedStatuses : {};
      statusMap[sessionUser.id] = false;
      await pushToCloud(tenantId, statusKey, statusMap);
    } catch (error) {
      console.warn('Failed to record staff logout session', error);
    }
  };

  // A cached Pro routing flag is never trusted as authorization. Verify the
  // authenticated member's private entitlement on each /pro visit/refresh.
  const [proPortalAccess, setProPortalAccess] = useState<{
    userId: string; registered: boolean; enabled: boolean;
  } | null>(null);
  useEffect(() => {
    if (currentPath !== '/pro' || !user?.id) { setProPortalAccess(null); return; }
    let disposed = false;
    setProPortalAccess(null);
    void (async () => {
      try {
        const client = await getSecureDataBridgeClient();
        const { data, error } = await client.auth.getSession();
        if (error || !data.session?.access_token) throw new Error('Session unavailable');
        const response = await fetch('/api/orvix-pro/entitlement', {
          method: 'GET', cache: 'no-store',
          headers: { Authorization: `Bearer ${data.session.access_token}`, Accept: 'application/json' },
        });
        const payload = await response.json().catch(() => ({}));
        if (!disposed) setProPortalAccess({
          userId: user.id,
          registered: response.ok && payload?.package === 'orvix_pro' && payload?.registered === true,
          enabled: response.ok && payload?.enabled === true,
        });
      } catch {
        if (!disposed) setProPortalAccess({ userId: user.id, registered: false, enabled: false });
      }
    })();
    return () => { disposed = true; };
  }, [currentPath, user?.id]);

  // Perform route protection redirects check
  useEffect(() => {
    if (isPasswordRecoverySessionActive()) return;
    // A cached profile from a previous normal login can still be sitting in
    // this browser's localStorage when a password-recovery link is opened.
    // That makes `user` truthy on the very first render, regardless of the
    // recovery link -- redirecting away from /login here would bounce the
    // user to the dashboard before they ever see the "set a new password"
    // screen, the same bug restoreCloudSession was fixed for, just reached
    // through the cached-user path instead of a freshly-restored session.
    // hasPendingSupabaseAuthCallback() covers the brief window on first
    // load before the PASSWORD_RECOVERY event itself has had time to fire.
    if ((currentPath === '/login' || currentPath.startsWith('/login/')) && user && !hasPendingSupabaseAuthCallback()) {
      const targetPath = getAuthenticatedRoute(user);
      window.history.replaceState({}, '', targetPath);
      setCurrentPath(targetPath);
      return;
    }

    if (tenantDomainContext.kind === 'tenant' && user) {
      const userTenantId = user.tenantId || user.activeTenant;
      const isPlatformAdmin = user.role === 'SuperAdmin' || user.isSaaSStaff;
      if (!isPlatformAdmin && userTenantId !== tenantDomainContext.tenant?.id) {
        recordStaffLogout(user);
        setUser(null);
        localStorage.removeItem('jasper_cashier_user');
        setRedirectMessage(`Please log in with an account for ${tenantDomainContext.tenant?.name || 'this business'}.`);
        window.history.replaceState({}, '', '/login');
        setCurrentPath('/login');
        return;
      }
    }
    if (tenantDomainContext.kind === 'admin' && user) {
      const isPlatformAdmin = user.role === 'SuperAdmin' || user.isSaaSStaff;
      if (!isPlatformAdmin) {
        recordStaffLogout(user);
        setUser(null);
        localStorage.removeItem('jasper_cashier_user');
        setRedirectMessage('This login is for Orvix platform administrators only. Please use your business login instead.');
        window.history.replaceState({}, '', '/login');
        setCurrentPath('/login');
        return;
      }
    }
    if (isDashboardRoute(currentPath) && !user) {
      setRedirectMessage('Please log in to continue.');
      window.history.replaceState({}, '', '/login');
      setCurrentPath('/login');
      return;
    }
    // Redirect affiliate/partner away from dashboard to their own portal
    if (isDashboardRoute(currentPath) && user) {
      if (user.role === 'Partner' || user.portal_role === 'partner') {
        setCurrentPath('/partner');
        return;
      }
      if (user.role === 'Affiliate' || user.portal_role === 'affiliate') {
        setCurrentPath('/affiliate');
        return;
      }
    }
  }, [currentPath, user, tenantDomainContext, isRecoveringPassword]);

  useEffect(() => {
    if (user || isRecoveringPassword || logoutInProgressRef.current || tenantDomainContext.kind === 'loading') return;
    let cancelled = false;

    const restoreCloudSession = async () => {
      try {
        const client: any = await getSecureDataBridgeClient();
        if (isPlaceholderSecureDataBridgeClient(client)) return;

        const { data: sessionData } = await client.auth.getSession();
        const authUser = sessionData?.session?.user;
        if (!authUser?.id) return;

        // A password-recovery link also establishes a real session, but it
        // must land the user on the "set a new password" screen, not here --
        // auto-signing them into the dashboard would skip that screen
        // entirely and leave their password never actually changed.
        if (cancelled || isPasswordRecoverySessionActive()) return;

        const { data: userProfile, error: profileError } = await client
          .from('users')
          .select('id,email,name,role,role_key,account_type,tenant_id,active_tenant,phone,is_active,is_saas_staff,role_permissions,profile_image_url')
          .eq('id', authUser.id)
          .maybeSingle();

        if (cancelled || isPasswordRecoverySessionActive() || profileError || !userProfile || userProfile.is_active === false) return;

        const isPlatformAdmin = userProfile?.account_type === 'super_admin' ||
          ['superadmin', 'super_admin'].includes(String(userProfile?.role_key || userProfile?.role || '').toLowerCase());
        const isBusinessStaff = userProfile?.account_type === 'business_staff';
        const staffRoleKey = String(userProfile?.role_key || '').trim();
        const effectiveRole = isBusinessStaff && staffRoleKey
          ? staffRoleKey.replace(/(^|[\s_-])([a-z])/g, (_match: string, prefix: string, letter: string) => `${prefix}${letter.toUpperCase()}`)
          : userProfile.role || 'Admin';
        const profileRolePermissions = resolveProfileRolePermissions(userProfile.role_permissions);
        const profileTenantId = userProfile?.tenant_id || userProfile?.active_tenant;
        if (!profileTenantId && !isPlatformAdmin) return;

        const restoredUser: User = {
          id: userProfile.id,
          email: userProfile.email || authUser.email || '',
          name: userProfile.name || authUser.user_metadata?.full_name || authUser.email?.split('@')[0] || 'User',
          role: (isPlatformAdmin ? 'SuperAdmin' : effectiveRole) as User['role'],
          tenantId: userProfile.tenant_id || 'platform-control',
          activeTenant: userProfile.active_tenant || userProfile.tenant_id || 'platform-control',
          phone: userProfile.phone || authUser.user_metadata?.phone || undefined,
          isSaaSStaff: userProfile.is_saas_staff || false,
          saasPermissions: userProfile.role_permissions || undefined,
          rolePermissions: profileRolePermissions,
          profileImage: userProfile.profile_image_url || undefined
        };

        // Session tracking and workspace hydration are non-blocking concerns.
        // The workspace effect below owns hydration once the authenticated user
        // is committed, avoiding a duplicate request waterfall during login.
        void startCloudSession(sessionData.session.access_token);
        setUser(restoredUser);
        persistSignedInUser(restoredUser);

        if (currentPath === '/login' || currentPath.startsWith('/login/')) {
          const targetPath = getAuthenticatedRoute(restoredUser);
          window.history.replaceState({}, '', targetPath);
          setCurrentPath(targetPath);
        }
      } catch (error) {
        console.warn('Cloud session restore skipped', error);
      }
    };

    restoreCloudSession();
    return () => { cancelled = true; };
  }, [currentPath, tenantDomainContext.kind, user, isRecoveringPassword]);

  // Supabase auth already succeeded by the time handleLoginSuccess runs its
  // portal checks below, so a rejected login (wrong portal for the account
  // type) must actively close that session -- otherwise the browser is left
  // signed in at the auth layer even though the app refused to route the
  // user anywhere.
  const signOutRejectedLogin = async () => {
    try {
      const client: any = await getSecureDataBridgeClient();
      if (!isPlaceholderSecureDataBridgeClient(client)) {
        await client.auth.signOut({ scope: 'local' });
      }
    } catch (error) {
      console.warn('Rejected login session could not be closed', error);
    }
  };

  const handleLoginSuccess = (authenticatedUser: User) => {
    logoutInProgressRef.current = false;
    const domainTenantId = tenantDomainContext.kind === 'tenant' ? tenantDomainContext.tenant?.id : null;
    const userTenantId = authenticatedUser.tenantId || authenticatedUser.activeTenant;
    const isPlatformAdmin = authenticatedUser.role === 'SuperAdmin' || authenticatedUser.isSaaSStaff;
    if (domainTenantId && !isPlatformAdmin && userTenantId !== domainTenantId) {
      setRedirectMessage(`This account does not belong to ${tenantDomainContext.tenant?.name || 'this business'}. Please use the correct business login.`);
      return;
    }
    if (tenantDomainContext.kind === 'admin' && !isPlatformAdmin) {
      setRedirectMessage('This login is for Orvix platform administrators only. Please use your business login instead.');
      void signOutRejectedLogin();
      return;
    }
    if (isPlatformAdmin && tenantDomainContext.kind !== 'admin' && currentPath !== '/admin') {
      setRedirectMessage('Super Admin must sign in through the dedicated /admin portal.');
      void signOutRejectedLogin();
      return;
    }
    const storageTenantId = authenticatedUser.activeTenant || authenticatedUser.tenantId;
    // Branding is cosmetic. Refresh it in the background while the existing
    // workspace effect hydrates tenant data; neither request may hold the user
    // on the login page after authentication has succeeded.
    if (storageTenantId && storageTenantId !== 'platform-control') {
      void fetchLogoUrl(storageTenantId);
    }
    void recordStaffLogin(authenticatedUser);
    setUser(authenticatedUser);
    persistSignedInUser(authenticatedUser);
    splashShownRef.current = true;
    setSplashRequest({
      mode: 'tenant',
      // Tenant's own logo when set; otherwise fall back to the actual Orvix
      // logo image (same asset used on the login screen) rather than no
      // image at all, so the workspace-entry reveal always shows a real
      // logo — tenant's if present, Orvix's if not.
      logoSrc: getLogoUrl(isDark) || '/jb-logo.png',
      showTagline: false,
    });
    // Route immediately underneath the two-second tenant-branded reveal.
    commitNavigation(getAuthenticatedRoute(authenticatedUser));
  };

  useEffect(() => {
    if (!user) return;
    // Purely a liveness signal for session tracking (staff session lists,
    // admin "who's online") — nothing reads this to gate access (login is
    // always allowed, no device limit), so widening the interval and
    // skipping backgrounded tabs is invisible to the user: no UI depends on
    // sub-minute freshness here, and a tab that regains focus/visibility
    // still touches immediately via the listeners below.
    const touch = () => { void touchCloudSession(); };
    const touchWhenVisible = () => { if (document.visibilityState === 'visible') touch(); };
    touch();
    const heartbeat = window.setInterval(touchWhenVisible, 3 * 60 * 1000);
    window.addEventListener('focus', touch);
    document.addEventListener('visibilitychange', touchWhenVisible);
    return () => {
      window.clearInterval(heartbeat);
      window.removeEventListener('focus', touch);
      document.removeEventListener('visibilitychange', touchWhenVisible);
    };
  }, [user?.id]);

  const handleLogoutSuccess = async () => {
    logoutInProgressRef.current = true;
    recordStaffLogout(user);
    try {
      await endCloudSession();
    } catch (error) {
      // Local logout must still complete if the session-tracking RPC is offline.
      console.warn('Cloud session could not be closed during logout', error);
    }

    try {
      const client: any = await getSecureDataBridgeClient();
      if (!isPlaceholderSecureDataBridgeClient(client)) {
        // Remove this browser's persisted Supabase token. Leaving it behind makes
        // the session-restoration effect sign the user straight back in and can
        // prevent the next password login from starting with a clean auth state.
        const { error }: any = await Promise.race([
          client.auth.signOut({ scope: 'local' }),
          new Promise((_, reject) => window.setTimeout(() => reject(new Error('Browser logout timed out.')), 5000))
        ]);
        if (error) throw error;
      }
    } catch (error) {
      console.warn('Browser auth session could not be closed during logout', error);
    } finally {
      setUser(null);
      localStorage.removeItem('jasper_cashier_user');
      resetOnlineStorage();
      splashShownRef.current = false;
      navigateTo('/');
    }
  };

  // Pro is private; a browser may already hold an unrelated tenant/admin
  // session. Offer a safe account switch instead of trapping them on 403.
  const handleSwitchToProAccount = async () => {
    logoutInProgressRef.current = true;
    try {
      try { await endCloudSession(); } catch { /* Existing session may already have expired. */ }
      const client: any = await getSecureDataBridgeClient();
      if (!isPlaceholderSecureDataBridgeClient(client)) {
        const { error }: any = await Promise.race([
          client.auth.signOut({ scope: 'local' }),
          new Promise((_, reject) => window.setTimeout(() => reject(new Error('Sign out timed out')), 5000)),
        ]);
        if (error) throw error;
      }
      setUser(null);
      setProPortalAccess(null);
      localStorage.removeItem('jasper_cashier_user');
      resetOnlineStorage();
      splashShownRef.current = false;
      setRedirectMessage('');
      commitNavigation('/pro');
    } catch (error) {
      console.warn('Could not switch the signed-in account for Pro', error);
      setRedirectMessage('Please sign out of the current account before entering Orvix Pro.');
    } finally {
      logoutInProgressRef.current = false;
    }
  };

  const publicLandingLoading = currentPath === '/' && !isRecoveringPassword
    && !hasPendingSupabaseAuthCallback()
    && ['orvix.africa', 'www.orvix.africa', JASPER_PUBLIC_LANDING_HOST].includes(window.location.hostname);
  const staticWorkspaceLoader = () => publicLandingLoading
    ? <div role="status" aria-label="Loading Orvix website" className="min-h-[100dvh]" style={{ background: 'linear-gradient(180deg,#005a3b 0%,#008751 48%,#fafafa 98%)' }} />
    : <div role="status" aria-label="Loading Orvix" className="flex min-h-[100dvh] items-center justify-center bg-white"><img src="/icon-512.png" alt="" className="h-[76px] w-[76px] object-contain" /></div>;

  // Dynamic Component switcher based on pathname
  const renderRoute = () => {
    if (currentPath === '/account-deletion' && !isRecoveringPassword) return <AccountDeletionPage onNavigate={navigateTo} />;
    if (tenantDomainContext.kind === 'loading') {
      return staticWorkspaceLoader();
    }

    if (isRecoveringPassword) {
      return (
        <LoginPage
          proMode={currentPath === '/pro'}
          onLogin={handleLoginSuccess}
          onNavigate={navigateTo}
          isDark={isDark}
          onToggleTheme={toggleTheme}
          resolvedTenant={tenantDomainContext.kind === 'tenant' ? tenantDomainContext.tenant || undefined : undefined}
          domainMode={tenantDomainContext.kind === 'tenant' ? 'tenant' : 'app'}
          landingUrl={publicLandingUrl}
        />
      );
    }

    const rendersAuthenticatedWorkspace = Boolean(user) && (
      isDashboardRoute(currentPath) ||
      currentPath === '/pro' ||
      (currentPath === '/' && tenantDomainContext.kind === 'tenant')
    );

    if (rendersAuthenticatedWorkspace && (!authenticatedSessionReady || !workspaceStorageReady)) {
      return <div className="min-h-[100dvh] bg-white dark:bg-slate-950" aria-hidden="true" />;
    }

    if (tenantDomainContext.kind === 'tenant-not-found' || tenantDomainContext.kind === 'tenant-inactive' || tenantDomainContext.kind === 'error') {
      const status: SystemErrorStatus = tenantDomainContext.kind === 'tenant-inactive'
        ? 403
        : tenantDomainContext.kind === 'error' ? 500 : 404;
      return <SystemErrorPage status={status} onRetry={() => window.location.reload()} />;
    }

    if (currentPath === '/pro') {
      if (!user) {
        return <LoginPage proMode onLogin={handleLoginSuccess} onNavigate={navigateTo}
          redirectMessage={redirectMessage} isDark={isDark} onToggleTheme={toggleTheme}
          domainMode="app" landingUrl={publicLandingUrl} />;
      }
      if (proPortalAccess?.userId !== user.id) {
        return <div className="min-h-[100dvh] bg-white dark:bg-slate-950" aria-busy="true" />;
      }
      if (!proPortalAccess.registered) {
        return (
          <main className="flex min-h-[100dvh] items-start justify-center bg-slate-50 px-4 py-12 text-slate-900 dark:bg-slate-950 dark:text-white">
            <section className="w-full max-w-md space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900 sm:p-6">
              <p className="text-xs font-bold uppercase tracking-wide text-emerald-600">Orvix Pro — Private Login</p>
              <h1 className="text-xl font-bold">Switch to your Pro account</h1>
              <p className="text-sm text-slate-600 dark:text-slate-300">
                The current session could not be verified for Orvix Pro.
                Sign in again with your Pro Demo email and password. Your other business data will remain unchanged.
              </p>
              <p className="break-words text-xs text-slate-500 dark:text-slate-400">Current account: {user.email || 'Unknown'}</p>
              {redirectMessage && <p role="alert" className="text-sm text-rose-600">{redirectMessage}</p>}
              <button type="button" onClick={() => void handleSwitchToProAccount()}
                className="min-h-11 w-full rounded-xl bg-emerald-600 px-4 py-2 text-sm font-bold text-white hover:bg-emerald-500">
                Sign in with another Pro account
              </button>
              <button type="button" onClick={() => navigateTo('/dashboard')}
                className="min-h-11 w-full rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 dark:border-slate-700 dark:text-slate-200">
                Back to current dashboard
              </button>
            </section>
          </main>
        );
      }
      if (!proPortalAccess.enabled) {
        return (
          <main className="flex min-h-[100dvh] items-start justify-center bg-slate-50 px-4 py-12 text-slate-900 dark:bg-slate-950 dark:text-white">
            <section className="w-full max-w-md space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900 sm:p-6">
              <p className="text-xs font-bold text-emerald-600">ORVIX PRO</p>
              <h1 className="text-xl font-bold">Account awaiting activation</h1>
              <p className="text-sm text-slate-600 dark:text-slate-300">Your Pro membership is registered. Contact the Orvix team for individual subscription terms and verified activation.</p>
              <p className="rounded-xl bg-slate-50 p-3 text-xs text-slate-700 dark:bg-slate-800 dark:text-slate-300">No standard Pro price, automatic charge or self-service checkout is available.</p>
              <button type="button" onClick={() => navigateTo('/login')} className="min-h-11 text-sm font-semibold text-emerald-600 underline">Back to Orvix login</button>
            </section>
          </main>
        );
      }
      return <Dashboard user={user} onLogout={handleLogoutSuccess} onNavigate={navigateTo}
        isDark={isDark} onToggleTheme={toggleTheme} />;
    }

    if (currentPath === '/login' || currentPath.startsWith('/login/')) {
      return (
        <LoginPage
          onLogin={handleLoginSuccess}
          onNavigate={navigateTo}
          redirectMessage={redirectMessage}
          isDark={isDark}
          onToggleTheme={toggleTheme}
          resolvedTenant={tenantDomainContext.kind === 'tenant' ? tenantDomainContext.tenant || undefined : undefined}
          domainMode={tenantDomainContext.kind === 'tenant' ? 'tenant' : tenantDomainContext.kind === 'landing' ? 'root' : 'app'}
          landingUrl={publicLandingUrl}
        />
      );
    }

    if (currentPath === '/affiliate' || currentPath.startsWith('/affiliate/')) {
      return <AffiliatePortal onNavigate={navigateTo} forcedRole="affiliate" />;
    }
    if (currentPath === '/partner' || currentPath.startsWith('/partner/')) {
      return <AffiliatePortal onNavigate={navigateTo} forcedRole="partner" />;
    }

    if (isDashboardRoute(currentPath)) {
      if (user) {
        return (
          <Dashboard
            user={user}
            onLogout={handleLogoutSuccess}
            onNavigate={navigateTo}
            isDark={isDark}
            onToggleTheme={toggleTheme}
            initialTab={getDashboardTab(currentPath)}
          />
        );
      }

      return (
        <LoginPage
          onLogin={handleLoginSuccess}
          onNavigate={navigateTo}
          redirectMessage={redirectMessage || 'Please log in to continue.'}
          isDark={isDark}
          onToggleTheme={toggleTheme}
          resolvedTenant={tenantDomainContext.kind === 'tenant' ? tenantDomainContext.tenant || undefined : undefined}
          domainMode={tenantDomainContext.kind === 'tenant' ? 'tenant' : tenantDomainContext.kind === 'landing' ? 'root' : 'app'}
          landingUrl={publicLandingUrl}
        />
      );
    }

    switch (currentPath) {
      case '/':
        if (window.location.hostname === JASPER_PUBLIC_LANDING_HOST) {
          return <LandingPage isDark={isDark} onToggleTheme={toggleTheme} onNavigate={navigateTo} />;
        }
        if (tenantDomainContext.kind === 'tenant') {
          if (user) {
            return (
              <Dashboard
                user={user}
                onLogout={handleLogoutSuccess}
                onNavigate={navigateTo}
                isDark={isDark}
                onToggleTheme={toggleTheme}
                initialTab={getDashboardTab('/dashboard')}
              />
            );
          }
          return (
            <LoginPage
              onLogin={handleLoginSuccess}
              onNavigate={navigateTo}
              redirectMessage={redirectMessage}
              isDark={isDark}
              onToggleTheme={toggleTheme}
              resolvedTenant={tenantDomainContext.tenant || undefined}
              domainMode="tenant"
              landingUrl={publicLandingUrl}
            />
          );
        }
        if (tenantDomainContext.kind === 'admin') {
          return (
            <LoginPage
              onLogin={handleLoginSuccess}
              onNavigate={navigateTo}
              redirectMessage={redirectMessage}
              isDark={isDark}
              onToggleTheme={toggleTheme}
              isSaasAdminPortal={true}
              domainMode="app"
              landingUrl={publicLandingUrl}
            />
          );
        }
        if (tenantDomainContext.kind === 'affiliate') {
          return <AffiliatePortal onNavigate={navigateTo} forcedRole="affiliate" />;
        }
        if (tenantDomainContext.kind === 'partner') {
          return <AffiliatePortal onNavigate={navigateTo} forcedRole="partner" />;
        }
        if (tenantDomainContext.kind === 'app') {
          return <LandingPage isDark={isDark} onToggleTheme={toggleTheme} onNavigate={navigateTo} />;
        }
        if (tenantDomainContext.kind === 'auth') {
          return (
            <LoginPage
              onLogin={handleLoginSuccess}
              onNavigate={navigateTo}
              redirectMessage={redirectMessage}
              isDark={isDark}
              onToggleTheme={toggleTheme}
              domainMode="app"
              landingUrl={publicLandingUrl}
            />
          );
        }
        return <LandingPage isDark={isDark} onToggleTheme={toggleTheme} onNavigate={navigateTo} />;
      case '/tools':
        return <ToolsHub isDark={isDark} onToggleTheme={toggleTheme} onNavigate={navigateTo} />;
      case '/admin':
        return (
          <LoginPage 
            onLogin={handleLoginSuccess} 
            onNavigate={navigateTo} 
            redirectMessage={redirectMessage} 
            isDark={isDark}
            onToggleTheme={toggleTheme}
            isSaasAdminPortal={true}
            domainMode="app"
            landingUrl={publicLandingUrl}
          />
        );
      case '/401':
        return <SystemErrorPage status={401} onHome={() => navigateTo('/login')} />;
      case '/403':
        return <SystemErrorPage status={403} onHome={() => navigateTo('/')} />;
      case '/404':
        return <SystemErrorPage status={404} onHome={() => navigateTo('/')} />;
      case '/500':
        return <SystemErrorPage status={500} onRetry={() => window.location.reload()} />;
      default:
        return <SystemErrorPage status={404} onHome={() => navigateTo('/')} />;
    }
  };

  // Allow landing page to scroll — toggle class on <html> element per route
  useEffect(() => {
    const isDashboard = isDashboardRoute(currentPath);

    // These are full web pages that must scroll freely (not native-app locked)
    const isScrollablePage = currentPath === '/account-deletion' || currentPath === '/'
      || currentPath === '/login'
      || currentPath.startsWith('/affiliate')
      || currentPath.startsWith('/partner')
      || ['/401', '/403', '/404', '/500'].includes(currentPath)
      || !isDashboard;

    const html = document.documentElement;
    const root = document.getElementById('root');

    if (isDashboard) {
      // Dashboard — remove landing class, enforce native-app lock
      html.classList.remove('landing-page');
      html.style.overflow = 'hidden';
      html.style.height = '100%';
      document.body.style.position = 'fixed';
      document.body.style.overflow = 'hidden';
      document.body.style.width = '100%';
      document.body.style.height = '100%';
      if (root) {
        root.style.overflow = 'hidden';
        root.style.height = 'var(--app-height, 100dvh)';
        root.removeAttribute('data-page');
      }
    } else if (isScrollablePage) {
      // Affiliate / Partner portals + landing — always scrollable
      html.classList.add('landing-page');
      html.style.overflow = 'auto';
      html.style.height = '';
      document.body.style.position = '';
      document.body.style.overflow = 'auto';
      document.body.style.width = '';
      document.body.style.height = '';
      document.body.style.top = '';
      document.body.style.left = '';
      document.body.style.right = '';
      document.body.style.bottom = '';
      if (root) {
        root.style.overflow = 'auto';
        root.style.height = '';
        root.style.position = '';
        root.setAttribute('data-page', 'landing');
      }
      window.scrollTo(0, 0);
    }

    return () => {
      html.classList.remove('landing-page');
      // Inline styles are re-applied fresh on every route change by this
      // same effect, so no explicit reset is needed here.
    };
  }, [currentPath]);

  return (
    <div id="jasper-app-root" className="app-shell min-h-[100dvh] bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-100 font-sans antialiased selection:bg-emerald-100 selection:text-emerald-900 transition-colors duration-300">
      {splashRequest && (
        <JasperSplashScreen
          logoSrc={splashRequest.mode === 'tenant' ? splashRequest.logoSrc : undefined}
          duration={splashRequest.mode === 'tenant' ? 2000 : 1200}
          showTagline={splashRequest.showTagline}
          landingIcon={splashRequest.mode === 'generic' && !splashRequest.pendingPath && !user
            && (publicLandingLoading || (currentPath === '/' && !isRecoveringPassword
              && !hasPendingSupabaseAuthCallback()
              && /^jasper-business-suite-[a-z0-9-]+\.vercel\.app$/.test(window.location.hostname)))}
          onFinish={() => {
            const pendingPath = splashRequest.pendingPath;
            setSplashRequest(null);
            if (pendingPath) commitNavigation(pendingPath);
          }}
        />
      )}
      <Suspense fallback={staticWorkspaceLoader()}>
        {renderRoute()}
      </Suspense>
    </div>
  );
}

