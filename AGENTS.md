# AGENTS.md

本文件为在 MelodyStory AI 仓库中工作的编码代理提供执行规范，适用于整个仓库。若未来子目录增加更具体的 AGENTS.md，以更靠近修改文件的规则为准；用户当前指令始终优先于本文件。

## 开始工作前

1. 先读本文件、README.md 与要修改模块附近的代码，再运行 git status --short，不要覆盖用户未提交改动。
2. 产品目标见 docs/PRD.md，架构约束见 docs/ARCHITECTURE.md，数据设计见 docs/DATA_MODEL.md，通信见 docs/API.md，阶段目标见 docs/DEVELOPMENT_PLAN.md。这些文档描述 V1.0 目标；README.md 的“当前能力与边界”描述本仓库实际状态，不要把目标写成已完成。
3. 跨层功能要同时检查 TypeScript 契约、Rust command / 持久化、Python Pydantic、浏览器 mock 与测试。
4. 优先交付可端到端验收的垂直切片。不要只加按钮或没有调用方的适配器接口并宣称功能完成。

## 不可违反的架构边界

    React page / hook
      → src/services/desktop/api.ts
      → src/services/desktop/client.ts
      → Tauri invoke
      → src-tauri/src/commands/mod.rs
      → services/{project,workflow,service}.rs + database
      → loopback HTTP（随机凭证）
      → Python FastAPI
      → 模型 / 媒体适配器

- React 不直接调用 Python，不直接访问 SQLite 或普通文件系统。页面和 Hook 中不得出现模型 endpoint、模型 SDK 或 API Key。文件选择经 Tauri dialog，素材地址经 asset_path 白名单解析。
- Rust 是业务数据权威入口。项目、审核、锁定、版本、任务状态、资产登记与时间轴由 Rust 写入项目数据库。
- Python 不打开 project.db。Python 的任务缓存只是服务运行状态；持久结果由 Rust 消费并事务写回。Python 只可写 Rust 传入的授权项目目录下受控生成/渲染路径。
- 模型专有参数不进入业务核心。新模型通过 ModelAdapter 与通用请求转换接入，不要让故事、分镜、时间轴或数据库依赖某供应商 SDK。
- 不引入 Tailwind、Qt、Redux 或另一套状态框架。技术基线是 React 19 + TypeScript + Vite + Sass + Zustand + TanStack Query + React Router + Zod。
- 不静默降级。真实适配器不可用时明确报错；只有显式选择 local-procedural-v1 才使用离线程序化生成。

## 工具链与命令

Node 26（固定为 26.15.1，见 .nvmrc）/ npm 11；Python 3.13 / uv；Rust stable MSVC；FFmpeg/FFprobe。

- Python 依赖只写 services/ai-service/pyproject.toml，变更后运行 uv lock 并提交 uv.lock。禁止用 pip install 或手改 .venv 绕过声明。
- 前端依赖写对应 package.json 并提交根 package-lock.json；内部 workspace 依赖使用匹配的版本号（例如 0.1.0），不要使用 npm 不支持的 workspace:* 协议。Rust 依赖提交 src-tauri/Cargo.lock。
- 不在日志、快照、命令输出、文档或源码中写入真实凭证。

在 services/ai-service 目录：

    uv sync
    uv run --offline pytest
    uv run python --version

在仓库根目录：

    npm run typecheck
    npm run lint
    npm test
    npm run build
    cargo fmt --manifest-path apps/desktop/src-tauri/Cargo.toml --all
    cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml --offline
    cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --offline
    npm run tauri -- dev

受限环境若全局 uv 缓存不可写，把 UV_CACHE_DIR 指向工作区内可写目录，不要修改系统权限。首次解析依赖需要网络，锁定后尽量离线复测。

## 目录职责

