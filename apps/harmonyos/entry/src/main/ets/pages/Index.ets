import { common, OpenLinkOptions } from '@kit.AbilityKit';
import { BusinessError, deviceInfo } from '@kit.BasicServicesKit';
import { promptAction } from '@kit.ArkUI';
import { picker, fileUri } from '@kit.CoreFileKit';
import { webview } from '@kit.ArkWeb';
import { hilog } from '@kit.PerformanceAnalysisKit';

import {
  APP_NAME,
  APP_VERSION,
  DEPLOY_GUIDE_URL,
  PRIVACY_POLICY_URL,
  PROJECT_URL,
  SOURCE_LICENSE
} from '../common/AppInfo';
import {
  StoredClientState,
  loadClientState,
  savePrivacyAccepted,
  saveServerUrl
} from '../services/ClientPreferences';
import { probeServer, ServerProbeResult } from '../services/ServerProbe';
import {
  displayServerOrigin,
  normalizeServerUrl,
  ServerUrlResult
} from '../services/ServerUrl';

const DOMAIN: number = 0x0000;
const TAG: string = 'KnowFlowHarmony';

enum Screen {
  Privacy,
  Home,
  Web
}

interface CheckOutcome {
  ok: boolean;
  origin: string;
  cleartext: boolean;
}

/**
 * KnowFlow AI HarmonyOS thin client.
 *
 * The native layer owns the user's server choice, a first-run privacy consent,
 * a real health probe, diagnostics, native file upload/download bridging and
 * the ArkWeb container. The existing responsive KnowFlow web UI runs inside
 * ArkWeb; documents, authentication, AI keys and all server-side data stay on
 * the user's own KnowFlow server.
 */
@Entry
@Component
struct Index {
  @State ready: boolean = false;
  @State screen: Screen = Screen.Privacy;
  @State privacyAccepted: boolean = false;
  @State consentChecked: boolean = false;
  @State consentError: string = '';
  @State urlInput: string = '';
  @State activeServer: string = '';
  @State serverLabel: string = '';
  @State status: string = 'idle';
  @State statusMessage: string = '';
  @State statusDetail: string = '';
  @State cleartextWarning: boolean = false;
  @State checking: boolean = false;
  @State saving: boolean = false;
  @State webUrl: string = '';
  @State webLoading: boolean = false;
  @State webFailed: boolean = false;
  @State webError: string = '';

  webController: webview.WebviewController = new webview.WebviewController();
  downloadDelegate: webview.WebDownloadDelegate = new webview.WebDownloadDelegate();

  aboutToAppear(): void {
    this.registerDownloadDelegate();
    this.bootstrap().catch((error: BusinessError) => {
      hilog.error(DOMAIN, TAG, 'bootstrap failed: %{public}s', error.message);
    });
  }

  private abilityContext(): common.UIAbilityContext {
    return getContext(this) as common.UIAbilityContext;
  }

  private async bootstrap(): Promise<void> {
    this.ready = false;
    try {
      const state: StoredClientState = await loadClientState(this.abilityContext());
      this.privacyAccepted = state.privacyAccepted;
      this.urlInput = state.serverUrl;
      this.activeServer = state.serverUrl;
      this.serverLabel = state.serverUrl.length > 0 ? displayServerOrigin(state.serverUrl) : '';
      this.cleartextWarning = state.serverUrl.startsWith('http://');
      this.screen = state.privacyAccepted ? Screen.Home : Screen.Privacy;
      this.ready = true;
      if (state.privacyAccepted && state.serverUrl.length > 0) {
        this.evaluateServer().catch((error: BusinessError) => {
          hilog.error(DOMAIN, TAG, 'auto probe failed: %{public}s', error.message);
        });
      }
    } catch (error) {
      const err = error as BusinessError;
      hilog.error(DOMAIN, TAG, 'bootstrap failed: %{public}s', err.message);
      this.ready = true;
      this.screen = Screen.Privacy;
      this.consentError = '读取本地设置失败，请重试。';
    }
  }

