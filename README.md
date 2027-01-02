# KnowFlow AI · Personal Knowledge Hub

> 把散落的资料，沉淀成可检索、可问答、可复习的个人知识库。

**KnowFlow AI** 是一个免费、开源、可独立部署的个人 AI 知识管理系统。它把文件归档、文档解析、知识分类、全文/语义搜索、带出处的 RAG 问答、知识图谱、间隔复习与备份恢复整合在一个干净、响应式的 PWA 里。

它**不是** DeepSeek Harness 的插件，不依赖任何 Harness 内部 API；最终用户只需要 Node.js + PostgreSQL，或者 Docker，即可在自己的电脑、NAS 或服务器上运行。前端可在桌面浏览器、Android 平板、iPad 和手机浏览器中使用，并支持安装为 PWA。

- 默认中文界面，本地优先
- AI 服务自选：DeepSeek / OpenAI 兼容服务 / Ollama；**不强制使用任何一家**
- 内置本地中文 Embedding，无需联网即可做语义检索
- 原件不可变、AI 结果与用户确认数据分离、默认不上传原始文件给第三方
- 完全免费：没有付费版本、订阅或功能锁

> KnowFlow AI 是独立社区开源项目，不是 DeepSeek 官方产品。模型服务可能产生费用，由用户自行选择并承担；软件本身不收费。

---

## 功能一览

| 模块 | 能力 |
| --- | --- |
| **资料中心** | PDF、DOCX、XLSX、PPTX、TXT、Markdown、CSV、PNG、JPG 批量导入；多级文件夹；多分类与多标签；搜索、预览、重命名、移动、导出、原件版本保护、SHA-256 重复检测；回收站、恢复、二次确认彻底删除 |
| **AI 知识提取** | 自动解析、结构化分块；摘要、核心观点、关键词、专业术语、重要数据；分类建议、标签推荐；知识卡片；关联资料；全部带来源块/定位，用户可编辑确认 |
| **知识分类** | 预置 5 个一级、22 个二级分类；自定义多级分类；一份资料可属于多个分类；多标签；用户确认的分类不会被 AI 覆盖 |
| **智能搜索** | 文件名称、全文/关键词、自然语言混合检索、语义向量检索；时间/分类/类型/标签/文件夹筛选；相关性排序；结果含匹配片段、相关度与原始定位，可跳转回原文 |
| **AI 知识助手（RAG）** | 混合检索 + 重排；只依据个人知识库回答；原文事实与 AI 推论分开；逐条引用可点击回到来源；引用经过服务端校验；支持多文档综合比较；会话持久化 |
| **知识图谱** | AI 实体与关系、文档-实体提及、标签/分类关系；SVG 力导向可视化；筛选、缩放、查看证据；实体/关系手动维护与合并；用户确认的关系受保护 |
| **学习与复习** | 自动生成知识卡片与复习题；SM-2 间隔复习；按分类设置复习计划；今日计划、进度、连续天数；每周知识总结；手动卡片管理 |
| **设置与数据安全** | Chat/Embedding 模型配置与测试；API Key 加密保存、永不明文返回；备份与恢复（手动/自动/保留策略）；任务管理；日志与审计；系统健康检查；修改密码 |

### 文件与来源定位

| 格式 | 解析结果 | 定位信息 |
| --- | --- | --- |
| PDF | 按页提取文本 | 页码 |
| DOCX | 标题/段落结构 | 标题路径、段落 |
| XLSX | 工作表/行文本 | 工作表名 + 行范围 |
| PPTX | 逐页幻灯片文本 | 幻灯片编号 |
| TXT / Markdown | 行文本 | 行范围 |
| CSV | 行/列文本 | 行范围 |
| PNG / JPG | 本地 OCR（Tesseract，中文 + 英文） | 识别文本块 |