| 路径 | 职责 | 不应放入 |
|---|---|---|
| apps/desktop/src/pages | 项目列表与页面组合 | SQL、HTTP、模型调用 |
| apps/desktop/src/components | 跨页面展示、ConceptArt、MediaSurface、通用状态 | 业务 mutation |
| apps/desktop/src/stores/ui-store.ts | 主题、选中镜头、面板与任务坞状态 | 服务端项目实体缓存 |
| apps/desktop/src/hooks | TanStack Query 查询与轮询 | Zustand 重复缓存 |
| apps/desktop/src/services/desktop/api.ts | 类型化业务 API | JSX、组件状态 |
| apps/desktop/src/services/desktop/mock-engine.ts | 仅浏览器预览的命令模拟 | 被真实 Tauri 路径调用 |
| packages/shared-types | Zod 契约与推断类型 | 页面逻辑 |
| packages/timeline-engine | 纯时间轴编辑算法 | React、DOM、Tauri |
| src-tauri/src/commands | 参数接收、调用 service、统一信封 | 大段 SQL 或创作算法 |
| src-tauri/src/database | 连接、schema、迁移 | 业务工作流 |
| src-tauri/src/services | 项目注册、服务进程、工作流、结果落库、备份 | 随意改变前端契约 |
| services/ai-service/app | Pydantic、音乐/创作、适配器、任务、渲染 | 项目数据库、桌面文件管理 |

## 通信与命名

1. Tauri commands 使用 rename_all = snake_case，前端参数是 project_id、shot_id 等 snake_case。
2. 每个 command 返回 ApiResponse：success/request_id/data/error。新增命令同时更新 commands/mod.rs、lib.rs 的 generate_handler!、api.ts、浏览器 mock、README 命令列表与测试。
3. 持有 State 引用的 async Tauri 命令必须返回 Result<ApiResponse<Value>, String>；当前 Tauri 宏有此约束。
4. Python 路由位于 /api/v1，除 /health 外依赖 X-Session-Token。ServiceClient 只把统一信封中的 data 交给上层。
5. Python JSON 为 snake_case。Rust ProjectSettings 为 camelCase，存入 settings_json 后返回前端保持 camelCase；Zod projectSettingsSchema 必须一致。
6. Python 请求继承 StrictModel（extra=forbid）。Rust 发送 body 时不要附带多余字段，否则得到 INVALID_SCHEMA。
7. 错误码使用 docs/API.md 的稳定集合；不要用泛化 INTERNAL_ERROR 掩盖用户可修复问题。

## 数据不变量

- 业务实体用 UUID；时间用 UTC ISO 8601；复杂结果存 JSON，媒体只存项目相对路径。
- 每个工程有独立 SQLite。registry.json 仅是机器本地的 project_id 到路径映射，不能成为项目内容唯一副本。
- 新项目建立完整目录。写文件前校验解析后的路径仍在项目根内，拒绝绝对生成路径、父目录穿越和符号链接越界。
- 锁定优先。故事、视觉规范、镜头等锁定实体，普通修改返回 CoreError::Locked 或 TASK_CONFLICT；只允许显式提交 is_locked=false 解锁。自动任务与未来增量更新不得覆盖锁定内容或已确认素材。
- 重要修改追加 project_versions 快照，审核写 reviews。不要覆盖历史生成记录，也不要让新结果覆盖旧素材文件。
- 生成任务先写 generation_tasks 为 queued，再调用 Python；终态是 completed/failed/cancelled。不要把长任务放在阻塞 command 请求中。
- Rust 任务表是桌面恢复的权威。Python 重启时把中断任务标记失败并保留重试；Rust 轮询失败时不得删除输入或旧输出。Rust 提交任务必须把本地任务 ID 作为 `Idempotency-Key` 发送，Python 持久化该映射并复用同一任务，不能因响应丢失或恢复而重复调用外部模型。
- 生成资产登记前确认文件存在，计算大小与 SHA-256；shot_assets 记录 keyframe/video 与主素材。
- 项目删除是归档式重命名；恢复 ZIP 必须通过 enclosed_name 校验并核对 project.json 与数据库。

## 数据库迁移

