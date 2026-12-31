# MelodyStory AI

**AI 驱动的智能音乐故事与 MV 创作工作站。** 从一首歌出发，完成音乐理解、故事提案、视觉规范、分镜、关键帧与短视频生成、多轨剪辑和 MP4 渲染，并把每一步保留为可追溯、可编辑的项目数据。

> 当前仓库版本为 **v0.1.0 可运行垂直切片**。桌面工作台、Rust 项目核心、SQLite 数据层、Python AI/媒体服务与离线生成链路已经贯通；真实大模型、ComfyUI、云端供应商和安装包分发属于后续扩展，范围见[当前能力与边界](#当前能力与边界)。

产品与工程基线见 [PRD](docs/PRD.md)、[架构设计](docs/ARCHITECTURE.md)、[数据模型](docs/DATA_MODEL.md)、[API 协议](docs/API.md) 和 [开发计划](docs/DEVELOPMENT_PLAN.md)。

## 已实现的核心体验

- **九个桌面工作区**：项目总览、音乐分析、故事创作、视觉设计、分镜管理、画面生成、MV 剪辑、模型管理、系统设置。默认深海暗色主题，可切换晨雾浅色主题。
- **真实项目持久化**：Rust 为业务数据唯一入口；每个工程拥有独立 SQLite 数据库、`project.json`、素材目录、版本与任务记录。关闭并重新打开后可以恢复分析、故事、视觉设定、分镜、素材和时间轴。
- **真实音频信号分析**：FFmpeg 解码后估算 BPM、拍点、小节、歌曲段落与情绪曲线，并输出 144 点归一化 RMS 波形；解析 LRC、SRT 时间轴或纯文本歌词，产出行级情绪和段落归属。SRT 保留每条字幕的显式起止时间；桌面版可播放原曲、按真实时间定位，并可在分析页校准 BPM、调性、连续段落边界、歌词文本与起止时间、逐点拍点时间和强度。每次校准前保存版本快照，顶部版本历史可恢复音乐分析，并事务同步 JSON 与 SQLite 明细表。
- **结构化创作引擎**：生成带人物、情节事件、冲突、转折、高潮、结局和音乐映射的故事；故事页的叙事模式、故事气质与结局倾向会传入生成请求。从故事建立色彩、光影、摄影、材质、角色、场景与道具规范；把叙事事件映射为带时间、景别、运镜、提示词和连续性约束的分镜。
- **完整结构化内容编辑**：故事编辑器可修改人物姓名/定位/外貌/性格/服装/弧线、每个叙事事件的标题/类型/时间/情绪/描述、冲突、转折、高潮和结局；Visual Bible 编辑器可修改美术方向、调色板、光影/摄影/材质规则、角色规范、场景规范、道具规范、全局及反向提示词。保存会生成新版本，并在同一事务中更新 JSON 与角色、事件、场景明细表；参考图引用保持不变。
- **分镜编排工作台**：支持镜头卡片拖拽或前移/后移，将镜头内容与相邻时间槽一起重排；可复制镜头并拆分原时长，或删除镜头后扩展相邻未锁定镜头以保持歌曲时间连续。锁定镜头不会被移动、缩短或删除。
- **审核、锁定与版本**：故事、视觉规范和分镜有明确审核状态；故事、视觉规范、镜头与时间轴的修改会保留旧快照；锁定内容不能被普通编辑覆盖。顶部“版本历史”可查看快照并恢复故事、视觉规范、镜头或时间轴，恢复前自动保存当前状态并创建新草稿版本。
- **角色与场景参考资产**：可为 Visual Bible 中的角色或场景导入 PNG / JPG / WebP 主参考图；文件会复制到项目受控目录、登记校验和并更新引用，替换时追加视觉规范版本。锁定期间拒绝导入，旧参考图和旧版本快照继续保留。
- **依赖影响预演与增量重生成**：按角色、场景、故事事件、镜头等真实引用 ID 追踪视觉规范、分镜、镜头、历史素材、时间轴与成片的受影响范围；可在总览页只选择未锁定镜头，批量重生成关键帧或视频。锁定镜头会明确标为保留并跳过。
- **持久化异步任务**：长时间工作由 Python 异步执行、进度可查询与取消；Rust 负责提交、轮询、取消、重试和把结果写回项目数据库。任务支持可配置超时、稳定错误码与结构化执行日志，日志会同步到项目数据库并可在任务坞展开查看；桌面进程重启后会读取持久化 `queued/running` 记录，恢复已有远端任务轮询或按原请求重新提交。
- **可用的离线生成闭环**：内置 `local-procedural-v1` 图像与视频适配器。它使用 Pillow 生成程序化概念帧，用 FFmpeg 生成缓慢推近的 H.264 镜头。它用于在无 API Key、无模型权重时验证完整链路，画面不代表真实生成模型的质量。
- **多轨自动剪辑与成片渲染**：按镜头时间建立画面、原曲两条轨道，并从音乐分析结果生成独立的歌词字幕轨；支持真实原曲播放、静音、音画指针同步预览、画面指针拖动、左右边缘裁剪、拍点吸附、播放头分割、逐条编辑字幕文本与起止时间、隐藏字幕轨、撤销/重做、保存新版本。裁剪和分割会同步素材源时间，FFmpeg 将图片或视频片段、原曲和字幕轨生成的 UTF-8 软字幕渲染为 H.264 + AAC 的 MP4，空镜头使用占位画面且不会丢失。
- **数据完整性**：生成素材登记类型、相对路径、大小与 SHA-256；备份为 `.melodystory` ZIP 容器，恢复时校验清单、数据库和路径；项目库提供从 `.melodystory` 恢复的桌面入口，删除项目采用磁盘归档。
- **双端 Schema 校验**：TypeScript + Zod 校验前端响应，Python Pydantic 严格校验请求与结构化输出，Rust Serde 校验命令输入。

## 当前能力与边界

| 领域 | 当前可运行能力 | 尚未实现 / 后续工作 |
|---|---|---|
| 项目 | 创建、列表、打开、更新、归档、ZIP 备份/恢复；SQLite WAL、外键、迁移版本 | 安装包内置 Python/FFmpeg；跨机器合并；增量云同步 |
| 音乐 | WAV/MP3/FLAC/M4A/OGG 等经 FFmpeg 解码；真实音频播放与 RMS 波形；BPM、拍点、启发式段落、歌词时间与情绪曲线；可校准 BPM、调性、段落拆分/合并边界、歌词时间以及拍点增删/时间/强度/类型；分析与校准快照可恢复 | 训练型结构识别、准确调性识别、人声分离、和弦/音高检测。真实分析器当前返回 `key_signature = unknown` |
| 故事 | 三种叙事模式、故事气质与结局倾向参数；可完整编辑人物、事件、冲突、转折、高潮、结局及梗概并确认锁定；请求多候选会被明确拒绝 | 真实 LLM 适配器、多候选对比界面、按梗概/人物/结局局部重写、新增或删除人物/事件结构 |
| 视觉 | 四类风格模板；可完整编辑调色板、规则、角色、场景、道具、提示词与风格描述；角色和场景主参考图可导入/替换并保留引用 | 参考图嵌入或训练、IP-Adapter/ControlNet、跨镜头图像一致性评分 |
| 分镜 | 目标镜头数、节奏密度、拍点对齐、角色/场景 ID 引用、镜头级锁定与编辑、拖拽/按钮重排、复制拆分与删除后连续覆盖 | 虚拟滚动、连续性质量评估 |
| 生成 | 持久化任务、关键帧、关键帧动画与播放预览、历史记录、批量关键帧、取消与重试 | 反向提示词消费、ComfyUI/WebUI 适配器、云端生图/视频、预算路由、模型加载卸载 |
| 剪辑 | 自动三轨编排、真实原曲播放与音画指针同步、歌词字幕轨、逐条字幕文本/时间编辑、字幕轨开关、画面指针拖动、边缘裁剪、播放头分割、拍点吸附、撤销/重做、版本保存 | 双语字幕、高级字幕样式、自定义转场渲染、混音、调色、多视频轨合成 |
| 渲染 | H.264、AAC、16:9、可配置分辨率/FPS、软字幕、原曲同步 | 4K/竖屏性能验证、NVENC、HEVC、自定义码率、独立镜头导出 |
| 模型 | 能力查询、资源检查、本地离线适配器；模型管理页可注册 OpenAI 兼容文本模型、测试连接、启停、加载/卸载、查看能力与移除配置；凭证仅以环境变量名引用，不进入项目或持久配置 | 外部图像/视频供应商适配器、将注册模型接入故事/视觉自动路由、操作系统凭证保险库、费用路由 |
| 增量更新 | 按实际 ID 引用计算下游依赖图，列出受影响镜头、素材、时间轴与成片；支持选择性重生成关键帧或视频，锁定镜头跳过，历史结果不覆盖 | 自动替换时间轴片段、跨模型质量评估、批量替换上游文字结果 |

以上缺口均保留在现有协议和模块边界内扩展，不需要重写项目数据库或 UI 信息架构。

## 架构

```mermaid
flowchart LR
    UI["React 19 工作台<br/>Zustand + TanStack Query + Zod"]
    API["services/desktop<br/>业务 API 封装"]
    TAURI["Tauri 2 Commands<br/>统一响应 / 会话边界"]
    RUST["Rust Desktop Core<br/>项目 · SQLite · 版本 · 任务"]
    FS[("项目目录<br/>project.db + 相对路径素材")]
    AI["Python FastAPI<br/>HF: AI 与媒体服务"]
    MODEL["模型 / 媒体适配器<br/>离线适配器 · 后续 ComfyUI / 云端"]
    UI --> API --> TAURI --> RUST
    RUST --> FS
    RUST -->|"localhost HTTP<br/>随机会话凭证"| AI --> MODEL
    AI -->|"生成结果返回 Rust 入库"| RUST
```

关键约束：

1. React 页面不直接访问 Python，不直接操作 SQLite。
2. Rust 是项目、审核、版本、任务与素材归属的权威数据层。
3. Python 不打开 `project.db`；它只接收 Rust 提供的结构化上下文与授权项目目录，返回通过 Pydantic 校验的结果。
4. 业务模块不依赖具体模型 SDK。新增供应商应实现适配器协议，不修改故事/分镜/时间轴核心。
5. 浏览器 `npm run dev` 使用隔离的演示引擎，方便 UI 预览；它不连接本地 AI 服务，也不读写真实项目。

## 技术栈

- 桌面与前端：Tauri 2.13、React 19.3、TypeScript 7.1、Vite 8.4、Vitest 5.1、Sass 1.109、Zustand 5.1、TanStack Query 5.109、React Router 7.18、Zod 4.6、Lucide 1.97。Sass 保持在 1.x，因为 Vite 8 的正式 peer 范围仅支持 `sass@^1.70.0`。
- 桌面核心：Rust、原生 Tauri commands、`rusqlite`（bundled SQLite）、Tokio 运行时、Reqwest、Serde、ZIP。
- AI 与媒体：Python **3.13**、`uv`、FastAPI、Uvicorn、Pydantic、NumPy、Pillow、FFmpeg/FFprobe。
- 包管理：npm 11 workspaces（随 Node.js 26 提供）；Python 依赖固定在 `services/ai-service/pyproject.toml` 与 `uv.lock`。

## 快速开始

### 1. 环境要求

- Windows 11 x64（当前主要目标）；Rust stable MSVC toolchain 与链接器。
- Node.js 26（固定为 `26.15.1`，见 `.nvmrc`），使用其自带的 npm 11。
- `uv` 与 Python 3.13。`services/ai-service/.python-version` 已固定版本，`uv` 会创建隔离的 `.venv`。
- `ffmpeg`、`ffprobe` 在 `PATH` 中，并包含 `libx264`、`aac`、`mov_text` 支持。

### 2. 安装依赖

```powershell
npm install

cd services/ai-service
uv sync
uv run python --version   # Python 3.13.x
cd ../..
```

所有 Python 命令都通过 `uv run` 执行；不需要全局安装依赖，也不要直接使用系统 `pip`。

### 3. 启动真实桌面应用

```powershell
npm run tauri -- dev
```

开发模式下 Rust 会：

1. 在 `services/ai-service/.venv` 找到 Python 3.13；
2. 选择一个空闲 loopback 端口启动 Uvicorn，并隐藏子进程窗口；
3. 生成随机会话凭证，仅由 Rust 保存；
4. 将 AI 服务状态显示在应用顶栏。

可用 `MELODYSTORY_PYTHON` 显式指定解释器，或用 `MELODYSTORY_AI_URL` 连接一个已启动的服务。

### 4. 仅预览界面（无需 Rust / Python）

```powershell
npm run dev
```

打开 `http://127.0.0.1:1420`。首次加载会生成一个名为「回声车站」的完整示例工程，数据保存在浏览器 `localStorage`。新建项目、导入演示素材、批处理与渲染都走与桌面版同形的命令接口，但由 `mock-engine.ts` 执行。这个模式适合设计评审和前端开发，不用于真实项目数据。

### 5. 独立运行 AI 服务

```powershell
cd services/ai-service
$env:MELODYSTORY_SERVICE_TOKEN = "development-only-token"
uv run uvicorn app.main:app --host 127.0.0.1 --port 8765
```

- 健康检查：`GET http://127.0.0.1:8765/api/v1/health`
- 接口文档：`http://127.0.0.1:8765/docs`
- 除健康检查外，请发送 `X-Session-Token`。不要把真实凭证写进源码、URL 或日志。

## 从歌曲到成片

1. 创建项目，选择画幅与 FPS；Rust 建立目录、数据库与项目清单。
2. 导入音频和歌词；源文件复制到 `source/`，音频资产带校验和。
3. 运行音乐分析；查看波形、段落、拍点、歌词与情绪曲线。
4. 生成故事提案；编辑或确认并锁定。
5. 选择视觉方向，生成 Visual Bible；查看角色/场景规范后确认。
6. 设置目标镜头数与节奏密度，生成音乐驱动分镜；逐镜头调整或锁定。
7. 在画面生成工作区生成关键帧与视频。可单镜头生成，也可批量生成缺失关键帧；历史结果只追加，不覆盖旧资产。
8. 自动建立画面、歌词字幕、原曲轨道；调整画面片段，逐条修改字幕文本与时间，开启或关闭拍点吸附、撤销/重做并保存。
9. 导出成片。Rust 创建 `final_render` 任务，Python 渲染，Rust 登记输出资产并把时间轴标记为已渲染。

项目目录中的业务路径全部为相对路径：

```text
<项目目录>/
├─ project.json
├─ database/project.db
├─ source/{audio,lyrics}/
├─ analysis/{music,lyrics,emotion}/
├─ story/{versions,characters}/
├─ visual/{bible,characters,locations,props}/
├─ storyboard/{shots,keyframes}/
├─ assets/generated/{images,videos,audio}/
├─ assets/references/{characters,locations}/
├─ timeline/
├─ renders/
├─ logs/
└─ backups/
```

默认托管工程位于操作系统的本地应用数据目录 `MelodyStory/projects/`；注册表位于该数据目录根部，仅保存本机路径映射。备份容器不依赖原机器绝对路径。

## 常用命令

在仓库根目录：

| 目的 | 命令 |
|---|---|
| 安装/同步 Python 3.13 环境 | `uv sync --directory services/ai-service` |
| Python 测试 | `uv run --directory services/ai-service pytest` |
| 前端类型检查 | `npm run typecheck` |
| 前端单元测试 | `npm test` |
| 前端生产构建 | `npm run build` |
| Rust 检查 | `cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml` |
| Rust 测试 | `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` |
| 真实桌面开发 | `npm run tauri -- dev` |
| 浏览器界面预览 | `npm run dev` |

如机器的全局 `uv` 缓存不可写，可设置 `UV_CACHE_DIR` 指向可写目录。依赖解析需要联网；装好锁文件后可使用离线缓存。

## 配置

### Rust / Tauri

| 变量 | 默认 | 说明 |
|---|---|---|
| `MELODYSTORY_DATA_DIR` | 系统本地应用数据目录下 `MelodyStory` | 注册表、托管项目、备份与服务状态根目录 |
| `MELODYSTORY_AI_URL` | 未设置 | 设置后连接既有服务，不再自动启动 |
| `MELODYSTORY_SERVICE_TOKEN` | 每次随机 UUID | 与 AI 服务共享的会话凭证 |
| `MELODYSTORY_AUTO_START_SERVICE` | `1` | 设为 `0` 禁止自动启动 |
| `MELODYSTORY_PYTHON` | `.venv` 解释器 | 指定的 Python 3.13 可执行文件 |

### Python AI 服务

| 变量 | 默认 | 说明 |
|---|---|---|
| `MELODYSTORY_SERVICE_TOKEN` | 未设置 | 未设置时仅适合无认证本地开发；桌面核心始终设置 |
| `MELODYSTORY_STATE_DIR` | `.runtime` | 服务任务缓存与状态目录；不存项目主数据 |
| `MELODYSTORY_FFMPEG` / `MELODYSTORY_FFPROBE` | `ffmpeg` / `ffprobe` | 媒体程序路径 |
| `MELODYSTORY_MAX_WORKERS` | `2` | 异步任务并发上限 |
| `MELODYSTORY_TASK_TIMEOUT_SECONDS` | `1800` | 单个 Python 后台任务的执行上限；超时后取消任务并终止其媒体子进程 |
| `MELODYSTORY_AI_PORT` | `8765` | `melodystory-ai` 入口端口；桌面自动启动时会显式传端口 |

## 桌面命令与 HTTP 接口

Tauri 命令返回统一信封 `{ success, request_id, data, error }`，命令参数采用 snake_case。主要命令：

- 项目：`project_create`、`project_list`、`project_open`、`project_update`、`project_delete`、`project_backup`、`project_restore`。
- 版本：`version_list`、`version_restore`。
- 素材与分析：`audio_import`、`lyrics_import`、`lyrics_get`、`analysis_start`、`analysis_update`、`asset_path`、`reference_asset_import`。
- 创作：`story_generate/update/approve`、`visual_generate`、`visual_bible_update/approve`、`storyboard_generate/approve`、`shot_update/reorder/duplicate/delete`。
- 增量更新：`impact_analyze`、`impact_regenerate`。
- 生成：`shot_image_generate`、`shot_video_generate`。
- 任务：`task_list/get/logs/cancel/retry`。
- 剪辑：`timeline_auto_build/get/save`、`export_create`。
- 系统：`model_list`、`model_get`、`model_register`、`model_update`、`model_remove`、`model_test`、`model_capabilities`、`model_load`、`model_unload`、`model_status`、`system_resources`、`service_status`。

Python 服务统一前缀 `/api/v1`，提供健康/资源、音乐分析、故事、Visual Bible、分镜、图片/视频任务、任务查询/取消/重试、模型列表与成片渲染。WebSocket `/api/v1/events` 推送任务事件和心跳。更完整的协议设计见 [docs/API.md](docs/API.md)。

## 测试与已验证结果

本次交付实际运行并通过：

| 检查 | 结果 | 覆盖重点 |
|---|---|---|
| `uv run --offline pytest` | **15 passed** | 合成 120 BPM 音频分析、LRC/SRT/纯文本、越界 LRC 过滤、非零源时间裁剪、重复导出唯一文件、鉴权与 Schema、失败任务重试、任务超时与子进程清理、持久化日志、完整音乐→故事→视觉→分镜→图片→视频→MP4 渲染、OpenAI 兼容文本模型注册/测试/调用/凭证隔离 |
| `cargo test --offline` | **22 passed** | 数据目录约定、项目创建、SQLite/目录持久化、v1→v2 外键迁移、重启后打开与待恢复任务快照、歌词恢复、分析校准与明细表事务写回、故事/视觉完整编辑与关联表同步、WAL 一致快照、备份清单与篡改检测、归档恢复、歌词字幕生成与导出载荷、TS↔Rust 契约、依赖影响与锁定保护、时间轴重叠和锁定校验、版本恢复连续性、任务结果幂等与溯源 |
| Vitest | **21 passed** | 解锁/锁定时移动裁剪、左右裁剪与源时间同步、唯一 ID 拆分、单轨邻接边界、字幕编辑区间、拍点吸附、时间码取整、浏览器 mock 的依赖影响范围、锁定保护、任务日志、参考资产、版本恢复、分析/拍点校准与恢复、故事/视觉完整编辑、模型管理、故事参数传递与分镜编排契约 |
| `tsc -b` / Vite build | **通过** | React/TypeScript 严格模式、SCSS 与生产打包 |
| 浏览器人工冒烟 | **通过** | 总览、音乐、故事、视觉、分镜、生成、剪辑页面；批量关键帧状态和模拟成片渲染；依赖影响按角色收窄、锁定镜头排除，以及关键帧/视频选择性重生成任务入队；任务坞可展开查看日志；视觉规范解锁后可登记/替换角色和场景参考图并推进版本；版本历史拒绝恢复锁定故事，解锁后恢复为新草稿且自动保存恢复前快照；分镜工作台可前移/后移、复制拆分与删除并保持连续时间覆盖，宽窄屏无横向溢出 |
| 真实桌面启动冒烟 | **通过** | `cargo run` 启动 Tauri/WebView2 窗口，Rust 自动拉起隐藏的 Python 3.13 Uvicorn 子进程，健康检查返回 `healthy` |

Python 测试中有一条来自上游 Starlette TestClient 的 `httpx` 弃用提示，不影响运行结果。测试会真实调用 FFmpeg 生成小尺寸视频和渲染短 MP4；不需要 FFmpeg 以外的模型或 API Key。

## 目录结构

```text
MelodyStory-AI/
├─ apps/desktop/
│  ├─ src/
│  │  ├─ components/          # 概念画面、媒体表面、通用视觉组件
│  │  ├─ hooks/               # TanStack Query 业务 Hook
│  │  ├─ layout/              # 三栏工作站、任务坞
│  │  ├─ pages/workspace/     # 九个工作区
│  │  ├─ services/desktop/    # Tauri API 封装 + 明确隔离的浏览器 mock
│  │  ├─ stores/              # Zustand 仅保存 UI 状态
│  │  └─ styles/              # SCSS 设计系统与响应式规则
│  └─ src-tauri/
│     └─ src/
│        ├─ commands/         # Tauri 薄命令层
│        ├─ database/         # SQLite schema 与迁移
│        └─ services/         # 项目、服务进程、工作流与持久化
├─ packages/
│  ├─ shared-types/           # Zod 契约与 TS 类型
│  └─ timeline-engine/        # 无 UI 时间轴编辑算法
├─ services/ai-service/
│  ├─ app/                    # FastAPI、音乐、创作、适配器、任务、渲染
│  ├─ tests/                  # 单元与端到端接口测试
│  ├─ pyproject.toml / uv.lock
│  └─ .python-version         # 3.13
├─ resources/                 # 后续模型工作流、提示词预设的预留位置
├─ docs/                      # 产品与工程基线
├─ AGENTS.md                  # 后续开发代理规范
└─ README.md
```

## 扩展模型供应商

1. 在 `services/ai-service/app/adapters.py`（稳定后可拆分为 `adapters/<category>/`）实现 `ModelAdapter.get_capabilities` 与统一提交接口。
2. 只把通用任务协议暴露给业务层；节点 ID、SDK 对象、供应商错误码必须留在适配器内部。
3. 在 `/models` 注册真实能力；路由必须检查分辨率、时长、参考图与本地资源。
4. 云端密钥由系统凭证存储提供引用，不进入 `model_configs`、React、响应体或日志。
5. 输出仍是受控项目目录中的资产；由 Rust 校验路径、计算校验和并登记来源。

真实模型接入后，离线适配器仍应保留，用于开发、回归测试和无 GPU 环境。

## 已知限制

- 当前生成画面为程序化概念帧；它们可用于验证任务、素材、时间轴与渲染，但不等同于 AI 模型输出质量。
- 自动剪辑目前以“不丢镜头、原曲同步、结果可手工调整”为目标；新生成的时间轴会从音乐分析中的歌词建立单字幕轨，并允许逐条修改文本、时间或隐藏整条轨道。尚不支持双语并行字幕、逐字动画和字幕样式模板；导入时本身重叠的 SRT 时间码会保留，手动编辑时则限制在相邻字幕之间。没有复杂的镜头语义质量评分、高级转场或混音。
- 音乐分析是针对首版可编辑结果的信号启发式，不应当作为音乐学意义上的精确转调/结构分析。
- 角色一致性由 Visual Bible、统一提示词、引用 ID、固定特征和已登记的参考图表达；当前离线程序化适配器不读取参考图，参考图嵌入、ControlNet/IP-Adapter 与一致性评分仍需支持相应能力的生成适配器。
- Tauri 当前关闭安装包生成（`bundle.active = false`），且 Python 运行时尚未随安装包分发。开发运行已可编译，生产分发属于后续工作。
- 数据迁移采用版本化入口，目前数据库 schema 为 v2；未来迁移必须追加，不能改写已发布迁移。

后续开发请先阅读 [AGENTS.md](AGENTS.md)。
