# MelodyStory AI
# API 接口与通信协议设计（API）

**版本：** V1.0  
**适用范围：** 桌面端、Rust Core、Python AI Service、模型适配器  
**协议版本：** v1  
**技术栈：** Tauri 2 + React 19 + TypeScript + Rust + Python FastAPI

---

# 1. 设计目标

建立统一的应用内部通信协议。

必须满足：

1. React 与 Rust 之间通过 Tauri Commands 通信。
2. Rust 与 Python 之间通过 HTTP + WebSocket 通信。
3. 所有 AI 长任务采用异步任务机制。
4. 所有任务必须持久化。
5. 所有接口具有统一的数据结构。
6. 所有 AI 输出必须经过结构校验。
7. 支持任务取消、重试和恢复。
8. 支持接口版本管理。
9. 支持本地模型和云端模型统一接入。
10. 支持后续第三方插件扩展。

# 2. 通信架构

```text
React 19
   │
   │ Tauri Commands / Events
   ▼
Rust Desktop Core
   │
   ├── SQLite
   ├── Project Manager
   ├── Task Manager
   ├── Process Manager
   │
   │ HTTP / WebSocket
   ▼
Python FastAPI
   │
   ├── Orchestrator
   ├── Music Engine
   ├── Story Engine
   ├── Visual Engine
   ├── Storyboard Engine
   ├── Generation Engine
   │
   ▼
Model Adapters
   │
   ├── Local LLM
   ├── Cloud LLM
   ├── Image Models
   ├── Video Models
   ├── Audio Models
   └── ComfyUI
```

# 3. 统一协议规范

## 3.1 基础字段

所有请求使用统一协议头：

```json
{
  "protocol_version": "v1",
  "request_id": "uuid",
  "project_id": "uuid",
  "timestamp": "2026-12-30T06:00:00Z"
}
```

任务相关请求还需要：

```json
{
  "task_id": "uuid"
}
```

## 3.2 统一响应

成功响应：

```json
{
  "success": true,
  "request_id": "uuid",
  "data": {},
  "error": null
}
```

失败响应：

```json
{
  "success": false,
  "request_id": "uuid",
  "data": null,
  "error": {
    "code": "MODEL_UNAVAILABLE",
    "message": "模型不可用",
    "details": {}
  }
}
```

## 3.3 错误码

| 错误码 | 说明 |
|---|---|
| INVALID_REQUEST | 请求参数错误 |
| INVALID_SCHEMA | 数据结构校验失败 |
| PROJECT_NOT_FOUND | 项目不存在 |
| TASK_NOT_FOUND | 任务不存在 |
| TASK_CONFLICT | 任务状态冲突 |
| TASK_CANCELLED | 任务已取消 |
| TASK_TIMEOUT | 任务执行超过配置时限，已终止并释放媒体子进程 |
| TASK_INTERRUPTED | 服务关闭或重启中断了未完成任务，可重新创建或重试 |
| MODEL_UNAVAILABLE | 模型不可用 |
| MODEL_TIMEOUT | 模型调用超时 |
| RESOURCE_INSUFFICIENT | 资源不足 |
| FILE_NOT_FOUND | 文件不存在 |
| FILE_INVALID | 文件格式错误 |
| STORAGE_ERROR | 存储错误 |
| SERVICE_UNAVAILABLE | 服务不可用 |
| INTERNAL_ERROR | 内部错误 |

# 4. Tauri Commands

Rust 是桌面端唯一业务数据持久化入口。

React 不直接操作 SQLite，也不直接访问 Python 服务。

## 4.1 项目管理接口

| Command | 参数 | 功能 |
|---|---|---|
| project_create | ProjectCreateInput | 创建项目 |
| project_open | project_id | 打开项目 |
| project_close | project_id | 关闭项目 |
| project_list | ProjectQuery | 获取项目列表 |
| project_update | ProjectUpdateInput | 更新项目 |
| project_delete | project_id | 删除项目 |
| project_backup | project_id | 备份项目 |
| project_restore | backup_path | 恢复项目 |
| version_list | project_id, entity_type? | 查询可恢复的故事、视觉规范、镜头与时间轴历史快照 |
| version_restore | project_id, version_id | 将历史快照恢复为新草稿版本，并保存恢复前状态 |

