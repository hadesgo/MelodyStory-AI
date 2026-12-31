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
   ├── Cloud LLM / ModelScope API-Inference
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
| TASK_CANCEL_FAILED | 执行器或模型服务未能确认任务已经停止 |
| TASK_TIMEOUT | 任务执行超过配置时限；`details.cancellation_confirmed` 表示远端停止是否得到确认 |
| TASK_INTERRUPTED | 服务关闭或重启中断了未完成任务，可重新创建或重试 |
| MODEL_UNAVAILABLE | 模型不可用 |
| MODEL_TIMEOUT | 模型调用超时 |
| MODEL_BUDGET_EXCEEDED | 满足质量档位的模型缺少估价或估价超过单任务上限；显式模型也执行相同检查 |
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
| project_registry_issues | 无 | 获取无法读取但保留在注册表中的项目诊断 |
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
| shot_image_generate | 提交关键帧任务；可指定已加载图像模型、提示词、反向提示词、尺寸与种子 |
| shot_video_generate | 提交视频任务；可指定已加载视频模型、图生/文生模式、时长、帧率、尺寸与种子 |
| generation_asset_review | 审核生成素材；通过并设为主素材或拒绝，拒绝项保留文件但从后续选择排除 |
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
| timeline_auto_build | 按当前分镜、分析、已审核素材生成新版三轨时间轴 |
| timeline_get | 获取时间轴 |
| timeline_suggest | 按最新或调用方提供的未保存时间轴草稿、BPM、拍点、段落能量与锁定状态返回临时转场建议 |
| timeline_create | 创建时间轴 |
| timeline_update | 更新时间轴 |
| timeline_save | 保存时间轴 |
| timeline_add_clip | 添加片段 |
| timeline_remove_clip | 删除片段 |
| timeline_move_clip | 移动片段 |
| timeline_split_clip | 拆分片段 |
| timeline_undo | 撤销 |
| timeline_redo | 重做 |

当前 v0.5 的桌面界面直接编辑 `timeline_save` 接收的完整时间轴文档；片段移动、裁剪、分割、字幕编辑与撤销/重做先在编辑器中保持可撤销状态，再随保存进入版本历史，因此上表中单独的操作型命令仍属于后续命令粒度扩展。画面片段的 `transition` 为 `{ "type", "duration" }`：`type` 取 `cut/soft_cut/dissolve/fade/wipe_left/slide_left`，`soft_cut` 作为旧数据兼容并规范化为 `cut`；非硬切时长限制为 0–2 秒，且不能长于片段或早于时间轴起点。转场、效果和启用状态都进入片段锁定签名，锁定轨道、片段或镜头不允许被普通保存篡改。

`timeline_suggest` 的可选 `timeline` 参数用于分析编辑器中尚未保存的草稿；缺省时读取最新持久化时间轴。返回 `{ timeline_id, timeline_version, generator: "local-edit-planner-v1", bpm, summary, suggestions[] }`。每条建议包含 `clip_id`、`track_id`、`title`、`reason`、`beat_time`、目标 `transition` 与 `locked`；建议是只读计算结果，不写入 `timeline_json` 或版本表。浏览器 mock 以相同结构返回。桌面剪辑器在转场编辑、拖拽或裁剪后等待输入稳定，再把当前本地快照送入该命令；在结果返回前不展示基于旧快照的建议。

成片渲染仍由 Rust 创建 `final_render` 任务并调用 Python `POST /api/v1/projects/{project_id}/render`。当前请求在视频片段上携带 `transition_type` 与 `transition_duration`，顶层携带 `duration`（时间轴设定的歌曲时长）；渲染器用 `concat` 连接硬切，用 `xfade` 合成淡化、叠化、左擦除或左滑入，并补齐片段之间的空隙和末段到 `duration` 的占位画面。返回结果增加 `transition_count` 供任务与资产元数据追溯。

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

