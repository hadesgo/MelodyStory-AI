# MelodyStory AI

**AI 驱动的智能音乐故事与 MV 创作工作站。** 从一首歌出发，完成音乐理解、故事提案、视觉规范、分镜、关键帧与短视频生成、多轨剪辑和 MP4 渲染，并把每一步保留为可追溯、可编辑的项目数据。

> 当前仓库版本为 **v1.0.0「完整 MV 创作闭环」**。从歌曲导入、音乐与歌词理解、故事与视觉规范、分镜、图像/视频生成，到多轨剪辑和 FFmpeg 成片渲染已形成可持续编辑的工作流。v1.0 增加质量档位与费用上限驱动的自动选模：模型可声明草稿、标准或电影级档位、单次估价、预计延迟、最低显存和许可证；任务按能力、模式、尺寸、时长、显存、预算和本地优先策略选择已加载模型，并在结果中保存选择理由。费用估价不代表供应商账单，安装包内置 Python/FFmpeg 仍属于发布分发工作，范围见[当前能力与边界](#当前能力与边界)。

产品与工程基线见 [PRD](docs/PRD.md)、[架构设计](docs/ARCHITECTURE.md)、[数据模型](docs/DATA_MODEL.md)、[API 协议](docs/API.md) 和 [开发计划](docs/DEVELOPMENT_PLAN.md)。

## 已实现的核心体验

- **九个桌面工作区**：项目总览、音乐分析、故事创作、视觉设计、分镜管理、画面生成、MV 剪辑、模型管理、系统设置。默认深海暗色主题，可切换晨雾浅色主题。
- **真实项目持久化**：Rust 为业务数据唯一入口；每个工程拥有独立 SQLite 数据库、`project.json`、素材目录、版本与任务记录。关闭并重新打开后可以恢复分析、故事、视觉设定、分镜、素材和时间轴。
- **真实音频信号分析与歌词理解**：导入时先通过 FFprobe 保存时长、采样率、声道、容器与编码信息，再复制原文件并由 Rust 登记校验和。`melodystory-signal-v2` 结合 RMS 动态、频谱亮度、频谱通量、过零率音色、色度大三/小三和弦能量代理、节奏切分与歌词效价生成情绪曲线，同时保留 144 点归一化 RMS 波形；解析 LRC、SRT 时间轴或纯文本歌词，产出行级情绪和段落归属。桌面版还会保存可追溯的 `lyric_understanding`：核心主题、叙事视角、主要人物、人物关系、时空线索、情绪变化、关键意象、隐喻、故事冲突、结局倾向、原文依据与置信度。`local-lexical-v1` 和情绪特征均明确标注为本地启发式，不冒充生成式模型或音乐学定论。
- **可选文本模型的故事引擎**：模型管理页可连接并加载已注册的 OpenAI 兼容文本模型，或选择内置的 ModelScope 魔塔 API-Inference 预设接入魔塔流式模型；故事页只列出已启用且已加载的模型，也可明确选择本地规则引擎。魔塔适配器发送 `stream=true`，只聚合最终 `delta.content`，不会把 `delta.reasoning_content` 写入故事、任务结果或日志；凭证只引用 `MODELSCOPE_API_KEY` 环境变量。模型请求会携带完整歌词原文、压缩后的音乐结构与语义理解，只能返回受控 `StoryPlan`；服务分配 ID、音乐时间槽和映射，通过 Pydantic 校验后写入。模型缺失、未加载、停用、凭证缺失、重定向、请求失败或输出越界都会返回稳定错误，不会静默回退成本地结果，也不会跟随 HTTP 重定向转发凭证。`generation_meta` 记录实际引擎与模型 ID。
- **故事提案、局部重写与完整编辑**：可生成带人物、情节事件、冲突、转折、高潮、结局和音乐映射的故事，也可只重写标题、主题、一句话故事、梗概、人物、事件、冲突、转折、高潮、结局或音乐映射中的一部分。局部重写保留故事、人物与事件的稳定 ID 和音乐时间槽，生成新草稿版本，旧稿进入版本历史；注册模型重写时只合并目标字段并消费补充要求，本地规则引擎会禁用自定义要求，避免记录未实际生效的指令。完整生成的故事、视觉规范与分镜会把数据库分配的版本同步写回 JSON、历史快照和任务结果。故事编辑器可完整修改内容，确认后审核并锁定。
- **完整结构化内容编辑**：故事编辑器可修改人物姓名/定位/外貌/性格/服装/弧线、每个叙事事件的标题/类型/时间/情绪/描述、冲突、转折、高潮和结局；Visual Bible 编辑器可修改美术方向、调色板、光影/摄影/材质规则，以及角色的年龄表现、发型、身体特征、性格、情绪表达、固定特征、服装锚点、正反向提示词和场景/道具的母题、连续性、光线与正反向提示词。保存会生成新版本，并在同一事务中更新 JSON 与角色、事件、场景明细表；参考图引用保持不变。
- **音乐驱动分镜与镜头级编辑**：按目标镜头数、节奏密度、段落和拍点生成连续覆盖歌曲时长的镜头，每镜含故事事件、音乐段落、角色/场景 ID、景别、角度、运镜、动作、情绪、显式构图、视觉描述、图像/视频提示词、生成策略与连续性约束。分镜检查器可逐项修改这些字段；单镜头重生成保留 ID、顺序和时间槽，把旧内容写入版本历史，锁定镜头会被拒绝且不会覆盖。支持镜头卡片拖拽或前移/后移，将镜头内容与相邻时间槽一起重排；可复制镜头并拆分原时长，或删除镜头后扩展相邻未锁定镜头以保持歌曲时间连续。
- **审核、锁定与版本**：故事、视觉规范和分镜有明确审核状态；故事、视觉规范、镜头与时间轴的修改会保留旧快照；锁定内容不能被普通编辑或迟到的自动任务覆盖。已确认分镜一旦发生镜头内容修改会自动回到草稿并同步 `storyboard_json`，避免批准状态指向旧镜头。顶部“版本历史”可查看快照并恢复故事、视觉规范、镜头或时间轴，恢复前自动保存当前状态并创建新草稿版本。
- **角色与场景参考资产**：可为 Visual Bible 中的角色或场景导入 PNG / JPG / WebP 主参考图；文件会复制到项目受控目录、登记校验和并更新引用，替换时追加视觉规范版本。锁定期间拒绝导入，旧参考图和旧版本快照继续保留。
- **依赖影响预演与增量重生成**：按角色、场景、故事事件、镜头等真实引用 ID 追踪视觉规范、分镜、镜头、历史素材、时间轴与成片的受影响范围；视觉规范页的角色/场景卡片可直接查看引用该对象的镜头与锁定状态，总览页可只选择未锁定镜头，批量重生成关键帧或视频。锁定镜头会明确标为保留并跳过。
- **持久化异步任务**：长时间工作由 Python 异步执行、进度可查询与取消；Rust 负责提交、轮询、取消、重试和把结果写回项目数据库。桌面把本地任务 ID 作为 `Idempotency-Key` 发送，Python 将该映射持久化，因此提交响应丢失或桌面重启后只会重新附加同一任务，不会重复创建外部生成。任务支持可配置超时、稳定错误码与结构化执行日志；手动取消时远端无法确认停止会返回 `TASK_CANCEL_FAILED`，本地不会假装已停止；超时清理无法确认远端停止时仍保留 `TASK_TIMEOUT`，并在 `details.cancellation_confirmed` 中明确记录未确认。Rust 只在明确任务错误时终止本地轮询，瞬时服务不可用会在同一截止时间前重试，避免把仍可能运行的远端任务提前标成失败。日志会同步到项目数据库并可在任务坞展开查看。
- **可用的离线生成闭环**：内置 `local-procedural-v1` 图像与视频适配器。它使用 Pillow 生成程序化概念帧，用 FFmpeg 生成缓慢推近的 H.264 镜头。它用于在无 API Key、无模型权重时验证完整链路，画面不代表真实生成模型的质量。
- **ComfyUI 图像与视频生成**：可注册本地或 HTTPS 的 ComfyUI 服务，显式选择图像或视频类型，并保存/加载对应 API 工作流。图像模型可使用标准 Checkpoint 工作流或自定义图；视频模型必须提供自定义工作流。工作流包含 `{{source_image}}` 时声明为图生视频，否则声明为文生视频；一个工作流只暴露其真实支持的一种视频模式。适配器只转换对应模型类型的白名单占位符，校验并上传可解码的参考图，再通过 `/prompt`、`/history`、`/queue`、`/view` 完成提交、进度和结果取回；取消前会查询队列，只对正在运行的目标调用 `/interrupt`，排队项只从队列删除，避免中断其他任务。图像会校验文件头、尺寸上限并用 Pillow 解码，视频会校验容器头、可播放编码白名单，并由 FFprobe 读取实际尺寸、时长与帧率。模型未加载、停用、凭证缺失、重定向、超时、工作流失败或输出不可解码都会明确失败并保留重试入口，不会回退为本地成功。每次结果保留实际提供方、模型、提示词、反向提示词、尺寸、实际帧率、编码、种子、模式、参数和工作流 SHA-256。
- **生成结果审核与主素材选择**：每个镜头可生成并保留多张关键帧或视频。画面生成页可切换候选结果并通过或拒绝；审核写入项目 `reviews` 历史，通过项成为主素材，拒绝项保留文件但后续图生视频和自动剪辑会跳过，主素材被拒绝时会优先回退到已通过版本，其次回退到未拒绝版本。镜头锁定时拒绝改变审核选择，需先解锁。
- **多轨自动剪辑与成片渲染**：按镜头时间建立画面、原曲两条轨道，并从音乐分析结果生成独立的歌词字幕轨；支持真实原曲播放、静音、音画指针同步预览、画面指针拖动、左右边缘裁剪、拍点吸附、播放头分割、逐条编辑字幕文本与起止时间、隐藏字幕轨、撤销/重做、保存新版本。裁剪和分割会同步素材源时间，单字幕轨禁止重叠，FFmpeg 将图片或视频片段、原曲和字幕轨生成的 UTF-8 软字幕渲染为 H.264 + AAC 的 MP4，空镜头使用占位画面且不会丢失；失败或取消渲染会清理本次半成品。
- **真实转场与自动剪辑建议**：每个画面片段可在属性面板选择硬切、叠化、淡化叠接、左擦除或左滑入，并设置最多 2 秒的入点转场时长；首段转场从背景进入。Rust 严格校验转场字段类型、时长、媒体路径、片段边界和锁定签名，FFmpeg 通过 `concat`/`xfade` 把转场真实写入帧序列，同时保持每个片段的既定时间槽与最终歌曲时长。`timeline_suggest` 可针对当前未保存的时间轴草稿，依据 BPM、拍点、段落能量与当前锁定状态重新计算逐条建议；界面在拖拽、裁剪或改转场后自动刷新，显示原因和建议参数，可单独应用或一次应用全部未锁定项。建议是临时计算结果，不写入时间轴版本。
- **质量档位与费用受控的自动选模**：模型注册表保存质量档位、单任务估价、预计延迟、最低显存和许可证，模型管理页可登记并编辑这些路由字段；故事、图像与视频任务可显式指定模型，也可选择 draft、standard 或 cinematic 档并设置单任务美元上限。路由只考虑已启用、已加载且满足任务类型、生成模式、分辨率、时长和实际显存能力的模型；不满足目标档位时不会降级。同一档位优先本地模型，显式模型同样要经过费用上限检查。当前设备显存通过系统探测获得，输出结果保存实际模型、费用估价、预算上限和可解释的路由理由；未登记估价在预算限制下不会被假定为免费，非空反向提示词和显式种子只会交给能力声明支持的适配器。外部模型失败时不会静默切换到本地程序化引擎。
- **数据完整性**：生成素材登记类型、相对路径、大小与 SHA-256；备份为 `.melodystory` ZIP 容器，存在排队或运行中任务时拒绝创建，避免数据库与并行写入的素材形成混合快照。恢复时校验 UUID 项目 ID、清单、原始数据库版本、迁移后的数据库和路径，并限制最多 5 万条目、单文件 4 GB、总解压 16 GB；支持迁移旧 schema 备份，恢复后重新附加其中的在途任务。项目库隔离并提示无法读取的注册表条目，删除项目采用磁盘归档。任务终态使用条件更新，迟到取消不会覆盖完成结果；Rust 服务客户端不跟随 HTTP 重定向，会话凭证只发往配置的本地服务。
- **双端 Schema 校验**：TypeScript + Zod 校验前端业务响应，Python Pydantic 严格校验请求与结构化输出，Rust Serde 校验命令输入。

- **ModelScope 魔塔 AIGC 图像与视频生成**：模型管理页可在魔塔预设下登记文生图、文生视频和图生视频模型；视频必须显式登记生成模式。适配器按官方异步协议提交 `/v1/images/generations` 或 `/v1/videos/generations`，携带 `X-ModelScope-Task-Type` 轮询任务，再从返回 URL 下载产物。图生视频只把项目目录内可解码的关键帧编码为 data URL；输出下载不携带 Bearer 凭证。图像会用 Pillow 重新解码并核对实际尺寸，视频会用 FFprobe 核对实际尺寸、时长、帧率和 H.264/AV1 等可播放编码；失败、流式状态异常、无产物或损坏文件都不会回退到本地程序化引擎。当前官方文档未提供可确认停止任务的取消接口，因此运行中取消会明确返回 `TASK_CANCEL_FAILED`，不会伪装成本地已停止。
- **Nunchux Optimized 图像与 LTX 视频生成**：模型管理页新增 `Nunchux AI · Optimized` 预设，凭证只引用 `NUNCHUX_API_KEY`，连接测试读取官方 `GET /v1/credits` 返回套餐与额度，不消耗生成额度。文生图支持官方列出的 Nunchux Optimized 模型 ID，并把请求差异保留在适配器内（模型支持的 tier、反向提示词、种子和可选采样参数）；模型未声明支持反向提示词时会明确拒绝非空输入。视频当前支持 LTX 2.5/2.3 的同步文生视频与图生视频：固定 24 FPS、1–15 秒、1280×720 或 1920×1080；图生视频只读取项目内可解码的 PNG/JPEG 并编码为 data URL。同步响应只接受 `url` 产物，立即以不带 API Key、拒绝重定向的请求下载，再用 Pillow 或 FFprobe 重新校验。需要公网图片 URL 的 MiniMax/Cosmos 图生视频和当前产品没有入口的图生图未接入。Nunchux 同步请求没有可确认停止的远端任务接口，取消会明确返回 `TASK_CANCEL_FAILED`，不会伪称远端已停止；真实云端画质、模型可用性或账号额度仍需配置真实 `NUNCHUX_API_KEY` 后验证。

## 当前能力与边界

| 领域 | 当前可运行能力 | 尚未实现 / 后续工作 |
|---|---|---|
| 项目 | 创建、列表、打开、更新、归档、ZIP 备份/恢复；SQLite WAL、外键、迁移版本 | 安装包内置 Python/FFmpeg；跨机器合并；增量云同步 |
| 音乐 | 导入前 FFprobe 登记时长/采样率/声道/编码；WAV/MP3/FLAC/M4A/OGG 经 FFmpeg 解码；真实音频播放与 RMS 波形；BPM、拍点、启发式段落、歌词时间与情绪曲线；`signal-v2` 综合动态、频谱、音色、色度大小调代理与歌词；本地歌词理解输出主题、视角、人物关系、时空、意象、隐喻、冲突、结局倾向与证据；可校准分析并恢复快照 | 训练型结构识别、准确调性识别、人声分离、绝对和弦/音高检测与训练型情绪模型；当前特征和歌词语义仍是本地启发式。真实分析器当前返回 `key_signature = unknown` |
| 故事 | 三种叙事模式、故事气质与结局倾向；显式选择本地规则或已加载且启用的注册文本模型；完整编辑与 11 个部分的局部重写；本地模式禁用未实现的补充要求；保留稳定引用、审核锁定与版本恢复；请求多候选会被明确拒绝 | 多候选对比、自动新增或删除人物/事件结构、复杂多智能体协作、项目级累计费用预算与供应商账单结算 |
| 视觉 | 四类风格模板；结构化角色规范（年龄表现、发型、身体特征、性格、情绪表达、固定特征、服装、正反向提示词）、场景与道具规范、摄影/光影/材质规则和色板；角色/场景主参考图可导入/替换并保留引用；可直接查看角色或场景影响的镜头 | 参考图嵌入或训练、IP-Adapter/ControlNet、跨镜头图像一致性评分 |
| 分镜 | 目标镜头数、节奏密度、拍点对齐、显式构图、角色/场景与故事事件 ID 引用、全部镜头字段编辑、单镜头重生成、镜头级锁定、拖拽/按钮重排、复制拆分与删除后连续覆盖 | 虚拟滚动、连续性质量评估、基于多模态视觉反馈的自动重排 |
| 生成 | 持久化任务、关键帧、关键帧动画与播放预览、历史记录、批量关键帧、取消与重试；ComfyUI 图像与视频适配器、默认与自定义工作流、图生/文生视频、反向提示词与种子、实际尺寸/时长校验、生成参数追溯；图片/视频审核、主素材回退与 `reviews` 历史 | 真实 ComfyUI 模型权重与不同显卡上的质量/性能基准、GIF 转换、云端供应商专属 SDK、跨任务累计预算与自动成本结算 |
| 剪辑 | 自动三轨编排、真实原曲播放与音画指针同步、歌词字幕轨、逐条字幕文本/时间编辑、字幕轨开关、画面指针拖动、边缘裁剪、播放头分割、拍点吸附、撤销/重做、版本保存；硬切、叠化、淡化、左擦除与左滑入入点转场；按 BPM/拍点/段落能量生成可解释的锁定感知建议，支持逐条或批量应用 | 双语字幕、高级字幕样式与复杂转场模板、混音、调色、多视频轨合成 |
| 渲染 | H.264、AAC、16:9、可配置分辨率/FPS、软字幕、原曲同步；实际合成入点转场，按歌曲时长补齐末段占位画面 | 4K/竖屏性能验证、NVENC、HEVC、自定义码率、独立镜头导出 |
| 模型 | 能力查询、资源检查、本地离线适配器；注册并管理 OpenAI 兼容文本模型、ModelScope 魔塔 API-Inference 流式文本模型、魔塔 AIGC 文生图/文生视频/图生视频模型与 ComfyUI 图像/视频工作流，测试连接、启停、加载/卸载、查看能力与移除配置；只有已加载模型可被故事或媒体生成选择；文本输出经 StoryPlan 校验，媒体输出经文件头/Pillow/FFprobe 校验并记录实际来源；凭证只保存环境变量名，HTTP 客户端拒绝重定向；质量档位、单任务估价、延迟、显存要求与许可证可登记；已加载模型可按档位、费用上限、能力与本地优先策略自动路由，并保存选择理由 | 视觉/分镜文本路由、外部供应商专属图像/视频 SDK、跨任务累计预算、操作系统凭证保险库与供应商账单结算 |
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
    MODEL["模型 / 媒体适配器<br/>离线程序化 · OpenAI 兼容/魔塔文本 · 魔塔 AIGC/ComfyUI 媒体"]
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
6. 设置目标镜头数与节奏密度，生成音乐驱动分镜；逐镜头修改完整字段、按需单镜头重生成，或确认锁定。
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
| 前端 ESLint 门禁（零警告） | `npm run lint` |
| 自动修复可修复的 ESLint 问题 | `npm run lint:fix` |
| 前端单元测试 | `npm test` |
| 前端生产构建 | `npm run build` |
| Modern Web Guidance 旧模式审查 | `npx --yes modern-web-guidance@1.0.5 legacy-scan apps/desktop/src --telemetry=false` |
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
| `MODELSCOPE_API_KEY` | 未设置 | 模型管理选择“ModelScope 魔塔”预设时读取的访问令牌；由启动桌面应用的进程继承，不写入模型注册表或项目数据库 |
| `NUNCHUX_API_KEY` | 未设置 | 模型管理选择“Nunchux AI · Optimized”预设时读取的访问令牌；仅由服务进程从环境变量读取，不写入模型注册表、项目数据库或响应 |

## 桌面命令与 HTTP 接口

Tauri 命令返回统一信封 `{ success, request_id, data, error }`，命令参数采用 snake_case。主要命令：

- 项目：`project_create`、`project_list`、`project_registry_issues`、`project_open`、`project_update`、`project_delete`、`project_backup`、`project_restore`。
- 版本：`version_list`、`version_restore`。
- 素材与分析：`audio_import`、`lyrics_import`、`lyrics_get`、`analysis_start`、`analysis_update`、`asset_path`、`reference_asset_import`。
- 创作：`story_generate/rewrite/update/approve`、`visual_generate`、`visual_bible_update/approve`、`storyboard_generate/approve`、`shot_regenerate/update/reorder/duplicate/delete`。
- 增量更新：`impact_analyze`、`impact_regenerate`。
- 生成：`shot_image_generate`、`shot_video_generate`、`generation_asset_review`。
- 任务：`task_list/get/logs/cancel/retry`。
- 剪辑：`timeline_auto_build`、`timeline_get`、`timeline_suggest`、`timeline_save`、`export_create`。
- 系统：`model_list`、`model_get`、`model_register`、`model_update`、`model_remove`、`model_test`、`model_capabilities`、`model_load`、`model_unload`、`model_status`、`system_resources`、`service_status`。

Python 服务统一前缀 `/api/v1`，提供健康/资源、内部音频探测、音乐分析、故事生成与局部重写、Visual Bible、分镜、单镜头重生成、图片/视频任务、任务查询/取消/重试、模型列表与成片渲染。单镜头重生成携带当前故事、Visual Bible、音乐分析、镜头和可选导演要求，服务只返回同一镜头 ID、原时间槽和新内容，由 Rust 再次校验锁定状态与引用后事务落库。故事生成可携带 `model_id`；模型必须先加载，局部重写携带当前故事、音乐分析、目标部分与可选 `model_id`，返回完整的新草稿供 Rust 事务落库。媒体生成使用同一 `model_id` 约束：注册图像/视频模型必须在 `/models/{id}/load` 成功后才可调用；ComfyUI 适配器按已保存工作流渲染占位符、上传参考图并轮询 ComfyUI 历史，输出写入授权项目目录后由 Rust 重新校验路径、计算 SHA-256 并登记。所有外部模型 HTTP 客户端拒绝重定向，避免凭证被转发到其他来源。WebSocket `/api/v1/events` 推送任务事件和心跳。更完整的协议设计见 [docs/API.md](docs/API.md)。

## 测试与已验证结果

本次交付实际运行并通过：

| 检查 | 结果 | 覆盖重点 |
|---|---|---|
| `uv run --offline --no-sync pytest` | **50 passed** | 音频/歌词/任务/模型、真实 FFmpeg/FFprobe 回归；覆盖路由预算与档位不降级、魔塔 AIGC/ComfyUI 生命周期，以及新增 Nunchux 的凭证隔离、免费账户连接测试、同步文生图、LTX 文生/图生视频、真实输出校验、损坏文件清理与未确认取消语义。受限环境沿用已锁定 `.venv` 与 `--no-sync`。 |
| `cargo test --offline` / `cargo clippy -D warnings` | **39 passed / 通过** | 原有持久化、迁移、备份、锁定、版本、影响分析与任务回归；新增故事路由参数持久化，以及仅重试瞬时轮询故障、不放弃远端任务的恢复策略测试。 |
| Vitest | **32 passed** | 原有时间轴、历史、影响分析与 mock 测试；新增 Nunchux Optimized 图像与 LTX 视频注册、能力声明、配置拒绝，以及浏览器预览不得伪装调用外部模型的验证。 |
| `tsc -b` / Vite build | **通过** | React/TypeScript 严格模式、SCSS 与生产打包；v1.0 路由契约与界面构建通过。 |
| Vite 浏览器冒烟 | **通过** | 在真实浏览器预览中打开示例工程，确认模型管理页可选择 Nunchux Optimized 预设、凭证字段只显示 `NUNCHUX_API_KEY`，图像/视频模式切换会更新模型 ID 与生成模式；浏览器 mock 注册、连接测试和清理成功，画面生成页选中 LTX 后只展示 24 FPS、1280×720/1920×1080 与最长 15 秒约束。浏览器模式不替代真实桌面或外部模型调用。 |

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

- 内置 `local-procedural-v1` 仍生成程序化概念帧与 FFmpeg 运镜，只用于验证任务、素材、时间轴与渲染。ComfyUI 适配器的 HTTP 生命周期、工作流参数替换、参考图上传、图像解码、真实 MP4 的 FFprobe 校验、失败和取消已通过本地协议模拟服务回归；本仓库没有在真实 ComfyUI、RTX 5070 或具体 Checkpoint/视频节点包上做画质、显存、吞吐与跨节点版本回归，因此不声明任何具体模型的生成质量或性能。视频工作流必须由用户按已安装节点包显式提供，适配器不会猜测或安装自定义节点。
- 自动剪辑目前以“不丢镜头、原曲同步、建议可解释、结果可手工调整”为目标；新生成的时间轴会从音乐分析中的歌词建立单字幕轨，并允许逐条修改文本、时间或隐藏整条轨道。自动建议由 `local-edit-planner-v1` 按固定规则计算，不等同于生成式导演模型，也不做镜头语义质量评分；它只给出转场建议，不自动重排镜头。转场参数已真实进入 FFmpeg 帧合成，但仍不支持复杂转场模板、关键帧曲线、双语并行字幕、逐字动画、字幕样式模板、混音、调色或多视频轨叠加；导入时本身重叠的 SRT 时间码会保留，手动编辑时则限制在相邻字幕之间。
- 音乐分析是针对首版可编辑结果的信号启发式。`melodystory-signal-v2` 已综合动态、频谱、音色、色度大小三和弦能量代理和歌词，但这些是手工特征而非训练型和声/调性/情绪模型，不应当作为音乐学意义上的精确转调、和弦或结构分析。
- 歌词理解 `local-lexical-v1` 是基于关键词、代词、意象词典与情绪曲线的本地启发式，适合给出可编辑的初始阅读和原文证据；它不进行生成式推理，也不保证跨语言反讽、文化典故或复杂隐喻的识别。`key_signature = unknown` 仍表示真实分析器无法判定调性。
- OpenAI 兼容文本模型的故事路由已经通过本地模拟供应商验证加载生命周期、请求、凭证环境变量、重定向拒绝、结构校验、失败传播与局部合并；ModelScope 魔塔文本适配器另外通过本地协议服务验证了 `stream=true` SSE、跨分片最终回答聚合、忽略 `reasoning_content`、仅返回推理时失败、非流式兼容响应与凭证持久化边界。魔塔 AIGC 适配器通过本地异步协议服务、真实合成 PNG 与 FFmpeg/H.264 MP4 验证了图片/视频提交、任务类型轮询、图生视频 data URL、无凭证下载、文件重新解码/FFprobe 校验、上游失败、损坏产物和未确认取消。没有使用任何真实云端账号、商业模型配额或魔塔 AIGC 模型做在线画质与性能验收；具体模型 ID 是否仍可调用、可用时长/分辨率、队列等待和实际计费规则需以魔塔账号实测为准。自动路由使用注册时填写的估价、延迟和显存要求，并实际探测本机 NVIDIA 显存；它不读取供应商实时报价，未登记估价不会当作免费，费用上限按单任务执行，不构成跨任务累计预算。模型输出不符合 `StoryPlan` 时会失败，不会降级成伪造的模型成功。所选云端模型会收到完整歌词与分析上下文。
- 角色一致性由 Visual Bible、统一提示词、引用 ID、固定特征和已登记的参考图表达；当前离线程序化适配器不读取参考图，参考图嵌入、ControlNet/IP-Adapter 与一致性评分仍需支持相应能力的生成适配器。
- Tauri 当前关闭安装包生成（`bundle.active = false`），且 Python 运行时尚未随安装包分发。开发运行已可编译，生产分发属于后续工作。
- 数据迁移采用版本化入口，目前数据库 schema 为 v2；未来迁移必须追加，不能改写已发布迁移。

后续开发请先阅读 [AGENTS.md](AGENTS.md)。
