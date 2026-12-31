# MelodyStory AI
# 数据模型设计文档（DATA_MODEL）

**版本：** V1.0  
**数据库：** SQLite  
**项目数据格式：** JSON Schema  
**核心原则：** 结构化、可追溯、可版本化、可迁移、可增量更新

---

# 1. 数据设计目标

数据模型必须支持完整 MV 创作流程。

重点解决：

1. 一首歌曲对应一个完整 MV 项目。
2. 一个项目对应多个故事版本。
3. 一个故事对应多个角色和场景。
4. 一个项目对应一套或多套 Visual Bible。
5. 一个故事对应多个分镜版本。
6. 每个分镜包含多个镜头。
7. 每个镜头可以产生多个关键帧和视频。
8. 一个镜头可以关联多个生成任务。
9. 每个生成任务必须记录模型、提示词和参数。
10. 时间轴可以引用镜头和生成资产。
11. 用户审核和锁定状态必须持久化。
12. 修改内容后可以识别受影响的下游数据。

# 2. 数据架构

采用三层数据结构：

## 第一层：项目核心数据

使用 SQLite 管理：

- 项目。
- 音乐分析。
- 故事。
- 角色。
- 场景。
- Visual Bible。
- 分镜。
- 镜头。
- 生成任务。
- 资产。
- 时间轴。
- 审核记录。
- 版本记录。

## 第二层：复杂结构化数据

使用 JSON 保存：

- 情绪曲线。
- 音乐结构详情。
- 人物关系。
- 故事细节。
- 视觉规范。
- 镜头提示词。
- 生成参数。
- 模型能力描述。
- 剪辑方案。

## 第三层：文件资产

使用项目目录保存：

- 音频。
- 图片。
- 视频。
- 关键帧。
- 字幕。
- 预览图。
- 渲染结果。

# 3. 核心实体关系

```text
Project
 ├── AudioAnalysis
 │    ├── SongSections
 │    ├── Lyrics
 │    ├── BeatMap
 │    └── EmotionCurve
 │
 ├── Stories
 │    ├── Characters
 │    ├── Locations
 │    └── PlotEvents
 │
 ├── VisualBibles
 │    ├── CharacterBibles
 │    ├── LocationBibles
 │    └── PropBibles
 │
 ├── Storyboards
 │    └── Shots
 │         ├── ShotCharacters
 │         ├── ShotLocations
 │         ├── ShotAssets
 │         └── GenerationTasks
 │
 ├── Assets
 │
 ├── Timelines
 │    └── TimelineClips
 │
 ├── Reviews
 ├── ProjectVersions
 └── GenerationTasks
```

# 4. 数据库通用规范

## 4.1 主键

所有业务实体使用 UUID。

例如：

project_id  
story_id  
character_id  
shot_id  
asset_id  
task_id

## 4.2 时间字段

统一采用 UTC ISO 8601 格式保存。

例如：

2026-12-30T06:00:00Z

前端负责按照用户本地时区显示。

## 4.3 JSON 字段

复杂且变化频繁的结构使用 JSON。

必须通过 Pydantic 和 Zod 分别校验。

## 4.4 数据删除

涉及项目核心关系的数据，默认使用软删除或显式归档。

资产删除前必须检查引用关系。

## 4.5 数据库迁移

采用版本化迁移。

禁止通过修改旧表结构破坏已有项目。

当前 `PRAGMA user_version = 2`。v2 保留 v1 迁移不变，重建 `shot_characters`、`shot_locations`、`lyrics` 与 `timeline_clips` 的子表关系，为角色、场景、分析、资产和镜头引用增加外键；升级时清理无法对应的关联行，可空引用则置为 `NULL`。`projects.schema_version` 与 `project.json` 的 `schemaVersion` 同步为 2。

# 5. 数据表设计

## 5.1 projects

项目主表。