请求（Rust 内部还会补充 `project_dir`、`shot_id` 与 `shot_code`）：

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
  "model_id": null,
  "quality_tier": null,
  "max_cost_usd": null
}
```

`candidate_count` 当前只接受 `1`。`model_id`、`quality_tier` 均为空时明确使用本地可复现规则引擎 `local-procedural-v1`；传入已注册文本模型 ID 时，模型必须已通过 `model_load` 连接并加载。只传 `quality_tier`（`draft`、`standard`、`cinematic`）时，服务只从已启用并加载、质量不低于目标档的注册文本模型中选择，优先本地模型，再比较档位接近度、估价和延迟；没有合格模型时任务失败，不会退回本地规则或降低档位。`max_cost_usd` 范围为 0–1000，对自动路由和显式模型都生效，超过时返回 `MODEL_BUDGET_EXCEEDED`。服务发送完整歌词原文、音乐结构与歌词理解上下文，并要求模型返回受控 `StoryPlan`。服务负责分配人物、事件 ID 与音乐时间槽。模型缺失、未加载、停用、凭证缺失、HTTP 重定向、请求失败、非 JSON 或结构越界会令任务失败，不会回退到本地结果。任务结果中的 `generation_meta` 记录 `engine`、`model_id` 与提示词/输出契约版本；使用自动路由或费用上限时还保存 `routing`。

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
  "model_id": "comfy-uuid、local-procedural-v1，或 null 以启用质量档位路由",
  "quality_tier": "standard",
  "max_cost_usd": 0.25,
  "generation_mode": "text_to_image",
  "prompt": "雨夜站台，暖色逆光",
  "negative_prompt": "水印, 文字",
  "parameters": {
    "width": 1024,
    "height": 1024,
    "seed": -1
  }
}
```

返回任务 ID。`model_id` 指向注册模型时，模型必须已启用并已加载；`model_id` 为空且给出 `quality_tier` 时，服务检查任务类型、`text_to_image`、请求宽高、模型声明的精确支持规格、最大时长、注册最低显存、提示词/种子控制能力和费用上限，只选择质量不低于目标档的模型。候选先按与目标档的接近度排序；同一档位优先本地，再比较估价与延迟。候选为空时失败，不会把高成本档降为草稿档、把请求交给不能执行该规格的模型或静默改用 `local-procedural-v1`。未注册、未加载、停用、凭证缺失、预算超限、服务失败或输出无效都会使任务失败。结果同时写入任务 `result_json` 与资产 `metadata_json`，包含实际 `provider`、`model_id`、`model_version`、尺寸、种子、提示词、参数和 ComfyUI `workflow_sha256`；`result_json.routing` 保存 `policy`、请求档位、选中档位、部署类型、估价、上限和选择理由。

## 5.7 视频生成接口

### POST /shots/{shot_id}/videos/generate

请求：

```json
{
  "model_id": "comfy-uuid、local-procedural-v1，或 null 以启用质量档位路由",
  "quality_tier": "cinematic",
  "max_cost_usd": 1.5,
  "generation_mode": "image_to_video",
  "source_image": "assets/generated/images/S001_abcd.png",
  "prompt": "镜头缓慢推进，雨滴在光里闪烁",
  "negative_prompt": "闪烁, 文字",
  "duration": 4,
  "fps": 24,
  "width": 960,
  "height": 540,
  "parameters": {
    "seed": 42
  }
}
```

`generation_mode` 为 `image_to_video` 时 `source_image` 必填，Rust 只选择当前主关键帧且跳过已拒绝素材；为 `text_to_video` 时可省略 `source_image`。`local-procedural-v1` 仅支持图生视频并会明确拒绝文生视频。自动路由会校验视频工作流声明的 `supported_tasks`、最大时长、最大分辨率，以及声明了列表时的精确 `supported_resolutions` 与 `supported_frame_rates`；不适配请求的模型不会进入候选，也不会先被选中再由适配器报错。ComfyUI 视频工作流必须由 `/models/register` 显式注册；包含 `{{source_image}}` 的工作流只能执行图生视频，不包含该占位符的工作流只能执行文生视频，能力查询与提交校验保持一致。结果必须含 MP4/WebM 容器头，并通过 FFprobe 读取实际尺寸、时长、帧率与编码；仅接受可播放编码白名单（MP4：H.264/AV1，WebM：VP8/VP9/AV1），并在 `routing` 中记录自动选模依据。

## 5.8 模型管理接口

### GET /models

获取模型列表。

### GET /models/{model_id}

获取模型详情。

