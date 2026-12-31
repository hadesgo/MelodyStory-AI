# MelodyStory AI
# 系统架构设计文档（ARCHITECTURE）

**版本：** V1.0  
**适用产品：** MelodyStory AI  
**目标平台：** Windows 11  
**架构原则：** 模块化、分层、模型无关、本地优先、可扩展、任务持久化

---

# 1. 架构目标

系统必须支持一套完整的 AI MV 创作工作流：

歌曲导入 → 音乐分析 → 歌词理解 → 故事创作 → 视觉设计 → 分镜生成 → 图片/视频生成 → 智能剪辑 → 视频导出。

架构必须解决以下问题：

1. 前端、桌面核心和 AI 服务职责清晰。
2. AI 模型可以随时替换。
3. 本地模型和云端模型可以统一调度。
4. 长时间生成任务不会阻塞界面。
5. 项目和任务状态能够持久化。
6. 失败后可以恢复和重试。
7. 用户修改内容后可以进行增量重生成。
8. 后续可以增加新的创作能力，而不需要重构整个系统。

# 2. 总体架构

采用四层架构。

```text
┌────────────────────────────────────────────┐
│                Presentation                │
│                                            │
│       Tauri 2 + React 19 + TypeScript      │
│                                            │
│ 项目管理 / 音乐分析 / 故事 / 视觉 / 分镜   │
│ 视频生成 / 时间轴 / 模型管理 / 导出       │
└─────────────────────┬──────────────────────┘
                      │ Tauri Commands / Events
┌─────────────────────▼──────────────────────┐
│                 Desktop Core               │
│                    Rust                    │
│                                            │
│ 项目管理 / 数据库 / 任务管理 / 进程管理    │
│ 文件管理 / 系统资源 / 事件转发 / 权限      │
└─────────────────────┬──────────────────────┘
                      │ HTTP / WebSocket
┌─────────────────────▼──────────────────────┐
│                  AI Service                 │
│               Python + FastAPI             │
│                                            │
│ Orchestrator / Context Manager             │
│ Music / Lyrics / Story / Visual / Storyboard│
│ Generation / Model Router / Media          │
└─────────────────────┬──────────────────────┘
                      │ Adapter Interfaces
┌─────────────────────▼──────────────────────┐
│                 Model Layer                │
│                                            │
│ Local LLM / Cloud LLM                      │
│ Image Models / Video Models                │
│ Audio Models / ComfyUI                     │
│ FFmpeg / External APIs                     │
└────────────────────────────────────────────┘
```

# 3. 技术栈

## 3.1 桌面前端

- Tauri 2
- React 19
- TypeScript
- Vite
- Sass / SCSS
- Zustand
- TanStack Query
- React Router
- Zod

样式规范：

- 全局样式使用 SCSS。
- 业务组件优先使用 CSS Modules。
- 使用 CSS Variables 实现主题切换。
- 不引入 Tailwind CSS。
- UI 组件采用可组合、自主维护的设计体系。

## 3.2 Rust Desktop Core

负责桌面应用基础能力：

- 应用生命周期。
- 项目文件管理。
- SQLite 数据库。
- Python 服务生命周期。
- 子进程管理。
- 任务持久化。
- 系统资源检测。
- Tauri Commands。
- Tauri Events。
- 本地服务安全管理。

Rust 不负责复杂 AI 推理和大规模媒体算法。

## 3.3 Python AI Service

采用 Python + FastAPI。

负责：

- 音乐分析。
- 歌词理解。
- 故事生成。
- Visual Bible 生成。
- 分镜生成。
- AI Agent 编排。
- 模型路由。
- ComfyUI 集成。
- 图片和视频生成。
- AI 质量检测。

## 3.4 媒体处理

使用 FFmpeg 作为核心媒体处理工具。

负责：

- 音频格式转换。
- 音频波形和片段处理。
- 视频裁剪。
- 视频拼接。
- 字幕合成。
- 转场。
- 调色。
- 音画同步。
- 最终渲染。

媒体处理接口独立设计，避免将 FFmpeg 命令散落在各业务模块。