| 字段 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | 项目 ID |
| name | TEXT | 项目名称 |
| description | TEXT | 项目描述 |
| cover_asset_id | TEXT | 封面资产 |
| project_path | TEXT | 项目路径 |
| status | TEXT | 项目状态 |
| current_stage | TEXT | 当前创作阶段 |
| settings_json | TEXT | 项目配置 |
| schema_version | INTEGER | 项目数据版本 |
| created_at | TEXT | 创建时间 |
| updated_at | TEXT | 修改时间 |
| deleted_at | TEXT | 删除时间 |

## 5.2 audio_sources

音频源文件。

| 字段 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | 音频 ID |
| project_id | TEXT FK | 所属项目 |
| asset_id | TEXT FK | 音频资产 |
| duration | REAL | 时长 |
| sample_rate | INTEGER | 采样率 |
| channels | INTEGER | 声道 |
| format | TEXT | 格式 |
| checksum | TEXT | 文件校验值 |
| created_at | TEXT | 创建时间 |

## 5.3 audio_analyses

音乐分析主表。

| 字段 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | 分析 ID |
| project_id | TEXT FK | 项目 ID |
| audio_source_id | TEXT FK | 音频源 |
| version | INTEGER | 分析版本 |
| bpm | REAL | BPM |
| duration | REAL | 时长 |
| key_signature | TEXT | 调性 |
| time_signature | TEXT | 拍号 |
| analysis_json | TEXT | 分析详情 |
| status | TEXT | 状态 |
| created_at | TEXT | 创建时间 |

`analysis_json` 包含 `lyric_understanding`（可空）：`core_theme`、`narrative_perspective`、`main_characters`、`relationships`、`time_and_space`、`emotional_shift`、`key_imagery`、`metaphors`、`story_conflict`、`ending_tendency`、`evidence`、`confidence` 与 `source`。旧分析没有该字段时按 `null` 读取，不需要数据库迁移；语义结果随整个分析快照一起保存与恢复，来源不会与模型生成结果混淆。

## 5.4 song_sections

歌曲结构表。

| 字段 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | 区段 ID |
| analysis_id | TEXT FK | 分析 ID |
| section_type | TEXT | Intro/Verse/Chorus 等 |
| start_time | REAL | 开始时间 |
| end_time | REAL | 结束时间 |
| confidence | REAL | 识别置信度 |
| order_index | INTEGER | 顺序 |
| metadata_json | TEXT | 扩展数据 |

## 5.5 lyrics

歌词表。

| 字段 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | 歌词 ID |
| project_id | TEXT FK | 项目 ID |
| line_index | INTEGER | 行号 |
| text | TEXT | 歌词文本 |
| start_time | REAL | 开始时间 |
| end_time | REAL | 结束时间 |
| section_id | TEXT FK | 所属歌曲段落 |
| emotion | TEXT | 情绪标签 |
| metadata_json | TEXT | 语义分析 |

## 5.6 beat_events

节拍事件表。

| 字段 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | 节拍 ID |
| analysis_id | TEXT FK | 分析 ID |
| timestamp | REAL | 时间点 |
| beat_index | INTEGER | 节拍序号 |
| bar_index | INTEGER | 小节序号 |
| beat_strength | REAL | 强度 |
| event_type | TEXT | 节拍类型 |

## 5.7 emotion_curves

情绪曲线表。

| 字段 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | 曲线 ID |
| analysis_id | TEXT FK | 分析 ID |
| timestamp | REAL | 时间 |
| valence | REAL | 情绪正负向 |
| arousal | REAL | 情绪唤醒度 |
| intensity | REAL | 情绪强度 |
| emotion_label | TEXT | 情绪标签 |
| source | TEXT | 分析来源 |

## 5.8 stories

故事表。