### POST /models/register

注册外部模型。通用文本模型使用 `adapter_type = "openai_compatible"`、`model_type = "text"`；ModelScope 魔塔 API-Inference 模型使用 `adapter_type = "modelscope"`，按能力登记为 `text`、`image` 或 `video`。魔塔视频模型必须同时给出 `generation_mode = "text_to_video" | "image_to_video"`，非视频模型不得带该字段。ComfyUI 图像与视频模型使用 `adapter_type = "comfyui"`、`model_type = "image" | "video"`。魔塔文本预设示例：

```json
{
  "name": "魔塔 Hy4.1 Flash 故事引擎",
  "provider": "ModelScope 魔塔",
  "model_type": "text",
  "adapter_type": "modelscope",
  "deployment_type": "cloud",
  "endpoint": "https://api-inference.modelscope.cn/v1",
  "model_name": "Tencent-Hunyuan/Hy4.1-flash",
  "credential_env": "MODELSCOPE_API_KEY",
  "enabled": true,
  "quality_tier": "standard",
  "estimated_cost_usd": null
}
```

`credential_env` 只保存环境变量名，服务进程从环境读取 `MODELSCOPE_API_KEY`，响应体和 `models.json` 均不保存真实令牌。魔塔适配器向 `/chat/completions` 发送 `stream = true`，接受 `text/event-stream` 并只拼接 `choices[0].delta.content`；`reasoning_content` 会被忽略，不会进入最终文本、任务结果或日志。仅返回推理而没有最终回答、流内错误、无效 JSON、超过 8 MB 或 HTTP 非成功状态都会明确失败。服务若忽略流式参数并返回 `application/json`，适配器仍按一次完整 Chat Completions 响应解析。模型 ID 必须填写魔塔 API-Inference 当前支持且账号可调用的值，预设不代表平台已保证该模型持续在线或免费配额。

魔塔 AIGC 图像与视频示例：

```json
{
  "name": "魔塔 Qwen-Image 关键帧",
  "provider": "ModelScope 魔塔",
  "model_type": "image",
  "adapter_type": "modelscope",
  "deployment_type": "cloud",
  "endpoint": "https://api-inference.modelscope.cn",
  "model_name": "Qwen/Qwen-Image",
  "credential_env": "MODELSCOPE_API_KEY",
  "enabled": true,
  "generation_mode": null
}
```

```json
{
  "name": "魔塔图生视频",
  "provider": "ModelScope 魔塔",
  "model_type": "video",
  "adapter_type": "modelscope",
  "generation_mode": "image_to_video",
  "deployment_type": "cloud",
  "endpoint": "https://api-inference.modelscope.cn",
  "model_name": "按当前魔塔 AIGC 模型页填写",
  "credential_env": "MODELSCOPE_API_KEY",
  "enabled": true
}
```

魔塔图像适配器只声明 `text_to_image`，将请求的宽高、随机种子、反向提示词及可选 `steps`、`guidance` 转为 `/v1/images/generations` 载荷，并发送 `X-ModelScope-Async-Mode: true`。视频适配器只暴露登记的 `text_to_video` 或 `image_to_video` 能力，向 `/v1/videos/generations` 发送提示词、`size`、整数秒 `duration`、种子及可选参数；图生视频额外发送 `media = [{type: "image", url: "data:image/...;base64,..."}]`，关键帧必须位于项目根目录内、可解码、为 PNG/JPEG/WebP 且不超过 32 MB。项目相对路径、本地绝对路径和原始文件都不会发送给上游。

提交成功后适配器按任务类型携带 `X-ModelScope-Task-Type: image_generation | video_generation` 查询 `/v1/tasks/{task_id}`，后台轮询间隔为 5 秒，避免远端的慢任务被高频状态请求触发限流。图像成功读取 `output_images[0]`，视频成功读取 `outputs.url`；下载地址只接受 HTTPS，本机测试服务可例外使用 loopback HTTP，且下载请求不携带魔塔 Bearer 凭证、不跟随重定向。图像下载上限 32 MB，经 Pillow 重新解码并记录实际宽高；视频下载上限 512 MB，文件头必须是 MP4/WebM，并经 FFprobe 读取实际宽高、时长、帧率和可播放编码。上游 `FAILED`、未知状态、空产物、损坏文件或越界输出均返回 `MODEL_UNAVAILABLE` 并清理本次半成品。官方当前公开文档未定义任务取消确认接口，因此运行中取消返回 `TASK_CANCEL_FAILED`；这不影响任务失败后的显式重试，重试会创建新的远端任务。

