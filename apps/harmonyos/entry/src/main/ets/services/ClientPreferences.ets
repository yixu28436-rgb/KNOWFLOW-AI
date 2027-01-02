/**
 * Local-only client preferences.
 *
 * Only two pieces of data are stored by the native shell: whether the current
 * privacy policy was accepted, and the server origin the user chose. Documents,
 * credentials and AI keys stay on the user's KnowFlow server and are handled
 * by the web UI/session inside the server's own origin.
 */
import { preferences } from '@kit.ArkData';
import { common } from '@kit.AbilityKit';
import { PRIVACY_POLICY_VERSION } from '../common/AppInfo';

export interface StoredClientState {
  privacyAccepted: boolean;
  serverUrl: string;
}

const STORE_NAME: string = 'knowflow_harmony_client';
const KEY_PRIVACY_ACCEPTED: string = 'privacy_accepted';
const KEY_PRIVACY_VERSION: string = 'privacy_version';
const KEY_SERVER_URL: string = 'server_url';

export async function loadClientState(context: common.UIAbilityContext): Promise<StoredClientState> {
  const store = await preferences.getPreferences(context, STORE_NAME);
  const acceptedValue = await store.get(KEY_PRIVACY_ACCEPTED, false);
  const versionValue = await store.get(KEY_PRIVACY_VERSION, '');
  const urlValue = await store.get(KEY_SERVER_URL, '');
  const accepted: boolean = acceptedValue === true && versionValue === PRIVACY_POLICY_VERSION;
  const serverUrl: string = typeof urlValue === 'string' ? urlValue : '';
  return { privacyAccepted: accepted, serverUrl: serverUrl };
}

export async function savePrivacyAccepted(context: common.UIAbilityContext): Promise<void> {
  const store = await preferences.getPreferences(context, STORE_NAME);
  await store.put(KEY_PRIVACY_ACCEPTED, true);
  await store.put(KEY_PRIVACY_VERSION, PRIVACY_POLICY_VERSION);
  await store.flush();
}

export async function saveServerUrl(context: common.UIAbilityContext, url: string): Promise<void> {
  const store = await preferences.getPreferences(context, STORE_NAME);
  await store.put(KEY_SERVER_URL, url);
  await store.flush();
}