| 字段 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | 故事 ID |
| project_id | TEXT FK | 项目 ID |
| version | INTEGER | 故事版本 |
| title | TEXT | 故事标题 |
| synopsis | TEXT | 故事梗概 |
| theme | TEXT | 故事主题 |
| narrative_mode | TEXT | 叙事模式 |
| story_json | TEXT | 完整故事结构 |
| status | TEXT | 草稿/审核/已确认 |
| is_locked | INTEGER | 是否锁定 |
| created_at | TEXT | 创建时间 |

`story_json.generation_meta` 记录故事实际使用的 `engine`（`local-procedural-v1` 或 `registered-text`）、可选 `model_id`、提示词/输出契约版本；局部重写还记录 `section` 与 `instruction`。该字段只做来源追踪，不参与实体引用。局部重写沿用同一故事 ID，递增 `version`、回到 `draft`，并在 `project_versions` 追加重写前完整快照。

## 5.9 story_events

故事事件表。

| 字段 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | 事件 ID |
| story_id | TEXT FK | 故事 ID |
| title | TEXT | 事件名称 |
| description | TEXT | 事件描述 |
| event_type | TEXT | 事件类型 |
| start_time | REAL | 对应歌曲开始时间 |
| end_time | REAL | 对应歌曲结束时间 |
| order_index | INTEGER | 故事顺序 |
| emotion_json | TEXT | 情绪信息 |

## 5.10 characters

角色主表。

| 字段 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | 角色 ID |
| project_id | TEXT FK | 项目 ID |
| name | TEXT | 角色名称 |
| description | TEXT | 角色描述 |
| appearance_json | TEXT | 外貌设定 |
| personality_json | TEXT | 性格设定 |
| costume_json | TEXT | 服装设定 |
| reference_asset_id | TEXT | 主参考图 |
| status | TEXT | 状态 |
| is_locked | INTEGER | 是否锁定 |

## 5.11 locations

场景表。

| 字段 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | 场景 ID |
| project_id | TEXT FK | 项目 ID |
| name | TEXT | 场景名称 |
| description | TEXT | 场景描述 |
| environment_json | TEXT | 环境设定 |
| lighting_json | TEXT | 灯光设定 |
| reference_asset_id | TEXT | 参考图 |
| is_locked | INTEGER | 是否锁定 |

## 5.12 visual_bibles

视觉规范表。

| 字段 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | Visual Bible ID |
| project_id | TEXT FK | 项目 ID |
| version | INTEGER | 版本 |
| art_style | TEXT | 美术风格 |
| color_palette_json | TEXT | 色彩规范 |
| camera_style_json | TEXT | 摄影规范 |
| lighting_style_json | TEXT | 光影规范 |
| global_prompt | TEXT | 全局提示词 |
| bible_json | TEXT | 完整规范 |
| status | TEXT | 状态 |
| is_locked | INTEGER | 是否锁定 |

## 5.13 storyboards

分镜版本表。

| 字段 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | 分镜 ID |
| project_id | TEXT FK | 项目 ID |
| story_id | TEXT FK | 故事版本 |
| visual_bible_id | TEXT FK | 视觉规范 |
| version | INTEGER | 版本 |
| title | TEXT | 分镜名称 |
| status | TEXT | 状态 |
| settings_json | TEXT | 配置 |
| created_at | TEXT | 创建时间 |

## 5.14 shots

镜头表。

| 字段 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | 镜头 ID |
| storyboard_id | TEXT FK | 分镜 ID |
| shot_code | TEXT | 镜头编号 |
| title | TEXT | 镜头名称 |
| description | TEXT | 镜头描述 |
| start_time | REAL | 开始时间 |
| end_time | REAL | 结束时间 |
| shot_type | TEXT | 镜头类型 |
| shot_size | TEXT | 景别 |
| camera_angle | TEXT | 摄影角度 |
| camera_motion | TEXT | 摄影运动 |
| action_json | TEXT | 人物动作 |
| emotion_json | TEXT | 情绪 |
| visual_prompt | TEXT | 视觉提示词 |
| video_prompt | TEXT | 视频提示词 |
| generation_strategy | TEXT | 生成策略 |
| order_index | INTEGER | 顺序 |
| status | TEXT | 状态 |
| is_locked | INTEGER | 是否锁定 |