  private acceptPrivacy(): void {
    if (!this.consentChecked) {
      this.consentError = '请先勾选“我已阅读并同意《隐私政策》”。';
      return;
    }
    this.consentError = '';
    savePrivacyAccepted(this.abilityContext()).then(() => {
      this.privacyAccepted = true;
      this.screen = Screen.Home;
      if (this.urlInput.length > 0) {
        this.evaluateServer().catch((error: BusinessError) => {
          hilog.error(DOMAIN, TAG, 'post-consent probe failed: %{public}s', error.message);
        });
      }
    }).catch((error: BusinessError) => {
      hilog.error(DOMAIN, TAG, 'save privacy consent failed: %{public}s', error.message);
      this.consentError = '保存隐私同意状态失败，请检查存储空间后重试。';
    });
  }

  private declinePrivacy(): void {
    this.abilityContext().terminateSelf().catch((error: BusinessError) => {
      hilog.error(DOMAIN, TAG, 'terminateSelf failed: %{public}s', error.message);
    });
  }

  private openExternal(url: string): void {
    const options: OpenLinkOptions = { appLinkingOnly: false };
    this.abilityContext().openLink(url, options).catch((error: BusinessError) => {
      hilog.error(DOMAIN, TAG, 'openLink failed: %{public}s', error.message);
      this.showToast('无法打开浏览器，请稍后重试。');
    });
  }

  private showToast(message: string): void {
    try {
      promptAction.showToast({ message: message });
    } catch (error) {
      const err = error as BusinessError;
      hilog.error(DOMAIN, TAG, 'toast failed: %{public}s', err.message);
    }
  }

  private registerDownloadDelegate(): void {
    this.downloadDelegate.onBeforeDownload((item: webview.WebDownloadItem) => {
      this.beginDownload(item);
    });
    this.downloadDelegate.onDownloadFinish((item: webview.WebDownloadItem) => {
      this.showToast('下载完成：' + item.getSuggestedFileName());
    });
    this.downloadDelegate.onDownloadFailed((item: webview.WebDownloadItem) => {
      const name: string = item.getSuggestedFileName();
      this.showToast('下载失败' + (name.length > 0 ? '：' + name : '') + '，请检查网络或存储空间。');
    });
  }

  /**
   * Downloads triggered by the KnowFlow web UI (documents, exports, backups).
   * DOWNLOAD mode asks the system for this app's public Download directory
   * (Download/<bundleName>) and skips a per-file chooser; the browser's
   * suggested filename is appended. No storage permission is requested.
   */
  private beginDownload(item: webview.WebDownloadItem): void {
    try {
      const options = new picker.DocumentSaveOptions();
      options.pickerMode = picker.DocumentPickerMode.DOWNLOAD;
      const documentPicker = new picker.DocumentViewPicker();
      documentPicker.save(options).then((uris: Array<string>) => {
        if (uris.length === 0) {
          item.cancel();
          return;
        }
        try {
          const target = new fileUri.FileUri(uris[0]);
          if (target.path.length === 0) {
            item.cancel();
            return;
          }
          const suggested: string = item.getSuggestedFileName();
          const safeName: string = suggested.length > 0 ? suggested.replace('/', '_') : 'knowflow-download';
          item.start(target.path + '/' + safeName);
        } catch (error) {
          item.cancel();
          this.showToast('无法保存下载文件。');
        }
      }).catch((error: BusinessError) => {
        hilog.error(DOMAIN, TAG, 'download directory request failed: %{public}s', error.message);
        item.cancel();
      });
    } catch (error) {
      const err = error as BusinessError;
      hilog.error(DOMAIN, TAG, 'open download picker failed: %{public}s', err.message);
      item.cancel();
      this.showToast('无法开始下载，请检查系统存储空间后重试。');
    }
  }