Nunchux Optimized 使用 `adapter_type = "nunchux"`，支持 `model_type = "image" | "video"`，不接受文本模型。`credential_env` 必填且只保存环境变量名，模型管理预设使用 `NUNCHUX_API_KEY`；真实密钥仅由 Python 服务从进程环境读取，并通过 `X-API-Key` 发送到所登记的 Nunchux 地址，不进入 `models.json`、项目数据库、任务结果或错误详情。连接测试与加载检查调用 `GET /v1/credits`，返回套餐、剩余 credits、请求与并发上限，不消耗生成额度。

```json
{
  "name": "Nunchux Qwen Image 关键帧",
  "provider": "Nunchux AI",
  "model_type": "image",
  "adapter_type": "nunchux",
  "deployment_type": "cloud",
  "endpoint": "https://api.nunchux.com",
  "model_name": "nunchux-qwen-image-2.1",
  "credential_env": "NUNCHUX_API_KEY",
  "generation_mode": null,
  "enabled": true
}
```

```json
{
  "name": "Nunchux LTX 图生视频",
  "provider": "Nunchux AI",
  "model_type": "video",
  "adapter_type": "nunchux",
  "deployment_type": "cloud",
  "endpoint": "https://api.nunchux.com",
  "model_name": "nunchux-ltx-2.5-video",
  "credential_env": "NUNCHUX_API_KEY",
  "generation_mode": "image_to_video",
  "enabled": true
}
```

文生图只接受官方 Optimized 文生图模型 ID，向 `POST /v1/images/generations` 发送 `model`、`prompt`、`width`、`height`、`seed`、模型允许的 `tier` 和 `response_format = "url"`；仅对声明支持该能力的模型发送 `negative_prompt`，并可按请求转发白名单内的 `steps`、`guidance_scale`、`true_cfg_scale`、`prompt_expansion`。视频当前只接受 `nunchux-ltx-2.5-video`、`nunchux-ltx-2.3-video`，注册时必须显式给出且只暴露一种 `generation_mode`。文生视频调用 `/v1/video/generations`；图生视频调用 `/v1/video/animations`，通过 `messages[].content[].image_url.url` 发送项目内 PNG/JPEG 的 data URL，不发送本地路径或项目外文件。LTX 请求固定 24 FPS、1–15 秒，尺寸只能是 1280×720 或 1920×1080，且不接收 `negative_prompt`。需要公网素材 URL 的 MiniMax/Cosmos 图生视频以及图生图没有在这套本地素材安全边界内接入，会明确返回 `INVALID_REQUEST`。

Nunchux Optimized 响应是同步的；适配器要求响应中的实际 `model` 与登记模型一致、`data` 恰好包含一个 `url` 结果。输出地址只接受 HTTPS（本机模拟服务例外使用 loopback HTTP），下载请求不携带 API Key 且拒绝重定向。图像最大 32 MB，经 Pillow 重新解码并核对实际尺寸；视频最大 512 MB，要求 MP4 文件头、H.264/AV1 可播放编码，并由 FFprobe 核对实际尺寸、时长、帧率和编码。失败、损坏文件或越界地址会清理本次半成品并返回 `MODEL_UNAVAILABLE`。同步生成请求没有平台侧任务 ID 或可确认停止的取消接口，因此运行中取消会返回 `TASK_CANCEL_FAILED`，并明确提示远端可能继续完成与计费；任务超时时仍保留 `TASK_TIMEOUT` 且 `details.cancellation_confirmed = false`。

ComfyUI 示例：

```json
{
  "name": "本地 SDXL 图像工作流",
  "provider": "ComfyUI",
  "model_type": "image",
  "adapter_type": "comfyui",
  "model_version": "sdxl-base-1.0",
  "deployment_type": "local",
  "endpoint": "http://127.0.0.1:8188",
  "model_name": "sdxl_base_1.0.safetensors",
  "credential_env": null,
  "workflow_json": null,
  "enabled": true,
  "quality_tier": "standard",
  "estimated_cost_usd": 0,
  "expected_latency_seconds": 8,
  "min_vram_gb": 6,
  "license_name": "按模型权重许可证填写"
}
```