- schema 入口是 apps/desktop/src-tauri/src/database/schema.rs，当前 PRAGMA user_version = 2。
- 已发布迁移 SQL 不应重写。新结构增加下一版本迁移：version < 3 时在事务中执行 DDL，再设置 user_version = 3。
- 为旧预览数据兼容时保留幂等 ADD COLUMN 检查；不要把新列硬编码进旧 v1 再依赖运行时检查掩盖版本语义。
- 修改结构后同步 DATA_MODEL.md、Rust SQL、备份恢复测试与 README。
- 连接启用外键、WAL、busy_timeout。结果落库用事务。不要跨 await 持有 rusqlite::Connection，它也不是 Send。

## Python 服务约定

- 配置集中在 app/config.py，不散落 os.getenv；示例在 .env.example。
- 请求/结果 schema 在 app/schemas.py。模型输出先校验再返回，不把任意文本直接写入项目数据库。
- 长任务通过 TaskManager.submit(project_id, task_type, work)，work(progress) 返回 JSON 可序列化 dict；progress 为 0–100。
- TaskManager._save 使用原子替换，新字段需兼容旧 tasks.json。不要把 Pydantic 对象直接作为 result，先 model_dump(mode="json")。
- FFmpeg 解码需设置超时并映射稳定错误码。分析算法变更同时验证短音频、变 BPM、无歌词与损坏文件。
- 引用必须一致：故事事件引用分析段落，Visual Bible 引用故事角色 ID，镜头引用事件/角色/场景，时间不重叠并覆盖歌曲。
- 渲染只写 project_dir/renders，生成只写 assets/generated/...；所有传入路径先证明位于项目根内。
- 新增适配器实现 get_capabilities 与统一提交/状态/取消/结果语义。不支持的能力明确报错，不能伪造成功。

## 前端约定

- 页面通过 useOutletContext 获取项目详情，不重复发多个 GET。服务端状态用 TanStack Query；useProject 在 queued/running 任务存在时轮询，终态停止。
- Zustand 只保存 UI 偏好；持久化字段用 partialize 白名单。
- 页面不直接 invoke。用 api.* 或专用 desktop service；在 API 边界执行 Zod parse。
- 真实素材通过 MediaSurface / resolveAssetUrl 解析；mock:// 由 ConceptArt 渲染，不在业务组件散落特殊分支。
- SCSS 位于 styles/_tokens、_base、_landing、_shell、_pages、_responsive。复用语义变量与组件，避免行内布局。
- 目标窗口最小 1120×720；窄视口隐藏 Inspector 并折叠侧栏。布局变更检查约 1480×920 与 776×864，观察溢出、遮挡和长中文。
- 浏览器 mock 使用模块级 sharedState：多个异步任务定时器必须修改同一个对象；每次从 localStorage 重新 parse 会让后完成的任务覆盖其他任务。
- 修改 mock 持久化结构时提升 STORAGE_KEY 版本。新真实 command 要有同形 mock，但真实运行时 isDesktopRuntime 为真时只走 invoke。

## 功能修改检查清单

新增创作阶段或 API：

1. Python：schema、业务函数、任务提交、GET/PATCH、失败处理、测试。
2. Rust：command 入参、工作流组 body、spawn_remote、apply_task_result 事务落库、详情读取、重试 endpoint 映射。
3. 前端：Zod、API、mock、查询刷新、空/失败/进行中状态、页面。
4. 确认备份自动包含新文件或表，恢复后可读。
5. 更新 README 能力矩阵与本文件的相关陷阱。

新增 Tauri command：

1. models.rs 增加输入类型。Tauri input struct 的 camelCase 与 command 参数 snake_case 是两个契约，不要混淆。
2. commands/mod.rs 做薄包装，错误经 respond 返回统一信封。
3. lib.rs 注册 handler；检查 capabilities/default.json 是否需权限。
4. api.ts 封装并 Zod，mock 实现同形行为。
5. 增加 service 或交互测试，不只测序列化。

## 测试要求

