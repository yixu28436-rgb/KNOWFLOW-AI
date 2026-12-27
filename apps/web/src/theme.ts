import { createTheme, type MantineColorsTuple } from '@mantine/core';

/**
 * KnowFlow AI design system.
 * The palette is a deep jade ("知流") with a warm amber accent, applied on
 * warm-paper neutral surfaces. Semantic tokens live in `styles/global.css`
 * as `--kf-*` custom properties; Mantine theme tokens are used by Mantine
 * components so both layers stay consistent in light and dark schemes.
 */
const jade: MantineColorsTuple = [
  '#e9f8f3',
  '#cdeee5',
  '#a2e0d1',
  '#73d0bc',
  '#49bea6',
  '#28a98e',
  '#0f7b66',
  '#0c6555',
  '#0a5144',
  '#073d34',
];

export const FONT_SANS =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", "Source Han Sans SC", "WenQuanYi Micro Hei", sans-serif';
export const FONT_MONO =
  '"SFMono-Regular", "JetBrains Mono", "Cascadia Code", Consolas, "Liberation Mono", Menlo, monospace';

export const theme = createTheme({
  primaryColor: 'jade',
  primaryShade: { light: 6, dark: 5 },
  colors: { jade },
  fontFamily: FONT_SANS,
  fontFamilyMonospace: FONT_MONO,
  headings: {
    fontFamily: FONT_SANS,
    fontWeight: '700',
    sizes: {
      h1: { fontSize: '1.65rem', lineHeight: '1.3' },
      h2: { fontSize: '1.22rem', lineHeight: '1.4' },
      h3: { fontSize: '1.04rem', lineHeight: '1.45' },
      h4: { fontSize: '0.95rem', lineHeight: '1.5' },
    },
  },
  defaultRadius: 'md',
  radius: {
    xs: '6px',
    sm: '8px',
    md: '10px',
    lg: '14px',
    xl: '20px',
  },
  fontSizes: {
    xs: '0.72rem',
    sm: '0.82rem',
    md: '0.9rem',
    lg: '1rem',
    xl: '1.12rem',
  },
  spacing: {
    xs: '8px',
    sm: '12px',
    md: '16px',
    lg: '24px',
    xl: '32px',
  },
  components: {
    Button: { defaultProps: { radius: 'md' } },
    ActionIcon: { defaultProps: { radius: 'md' } },
    Modal: {
      defaultProps: {
        centered: true,
        radius: 'lg',
        zIndex: 1000,
        overlayProps: { backgroundOpacity: 0.5, blur: 3 },
      },
    },
    Drawer: {
      defaultProps: {
        radius: 'lg',
        zIndex: 600,
        overlayProps: { backgroundOpacity: 0.5, blur: 3 },
      },
    },
    // Dropdowns must always render above drawers and modals (e.g. selects/menus inside the mobile detail drawer).
    Menu: { defaultProps: { zIndex: 1200 } },
    Popover: { defaultProps: { zIndex: 1200 } },
    TextInput: { defaultProps: { radius: 'md' } },
    Textarea: { defaultProps: { radius: 'md' } },
    PasswordInput: { defaultProps: { radius: 'md' } },
    Select: { defaultProps: { radius: 'md' } },
    MultiSelect: { defaultProps: { radius: 'md' } },
    NumberInput: { defaultProps: { radius: 'md' } },
    SegmentedControl: { defaultProps: { radius: 'md' } },
    Tabs: { defaultProps: { color: 'jade' } },
    Badge: { defaultProps: { radius: 'sm' } },
    Tooltip: { defaultProps: { withArrow: true, openDelay: 250 } },
    Pagination: { defaultProps: { radius: 'md' } },
    Paper: { defaultProps: { radius: 'lg' } },
    Card: { defaultProps: { radius: 'lg' } },
  },
});
