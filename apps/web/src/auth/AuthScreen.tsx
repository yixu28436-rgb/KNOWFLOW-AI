import { useMemo, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useForm } from '@mantine/form';
import {
  Alert,
  Anchor,
  Button,
  PasswordInput,
  TextInput,
  useComputedColorScheme,
} from '@mantine/core';
import {
  IconAlertCircle,
  IconArrowRight,
  IconCards,
  IconFileSearch,
  IconKey,
  IconLock,
  IconRefresh,
  IconShieldLock,
  IconTopologyStar3,
  IconUser,
} from '@tabler/icons-react';
import { BrandLockup } from '../components/BrandMark';
import { getErrorMessage, isApiError } from '../api/client';
import type { SetupInput } from '../api/endpoints';
import { useAuth } from './AuthContext';

type AuthMode = 'login' | 'setup';

interface LoginFormValues {
  username: string;
  password: string;
}

interface SetupFormValues {
  username: string;
  password: string;
  confirmPassword: string;
  setupToken: string;
}

const FEATURES = [
  {
    icon: IconShieldLock,
    title: '本地优先，默认不出网',
    desc: '原件保存在你的服务器。默认不向第三方发送任何内容；外部 AI 必须显式授权后才会调用。',
  },
  {
    icon: IconFileSearch,
    title: '每个结论都有出处',
    desc: '检索结果与 AI 回答附带来源定位，一键跳回 PDF 页码或原文片段，事实与推断分开呈现。',
  },
  {
    icon: IconTopologyStar3,
    title: '从资料到知识网络',
    desc: '自动抽取实体与关系，在可交互的知识图谱中整理概念，再生成可复习的卡片。',
  },
  {
    icon: IconCards,
    title: '间隔复习，长期记住',
    desc: '基于 SM-2 的复习计划与卡片库，让读过的内容真正留下来，而不只是收藏。',
  },
] as const;

/** Accept only same-origin absolute paths as post-login destinations. */
export function sanitizeFromPath(raw: unknown): string {
  if (typeof raw !== 'string') return '/';
  if (!raw.startsWith('/') || raw.startsWith('//')) return '/';
  if (raw.startsWith('/login') || raw.startsWith('/setup')) return '/';
  return raw;
}

function loginErrorMessage(error: unknown): string {
  if (isApiError(error)) {
    if (error.status === 429 || error.code === 'RATE_LIMITED') {
      return error.message && error.code !== 'HTTP_429'
        ? error.message
        : '登录尝试过于频繁，请稍等片刻后再试。';
    }
    if (error.status === 401) {
      if (error.code !== 'HTTP_401' && error.code !== 'UNAUTHENTICATED' && error.message) return error.message;
      return '用户名或密码不正确，请重试。';
    }
    if (error.isNetworkError) return error.message;
    return error.message || '登录失败，请稍后重试。';
  }
  return getErrorMessage(error, '登录失败，请稍后重试。');
}

function setupErrorMessage(error: unknown): string {
  if (isApiError(error)) {
    if (error.status === 403 || error.code === 'FORBIDDEN') {
      return error.message && !/权限/.test(error.message) ? error.message : '初始化令牌不正确，或当前地址不允许初始化。';
    }
    if (error.status === 429 || error.code === 'RATE_LIMITED') {
      return error.message && error.code !== 'HTTP_429' ? error.message : '尝试次数过多，请稍后再试。';
    }
    return error.message || '初始化失败，请稍后重试。';
  }
  return getErrorMessage(error, '初始化失败，请稍后重试。');
}

