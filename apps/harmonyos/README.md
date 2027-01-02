# KnowFlow AI — HarmonyOS NEXT 客户端

这是 KnowFlow AI 的 **HarmonyOS 原生薄客户端**，使用 ArkTS、ArkUI 与 ArkWeb（`@kit.ArkWeb`）开发，面向 HarmonyOS 5.0 及以上设备（项目目标 API 为 26.0.0，兼容下限 5.0.0(12)），产出 `.hap` / `.app`，用于华为应用市场（AppGallery）提交。

> **它不是 Android APK**；HarmonyOS 5.0/NEXT 以上无法安装 APK，必须使用单独的鸿蒙原生包。Android 客户端和 Windows 单机版是另外的里程碑，不在此目录中。

## 当前状态（重要，请先读）

- 源码和工程配置已经写入本目录；**尚未在本构建环境中编译、签名或真机运行**。当前环境是 Android/proot，没有 HarmonyOS SDK、DevEco Studio 或 HarmonyOS 设备；官方 Command Line Tools 下载需要华为开发者账号登录，不能在这里匿名获取。
- 因此，**没有 HAP/APP 产物，没有 AppGallery 提交记录，也没有鸿蒙真机截图**。本目录的代码需要在 Windows/macOS 上用 **DevEco Studio 26.x** 打开、同步、编译并做真机测试；首次构建可能出现 IDE/SDK 版本提示或编译修正，必须由真实的 HarmonyOS 工具链确认。
- 本文档会区分“已实现”和“已验证”。不要把“已实现”理解为“已通过审核/已在真机验证”。

## 客户端定位

KnowFlow AI 是自托管应用。这个客户端**不内置** Node/PostgreSQL 服务端，也不需要下载 Docker；它连接一个你已经在电脑、NAS 或服务器上运行的 KnowFlow 服务端。

- 首次启动：原生隐私同意页（勾选框默认未选，勾选并同意后才继续）；同意前不会自动连接 KnowFlow 服务器或创建 WebView 网络请求（用户主动点击隐私政策/项目链接时会打开系统浏览器）。
- 原生首页：填写服务器地址、检查 `/api/health`、显示版本/延迟/错误提示、给出局域网与 HTTPS 建议、隐私/项目/部署链接。
- 打开 KnowFlow：使用 ArkWeb 加载服务器的现有响应式 Web UI（复用登录、资料管理、搜索、RAG、卡片、设置等全部功能）。
- 原生能力：服务器地址校验与普通化、健康检查与诊断、系统文件选择器上传、系统下载委托（保存到系统 Download 目录）、原生返回/刷新/设置栏、Web 加载错误页、深色/浅色资源、分层应用图标。
- 权限：只申请 `ohos.permission.INTERNET`。文件上传/下载通过系统 Picker，不申请全量存储、相机、麦克风或位置权限。

浏览器/PWA 功能仍然由服务端决定；客户端不修改服务端数据模型，也不包含新的后端接口。

## 服务器地址与网络要求

- 填写**服务器根地址**，例如 `https://knowflow.example.com` 或局域网 `http://192.168.1.10:8080`；不要带 `/path`、查询参数或 `#`。
- **不要填 `localhost`**：手机上的 `localhost` 表示手机自身，不是运行 KnowFlow 的电脑。连接电脑请使用电脑的局域网 IP，并保证 Windows/macOS 防火墙允许该端口。
- 服务端需要从手机所在网络可达。当前 HarmonyOS 客户端默认只连接你填写的地址；不会自动发现局域网服务器。
- 推荐 HTTPS；HTTP 只建议在可信局域网中使用。客户端允许 HTTP 是为了自托管局域网场景，并会在界面中给出明文警告；不要把 HTTP 服务直接暴露到公网。自签 HTTPS 证书不会自动被 WebView/网络客户端信任；请使用可信证书（例如正规域名 + 反向代理）。
- AppGallery 审核时需要可公开访问的**演示服务器**和**测试账号**；应用本身不包含演示数据。准备步骤见 [docs/appgallery-submission.md](docs/appgallery-submission.md)。