创建项目：

```typescript
interface ProjectCreateInput {
  name: string;
  description?: string;
  projectPath: string;
  settings: ProjectSettings;
}

interface ProjectSettings {
  aspectRatio: "16:9" | "9:16" | "1:1" | "custom";
  width: number;
  height: number;
  fps: number;
  visualStyle?: string;
}
```

## 4.2 音频管理接口

| Command | 功能 |
|---|---|
| audio_import | 导入音频 |
| audio_get_info | 获取音频信息 |
| audio_get_waveform | 获取波形数据 |
| audio_remove | 移除音频 |
| lyrics_import | 导入歌词 |
| lyrics_update | 修改歌词 |
| lyrics_get | 获取歌词 |
| reference_asset_import | 导入并登记角色或场景主参考图，追加 Visual Bible 版本 |

## 4.3 创作数据接口

| Command | 功能 |
|---|---|
| analysis_get | 获取音乐分析 |
| analysis_update | 更新分析数据 |
| story_generate | 按音乐分析创建故事生成任务，可显式选择已注册文本模型 |
| story_rewrite | 只重写故事的一个部分并保存为新草稿版本 |
| story_get | 获取故事 |
| story_update | 修改故事 |
| story_approve | 审核通过并锁定故事 |
| story_versions | 获取故事版本 |
| visual_bible_get | 获取视觉规范 |
| visual_bible_update | 修改视觉规范 |
| storyboard_get | 获取分镜 |
| storyboard_update | 修改分镜 |
| shot_get | 获取镜头 |
| shot_update | 修改镜头 |
| shot_regenerate | 提交单镜头重生成任务；保持镜头 ID、顺序和时间槽，锁定镜头拒绝 |
| shot_reorder | 重排镜头并把内容移动到目标时间槽 |
| shot_duplicate | 复制镜头并拆分原镜头时长 |
| shot_delete | 删除未锁定镜头并扩展相邻镜头保持覆盖 |
| asset_list | 获取资产 |
| asset_get | 获取资产详情 |

## 4.4 任务管理接口

| Command | 功能 |
|---|---|
| task_create | 创建任务 |
| task_get | 查询任务 |
| task_logs | 查询项目数据库中的执行日志 |
| task_list | 查询任务列表 |
| task_cancel | 取消任务 |
| task_retry | 重试任务 |
| task_resume | 恢复任务 |
| task_delete | 删除任务记录 |

## 4.5 模型管理接口

| Command | 功能 |
|---|---|
| model_list | 获取模型列表 |
| model_get | 获取模型详情 |
| model_register | 注册模型 |
| model_update | 修改模型配置 |
| model_remove | 移除模型配置 |
| model_test | 测试模型 |
| model_load | 加载模型 |
| model_unload | 卸载模型 |
| model_get_status | 获取模型状态 |
| model_get_capabilities | 获取模型能力 |

## 4.6 时间轴接口

| Command | 功能 |
|---|---|
| timeline_get | 获取时间轴 |
| timeline_create | 创建时间轴 |
| timeline_update | 更新时间轴 |
| timeline_save | 保存时间轴 |
| timeline_add_clip | 添加片段 |
| timeline_remove_clip | 删除片段 |
| timeline_move_clip | 移动片段 |
| timeline_split_clip | 拆分片段 |
| timeline_undo | 撤销 |
| timeline_redo | 重做 |

## 4.7 导出接口

| Command | 功能 |
|---|---|
| export_create | 创建导出任务 |
| export_get | 查询导出任务 |
| export_cancel | 取消导出 |
| export_list | 导出历史 |
| export_open_folder | 打开输出目录 |

# 5. Python FastAPI 接口

统一前缀：

`/api/v1`

本地服务必须绑定 localhost，并通过 Rust 管理的会话凭证进行认证。