当前 v0.5 的成片渲染集中在 `services/ai-service/app/renderer.py`：Rust 只提交经过项目路径校验的严格 `RenderRequest`，Python 负责补齐空隙、归一化帧率/画布、拼接硬切、用 `xfade` 合成入点转场、写入软字幕并限制总时长。时间轴建议由 Rust 的 `services/edit_planner.rs` 根据最新持久化快照或编辑器传入的只读草稿计算，属于纯业务规则，不依赖模型供应商；草稿不会落库，锁定判断仍由 Rust 结合项目数据库完成，FFmpeg 不参与编辑决策。

# 4. 工程目录

```text
MelodyStoryAI/
├── apps/
│   └── desktop/
│       ├── src/
│       │   ├── app/
│       │   ├── pages/
│       │   ├── components/
│       │   ├── features/
│       │   │   ├── projects/
│       │   │   ├── music-analysis/
│       │   │   ├── story-editor/
│       │   │   ├── visual-director/
│       │   │   ├── storyboard/
│       │   │   ├── video-generation/
│       │   │   ├── timeline/
│       │   │   ├── model-manager/
│       │   │   └── export/
│       │   ├── stores/
│       │   ├── services/
│       │   ├── hooks/
│       │   ├── types/
│       │   └── styles/
│       └── src-tauri/
│           ├── src/
│           │   ├── commands/
│           │   ├── services/
│           │   ├── process/
│           │   ├── events/
│           │   ├── database/
│           │   ├── models/
│           │   └── lib.rs
│           └── capabilities/
│
├── packages/
│   ├── shared-types/
│   ├── project-schema/
│   ├── ui/
│   └── timeline-engine/
│
├── services/
│   ├── ai-service/
│   │   ├── app/
│   │   ├── api/
│   │   ├── orchestrator/
│   │   ├── context/
│   │   ├── music/
│   │   ├── lyrics/
│   │   ├── story/
│   │   ├── visual/
│   │   ├── storyboard/
│   │   ├── generation/
│   │   ├── adapters/
│   │   │   ├── llm/
│   │   │   ├── image/
│   │   │   ├── video/
│   │   │   ├── audio/
│   │   │   └── comfyui/
│   │   ├── schemas/
│   │   ├── prompts/
│   │   └── tests/
│   │
│   └── media-service/
│       ├── audio/
│       ├── video/
│       ├── timeline/
│       ├── render/
│       └── tests/
│
├── resources/
│   ├── prompts/
│   ├── workflows/
│   ├── presets/
│   └── templates/
│
├── docs/
│   ├── PRD.md
│   ├── ARCHITECTURE.md
│   ├── DATA_MODEL.md
│   ├── API.md
│   └── DEVELOPMENT_PLAN.md
│
├── package.json
├── package-lock.json
└── README.md
```

# 5. 模块职责

## 5.1 React 前端

前端只负责：

- 用户交互。
- 数据展示。
- 页面路由。
- 本地 UI 状态。
- 请求和缓存管理。
- 操作反馈。
- 时间轴交互。

前端不直接调用 AI 模型，不直接管理 Python 进程，也不直接操作项目数据库。

## 5.2 Rust 核心层

Rust 是桌面应用的控制中心。

核心模块：

### ProjectManager

负责项目创建、打开、保存、关闭、备份和恢复。

### DatabaseManager

负责数据库连接、迁移、事务和数据访问。

### ProcessManager

负责启动、停止和监控 Python AI Service、ComfyUI 等子进程。

### TaskManager

负责任务持久化、任务状态、取消、重试和恢复。

### ResourceManager

负责 GPU、内存、磁盘空间和系统资源检测。

### EventManager

负责将后台任务进度和状态转发到前端。

## 5.3 Python AI Service

### Orchestrator

管理完整创作流程和任务依赖。

### Context Manager

负责项目级、故事级、视觉级和镜头级上下文检索。

### Music Analyzer

负责歌曲结构、节拍、歌词时间轴和情绪分析。

### Story Engine

负责故事创作和故事版本管理。

### Visual Engine

负责 Visual Bible、角色、场景和道具设计。

### Storyboard Engine

负责分镜生成、镜头规划和镜头关联。

### Generation Engine

负责图片、视频模型调用。

### Model Router