## 工程与构建

### 前置条件

1. **DevEco Studio 26.x**（Windows 或 macOS），安装 HarmonyOS SDK（API 26.0.0）。
2. 华为开发者账号（用于 AGC 调试/发布签名、真机调试和上架）。
3. 一台 HarmonyOS 真机（建议 HarmonyOS 6/7）。当前没有可用的真机验收记录。

> 官方项目文档：<https://developer.huawei.com/consumer/cn/doc/harmonyos-Guides/ide-publish-app>  
> 命令行工具（Linux/Windows/macOS）：<https://developer.huawei.com/consumer/cn/download/command-line-tools-for-hmos>  
> 命令行构建说明：<https://developer.huawei.com/consumer/cn/doc/doccenter-deveco-studio/ide-command-line-building-app>

### 打开并构建

1. 用 DevEco Studio 打开本目录 **`apps/harmonyos`**（不是仓库根目录）。等待 Sync/ohpm 完成。
2. 确认 SDK：工程目标为 `targetSdkVersion: 26.0.0`，兼容下限 `compatibleSdkVersion: 5.0.0(12)`。如需更改最低兼容版本，先评估 API 20 以下对局域网明文 HTTP/PNA 的限制。
3. 首次调试：在 DevEco 中配置自动签名（或使用调试证书），连接真机，点击 Run。
4. 构建 HAP：`Build → Build Hap(s)/APP(s) → Build Hap(s)`。典型产物：
   `entry/build/default/outputs/default/entry-default-signed.hap`
5. 发布包：配置 AGC 发布证书/Profile 后，`Build → Build APP(s)`，上传 `.app` 到 AppGallery Connect。命令行示例（需先按官方文档配置工具链和签名）：
   ```bash
   hvigorw assembleHap --mode module -p product=default -p buildMode=debug --no-daemon
   hvigorw assembleApp --mode project -p product=default -p buildMode=release --no-daemon
   ```
   本环境无法执行这些命令，请以真实 DevEco/Command Line Tools 的输出为准。

### 构建与签名约束

- `build-profile.json5` 中 `signingConfigs` 为空；调试签名由 DevEco 自动签名/AGC 调试 Profile 提供，正式发布使用 AGC 发布证书与 Profile。
- **不要把 `.p12`、`.cer`、`.p7b`、密码或 `local.properties` 提交到仓库**。本目录 `.gitignore` 已排除这些文件。
- 发布的 `bundleName` 为 `com.yixu28436.knowflow`；上架后不能随意更改，且必须与 APP 备案/AGC 信息一致。若你希望换成自己的域名/品牌，**在第一次提交 AGC/备案前**修改 `AppScope/app.json5` 和本文档，不要在上架后修改。
- 版本当前为 `0.1.0` / `versionCode 1000000`；提交前按 AGC 要求递增。修改版本时同步更新 `entry/src/main/ets/common/AppInfo.ets` 中的 `APP_VERSION`。

## 目录结构

```
apps/harmonyos/
├── AppScope/
│   ├── app.json5                      # bundleName / version / 分层图标 / label
│   └── resources/base/...             # 应用级资源（应用名、图标前后景）
├── entry/
│   ├── build-profile.json5            # 模块构建目标
│   ├── oh-package.json5
│   ├── hvigorfile.ts
│   └── src/main/
│       ├── module.json5               # ability、设备类型、权限、querySchemes
│       ├── ets/
│       │   ├── entryability/EntryAbility.ets
│       │   ├── pages/Index.ets        # 原生首页/隐私同意/ArkWeb 容器
│       │   ├── services/ServerUrl.ets # 地址校验与标准化（含 23 个 Node 逻辑测试）
│       │   ├── services/ServerProbe.ets # Network Kit 健康检查
│       │   ├── services/ClientPreferences.ets
│       │   └── common/AppInfo.ets
│       └── resources/
│           ├── base/element/color.json / string.json
│           ├── dark/element/color.json  # 深色模式颜色
│           ├── base/media/...           # 分层图标/启动图/品牌标
│           └── base/profile/
│               ├── main_pages.json
│               └── network_config.json  # 允许自托管 LAN 明文访问的配置
├── build-profile.json5                # 工程级构建配置（target/兼容 SDK）
├── oh-package.json5 / hvigorfile.ts
├── hvigor/hvigor-config.json5
├── artwork/app-icon-1024.png           # 应用市场图标/文档用（由品牌图标生成）
├── tools/
│   ├── server-url-test.mjs             # 地址规则 23 个用例（Node 24）
│   └── validate-project.mjs            # 配置/资源/权限/静态检查
├── docs/
│   ├── appgallery-submission.md        # 上架与合规清单（请逐项执行）
│   └── reviewer-notes-template.md      # 给审核人员的说明模板
└── README.md
```