## 5.1 服务管理

### GET /health

获取服务健康状态。

返回：

```json
{
  "status": "healthy",
  "service": "ai-service",
  "version": "1.0.0",
  "protocol_version": "v1"
}
```

### GET /system/resources

获取系统资源。

返回：

```json
{
  "cpu": {},
  "memory": {
    "total": 0,
    "available": 0
  },
  "gpu": [
    {
      "name": "",
      "vram_total": 0,
      "vram_free": 0,
      "utilization": 0
    }
  ]
}
```

## 5.2 音乐分析接口

### POST /projects/{project_id}/music/analyze

创建音乐分析任务。

请求：

```json
{
  "audio_asset_id": "uuid",
  "options": {
    "detect_structure": true,
    "detect_beats": true,
    "detect_emotion": true,
    "analyze_lyrics": true
  }
}
```

返回：

```json
{
  "task_id": "uuid",
  "status": "queued"
}
```

### GET /music/analysis/{analysis_id}

获取音乐分析结果。

返回内容：

- Audio Metadata
- BPM
- Beat Map
- Song Sections
- Lyrics
- Emotion Curve
- Lyric Understanding（主题、视角、人物关系、时空、情绪变化、意象、隐喻、冲突、结局倾向、原文依据、来源与置信度）
- Analysis Confidence

### PATCH /music/analysis/{analysis_id}

修改分析结果。

用于用户手动校准歌曲结构和节拍信息。

### POST /media/probe

内部桌面控制接口，仅由 Rust 在音频导入时调用：传入桌面用户选择的 `audio_path`，返回 `duration`、`sample_rate`、`channels`、`format` 与 `codec`。Rust 在复制原文件前完成探测，并把结果写入 `assets.duration`、`assets.metadata_json.audio_probe` 与 `audio_sources`，使元数据在音乐分析前即可用。

## 5.3 故事创作接口

### POST /projects/{project_id}/stories/generate

请求：

```json
{
  "analysis_id": "uuid",
  "narrative_mode": "imagery_expansion",
  "story_style": "cinematic",
  "story_options": {
    "ending_type": "flexible",
    "character_count": "auto",
    "allow_dialogue": false
  },
  "candidate_count": 1,
  "model_id": null
}
```

`candidate_count` 当前只接受 `1`。`model_id` 为 `null`/省略时明确使用本地可复现规则引擎 `local-procedural-v1`；传入已注册文本模型 ID 时，模型必须已通过 `model_load` 连接并加载。服务发送完整歌词原文、音乐结构与歌词理解上下文，并要求模型返回受控 `StoryPlan`。服务负责分配人物、事件 ID 与音乐时间槽。模型缺失、未加载、停用、凭证缺失、HTTP 重定向、请求失败、非 JSON 或结构越界会令任务失败，不会回退到本地结果。任务结果中的 `generation_meta` 记录 `engine`、`model_id` 与提示词/输出契约版本。

返回：

```json
{
  "task_id": "uuid",
  "status": "queued"
}
```

### GET /stories/{story_id}

获取故事内容。

### PATCH /stories/{story_id}

修改故事。

### POST /stories/{story_id}/approve

确认故事版本。

### POST /projects/{project_id}/stories/rewrite

只重写当前故事的一个部分，返回 `task_id`；完成后 Rust 把整个新草稿写回同一故事 ID，并先保存旧版本快照。已锁定故事必须先解锁。

请求：

```json
{
  "story": {"id": "uuid", "version": 2},
  "analysis": {"id": "uuid"},
  "section": "synopsis",
  "instruction": "减少解释，让主角在高潮处主动作出选择",
  "model_id": null
}
```

`story` 与 `analysis` 为完整的受校验模型；`section` 支持：

- 标题、主题、一句话故事、故事梗概。
- 人物。
- 叙事事件。
- 冲突。
- 转折。
- 高潮。
- 结局。
- 音乐映射。