`workflow_json` 使用 ComfyUI API 的 `{节点ID: {class_type, inputs}}` 格式。图像模型省略时服务构造标准 Checkpoint 工作流，`model_name` 作为 `{{checkpoint}}`；视频模型必须显式提供工作流。图像工作流仅允许 `{{prompt}}`、`{{negative_prompt}}`、`{{seed}}`、`{{width}}`、`{{height}}`、`{{checkpoint}}`；视频工作流额外允许 `{{source_image}}`、`{{duration}}`、`{{fps}}`。未知、大小写错误、未闭合或非对象节点的工作流会被拒绝。凭证字段只允许环境变量名，不能填写真实密钥。

`quality_tier` 只接受 `draft`、`standard`、`cinematic`（默认 `standard`）。`estimated_cost_usd`（0–1000，省略或 `null` 表示未登记）、`expected_latency_seconds`（0–86400）和 `min_vram_gb`（0–512）是路由元数据，`license_name` 最长 120 字；这些字段都保存在模型注册表中并可经 `PATCH /models/{model_id}` 更新，旧版 `models.json` 缺少新字段时估价保持未知，档位按 `standard`、延迟与显存按 0、许可证为空。未登记估价在无预算限制时仍可运行但排序靠后；设置 `max_cost_usd` 时会因无法证明合规返回 `MODEL_BUDGET_EXCEEDED`，绝不会被假定为免费。估价是用户登记的单任务估算，不表示供应商实时报价或实际扣费；`min_vram_gb > 0` 的模型会在本机通过 `nvidia-smi` 探测最大显存容量，未检测到 NVIDIA GPU 或容量不足时不会被自动路由选中。内置离线程序化图像/视频引擎登记为 `draft` 档、零估价，用于本地优先的低成本草稿链路。非空反向提示词或显式非负种子只能交给能力声明为支持的适配器；本地程序化适配器或不含相应占位符的 ComfyUI 工作流会直接返回 `INVALID_REQUEST`。

### POST /models/{model_id}/test

测试模型连接和能力。

### POST /models/{model_id}/load

通用 OpenAI 兼容与魔塔模型通过 `/v1/models`、ComfyUI 模型通过 `/system_stats` 验证地址与凭证，并标记为已加载。注册模型不会自动加载；故事生成、局部重写、图像和视频生成都只接受对应类型、已加载且启用的模型。每次 Python 服务重启后需要重新加载外部模型，避免在未验证连接状态时静默调用。

### POST /models/{model_id}/unload

卸载外部模型。后续新提交的后台任务会返回 `MODEL_UNAVAILABLE`；卸载前已经进入模型适配器的 HTTP 调用可能最多运行到适配器超时，并按其正常结果或错误结束。

模型适配器不跟随 HTTP 重定向。注册、测试、加载、文本调用（包括魔塔 SSE 流）、魔塔 AIGC 提交与轮询以及 ComfyUI 的工作流提交、上传、轮询和结果下载只要收到 `3xx` 就按 `MODEL_UNAVAILABLE` 失败，Bearer 凭证不会发送到重定向目标。魔塔产物 URL 的下载请求完全不附带该凭证。ComfyUI 取消会调用 `/interrupt` 并把该 `prompt_id` 从 `/queue` 删除；取消失败不会伪造完成结果。魔塔 AIGC 没有文档化的取消确认接口，不猜测调用未公开端点。

### GET /models/{model_id}/capabilities

获取模型能力。

## 5.9 生成任务接口

所有创建后台任务的 POST 接口接受可选的 `Idempotency-Key` 请求头，长度为 1–128 个字符。桌面端使用本地持久化任务 ID。相同键在成功受理后始终返回原任务 ID，包括任务已经完成、失败或跨服务重启；同一键用于不同项目或任务类型返回 `TASK_CONFLICT`。桌面遇到无法区分是否已受理的传输错误时，会在 90 秒窗口内用同一键重试，避免响应丢失后重复创建外部任务。显式重试创建新的本地任务 ID，因此会生成新的幂等键。

