import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  ActionIcon,
  Burger,
  Drawer,
  Menu,
  Tooltip,
  useComputedColorScheme,
  useMantineColorScheme,
} from '@mantine/core';
import {
  IconCheck,
  IconChevronLeft,
  IconChevronRight,
  IconCloudUpload,
  IconDeviceDesktop,
  IconLogout,
  IconMoon,
  IconSearch,
  IconSettings,
  IconSun,
  IconUserCircle,
  IconWifiOff,
  IconX,
} from '@tabler/icons-react';
import { useAuth } from '../auth/AuthContext';
import { statsApi } from '../api/endpoints';
import { findNavItem, NAV_GROUPS, type NavItem } from '../navigation';
import { initials } from '../lib/format';
import { notifyError } from '../lib/notify';
import { BrandLockup, BrandMark } from './BrandMark';

const COLLAPSE_KEY = 'kf:nav-collapsed';

function readCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSE_KEY) === '1';
  } catch {
    return false;
  }
}

function roleLabel(role: string | undefined): string {
  if (!role) return '管理员';
  if (role === 'owner' || role === 'admin') return '管理员';
  return role;
}

function isItemActive(item: NavItem, pathname: string): boolean {
  if (item.end) return pathname === item.to;
  if (pathname === item.to || pathname.startsWith(`${item.to}/`)) return true;
  return Boolean(item.matches?.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)));
}

interface SidebarContentProps {
  variant: 'desktop' | 'drawer';
  collapsed: boolean;
  onToggleCollapse?: () => void;
  onNavigate?: () => void;
  onCloseDrawer?: () => void;
  username: string;
  role: string;
  version: string;
  dueBadge: number;
}

function SidebarContent({
  variant,
  collapsed,
  onToggleCollapse,
  onNavigate,
  onCloseDrawer,
  username,
  role,
  version,
  dueBadge,
}: SidebarContentProps) {
  const location = useLocation();
  const isDrawer = variant === 'drawer';

  return (
    <div className={`kf-sidebar ${isDrawer ? 'kf-sidebar--drawer' : ''}`}>
      <div className="kf-sidebar-head">
        <Link
          to="/"
          className="kf-brand-link"
          aria-label="KnowFlow AI 首页"
          onClick={onNavigate}
          title={collapsed && !isDrawer ? 'KnowFlow AI' : undefined}
        >
          {collapsed && !isDrawer ? (
            <BrandMark size={38} />
          ) : (
            <BrandLockup markSize={38} />
          )}
        </Link>
        {isDrawer ? (
          <button type="button" className="kf-sidebar-close" onClick={onCloseDrawer} aria-label="关闭导航菜单">
            <IconX size={18} />
          </button>
        ) : (
          <button
            type="button"
            className="kf-sidebar-collapse"
            onClick={onToggleCollapse}
            aria-label={collapsed ? '展开侧边栏' : '收起侧边栏'}
            aria-pressed={collapsed}
            title={collapsed ? '展开侧边栏' : '收起侧边栏'}
          >
            {collapsed ? <IconChevronRight size={17} /> : <IconChevronLeft size={17} />}
          </button>
        )}
      </div>

      <nav className="kf-nav" aria-label="主导航">
        {NAV_GROUPS.map((group) => (
          <div key={group.label}>
            <div className="kf-nav-group-label">{group.label}</div>
            {group.items.map((item) => {
              const Icon = item.icon;
              const active = isItemActive(item, location.pathname);
              const badge = item.badgeKey === 'due' && dueBadge > 0 ? dueBadge : null;
              const link = (
                <Link
                  key={item.to}
                  to={item.to}
                  className="kf-nav-link"
                  aria-current={active ? 'page' : undefined}
                  title={badge ? `${item.label} · ${badge} 张待复习` : undefined}
                  aria-label={collapsed && !isDrawer ? item.label : undefined}
                  onClick={onNavigate}
                >
                  <Icon size={19} stroke={1.7} aria-hidden="true" />
                  <span className="kf-nav-link-label">{item.label}</span>
                  {badge ? <span className="kf-nav-link-badge" aria-hidden="true">{badge > 99 ? '99+' : badge}</span> : null}
                </Link>
              );
              if (collapsed && !isDrawer) {
                return (
                  <Tooltip key={item.to} label={item.label} position="right" withArrow>
                    {link}
                  </Tooltip>
                );
              }
              return link;
            })}
          </div>
        ))}
      </nav>

      <div className="kf-sidebar-tip" aria-hidden="true">
        <strong>本地优先</strong>
        资料、密钥与索引只保存在你的服务器；外部 AI 需显式授权。
      </div>

      <div className="kf-sidebar-foot">
        <Link
          to="/settings?tab=account"
          className="kf-sidebar-account"
          style={{ textDecoration: 'none' }}
          aria-label={`账户：${username}，前往账户设置`}
          onClick={onNavigate}
        >
          <span className="kf-avatar" aria-hidden="true">
            {initials(username)}
          </span>
          <span className="kf-sidebar-account-copy" style={{ minWidth: 0, flex: 1 }}>
            <span className="kf-sidebar-account-name" style={{ display: 'block' }}>
              {username}
            </span>
            <span className="kf-sidebar-account-role" style={{ display: 'block' }}>
              {roleLabel(role)} · 单用户空间
            </span>
          </span>
        </Link>
        <div className="kf-sidebar-version">KnowFlow AI{version ? ` v${version}` : ''} · 本地部署</div>
      </div>
    </div>
  );
}