`shot_json` 是镜头完整结构的权威快照，除上表投影列外还包含 `composition`、`characters`、`locations`、`story_event_id`、`music_section_id`、`visual_description` 与 `continuity_constraints`。旧预览数据缺少 `composition` 时，Rust 读取详情会补出与景别/机位一致的默认构图；新生成和新编辑要求显式构图不能为空。本版只增加 JSON 字段与校验，不改变 SQLite 版本，当前仍为 `PRAGMA user_version = 2`。

## 5.15 shot_characters

镜头与角色关联表。

| 字段 | 类型 | 说明 |
|---|---|---|
| shot_id | TEXT FK | 镜头 ID |
| character_id | TEXT FK | 角色 ID |
| role | TEXT | 主角/配角 |
| costume_override_json | TEXT | 特殊服装覆盖 |

联合主键：shot_id + character_id。

## 5.16 shot_locations

镜头与场景关联表。

| 字段 | 类型 | 说明 |
|---|---|---|
| shot_id | TEXT FK | 镜头 ID |
| location_id | TEXT FK | 场景 ID |
| role | TEXT | 场景用途 |

联合主键：shot_id + location_id。

## 5.17 assets

资产表。

| 字段 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | 资产 ID |
| project_id | TEXT FK | 项目 ID |
| asset_type | TEXT | audio/image/video/subtitle |
| relative_path | TEXT | 相对路径 |
| mime_type | TEXT | MIME 类型 |
| file_size | INTEGER | 文件大小 |
| checksum | TEXT | 文件校验 |
| width | INTEGER | 宽度 |
| height | INTEGER | 高度 |
| duration | REAL | 时长 |
| metadata_json | TEXT | 扩展元数据 |
| created_at | TEXT | 创建时间 |

V0.4 生成图像/视频的 `metadata_json` 保存适配器标准化结果，包含实际 `provider`、`model_id`、`model_version`、`generation_mode`、`prompt`、`negative_prompt`、尺寸、时长、帧率、视频编码、种子、通用参数，以及 ComfyUI 任务的 `workflow_sha256` 和 `provider_prompt_id`。这些字段用于追溯，不改变资产类型或路径不变量。项目详情中的 `review_status`、`review_comment` 与 `is_primary` 是从 `reviews` 和 `shot_assets` 实时派生的读取字段，不重复持久化到 `assets`，因此不需要 V0.4 数据库迁移。

## 5.18 shot_assets

镜头和资产关联表。

| 字段 | 类型 | 说明 |
|---|---|---|
| shot_id | TEXT FK | 镜头 ID |
| asset_id | TEXT FK | 资产 ID |
| role | TEXT | keyframe/video/reference 等 |
| is_primary | INTEGER | 是否主素材 |
| order_index | INTEGER | 顺序 |

联合主键：shot_id + asset_id + role。

## 5.19 generation_tasks

AI 生成任务表。

| 字段 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | 任务 ID |
| project_id | TEXT FK | 项目 ID |
| parent_task_id | TEXT | 父任务 |
| shot_id | TEXT FK | 镜头 ID |
| task_type | TEXT | 任务类型 |
| provider | TEXT | 服务商 |
| model_id | TEXT | 模型 ID |
| model_version | TEXT | 模型版本 |
| prompt | TEXT | 提示词 |
| negative_prompt | TEXT | 反向提示词 |
| parameters_json | TEXT | 参数 |
| input_assets_json | TEXT | 输入资产 |
| output_assets_json | TEXT | 输出资产 |
| status | TEXT | 任务状态 |
| progress | REAL | 进度 |
| retry_count | INTEGER | 重试次数 |
| error_json | TEXT | 错误详情 |
| cost_json | TEXT | 成本 |
| started_at | TEXT | 开始时间 |
| finished_at | TEXT | 结束时间 |
| created_at | TEXT | 创建时间 |