/** Shared first-run setup / login screen, served at /setup and /login. */
export function AuthScreen({ mode }: { mode: AuthMode }) {
  const auth = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const colorScheme = useComputedColorScheme('light');
  const version = auth.status?.version ?? '';
  const setupTokenRequired = Boolean(auth.status?.setupTokenRequired);
  const setupAllowed = Boolean(auth.status?.setupAllowed);
  const setupBlocked = mode === 'setup' && auth.setupRequired && !setupAllowed;

  const [submitError, setSubmitError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);

  const from = useMemo(() => {
    const state = location.state as { from?: unknown } | null;
    return sanitizeFromPath(state?.from);
  }, [location.state]);

  const loginForm = useForm<LoginFormValues>({
    initialValues: { username: '', password: '' },
    validate: {
      username: (value) => (value.trim().length === 0 ? '请输入用户名' : null),
      password: (value) => (value.length === 0 ? '请输入密码' : null),
    },
  });

  const setupForm = useForm<SetupFormValues>({
    initialValues: { username: '', password: '', confirmPassword: '', setupToken: '' },
    validate: {
      username: (value) => {
        const trimmed = value.trim();
        if (trimmed.length < 3 || trimmed.length > 32) return '用户名长度需为 3–32 个字符';
        return null;
      },
      password: (value) => {
        if (value.length < 10) return '密码至少需要 10 个字符';
        return null;
      },
      confirmPassword: (value, values) => (value !== values.password ? '两次输入的密码不一致' : null),
      setupToken: (value) => (setupTokenRequired && value.trim().length === 0 ? '请输入初始化令牌' : null),
    },
  });

  const handleLogin = async (values: LoginFormValues): Promise<void> => {
    setSubmitError(null);
    setBusy(true);
    try {
      await auth.login({ username: values.username.trim(), password: values.password });
      navigate(from, { replace: true });
    } catch (error) {
      setSubmitError(loginErrorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const handleSetup = async (values: SetupFormValues): Promise<void> => {
    setSubmitError(null);
    setBusy(true);
    try {
      const payload: SetupInput = {
        username: values.username.trim(),
        password: values.password,
      };
      if (setupTokenRequired && values.setupToken.trim()) payload.setupToken = values.setupToken.trim();
      await auth.setup(payload);
      navigate('/', { replace: true });
    } catch (error) {
      if (isApiError(error) && (error.status === 409 || error.code === 'CONFLICT')) {
        // Someone (or another tab) finished setup first: re-check status and go to login.
        await auth.refresh();
        navigate('/login', { replace: true });
        return;
      }
      setSubmitError(setupErrorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const handleRecheck = async (): Promise<void> => {
    setChecking(true);
    setSubmitError(null);
    try {
      await auth.refresh();
    } finally {
      setChecking(false);
    }
  };

  const isLogin = mode === 'login';
  const passwordLongEnough = setupForm.values.password.length >= 10;

  return (
    <div className="kf-auth" data-color-scheme={colorScheme}>
      <section className="kf-auth-hero" aria-label="KnowFlow AI 简介">
        <div className="kf-auth-hero-top">
          <BrandLockup markSize={40} />
          {version ? <span className="kf-auth-version">v{version}</span> : null}
        </div>

        <div className="kf-auth-hero-copy">
          <div className="kf-auth-kicker">Personal Knowledge Hub</div>
          <h1 className="kf-auth-headline">
            把散落的资料，
            <br />
            汇成<em>可流动的知识</em>。
          </h1>
          <p className="kf-auth-lede">
            KnowFlow AI 是你的私有知识中枢——资料管理、关键词与语义检索、带引用的 AI 问答、知识图谱与间隔复习，
            都在一个由你掌控的空间里完成。
          </p>
          <ul className="kf-auth-features">
            {FEATURES.map((feature) => {
              const Icon = feature.icon;
              return (
                <li className="kf-auth-feature" key={feature.title}>
                  <span className="kf-auth-feature-icon" aria-hidden="true">
                    <Icon size={19} stroke={1.8} />
                  </span>
                  <span>
                    <span className="kf-auth-feature-title">{feature.title}</span>
                    <span className="kf-auth-feature-desc">{feature.desc}</span>
                  </span>
                </li>
              );
            })}
          </ul>
        </div>

        <div className="kf-auth-hero-foot">
          <span className="kf-dot" aria-hidden="true" />
          <span>本地运行 · 数据自主可控 · 开源 AGPL-3.0</span>
        </div>
      </section>

      <section className="kf-auth-panel">
        <div className="kf-auth-card">
          <div className="kf-auth-mobile-brand">
            <BrandLockup markSize={34} />
          </div>

          {setupBlocked ? (
            <>
              <div className="kf-auth-card-eyebrow">访问受限</div>
              <h2 className="kf-auth-title">首次初始化暂不可用</h2>
              <p className="kf-auth-desc">
                知识库尚未初始化，但当前访问地址不被允许执行首次初始化。初始化只允许从本机或受信任的内网地址进行；
                如果服务器配置了 <code>SETUP_TOKEN</code>，也可以凭令牌完成初始化。
              </p>
              {submitError ? (
                <Alert
                  className="kf-auth-blocked"
                  color="red"
                  variant="light"
                  icon={<IconAlertCircle size={18} />}
                  title="检查失败"
                  role="alert"
                >
                  {submitError}
                </Alert>
              ) : null}
              <div className="kf-auth-blocked">
                <Alert color="orange" variant="light" icon={<IconShieldLock size={18} />} title="如何完成初始化">
                  <ol style={{ margin: 0, paddingLeft: '1.2em', lineHeight: 1.8 }}>
                    <li>
                      在本机通过 <code>http://127.0.0.1</code> 或局域网地址访问本页；或
                    </li>
                    <li>
                      在服务器环境变量中设置 <code>SETUP_TOKEN</code> 并重启 API 服务，然后刷新本页填写初始化令牌。
                    </li>
                  </ol>
                </Alert>
              </div>
              <Button
                className="kf-auth-submit"
                fullWidth
                variant="light"
                leftSection={<IconRefresh size={17} />}
                loading={checking}
                onClick={() => void handleRecheck()}
                mt="md"
              >
                重新检查初始化状态
              </Button>
            </>
          ) : (
            <>
              <div className="kf-auth-card-eyebrow">{isLogin ? '欢迎回来' : '开始使用'}</div>
              <h2 className="kf-auth-title">{isLogin ? '登录你的知识库' : '创建管理员账户'}</h2>
              <p className="kf-auth-desc">
                {isLogin
                  ? '输入你的账户信息，继续整理、检索与复习你的知识。'
                  : setupTokenRequired
                    ? '这是首次初始化。请设置管理员账户，并填写服务器配置的初始化令牌。'
                    : '这是首次初始化。第一个账户将成为唯一管理员，之后无法通过网页再次执行初始化。'}
              </p>

              {submitError ? (
                <Alert
                  mt="lg"
                  color="red"
                  variant="light"
                  icon={<IconAlertCircle size={18} />}
                  title={isLogin ? '登录失败' : '初始化失败'}
                  role="alert"
                  className="kf-auth-error"
                >
                  {submitError}
                </Alert>
              ) : null}

              {isLogin ? (
                <form
                  className="kf-auth-form"
                  noValidate
                  data-testid="login-form"
                  onSubmit={loginForm.onSubmit((values) => void handleLogin(values))}
                >
                  <TextInput
                    label="用户名"
                    placeholder="请输入用户名"
                    autoComplete="username"
                    autoFocus
                    size="md"
                    leftSection={<IconUser size={17} />}
                    disabled={busy}
                    required
                    {...loginForm.getInputProps('username')}
                  />
                  <PasswordInput
                    label="密码"
                    placeholder="请输入密码"
                    autoComplete="current-password"
                    size="md"
                    leftSection={<IconLock size={17} />}
                    disabled={busy}
                    required
                    {...loginForm.getInputProps('password')}
                  />
                  <Button
                    type="submit"
                    className="kf-auth-submit"
                    fullWidth
                    loading={busy}
                    rightSection={<IconArrowRight size={17} />}
                  >
                    登录
                  </Button>
                </form>
              ) : (
                <form
                  className="kf-auth-form"
                  noValidate
                  data-testid="setup-form"
                  onSubmit={setupForm.onSubmit((values) => void handleSetup(values))}
                >
                  <TextInput
                    label="用户名"
                    placeholder="3–32 个字符，例如 owner"
                    description="用于登录；首个账户将拥有管理员权限。"
                    autoComplete="username"
                    autoFocus
                    size="md"
                    leftSection={<IconUser size={17} />}
                    disabled={busy}
                    required
                    {...setupForm.getInputProps('username')}
                  />
                  <div>
                    <PasswordInput
                      label="密码"
                      placeholder="至少 10 个字符"
                      description="建议混合大小写字母、数字与符号，并妥善保管。"
                      autoComplete="new-password"
                      size="md"
                      leftSection={<IconLock size={17} />}
                      disabled={busy}
                      required
                      {...setupForm.getInputProps('password')}
                    />
                    <div className="kf-auth-password-hint" data-ok={passwordLongEnough}>
                      <IconShieldLock size={13} aria-hidden="true" />
                      {passwordLongEnough ? '密码长度符合要求' : '密码长度至少 10 个字符'}
                    </div>
                  </div>
                  <PasswordInput
                    label="确认密码"
                    placeholder="再次输入密码"
                    autoComplete="new-password"
                    size="md"
                    leftSection={<IconLock size={17} />}
                    disabled={busy}
                    required
                    {...setupForm.getInputProps('confirmPassword')}
                  />
                  {setupTokenRequired ? (
                    <PasswordInput
                      label="初始化令牌"
                      placeholder="服务器 SETUP_TOKEN 的值"
                      description="服务器配置了 SETUP_TOKEN，请向部署者获取初始化令牌。"
                      autoComplete="off"
                      size="md"
                      leftSection={<IconKey size={17} />}
                      disabled={busy}
                      required
                      {...setupForm.getInputProps('setupToken')}
                    />
                  ) : null}
                  <Button
                    type="submit"
                    className="kf-auth-submit"
                    fullWidth
                    loading={busy}
                    rightSection={<IconArrowRight size={17} />}
                  >
                    创建管理员账户
                  </Button>
                </form>
              )}

              <div className="kf-auth-note">
                <IconShieldLock size={16} aria-hidden="true" />
                <span>
                  {isLogin
                    ? 'KnowFlow AI 是单用户自托管应用。登录凭据只用于建立服务端会话，不会保存在浏览器存储中；忘记密码需由管理员在服务器端重置。'
                    : '密码使用 Argon2id 哈希存储，会话 Cookie 为 HttpOnly。初始化完成后此页面将不可再用；如需重置，请参考部署文档。'}
                </span>
              </div>

              <div className="kf-auth-switch">
                {isLogin ? (
                  <>
                    <span>还没有账户？</span>
                    <Anchor component={Link} to="/setup" size="sm" fw={600}>
                      首次初始化
                    </Anchor>
                  </>
                ) : (
                  <>
                    <span>已经完成初始化？</span>
                    <Anchor component={Link} to="/login" size="sm" fw={600}>
                      去登录
                    </Anchor>
                  </>
                )}
              </div>
            </>
          )}

          <div className="kf-auth-foot">
            <span>KnowFlow AI{version ? ` v${version}` : ''} · 个人知识中枢</span>
            <span className="kf-auth-foot-links">
              <span>本地优先</span>
              <span>无遥测</span>
            </span>
          </div>
        </div>
      </section>
    </div>
  );
}