| 改动 | 至少运行 |
|---|---|
| 仅 SCSS/文案/展示 | npm run typecheck、npm run lint、npm run build，并看目标页面 |
| TS 业务/状态/API | 上项 + npm test；新算法补纯逻辑单测 |
| Python 音乐/创作/任务/渲染 | uv run --offline pytest；补失败与边界断言 |
| Rust 持久化/业务 | cargo fmt、cargo check --offline、cargo test --offline |
| 跨层流程 | 三层各自测试，再做真实浏览器或桌面冒烟，验证任务终态与持久结果 |

- 断言行为与数据不变量，不复刻实现细节。
- 音频测试用合成 WAV，不提交大体积或版权媒体。
- FFmpeg 测试验证文件存在、非空并尽量检查元数据/时长，不只 mock subprocess。
- 锁定、版本、失败不破坏已有资产、路径越界、重启恢复是高风险，优先覆盖。
- 测试依赖真实 FFmpeg；运行环境缺失时应报告未执行，不能静默 skip 后宣称通过。
- Python 测试的 Starlette TestClient 弃用警告来自上游，新增警告要区分来源，不随意屏蔽真实错误。

## 已知债务与易错点

- 前端 ESLint 10 使用 Babel TypeScript 解析器，因为仓库 TypeScript 7.1 尚不在稳定版 typescript-eslint 的声明支持范围内；类型语义继续由 `tsc` 门禁负责。`eslint.config.mjs` 仅对七个既有草稿同步/媒体编辑文件豁免 `react-hooks/set-state-in-effect`，新代码不得直接加入该清单；编辑这些文件时优先改为派生状态或 keyed draft，媒体导入自带的原曲不强制伪造 HTML 字幕轨。
- services/workflow.rs 较大，含大量 SQL 与编排。继续加功能时优先拆仓库与结果映射模块，不要复制 SQL。
- task_from_row 的列索引顺序必须与 TASK_COLUMNS 一致，改列需逐项验证并补读取测试。
- Python POST 只返回 remote task_id，Rust 轮询后 apply_task_result；不要假设 POST 同步返回最终结果。任务创建接口必须把 `Idempotency-Key` 传给 `TaskManager.submit`，并保留旧缓存缺少该字段时的兼容默认值。
- 真实分析器目前不识别调性，D minor 只存在于浏览器示例；不能把模板值当分析结果。
- local-procedural-v1 是 Pillow/FFmpeg 程序化适配器，不是生成式 AI。界面和文档必须保留区分。
- Python 媒体逻辑仍在 services/ai-service/app；独立 services/media-service 尚未拆分。拆分时保留协议与测试。
- Tauri bundle.active=false；Python 运行时打包、签名、更新器和安装包尚未实现。未真实构建安装包验证前不要标记发布完成。
- 浏览器 mock 仅用于视觉与交互演示；真实桌面回归需 npm run tauri -- dev，后续可加 Tauri driver E2E。
- 当前没有具体供应商的 SDK 适配器或真实云端账号回归；OpenAI 兼容与 ModelScope 魔塔流式文本适配器只覆盖模型注册、连接测试与显式选择后的故事 `StoryPlan` 路由，魔塔 AIGC 与 ComfyUI 适配器覆盖外部图像/视频任务的提交、状态、取回与结果校验，但协议回归使用本地模拟服务，未在真实云端模型、Checkpoint/视频节点包和显卡上验证画质或性能。仍无供应商专属云端媒体 SDK、操作系统凭证保险库、模型下载、自动费用路由、双语字幕、虚拟滚动或 4K 验证。
- 歌词语义 `local-lexical-v1` 是带原文证据的词汇/情绪启发式，必须保留来源标注；不得把它写成生成式模型或音乐学定论。`lyric_understanding` 与 `story.generation_meta` 目前保存在 JSON 内，旧记录缺字段走默认值，不为这类展示/溯源字段发数据库迁移。
- 注册文本模型只可在用户显式选择 `model_id`、模型已启用且通过 `model_load` 加载后用于故事生成与局部重写；缺失、未加载、停用、凭证缺失、HTTP 重定向、超时、非 JSON 或越界输出必须失败，不得静默回退成 `local-procedural-v1` 并宣称模型成功。模型 HTTP 客户端必须拒绝重定向，不能把 Bearer 凭证交给其他来源。`StoryPlan` 由 Python 做结构校验与 ID/时间分配，Rust 再把完整结果事务落库并记录实际模型来源。
- ModelScope 魔塔模型必须通过 `adapter_type = "modelscope"` 使用流式适配器：请求发送 `stream = true`，只聚合最终 `delta.content`；`delta.reasoning_content` 是推理过程，不得拼入 `StoryPlan`、任务结果、日志或错误详情。仅有推理没有最终回答必须失败。凭证只登记 `MODELSCOPE_API_KEY` 环境变量名，真实令牌不得进入源码、注册表、响应或项目数据库；模型 ID 与在线可用性必须由魔塔账号实测，不能把预设当作平台 SLA 或美元免费声明。
- ModelScope AIGC 必须走独立异步适配器：图片提交 `/v1/images/generations` 并带 `X-ModelScope-Async-Mode: true`，视频提交 `/v1/videos/generations`，轮询 `/v1/tasks/{task_id}` 时按图片/视频携带 `X-ModelScope-Task-Type`。魔塔视频模型必须显式登记 `generation_mode = text_to_video | image_to_video`，不得根据模型名字猜测；图生视频只可读取项目根内可解码的关键帧并编码成 data URL，不能把项目路径交给上游。产物 URL 下载不得携带 Bearer 凭证、不得跟随重定向；图片必须经 Pillow 重新解码，视频必须校验 MP4/WebM 文件头并经 FFprobe 校验尺寸、时长、帧率与可播放编码，失败时清理本次半成品。官方文档未提供可确认停止任务的取消接口，所以运行中取消必须返回 `TASK_CANCEL_FAILED`，不能伪称远端已停止。
- Nunchux Optimized 走独立同步适配器，鉴权只能用 `X-API-Key` 或等价 Bearer，凭证只引用环境变量（预设为 `NUNCHUX_API_KEY`）；连接测试用免费的 `/v1/credits`，不得用真实生成充当连通性测试。文生图模型 ID、tier、反向提示词/种子能力和尺寸约束必须按官方 Optimized 文档声明，没有声明的能力明确拒绝。视频当前只接 LTX 2.5/2.3：文生视频走 `/v1/video/generations`，图生视频走 `/v1/video/animations` 并只发送项目内可解码 PNG/JPEG 的 data URL；固定 24 FPS、1–15 秒、1280×720 或 1920×1080。需要公网 HTTPS 素材 URL 的 MiniMax/Cosmos 图生视频不得改传本地路径或伪称可用。同步响应输出地址必须立即以不带 API Key、拒绝重定向的请求下载，图像经 Pillow、视频经 MP4 文件头与 FFprobe 重新校验，失败清理半成品。同步请求没有可确认停止的远端任务接口，取消必须返回 `TASK_CANCEL_FAILED` 并提示可能继续计费，不能记成已确认取消。
- 故事局部重写是 `story_rewrite` 后台任务：Rust 请求携带当前故事与完整音乐分析，Python 仅允许改一个白名单部分，Rust 保持同一故事 ID、递增版本、回到草稿并先记录旧快照。人物/事件稳定 ID、时间槽和 `music_mapping` 引用不得被重写破坏；锁定时必须拒绝，解锁后再提交。本地规则引擎没有语义指令执行能力，必须拒绝非空 `instruction`，界面也只在注册文本模型下启用该输入。
- 完整生成结果落库前必须用关系表分配的版本号规范化 `result.version`，同一规范化 JSON 用于实体、历史快照和任务结果；不要让 Python 默认的 `version = 1` 与数据库 v2/v3 不一致。Zod 的歌词 schema 必须保留 `metadata`，否则校准载荷会经 Rust 删除重建歌词时丢失 `source`、`valence` 等逐行信息。
- 备份只接受 UUID 项目 ID，归档条目必须同时限制数量、单文件与总解压字节数；不能只依赖 `enclosed_name`。备份必须在项目无待处理任务且持有项目文件操作锁时创建，任务提交与同步文件导入也必须取得该锁。恢复应先按清单校验原始 `user_version`，再执行迁移并重新附加在途任务。注册表坏条目必须隔离并报告，不能阻止其他项目列出或任务恢复。音频导入由 Rust 调用受认证的内部 `/media/probe`，在复制前用 FFprobe 取得时长、采样率、声道、容器和编码，再写入资产与 `audio_sources`。
- 任务终态条件更新必须带当前状态约束；取消远端任务前不得先写本地 `cancelled`。执行器或模型适配器无法确认停止时返回 `TASK_CANCEL_FAILED`，不得把本地取消成功当作远端已停止。前端 API 中返回项目的业务调用必须在边界执行对应 Zod schema，不能用 TypeScript 泛型代替运行时校验。
- 时间轴裁剪与分割必须同步 `source_start` / `source_end`，并由 Rust 导出请求传给 Python；只改 `start_time` / `end_time` 会让左裁或后半段仍从素材 0 秒播放。单画面轨的手动移动与裁剪以相邻片段为硬边界，避免产生渲染器拒绝的重叠。
- 时间轴转场是画面片段的入点语义：`transition.type` 支持 `cut/dissolve/fade/wipe_left/slide_left`，旧 `soft_cut` 规范化为 `cut`；时长 0–2 秒且不得长于片段或早于时间轴起点。转场与 `effects`、`enabled` 必须进入锁定签名，不能通过改转场绕过锁定；媒体类型的画面/音频片段必须带有效 `relative_path`，不能静默降级为占位画面。Python 渲染器用 `concat` 与 `xfade` 实际合成，并以 Rust 传入的时间轴总时长补齐空隙和末段；只把 `transition_json` 存库或只让前端显示标签都不算完成。自动建议由 Rust `edit_planner` 按最新快照或编辑器传入的未保存草稿瞬态计算，不写入时间轴 JSON；界面刷新期间不得继续展示旧草稿建议，应用前仍须遵守轨道、片段和镜头锁定。
- 自动剪辑的歌词字幕来自分析结果中的 `lyrics`；成片软字幕只能读取时间轴的独立 `subtitle` 轨道，不能回退到画面片段的 `text`。字幕轨隐藏状态必须在 Rust 导出载荷中生效，单字幕轨的手动时间编辑不得越过相邻字幕。时间码展示先按显示精度取整，避免 `1.2` 被浮点截断成 `1.1`。
- 增量影响图由 Rust 从项目数据库中的显式 ID 引用计算，浏览器 mock 只用于同形演示。选择性重生成必须拒绝不属于本次影响范围的镜头、跳过锁定镜头，并保持历史素材不变；视频任务缺少主关键帧时应跳过并说明原因。
- Python 任务超时必须返回 `TASK_TIMEOUT` 并取消实际工作协程，FFmpeg 等子进程要在取消路径终止；任务日志使用稳定 `id` 由 Rust `INSERT OR IGNORE` 同步，不能在轮询时重复追加。`tasks.json` 新字段必须为旧缓存提供默认值；每次原子保存前保留上一完整快照，缓存及其备份均损坏时必须拒绝以空状态启动，不能在丢失幂等映射后静默重新执行外部任务。Rust 本地取消在远端任务 ID 尚未确认时只能返回 `TASK_CANCEL_FAILED` 并保持待对账状态；外层超时也要先尝试取消，并把真实确认结果写入 `details.cancellation_confirmed`。
- Visual Bible 参考图导入必须先验证 Visual Bible 未锁定并将文件复制到 `assets/references/{characters,locations}`；替换会创建新资产、递增规范版本并写入旧快照，不能覆盖旧文件。当前离线适配器不消费参考图，界面和文档不得把“已登记”表述为“已用于模型生成”。
- ComfyUI 注册必须区分 `adapter_type` 与 `model_type`；只有显式选择、启用且已加载的对应类型模型可执行，不得回退到 `local-procedural-v1`。图像工作流只允许 prompt/negative_prompt/seed/width/height/checkpoint，视频工作流才可额外使用 source_image/duration/fps；含 `source_image` 的视频工作流只能声明图生视频，否则只能声明文生视频。取消前必须查询队列，只对 `queue_running` 中的目标调用全局 `/interrupt`，排队项只做队列删除。HTTP 客户端拒绝重定向；参考图须实际可解码且限制尺寸；输出校验文件头，视频还必须经 FFprobe 验证实际尺寸、时长、帧率与可播放编码。任务完成时以结果中的实际 provider/model_id/model_version 覆盖初始估算来源。素材审核只追加 `reviews` 并维护 `shot_assets.is_primary`，不得把审核状态另写进 `assets`；拒绝的素材保留历史文件，但图生视频、选择性重生成与自动时间轴都必须排除最新审核为 `reject` 的结果，锁定镜头时拒绝审核变更。
- 版本恢复必须先把当前状态写入 `project_versions`，再创建新的草稿版本；锁定实体需先解锁，恢复不能删除后续历史。时间轴恢复还要重建 `timeline_tracks/timeline_clips`，镜头恢复要同步角色与场景关联表，视觉规范恢复要同步参考图引用。
- 分镜重排必须同时移动时间槽并阻止跨越锁定镜头；复制会把原镜头时长对半拆给副本，不复制生成素材；删除必须扩展相邻未锁定镜头以保证歌曲时间连续，至少保留一个镜头，并把现有时间轴标记为待重新构建。
- 故事、视觉规范与分镜的自动生成任务提交前和结果落库时都必须检查当前版本是否已锁定；用户可能在任务运行期间锁定内容，只做提交前检查不够。任何镜头内容变更都要同步 `storyboard_json` 并把已确认分镜退回草稿，仅切换镜头锁定时保留分镜批准状态。
- 手动编辑故事或 Visual Bible 时不得移除仍被下游引用的角色、故事事件、角色规范或场景规范稳定 ID。时间轴保存必须校验单字幕轨不重叠；渲染失败或取消要删除本次未完成的 MP4/SRT。Rust `ServiceClient` 必须保持拒绝重定向，避免把 loopback 会话凭证转发到其他来源。