图像和视频任务在提交时记录请求参数与所选 `model_id`；完成事务会把适配器结果中的实际 `provider`、`model_id`、`model_version` 回写任务投影列，并把同一规范化结果保存到 `result_json`。`negative_prompt` 与 `parameters_json` 保留用户输入，失败或取消不会登记输出资产，也不会修改旧素材。

`final_render` 任务的 `input_assets_json` 保存 `{id, role: "timeline", version}`，成片结果在 `result_json` 中同步记录 `timeline_id` 与 `timeline_version`。完成事务只在数据库中的同一时间轴 ID、版本仍存在时写入 `status='rendered'`；用户在渲染期间保存或重新编排后，旧成片仍作为独立资产登记，但新时间轴保持 `draft` 并追加说明日志，避免把后续版本误标为已渲染。

## 5.20 timelines

时间轴表。

| 字段 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | 时间轴 ID |
| project_id | TEXT FK | 项目 ID |
| version | INTEGER | 时间轴版本 |
| name | TEXT | 名称 |
| duration | REAL | 总时长 |
| fps | REAL | 帧率 |
| width | INTEGER | 宽度 |
| height | INTEGER | 高度 |
| timeline_json | TEXT | 完整时间轴配置 |
| status | TEXT | 状态 |

## 5.21 timeline_tracks

时间轴轨道表。

| 字段 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | 轨道 ID |
| timeline_id | TEXT FK | 时间轴 ID |
| name | TEXT | 轨道名称 |
| track_type | TEXT | video/audio/subtitle |
| order_index | INTEGER | 轨道顺序 |
| muted | INTEGER | 是否静音 |
| locked | INTEGER | 是否锁定 |

## 5.22 timeline_clips

时间轴片段表。

| 字段 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | 片段 ID |
| track_id | TEXT FK | 轨道 ID |
| asset_id | TEXT FK | 资产 ID |
| shot_id | TEXT FK | 镜头 ID |
| start_time | REAL | 时间轴开始 |
| end_time | REAL | 时间轴结束 |
| source_start | REAL | 源素材开始 |
| source_end | REAL | 源素材结束 |
| effects_json | TEXT | 特效 |
| transition_json | TEXT | 转场 |
| order_index | INTEGER | 顺序 |
| is_locked | INTEGER | 是否锁定 |

`timeline_clips.transition_json` 保存入点转场，当前规范形态为 `{"type":"cut|dissolve|fade|wipe_left|slide_left","duration":0..2}`；旧版 `soft_cut` 在保存校验时规范化为 `cut`，非画面轨的转场规范化为硬切。转场与 `effects_json`、`enabled` 一同参与锁定签名，因此不能通过修改锁定片段的效果参数绕过保护。`transition_json` 列在 v1/v2 schema 中已经存在，本次不增加数据库迁移或 `user_version`；时间信息、音频和镜头引用继续遵守既有外键与版本恢复规则。`timeline_suggest` 的建议是瞬时视图，不写入 `timeline_json`、`timeline_clips` 或 `project_versions`。

## 5.23 reviews

审核记录表。

| 字段 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | 审核 ID |
| project_id | TEXT FK | 项目 ID |
| entity_type | TEXT | 审核对象类型 |
| entity_id | TEXT | 对象 ID |
| stage | TEXT | 审核阶段 |
| decision | TEXT | approve/reject/revise |
| comment | TEXT | 审核意见 |
| reviewed_at | TEXT | 审核时间 |

V0.4 生成素材审核使用 `entity_type = asset`、`entity_id = asset_id`，`stage` 为 `image_review` 或 `video_review`，`decision` 为 `approve` 或 `reject`。审核只追加记录；素材当前审核状态取同一资产按 `reviewed_at,rowid` 倒序的最新一条。`shot_assets.is_primary` 随之更新，拒绝主素材时按“已通过优先、其次未拒绝、最新排序优先”回退。锁定镜头拒绝审核变更。

