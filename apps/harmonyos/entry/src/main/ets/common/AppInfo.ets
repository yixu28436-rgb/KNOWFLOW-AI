/**
 * Client-wide constants shared by the native UI and services.
 *
 * Version identifiers are deliberately kept here so that release notes, the
 * privacy-consent version, and the About section stay in sync.
 */
export const APP_NAME: string = 'KnowFlow AI';
export const APP_VERSION: string = '0.1.0';
export const CLIENT_ID: string = 'harmonyos-thin-client';

/**
 * Bump this when the privacy policy materially changes. A mismatch forces a
 * fresh consent screen before any network request is made.
 */
export const PRIVACY_POLICY_VERSION: string = '2027-01-02';

/**
 * These links point at the public repository. Before submitting to AppGallery,
 * replace PRIVACY_POLICY_URL with the owner-hosted policy page if one exists;
 * AppGallery requires a publicly reachable privacy statement.
 */
export const PROJECT_URL: string = 'https://github.com/yixu28436-rgb/KNOWFLOW-AI';
export const PRIVACY_POLICY_URL: string =
  'https://github.com/yixu28436-rgb/KNOWFLOW-AI/blob/main/docs/privacy/privacy-policy.zh-CN.md';
export const DEPLOY_GUIDE_URL: string = 'https://github.com/yixu28436-rgb/KNOWFLOW-AI#readme';
export const SOURCE_LICENSE: string = 'AGPL-3.0-only';