## 关键实现说明

### 1) 原生外壳不是纯 WebView 套壳

AppGallery 审核对“简单网站封装/单一 H5 页面”很敏感：纯 ArkWeb 加载远程 H5 的通过率很低。本客户端包含以下原生能力和独立交互：

- 原生首启隐私同意与版本化同意记录；
- 原生服务器地址输入、校验、连接测试、延迟/版本展示、错误诊断；
- 原生返回/刷新/设置顶栏、Web 加载与错误状态、原生“重新连接/返回设置”流程；
- 系统 `DocumentViewPicker` 文件上传桥接（网页 `<input type="file">` 选择文件）、系统下载委托（资料下载/备份下载，保存到系统 Download 下本应用的目录）；
- ArkWeb 返回栈与系统返回键处理；
- 分层应用图标、启动图、资源化浅色/深色配色。

它仍然是把 KnowFlow 的 Web UI 放在 ArkWeb 里的**薄客户端**；审核仍可能按应用质量/服务可用性/自托管可测试性提出意见，不能保证通过。进一步降低风险的方向是后续增加更多原生页面（如原生资料列表/搜索/卡片），但这会显著扩大范围。

### 2) 明文 HTTP 与局域网

- 自托管用户经常使用 `http://192.168.x.x:8080`。HarmonyOS 20+ 的 ArkWeb 默认阻止明文和私有网络请求，因此工程添加了：
  - `entry/src/main/resources/base/profile/network_config.json`（Network Kit/ArkWeb 明文策略）；
  - API 20+ 时在 `onControllerAttached` 中关闭 PNA 检查（`enablePrivateNetworkAccess(false)`）。
- 以上配置只应在你理解风险、并连接可信局域网服务器时使用。生产/公网请使用 HTTPS 反向代理。
- 兼容 API 12 的旧 HarmonyOS 5.0 设备上，明文策略可能与 API 20+ 不同；HTTP 连接失败时请检查系统版本，优先使用 HTTPS。真机验证中应分别记录 HTTPS 与 LAN HTTP 的结果。

### 3) 文件上传/下载

- 上传：`Web.onShowFileSelector` → `picker.DocumentViewPicker.select` → `handleFileList`，支持多选；网页端原有的格式校验与上传逻辑不变。
- 下载：`webview.WebDownloadDelegate` → `onBeforeDownload` → `DocumentSaveOptions`（`DOWNLOAD` 模式，系统会提供本应用的 Download 目录，不额外弹选择器）→ `WebDownloadItem.start(path + 文件名)`；完成/失败会显示原生提示。资料下载、导出与备份下载依赖此链路。应用不申请存储权限。
- 无权限申请（系统文件选择器不需要额外权限），避免审核中的冗余权限问题。
- 真机上需要验证：取消选择、多个文件、下载文件名、权限拒绝/目录不可写等情况；当前环境无法验证。

### 4) 隐私与数据