按任务需求、模型能力、质量档位、单任务费用上限、部署位置和本机显存选择模型。路由只在显式选择模型或明确传入质量档位时触发；候选必须已启用、已通过连接加载并满足生成模式、尺寸、时长、反向提示词与种子支持限制。同档候选优先本地模型，其次比较档位接近度、估价和预计延迟；没有合格候选或超出费用上限时返回稳定错误，不降级档位，也不静默切换成本地程序化引擎。未登记估价不能绕过预算限制。路由决定和实际模型来源随任务结果保存，供应商估价元数据不得当成真实账单。Python 服务负责运行期路由与模型调用，Rust 仍负责校验请求、持久化任务与项目结果。

### Quality Evaluator

负责生成结果质量检查和连续性检查。

# 6. 通信架构

## 6.1 前端与 Rust

使用 Tauri Commands 和 Events。

Command 用于：

- 创建项目。
- 打开项目。
- 保存数据。
- 创建任务。
- 取消任务。
- 查询任务状态。
- 获取系统资源。

Event 用于：

- 任务状态变化。
- 任务进度变化。
- 服务状态变化。
- 生成结果通知。
- 渲染进度。
- 错误通知。

## 6.2 Rust 与 Python

采用本地 HTTP + WebSocket。

HTTP 用于：

- 服务健康检查。
- 创建 AI 任务。
- 查询任务。
- 获取任务结果。
- 取消任务。
- 模型能力查询。

WebSocket 用于：

- 任务进度。
- 实时状态。
- 生成过程通知。
- 服务日志。

Rust 负责服务生命周期和安全边界。

Python 不应直接成为前端可任意访问的公共服务。

## 6.3 通信约束

所有请求必须携带：

- request_id
- project_id
- task_id（任务相关请求）
- protocol_version

所有响应必须包含：

- success
- data
- error
- request_id

# 7. AI 任务架构

## 7.1 任务模型

任务必须独立于 HTTP 请求生命周期。

任务创建后，立即保存到数据库。

任务执行过程：

Created → Queued → Running → Completed / Failed / Cancelled。

任务可以有：

- 父任务。
- 子任务。
- 前置依赖。
- 优先级。
- 进度。
- 重试次数。
- 超时。
- 输出资产。

## 7.2 任务执行器

采用异步任务执行架构。

禁止在 FastAPI 请求处理线程中同步等待完整视频生成。

建议初期使用：

- asyncio。
- 持久化任务表。
- 独立 Worker。
- 本地事件通知。

后续根据并发需求扩展任务队列。

## 7.3 任务恢复

应用重新启动后：

1. Rust 检查未完成任务。
2. 查询任务最后状态。
3. 对可恢复任务进行恢复。
4. 对不可恢复任务标记为待重试或失败。
5. 校验已有输出文件。
6. 防止重复生成和重复写入。

桌面提交任务时把本地任务 ID 作为 `Idempotency-Key`，Python 在执行前持久化幂等映射。恢复时优先查询既有远端 ID；缺少远端 ID 则用相同键重新提交，服务返回原任务而不是新建。取消是条件状态转换：远端未确认停止时返回 `TASK_CANCEL_FAILED`，完成结果不会被迟到的取消覆盖。

# 8. 模型适配架构

所有模型通过 Adapter 接口接入。

禁止业务模块直接依赖某个具体模型的 SDK。

模型接口分为：

- LLMAdapter。
- ImageAdapter。
- VideoAdapter。
- AudioAdapter。
- EmbeddingAdapter。

每个适配器必须提供：

- 能力描述。
- 输入验证。
- 参数转换。
- 任务提交。
- 任务查询。
- 任务取消（若支持）。
- 结果标准化。
- 错误映射。

Model Router 根据任务需求选择适配器。

模型选择必须考虑：

1. 能力是否匹配。
2. 输出质量。
3. 参考图支持。
4. 角色一致性能力。
5. 显存需求。
6. 执行速度。
7. 成本。
8. 用户设置。

# 9. ComfyUI 集成

ComfyUI 作为外部生成服务。

当前 V0.4 由 `services/ai-service/app/comfy.py` 实现 HTTP 适配，业务层只传已注册 `model_id` 和通用生成请求：