本地引擎使用确定性变体且不接受非空 `instruction`，传入补充要求返回 `INVALID_REQUEST`，避免记录未实际执行的指令；注册文本模型会消费补充要求，仍按 `StoryPlan` 输出，但服务只合并目标字段。人物与事件数量/ID、事件时间槽以及 `music_mapping` 的稳定引用不能被局部重写破坏；不满足约束返回 `INVALID_SCHEMA`。上游错误沿用 `MODEL_UNAVAILABLE`、`MODEL_TIMEOUT` 与 `TASK_CONFLICT`。

## 5.4 Visual Bible 接口

### POST /projects/{project_id}/visual-bibles/generate

生成视觉规范。

请求：

```json
{
  "story_id": "uuid",
  "style": {
    "primary": "anime",
    "secondary": "cinematic",
    "description": ""
  },
  "consistency_level": "high"
}
```

### GET /visual-bibles/{id}

获取视觉规范。

### PATCH /visual-bibles/{id}

修改视觉规范。

### POST /visual-bibles/{id}/approve

确认视觉规范。

## 5.5 分镜接口

### POST /projects/{project_id}/storyboards/generate

请求：

```json
{
  "story_id": "uuid",
  "visual_bible_id": "uuid",
  "target_shot_count": 40,
  "shot_density": "balanced",
  "music_driven": true
}
```

返回：

```json
{
  "task_id": "uuid",
  "status": "queued"
}
```

### GET /storyboards/{id}

获取分镜。

### PATCH /storyboards/{id}

修改分镜。

### POST /storyboards/{id}/approve

确认分镜。

### POST /shots/{shot_id}/regenerate

提交单镜头重生成任务。请求携带当前故事、Visual Bible、音乐分析、镜头快照以及可选的 `instruction`（最多 500 字符）。Python 只重写当前镜头的景别、角度、运镜、动作、构图、情绪、视觉描述、正反向提示词与生成策略；返回结果的 `id`、`storyboard_id`、`shot_code`、`order_index`、`start_time`、`end_time` 必须与原镜头一致。Rust 在事务落库前再次检查镜头锁与角色、场景、故事事件、音乐段落引用，并追加镜头版本快照。

```json
{
  "project_id": "uuid",
  "story": {},
  "visual_bible": {},
  "analysis": {},
  "shot": {},
  "instruction": "低机位并加强雨水反射的暖光"
}
```

返回 `{ "task_id": "uuid", "status": "queued" }`；任务完成后，镜头仍位于原时间槽，状态回到 `draft`，原内容保存在 `project_versions`。

## 5.6 图片生成接口

### POST /shots/{shot_id}/images/generate

请求：

```json
{
  "model_id": "uuid",
  "prompt": "",
  "negative_prompt": "",
  "reference_assets": [],
  "parameters": {
    "width": 1024,
    "height": 1024,
    "seed": -1
  }
}
```

返回任务 ID。

## 5.7 视频生成接口

### POST /shots/{shot_id}/videos/generate

请求：

```json
{
  "model_id": "uuid",
  "generation_mode": "image_to_video",
  "prompt": "",
  "reference_assets": [],
  "parameters": {
    "duration": 5,
    "fps": 24,
    "resolution": "720p"
  }
}
```

具体参数由模型适配器根据模型能力进行验证和转换。

## 5.8 模型管理接口

### GET /models

获取模型列表。

### GET /models/{model_id}

获取模型详情。

### POST /models/register

注册模型。

### POST /models/{model_id}/test

测试模型连接和能力。

### POST /models/{model_id}/load

通过 `/models` 验证地址与凭证，并把外部文本模型标记为已加载。注册模型不会自动加载；故事生成和局部重写只接受已加载且启用的模型。每次 Python 服务重启后需要重新加载外部模型，避免在未验证连接状态时静默调用。

### POST /models/{model_id}/unload

卸载外部模型。后续新提交的后台任务会返回 `MODEL_UNAVAILABLE`；卸载前已经进入模型适配器的 HTTP 调用可能最多运行到适配器超时，并按其正常结果或错误结束。