- 首次启动显示原生隐私说明；点击同意前不调用健康检查，也不创建 WebView/连接 KnowFlow 服务器（只有用户主动点击隐私/项目等外部链接才会打开浏览器）；版本变化会重新征得同意。`evaluateServer()` 内还有同意状态防御检查。
- 本地仅保存服务器地址、隐私同意版本；其余资料、账号、AI Key 均在用户服务器上。隐私政策：`docs/privacy/privacy-policy.zh-CN.md`。
- 应用无广告/统计/推送 SDK，无第三方依赖；仅申请 `INTERNET` 权限。
- `PRIVACY_POLICY_URL` 当前指向仓库 `main` 分支的隐私政策文件。**上架前**必须确保该链接公开可访问；建议发布者将其托管为独立网页（例如 GitHub Pages 或自有域名）并替换 `AppInfo.ets` 中的链接。若本分支尚未合并到 `main`，链接会暂时 404。

### 5) 依赖与版本

- 仅使用 HarmonyOS 系统 Kit：`@kit.AbilityKit`、`@kit.ArkWeb`、`@kit.ArkUI`、`@kit.ArkData`、`@kit.NetworkKit`、`@kit.CoreFileKit`、`@kit.BasicServicesKit`、`@kit.PerformanceAnalysisKit`；无第三方 ohpm 依赖。
- 工程配置：`modelVersion: 5.1.0`、`targetSdkVersion: 26.0.0`、`compatibleSdkVersion: 5.0.0(12)`、`runtimeOS: HarmonyOS`。如果 DevEco Studio 提示模型版本与 IDE 不匹配，请按 IDE 的兼容说明升级 `modelVersion` 并记录变更；不要把 SDK 版本硬降为与目标 API 不匹配的值。

## 验证状态

| 项目 | 状态 |
| --- | --- |
| 工程源码/配置/资源 | 已完成，位于本目录 |
| 地址标准化逻辑 | **已做 23 个 Node 逻辑用例验证**（`ServerUrl.ets` 纯逻辑，不含 HarmonyOS 运行时）；可复现：`node apps/harmonyos/tools/server-url-test.mjs` |
| 静态工程检查 | 已通过 `node apps/harmonyos/tools/validate-project.mjs`（JSON、资源引用、权限、隐私/上传/下载关键路径）；不含 ArkTS 编译 |
| JSON/资源/配置结构 | 已校验为合法 JSON；图标已生成并检查预览 |
| DevEco Sync / ArkTS 编译 | **未执行**：本环境无 HarmonyOS SDK/DevEco；需你在 Windows/macOS 上编译 |
| 真机安装/运行 | **未执行**：无 HarmonyOS 真机 |
| 上传/下载原生桥 | 未真机验证（代码已实现） |
| AppGallery 审核/上架 | 未提交 |
| 安全/隐私政策 | 已写政策文本与初版同意流程；正式上架前需发布者核对运营主体/联系方式并完成 APP 备案等合规手续 |
| CI 静态检查 | `.github/workflows/harmonyos.yml` 只运行上面的 Node 静态检查；**不**构建 HAP、不签名、不代表已通过 DevEco 编译 |

## 上架前必须完成（不在此环境内完成）

详细步骤和合规材料见 [docs/appgallery-submission.md](docs/appgallery-submission.md)。最重要的前置项：

1. 用 DevEco Studio 完成编译与真机测试，修复任何 SDK/API 问题；
2. 准备可公网访问的 HTTPS **演示服务器**和**测试账号**（审核人员需要实际体验）；
3. 发布可公开访问的**隐私政策页面**并替换 `AppInfo.ets` 中的链接；
4. 完成华为开发者实名认证、AGC 应用创建、**APP 备案**、AI 功能声明/所需安全评估、软件著作权（按类目/当时要求）；
5. 准备真实鸿蒙设备截图、应用图标、介绍、年龄分级；完成发布签名与 AGC 上传；
6. 审核风险自查：确认应用不是“纯网页壳”、自托管服务可体验、无未使用权限、隐私同意前无网络请求。
7. 上 AGC 前确认 `bundleName`、APP 备案名称/主体、隐私政策中的开发者主体一致。

## 许可

与仓库一致：AGPL-3.0-only。`artwork/app-icon-1024.png` 与分层图标由仓库现有 KnowFlow AI 品牌图标生成。