预览：PDF 在浏览器内嵌查看，图片直接预览，文本/Office 资料显示结构化提取内容；原件始终可下载。DOCX/PPTX 的像素级版式预览不在当前版本范围内（显示为结构化内容），PDF 支持按页跳转。扫描版/加密/损坏文件会如实显示解析状态与错误，不会伪造内容。

---

## 界面预览

以下截图由真实 Chromium E2E 在完整的本地实例上生成，使用合成资料与**仅测试用的 mock AI 提供方**（不代表真实模型回答质量）。全部 15 张桌面/手机截图见
[docs/screenshots](docs/screenshots/)，测试范围与未验证项见 [docs/test-report.md](docs/test-report.md)。

| 知识库首页 | AI 知识助手 |
| --- | --- |
| ![知识库首页](docs/screenshots/03-home-desktop.png) | ![AI 知识助手](docs/screenshots/07-assistant-desktop.png) |
| **智能搜索** | **知识图谱** |
| ![智能搜索](docs/screenshots/06-search-desktop.png) | ![知识图谱](docs/screenshots/08-graph-desktop.png) |
| **全部资料与详情** | **知识统计** |
| ![全部资料与详情](docs/screenshots/04-library-desktop.png) | ![知识统计](docs/screenshots/10-stats-desktop.png) |
| **学习与复习** | **系统设置** |
| ![学习与复习](docs/screenshots/09-review-desktop.png) | ![系统设置](docs/screenshots/11-settings-desktop.png) |

手机视图（390×844）：首页 / 资料库 / AI 助手。所有主页面同时经过桌面、平板和手机响应式与无横向溢出检查。

| 手机首页 | 手机资料库 | 手机 AI 助手 |
| --- | --- | --- |
| ![手机首页](docs/screenshots/12-mobile-home.png) | ![手机资料库](docs/screenshots/13-mobile-library.png) | ![手机 AI 助手](docs/screenshots/15-mobile-assistant.png) |

---

## 快速开始

### 方式一：Docker（推荐）

前置：Docker Desktop（Windows/macOS，Windows 建议 WSL2 后端）或 Docker Engine 24+ 与 Compose v2（Linux）。`docker compose version` 可用。

#### A. 直接使用 Release 发布包（预构建镜像，无需本机构建）