### GET /tasks/{task_id}

获取任务状态。

任务响应包含 `timeout_seconds` 与按时间顺序排列的 `logs`。每条日志提供稳定 `id`、`level`、`message`、`stage`、`progress` 和 UTC `created_at`；桌面端同步时按日志 `id` 幂等写入项目数据库。

### POST /tasks/{task_id}/cancel

取消任务。排队任务会直接取消；运行中的任务只有在执行器或模型适配器确认停止后才返回 `cancelled`。远端取消失败返回 `TASK_CANCEL_FAILED`，任务保留失败诊断，不伪造成功。

### POST /tasks/{task_id}/retry

重新执行任务。

### GET /tasks

查询任务列表。

支持按以下字段过滤：

- project_id
- task_type
- status

`model_id` 过滤属于保留能力，当前任务缓存记录尚未投影模型字段，因此请求不会按模型过滤。

## 5.10 生成素材审核

### Tauri `generation_asset_review`

参数：

```json
{
  "project_id": "uuid",
  "asset_id": "uuid",
  "decision": "approve",
  "comment": "人物面部与服装颜色保持连续"
}
```

`decision` 只接受 `approve` 或 `reject`。Rust 验证素材属于当前项目、是关联镜头的 `keyframe` 或 `video`，并在镜头未锁定时写入 `reviews`（`entity_type = asset`、阶段为 `image_review` 或 `video_review`）。`approve` 把该结果设为对应角色主素材；`reject` 保留文件和历史，清除该结果的主素材标记，并优先回退到已通过版本，其次回退到未拒绝版本。项目详情的素材会增加 `review_status`、`review_comment` 与 `is_primary`。后续图生视频选择和自动时间轴构建都会排除最新审核为 `reject` 的素材。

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

## 6.3 当前事件类型

当前服务只推送任务生命周期通知、连接确认和心跳。桌面业务状态由 Rust 项目数据库权威保存；仅 Python 任务缓存内的状态变化会进入事件流。

| 事件 | 当前状态 |
|---|---|
| service.ready | 已实现，连接建立后立即发送 |
| heartbeat | 已实现，空闲 20 秒后发送，使用统一事件字段 |
| task.queued | 已实现，任务持久化进入队列时发送 |
| task.started | 已实现，任务开始执行时发送 |
| task.progress | 已实现，执行进度或阶段变化时发送 |
| task.completed / task.failed / task.cancelled | 已实现，任务进入对应终态时发送 |
| task.created | 保留事件，当前不单独发送；首条可观察通知是 `task.queued` |
| service.error | 保留事件，当前不发送 |
| asset.created / review.required | 保留事件，当前由 Rust 项目数据与轮询体现，尚未发布到 WebSocket |
| model.loaded / model.unloaded / system.resource | 保留事件，当前通过模型查询和资源查询读取，尚未发布到 WebSocket |

## 6.4 任务进度事件

```json
{
  "event_id": "uuid",
  "event_type": "task.progress",
  "protocol_version": "v1",
  "project_id": "uuid",
  "task_id": "uuid",
  "timestamp": "2026-12-30T06:00:00Z",
  "sequence": 12,
  "data": {
    "progress": 45,
    "stage": "generating",
    "message": "正在生成画面",
    "status": "running"
  }
}
```

## 6.5 断线与当前恢复方式

WebSocket 只做实时通知，不承担恢复或持久化职责。当前服务不保存可重放的事件历史，重新连接只收到新的 `service.ready` 和后续新事件；`sequence` 是服务进程生命周期内递增的诊断序号，服务重启后重新计数，不能作为跨重启游标。

桌面端目前通过 TanStack Query 轮询项目详情：存在 `queued/running` 本地任务时每 450 ms 刷新，任务日志在展开时每 700 ms 刷新。断开 WebSocket 不会造成任务丢失；重启后 Rust 从项目数据库恢复待处理任务并查询 Python 任务接口。任务状态查询结果始终是最终权威数据。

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
- 任务取消必须通知底层模型；无法确认远端停止时报告 `TASK_CANCEL_FAILED`。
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