模型适配器不跟随 HTTP 重定向。注册、测试、加载和故事调用只要收到 `3xx` 就按 `MODEL_UNAVAILABLE` 失败，Bearer 凭证不会发送到重定向目标。

### GET /models/{model_id}/capabilities

获取模型能力。

## 5.9 生成任务接口

### GET /tasks/{task_id}

获取任务状态。

任务响应包含 `timeout_seconds` 与按时间顺序排列的 `logs`。每条日志提供稳定 `id`、`level`、`message`、`stage`、`progress` 和 UTC `created_at`；桌面端同步时按日志 `id` 幂等写入项目数据库。

### POST /tasks/{task_id}/cancel

取消任务。

### POST /tasks/{task_id}/retry

重新执行任务。

### GET /tasks

查询任务列表。

支持按以下字段过滤：

- project_id
- task_type
- status
- model_id

# 6. WebSocket 事件协议

连接地址：

`ws://127.0.0.1:{port}/api/v1/events`

## 6.1 连接认证

连接必须携带有效会话凭证。

凭证不能写入日志，也不能通过不安全的 URL 查询参数传输。

## 6.2 事件统一结构

```json
{
  "event_id": "uuid",
  "event_type": "task.progress",
  "protocol_version": "v1",
  "project_id": "uuid",
  "task_id": "uuid",
  "timestamp": "2026-12-30T06:00:00Z",
  "sequence": 12,
  "data": {}
}
```

## 6.3 事件类型

| 事件 | 说明 |
|---|---|
| service.ready | 服务启动完成 |
| service.error | 服务错误 |
| task.created | 任务创建 |
| task.queued | 任务进入队列 |
| task.started | 任务开始 |
| task.progress | 任务进度 |
| task.completed | 任务完成 |
| task.failed | 任务失败 |
| task.cancelled | 任务取消 |
| asset.created | 新资产生成 |
| review.required | 需要用户审核 |
| model.loaded | 模型加载完成 |
| model.unloaded | 模型卸载 |
| system.resource | 系统资源变化 |

## 6.4 任务进度事件

```json
{
  "event_type": "task.progress",
  "task_id": "uuid",
  "data": {
    "progress": 45,
    "stage": "generating",
    "message": "正在生成画面",
    "current_step": 45,
    "total_steps": 100
  }
}
```

## 6.5 断线恢复

WebSocket 断开不能导致任务丢失。

重新连接后：

1. 前端重新订阅当前项目任务。
2. Rust 查询最新任务状态。
3. 返回任务当前快照。
4. 后续接收实时事件。

事件 ID 和 sequence 用于检测重复和遗漏。

任务状态查询结果始终是最终权威数据，事件只负责实时通知。

# 7. 任务协议

## 7.1 任务统一结构

```typescript
interface GenerationTask {
  id: string;
  projectId: string;
  parentTaskId?: string;
  taskType: string;
  status:
    | "created"
    | "queued"
    | "running"
    | "completed"
    | "failed"
    | "cancelled";
  progress: number;
  modelId?: string;
  inputAssets: string[];
  outputAssets: string[];
  retryCount: number;
  error?: TaskError;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
}
```

## 7.2 任务执行规范

- 任务创建后立即持久化。
- 任务必须拥有唯一 ID。
- 任务必须有明确输入。
- 任务必须有明确输出。
- 任务状态必须单向推进，重试时建立新的执行尝试记录。
- 任务失败不能删除输入。
- 任务取消必须尽可能通知底层模型。
- 任务结果必须进行文件完整性检查。

## 7.3 任务依赖

支持父子任务。

例如：

```text
MV Creation
 ├── Music Analysis
 ├── Story Generation
 ├── Visual Bible
 ├── Storyboard
 │    ├── Shot 001
 │    │    ├── Keyframe
 │    │    └── Video
 │    └── Shot 002
 └── Final Render
```

父任务状态根据子任务执行情况汇总。

不能将所有任务简单视为独立任务。

# 8. 模型适配器协议

所有模型必须实现统一能力接口。

## 8.1 基础能力