v0.1.0 的 Docker 发布包已经生成并附在 [v0.1.0 Release](https://github.com/yixu28436-rgb/KNOWFLOW-AI/releases/tag/v0.1.0)（`knowflow-ai-0.1.0-docker-bundle.zip/.tar.gz`、compose、`images.txt`、`SHA256SUMS.txt`）。该 [`Docker Release` 工作流](.github/workflows/docker-release.yml) 会在发布新 tag 时，或手动触发时，生成：

- `knowflow-ai-<version>-docker-bundle.zip` / `.tar.gz`：含 `docker-compose.yml`、`.env.example`、初始化脚本、`README.md`、`images.txt`（镜像地址与 digest）；
- GHCR 上的多架构镜像 `ghcr.io/<owner>/knowflow-ai-api:<version>` 与 `ghcr.io/<owner>/knowflow-ai-web:<version>`（默认尝试 `linux/amd64` + `linux/arm64`）。

在 [Releases](https://github.com/yixu28436-rgb/KnowFlow-AI/releases) 下载对应版本的 Docker 包，解压后：

```powershell
# Windows PowerShell（用 Docker 中的 Node 生成 .env，不需要本机安装 Node）
powershell -ExecutionPolicy Bypass -File .\scripts\setup-env.ps1
docker compose up -d
```

```bash
# macOS / Linux（需要 openssl；若已装 Node.js 24 也可用 node scripts/setup-env.mjs）
bash scripts/setup-env.sh
docker compose up -d
```

打开 <http://localhost:8080>，输入脚本打印的**初始化令牌**，创建本地管理员账号。

> **GHCR 包的可见性**：GHCR 的 Package 默认是 Private，即使仓库已公开。`v0.1.0` 的 `knowflow-ai-api` 与 `knowflow-ai-web` 两个包已设为 Public，匿名可拉取（`linux/amd64` + `linux/arm64`）；未来首次发布的新包仍需仓库所有者把 Package visibility 改为 Public（Packages → Package settings → Danger Zone → Change visibility）。工作流运行摘要里会给出直接链接。

#### B. 从源码构建

前置：Node.js 24 或 OpenSSL（用于生成 `.env` 密钥）。

```bash
git clone https://github.com/yixu28436-rgb/KnowFlow-AI.git
cd KnowFlow-AI

# 生成 .env（随机数据库密码、加密主密钥、会话密钥、初始化令牌），并打印首次初始化令牌
node scripts/setup-env.mjs
# 或者不用 Node:
# bash scripts/setup-env.sh

docker compose up -d --build
```

打开 <http://localhost:8080>。首次访问会看到初始化页面，输入脚本打印的**初始化令牌**，创建你的本地管理员账号即可开始使用。

- 默认只把 Web 端口绑定在 `127.0.0.1:8080`；PostgreSQL 不对外暴露。
- 需要局域网/平板访问时，请使用 HTTPS 反向代理并修改绑定设置，详见 [docs/installation.md](docs/installation.md)。
- 从源码构建时首次运行会拉取镜像并构建，耗时取决于网络；本地中文 Embedding 模型约 24 MB，会在首次使用时按需下载并缓存（可在设置中查看状态）。
- 数据保存在 Docker 命名卷中：PostgreSQL、原件/AI 派生数据、备份与模型缓存。升级前请先备份。

> Docker 镜像构建与运行需要 Docker 环境；在无法运行 Docker 的受限环境里，请使用下面的本机安装方式。仓库 CI 的 Docker 任务会在 GitHub Actions 的 Linux runner 上实际构建并冒烟测试；本发布包也提供预构建镜像以避免用户本机构建。

### 方式二：本机运行（Node.js + PostgreSQL）

前置：Node.js **24**、pnpm 11、PostgreSQL 16（启用 `vector` 与 `pg_trgm` 扩展）、Git。

```bash
git clone https://github.com/yixu28436-rgb/KnowFlow-AI.git
cd KnowFlow-AI
pnpm install

# 1) 准备数据库（以 PostgreSQL 超级用户执行一次）
#    CREATE ROLE knowflow LOGIN PASSWORD '...';
#    CREATE DATABASE knowflow OWNER knowflow;
#    CREATE DATABASE knowflow_test OWNER knowflow;   # 开发/测试可选
#    \c knowflow
#    CREATE EXTENSION vector; CREATE EXTENSION pg_trgm;
#    对 knowflow_test 重复扩展创建

# 2) 配置环境变量（二选一）
cp .env.example .env
# 按注释填写 DATABASE_URL / TEST_DATABASE_URL / APP_ENCRYPTION_KEY / SESSION_SECRET
# 或： node scripts/setup-env.mjs   （会生成随机密钥，但 DATABASE_URL 需按你的数据库修改）

# 3) 迁移与种子数据
pnpm db:migrate
pnpm db:seed

# 4) 生产构建：构建前端并由 API 同端口提供
pnpm build
SERVE_WEB=true pnpm --filter @knowflow/api start
# 打开 http://127.0.0.1:8787
```

或者开发模式（热更新，前端 5173 + API 8787）：

```bash
pnpm dev
# 打开 http://127.0.0.1:5173
```

首次初始化：若 `.env` 设置了 `SETUP_TOKEN`，在初始化页输入该令牌；若未设置，仅允许从本机回环/私有网络完成初始化。设置令牌后不要提交到 Git。

更详细的安装、端口、HTTPS、局域网访问、升级、卸载与排错步骤见 [docs/installation.md](docs/installation.md)。

---

## 配置 AI 服务

打开 **系统设置 → AI 模型** 即可配置，不需要改代码：

- **Chat 模型**：用于摘要/知识提取、知识卡片、分类建议、图谱抽取与 RAG 问答。支持
  - DeepSeek（OpenAI 兼容 Chat API，Base URL 默认 `https://api.deepseek.com/v1`）
  - OpenAI 兼容服务（OpenAI 官方、vLLM、LM Studio、LocalAI 等）
  - Ollama（原生接口；可指向本机或局域网中的 Ollama）
- **Embedding 模型**：用于语义搜索、混合检索与 RAG 召回。
  - 内置本地模型：`Xenova/bge-small-zh-v1.5`（512 维，中文优先，ONNX/Transformers.js；512 维，首次使用需下载约 24 MB）
  - 也支持 OpenAI 兼容 Embedding 或 Ollama Embedding
- **Chat 与 Embedding 分开配置**。DeepSeek 的对话 API 经 OpenAI 兼容适配器接入；不假定 DeepSeek 提供 Embedding，请单独选择 Embedding 服务。
- **外部 AI 知情同意**：外部服务的调用默认关闭；在设置中阅读说明并明确开启后，才允许把检索到的**文本片段和问题**发送给外部模型。原始文件不会上传给 AI 服务；关闭后立即禁止新的外部调用。使用本地 Ollama / 内置本地 Embedding 不需要外部同意。
- **测试连接**按钮可用；未配置模型时，AI 相关页面会显示清晰引导，而不会伪造回答。
- 没有 API Key 也能使用文件管理、全文搜索、知识分类/标签、本地 Embedding（语义搜索）、知识图谱基础关系、复习卡片手动管理、备份恢复等能力。

> 费用提示：外部模型服务的价格与可用性由服务商决定，主项目不收取任何费用，也不提供或代购 API Key。请勿在聊天、Issue 或代码中粘贴密钥。

---

## 数据、隐私与安全

- **本地优先**：默认监听 `127.0.0.1`；所有数据（Postgres、原件、派生数据、备份）都在你自己的机器/服务器上。无遥测、无强制云同步、无 CDN 资源。
- **原件不可变**：原件按 SHA-256 存入不可变对象区，重命名/移动只改元数据；AI 处理结果单独保存；上传新版本会保留旧版本。删除需二次确认，先进入回收站。
- **AI 不是事实来源**：回答区分“原文事实”和“AI 推论”，重要结论必须给出经过服务端校验的引用；引用指向真实 chunk 及页码/幻灯片/行号等定位。没有找到资料时明确说明，不编造来源。
- **提示词注入防护**：文档文本视为不可信数据；模型没有文件系统/数据库/命令行工具权限；AI 写入必须经校验，用户确认的分类/标签/关系不会被 AI 覆盖。
- **API Key 保护**：使用 AES-256-GCM 加密存储在数据库中（主密钥来自 `APP_ENCRYPTION_KEY` 环境变量）。API 只返回掩码/是否已设置；密钥不会进入前端、日志或 Git。备份**不包含**主密钥，请单独妥善保管。
- **上传防护**：扩展名 + MIME/魔数校验、大小/批量限制、Office 解压炸弹防护、哈希存储路径、防路径穿越；不执行用户文件。
- **审计与日志**：操作审计不记录正文、prompt、API Key 或 Cookie；运行日志可脱敏查看。
- **备份**：手动/自动备份包含私人数据与加密后的 API Key，请把备份当作敏感文件保护；恢复前会先创建“恢复前备份”，校验清单/校验和，并在恢复后使现有会话失效。

完整威胁模型、报告漏洞的方式见 [SECURITY.md](SECURITY.md) 与 [docs/security.md](docs/security.md)。

---

## 技术架构

```text
React + Vite + Mantine PWA（桌面/平板/手机）
          │  同源 HTTPS /api + HttpOnly 会话 + CSRF
          ▼
Fastify 5 + TypeScript REST API（认证、文件、搜索、RAG、图谱、复习、备份…）
          │                         │
          ▼                         ▼
PostgreSQL 16                   对象存储适配器
+ pgvector + pg_trgm           原始对象（SHA-256，不可变）
（资料/分块/向量/会话/任务）        本地文件系统 / S3 兼容（MinIO）
          │
          ▼
进程内任务队列 + Worker（解析 → 分块 → Embedding → AI 提取）
          │
          ▼
AI Provider Adapters → DeepSeek / OpenAI-compatible / Ollama / 本地 Embedding
```

- **模块化单体**：API 与前端独立开发/部署；worker 逻辑与领域代码同仓库。
- **适配器边界**：AI Provider、Embedding、Reranker、Storage、Document Parser；可替换、可测试。
- **数据库**：PostgreSQL 16 + pgvector + pg_trgm；按阶段增量迁移；UTC / ISO 时间；UUID 主键。
- **检索**：关键词（标题/文件名/正文/trigram）与语义向量候选做 RRF 融合，再经显式启发式重排；无 Embedding 时语义检索会明确报错，混合检索自动降级为关键词。
- **RAG**：检索结果分配 `S#` 来源，模型按结构化 JSON 返回 facts/inferences 与引用；服务端校验来源白名单与原文引文后才能保存和展示。
- **后端运行时**：Node.js 24 直接执行 TypeScript（原生 type stripping），不使用 tsx/esbuild；前端由 Vite 8（Rolldown/Oxc）构建。
- **数据库迁移**：编号 SQL + 幂等种子；不修改已发布迁移；升级前自动/手动备份。
- **部署**：Docker Compose（web/nginx + api + postgres，可选 S3 兼容存储）；GitHub Actions CI（类型检查、测试、构建、容器检查、E2E）。
- **桌面端**：第一阶段以响应式 PWA 为统一基础；Tauri 2 作为后续可选封装，复用同一前端与 API，不在本版本范围内。

详细架构、数据库模型与安全实现见 [docs/architecture.md](docs/architecture.md)、[docs/database.md](docs/database.md)、[docs/security.md](docs/security.md)。

---

## 项目结构

```text
KnowFlow-AI/
├─ apps/
│  ├─ api/                   # Fastify API、任务执行、文档/搜索/AI/RAG/图谱/复习/备份
│  └─ web/                   # React + Vite + Mantine PWA
├─ packages/
│  ├─ shared/                # 类型、Zod schema、常量、预设分类
│  ├─ database/              # Drizzle ORM、SQL 迁移、种子
│  ├─ storage/               # 本地文件存储 / S3 兼容适配器
│  ├─ document-parser/       # PDF/DOCX/XLSX/PPTX/TXT/MD/CSV/图片 OCR
│  ├─ ai-core/               # AI Provider、抽取、本地 Embedding、提示词
│  └─ rag/                   # 分块、RRF、重排、引用校验、RAG 提示词
├─ tests/                    # 集成与 Playwright E2E
├─ docs/                     # 架构、安装、用户指南、安全、开发、测试报告
├─ docker/                   # Dockerfile、nginx、入口脚本
├─ scripts/                  # 环境生成、本地启动、打包、Android proot 辅助
├─ storage/                  # 本地数据目录（Git 忽略；只保留 .gitkeep）
├─ .github/workflows/        # CI
├─ docker-compose.yml
├─ pnpm-workspace.yaml
├─ .env.example
└─ LICENSE (AGPL-3.0-only)
```

---

## 开发与测试

```bash
pnpm install
pnpm typecheck          # 所有 workspace 包 TypeScript 严格检查
pnpm test               # 单元/组件/集成测试（各包）
pnpm --filter @knowflow/web build
pnpm --filter @knowflow/api test:integration
```

开发约束、测试数据库、迁移写法、提交规范见 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [docs/development.md](docs/development.md)。

本项目在本地与 GitHub Actions CI 的实际验证记录（真实浏览器 E2E、本地 Embedding、数据库、Docker 镜像构建与部署冒烟、GitHub Release 附件校验，以及未验证的真实外部 AI/设备矩阵）见 [docs/test-report.md](docs/test-report.md)。我们不会把未运行验证的项目标记为通过。

---

## 当前版本与边界

- 版本：**v0.1.0**（首个开源版本）。
- 单用户、本地优先设计；不支持多租户/团队协作（数据库结构预留扩展空间）。
- 外部 Chat 模型必须由用户自行配置 API Key（或配置本地 Ollama）；未配置时 AI 提取/问答显示明确引导，不会伪造结果。自动测试使用本地 mock 服务验证协议与引用校验，真实供应商的回答质量取决于所选模型。
- 本地 Embedding 首次使用需下载模型（约 24 MB），需网络或预置缓存；离线环境可提前预热或放置缓存。
- 图片解析依赖本地 OCR 语言数据（eng + chi_sim），首次使用可能需要下载；离线时会对缺失数据给出明确错误。
- DOCX/PPTX 提供结构化文本预览而非像素级版式还原；扫描/加密/损坏文件会如实报告状态。
- 跨平台：以响应式 PWA + 浏览器为目标；真实 Windows/macOS/iPad/Android 平板设备验收需由使用者/CI 参与（见测试报告）。
- 本仓库的 Docker 构建/运行已由 GitHub Actions CI 在 Linux/amd64 上验证，v0.1.0 已发布 GHCR 多架构镜像与 Compose 发布包；Windows/macOS Docker Desktop 与 arm64 实际运行、对外部 AI 供应商的真实网络调用仍需在相应环境验证；未验证项在测试报告中明确列出。
- **HarmonyOS 客户端（开发中，未编译/未上架）**：`apps/harmonyos/` 提供 ArkTS/ArkUI + ArkWeb 薄客户端源码、上架清单与隐私政策；当前环境无法运行 DevEco/HarmonyOS SDK，尚未产出 HAP、未真机验收、未提交 AppGallery，详见 [apps/harmonyos/README.md](apps/harmonyos/README.md)。
- 旧仓库 `Personal-knowledge-hub`（DeepSeek Harness 插件）与本项目独立，不包含在本仓库中。

---

## 文档

- [安装与部署](docs/installation.md)
- [用户指南](docs/user-guide.md)
- [备份与恢复（含灾难恢复 CLI）](docs/backup-restore.md)
- [架构设计](docs/architecture.md)
- [数据库设计](docs/database.md)
- [安全说明](docs/security.md)
- [开发指南](docs/development.md)
- [API 契约](docs/api-contract.md)（实现细节；正式发布前可再整理）
- [测试报告](docs/test-report.md)
- [安全策略](SECURITY.md)
- [贡献指南](CONTRIBUTING.md)
- [第三方依赖许可证审计](docs/licenses.md)
- [发布与 GitHub 开源流程](docs/releasing.md)
- [更新日志](CHANGELOG.md)
- [HarmonyOS 客户端（开发中，未编译/未上架）](apps/harmonyos/README.md)
- [鸿蒙客户端 AppGallery 上架清单](apps/harmonyos/docs/appgallery-submission.md)
- [鸿蒙客户端隐私政策](docs/privacy/privacy-policy.zh-CN.md)

---

## 许可证

[AGPL-3.0-only](LICENSE)。你可以自由使用、修改和自托管；若修改后通过网络向他人提供服务，需按 AGPL 要求开放相应源代码。第三方依赖保留各自许可证；发布前会做依赖许可证核查。

## 致谢

感谢开源社区提供的 React、Vite、Mantine、Fastify、PostgreSQL、pgvector、Transformers.js、Tesseract.js、playwright 及其他依赖。KnowFlow AI 与这些项目没有隶属关系，也不代表其立场。

如果这个项目对你有帮助，欢迎提交 Issue、改进文档或贡献代码。**请不要在公开 Issue 中粘贴私人文档、API Key 或未脱敏的日志。**