  private async evaluateServer(): Promise<CheckOutcome> {
    if (this.checking) {
      return { ok: false, origin: '', cleartext: false };
    }
    if (!this.privacyAccepted) {
      // Defence in depth: no health request or WebView loading before consent.
      this.status = 'idle';
      this.statusMessage = '请先阅读并同意隐私政策。';
      this.statusDetail = '';
      return { ok: false, origin: '', cleartext: false };
    }
    const normalized: ServerUrlResult = normalizeServerUrl(this.urlInput);
    if (!normalized.ok) {
      this.checking = false;
      this.status = 'error';
      this.statusMessage = normalized.error;
      this.statusDetail = '';
      this.cleartextWarning = this.urlInput.trim().toLowerCase().startsWith('http://');
      return { ok: false, origin: '', cleartext: false };
    }

    this.checking = true;
    this.status = 'checking';
    this.statusMessage = '正在连接服务器…';
    this.statusDetail = '';
    this.cleartextWarning = normalized.cleartext;
    this.urlInput = normalized.origin;
    this.serverLabel = displayServerOrigin(normalized.origin);

    let probe: ServerProbeResult = {
      ok: false,
      httpCode: 0,
      serverVersion: '',
      databaseStatus: '',
      latencyMs: 0,
      message: '连接检查失败，请稍后重试。'
    };
    try {
      probe = await probeServer(normalized.origin);
    } catch (error) {
      const err = error as BusinessError;
      probe = {
        ok: false,
        httpCode: 0,
        serverVersion: '',
        databaseStatus: '',
        latencyMs: 0,
        message: '连接检查异常：' + err.message
      };
    }
    this.checking = false;
    if (probe.ok) {
      this.activeServer = normalized.origin;
      this.status = 'ok';
      this.statusMessage = '服务器可用';
      const version: string = probe.serverVersion.length > 0 ? probe.serverVersion : '版本未知';
      this.statusDetail = 'KnowFlow ' + version + ' · HTTP ' + probe.httpCode + ' · ' + probe.latencyMs + ' ms';
    } else {
      this.status = 'error';
      this.statusMessage = '连接失败';
      this.statusDetail = probe.message;
    }
    return { ok: probe.ok, origin: normalized.origin, cleartext: normalized.cleartext };
  }

  private testConnection(): void {
    if (this.checking || this.saving) {
      return;
    }
    this.evaluateServer().catch((error: BusinessError) => {
      this.status = 'error';
      this.statusMessage = '连接检查异常';
      this.statusDetail = error.message;
    });
  }

  private connectAndOpen(): void {
    if (this.checking || this.saving) {
      return;
    }
    this.evaluateServer().then((outcome: CheckOutcome) => {
      if (!outcome.ok) {
        return;
      }
      this.saving = true;
      saveServerUrl(this.abilityContext(), outcome.origin).then(() => {
        this.saving = false;
        this.activeServer = outcome.origin;
        this.serverLabel = displayServerOrigin(outcome.origin);
        this.cleartextWarning = outcome.cleartext;
        this.enterWeb(outcome.origin);
      }).catch((error: BusinessError) => {
        this.saving = false;
        this.status = 'error';
        this.statusMessage = '无法保存服务器地址';
        this.statusDetail = error.message;
      });
    }).catch((error: BusinessError) => {
      this.status = 'error';
      this.statusMessage = '连接检查异常';
      this.statusDetail = error.message;
    });
  }

  private enterWeb(origin: string): void {
    this.webUrl = origin;
    this.webFailed = false;
    this.webError = '';
    this.webLoading = true;
    this.screen = Screen.Web;
  }

  private handleWebBack(): boolean {
    try {
      if (this.webController.accessBackward()) {
        this.webController.backward();
        return true;
      }
    } catch (error) {
      const err = error as BusinessError;
      hilog.error(DOMAIN, TAG, 'web back failed: %{public}s', err.message);
    }
    this.screen = Screen.Home;
    return true;
  }

  private refreshWeb(): void {
    this.webFailed = false;
    this.webError = '';
    this.webLoading = true;
    try {
      this.webController.refresh();
    } catch (error) {
      const err = error as BusinessError;
      hilog.error(DOMAIN, TAG, 'web refresh failed: %{public}s', err.message);
      this.webLoading = false;
      this.webFailed = true;
      this.webError = '无法刷新页面，请返回设置检查服务器。';
    }
  }

  onBackPress(): boolean | void {
    if (this.screen === Screen.Web) {
      return this.handleWebBack();
    }
    return false;
  }