1. 模型注册表保存非敏感连接信息、模型类型与可选 API 格式工作流；密钥只保存环境变量名。
2. 图像模型未提供工作流时使用标准 Checkpoint 图；视频模型必须显式提供图，节点包和模型选择留在外部工作流中。
3. 适配器按模型类型执行不同占位符白名单，拒绝未知、跨类型、未闭合占位符、超大图与非对象节点；工作流是否包含 `source_image` 决定其唯一视频模式。每次提交把渲染后工作流的 SHA-256 写入结果。
4. 图生视频先验证源关键帧大小、Pillow 解码、尺寸与实际格式，再以安全文件名上传到 `/upload/image`，随后连同 `prompt` 提交到 `/prompt`。
5. 统一适配器执行器轮询 `/history/{prompt_id}` 与 `/queue`，映射 queued/running/completed/failed/cancelled；取消前先确认目标是否位于 `queue_running`，只对真正运行的目标调用全局 `/interrupt`，排队项仅做队列删除。
6. 结果通过 `/view` 下载到项目受控目录并限制字节数；图像校验 PNG/JPEG/WebP 文件头、尺寸上限与 Pillow 解码，视频校验 MP4/WebM 文件头并用 FFprobe 获取实际尺寸、时长、帧率与编码白名单，之后才返回 Rust 登记。
7. 外部 HTTP 客户端拒绝重定向；外部模型失败、超时或输出无效不会回退为本地程序化成功。

Rust 仍是任务状态、输出资产与路径校验的权威入口。业务页面不接触 ComfyUI 节点结构、端点或凭证。ComfyUI WebSocket 细粒度采样进度、工作流文件导入/导出与按供应商预算路由属于后续增强；当前通过任务状态轮询提供稳定的阶段进度。

# 10. 项目数据与文件

SQLite 保存结构化业务数据。

文件系统保存媒体文件。

禁止将大型视频、图片和音频二进制直接存入 SQLite。

每个资产都需要：

- asset_id
- project_id
- asset_type
- relative_path
- mime_type
- file_size
- checksum
- created_at
- metadata

路径使用项目相对路径。

项目迁移时不能依赖原机器的绝对路径。

# 11. 前端状态架构

Zustand 管理：

- 当前项目。
- 当前工作区。
- 当前选中对象。
- UI 面板状态。
- 时间轴交互状态。
- 用户临时编辑状态。

TanStack Query 管理：

- 项目数据。
- 音乐分析数据。
- 故事数据。
- 分镜数据。
- 任务列表。
- 模型列表。
- 资产信息。

服务端数据和临时 UI 状态必须分离。

时间轴大量数据采用虚拟化和 Canvas 等高性能渲染方式。

# 12. 安全架构

- 本地服务绑定 localhost。
- 启动时生成随机会话凭证。
- 前端只能通过受控 Tauri Command 调用本地服务。
- API Key 使用安全存储方案。
- 日志不得记录明文密钥。
- 文件访问必须限制在授权目录。
- 云端调用必须遵循用户配置。
- 外部工作流和模型文件必须进行来源与许可证检查。

# 13. 部署架构

开发环境：

- Tauri 桌面程序。
- Python 开发环境。
- 独立 ComfyUI 环境。
- 外部模型文件。
- FFmpeg。

正式发布：

- Tauri 安装包。
- 独立 Python 运行时或打包后的 AI Service。
- 独立模型运行环境。
- ComfyUI 运行环境。
- FFmpeg。
- 模型下载和管理组件。

模型权重不应默认打入安装包。

用户应能够选择模型目录和下载位置。

# 14. 架构约束

1. React 不直接调用模型。
2. Rust 不实现复杂 AI 推理。
3. Python 不负责桌面 UI。
4. 业务逻辑不得依赖特定模型 SDK。
5. 生成任务必须持久化。
6. 所有 AI 结果必须结构化。
7. 所有生成资产必须可以追溯。
8. 用户锁定内容不得自动覆盖。
9. 项目数据必须支持版本迁移。
10. 模块之间必须通过明确接口通信。

**本架构为 MelodyStory AI V1.0 技术实现基线。**
