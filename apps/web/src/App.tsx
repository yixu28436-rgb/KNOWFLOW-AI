import { useState } from 'react';
import {
  BrowserRouter,
  Navigate,
  Route,
  Routes,
  useLocation,
} from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Alert, Button, MantineProvider } from '@mantine/core';
import { Notifications } from '@mantine/notifications';
import { IconAlertTriangle, IconArrowRight, IconRefresh } from '@tabler/icons-react';
import { AuthProvider, useAuth } from './auth/AuthContext';
import { AuthScreen, sanitizeFromPath } from './auth/AuthScreen';
import { AppShellLayout } from './components/AppShellLayout';
import { BrandMark } from './components/BrandMark';
import { getErrorMessage, isApiError } from './api/client';
import { theme } from './theme';
import { HomePage } from './pages/HomePage';
import { LibraryPage } from './pages/LibraryPage';
import { CollectionsPage } from './pages/CollectionsPage';
import { TagsPage } from './pages/TagsPage';
import { SearchPage } from './pages/SearchPage';
import { AssistantPage } from './pages/AssistantPage';
import { GraphPage } from './pages/GraphPage';
import { ReviewPage } from './pages/ReviewPage';
import { StatsPage } from './pages/StatsPage';
import { SettingsPage } from './pages/SettingsPage';
import { NotFoundPage } from './pages/NotFoundPage';

function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 15_000,
        refetchOnWindowFocus: false,
        retry: (failureCount, error) => {
          // Never retry client errors / auth failures; retry transient failures once.
          if (isApiError(error) && error.status >= 400 && error.status < 500) return false;
          return failureCount < 1;
        },
      },
      mutations: { retry: 0 },
    },
  });
}

const queryClient = createQueryClient();

/** Branded first-load splash shown while GET /api/auth/status is in flight. */
function BootSplash() {
  return (
    <div className="kf-boot" role="status" aria-live="polite">
      <div className="kf-boot-inner">
        <BrandMark size={64} title="KnowFlow AI" />
        <div className="kf-boot-name">KnowFlow AI</div>
        <div className="kf-boot-tag">个人知识中枢</div>
        <div className="kf-loading-dots" aria-hidden="true">
          <span />
          <span />
          <span />
        </div>
        <div className="kf-boot-text">正在连接你的知识库…</div>
      </div>
    </div>
  );
}

/** Fatal bootstrap error: the API is unreachable or returned something unusable. */
function BootstrapErrorScreen({ message, onRetry }: { message: string; onRetry: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  const handleRetry = async (): Promise<void> => {
    setBusy(true);
    try {
      await onRetry();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="kf-boot">
      <div className="kf-boot-inner kf-boot-error">
        <BrandMark size={56} title="KnowFlow AI" />
        <div className="kf-boot-name">KnowFlow AI</div>
        <Alert
          mt="md"
          color="red"
          variant="light"
          icon={<IconAlertTriangle size={18} />}
          title="无法连接到 KnowFlow 服务"
          role="alert"
        >
          <div>{message}</div>
          <div style={{ marginTop: 8 }}>
            请确认 API 服务已启动（默认 <code>127.0.0.1:8787</code>），并检查当前网络或反向代理配置。
          </div>
        </Alert>
        <Button mt="lg" leftSection={<IconRefresh size={16} />} loading={busy} onClick={() => void handleRetry()}>
          重新连接
        </Button>
      </div>
    </div>
  );
}

function LoginRoute() {
  const auth = useAuth();
  const location = useLocation();
  if (!auth.status) return <BootSplash />;
  if (auth.status.authenticated) {
    const state = location.state as { from?: unknown } | null;
    return <Navigate to={sanitizeFromPath(state?.from)} replace />;
  }
  if (auth.status.setupRequired) return <Navigate to="/setup" replace />;
  return <AuthScreen mode="login" />;
}

function SetupRoute() {
  const auth = useAuth();
  if (!auth.status) return <BootSplash />;
  if (auth.status.authenticated) return <Navigate to="/" replace />;
  if (!auth.status.setupRequired) return <Navigate to="/login" replace />;
  return <AuthScreen mode="setup" />;
}

/** All application routes require an authenticated session; otherwise redirect to /login. */
function ProtectedLayout() {
  const auth = useAuth();
  const location = useLocation();
  if (!auth.status) return <BootSplash />;
  if (!auth.status.authenticated) {
    if (auth.status.setupRequired) return <Navigate to="/setup" replace />;
    return (
      <Navigate
        to="/login"
        replace
        state={{ from: `${location.pathname}${location.search}` }}
      />
    );
  }
  return <AppShellLayout />;
}

function AuthGate() {
  const auth = useAuth();
  if (auth.initializing) return <BootSplash />;
  if (!auth.status) {
    return (
      <BootstrapErrorScreen
        message={auth.bootstrapError ?? getErrorMessage(new Error('无法连接到服务器'))}
        onRetry={() => auth.refresh()}
      />
    );
  }
  return (
    <Routes>
      <Route path="/login" element={<LoginRoute />} />
      <Route path="/setup" element={<SetupRoute />} />
      <Route element={<ProtectedLayout />}>
        <Route path="/" element={<HomePage />} />
        <Route path="/library" element={<LibraryPage />} />
        <Route path="/documents/:documentId" element={<LibraryPage />} />
        <Route path="/collections" element={<CollectionsPage />} />
        <Route path="/tags" element={<TagsPage />} />
        <Route path="/search" element={<SearchPage />} />
        <Route path="/assistant" element={<AssistantPage />} />
        <Route path="/graph" element={<GraphPage />} />
        <Route path="/review" element={<ReviewPage />} />
        <Route path="/stats" element={<StatsPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <MantineProvider theme={theme} defaultColorScheme="auto">
        <Notifications position="top-right" limit={4} autoClose={4500} zIndex={2000} />
        <BrowserRouter>
          <AuthProvider>
            <AuthGate />
          </AuthProvider>
        </BrowserRouter>
      </MantineProvider>
    </QueryClientProvider>
  );
}

export { queryClient };