- 质量档位自动路由仅在请求显式给出 `quality_tier` 且未指定 `model_id` 时启用；模型必须已启用、已加载，并满足任务类型/模式、最大分辨率、声明了列表时的精确支持分辨率与帧率、最大时长、最低显存，以及非空反向提示词和显式非负种子所对应的适配器能力。候选不得降到低于目标档位；先比较档位接近度，同一档位内本地优先，再比较估价和延迟，不能因“本地”而让电影级模型压过请求的标准档。显式模型同样检查 `max_cost_usd`，超限返回 `MODEL_BUDGET_EXCEEDED`。`estimated_cost_usd=null` 表示估价未登记，不能被当成免费模型；有预算上限时无法证明合规就必须拒绝。估价、延迟、显存与许可证是用户登记的运行期模型元数据，不能当作供应商实时报价或账单；当前没有跨任务累计预算。结果必须保留实际模型和 `routing` 理由，上游失败不得静默改走本地程序化引擎或更低档模型。
- 成片渲染任务必须在 `input_assets_json` 固定所用时间轴的 ID 与版本，结果与资产元数据保留同一组来源。渲染期间允许继续编辑时间轴，因此完成事务不得无条件更新“项目最新时间轴”；只有 ID 和版本仍匹配时才可标记 `rendered`，过期成片保留为历史资产并记录说明日志。

## 交付说明

最终说明应包含：用户可见结果与范围；关键文件及原因；契约、数据库或配置变更；实际运行的测试与结果；未验证风险；真实限制或后续依赖。

只有实际通过对应验证的能力才能写“已实现/已验证”。不要把目标、mock、示例数据或未运行构建说成真实结果。