  @Builder
  privacyScreen() {
    Scroll() {
      Column({ space: 18 }) {
        Image($r('app.media.brand_mark'))
          .width(72)
          .height(72)
          .borderRadius(18)
        Text(APP_NAME)
          .fontSize(28)
          .fontWeight(FontWeight.Bold)
          .fontColor($r('app.color.text_primary'))
          .textAlign(TextAlign.Center)
        Text('个人知识中枢 · HarmonyOS 客户端')
          .fontSize(14)
          .fontColor($r('app.color.text_secondary'))
          .textAlign(TextAlign.Center)

        Column({ space: 10 }) {
          Text('隐私与数据说明')
            .fontSize(17)
            .fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.text_primary'))
          Text('KnowFlow AI 鸿蒙客户端是一个自托管服务器的客户端。本应用本身不提供云存储、账号系统、统计或广告服务，也不会收集你的资料内容。')
            .fontSize(14)
            .lineHeight(22)
            .fontColor($r('app.color.text_primary'))
          Text('本机只保存服务器地址、隐私同意状态，以及网页登录会话和缓存。')
            .fontSize(14)
            .lineHeight(22)
            .fontColor($r('app.color.text_primary'))
          Text('你连接的 KnowFlow 服务器由你或服务提供者运营。资料、AI 配置与 AI 请求由该服务器处理；若服务器配置了第三方 AI 服务，相关内容会发送给对应服务商。')
            .fontSize(14)
            .lineHeight(22)
            .fontColor($r('app.color.text_primary'))
          Text('上传和下载通过系统文件选择器进行；应用仅申请网络权限，不申请读取全部存储、相机、麦克风或位置权限。')
            .fontSize(14)
            .lineHeight(22)
            .fontColor($r('app.color.text_primary'))
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding(18)
        .backgroundColor($r('app.color.card_bg'))
        .borderRadius(18)
        .border({ width: 1, color: $r('app.color.border') })

        Button('查看完整隐私政策')
          .width('100%')
          .height(44)
          .fontSize(14)
          .fontColor($r('app.color.link'))
          .backgroundColor($r('app.color.card_bg_alt'))
          .borderRadius(12)
          .onClick(() => {
            this.openExternal(PRIVACY_POLICY_URL);
          })

        Row({ space: 8 }) {
          Checkbox({ name: 'privacyConsent', group: 'privacyConsent' })
            .select(this.consentChecked)
            .selectedColor($r('app.color.brand'))
            .onChange((value: boolean) => {
              this.consentChecked = value;
              if (value && this.consentError.length > 0) {
                this.consentError = '';
              }
            })
          Text('我已阅读并同意《隐私政策》，理解上述数据处理方式。')
            .fontSize(13)
            .lineHeight(20)
            .fontColor($r('app.color.text_primary'))
            .layoutWeight(1)
        }
        .width('100%')

        Column({ space: 10 }) {
          Button('同意并继续')
            .width('100%')
            .height(46)
            .fontSize(15)
            .fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.on_brand'))
            .backgroundColor($r('app.color.brand'))
            .borderRadius(12)
            .enabled(this.consentChecked)
            .opacity(this.consentChecked ? 1 : 0.5)
            .onClick(() => {
              this.acceptPrivacy();
            })
          Button('不同意并退出')
            .width('100%')
            .height(44)
            .fontSize(14)
            .fontColor($r('app.color.text_secondary'))
            .backgroundColor($r('app.color.card_bg'))
            .borderRadius(12)
            .border({ width: 1, color: $r('app.color.border') })
            .onClick(() => {
              this.declinePrivacy();
            })
        }
        .width('100%')

        if (this.consentError.length > 0) {
          Text(this.consentError)
            .width('100%')
            .fontSize(13)
            .lineHeight(20)
            .fontColor($r('app.color.danger'))
        }

        Text('版本 ' + APP_VERSION + ' · ' + SOURCE_LICENSE)
          .fontSize(12)
          .fontColor($r('app.color.text_secondary'))
      }
      .width('100%')
      .alignItems(HorizontalAlign.Center)
      .padding({ left: 22, right: 22, top: 28, bottom: 32 })
    }
    .width('100%')
    .height('100%')
    .backgroundColor($r('app.color.page_bg'))
    .scrollBar(BarState.Off)
  }

  @Builder
  homeScreen() {
    Scroll() {
      Column({ space: 16 }) {
        Row({ space: 12 }) {
          Image($r('app.media.brand_mark'))
            .width(48)
            .height(48)
            .borderRadius(12)
          Column({ space: 2 }) {
            Text(APP_NAME)
              .fontSize(22)
              .fontWeight(FontWeight.Bold)
              .fontColor($r('app.color.text_primary'))
            Text('连接你自托管的 KnowFlow 服务')
              .fontSize(13)
              .fontColor($r('app.color.text_secondary'))
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1)
        }
        .width('100%')

        Column({ space: 12 }) {
          Text('连接 KnowFlow 服务器')
            .fontSize(17)
            .fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.text_primary'))
          Text('登录、资料管理、搜索、卡片复习与 AI 功能会在服务器的 KnowFlow 界面中打开。')
            .fontSize(13)
            .lineHeight(20)
            .fontColor($r('app.color.text_secondary'))
          TextInput({ placeholder: 'https://knowflow.example.com 或 http://192.168.1.10:8080', text: this.urlInput })
            .width('100%')
            .height(48)
            .fontSize(14)
            .fontColor($r('app.color.text_primary'))
            .placeholderColor($r('app.color.text_secondary'))
            .backgroundColor($r('app.color.input_bg'))
            .borderRadius(12)
            .border({ width: 1, color: $r('app.color.border') })
            .padding({ left: 12, right: 12 })
            .onChange((value: string) => {
              this.urlInput = value;
              if (!this.checking) {
                this.status = 'idle';
                this.statusMessage = '';
                this.statusDetail = '';
                this.cleartextWarning = value.trim().toLowerCase().startsWith('http://');
              }
            })

          if (this.checking) {
            Row({ space: 10 }) {
              LoadingProgress()
                .width(20)
                .height(20)
                .color($r('app.color.brand'))
              Text('正在检查服务器…')
                .fontSize(13)
                .fontColor($r('app.color.text_secondary'))
            }
            .width('100%')
            .padding({ top: 2, bottom: 2 })
          } else if (this.statusMessage.length > 0) {
            Column({ space: 4 }) {
              Text(this.statusMessage)
                .fontSize(14)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.status === 'ok' ? $r('app.color.success') :
                  this.status === 'error' ? $r('app.color.danger') : $r('app.color.text_secondary'))
              if (this.statusDetail.length > 0) {
                Text(this.statusDetail)
                  .fontSize(12)
                  .lineHeight(18)
                  .fontColor($r('app.color.text_secondary'))
              }
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)
          }

          if (this.cleartextWarning) {
            Text('当前使用 HTTP 明文连接，仅建议在可信的局域网中使用；跨网络访问请配置 HTTPS。')
              .fontSize(12)
              .lineHeight(18)
              .fontColor($r('app.color.warning'))
          }

          Column({ space: 10 }) {
            Button('连接并打开 KnowFlow')
              .width('100%')
              .height(46)
              .fontSize(15)
              .fontWeight(FontWeight.Medium)
              .fontColor($r('app.color.on_brand'))
              .backgroundColor($r('app.color.brand'))
              .borderRadius(12)
              .enabled(!this.checking && !this.saving)
              .opacity(this.checking || this.saving ? 0.6 : 1)
              .onClick(() => {
                this.connectAndOpen();
              })
            Button('仅测试连接')
              .width('100%')
              .height(42)
              .fontSize(14)
              .fontColor($r('app.color.text_primary'))
              .backgroundColor($r('app.color.card_bg_alt'))
              .borderRadius(12)
              .enabled(!this.checking && !this.saving)
              .opacity(this.checking || this.saving ? 0.6 : 1)
              .onClick(() => {
                this.testConnection();
              })
          }
          .width('100%')
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding(18)
        .backgroundColor($r('app.color.card_bg'))
        .borderRadius(18)
        .border({ width: 1, color: $r('app.color.border') })

        Column({ space: 8 }) {
          Text('连接提示')
            .fontSize(15)
            .fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.text_primary'))
          Text('• 服务器可以是你的电脑、NAS 或云服务器，需要保持开机并运行 KnowFlow。')
            .fontSize(13)
            .lineHeight(20)
            .fontColor($r('app.color.text_secondary'))
          Text('• 手机与服务器在同一 Wi-Fi 时，填电脑的局域网 IP，例如 http://192.168.1.10:8080；不要填 localhost，它表示手机自身。')
            .fontSize(13)
            .lineHeight(20)
            .fontColor($r('app.color.text_secondary'))
          Text('• 跨网络访问请使用 HTTPS 反向代理；不要把 HTTP 服务直接暴露到公网。')
            .fontSize(13)
            .lineHeight(20)
            .fontColor($r('app.color.text_secondary'))
          Text('• 如果连接失败，请检查服务器端口、Windows/macOS 防火墙，以及电脑与手机是否可互相访问。')
            .fontSize(13)
            .lineHeight(20)
            .fontColor($r('app.color.text_secondary'))
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding(18)
        .backgroundColor($r('app.color.card_bg'))
        .borderRadius(18)
        .border({ width: 1, color: $r('app.color.border') })

        Column({ space: 10 }) {
          Text('隐私与关于')
            .fontSize(15)
            .fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.text_primary'))
          Text('本应用是 KnowFlow AI 的鸿蒙客户端，不提供云端服务；资料由你连接的服务器保存和处理。')
            .fontSize(13)
            .lineHeight(20)
            .fontColor($r('app.color.text_secondary'))
          Row({ space: 8 }) {
            Button('隐私政策')
              .layoutWeight(1)
              .height(36)
              .fontSize(12)
              .fontColor($r('app.color.text_primary'))
              .backgroundColor($r('app.color.card_bg_alt'))
              .borderRadius(10)
              .onClick(() => {
                this.openExternal(PRIVACY_POLICY_URL);
              })
            Button('项目主页')
              .layoutWeight(1)
              .height(36)
              .fontSize(12)
              .fontColor($r('app.color.text_primary'))
              .backgroundColor($r('app.color.card_bg_alt'))
              .borderRadius(10)
              .onClick(() => {
                this.openExternal(PROJECT_URL);
              })
            Button('部署说明')
              .layoutWeight(1)
              .height(36)
              .fontSize(12)
              .fontColor($r('app.color.text_primary'))
              .backgroundColor($r('app.color.card_bg_alt'))
              .borderRadius(10)
              .onClick(() => {
                this.openExternal(DEPLOY_GUIDE_URL);
              })
          }
          .width('100%')
          Text('版本 ' + APP_VERSION + ' · ' + SOURCE_LICENSE)
            .fontSize(12)
            .fontColor($r('app.color.text_secondary'))
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding(18)
        .backgroundColor($r('app.color.card_bg'))
        .borderRadius(18)
        .border({ width: 1, color: $r('app.color.border') })
      }
      .width('100%')
      .padding({ left: 20, right: 20, top: 22, bottom: 32 })
    }
    .width('100%')
    .height('100%')
    .backgroundColor($r('app.color.page_bg'))
    .scrollBar(BarState.Off)
  }

  @Builder
  webScreen() {
    Column() {
      Row() {
        Button('返回')
          .height(34)
          .fontSize(13)
          .fontColor($r('app.color.text_primary'))
          .backgroundColor($r('app.color.card_bg_alt'))
          .borderRadius(10)
          .padding({ left: 10, right: 10 })
          .onClick(() => {
            this.handleWebBack();
          })
        Column({ space: 1 }) {
          Text(APP_NAME)
            .fontSize(15)
            .fontWeight(FontWeight.Bold)
            .fontColor($r('app.color.text_primary'))
            .maxLines(1)
          Text(this.serverLabel)
            .fontSize(11)
            .fontColor($r('app.color.text_secondary'))
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)
        .padding({ left: 8, right: 8 })
        Button('刷新')
          .height(34)
          .fontSize(13)
          .fontColor($r('app.color.text_primary'))
          .backgroundColor($r('app.color.card_bg_alt'))
          .borderRadius(10)
          .padding({ left: 10, right: 10 })
          .onClick(() => {
            this.refreshWeb();
          })
        Button('设置')
          .height(34)
          .fontSize(13)
          .fontColor($r('app.color.text_primary'))
          .backgroundColor($r('app.color.card_bg_alt'))
          .borderRadius(10)
          .padding({ left: 10, right: 10 })
          .onClick(() => {
            this.screen = Screen.Home;
          })
      }
      .width('100%')
      .height(56)
      .padding({ left: 10, right: 10 })
      .backgroundColor($r('app.color.card_bg'))

      Stack() {
        Web({ src: this.webUrl, controller: this.webController })
          .javaScriptAccess(true)
          .domStorageAccess(true)
          .databaseAccess(true)
          .fileAccess(true)
          .zoomAccess(false)
          .onShowFileSelector((event) => {
            if (!event) {
              return false;
            }
            const options = new picker.DocumentSelectOptions();
            options.maxSelectNumber = 10;
            const documentPicker = new picker.DocumentViewPicker();
            documentPicker.select(options).then((uris: Array<string>) => {
              event.result.handleFileList(uris);
            }).catch((error: BusinessError) => {
              hilog.error(DOMAIN, TAG, 'file picker failed: %{public}s', error.message);
              event.result.handleFileList([]);
            });
            return true;
          })
          .onPageBegin(() => {
            this.webLoading = true;
            this.webFailed = false;
            this.webError = '';
          })
          .onPageEnd(() => {
            if (!this.webFailed) {
              this.webLoading = false;
            }
          })
          .onErrorReceive((event) => {
            if (event && event.request.isMainFrame()) {
              const code: number = event.error.getErrorCode();
              const info: string = event.error.getErrorInfo();
              this.webFailed = true;
              this.webLoading = false;
              this.webError = '错误码 ' + code + (info.length > 0 ? '：' + info : '');
            }
          })
          .onControllerAttached(() => {
            try {
              // ArkWeb (API 20+) enforces private-network checks and blocks
              // cleartext by default. LAN users need http:// to reach a PC/NAS,
              // so allow it only after our explicit privacy/consent onboarding.
              if (deviceInfo.sdkApiVersion >= 20) {
                webview.WebviewController.enablePrivateNetworkAccess(false);
              }
              this.webController.setDownloadDelegate(this.downloadDelegate);
            } catch (error) {
              const err = error as BusinessError;
              hilog.error(DOMAIN, TAG, 'web controller init failed: %{public}s', err.message);
            }
          })
          .width('100%')
          .height('100%')

        if (this.webLoading && !this.webFailed) {
          Column({ space: 12 }) {
            LoadingProgress()
              .width(28)
              .height(28)
              .color($r('app.color.brand'))
            Text('正在加载 KnowFlow…')
              .fontSize(14)
              .fontColor($r('app.color.text_secondary'))
          }
          .width('100%')
          .height('100%')
          .justifyContent(FlexAlign.Center)
          .backgroundColor($r('app.color.page_bg'))
        }

        if (this.webFailed) {
          Column({ space: 12 }) {
            Text('页面加载失败')
              .fontSize(19)
              .fontWeight(FontWeight.Medium)
              .fontColor($r('app.color.text_primary'))
            Text(this.webError)
              .fontSize(13)
              .lineHeight(20)
              .fontColor($r('app.color.danger'))
              .textAlign(TextAlign.Center)
            Text('请检查服务器是否正在运行、手机与服务器是否在同一网络，以及服务器地址和端口是否正确。')
              .fontSize(13)
              .lineHeight(20)
              .fontColor($r('app.color.text_secondary'))
              .textAlign(TextAlign.Center)
            Row({ space: 10 }) {
              Button('重试')
                .layoutWeight(1)
                .height(42)
                .fontSize(14)
                .fontColor($r('app.color.on_brand'))
                .backgroundColor($r('app.color.brand'))
                .borderRadius(12)
                .onClick(() => {
                  this.refreshWeb();
                })
              Button('返回设置')
                .layoutWeight(1)
                .height(42)
                .fontSize(14)
                .fontColor($r('app.color.text_primary'))
                .backgroundColor($r('app.color.card_bg_alt'))
                .borderRadius(12)
                .onClick(() => {
                  this.screen = Screen.Home;
                })
            }
            .width('100%')
            .margin({ top: 8 })
          }
          .width('100%')
          .height('100%')
          .justifyContent(FlexAlign.Center)
          .padding({ left: 28, right: 28 })
          .backgroundColor($r('app.color.page_bg'))
        }
      }
      .width('100%')
      .layoutWeight(1)
    }
    .width('100%')
    .height('100%')
    .backgroundColor($r('app.color.page_bg'))
  }

  build() {
    Stack() {
      if (!this.ready) {
        Column({ space: 12 }) {
          LoadingProgress()
            .width(28)
            .height(28)
            .color($r('app.color.brand'))
          Text('正在准备 KnowFlow…')
            .fontSize(14)
            .fontColor($r('app.color.text_secondary'))
        }
        .width('100%')
        .height('100%')
        .justifyContent(FlexAlign.Center)
        .backgroundColor($r('app.color.page_bg'))
      } else if (this.screen === Screen.Privacy) {
        this.privacyScreen()
      } else if (this.screen === Screen.Home) {
        this.homeScreen()
      } else {
        this.webScreen()
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor($r('app.color.page_bg'))
  }
}