```python
class ModelCapabilities:
    model_id: str
    model_type: str
    supported_tasks: list[str]
    supported_inputs: list[str]
    supported_outputs: list[str]
    max_resolution: str | None
    max_duration: float | None
    supports_reference_images: bool
    supports_character_reference: bool
    supports_negative_prompt: bool
    supports_seed: bool
```

## 8.2 统一任务接口

```python
class ModelAdapter:

    async def get_capabilities(self):
        pass

    async def validate_input(self, request):
        pass

    async def submit(self, request):
        pass

    async def get_status(self, task_id):
        pass

    async def cancel(self, task_id):
        pass

    async def get_result(self, task_id):
        pass
```

具体模型不支持的操作必须明确返回不支持，不能伪造成功。

## 8.3 适配器分类

```text
adapters/
├── llm/
├── image/
├── video/
├── audio/
├── embedding/
└── comfyui/
```

# 9. 前端 API 封装

前端禁止在页面中直接调用 Tauri Commands。

统一封装：

```text
src/
└── services/
    ├── desktop/
    │   ├── project-api.ts
    │   ├── music-api.ts
    │   ├── story-api.ts
    │   ├── visual-api.ts
    │   ├── storyboard-api.ts
    │   ├── task-api.ts
    │   ├── model-api.ts
    │   └── timeline-api.ts
    ├── events/
    │   ├── event-client.ts
    │   └── event-types.ts
    └── query/
        └── query-client.ts
```

页面通过业务 Hook 使用接口。

例如：

```typescript
function useProject(projectId: string) {
  return useQuery({
    queryKey: ["project", projectId],
    queryFn: () => projectApi.get(projectId)
  });
}
```

任务进度通过事件更新 Query Cache。

# 10. 数据校验

采用双端校验。

前端：

- TypeScript。
- Zod。

Python：

- Pydantic。
- JSON Schema。

Rust：

- Serde。
- 结构体反序列化。

关键数据必须在进入数据库前校验。

推荐将核心 Schema 独立为共享规范，生成或维护各端类型定义，避免手工定义长期漂移。

# 11. 安全要求

1. AI Service 只允许本地访问。
2. 本地 API 必须认证。
3. 会话凭证随机生成。
4. API Key 不允许传给普通前端页面。
5. 生成文件只能写入授权项目目录或受控临时目录。
6. 外部模型请求必须记录必要审计信息。
7. 日志不得输出明文密钥。
8. 模型返回内容必须视为不可信数据。
9. 用户提示词不得被当成系统指令执行。
10. 项目文件导入必须进行路径校验。

# 12. 接口版本管理

统一采用：

`/api/v1`

协议发生不兼容变化时增加新版本。

新增可选字段优先保持向后兼容。

删除字段、改变字段含义或改变状态语义必须升级协议版本。

# 13. V1.0 接口开发优先级

## P0

- Health。
- Project Create/Open/List。
- Audio Import。
- Music Analyze。
- Story Generate。
- Visual Bible Generate。
- Storyboard Generate。
- Task Create/Get/Cancel。
- WebSocket Events。
- Asset Register。
- Export Create。

## P1

- 角色管理。
- 场景管理。
- 图片生成。
- 视频生成。
- 模型管理。
- 任务重试。
- 版本管理。
- 审核接口。

## P2

- 高级时间轴。
- 增量重生成。
- 质量评估。
- 插件接口。
- 自定义工作流。

# 14. API 验收标准

1. 所有接口均有明确输入和输出 Schema。
2. 所有长任务采用异步执行。
3. 所有任务具有持久化 ID。
4. 任务进度可以实时推送。
5. WebSocket 断开后任务仍可继续。
6. 重新连接后可以恢复任务状态。
7. 模型适配器之间使用统一协议。
8. 前端不直接访问模型服务。
9. 所有关键操作都有错误处理。
10. 所有协议都有版本号。
11. 所有模型输出经过数据校验。
12. API Key 和会话凭证得到保护。

**本文件作为 MelodyStory AI V1.0 内部 API 和通信协议的实施基线。**