## 5.24 project_versions

版本记录表。

| 字段 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | 版本 ID |
| project_id | TEXT FK | 项目 ID |
| entity_type | TEXT | 对象类型 |
| entity_id | TEXT | 对象 ID |
| version | INTEGER | 版本号 |
| snapshot_json | TEXT | 版本快照 |
| change_summary | TEXT | 修改说明 |
| created_at | TEXT | 创建时间 |

## 5.25 model_configs

模型配置的契约结构。当前运行实现由 Python 服务状态目录中的 `models.json` 原子持久化，不把供应商凭证或项目业务数据写入此表；项目任务、实际模型来源和路由结果仍由 Rust 写入项目数据库。

| 字段 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | 模型 ID |
| name | TEXT | 模型名称 |
| provider | TEXT | 提供方 |
| model_type | TEXT | 模型类型 |
| model_version | TEXT | 版本 |
| deployment_type | TEXT | local/cloud |
| endpoint | TEXT | 服务地址 |
| capabilities_json | TEXT | 能力描述 |
| resource_json | TEXT | 资源要求 |
| config_json | TEXT | 配置 |
| enabled | INTEGER | 是否启用 |
| created_at | TEXT | 创建时间 |

运行期注册模型在通用配置外保留 `quality_tier`（`draft` / `standard` / `cinematic`）、`estimated_cost_usd`、`expected_latency_seconds`、`min_vram_gb` 和 `license_name`。它们是解释路由策略的用户登记元数据；旧记录缺少字段时按 `standard`、估价未知（`null`）、0、0、空字符串读取，不需要项目数据库迁移。估价未知不会当作 0，预算上限下必须拒绝或排除。`generation_tasks.parameters_json` 保存本次请求的 `quality_tier`、`max_cost_usd` 和显式/空 `model_id`，`result_json.routing` 保存实际选择、估价、预算上限和理由，以便任务恢复和生成追溯。

密钥不能以明文形式保存在此表中。

## 5.26 task_logs

任务日志表。

| 字段 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | 日志 ID |
| task_id | TEXT FK | 任务 ID |
| level | TEXT | 日志级别 |
| message | TEXT | 日志内容 |
| metadata_json | TEXT | 扩展信息 |
| created_at | TEXT | 创建时间 |

# 6. 关键 JSON 数据结构

## 6.1 Story JSON

```json
{
  "title": "故事标题",
  "theme": "故事主题",
  "logline": "一句话故事",
  "synopsis": "故事梗概",
  "narrative_mode": "imagery_expansion",
  "characters": [],
  "events": [],
  "conflicts": [],
  "turning_points": [],
  "climax": {},
  "ending": {},
  "music_mapping": []
}
```

## 6.2 Visual Bible JSON

```json
{
  "art_style": {
    "primary": "anime",
    "secondary": "cinematic",
    "description": ""
  },
  "color_palette": [],
  "lighting_rules": [],
  "camera_rules": [],
  "texture_rules": [],
  "character_bibles": [
    {
      "id": "character-uuid",
      "name": "角色名",
      "role": "主角",
      "description": "角色视觉描述",
      "appearance": ["外貌锚点"],
      "personality": ["性格特征"],
      "costume": ["服装锚点"],
      "age_appearance": "年龄表现",
      "hairstyle": ["发型锚点"],
      "body_features": ["身体特征"],
      "emotional_expression": "情绪表达",
      "locked_traits": ["face", "hairstyle", "costume_color"],
      "prompt": "角色提示词",
      "negative_prompt": "角色反向约束",
      "reference_asset_id": null
    }
  ],
  "location_bibles": [
    {"id": "location-uuid", "name": "场景名", "motifs": [], "lighting": "", "base_prompt": "", "negative_prompt": "", "reference_asset_id": null}
  ],
  "prop_bibles": [
    {"id": "prop-uuid", "name": "道具名", "description": "", "continuity": [], "prompt": "", "negative_prompt": ""}
  ],
  "global_prompt": ""
}
```

