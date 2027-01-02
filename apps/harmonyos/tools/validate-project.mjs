#!/usr/bin/env node
/**
 * Static sanity checks for the HarmonyOS project.
 *
 * These checks cover configuration/resources and a handful of review-critical
 * invariants. They do NOT replace DevEco Studio/ArkTS compilation, a signed
 * HAP/APP build, or testing on a real HarmonyOS device.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(here, '..');
const repoRoot = resolve(appRoot, '../..');
let failed = 0;

function check(condition, label, detail = '') {
  if (condition) {
    console.log(`PASS ${label}`);
  } else {
    failed++;
    console.error(`FAIL ${label}${detail ? ' — ' + detail : ''}`);
  }
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function walk(dir, predicate, output = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === 'node_modules' || name === 'oh_modules' || name === 'build' || name === '.hvigor') continue;
      walk(full, predicate, output);
    } else if (predicate(full)) {
      output.push(full);
    }
  }
  return output;
}

// 1. Every JSON/JSON5 file we write is strict JSON and parses.
const jsonFiles = walk(appRoot, (file) => file.endsWith('.json') || file.endsWith('.json5'));
for (const file of jsonFiles) {
  try {
    readJson(file);
    console.log(`PASS json ${relative(repoRoot, file)}`);
  } catch (error) {
    failed++;
    console.error(`FAIL json ${relative(repoRoot, file)} — ${error.message}`);
  }
}

// 2. Required files exist.
const required = [
  'AppScope/app.json5',
  'AppScope/resources/base/element/string.json',
  'AppScope/resources/base/media/layered_image.json',
  'AppScope/resources/base/media/background.png',
  'AppScope/resources/base/media/foreground.png',
  'build-profile.json5',
  'oh-package.json5',
  'hvigor/hvigor-config.json5',
  'hvigorfile.ts',
  'entry/build-profile.json5',
  'entry/oh-package.json5',
  'entry/hvigorfile.ts',
  'entry/src/main/module.json5',
  'entry/src/main/ets/entryability/EntryAbility.ets',
  'entry/src/main/ets/pages/Index.ets',
  'entry/src/main/ets/services/ServerUrl.ets',
  'entry/src/main/ets/services/ServerProbe.ets',
  'entry/src/main/ets/services/ClientPreferences.ets',
  'entry/src/main/ets/common/AppInfo.ets',
  'entry/src/main/resources/base/profile/main_pages.json',
  'entry/src/main/resources/base/profile/network_config.json',
  'entry/src/main/resources/base/media/layered_image.json',
  'entry/src/main/resources/base/media/background.png',
  'entry/src/main/resources/base/media/foreground.png',
  'entry/src/main/resources/base/media/startIcon.png',
  'entry/src/main/resources/base/media/brand_mark.png',
  'README.md',
  'docs/appgallery-submission.md',
  'docs/reviewer-notes-template.md',
  'tools/server-url-test.mjs',
  'tools/validate-project.mjs',
  'artwork/app-icon-1024.png',
];
for (const file of required) {
  check(existsSync(join(appRoot, file)), `required ${file}`);
}
check(existsSync(join(repoRoot, 'docs/privacy/privacy-policy.zh-CN.md')), 'required privacy policy docs/privacy/privacy-policy.zh-CN.md');
check(existsSync(join(repoRoot, '.github/workflows/harmonyos.yml')), 'required HarmonyOS static CI workflow .github/workflows/harmonyos.yml');

// 3. Identity / SDK / permissions.
const app = readJson(join(appRoot, 'AppScope/app.json5'));
check(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(app.app.bundleName), 'bundleName format', app.app.bundleName);
check(app.app.versionName === '0.1.0', 'versionName is 0.1.0', app.app.versionName);
check(Number.isInteger(app.app.versionCode) && app.app.versionCode > 0, 'versionCode is a positive integer');
const profile = readJson(join(appRoot, 'build-profile.json5'));
const product = profile.app.products[0];
check(product.targetSdkVersion === '26.0.0', 'targetSdkVersion is 26.0.0', product.targetSdkVersion);
check(product.compatibleSdkVersion === '5.0.0(12)', 'compatibleSdkVersion is 5.0.0(12)', product.compatibleSdkVersion);
check(product.runtimeOS === 'HarmonyOS', 'runtimeOS is HarmonyOS');
const moduleConfig = readJson(join(appRoot, 'entry/src/main/module.json5'));
const permissions = (moduleConfig.module.requestPermissions ?? []).map((p) => p.name);
check(permissions.length === 1 && permissions[0] === 'ohos.permission.INTERNET', 'only INTERNET permission requested', permissions.join(','));
check(Array.isArray(moduleConfig.module.querySchemes) && moduleConfig.module.querySchemes.includes('https'), 'querySchemes includes https for policy links');
const ability = moduleConfig.module.abilities[0];
check(ability.icon === '$media:layered_image' && existsSync(join(appRoot, 'entry/src/main/resources/base/media/layered_image.json')), 'ability uses existing layered icon');
check(ability.startWindowIcon === '$media:startIcon' && existsSync(join(appRoot, 'entry/src/main/resources/base/media/startIcon.png')), 'start window icon exists');
check(ability.startWindowBackground === '$color:start_window_background', 'start window background color reference');
check(moduleConfig.module.pages === '$profile:main_pages' && existsSync(join(appRoot, 'entry/src/main/resources/base/profile/main_pages.json')), 'main pages profile exists');
const baseColors = new Set(readJson(join(appRoot, 'entry/src/main/resources/base/element/color.json')).color.map((c) => c.name));
const darkColorList = readJson(join(appRoot, 'entry/src/main/resources/dark/element/color.json')).color;
check(baseColors.has('start_window_background') && darkColorList.some((c) => c.name === 'start_window_background'), 'start window background color defined in base and dark');
const network = readJson(join(appRoot, 'entry/src/main/resources/base/profile/network_config.json'));
check(network['network-security-config']?.['component-config']?.ArkWeb === true, 'network_config allows ArkWeb cleartext for LAN use');
const strings = readJson(join(appRoot, 'entry/src/main/resources/base/element/string.json')).string;
const stringNames = new Set(strings.map((s) => s.name));
for (const key of ['module_desc', 'EntryAbility_desc', 'EntryAbility_label']) {
  check(stringNames.has(key), `string resource ${key}`);
}
const appStrings = readJson(join(appRoot, 'AppScope/resources/base/element/string.json')).string;
check(appStrings.some((s) => s.name === 'app_name'), 'AppScope string app_name');

// 4. Resource references used by the page resolve in base resources.
const colors = new Set(readJson(join(appRoot, 'entry/src/main/resources/base/element/color.json')).color.map((c) => c.name));
const darkColors = new Set(readJson(join(appRoot, 'entry/src/main/resources/dark/element/color.json')).color.map((c) => c.name));
for (const name of colors) {
  check(darkColors.has(name), `dark color exists for ${name}`);
}
const indexSource = readFileSync(join(appRoot, 'entry/src/main/ets/pages/Index.ets'), 'utf8');
const colorRefs = new Set([...indexSource.matchAll(/\$r\('app\.color\.([A-Za-z0-9_]+)'\)/g)].map((m) => m[1]));
for (const name of colorRefs) {
  check(colors.has(name), `color reference ${name}`);
}
const mediaRefs = new Set([...indexSource.matchAll(/\$r\('app\.media\.([A-Za-z0-9_]+)'\)/g)].map((m) => m[1]));
for (const name of mediaRefs) {
  check(existsSync(join(appRoot, 'entry/src/main/resources/base/media', name + '.png')), `media reference ${name}.png`);
}
check(existsSync(join(appRoot, 'entry/src/main/resources/base/media/startIcon.png')), 'startWindowIcon file');

// 5. Privacy URL points at the tracked policy path; consent version is present.
const appInfo = readFileSync(join(appRoot, 'entry/src/main/ets/common/AppInfo.ets'), 'utf8');
check(appInfo.includes('/docs/privacy/privacy-policy.zh-CN.md'), 'privacy URL points at docs/privacy/privacy-policy.zh-CN.md');
check(/PRIVACY_POLICY_VERSION/.test(appInfo), 'privacy policy version constant present');
const indexHasConsent = indexSource.includes('savePrivacyAccepted') && indexSource.includes('terminateSelf');
check(indexHasConsent, 'native consent save and decline-exit paths present');
check(indexSource.includes('Checkbox(') && indexSource.includes('consentChecked'), 'explicit unchecked privacy consent checkbox present');
check(indexSource.includes('if (!this.privacyAccepted)'), 'server probe guarded by privacy consent');
check(indexSource.includes('onShowFileSelector') && indexSource.includes('DocumentViewPicker'), 'native upload picker bridge present');
check(indexSource.includes('WebDownloadDelegate') && indexSource.includes('WebDownloadItem'), 'native download bridge present');
check(indexSource.includes('enablePrivateNetworkAccess(false)'), 'PNA bypass for LAN is present');

// 6. No ArkTS-forbidden `any` or obvious signing material in the project tree.
const sourceFiles = walk(appRoot, (file) => file.endsWith('.ets') || file.endsWith('.ts'));
for (const file of sourceFiles) {
  const source = readFileSync(file, 'utf8');
  check(!/:\s*any\b/.test(source), `no any type in ${relative(appRoot, file)}`);
}
const signingMaterial = walk(appRoot, (file) => /\.(p12|cer|p7b|csr|jks)$/.test(file));
check(signingMaterial.length === 0, 'no signing material in apps/harmonyos', signingMaterial.join(', '));
// Screenshots are not present yet and must be captured on a real HarmonyOS device before submission.
check(!existsSync(join(appRoot, 'docs/screenshots')), 'no fake HarmonyOS screenshots are shipped');

console.log(`\nStatic validation complete: ${failed === 0 ? 'ALL PASS' : failed + ' failure(s)'}`);
process.exit(failed > 0 ? 1 : 0);