/**
 * Responsive application shell:
 * - desktop (≥ 62em): fixed jade sidebar (collapsible to an icon rail) + header + content;
 * - tablet / mobile (< 62em): sidebar collapses into a focus-trapped navigation drawer.
 * Pages add their own detail panel/drawer (e.g. library three-column layout).
 */
export function AppShellLayout() {
  const location = useLocation();
  const navigate = useNavigate();
  const auth = useAuth();
  const { status: authStatus, user, logout } = auth;
  const { colorScheme, setColorScheme } = useMantineColorScheme();
  const computedScheme = useComputedColorScheme('light');

  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  const [loggingOut, setLoggingOut] = useState(false);
  const [isMac, setIsMac] = useState(false);
  const mainRef = useRef<HTMLElement>(null);

  const current = findNavItem(location.pathname);
  const isDeepDocument = location.pathname.startsWith('/documents/');
  const username = user?.username ?? '账户';
  const role = user?.role ?? 'owner';

  const { data: overview } = useQuery({
    queryKey: ['stats', 'overview'],
    queryFn: statsApi.overview,
    staleTime: 60_000,
    retry: 1,
  });
  const dueBadge = overview?.cards.dueToday ?? 0;

  useEffect(() => {
    setIsMac(/Mac|iPhone|iPad|iPod/.test(navigator.platform));
  }, []);

  useEffect(() => {
    const handleOnline = (): void => setOnline(true);
    const handleOffline = (): void => setOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Route changes: close the mobile drawer, reset scroll, move focus to main, update title.
  useEffect(() => {
    setMobileNavOpen(false);
    window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
    mainRef.current?.focus({ preventScroll: true });
    const label = location.pathname === '/' ? '知识库首页' : (current?.item.label ?? '页面未找到');
    document.title = isDeepDocument ? '资料详情 · KnowFlow AI' : `${label} · KnowFlow AI`;
  }, [location.pathname, current, isDeepDocument]);

  // Global search shortcut: Ctrl/Cmd + K.
  useEffect(() => {
    const handler = (event: KeyboardEvent): void => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        if (location.pathname === '/search') {
          document.getElementById('kf-search-input')?.focus();
        } else {
          navigate('/search');
        }
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [location.pathname, navigate]);

  const toggleCollapsed = useCallback(() => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(COLLAPSE_KEY, next ? '1' : '0');
      } catch {
        /* localStorage may be unavailable (private mode); collapse still works in-memory */
      }
      return next;
    });
  }, []);

  const closeMobileNav = useCallback(() => setMobileNavOpen(false), []);
  const handleNavigate = useCallback(() => setMobileNavOpen(false), []);

  const handleLogout = useCallback(async (): Promise<void> => {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await logout();
      navigate('/login', { replace: true });
    } catch (error) {
      notifyError(error, '退出登录失败');
    } finally {
      setLoggingOut(false);
    }
  }, [loggingOut, logout, navigate]);

  const ThemeIcon = computedScheme === 'dark' ? IconMoon : IconSun;

  return (
    <div className="kf-shell" data-nav-collapsed={collapsed ? 'true' : 'false'} data-testid="app-shell">
      <a className="kf-skip-link" href="#main-content">
        跳到主要内容
      </a>

      <SidebarContent
        variant="desktop"
        collapsed={collapsed}
        onToggleCollapse={toggleCollapsed}
        username={username}
        role={role}
        version={authStatus?.version ?? ''}
        dueBadge={dueBadge}
      />

      <div className="kf-shell-main">
        <header className="kf-header">
          <Burger
            className="kf-header-burger"
            opened={mobileNavOpen}
            onClick={() => setMobileNavOpen((open) => !open)}
            aria-label={mobileNavOpen ? '关闭导航菜单' : '打开导航菜单'}
            aria-expanded={mobileNavOpen}
            aria-controls="kf-mobile-nav"
            size="sm"
          />
          <div className="kf-header-title">
            <span className="kf-header-crumb">{current?.group ?? 'KnowFlow AI'}</span>
            <span className="kf-header-current">{isDeepDocument ? '资料详情' : (current?.item.label ?? '页面')}</span>
          </div>

          <button
            type="button"
            className="kf-header-search"
            onClick={() => navigate('/search')}
            aria-label="打开智能搜索"
          >
            <IconSearch size={16} aria-hidden="true" />
            <span className="kf-header-search-label">搜索资料、提问…</span>
            <span className="kf-kbd" aria-hidden="true">
              {isMac ? '⌘ K' : 'Ctrl K'}
            </span>
          </button>

          <div className="kf-header-actions">
            <Tooltip label="上传资料">
              <Link to="/library?upload=1" className="kf-header-button" aria-label="上传资料">
                <IconCloudUpload size={19} aria-hidden="true" />
                <span className="kf-header-upload-text">上传</span>
              </Link>
            </Tooltip>

            <Menu position="bottom-end" width={190} shadow="md" withinPortal>
              <Menu.Target>
                <ActionIcon
                  variant="subtle"
                  color="gray"
                  size="lg"
                  aria-label={`切换主题（当前：${computedScheme === 'dark' ? '深色' : '浅色'}）`}
                  title="切换主题"
                >
                  <ThemeIcon size={19} stroke={1.7} />
                </ActionIcon>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Label>外观主题</Menu.Label>
                <Menu.Item
                  leftSection={<IconSun size={16} />}
                  rightSection={colorScheme === 'light' ? <IconCheck size={15} /> : undefined}
                  onClick={() => setColorScheme('light')}
                >
                  浅色
                </Menu.Item>
                <Menu.Item
                  leftSection={<IconMoon size={16} />}
                  rightSection={colorScheme === 'dark' ? <IconCheck size={15} /> : undefined}
                  onClick={() => setColorScheme('dark')}
                >
                  深色
                </Menu.Item>
                <Menu.Item
                  leftSection={<IconDeviceDesktop size={16} />}
                  rightSection={colorScheme === 'auto' ? <IconCheck size={15} /> : undefined}
                  onClick={() => setColorScheme('auto')}
                >
                  跟随系统
                </Menu.Item>
              </Menu.Dropdown>
            </Menu>

            <Menu position="bottom-end" width={220} shadow="md" withinPortal>
              <Menu.Target>
                <button type="button" className="kf-header-avatar-btn" aria-label="账户菜单">
                  <span className="kf-avatar" aria-hidden="true">
                    {initials(username)}
                  </span>
                </button>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Label>
                  <span style={{ display: 'block', fontWeight: 700, color: 'var(--kf-ink)' }}>{username}</span>
                  <span>{roleLabel(role)} · 本地单用户</span>
                </Menu.Label>
                <Menu.Divider />
                <Menu.Item
                  leftSection={<IconUserCircle size={16} />}
                  onClick={() => navigate('/settings?tab=account')}
                >
                  账户与安全
                </Menu.Item>
                <Menu.Item leftSection={<IconSettings size={16} />} onClick={() => navigate('/settings')}>
                  系统设置
                </Menu.Item>
                <Menu.Divider />
                <Menu.Item
                  color="red"
                  leftSection={<IconLogout size={16} />}
                  onClick={() => void handleLogout()}
                  disabled={loggingOut}
                >
                  {loggingOut ? '正在退出…' : '退出登录'}
                </Menu.Item>
              </Menu.Dropdown>
            </Menu>
          </div>
        </header>

        {!online ? (
          <div className="kf-offline-banner" role="status">
            <IconWifiOff size={16} aria-hidden="true" />
            当前处于离线状态。已缓存的应用外壳仍可打开，但列表、搜索与 AI 功能需要重新联网后使用。
          </div>
        ) : null}

        <main id="main-content" ref={mainRef} tabIndex={-1} className="kf-main">
          <Outlet />
        </main>
      </div>

      <Drawer
        opened={mobileNavOpen}
        onClose={closeMobileNav}
        position="left"
        size={296}
        padding={0}
        withCloseButton={false}
        title="导航菜单"
        id="kf-mobile-nav"
        classNames={{ header: 'kf-sr-only', content: 'kf-nav-drawer-content', body: 'kf-nav-drawer-body' }}
      >
        <SidebarContent
          variant="drawer"
          collapsed={false}
          onNavigate={handleNavigate}
          onCloseDrawer={closeMobileNav}
          username={username}
          role={role}
          version={authStatus?.version ?? ''}
          dueBadge={dueBadge}
        />
      </Drawer>
    </div>
  );
}