## 6.3 Shot JSON

```json
{
  "shot_id": "",
  "title": "",
  "story_event_id": "",
  "music_section_id": "",
  "start_time": 0,
  "end_time": 5,
  "shot_size": "medium",
  "camera_angle": "eye_level",
  "camera_motion": "slow_push_in",
  "characters": [],
  "locations": [],
  "action": "",
  "emotion": "",
  "composition": "三分法构图，主体位于画面左侧三分之一，保留视线空间",
  "visual_description": "",
  "image_prompt": "",
  "video_prompt": "",
  "generation_strategy": "image_to_video",
  "continuity_constraints": []
}
```

## 6.4 Generation Task JSON

```json
{
  "task_id": "",
  "task_type": "video_generation",
  "provider": "",
  "model_id": "",
  "model_version": "",
  "input_assets": [],
  "parameters": {},
  "output_assets": [],
  "retry_policy": {
    "max_retries": 3,
    "timeout_seconds": 1800
  }
}
```

# 7. 数据依赖与增量更新

这是系统必须重点实现的能力。

当某个上游内容发生变化，系统必须知道哪些下游内容可能受到影响。

例如：

角色设定变化：

Character → Visual Bible → Related Shots → Keyframes → Videos → Timeline。

故事事件变化：

Story Event → Related Shots → Keyframes → Videos → Timeline。

音乐时间轴变化：

Song Section → Story Mapping → Shot Timing → Timeline。

每次修改必须生成变更记录。

系统应提供受影响对象清单，由用户决定是否重新生成。

不允许未经确认就批量覆盖已审核或锁定内容。

# 8. 数据一致性

必须实现：

- 外键约束。
- 事务处理。
- 关键字段非空约束。
- UUID 唯一性。
- 文件路径校验。
- 文件校验和。
- 数据库迁移。
- JSON Schema 版本管理。

删除项目时，必须先确认项目资产和备份的处理方式。

# 9. 项目导入导出

项目必须能够打包为独立文件。

建议项目包格式：

```text
project.melodystory
```

内部采用 ZIP 容器：

```text
project.melodystory
├── manifest.json
├── project.json
├── database/
│   └── project.db
├── source/
├── analysis/
├── story/
├── visual/
├── storyboard/
├── assets/
├── timeline/
└── renders/
```

导入时必须校验：

- 文件结构。
- 项目版本。
- 数据库版本。
- 资产文件完整性。
- 路径合法性。

当前 `.melodystory` 备份在项目没有 `created/queued/running` 任务时，使用 SQLite `VACUUM INTO` 生成包含 WAL 已提交事务的一致性数据库快照，再写入 `manifest.json`；清单记录项目 ID、数据库原始版本以及每个文件的相对路径、大小和 SHA-256。任务提交、同步文件导入与备份共享项目文件操作锁，关闭“检查无任务后再开始新任务”的竞态。恢复要求清单存在且所有负载文件与清单一致，并按清单中的原始 schema 版本校验后再执行前向迁移；旧版不含清单的备份会被明确拒绝。恢复登记项目后会重新附加原有排队/运行任务，缺少远端 ID 的任务继续使用原本地任务 ID 作为幂等键。

# 10. 数据库实施约束

1. 所有业务表必须有稳定主键。
2. 所有项目业务数据必须关联 project_id。
3. 所有媒体资产必须登记在 assets 表。
4. 生成任务必须关联模型和输入输出资产。
5. 镜头必须关联故事事件或明确的叙事用途。
6. 时间轴片段必须引用资产或镜头。
7. 用户审核必须持久化。
8. 版本快照必须能够恢复。
9. 项目数据不得依赖机器绝对路径。
10. 数据迁移必须保留旧版本兼容能力。

**本数据模型为 MelodyStory AI V1.0 的数据库和项目数据设计基线。**
