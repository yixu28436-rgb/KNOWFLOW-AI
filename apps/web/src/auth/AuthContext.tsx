import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { getErrorMessage, isApiError, setAuthHandlers, setCsrfToken } from '../api/client';
import { authApi, type LoginInput, type SetupInput } from '../api/endpoints';
import type { AuthStatus, User } from '../api/types';

export interface ChangePasswordInput {
  currentPassword: string;
  newPassword: string;
}

export interface AuthContextValue {
  status: AuthStatus | null;
  user: User | null;
  authenticated: boolean;
  setupRequired: boolean;
  initializing: boolean;
  bootstrapError: string | null;
  refresh: () => Promise<AuthStatus | null>;
  login: (input: LoginInput) => Promise<void>;
  setup: (input: SetupInput) => Promise<void>;
  logout: () => Promise<void>;
  changePassword: (input: ChangePasswordInput) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [initializing, setInitializing] = useState(true);
  const [bootstrapError, setBootstrapError] = useState<string | null>(null);

  const applyStatus = useCallback((next: AuthStatus) => {
    setCsrfToken(next.csrfToken);
    setStatus(next);
    setBootstrapError(null);
  }, []);

  const refresh = useCallback(async (): Promise<AuthStatus | null> => {
    try {
      const next = await authApi.status();
      applyStatus(next);
      return next;
    } catch (error) {
      setBootstrapError(getErrorMessage(error, '无法连接到 KnowFlow 服务'));
      return null;
    }
  }, [applyStatus]);

  // 401 handler: drop private caches and flip to signed-out so guards redirect to /login.
  const handleUnauthenticated = useCallback(() => {
    setCsrfToken(null);
    setStatus((prev) => (prev ? { ...prev, authenticated: false, user: null } : prev));
    queryClient.clear();
  }, [queryClient]);

  // CSRF refresh used by the API client on 403 CSRF_FAILED (one retry).
  const refreshCsrf = useCallback(async (): Promise<string | null> => {
    const next = await authApi.status();
    applyStatus(next);
    return next.csrfToken;
  }, [applyStatus]);

  useEffect(() => {
    setAuthHandlers({ onUnauthenticated: handleUnauthenticated, refreshCsrf });
    let cancelled = false;
    (async () => {
      try {
        const next = await authApi.status();
        if (cancelled) return;
        applyStatus(next);
      } catch (error) {
        if (cancelled) return;
        setBootstrapError(getErrorMessage(error, '无法加载登录状态'));
      } finally {
        if (!cancelled) setInitializing(false);
      }
    })();
    return () => {
      cancelled = true;
      setAuthHandlers({});
    };
  }, [applyStatus, handleUnauthenticated, refreshCsrf]);

  const login = useCallback(async (input: LoginInput): Promise<void> => {
    const payload = await authApi.login(input);
    // Login rotates the CSRF token: always use the token from the response body.
    setCsrfToken(payload.csrfToken);
    queryClient.clear();
    setStatus((prev) =>
      prev
        ? {
            ...prev,
            authenticated: true,
            user: payload.user,
            csrfToken: payload.csrfToken,
            setupRequired: false,
          }
        : {
            setupRequired: false,
            setupAllowed: true,
            setupTokenRequired: false,
            authenticated: true,
            user: payload.user,
            csrfToken: payload.csrfToken,
            version: '',
          },
    );
    setBootstrapError(null);
  }, [queryClient]);

  const setup = useCallback(async (input: SetupInput): Promise<void> => {
    const payload = await authApi.setup(input);
    setCsrfToken(payload.csrfToken);
    queryClient.clear();
    setStatus((prev) =>
      prev
        ? {
            ...prev,
            authenticated: true,
            user: payload.user,
            csrfToken: payload.csrfToken,
            setupRequired: false,
          }
        : {
            setupRequired: false,
            setupAllowed: true,
            setupTokenRequired: false,
            authenticated: true,
            user: payload.user,
            csrfToken: payload.csrfToken,
            version: '',
          },
    );
    setBootstrapError(null);
  }, [queryClient]);

  const logout = useCallback(async (): Promise<void> => {
    try {
      await authApi.logout();
    } catch (error) {
      // An expired session already counts as logged out; surface real failures.
      if (!(isApiError(error) && error.isUnauthenticated)) throw error;
    }
    queryClient.clear();
    setCsrfToken(null);
    setStatus((prev) => (prev ? { ...prev, authenticated: false, user: null } : prev));
    // Refresh CSRF/cookies from the public status endpoint after logout.
    try {
      const next = await authApi.status();
      applyStatus(next);
    } catch {
      /* status refresh is best-effort; the login screen will retry */
    }
  }, [applyStatus, queryClient]);

  const changePassword = useCallback(
    async (input: ChangePasswordInput): Promise<void> => {
      const result = await authApi.changePassword(input);
      // change-password rotates the CSRF token; keep the in-memory copy in sync.
      if (result.csrfToken) {
        setCsrfToken(result.csrfToken);
        setStatus((prev) => (prev ? { ...prev, csrfToken: result.csrfToken } : prev));
      }
    },
    [],
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      user: status?.user ?? null,
      authenticated: Boolean(status?.authenticated),
      setupRequired: Boolean(status?.setupRequired),
      initializing,
      bootstrapError,
      refresh,
      login,
      setup,
      logout,
      changePassword,
    }),
    [status, initializing, bootstrapError, refresh, login, setup, logout, changePassword],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within AuthProvider');
  return context;
}
