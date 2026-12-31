import type { ApiEnvelope, Asset, ImpactNode, ImpactRegenerateResult, ImpactReport, ImpactSourceType, MusicAnalysis, Project, ProjectDetail, ProjectVersion, Shot, Task, TaskLog, Timeline, TimelineSuggestionResult, TimelineTrack, VersionEntityType } from "@melodystory/shared-types";

const STORAGE_KEY = "melodystory.browser-preview.v12";
const now = () => new Date().toISOString();
const clone = <T,>(value: T): T => structuredClone(value);
const success = <T,>(data: T): ApiEnvelope<T> => ({ success: true, request_id: crypto.randomUUID(), data, error: null });
const failure = <T,>(code: string, message: string): ApiEnvelope<T> => ({ success: false, request_id: crypto.randomUUID(), data: null, error: { code, message } });

const sectionTypes = ["intro", "verse", "pre_chorus", "chorus", "verse", "bridge", "chorus", "outro"];
const sectionLabels = ["序曲", "主歌", "导歌", "副歌", "主歌", "桥段", "副歌", "尾声"];
const lyricTexts = ["雨落在旧站台的玻璃上", "我把回忆握成一束微光", "列车穿过没有名字的夜晚", "你在人海里轻声说别回头", "我看见黎明从缝隙里升起", "所有告别都变成了温柔的拥抱", "带着回声出发，向着光亮奔跑", "如果时间是一封未寄出的信", "就让风替我们写下收件人", "旧钟停在重逢前的一分钟", "而我终于听见回声里的你", "向着光亮，再奔跑一次"];
const mockLyricUnderstanding = {
  core_theme: "告别与释怀：承认失去，并带着记忆继续生活。",
  narrative_perspective: "第一人称与第二人称交替：叙述者回望被呼唤的‘你’，把未寄出的话放进声音里。",
  main_characters: ["林夏（叙述者）", "闻舟（被重新确认的同行者）"],
  relationships: ["叙述者与‘你’之间存在告别、误解与重新确认的关系", "陪伴让两人能够承受记忆中的真相"],
  time_and_space: ["时间线索：黎明、夜晚、昨天、明天", "空间线索：旧站台、列车、街、屋顶、城市"],
  emotional_shift: "由忧伤而内省转向明亮而坚定",
  key_imagery: ["雨（3 次）", "光（4 次）", "站台与列车（2 次）", "时间与钟表（3 次）", "回忆（2 次）"],
  metaphors: ["「雨」可读作情绪的遮掩与释放", "「光」可读作穿出困境的方向与希望", "「站台与列车」可读作相遇、错过与人生阶段的转换"],
  story_conflict: "人物被「告别与释怀」牵动，想保存熟悉的状态，却必须通过一次主动选择承认失去并继续生活。",
  ending_tendency: "倾向带着理解继续出发的温暖或释然结局",
  evidence: ["雨落在旧站台的玻璃上", "带着回声出发，向着光亮奔跑", "所有告别都变成了温柔的拥抱"],
  confidence: 0.86,
  source: "local-lexical-v1",
};

function buildAnalysis(audioAssetId = "asset-audio-demo"): MusicAnalysis {
  const duration = 218;
  const boundaries = [0, 14, 43, 61, 88, 117, 137, 170, 218];
  const sections = sectionTypes.map((type, index) => ({ id: `section-${index + 1}`, section_type: type, label: sectionLabels[index]!, start_time: boundaries[index]!, end_time: boundaries[index + 1]!, confidence: Number((0.86 + (index % 3) * 0.03).toFixed(2)), order_index: index, energy: [0.16, 0.38, 0.58, 0.96, 0.5, 0.68, 0.9, 0.27][index]! }));
  const beats = Array.from({ length: 334 }, (_, index) => ({ timestamp: Number((index * 60 / 92).toFixed(3)), beat_index: index, bar_index: Math.floor(index / 4), strength: index % 4 === 0 ? 0.94 : index % 2 === 0 ? 0.64 : 0.48, event_type: index % 4 === 0 ? "downbeat" : "beat" })).filter((beat) => beat.timestamp < duration);
  const lyrics = lyricTexts.map((text, index) => { const start = [0.8, 8.1, 16.4, 24.2, 31.8, 38.7, 51.6, 59.3, 68.2, 76.5, 95.1, 109.4][index]!; const section = sections.find((item) => item.start_time <= start && start < item.end_time); return { id: `lyric-${index + 1}`, line_index: index, text, start_time: start, end_time: start + 4.6, section_id: section?.id ?? null, metadata: { source: "estimated_timing", valence: [-0.2, 0.1, -0.1, 0.25, 0.4, 0.35, 0.5, 0.2, 0.3, -0.1, 0.4, 0.6][index]! }, emotion: ["眷恋", "忧伤", "迷茫", "眷恋", "希望", "希望", "炽热", "希望", "希望", "眷恋", "希望", "炽热"][index]! }; });
  const emotion_curve = Array.from({ length: 28 }, (_, index) => { const progress = index / 27; const wave = Math.sin(progress * Math.PI); return { timestamp: Number((progress * duration).toFixed(2)), valence: Number((-0.28 + progress * 0.7 + Math.sin(index * 0.9) * 0.08).toFixed(2)), arousal: Number(Math.max(0.08, Math.min(1, 0.2 + wave * 0.65 + Math.sin(index * 1.7) * 0.08)).toFixed(2)), intensity: Number((0.18 + wave * 0.72).toFixed(2)), emotion_label: index < 5 ? "内省" : index < 12 ? "温暖" : index < 22 ? "激昂" : "明亮", source: "signal" }; });
  return { id: "analysis-echo-001", audio_asset_id: audioAssetId, duration, bpm: 92, key_signature: "D minor", time_signature: "4/4", confidence: 0.87, beats, sections, lyrics, emotion_curve, lyric_understanding: mockLyricUnderstanding, metadata: { sample_rate: 44100, channels: 2, format: "wav", codec: "pcm_s16le", analyzer: "melodystory-signal-v2", waveform: Array.from({ length: 144 }, (_, index) => Number((0.18 + Math.abs(Math.sin(index * 0.17)) * 0.42 + Math.abs(Math.sin(index * 0.041)) * 0.32).toFixed(3))) } };
}

function buildShots(storyboardId = "board-echo-001"): Shot[] {
  const count = 18;
  const sizes = ["extreme_wide", "wide", "medium", "medium_close", "close_up", "detail"];
  const angles = ["eye_level", "low_angle", "high_angle", "over_shoulder", "dutch_angle"];
  const motions = ["slow_push_in", "locked", "pan_left", "pan_right", "handheld_follow", "crane_up", "rack_focus"];
  const actions = ["雨滴滑过站台灯箱，旧时钟的指针轻轻颤动", "林夏穿过玻璃门，风衣下摆掠过潮湿的地面", "手指抚过怀表内侧，停在十一月十七日", "闻舟站在剪票口，把一封没有署名的信藏回口袋", "列车驶过，车窗倒影里的两人没有看向彼此", "林夏抬头，霓虹在瞳孔里碎成一条河", "一段童年记忆从走廊尽头亮起", "纸风车在无风的房间里缓慢转动", "旧式放映机投出从未冲洗的底片", "所有记忆人物同时回头，光从门口涌入", "林夏与闻舟隔着雨幕重新并肩", "怀表在掌心重新走动，秒针与鼓点重合", "林夏把信放进站台的邮筒，没有回头", "镜头越过屋顶，城市在第一束晨光里展开", "纸风车停住，白色裙摆从画面边缘掠过", "旧钟敲响，站台的灯一盏一盏亮起", "两人之间第一次出现真实的笑容", "林夏走向出口，把怀表留在长椅上", "玻璃上的雨痕映出多年后的旧站台", "镜头升起，人物成为晨光里的暖色剪影", "所有的门同时打开，记忆变成一群飞鸟", "怀表盖合上，回声在空站台里逐渐温柔", "纸风车落进一束琥珀色的光", "列车远去，站台标牌从模糊变得清晰", "林夏停在出口前，听见身后那声熟悉的呼唤", "两人一起穿过晨光，衣角被风托起", "怀表被打开，这一次指针走向明天", "镜头缓缓拉远，整座城市像一张正在显影的底片", "最后一滴雨落下，旧站台在光里安静下来", "黑场前的一束暖光留在画面中央", "歌名以手写字迹在雾玻璃上短暂浮现", "晨光中的车站群鸟飞过，画面淡出", "留下的怀表被一只手轻轻拿起"];
  return actions.slice(0, count).map((action, index) => {
    const start = Number((218 * index / count).toFixed(2)); const end = Number((218 * (index + 1) / count).toFixed(2));
    const section = sectionTypes[Math.min(7, Math.floor(index / count * 8))]!;
    return { id: `shot-${String(index + 1).padStart(3, "0")}`, storyboard_id: storyboardId, shot_code: `S${String(index + 1).padStart(3, "0")}`, title: ["雨夜旧站", "逆光来客", "停在十一月的表", "未署名的信", "错身的列车", "霓虹倒影", "走廊尽头", "无风的纸风车", "未冲洗的底片", "记忆回头", "隔雨并肩", "秒针重合", "寄往昨天", "第一束晨光", "白色裙摆", "灯一盏盏亮起", "真实的笑", "留在长椅上的怀表"][index]!, description: `${action}。镜头以${sizes[index % sizes.length]}景别承接${section}段落的情绪，前后镜头保持同一主光方向。`, story_event_id: `event-${Math.min(7, Math.floor(index / count * 8)) + 1}`, music_section_id: `section-${Math.min(7, Math.floor(index / count * 8)) + 1}`, start_time: start, end_time: end, shot_type: index === 0 || index === count - 1 ? "establishing" : "narrative", shot_size: sizes[index % sizes.length]!, camera_angle: angles[(index * 2) % angles.length]!, camera_motion: motions[(index * 3) % motions.length]!, characters: index % 4 === 3 ? [] : index < 3 || index > 13 ? ["character-linxia", "character-wenzhou"] : ["character-linxia"], locations: [`location-${(index % 4) + 1}`], action, emotion: index < 5 ? "克制 · 内省" : index < 12 ? "温柔 · 期待" : index < 15 ? "明亮 · 坚定" : "平静 · 释然", composition: `三分法构图，主体位于画面${index % 2 === 0 ? "左" : "右"}侧三分之一，前中后景层次清晰；${sizes[index % sizes.length]}景别保留视线空间`, visual_description: `${action}。${sizes[index % sizes.length]}，${angles[(index * 2) % angles.length]}，湿润材质与琥珀色实用光。`, image_prompt: `电影感动画，${action}，${sizes[index % sizes.length]}，${angles[(index * 2) % angles.length]}，深海蓝阴影与琥珀色实用光，细腻胶片颗粒，保持角色面部和服装连续，16:9，无文字`, video_prompt: `${action}，摄影机${motions[(index * 3) % motions.length]}，动作与 92 BPM 的音乐呼吸一致，人物外观和场景光线连续，不切镜`, generation_strategy: index % 5 === 4 ? "keyframe_only" : index % 4 === 3 ? "still_with_motion" : "image_to_video", continuity_constraints: ["同一角色脸型与服装配色", "主光保持从左上方进入", "屏幕运动方向匹配音乐重拍"], order_index: index, status: index < 10 ? "generated" : index < 12 ? "approved" : "draft", is_locked: index >= 10 && index < 12 }; });
}

function buildSeed(): ProjectDetail {
  const stamp = "2026-12-30T06:20:00.000Z";
  const analysis = buildAnalysis();
  const story = {
    id: "story-echo-001", analysis_id: analysis.id, version: 2, title: "回声车站", theme: "记忆并非为了将人留在过去，而是让我们辨认出真正想去的方向。", logline: "一只停在十一月十七日的旧怀表，让林夏走进记忆与现实交界的旧站，在歌声里完成一次迟到而温柔的告别。", synopsis: "林夏过着秩序井然却总像缺少一格底片的生活。一次偶然，她与闻舟循着旧怀表留下的线索，来到一座收藏人们未竟心愿的旧站。每穿过一道门，歌词里的意象便在现实里浮现：雨、霓虹、列车与沉默，都指向同一段被误读的往事。当副歌再次响起，林夏终于明白，告别并不意味着遗忘。最后的回声里，她没有回到过去，而是把过去带到了更远的未来。", narrative_mode: "imagery_expansion", narrative_style: "cinematic", generation_meta: { engine: "local-procedural-v1", model_id: null, prompt_version: "story-v0.2", lyric_understanding: "local-lexical-v1" }, status: "approved", is_locked: true,
    characters: [{ id: "character-linxia", name: "林夏", role: "主角 · 记忆记录者", description: "把关于旧站的记忆收藏在胶片与旧物里的年轻记录者。她相信只要足够仔细，就能从消逝的事物里找回尚未说完的话。", appearance: ["二十多岁", "微卷黑发", "沉静而敏锐的眼睛"], personality: ["克制", "执着", "善于观察"], costume: ["深蓝长风衣", "旧胶片相机", "琥珀色围巾"], arc: "从紧握过去，到学会让记忆成为继续前行的光。" }, { id: "character-wenzhou", name: "闻舟", role: "同行者", description: "一个总能从失落里辨认出方向的人，与林夏共同追寻回声的答案。他的沉默并非疏离，而是替一段记忆保守秘密。", appearance: ["清瘦高挑", "短黑发", "温和的侧脸轮廓"], personality: ["坦率", "耐心", "带一点幽默"], costume: ["米白衬衫", "炭灰马甲", "黄铜怀表"], arc: "从陪伴者，变为愿意共同承担选择的人。" }, { id: "character-xiaoman", name: "小满", role: "记忆化身", description: "只存在于林夏童年记忆里的女孩，也是整段旅程最后的钥匙。", appearance: ["十二岁模样", "麻花辫"], personality: ["明亮", "勇敢"], costume: ["白色连衣裙", "纸风车"], arc: "让被误读多年的告别得到新的解释。" }],
    events: analysis.sections.map((section, index) => ({ id: `event-${index + 1}`, title: ["启程：雨夜旧站", "日常的裂隙", "线索浮现", "情感迸发：未冲洗的底片", "逆光中的同行", "真相转折：无风的纸风车", "回声重叠", "带着晨光出发"][index]!, description: ["雨后的玻璃反射出尚未登场的人影，旧时钟比城市慢了一分钟。", "林夏在旧物里发现停走的怀表，日常第一次出现细小裂缝。", "闻舟带来一封未署名的信，纸页上是童年的笔迹。", "音乐第一次完全打开，所有被回避的记忆以光影包围主角。", "两人穿过雨幕，在并肩中重新建立信任。", "无风的房间转动着纸风车，林夏终于读懂那场告别。", "过去与现在在副歌中同时抵达，主角作出主动选择。", "镜头上升，人物成为辽阔晨光里的暖色剪影。"][index]!, event_type: section.section_type, start_time: section.start_time, end_time: section.end_time, order_index: index, music_section_id: section.id, emotion: section.section_type === "chorus" ? "热烈明亮" : section.section_type === "bridge" ? "震动 · 顿悟" : "克制内省" })),
    conflicts: ["林夏想保存记忆，却发现唯有改变与记忆的关系才能继续前行", "闻舟对真相的沉默让信任出现裂缝", "真正的告别不是离开某个人，而是允许自己重新讲述那段往事"], turning_points: ["怀表内侧出现不属于今年的日期", "副歌中的乐句让林夏意识到那场告别被自己误读了多年", "闻舟坦白自己也一直替这段记忆守门", "小满的纸风车停住，时间第一次不再循环"], climax: { event_id: "event-7", title: "灯光重新亮起", description: "音乐能量最强的段落，所有被回避的画面同时出现，林夏主动打开怀表。" }, ending: { type: "bittersweet_hope", title: "带着回声出发", description: "旧站的门在身后合上，前方并非圆满的童话，而是清醒、明亮而自愿的继续。" }, music_mapping: analysis.sections.map((section, index) => ({ section_id: section.id, story_event_id: `event-${index + 1}`, intensity: section.energy, visual_idea: ["雨玻璃中的倒影", "真实与记忆重叠的街巷", "钟表、脚步与心跳同拍", "空间打开，记忆以流动光影包围人物", "隔雨前行，光线跟随人物", "成年与童年动作匹配剪辑", "辽阔空间中的反向追踪长镜头", "镜头上升，人物成为一点暖光"][index]! })),
  };
  const palette = [{ hex: "#071923", name: "深海夜蓝" }, { hex: "#E7A544", name: "钨丝琥珀" }, { hex: "#F4E9D8", name: "雾白" }, { hex: "#D6533D", name: "暮色朱红" }];
  const bible = { id: "bible-echo-001", story_id: story.id, version: 1, art_style: { primary: "cinematic_anime", secondary: "cinematic", description: "以电影级日系动画的造型为主体，结合真人电影的镜头语言；现实场景保留触感，记忆场景允许克制的超现实延展。" }, color_palette: palette, lighting_rules: ["主光从左上方进入，相邻镜头保持连续", "回忆段落只使用画内实用光与柔和反射光", "高潮段允许一道贯穿画面的琥珀色逆光"], camera_rules: ["人物轴线关系始终清晰", "情绪转折使用缓慢推近或横向移动", "每段副歌只使用一次显著运动反差"], texture_rules: ["统一细腻胶片颗粒", "湿玻璃散射高光", "织物保留纹理，不使用塑料质感"], character_bibles: story.characters.map((character) => ({ ...character, age_appearance: character.appearance[0] ?? "与故事年龄设定一致", hairstyle: character.appearance.filter((item) => /发|辫|刘海/.test(item)), body_features: character.appearance.slice(1), emotional_expression: character.personality.join("，"), locked_traits: ["face", "hairstyle", "costume_color"], prompt: `${character.name}，${character.description}，${character.appearance.join("，")}，${character.costume.join("，")}，保持同一张脸与服装材质`, negative_prompt: `改变${character.name}的脸型, 更换发型, 服装颜色漂移, 多余肢体` })), location_bibles: [{ id: "location-1", name: "旧站大厅", description: "废弃车站改造的记忆中转站，高窗将光线切成细长的琥珀色薄片。", motifs: ["悬挂的旧钟", "湿润地面倒影", "黄铜剪票口"], lighting: "主光来自高窗，暖色边光勾勒人物", base_prompt: "废弃车站改造的记忆中转站，高窗将光线切成细长的琥珀色薄片，悬挂旧钟与湿润地面倒影", negative_prompt: "布局突变, 光源方向反转, 随机文字" }, { id: "location-2", name: "雨夜长街", description: "霓虹被雨水揉开的城市边缘，玻璃橱窗里摆着无人认领的旧物。", motifs: ["有轨电车", "手写路牌", "玻璃倒影"], lighting: "青色环境光与琥珀色招牌光交错", base_prompt: "霓虹被雨水揉开的城市边缘，有轨电车、手写路牌与玻璃倒影", negative_prompt: "白昼晴天, 塑料质感, 随机文字" }, { id: "location-3", name: "屋顶花园", description: "可以看见整座城市呼吸的开阔屋顶，玻璃温室里种着不会凋谢的白花。", motifs: ["玻璃温室", "风中的白布", "落日轮廓"], lighting: "低角度暖色轮廓光", base_prompt: "看见整座城市呼吸的开阔屋顶，玻璃温室、风中的白布与落日轮廓", negative_prompt: "封闭室内, 正午硬光, 随机文字" }, { id: "location-4", name: "记忆放映室", description: "循环播放未完成记忆的小影院，红座椅像一排等待被打开的抽屉。", motifs: ["旧式放映机", "浮动尘埃", "红色座椅"], lighting: "放映机光束作为唯一主光", base_prompt: "循环播放未完成记忆的小影院，旧式放映机光束穿过浮动尘埃与红色座椅", negative_prompt: "明亮顶灯, 空座椅, 随机文字" }], prop_bibles: [{ id: "prop-1", name: "停在十一月的怀表", description: "黄铜外壳有一道细划痕，表盖内侧刻着未完成日期。", continuity: ["始终由林夏保管", "表盘停在 11:47"], prompt: "旧黄铜怀表，表盖内侧刻着未完成日期，表盘停在 11:47", negative_prompt: "全新表壳, 数字时钟" }, { id: "prop-2", name: "折射光的蓝玻璃", description: "来自旧站窗上的不规则蓝色玻璃，只折射暖色与青色两束光。", continuity: ["只在记忆转场出现"], prompt: "不规则蓝色旧玻璃片，只折射暖色与青色两束光", negative_prompt: "完整玻璃窗, 随机颜色光斑" }], global_prompt: "cinematic anime, tactile 2D animation with filmic lighting, deep ocean blue shadows, tungsten amber practical lights, mist white negative space, restrained coral accent, fine film grain, consistent character faces and wardrobe", negative_prompt: "extra fingers, deformed face, inconsistent costume, watermark, logo, low detail, oversaturated, random text", consistency_level: "high", status: "approved", is_locked: true };
  const shots = buildShots(); const storyboard = { id: "board-echo-001", story_id: story.id, visual_bible_id: bible.id, version: 2, title: "《回声车站》视觉分镜", shots, status: "approved", is_locked: false, settings: { target_shot_count: 18, shot_density: "balanced", music_driven: true, bpm: 92 } };
  const assets: Asset[] = [{ id: "asset-audio-demo", asset_type: "audio", relative_path: "source/audio/echo-station.wav", mime_type: "audio/wav", file_size: 38_416_912, checksum: "84c7a1", duration: 218, metadata: { title: "回声车站", artist: "示例音轨", bpm: 92 }, created_at: stamp }, ...shots.slice(0, 10).map((shot, index) => ({ id: `asset-image-${index + 1}`, asset_type: "image", relative_path: `mock://generated/${shot.shot_code}.png`, mime_type: "image/png", file_size: 842_112 + index * 3191, checksum: `mock-${shot.shot_code}`, width: 1280, height: 720, metadata: { shot_id: shot.id, role: "keyframe", prompt: shot.image_prompt, seed: 42 + index }, created_at: stamp }))];
  const tasks: Task[] = [{ id: "task-demo-image-001", project_id: "project-echo-station", task_type: "image_generation", shot_id: shots[8]!.id, provider: "Melodystory", model_id: "local-procedural-v1", prompt: shots[8]!.image_prompt, parameters: {}, input_assets: [], output_assets: [{ id: "asset-image-9" }], status: "completed", progress: 100, retry_count: 0, created_at: "2026-12-30T06:18:00.000Z", started_at: "2026-12-30T06:18:01.000Z", finished_at: "2026-12-30T06:18:03.000Z" }, { id: "task-demo-analysis", project_id: "project-echo-station", task_type: "music_analysis", shot_id: null, provider: "Melodystory", model_id: "melodystory-signal-v2", prompt: "分析歌曲结构、节拍、歌词与情绪", parameters: {}, input_assets: [], output_assets: [], status: "completed", progress: 100, retry_count: 0, created_at: "2026-12-30T06:03:00.000Z", started_at: "2026-12-30T06:03:01.000Z", finished_at: "2026-12-30T06:03:06.000Z" }];
  const settings = { aspectRatio: "16:9", width: 1920, height: 1080, fps: 24, visualStyle: "cinematic_anime" };
  const project: Project = { id: "project-echo-station", name: "回声车站", description: "一首关于告别、记忆与继续前行的音乐电影。", status: "active", current_stage: "storyboard", settings, schema_version: 2, created_at: "2026-12-30T06:00:00.000Z", updated_at: stamp };
  const detail: ProjectDetail = { project, analysis, story, visual_bible: bible, storyboard, shots, timeline: null, assets, tasks, lyrics_text: analysis.lyrics.map((line) => `[${new Date((line.start_time ?? 0) * 1000).toISOString().slice(14, 23)}]${line.text}`).join("\n") };
  detail.timeline = buildTimeline(detail);
  return detail;
}

interface MockState { projects: Record<string, ProjectDetail>; versions: Record<string, ProjectVersion[]>; models: Record<string, Record<string, unknown>> }
function builtinMockModels(): Record<string, Record<string, unknown>> {
  return {
    "local-procedural-v1:image": { id: "local-procedural-v1:image", model_id: "local-procedural-v1", model_type: "image", name: "离线概念帧引擎", provider: "MelodyStory", model_version: "1.0.0", deployment_type: "local", enabled: true, loaded: true, registered: false, status: "available", quality_tier: "draft", estimated_cost_usd: 0, expected_latency_seconds: 2, min_vram_gb: 0, license_name: "内置组件", capabilities: { model_type: "image", supported_tasks: ["text_to_image"], supports_negative_prompt: false, supports_seed: true, max_resolution: "2048×2048", description: "离线程序化概念帧适配器，用于无模型环境下验证完整创作链路。" } },
    "local-procedural-v1:video": { id: "local-procedural-v1:video", model_id: "local-procedural-v1", model_type: "video", name: "离线关键帧运镜引擎", provider: "MelodyStory", model_version: "1.0.0", deployment_type: "local", enabled: true, loaded: true, registered: false, status: "available", quality_tier: "draft", estimated_cost_usd: 0, expected_latency_seconds: 4, min_vram_gb: 0, license_name: "内置组件", capabilities: { model_type: "video", supported_tasks: ["image_to_video"], supports_negative_prompt: false, supports_seed: false, max_resolution: "1920×1080", max_duration: 30, supports_reference_images: true, description: "使用 FFmpeg 将关键帧合成为可剪辑镜头。" } },
  };
}

function resolveMockModel(state: MockState, modelType: "text" | "image" | "video", explicitId: string | null, qualityTier: string | null, maxCost: number | null, requirements: { mode?: string; width?: number; height?: number; duration?: number; negativePromptRequired?: boolean; seedRequired?: boolean } = {}): { modelId: string } | { code: string; message: string } {
  const rank: Record<string, number> = { draft: 0, standard: 1, cinematic: 2 };
  const models = Object.values(state.models);
  const cost = (model: Record<string, unknown>): number | null => { const raw = model.estimated_cost_usd; if (raw == null || raw === "" || typeof raw === "boolean") return null; const value = Number(raw); return Number.isFinite(value) && value >= 0 && value <= 1000 ? value : null; };
  if (maxCost != null && (!Number.isFinite(maxCost) || maxCost < 0 || maxCost > 1000)) return { code: "INVALID_REQUEST", message: "单任务费用上限必须在 0 到 1000 美元之间" };
  if (explicitId) {
    const model = models.find((item) => String(item.model_type) === modelType && (item.id === explicitId || item.model_id === explicitId));
    if (!model) return { code: "MODEL_UNAVAILABLE", message: "所选模型不存在或未注册" };
    const selectedCost = cost(model);
    if (maxCost != null && (selectedCost == null || selectedCost > maxCost)) return { code: "MODEL_BUDGET_EXCEEDED", message: selectedCost == null ? "所选模型未登记费用估价，无法确认其符合单任务费用上限" : `所选模型单任务估价 $${selectedCost.toFixed(2)} 超过费用上限 $${maxCost.toFixed(2)}` };
    const capabilities = (model.capabilities ?? {}) as Record<string, unknown>;
    if (requirements.negativePromptRequired && capabilities.supports_negative_prompt !== true) return { code: "INVALID_REQUEST", message: "所选模型不消费反向提示词" };
    if (requirements.seedRequired && capabilities.supports_seed !== true) return { code: "INVALID_REQUEST", message: "所选模型不支持固定随机种子" };
    return { modelId: String(model.model_id ?? model.id) };
  }
  if (!qualityTier) {
    const local = models.find((model) => String(model.model_type) === modelType && model.model_id === "local-procedural-v1");
    const capabilities = (local?.capabilities ?? {}) as Record<string, unknown>;
    if (requirements.negativePromptRequired && capabilities.supports_negative_prompt !== true) return { code: "INVALID_REQUEST", message: "离线程序化适配器不消费反向提示词" };
    if (requirements.seedRequired && capabilities.supports_seed !== true) return { code: "INVALID_REQUEST", message: "离线程序化适配器不支持固定随机种子" };
    return { modelId: "local-procedural-v1" };
  }
  if (!(qualityTier in rank)) return { code: "INVALID_REQUEST", message: "质量档位仅支持 draft、standard 或 cinematic" };
  const expectedTask = modelType === "text" ? "chat_completions" : modelType === "image" ? "text_to_image" : requirements.mode ?? "image_to_video";
  const capable = models.filter((model) => {
    if (model.model_type !== modelType || model.enabled === false || model.loaded !== true) return false;
    const capabilities = (model.capabilities ?? {}) as Record<string, unknown>;
    if (!Array.isArray(capabilities.supported_tasks) || !capabilities.supported_tasks.includes(expectedTask)) return false;
    if (requirements.negativePromptRequired && capabilities.supports_negative_prompt !== true) return false;
    if (requirements.seedRequired && capabilities.supports_seed !== true) return false;
    if (rank[String(model.quality_tier ?? "standard")]! < rank[qualityTier]!) return false;
    const resolution = typeof capabilities.max_resolution === "string" ? capabilities.max_resolution.match(/(\d+)\s*[x×]\s*(\d+)/i) : null;
    if (resolution && requirements.width && requirements.height && (requirements.width > Number(resolution[1]) || requirements.height > Number(resolution[2]))) return false;
    if (typeof capabilities.max_duration === "number" && requirements.duration && requirements.duration > capabilities.max_duration) return false;
    return model.deployment_type !== "local" || Number(model.min_vram_gb ?? 0) <= 8;
  });
  if (!capable.length) return { code: "MODEL_UNAVAILABLE", message: `没有已启用并加载的模型满足 ${modelType}/${qualityTier} 档要求` };
  const affordable = capable.filter((model) => maxCost == null || (cost(model) != null && cost(model)! <= maxCost));
  if (!affordable.length) return { code: "MODEL_BUDGET_EXCEEDED", message: `满足${qualityTier}档的模型缺少费用估价或均超过费用上限 $${maxCost!.toFixed(2)}` };
  const local = affordable.filter((model) => model.deployment_type === "local");
  const candidates = local.length ? local : affordable;
  const sortCost = (model: Record<string, unknown>) => cost(model) ?? Number.MAX_VALUE;
  const selected = [...candidates].sort((left, right) => rank[String(left.quality_tier ?? "standard")]! - rank[qualityTier]! - (rank[String(right.quality_tier ?? "standard")]! - rank[qualityTier]!) || sortCost(left) - sortCost(right) || Number(left.expected_latency_seconds ?? 0) - Number(right.expected_latency_seconds ?? 0) || String(left.id).localeCompare(String(right.id)))[0]!;
  return { modelId: String(selected.model_id ?? selected.id) };
}
const mockImagePlaceholders = new Set(["prompt", "negative_prompt", "seed", "width", "height", "checkpoint"]);
const mockVideoPlaceholders = new Set([...mockImagePlaceholders, "source_image", "duration", "fps"]);
function validateMockComfyWorkflow(workflow: Record<string, unknown> | null, modelType: string) {
  if (!workflow) return modelType === "video" ? "视频工作流必须显式提供 workflow_json" : null;
  const nodes = Object.values(workflow);
  if (!nodes.length || nodes.length > 500 || nodes.some((node) => !node || typeof node !== "object" || Array.isArray(node) || typeof (node as Record<string, unknown>).class_type !== "string" || typeof (node as Record<string, unknown>).inputs !== "object")) return "ComfyUI 工作流节点需要 class_type 与对象 inputs";
  const encoded = JSON.stringify(workflow); if (encoded.length > 1_000_000) return "ComfyUI 工作流不能超过 1 MB";
  const allowed = modelType === "video" ? mockVideoPlaceholders : mockImagePlaceholders;
  const names = [...encoded.matchAll(/\{\{([^{}]*)\}\}/g)].map((match) => match[1]!);
  if (names.some((name) => !allowed.has(name))) return "ComfyUI 工作流包含当前模型类型不支持的占位符";
  const residual = encoded.replace(/\{\{[^{}]*\}\}/g, "");
  return residual.includes("{{") ? "ComfyUI 工作流包含未闭合或格式错误的占位符" : null;
}
function mockComfyCapabilities(modelId: string, modelType: string, workflow: Record<string, unknown> | null) {
  const hasWorkflow = Boolean(workflow);
  const encoded = JSON.stringify(workflow ?? {});
  const has = (name: string) => modelType === "image" && !hasWorkflow ? mockImagePlaceholders.has(name) : encoded.includes(`{{${name}}}`);
  const sourceReference = modelType !== "image" && has("source_image");
  const tasks = modelType === "image" ? ["text_to_image"] : modelType === "video" ? [sourceReference ? "image_to_video" : "text_to_video"] : ["chat_completions"];
  return { model_id: modelId, model_type: modelType, supported_tasks: tasks, supported_inputs: modelType === "video" ? (sourceReference ? ["text", "image/png", "image/jpeg"] : ["text"]) : ["text"], supported_outputs: modelType === "text" ? ["text"] : modelType === "image" ? ["image/png"] : ["video/mp4"], supports_reference_images: sourceReference, supports_negative_prompt: modelType === "text" || has("negative_prompt"), supports_seed: modelType === "text" || has("seed"), description: modelType === "text" ? "浏览器预览中的 OpenAI 兼容文本模型配置" : "浏览器预览中的 ComfyUI 工作流配置；真实生成仍需在桌面服务执行" };
}
function mockModelScopeCapabilities(modelId: string, modelType: string, generationMode: string) {
  if (modelType === "text") return { model_id: modelId, model_type: "text", supported_tasks: ["chat_completions"], supported_inputs: ["text"], supported_outputs: ["text"], supports_reference_images: false, supports_negative_prompt: false, supports_seed: false, transport: "openai_compatible_sse", reasoning_content_handling: "ignored", description: "浏览器预览中的魔塔 API-Inference 流式文本模型配置" };
  const sourceReference = modelType === "video" && generationMode === "image_to_video";
  return { model_id: modelId, model_type: modelType, supported_tasks: modelType === "image" ? ["text_to_image"] : [generationMode], supported_inputs: sourceReference ? ["text", "image/png", "image/jpeg", "image/webp"] : ["text"], supported_outputs: modelType === "image" ? ["image/png", "image/jpeg", "image/webp"] : ["video/mp4", "video/webm"], max_resolution: modelType === "image" ? "2048x2048" : null, max_duration: modelType === "video" ? 10 : null, supports_reference_images: sourceReference, supports_negative_prompt: true, supports_seed: true, transport: "modelscope_aigc_async", async_task_type: modelType === "image" ? "image_generation" : "video_generation", description: `浏览器预览中的魔塔 API-Inference ${modelType === "image" ? "文生图" : "视频"}异步配置` };
}
const mockNunchuxImageModels = new Set(["nunchux-flux.2-klein-4b", "nunchux-flux.2-klein-9b", "nunchux-flux.2-klein-4b-base", "nunchux-flux.2-klein-9b-base", "nunchux-flux.1-schnell", "nunchux-flux.1-dev", "nunchux-flux.2-dev", "nunchux-flux.2-dev-flash", "nunchux-flux.3-image-klein", "nunchux-flux.3-image-klein-base", "nunchux-qwen-image", "nunchux-qwen-image-2512-lightning", "nunchux-qwen-image-2512", "nunchux-qwen-image-2.1", "nunchux-qwen-image-2.1-turbo", "nunchux-hidream-o1-image", "nunchux-hidream-o1-image-flash", "nunchux-ideogram-4", "nunchux-ideogram-4-flash", "nunchux-z-image-turbo", "nunchux-krea-2-turbo", "nunchux-cosmos-3-super-t2i"]);
const mockNunchuxNegativeModels = new Set(["nunchux-flux.2-klein-4b-base", "nunchux-flux.2-klein-9b-base", "nunchux-flux.1-dev", "nunchux-flux.3-image-klein-base", "nunchux-qwen-image", "nunchux-qwen-image-2512", "nunchux-qwen-image-2.1"]);
const mockNunchuxVideoModels = new Set(["nunchux-ltx-2.5-video", "nunchux-ltx-2.3-video"]);
function mockNunchuxCapabilities(modelId: string, modelType: string, modelName: string, generationMode: string) {
  if (modelType === "image") return { model_id: modelId, model_type: "image", supported_tasks: ["text_to_image"], supported_inputs: ["text"], supported_outputs: ["image/png", "image/jpeg", "image/webp"], max_resolution: null, supports_reference_images: false, supports_negative_prompt: mockNunchuxNegativeModels.has(modelName), supports_seed: true, transport: "nunchux_optimized_sync", description: `浏览器预览中的 Nunchux Optimized 同步文生图配置 · ${modelName}` };
  return { model_id: modelId, model_type: "video", supported_tasks: [generationMode], supported_inputs: generationMode === "image_to_video" ? ["text", "image/png", "image/jpeg"] : ["text"], supported_outputs: ["video/mp4"], max_resolution: "1920x1080", max_duration: 15, supported_resolutions: ["1280x720", "1920x1080"], supported_frame_rates: [24], supports_reference_images: generationMode === "image_to_video", supports_negative_prompt: false, supports_seed: true, transport: "nunchux_optimized_sync", description: `浏览器预览中的 Nunchux Optimized LTX 同步视频配置 · ${modelName} · ${generationMode}` };
}
type MockTask = Omit<Task, "output_assets" | "result"> & { output_assets: Array<{ id: string }>; result?: unknown };
let sharedState: MockState | null = null;

function loadState(): MockState {
  if (sharedState) return sharedState;
  try { const saved = localStorage.getItem(STORAGE_KEY); if (saved) { const parsed = JSON.parse(saved) as MockState; if (!parsed.models) parsed.models = builtinMockModels(); sharedState = parsed; return sharedState; } } catch { /* preview remains usable without storage */ }
  const detail = buildSeed();
  const priorStory = clone(detail.story!); priorStory.title = "回声车站 · 初稿"; priorStory.version = 1; priorStory.status = "draft"; priorStory.is_locked = false; priorStory.logline = "一只旧怀表把林夏带回记忆中的旧站，她必须在歌声结束前找到告别的答案。";
  const priorBible = clone(detail.visual_bible!); priorBible.art_style.primary = "watercolor"; priorBible.art_style.secondary = "cinematic"; priorBible.version = 1; priorBible.status = "draft"; priorBible.is_locked = false; priorBible.global_prompt = "watercolor memory film, soft paper texture, muted amber practical light, consistent character silhouettes";
  const seed: MockState = { projects: { "project-echo-station": detail }, models: builtinMockModels(), versions: { "project-echo-station": [
    { id: "version-seed-story", entity_type: "story", entity_id: detail.story!.id, version: 1, change_summary: "初稿故事提案", snapshot: priorStory as unknown as Record<string, unknown>, created_at: "2026-12-29T08:00:00.000Z" },
    { id: "version-seed-bible", entity_type: "visual_bible", entity_id: detail.visual_bible!.id, version: 1, change_summary: "水彩方向视觉草案", snapshot: priorBible as unknown as Record<string, unknown>, created_at: "2026-12-29T09:00:00.000Z" },
  ] } };
  saveState(seed);
  return seed;
}
function saveState(state: MockState) { sharedState = state; try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch { /* ignore quota in private preview */ } }

function recordMockVersion(state: MockState, projectId: string, entityType: VersionEntityType, entityId: string, version: number, snapshot: unknown, summary: string) {
  const entry: ProjectVersion = { id: `version-${crypto.randomUUID().slice(0, 8)}`, entity_type: entityType, entity_id: entityId, version, change_summary: summary, snapshot: clone(snapshot) as Record<string, unknown>, created_at: now() };
  state.versions[projectId] = [entry, ...(state.versions[projectId] ?? [])];
}

function syncMockStoryboard(detail: ProjectDetail, invalidateApproval: boolean) {
  if (!detail.storyboard) return;
  if (invalidateApproval) { detail.storyboard.status = "draft"; detail.storyboard.is_locked = false; }
  detail.storyboard.shots = clone(detail.shots.filter((shot) => shot.storyboard_id === detail.storyboard!.id));
}

function currentMockVersionIds(detail: ProjectDetail): Set<string> {
  return new Set([detail.story?.id, detail.visual_bible?.id, detail.timeline?.id, ...detail.shots.map((shot) => shot.id)].filter((value): value is string => Boolean(value)));
}

function enqueue(state: MockState, projectId: string, taskType: string, shotId: string | null, work: (detail: ProjectDetail) => Promise<{ result?: unknown; outputs?: Array<{ id: string }> }> | { result?: unknown; outputs?: Array<{ id: string }> }, delay = 650): { task_id: string; status: string } {
  const detail = state.projects[projectId]; if (!detail) throw new Error("项目不存在");
  const task: MockTask = { id: `mock-task-${crypto.randomUUID().slice(0, 8)}`, project_id: projectId, task_type: taskType, shot_id: shotId, provider: "Melodystory", model_id: "local-procedural-v1", prompt: taskType, parameters: {}, input_assets: [], output_assets: [], status: "queued", progress: 0, retry_count: 0, created_at: now() };
  detail.tasks.unshift(task as unknown as Task); saveState(state);
  setTimeout(() => { if (task.status !== "queued") return; task.status = "running"; task.progress = 46; task.started_at = now(); saveState(state); }, 140);
  setTimeout(async () => { if (task.status !== "queued" && task.status !== "running") return; try { const output = await work(detail); if ((task.status as string) === "cancelled") return; task.result = output.result; task.output_assets = output.outputs ?? []; task.output_assets.forEach((assetRef) => { if (shotId && detail.assets.some((asset) => asset.id === assetRef.id && !asset.metadata?.shot_id)) detail.assets.unshift({ ...detail.assets.find((asset) => asset.id === assetRef.id)!, metadata: { ...detail.assets.find((asset) => asset.id === assetRef.id)?.metadata, shot_id: shotId } }); }); task.status = "completed"; task.progress = 100; task.finished_at = now(); detail.project.updated_at = now(); saveState(state); } catch (error) { if ((task.status as string) === "cancelled") return; task.status = "failed"; task.error = { code: "MOCK_ERROR", message: error instanceof Error ? error.message : "生成失败" }; task.finished_at = now(); saveState(state); } }, delay);
  return { task_id: String(task.id), status: "queued" };
}

function activeAsset(detail: ProjectDetail, shotId: string, role: string) { const candidates = detail.assets.filter((asset) => asset.metadata?.shot_id === shotId && asset.metadata?.role === role && asset.review_status !== "reject"); return candidates.find((asset) => asset.is_primary) ?? candidates.find((asset) => asset.review_status === "approve") ?? candidates[0]; }

class MockImpactError extends Error {
  constructor(public readonly code: "INVALID_REQUEST" | "FILE_NOT_FOUND", message: string) { super(message); }
}

/** Browser-preview equivalent of the Rust dependency graph. It derives every answer from the same persisted IDs. */
export function computeMockImpactReport(detail: ProjectDetail, sourceType: ImpactSourceType, requestedId?: string): ImpactReport {
  const nodes: ImpactNode[] = []; const seen = new Set<string>();
  const push = (nodeType: ImpactNode["node_type"], id: string, label: string, reason: string, depth: number, locked: boolean, shotId: string | null = null, assetType: string | null = null) => {
    const key = `${nodeType}:${id}`; if (seen.has(key)) return;
    seen.add(key); nodes.push({ id, node_type: nodeType, label, reason, depth, locked, shot_id: shotId, asset_type: assetType });
  };
  const story = detail.story; const bible = detail.visual_bible; const board = detail.storyboard; const timeline = detail.timeline; const analysis = detail.analysis;
  const boardShots = board ? detail.shots.filter((shot) => shot.storyboard_id === board.id) : [];
  const addRenders = () => detail.assets.filter((asset) => asset.metadata?.render === true || asset.relative_path.replace(/\\/g, "/").startsWith("renders/")).forEach((asset) => push("render", asset.id, `成片 · ${asset.relative_path}`, "成片基于旧内容生成；重新导出会写入新的渲染文件", 4, false, null, "render"));
  const addShots = (shots: Shot[]) => {
    for (const shot of shots) {
      push("shot", shot.id, `${shot.shot_code} · ${shot.title}`, shot.is_locked ? "镜头已锁定；增量任务会跳过它，保持已确认内容" : "镜头引用了发生变化的上游设定，建议复核提示词与画面", 1, shot.is_locked, shot.id, "shot");
      for (const asset of detail.assets.filter((item) => item.metadata?.shot_id === shot.id && (item.asset_type === "image" || item.asset_type === "video"))) {
        push("asset", asset.id, `${shot.shot_code} · ${asset.asset_type === "video" ? "视频镜头" : "关键帧"}`, shot.is_locked ? "所属镜头已锁定；保留当前素材，除非你明确解锁并重新生成" : "构图或连续性依据已变化；可生成新素材，历史文件会继续保留", 2, shot.is_locked, shot.id, asset.asset_type);
      }
    }
    const ids = new Set(shots.map((shot) => shot.id));
    const referenced = timeline?.tracks.some((track) => track.clips.some((clip) => clip.shot_id && ids.has(clip.shot_id)));
    if (timeline && referenced) {
      push("timeline", timeline.id, `${timeline.name} · v${timeline.version}`, "时间轴仍引用旧素材；请先复核受影响镜头，再决定替换与重新导出", 3, false, null, "timeline");
      addRenders();
    }
  };
  const requireSource = <T extends { id: string }>(value: T | null | undefined, label: string): T => {
    if (!value || (requestedId && value.id !== requestedId)) throw new MockImpactError("FILE_NOT_FOUND", `${label}不存在`);
    return value;
  };
  let actualId = ""; let sourceLabel = ""; let sourceLocked = false;
  switch (sourceType) {
    case "analysis": {
      const value = requireSource(analysis, "音乐分析"); actualId = value.id; sourceLabel = `音乐分析 · ${value.bpm} BPM · ${value.sections.length} 段落`;
      if (story?.analysis_id === value.id) {
        push("story", story.id, `故事 · ${story.title}`, "音乐段落、拍点或歌词变化后，故事的音乐映射与事件时间需要重新核对", 1, story.is_locked, null, "story");
        if (bible) push("visual_bible", bible.id, `视觉规范 · ${bible.art_style.primary}`, "视觉节奏与角色、场景锚点需要随新的叙事同步复核", 2, bible.is_locked, null, "visual_bible");
        if (board) { push("storyboard", board.id, `分镜 · ${board.title}`, "镜头时间与拍点映射需要重新对齐", 3, board.is_locked, null, "storyboard"); addShots(boardShots); }
      }
      break;
    }
    case "story": {
      const value = requireSource(story, "故事"); actualId = value.id; sourceLabel = `故事 · ${value.title}`; sourceLocked = value.is_locked;
      if (bible) push("visual_bible", bible.id, `视觉规范 · ${bible.art_style.primary}`, "故事角色、事件或主题已变化，视觉锚点需要重新核对", 1, bible.is_locked, null, "visual_bible");
      if (board) { push("storyboard", board.id, `分镜 · ${board.title}`, "分镜引用的故事事件、动作与情绪需要重新核对", 2, board.is_locked, null, "storyboard"); addShots(boardShots); }
      break;
    }
    case "character": {
      if (!requestedId) throw new MockImpactError("INVALID_REQUEST", "角色影响分析需要 character_id");
      const fromStory = story?.characters.find((item) => item.id === requestedId); const fromBible = bible?.character_bibles.find((item) => item.id === requestedId) as { id?: string; name?: string } | undefined;
      if (!fromStory && !fromBible) throw new MockImpactError("FILE_NOT_FOUND", "角色不存在");
      actualId = requestedId; const name = fromStory?.name ?? fromBible?.name ?? "未命名角色"; sourceLabel = `角色 · ${name}`;
      if (bible && fromBible) push("character_bible", actualId, `角色设定 · ${name}`, "需要同步外貌、服装、锁定特征与角色提示词", 1, bible.is_locked, null, "character_bible");
      addShots(boardShots.filter((shot) => shot.characters.includes(actualId)));
      break;
    }
    case "location": {
      if (!requestedId) throw new MockImpactError("INVALID_REQUEST", "场景影响分析需要 location_id");
      const fromBible = bible?.location_bibles.find((item) => item.id === requestedId) as { id?: string; name?: string } | undefined; const referenced = boardShots.some((shot) => shot.locations.includes(requestedId));
      if (!fromBible && !referenced) throw new MockImpactError("FILE_NOT_FOUND", "场景不存在");
      actualId = requestedId; const name = fromBible?.name ?? "未命名场景"; sourceLabel = `场景 · ${name}`;
      if (bible && fromBible) push("location_bible", actualId, `场景设定 · ${name}`, "需要同步环境、材质、灯光与场景基础提示词", 1, bible.is_locked, null, "location_bible");
      addShots(boardShots.filter((shot) => shot.locations.includes(actualId)));
      break;
    }
    case "story_event": {
      if (!requestedId) throw new MockImpactError("INVALID_REQUEST", "故事事件影响分析需要 event_id");
      const event = story?.events.find((item) => item.id === requestedId); if (!event) throw new MockImpactError("FILE_NOT_FOUND", "故事事件不存在");
      actualId = event.id; sourceLabel = `故事事件 · ${event.title}`; sourceLocked = Boolean(story?.is_locked);
      addShots(boardShots.filter((shot) => shot.story_event_id === actualId));
      break;
    }
    case "visual_bible": {
      const value = requireSource(bible, "视觉规范"); actualId = value.id; sourceLabel = `视觉规范 · ${value.art_style.primary}`; sourceLocked = value.is_locked;
      if (board) { push("storyboard", board.id, `分镜 · ${board.title}`, "角色、场景与镜头提示词需要跟随视觉规范更新", 1, board.is_locked, null, "storyboard"); addShots(boardShots); }
      break;
    }
    case "storyboard": {
      const value = requireSource(board, "分镜"); actualId = value.id; sourceLabel = `分镜 · ${value.title}`; sourceLocked = value.is_locked; addShots(boardShots); break;
    }
    case "shot": {
      if (!requestedId) throw new MockImpactError("INVALID_REQUEST", "镜头影响分析需要 shot_id");
      const shot = detail.shots.find((item) => item.id === requestedId); if (!shot) throw new MockImpactError("FILE_NOT_FOUND", "镜头不存在");
      actualId = shot.id; sourceLabel = `镜头 ${shot.shot_code} · ${shot.title}`; sourceLocked = shot.is_locked; addShots([shot]); break;
    }
    case "timeline": {
      const value = requireSource(timeline, "时间轴"); actualId = value.id; sourceLabel = `时间轴 · ${value.name}`; addRenders(); break;
    }
  }
  const count = (type: ImpactNode["node_type"]) => nodes.filter((node) => node.node_type === type).length;
  return {
    protocol_version: "v1", source: { type: sourceType, id: actualId, label: sourceLabel, locked: sourceLocked },
    summary: { total: nodes.length, shots: count("shot"), assets: count("asset") + count("render"), locked: nodes.filter((node) => node.locked).length, timeline_affected: count("timeline") > 0 },
    affected: nodes, selectable_shot_ids: nodes.filter((node) => node.node_type === "shot" && !node.locked).map((node) => node.id),
  };
}

function queueMockImage(state: MockState, detail: ProjectDetail, shot: Shot, prompt?: string, width = 1280, height = 720, seed = 42, negativePrompt = "", modelId = "local-procedural-v1") {
  const queued = enqueue(state, detail.project.id, "image_generation", shot.id, (current) => {
    const selectedPrompt = prompt || shot.image_prompt;
    current.assets.forEach((item) => { if (item.metadata?.shot_id === shot.id && item.metadata?.role === "keyframe") item.is_primary = false; });
    const asset: Asset = { id: `asset-${crypto.randomUUID().slice(0, 8)}`, asset_type: "image", relative_path: `mock://generated/${shot.shot_code}-${crypto.randomUUID().slice(0, 4)}.png`, mime_type: "image/png", file_size: 913_280, checksum: crypto.randomUUID(), width, height, metadata: { shot_id: shot.id, role: "keyframe", prompt: selectedPrompt, negative_prompt: negativePrompt, provider: "local-procedural", model_id: modelId, model_version: "1.0.0", generation_mode: "text_to_image", parameters: { width, height, seed }, generated: true, seed }, created_at: now(), review_status: "pending", review_comment: "", is_primary: true };
    current.assets.unshift(asset); const currentShot = current.shots.find((item) => item.id === shot.id); if (currentShot) currentShot.status = "generated"; return { result: asset, outputs: [{ id: asset.id }] };
  });
  const task = detail.tasks.find((item) => item.id === queued.task_id) as (Task & { negative_prompt?: string }) | undefined; if (task) { task.prompt = prompt || shot.image_prompt; task.negative_prompt = negativePrompt; task.parameters = { width, height, seed, model_id: modelId }; task.input_assets = []; }
  return queued;
}

function queueMockVideo(state: MockState, detail: ProjectDetail, shot: Shot, prompt?: string, options: { negativePrompt?: string; generationMode?: "image_to_video" | "text_to_video"; duration?: number; fps?: number; width?: number; height?: number; seed?: number; modelId?: string } = {}) {
  const mode = options.generationMode ?? "image_to_video"; const duration = options.duration ?? Math.max(1, Math.min(30, shot.end_time - shot.start_time)); const fps = options.fps ?? 24; const width = options.width ?? 960; const height = options.height ?? 540; const modelId = options.modelId ?? "local-procedural-v1";
  const queued = enqueue(state, detail.project.id, "video_generation", shot.id, (current) => {
    current.assets.forEach((item) => { if (item.metadata?.shot_id === shot.id && item.metadata?.role === "video") item.is_primary = false; });
    const asset: Asset = { id: `asset-${crypto.randomUUID().slice(0, 8)}`, asset_type: "video", relative_path: `mock://generated/${shot.shot_code}-${crypto.randomUUID().slice(0, 4)}.mp4`, mime_type: "video/mp4", file_size: 2_481_390, checksum: crypto.randomUUID(), width, height, duration, metadata: { shot_id: shot.id, role: "video", prompt: prompt || shot.video_prompt, negative_prompt: options.negativePrompt ?? "", provider: "local-procedural", model_id: modelId, model_version: "1.0.0", generation_mode: mode, parameters: { width, height, duration, fps, seed: options.seed ?? -1 }, generated: true }, created_at: now(), review_status: "pending", review_comment: "", is_primary: true };
    current.assets.unshift(asset); return { result: asset, outputs: [{ id: asset.id }] };
  }, 900);
  const task = detail.tasks.find((item) => item.id === queued.task_id) as (Task & { negative_prompt?: string }) | undefined; if (task) { task.prompt = prompt || shot.video_prompt; task.negative_prompt = options.negativePrompt ?? ""; task.parameters = { generation_mode: mode, duration, fps, width, height, seed: options.seed ?? -1, model_id: modelId }; task.input_assets = mode === "image_to_video" && activeAsset(detail, shot.id, "keyframe") ? [{ id: activeAsset(detail, shot.id, "keyframe")!.id, role: "keyframe" }] : []; }
  return queued;
}

function queueMockShotRegeneration(state: MockState, detail: ProjectDetail, shot: Shot, instruction = "") {
  return enqueue(state, detail.project.id, "shot_regeneration", shot.id, (current) => {
    const target = current.shots.find((item) => item.id === shot.id);
    if (!target) throw new Error("镜头不存在");
    recordMockVersion(state, current.project.id, "shot", target.id, (state.versions[current.project.id] ?? []).filter((entry) => entry.entity_type === "shot" && entry.entity_id === target.id).length + 1, target, "单镜头重生成前保存镜头");
    const sizes = ["extreme_wide", "wide", "medium", "medium_close", "close_up", "detail"];
    const angles = ["eye_level", "low_angle", "high_angle", "over_shoulder", "dutch_angle"];
    const motions = ["slow_push_in", "locked", "pan_left", "pan_right", "handheld_follow", "crane_up", "rack_focus"];
    const actions = ["人物在逆光中转身，衣角与光线同时改变方向", "手指抚过旧物边缘，视线从近处转向门外", "穿过潮湿的走廊，脚步逐渐与鼓点重合", "在玻璃倒影前停住，呼吸让画面短暂静止", "推开下一扇门，环境光从冷色过渡到暖色", "抬头迎向光源，眼神从犹疑转为确定"];
    const step = target.order_index + 1;
    const size = sizes[(step + sizes.indexOf(target.shot_size) + 1) % sizes.length]!;
    const angle = angles[(step + angles.indexOf(target.camera_angle) + 1) % angles.length]!;
    const motion = motions[(step + motions.indexOf(target.camera_motion) + 1) % motions.length]!;
    const action = actions[step % actions.length]! + (instruction.trim() ? `；导演补充：${instruction.trim()}` : "");
    target.shot_size = size;
    target.camera_angle = angle;
    target.camera_motion = motion;
    target.action = action;
    target.title = `${target.title.split(" · ")[0]} · ${action.slice(0, 10)}`;
    target.composition = `三分法构图，主体位于画面${step % 2 === 0 ? "左" : "右"}侧三分之一，前中后景层次清晰；${size}景别保留视线空间`;
    target.visual_description = `${action}。镜头以${size}景别与${angle}机位捕捉音乐情绪，光线承接相邻镜头。`;
    target.image_prompt = `电影感动画，${action}，${target.composition}，深海蓝阴影与琥珀色实用光，细腻胶片颗粒，保持角色面部和服装连续，16:9，无文字`;
    target.video_prompt = `${action}，摄影机${motion}，动作与 92 BPM 的音乐呼吸一致，人物外观和场景光线连续，不切镜`;
    target.generation_strategy = target.generation_strategy === "image_to_video" ? "still_with_motion" : target.generation_strategy === "still_with_motion" ? "keyframe_only" : "image_to_video";
    target.status = "draft";
    target.is_locked = false;
    syncMockStoryboard(current, true);
    if (current.timeline) current.timeline.status = "draft";
    current.project.updated_at = now();
    saveState(state);
    return { result: target };
  }, 500);
}

export async function mockInvoke<T>(command: string, rawArgs: Record<string, unknown>): Promise<ApiEnvelope<T>> {
  const args = rawArgs; const state = loadState(); const projectId = String(args.project_id ?? ""); const detail = state.projects[projectId];
  const ok = (data: unknown) => success(data as T);
  try {
    switch (command) {
      case "service_status": return ok({ status: "healthy", health: { version: "1.0.0" }, managed: false });
      case "project_list": return ok(Object.values(state.projects).map((item) => item.project).sort((a, b) => b.updated_at.localeCompare(a.updated_at)));
      case "project_registry_issues": return ok([]);
      case "project_open": if (!detail) return failure("PROJECT_NOT_FOUND", "项目不存在"); return ok(clone(detail));
      case "project_create": {
        const input = args.input as { name: string; description?: string; settings: { aspectRatio: string; width: number; height: number; fps: number; visualStyle?: string } }; const id = `project-${crypto.randomUUID().slice(0, 8)}`; const stamp = now(); const project: Project = { id, name: input.name, description: input.description ?? "", status: "active", current_stage: "music", settings: input.settings, schema_version: 2, created_at: stamp, updated_at: stamp };
        state.projects[id] = { project, analysis: null, story: null, visual_bible: null, storyboard: null, shots: [], timeline: null, assets: [], tasks: [], lyrics_text: null }; state.versions[id] = []; saveState(state); return ok(project);
      }
      case "project_update": { if (!detail) return failure("PROJECT_NOT_FOUND", "项目不存在"); detail.project = { ...detail.project, ...(args.input as Partial<Project>), updated_at: now() }; saveState(state); return ok(detail.project); }
      case "project_delete": delete state.projects[projectId]; delete state.versions[projectId]; saveState(state); return ok({ archived_to: "browser-preview://archive" });
      case "version_list": {
        if (!detail) return failure("PROJECT_NOT_FOUND", "项目不存在");
        const filter = typeof args.entity_type === "string" && args.entity_type ? args.entity_type : null;
        if (filter && !["story", "visual_bible", "music_analysis", "shot", "timeline"].includes(filter)) return failure("INVALID_REQUEST", "不支持的历史版本类型");
        const currentIds = currentMockVersionIds(detail);
        return ok((state.versions[projectId] ?? []).filter((version) => (version.entity_type !== "shot" || currentIds.has(version.entity_id)) && (!filter || version.entity_type === filter)).map((version) => clone(version)));
      }
      case "version_restore": {
        if (!detail) return failure("PROJECT_NOT_FOUND", "项目不存在");
        const target = (state.versions[projectId] ?? []).find((version) => version.id === args.version_id); if (!target) return failure("FILE_NOT_FOUND", "历史版本不存在");
        const snapshot = clone(target.snapshot); let currentId = target.entity_id; let nextVersion = target.version + 1; let restored: Record<string, unknown>;
        if (target.entity_type === "story") {
          const current = detail.story; if (!current) return failure("FILE_NOT_FOUND", "当前故事不存在"); if (current.is_locked) return failure("TASK_CONFLICT", "故事已锁定，请先解锁");
          recordMockVersion(state, projectId, "story", current.id, current.version, current, "恢复历史版本前自动保存当前故事"); nextVersion = current.version + 1; currentId = current.id;
          restored = { ...(snapshot as unknown as NonNullable<ProjectDetail["story"]>), id: current.id, version: nextVersion, status: "draft", is_locked: false } as unknown as Record<string, unknown>; detail.story = restored as unknown as NonNullable<ProjectDetail["story"]>;
        } else if (target.entity_type === "visual_bible") {
          const current = detail.visual_bible; if (!current) return failure("FILE_NOT_FOUND", "当前视觉规范不存在"); if (current.is_locked) return failure("TASK_CONFLICT", "视觉规范已锁定，请先解锁");
          recordMockVersion(state, projectId, "visual_bible", current.id, current.version, current, "恢复历史版本前自动保存当前视觉规范"); nextVersion = current.version + 1; currentId = current.id;
          restored = { ...(snapshot as unknown as NonNullable<ProjectDetail["visual_bible"]>), id: current.id, version: nextVersion, status: "draft", is_locked: false } as unknown as Record<string, unknown>; detail.visual_bible = restored as unknown as NonNullable<ProjectDetail["visual_bible"]>;
        } else if (target.entity_type === "music_analysis") {
          const current = detail.analysis; if (!current) return failure("FILE_NOT_FOUND", "当前音乐分析不存在"); const currentVersion = Number(current.metadata.manual_calibration && typeof current.metadata.manual_calibration === "object" && "version" in current.metadata.manual_calibration ? current.metadata.manual_calibration.version : 1);
          recordMockVersion(state, projectId, "music_analysis", current.id, currentVersion, current, "恢复历史版本前自动保存当前音乐分析"); nextVersion = currentVersion + 1; currentId = current.id;
          restored = { ...(snapshot as unknown as NonNullable<ProjectDetail["analysis"]>), id: current.id, metadata: { ...current.metadata, restored_from_history: { restored_at: now(), version_id: target.id, version: nextVersion } } } as unknown as Record<string, unknown>; detail.analysis = restored as unknown as NonNullable<ProjectDetail["analysis"]>;
        } else if (target.entity_type === "shot") {
          const current = detail.shots.find((shot) => shot.id === target.entity_id); if (!current) return failure("FILE_NOT_FOUND", "当前镜头不存在"); if (current.is_locked) return failure("TASK_CONFLICT", "镜头已锁定，请先解锁");
          const historyVersion = (state.versions[projectId] ?? []).filter((entry) => entry.entity_type === "shot" && entry.entity_id === current.id).length + 1; recordMockVersion(state, projectId, "shot", current.id, historyVersion, current, "恢复历史版本前自动保存当前镜头"); nextVersion = historyVersion + 1;
          restored = { ...(snapshot as unknown as Shot), id: current.id, status: "draft", is_locked: false } as unknown as Record<string, unknown>; detail.shots[detail.shots.findIndex((shot) => shot.id === current.id)] = restored as unknown as Shot;
        } else if (target.entity_type === "timeline") {
          const current = detail.timeline; if (!current) return failure("FILE_NOT_FOUND", "当前时间轴不存在"); recordMockVersion(state, projectId, "timeline", current.id, current.version, current, "恢复历史版本前自动保存当前时间轴"); nextVersion = current.version + 1; currentId = current.id;
          restored = { ...(snapshot as unknown as Timeline), id: current.id, project_id: detail.project.id, version: nextVersion, status: "draft" } as unknown as Record<string, unknown>; detail.timeline = restored as unknown as Timeline;
        } else return failure("INVALID_REQUEST", "该历史版本类型暂不支持恢复");
        detail.project.updated_at = now(); saveState(state); return ok({ entity_type: target.entity_type, entity_id: currentId, version: nextVersion, restored_from: target.id, entity: restored });
      }
      case "project_backup": return ok({ backup_path: `${projectId}.melodystory` });
      case "project_restore": return failure("INVALID_REQUEST", "浏览器预览不执行文件恢复，请使用桌面版");
      case "audio_import": { if (!detail) return failure("PROJECT_NOT_FOUND", "项目不存在"); const asset: Asset = { id: `audio-${crypto.randomUUID().slice(0, 8)}`, asset_type: "audio", relative_path: `source/audio/${String(args.source_path).split(/[\\/]/).pop()}`, mime_type: "audio/wav", file_size: 0, created_at: now(), metadata: { preview: true } }; detail.assets.unshift(asset); detail.project.current_stage = "music"; saveState(state); return ok({ ...asset, audio_source_id: asset.id, original_name: "示例音频" }); }
      case "lyrics_import": { if (!detail) return failure("PROJECT_NOT_FOUND", "项目不存在"); detail.lyrics_text = String(args.content ?? lyricTexts.map((line, index) => `[00:${String(index * 4).padStart(2, "0")}.00]${line}`).join("\n")); saveState(state); return ok({ text: detail.lyrics_text, relative_path: "source/lyrics/lyrics.lrc", line_count: detail.lyrics_text.split("\n").length }); }
      case "lyrics_get": return detail ? ok({ text: detail.lyrics_text ?? "", exists: Boolean(detail.lyrics_text) }) : failure("PROJECT_NOT_FOUND", "项目不存在");
      case "reference_asset_import": {
        if (!detail?.visual_bible) return failure("INVALID_REQUEST", "请先生成视觉规范");
        if (detail.visual_bible.is_locked) return failure("TASK_CONFLICT", "视觉规范已锁定，请先解锁");
        const entityType = String(args.entity_type ?? ""); if (entityType !== "character" && entityType !== "location") return failure("INVALID_REQUEST", "参考资产对象类型仅支持 character 或 location");
        const source = String(args.source_path ?? ""); const extension = source.split(".").pop()?.toLowerCase() ?? ""; const mime = ({ png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp" } as Record<string, string>)[extension];
        if (!mime) return failure("FILE_INVALID", "参考图片仅支持 PNG、JPG 或 WebP");
        const key = entityType === "character" ? "character_bibles" : "location_bibles"; const entries = detail.visual_bible[key] as Array<Record<string, unknown>>; const entry = entries.find((item) => item.id === args.entity_id); if (!entry) return failure("FILE_NOT_FOUND", "视觉规范中没有这个对象");
        const asset: Asset = { id: `asset-ref-${crypto.randomUUID().slice(0, 8)}`, asset_type: "image", relative_path: `mock://references/${entityType}/${String(args.entity_id)}.${extension}`, mime_type: mime, file_size: 0, checksum: crypto.randomUUID(), metadata: { role: `${entityType}_reference`, entity_type: entityType, entity_id: args.entity_id, original_name: source.split(/[\\/]/).pop(), preview: true }, created_at: now() };
        recordMockVersion(state, projectId, "visual_bible", detail.visual_bible.id, detail.visual_bible.version, detail.visual_bible, String(args.summary ?? "导入参考资产")); detail.assets.unshift(asset); entry.reference_asset_id = asset.id; detail.visual_bible.version += 1; detail.visual_bible.status = "draft"; detail.project.updated_at = now(); saveState(state);
        return ok({ ...asset, visual_bible_version: detail.visual_bible.version });
      }
      case "analysis_start": {
        if (!detail) return failure("PROJECT_NOT_FOUND", "项目不存在"); if (!detail.assets.some((asset) => asset.asset_type === "audio")) return failure("INVALID_REQUEST", "请先导入音频和歌词");
        return ok(enqueue(state, projectId, "music_analysis", null, (current) => { current.analysis = buildAnalysis(current.assets.find((asset) => asset.asset_type === "audio")!.id); recordMockVersion(state, projectId, "music_analysis", current.analysis.id, 1, current.analysis, "AI 音乐分析"); current.project.current_stage = "story"; return { result: current.analysis }; }));
      }
      case "analysis_update": {
        if (!detail?.analysis) return failure("FILE_NOT_FOUND", "尚未生成音乐分析");
        if (String(args.analysis_id ?? "") !== detail.analysis.id) return failure("FILE_NOT_FOUND", "分析结果不存在");
        const patch = (args.patch ?? {}) as { bpm?: number; key_signature?: string; sections?: MusicAnalysis["sections"]; lyrics?: MusicAnalysis["lyrics"]; beats?: MusicAnalysis["beats"] };
        const next = clone(detail.analysis);
        const analysisVersion = Number(next.metadata.manual_calibration && typeof next.metadata.manual_calibration === "object" && "version" in next.metadata.manual_calibration ? Number(next.metadata.manual_calibration.version) : 1);
        recordMockVersion(state, projectId, "music_analysis", next.id, analysisVersion, next, String(args.reason ?? "校准音乐分析"));
        if (patch.bpm !== undefined) { if (!Number.isFinite(patch.bpm) || patch.bpm < 20 || patch.bpm > 300) return failure("INVALID_REQUEST", "BPM 必须在 20 到 300 之间"); next.bpm = patch.bpm; }
        if (patch.key_signature !== undefined) { const key = patch.key_signature.trim(); if (!key || key.length > 32) return failure("INVALID_REQUEST", "调性必须是最多 32 个字符的文本"); next.key_signature = key; }
        if (patch.sections !== undefined) {
          if (!Array.isArray(patch.sections) || !patch.sections.length) return failure("INVALID_REQUEST", "至少需要保留一个歌曲段落");
          let previousEnd = 0;
          for (let index = 0; index < patch.sections.length; index += 1) { const section = patch.sections[index]!; if (!section.id || section.start_time < 0 || section.end_time <= section.start_time || section.end_time > next.duration + 0.02) return failure("INVALID_REQUEST", "段落时间无效或超出歌曲时长"); if (index === 0 && Math.abs(section.start_time) > 0.02) return failure("INVALID_REQUEST", "第一个段落必须从 0 秒开始"); if (index > 0 && Math.abs(section.start_time - previousEnd) > 0.02) return failure("INVALID_REQUEST", "歌曲段落必须连续且不能重叠"); previousEnd = section.end_time; }
          if (Math.abs(previousEnd - next.duration) > 0.05) return failure("INVALID_REQUEST", "歌曲段落必须覆盖完整音频时长");
          next.sections = patch.sections.map((section, order_index) => ({ ...section, order_index }));
        }
        if (patch.beats !== undefined) {
          if (!Array.isArray(patch.beats)) return failure("INVALID_REQUEST", "beats 必须是数组");
          let previousTimestamp = -1;
          for (const beat of patch.beats) { if (!Number.isFinite(beat.timestamp) || beat.timestamp < 0 || beat.timestamp > next.duration + 0.02 || beat.timestamp <= previousTimestamp) return failure("INVALID_REQUEST", "拍点必须位于歌曲时长内并按时间严格递增"); if (!Number.isFinite(beat.strength) || beat.strength < 0 || beat.strength > 1) return failure("INVALID_REQUEST", "拍点强度必须在 0 到 1 之间"); if (!beat.event_type.trim()) return failure("INVALID_REQUEST", "拍点类型不能为空"); previousTimestamp = beat.timestamp; }
          next.beats = patch.beats.map((beat, beat_index) => ({ ...beat, beat_index, bar_index: Math.floor(beat_index / 4) }));
        }
        if (patch.lyrics !== undefined) {
          if (!Array.isArray(patch.lyrics)) return failure("INVALID_REQUEST", "lyrics 必须是数组");
          const sectionIds = new Set(next.sections.map((section) => section.id));
          for (const line of patch.lyrics) { if (!line.id || !line.text.trim() || line.text.length > 2000) return failure("INVALID_REQUEST", "歌词 ID 和文本不能为空，且单行不超过 2000 字"); if (line.start_time != null && line.end_time != null && (line.start_time < 0 || line.end_time <= line.start_time || line.end_time > next.duration + 0.02)) return failure("INVALID_REQUEST", "歌词时间无效或超出歌曲时长"); if (line.section_id && !sectionIds.has(line.section_id)) return failure("INVALID_REQUEST", "歌词引用了不存在的歌曲段落"); }
          next.lyrics = patch.lyrics.map((line, line_index) => ({ ...line, line_index, text: line.text.trim() }));
        }
        next.metadata = { ...next.metadata, manual_calibration: { reason: String(args.reason ?? "手动校准分析结果"), updated_at: now(), version: analysisVersion + 1 } };
        detail.analysis = next; detail.project.updated_at = now(); saveState(state); return ok(next);
      }
      case "story_generate": { if (!detail?.analysis) return failure("INVALID_REQUEST", "缺少音乐分析"); const request = (args.request ?? {}) as { narrativeMode?: string; storyStyle?: string; candidateCount?: number; storyOptions?: { endingType?: string }; modelId?: string | null; qualityTier?: string | null; maxCostUsd?: number | null }; if (request.modelId) return failure("MODEL_UNAVAILABLE", "浏览器演示模式不会调用外部文本模型；请在桌面版选择已注册模型"); if ((request.candidateCount ?? 1) !== 1) return failure("INVALID_REQUEST", "当前故事生成器仅支持单候选；多候选对比尚未接入"); if (request.qualityTier) { const routed = resolveMockModel(state, "text", null, request.qualityTier, request.maxCostUsd ?? null); if ("code" in routed) return failure(routed.code, routed.message); return failure("MODEL_UNAVAILABLE", "浏览器演示模式不会调用自动路由选中的外部文本模型；请在桌面版执行"); } return ok(enqueue(state, projectId, "story_generation", null, (current) => { const next = clone(buildSeed().story!); next.id = `story-${crypto.randomUUID().slice(0, 8)}`; next.analysis_id = current.analysis!.id; next.narrative_mode = request.narrativeMode ?? "imagery_expansion"; next.narrative_style = request.storyStyle ?? "cinematic"; next.ending = { ...next.ending, type: request.storyOptions?.endingType ?? "flexible" }; next.status = "draft"; next.is_locked = false; next.version = 1; next.generation_meta = { engine: "local-procedural-v1", model_id: null, prompt_version: "story-v0.2", lyric_understanding: "local-lexical-v1" }; current.story = next; current.project.current_stage = "story"; return { result: next }; })); }
      case "story_rewrite": {
        const current = detail?.story; if (!detail || !current) return failure("INVALID_REQUEST", "缺少故事");
        if (current.is_locked) return failure("TASK_CONFLICT", "故事已锁定，请先解锁");
        if (args.model_id) return failure("MODEL_UNAVAILABLE", "浏览器演示模式不会调用外部文本模型；请在桌面版选择已注册模型");
        if (String(args.instruction ?? "").trim()) return failure("INVALID_REQUEST", "本地规则引擎不支持自定义补充要求");
        const section = String(args.section ?? "synopsis");
        return ok(enqueue(state, projectId, "story_rewrite", null, (nextState) => { const next = nextState.story!; const motif = nextState.analysis?.lyric_understanding?.key_imagery?.[0]?.replace(/（.*$/, "") ?? "回声"; recordMockVersion(state, projectId, "story", next.id, next.version, next, "局部重写故事：" + section); if (section === "title") next.title = motif + "之后"; else if (section === "theme") next.theme = "围绕「" + motif + "」重新理解记忆与当下选择的关系。"; else if (section === "logline") next.logline = next.characters[0]?.name + "循着「" + motif + "」重新走进那段往事，并主动完成一次告别。"; else if (section === "synopsis") next.synopsis = next.events[0]!.description + " 随着音乐推进，人物不再等待答案出现，而是在高潮处主动解释「" + motif + "」的意义。最终，" + String(next.ending.description ?? "人物带着理解继续前行。"); else if (section === "characters") next.characters = next.characters.map((character, index) => ({ ...character, arc: character.name + "在「" + motif + "」再次出现时主动承担选择，" + (index === 0 ? "从保存过去转向创造新的可能。" : "从陪伴者成为共同承担真相的人。") })); else if (section === "events") next.events = next.events.map((event, index) => ({ ...event, title: index === 0 ? "新的起点" : "回响 · " + event.title, description: event.description + " 这一次，人物注意到「" + motif + "」带来的变化并立即行动。" })); else if (section === "conflicts") next.conflicts = ["人物想留住熟悉的状态，却必须主动改变与「" + motif + "」的关系"]; else if (section === "turning_points") next.turning_points = ["「" + motif + "」在关键段落改变含义，人物发现此前误读了告别"]; else if (section === "climax") next.climax = { ...next.climax, title: "重新看见" + motif, description: "人物在音乐高点主动解释母题，并把理解转化为行动。" }; else if (section === "ending") next.ending = { ...next.ending, description: "人物没有抹去遗憾，而是带着对「" + motif + "」的新理解继续出发。" }; else if (section === "music_mapping") next.music_mapping = next.music_mapping.map((mapping) => ({ ...mapping, visual_idea: "以「" + motif + "」为视觉锚点，用光线与动作呈现该段的情绪变化。" })); next.generation_meta = { engine: "local-procedural-v1", model_id: null, prompt_version: "story-rewrite-v0.2", section, instruction: String(args.instruction ?? "") }; next.status = "draft"; next.is_locked = false; next.version += 1; nextState.project.current_stage = "story"; saveState(state); return { result: next }; }));
      }
      case "story_update": { const current = detail?.story; if (!detail || !current) return failure("INVALID_REQUEST", "缺少故事"); const patch = args.patch as Record<string, unknown>; if (current.is_locked && Object.keys(patch).some((key) => key !== "is_locked")) return failure("TASK_CONFLICT", "故事已锁定，请先解锁"); recordMockVersion(state, projectId, "story", current.id, current.version, current, String(args.summary ?? "手动修改故事")); Object.assign(current, patch); current.version += 1; current.status = current.is_locked ? "approved" : "draft"; saveState(state); return ok(current); }
      case "story_approve": { if (!detail?.story) return failure("INVALID_REQUEST", "缺少故事"); recordMockVersion(state, projectId, "story", detail.story.id, detail.story.version, detail.story, String(args.comment ?? "确认并锁定故事")); detail.story.status = "approved"; detail.story.is_locked = true; detail.story.version += 1; saveState(state); return ok(detail.story); }
      case "visual_generate": { if (!detail?.story) return failure("INVALID_REQUEST", "缺少故事"); return ok(enqueue(state, projectId, "visual_bible_generation", null, (current) => { const next = clone(buildSeed().visual_bible!); const previous = current.visual_bible; const refs = new Map([...(previous?.character_bibles ?? []), ...(previous?.location_bibles ?? [])].map((entry) => [String(entry.id), entry.reference_asset_id]).filter((entry): entry is [string, string] => typeof entry[1] === "string")); next.character_bibles = next.character_bibles.map((entry) => refs.has(String(entry.id)) ? { ...entry, reference_asset_id: refs.get(String(entry.id)) } : entry); next.location_bibles = next.location_bibles.map((entry) => refs.has(String(entry.id)) ? { ...entry, reference_asset_id: refs.get(String(entry.id)) } : entry); next.id = `bible-${crypto.randomUUID().slice(0, 8)}`; next.story_id = current.story!.id; next.status = "draft"; next.is_locked = false; next.version = (previous?.version ?? 0) + 1; current.visual_bible = next; current.project.current_stage = "visual"; return { result: next }; })); }
      case "visual_bible_update": { const current = detail?.visual_bible; if (!detail || !current) return failure("INVALID_REQUEST", "缺少视觉规范"); const patch = args.patch as Record<string, unknown>; if (current.is_locked && Object.keys(patch).some((key) => key !== "is_locked")) return failure("TASK_CONFLICT", "视觉规范已锁定"); recordMockVersion(state, projectId, "visual_bible", current.id, current.version, current, String(args.summary ?? "手动修改视觉规范")); Object.assign(current, patch); current.version += 1; current.status = current.is_locked ? "approved" : "draft"; saveState(state); return ok(current); }
      case "visual_bible_approve": { if (!detail?.visual_bible) return failure("INVALID_REQUEST", "缺少视觉规范"); recordMockVersion(state, projectId, "visual_bible", detail.visual_bible.id, detail.visual_bible.version, detail.visual_bible, String(args.comment ?? "确认并锁定视觉规范")); detail.visual_bible.status = "approved"; detail.visual_bible.is_locked = true; detail.visual_bible.version += 1; saveState(state); return ok(detail.visual_bible); }
      case "storyboard_generate": { if (!detail?.story || !detail.visual_bible) return failure("INVALID_REQUEST", "请先完成故事与视觉规范"); return ok(enqueue(state, projectId, "storyboard_generation", null, (current) => { const id = `board-${crypto.randomUUID().slice(0, 8)}`; const shots = buildShots(id); current.storyboard = { id, story_id: current.story!.id, visual_bible_id: current.visual_bible!.id, version: 1, title: `《${current.story!.title}》视觉分镜`, shots, status: "draft", is_locked: false, settings: { target_shot_count: shots.length, shot_density: "balanced", music_driven: true } }; current.shots = shots; current.project.current_stage = "storyboard"; return { result: current.storyboard }; })); }
      case "storyboard_approve": if (!detail?.storyboard) return failure("INVALID_REQUEST", "缺少分镜"); if (detail.storyboard.is_locked || detail.storyboard.status === "approved") return failure("TASK_CONFLICT", "分镜已确认并锁定"); detail.storyboard.status = "approved"; detail.storyboard.is_locked = true; saveState(state); return ok({});
      case "shot_update": { const shot = detail?.shots.find((item) => item.id === args.shot_id); if (!detail || !shot) return failure("FILE_NOT_FOUND", "镜头不存在"); const patch = args.patch as Partial<Shot>; if (shot.is_locked && Object.keys(patch).some((key) => key !== "is_locked")) return failure("TASK_CONFLICT", "镜头已锁定"); recordMockVersion(state, projectId, "shot", shot.id, (state.versions[projectId] ?? []).filter((entry) => entry.entity_type === "shot" && entry.entity_id === shot.id).length + 1, shot, String(args.summary ?? "手动修改镜头")); const contentChanged = Object.keys(patch).some((key) => key !== "is_locked" && key !== "status"); Object.assign(shot, patch); shot.status = shot.is_locked ? "approved" : "edited"; syncMockStoryboard(detail, contentChanged); saveState(state); return ok(shot); }
      case "shot_regenerate": { const shot = detail?.shots.find((item) => item.id === args.shot_id); if (!detail || !shot) return failure("FILE_NOT_FOUND", "镜头不存在"); if (shot.is_locked) return failure("TASK_CONFLICT", "镜头已锁定，请先解锁再重新生成"); const instruction = String(args.instruction ?? ""); if (instruction.length > 500) return failure("INVALID_REQUEST", "单镜头重生成要求不能超过 500 个字符"); return ok(queueMockShotRegeneration(state, detail, shot, instruction)); }
      case "shot_reorder": {
        if (!detail) return failure("PROJECT_NOT_FOUND", "项目不存在"); const oldIndex = detail.shots.findIndex((shot) => shot.id === args.shot_id); if (oldIndex < 0) return failure("FILE_NOT_FOUND", "镜头不存在"); const target = Math.max(0, Math.min(detail.shots.length - 1, Number(args.target_index))); if (oldIndex === target) return ok(clone(detail.shots));
        const from = Math.min(oldIndex, target), to = Math.max(oldIndex, target); if (detail.shots.slice(from, to + 1).some((shot) => shot.is_locked)) return failure("TASK_CONFLICT", "移动范围内的镜头已锁定，请先解锁"); const slots = detail.shots.slice(from, to + 1).map((shot) => [shot.start_time, shot.end_time] as const); for (const shot of detail.shots.slice(from, to + 1)) recordMockVersion(state, projectId, "shot", shot.id, (state.versions[projectId] ?? []).filter((entry) => entry.entity_type === "shot" && entry.entity_id === shot.id).length + 1, shot, "重排分镜前保存镜头");
        const next = clone(detail.shots); const [moved] = next.splice(oldIndex, 1); next.splice(target, 0, moved!); slots.forEach(([start, end], offset) => { const index = from + offset; next[index] = { ...next[index]!, start_time: start, end_time: end, shot_code: `S${String(index + 1).padStart(3, "0")}`, order_index: index, status: "edited", is_locked: false }; }); detail.shots = next; syncMockStoryboard(detail, true); if (detail.timeline) detail.timeline.status = "draft"; detail.project.updated_at = now(); saveState(state); return ok(clone(next));
      }
      case "shot_duplicate": {
        if (!detail) return failure("PROJECT_NOT_FOUND", "项目不存在"); const index = detail.shots.findIndex((shot) => shot.id === args.shot_id); if (index < 0) return failure("FILE_NOT_FOUND", "镜头不存在"); const original = detail.shots[index]!; if (original.is_locked) return failure("TASK_CONFLICT", "镜头已锁定，请先解锁"); if (original.end_time - original.start_time < 0.5) return failure("INVALID_REQUEST", "镜头时长不足 0.5 秒，无法复制并拆分时间");
        const midpoint = Math.round((original.start_time + original.end_time) * 500) / 1000; recordMockVersion(state, projectId, "shot", original.id, (state.versions[projectId] ?? []).filter((entry) => entry.entity_type === "shot" && entry.entity_id === original.id).length + 1, original, "复制镜头前保存原镜头"); let suffix = 1; let code = `${original.shot_code}-C${suffix}`; while (detail.shots.some((shot) => shot.shot_code === code)) code = `${original.shot_code}-C${++suffix}`;
        const shortened: Shot = { ...original, end_time: midpoint, status: "edited" }; const copy: Shot = { ...original, id: `shot-${crypto.randomUUID().slice(0, 8)}`, shot_code: code, title: `${original.title} · 副本`, start_time: midpoint, status: "draft", is_locked: false }; const next = clone(detail.shots); next[index] = shortened; next.splice(index + 1, 0, copy); detail.shots = next; syncMockStoryboard(detail, true); detail.project.updated_at = now(); recordMockVersion(state, projectId, "shot", copy.id, 1, copy, "复制镜头"); if (detail.timeline) detail.timeline.status = "draft"; saveState(state); return ok(clone(next));
      }
      case "shot_delete": {
        if (!detail) return failure("PROJECT_NOT_FOUND", "项目不存在"); const index = detail.shots.findIndex((shot) => shot.id === args.shot_id); if (index < 0) return failure("FILE_NOT_FOUND", "镜头不存在"); if (detail.shots.length <= 1) return failure("INVALID_REQUEST", "至少需要保留一个镜头"); const deleted = detail.shots[index]!; if (deleted.is_locked) return failure("TASK_CONFLICT", "镜头已锁定，请先解锁"); const neighbor = index > 0 && !detail.shots[index - 1]!.is_locked ? index - 1 : index + 1 < detail.shots.length && !detail.shots[index + 1]!.is_locked ? index + 1 : -1; if (neighbor < 0) return failure("TASK_CONFLICT", "相邻镜头均已锁定，无法保持时间覆盖");
        const next = clone(detail.shots); recordMockVersion(state, projectId, "shot", deleted.id, (state.versions[projectId] ?? []).filter((entry) => entry.entity_type === "shot" && entry.entity_id === deleted.id).length + 1, deleted, "删除镜头前保存快照"); const target = next[neighbor]!; recordMockVersion(state, projectId, "shot", target.id, (state.versions[projectId] ?? []).filter((entry) => entry.entity_type === "shot" && entry.entity_id === target.id).length + 1, target, "扩展相邻镜头前保存快照"); if (neighbor < index) target.end_time = deleted.end_time; else target.start_time = deleted.start_time; target.status = "edited"; next.splice(index, 1); detail.shots = next; syncMockStoryboard(detail, true); if (detail.timeline) detail.timeline.status = "draft"; detail.project.updated_at = now(); saveState(state); return ok(clone(next));
      }
      case "shot_image_generate": { const shot = detail?.shots.find((item) => item.id === args.shot_id); if (!detail || !shot) return failure("FILE_NOT_FOUND", "镜头不存在"); if (shot.is_locked) return failure("TASK_CONFLICT", "镜头已锁定，请先解锁"); const width = Number(args.width ?? 1280), height = Number(args.height ?? 720); const seed = Number(args.seed ?? 42); const routed = resolveMockModel(state, "image", args.model_id == null ? null : String(args.model_id), args.quality_tier == null ? null : String(args.quality_tier), args.max_cost_usd == null ? null : Number(args.max_cost_usd), { width, height, negativePromptRequired: String(args.negative_prompt ?? "").trim().length > 0, seedRequired: Number.isFinite(seed) && seed >= 0 }); if ("code" in routed) return failure(routed.code, routed.message); const external = Object.values(state.models).find((model) => model.registered && (model.id === routed.modelId || model.model_id === routed.modelId)); if (external) return failure("MODEL_UNAVAILABLE", "浏览器演示模式不会调用外部生成模型；请在桌面版 ComfyUI 适配器中执行"); return ok(queueMockImage(state, detail, shot, String(args.prompt ?? ""), width, height, seed, String(args.negative_prompt ?? ""), routed.modelId)); }
      case "shot_video_generate": { const shot = detail?.shots.find((item) => item.id === args.shot_id); if (!detail || !shot) return failure("FILE_NOT_FOUND", "镜头不存在"); if (shot.is_locked) return failure("TASK_CONFLICT", "镜头已锁定，请先解锁"); const mode = String(args.generation_mode ?? "image_to_video"); const seed = args.seed == null ? -1 : Number(args.seed); const routed = resolveMockModel(state, "video", args.model_id == null ? null : String(args.model_id), args.quality_tier == null ? null : String(args.quality_tier), args.max_cost_usd == null ? null : Number(args.max_cost_usd), { mode, width: Number(args.width ?? 960), height: Number(args.height ?? 540), duration: args.duration == null ? undefined : Number(args.duration), negativePromptRequired: String(args.negative_prompt ?? "").trim().length > 0, seedRequired: Number.isFinite(seed) && seed >= 0 }); if ("code" in routed) return failure(routed.code, routed.message); const external = Object.values(state.models).find((model) => model.registered && (model.id === routed.modelId || model.model_id === routed.modelId)); if (external) return failure("MODEL_UNAVAILABLE", "浏览器演示模式不会调用外部视频模型；请在桌面版 ComfyUI 适配器中执行"); if (mode === "text_to_video") return failure("MODEL_UNAVAILABLE", "离线关键帧运镜引擎只支持图生视频"); if (!activeAsset(detail, shot.id, "keyframe")) return failure("INVALID_REQUEST", "请先为该镜头批准或生成一个可用关键帧"); return ok(queueMockVideo(state, detail, shot, String(args.prompt ?? ""), { negativePrompt: String(args.negative_prompt ?? ""), generationMode: "image_to_video", duration: args.duration == null ? undefined : Number(args.duration), fps: args.fps == null ? undefined : Number(args.fps), width: args.width == null ? undefined : Number(args.width), height: args.height == null ? undefined : Number(args.height), seed: args.seed == null ? undefined : Number(args.seed), modelId: routed.modelId })); }
      case "generation_asset_review": { const decision = String(args.decision); if (!["approve", "reject"].includes(decision)) return failure("INVALID_REQUEST", "素材审核结论仅支持 approve 或 reject"); const asset = detail?.assets.find((item) => item.id === args.asset_id && ["image", "video"].includes(item.asset_type)); if (!detail || !asset) return failure("FILE_NOT_FOUND", "生成素材不存在"); const shotId = String(asset.metadata?.shot_id ?? ""); const shot = detail.shots.find((item) => item.id === shotId); if (!shot) return failure("FILE_NOT_FOUND", "素材所属镜头不存在"); if (shot.is_locked) return failure("TASK_CONFLICT", "镜头已锁定，请先解锁"); const role = asset.asset_type === "image" ? "keyframe" : "video"; const peers = detail.assets.filter((item) => item.metadata?.shot_id === shot.id && item.metadata?.role === role); if (decision === "approve") peers.forEach((item) => { item.is_primary = item.id === asset.id; }); else { const wasPrimary = Boolean(asset.is_primary); asset.is_primary = false; if (wasPrimary) { const fallback = peers.filter((item) => item.id !== asset.id && item.review_status !== "reject").sort((left, right) => Number(right.review_status === "approve") - Number(left.review_status === "approve") || String(right.created_at).localeCompare(String(left.created_at)))[0]; peers.forEach((item) => { item.is_primary = item.id === fallback?.id; }); } } asset.review_status = decision as "approve" | "reject"; asset.review_comment = String(args.comment ?? ""); detail.project.updated_at = now(); saveState(state); return ok(clone(asset)); }
      case "timeline_auto_build": { if (!detail?.shots.length) return failure("INVALID_REQUEST", "分镜为空，无法自动剪辑"); const timeline = buildTimeline(detail, (detail.timeline?.version ?? 0) + 1); detail.timeline = timeline; detail.project.current_stage = "edit"; saveState(state); return ok(timeline); }
      case "timeline_get": if (!detail?.timeline) return failure("FILE_NOT_FOUND", "尚未生成时间轴"); return ok(detail.timeline);
      case "timeline_suggest": { if (!detail?.timeline) return failure("FILE_NOT_FOUND", "尚未生成时间轴"); if (args.timeline != null && (typeof args.timeline !== "object" || Array.isArray(args.timeline))) return failure("INVALID_REQUEST", "时间轴草稿必须是对象"); return ok(buildTimelineSuggestions(detail, (args.timeline as Timeline | null | undefined) ?? detail.timeline)); }
      case "timeline_save": { if (!detail?.timeline) return failure("FILE_NOT_FOUND", "尚未生成时间轴"); const timeline = args.timeline as Timeline; const validationError = normalizeMockTimeline(timeline); if (validationError) return failure("INVALID_REQUEST", validationError); recordMockVersion(state, projectId, "timeline", detail.timeline.id, detail.timeline.version, detail.timeline, "手动调整时间轴"); timeline.id = detail.timeline.id; timeline.version = detail.timeline.version + 1; timeline.status = "draft"; detail.timeline = clone(timeline); saveState(state); return ok(timeline); }
      case "export_create": { if (!detail) return failure("PROJECT_NOT_FOUND", "项目不存在"); if (!detail.timeline) detail.timeline = buildTimeline(detail); const options = (args.options ?? {}) as { width?: number; height?: number; fps?: number; outputName?: string }; return ok(enqueue(state, projectId, "final_render", null, (current) => { const renderId = crypto.randomUUID().slice(0, 8); const stem = String(options.outputName || "mv-1080p").replace(/\.mp4$/i, "").replace(/[^A-Za-z0-9._-]/g, "-").replace(/^[._-]+|[._-]+$/g, "") || "render"; const relativePath = `renders/${stem}-${renderId}.mp4`; const transitionCount = current.timeline?.tracks.filter((track) => track.track_type === "video").flatMap((track) => track.clips).filter((clip) => clip.transition.type !== "cut" && clip.transition.type !== "soft_cut" && clip.transition.duration > 0).length ?? 0; const asset: Asset = { id: `render-${renderId}`, asset_type: "video", relative_path: relativePath, mime_type: "video/mp4", file_size: 84_122_960, checksum: crypto.randomUUID(), width: Number(options.width ?? current.project.settings.width), height: Number(options.height ?? current.project.settings.height), duration: current.timeline?.duration ?? 218, metadata: { render: true, subtitle_path: relativePath.replace(/\.mp4$/i, ".srt"), transition_count: transitionCount }, created_at: now() }; current.assets.unshift(asset); if (current.timeline) current.timeline.status = "rendered"; return { result: { ...asset, subtitle_path: asset.metadata?.subtitle_path ?? null, video_codec: "h264", audio_codec: "aac", transition_count: transitionCount }, outputs: [{ id: asset.id }] }; }, 1200)); }
      case "impact_analyze": {
        if (!detail) return failure("PROJECT_NOT_FOUND", "项目不存在");
        try { return ok(computeMockImpactReport(detail, String(args.source_type) as ImpactSourceType, typeof args.source_id === "string" ? args.source_id : undefined)); }
        catch (error) { return error instanceof MockImpactError ? failure(error.code, error.message) : failure("INVALID_REQUEST", "无法计算影响范围"); }
      }
      case "impact_regenerate": {
        if (!detail) return failure("PROJECT_NOT_FOUND", "项目不存在");
        const target = String(args.target ?? "keyframe"); if (target !== "keyframe" && target !== "video") return failure("INVALID_REQUEST", "增量生成目标仅支持 keyframe 或 video");
        const shotIds = Array.isArray(args.shot_ids) ? args.shot_ids.map(String) : [];
        if (!shotIds.length) return failure("INVALID_REQUEST", "请选择至少一个受影响镜头");
        let report: ImpactReport;
        try { report = computeMockImpactReport(detail, String(args.source_type) as ImpactSourceType, typeof args.source_id === "string" ? args.source_id : undefined); }
        catch (error) { return error instanceof MockImpactError ? failure(error.code, error.message) : failure("INVALID_REQUEST", "无法计算影响范围"); }
        const selectable = new Set(report.selectable_shot_ids); const locked = new Set(report.affected.filter((node) => node.node_type === "shot" && node.locked).map((node) => node.id)); const affected = new Set(report.affected.filter((node) => node.node_type === "shot").map((node) => node.id));
        if (shotIds.some((id) => !selectable.has(id) && !locked.has(id))) return failure("INVALID_REQUEST", "存在不在本次影响范围内的镜头");
        const tasks: ImpactRegenerateResult["tasks"] = []; const skipped: ImpactRegenerateResult["skipped"] = [];
        for (const shotId of [...new Set(shotIds)]) {
          if (locked.has(shotId) || !affected.has(shotId)) { skipped.push({ shot_id: shotId, reason: "locked" }); continue; }
          const shot = detail.shots.find((item) => item.id === shotId); if (!shot) { skipped.push({ shot_id: shotId, reason: "missing_keyframe" }); continue; }
          if (target === "video" && !activeAsset(detail, shotId, "keyframe")) { skipped.push({ shot_id: shotId, reason: "missing_keyframe" }); continue; }
          const queued = target === "video" ? queueMockVideo(state, detail, shot) : queueMockImage(state, detail, shot, undefined, Number(args.width ?? 1280), Number(args.height ?? 720), Number(args.seed ?? -1));
          tasks.push({ shot_id: shotId, task_id: String(queued.task_id), status: "queued" });
        }
        return ok({ target, tasks, skipped } satisfies ImpactRegenerateResult);
      }
      case "task_list": return ok((projectId ? detail?.tasks ?? [] : Object.values(state.projects).flatMap((item) => item.tasks)).map((task) => ({ ...task, project_id: task.project_id || projectId })));
      case "task_get": { const task = (projectId ? state.projects[projectId]?.tasks : Object.values(state.projects).flatMap((item) => item.tasks))?.find((item) => item.id === args.task_id); return task ? ok(task) : failure("TASK_NOT_FOUND", "任务不存在"); }
      case "task_logs": {
        const task = detail?.tasks.find((item) => item.id === args.task_id); if (!task) return failure("TASK_NOT_FOUND", "任务不存在");
        const logs: TaskLog[] = [{ id: `${task.id}-queued`, task_id: task.id, level: "info", message: "任务已创建并持久化", metadata: { source: "desktop" }, created_at: task.created_at }];
        if (task.started_at) logs.push({ id: `${task.id}-started`, task_id: task.id, level: "info", message: "任务开始执行", metadata: { source: "ai_service" }, created_at: task.started_at });
        if (task.status === "completed") logs.push({ id: `${task.id}-completed`, task_id: task.id, level: "info", message: "任务完成，结果已写入项目", metadata: { source: "desktop" }, created_at: task.finished_at ?? task.created_at });
        if (task.status === "failed") logs.push({ id: `${task.id}-failed`, task_id: task.id, level: "error", message: task.error?.message ?? "任务失败", metadata: { code: task.error?.code ?? "INTERNAL_ERROR" }, created_at: task.finished_at ?? task.created_at });
        if (task.status === "cancelled") logs.push({ id: `${task.id}-cancelled`, task_id: task.id, level: "info", message: "任务已取消", metadata: { source: "desktop" }, created_at: task.finished_at ?? task.created_at });
        return ok(logs);
      }
      case "task_cancel": { const task = detail?.tasks.find((item) => item.id === args.task_id); if (!task) return failure("TASK_NOT_FOUND", "任务不存在"); if (!["created", "queued", "running"].includes(task.status)) return failure("TASK_CONFLICT", `任务处于 ${task.status}，无法取消`); task.status = "cancelled"; task.finished_at = now(); saveState(state); return ok(task); }
      case "task_retry": {
        const task = detail?.tasks.find((item) => item.id === args.task_id); if (!detail || !task) return failure("TASK_NOT_FOUND", "任务不存在"); if (!["failed", "cancelled"].includes(task.status)) return failure("TASK_CONFLICT", "只有失败或取消的任务可以重试");
        const stored = task as typeof task & { parameters?: Record<string, unknown>; negative_prompt?: string }; const params = stored.parameters ?? {}; const modelId = String(params.model_id ?? task.model_id ?? "local-procedural-v1");
        if (task.task_type === "image_generation" || task.task_type === "video_generation") {
          const shot = detail.shots.find((item) => item.id === task.shot_id); if (!shot) return failure("FILE_NOT_FOUND", "镜头不存在"); if (state.models[modelId]?.registered) return failure("MODEL_UNAVAILABLE", "浏览器演示模式不会调用外部生成模型");
          let queued: { task_id: string; status: string };
          if (task.task_type === "image_generation") queued = queueMockImage(state, detail, shot, task.prompt, Number(params.width ?? 1280), Number(params.height ?? 720), Number(params.seed ?? 42), stored.negative_prompt ?? "", modelId);
          else { if (params.generation_mode === "text_to_video") return failure("MODEL_UNAVAILABLE", "离线关键帧运镜引擎只支持图生视频"); if (!activeAsset(detail, shot.id, "keyframe")) return failure("INVALID_REQUEST", "请先为该镜头批准或生成一个可用关键帧"); queued = queueMockVideo(state, detail, shot, task.prompt, { negativePrompt: stored.negative_prompt ?? "", generationMode: "image_to_video", duration: Number(params.duration ?? shot.end_time - shot.start_time), fps: Number(params.fps ?? 24), width: Number(params.width ?? 960), height: Number(params.height ?? 540), seed: Number(params.seed ?? -1), modelId }); }
          const retried = detail.tasks.find((item) => item.id === queued.task_id); if (retried) { retried.parent_task_id = task.id; retried.retry_count = task.retry_count + 1; saveState(state); } return ok(queued);
        }
        const next: MockTask = { ...(task as unknown as MockTask), id: `mock-task-${crypto.randomUUID().slice(0, 8)}`, status: "queued", progress: 0, error: null, retry_count: task.retry_count + 1, created_at: now(), output_assets: [] }; detail.tasks.unshift(next as unknown as Task); saveState(state); setTimeout(() => { if (next.status !== "queued") return; next.status = "completed"; next.progress = 100; next.finished_at = now(); saveState(state); }, 500); return ok({ task_id: next.id, status: "queued" });
      }
      case "model_list": return ok(Object.values(state.models).map(clone));
      case "model_get": { const model = state.models[String(args.model_id)]; return model ? ok(clone(model)) : failure("MODEL_UNAVAILABLE", "模型不存在"); }
      case "model_register": {
        const input = args.input as Record<string, unknown>; const endpoint = String(input.endpoint ?? "").trim().replace(/\/$/, "");
        if (!input.name || !input.provider || !input.model_name || !/^https?:\/\//.test(endpoint) || endpoint.includes("@")) return failure("INVALID_REQUEST", "模型名称、供应商、远端模型名和有效 HTTP(S) 地址不能为空");
        if (input.credential_env && !/^[A-Z_][A-Z0-9_]*$/.test(String(input.credential_env))) return failure("INVALID_REQUEST", "credential_env 必须是环境变量名");
        const modelType = String(input.model_type ?? "text"); const adapterType = String(input.adapter_type ?? "openai_compatible"); const qualityTier = String(input.quality_tier ?? "standard"); const rawCost = input.estimated_cost_usd; const estimatedCost = rawCost == null || rawCost === "" ? null : Number(rawCost); const expectedLatency = Number(input.expected_latency_seconds ?? 0); const minVram = Number(input.min_vram_gb ?? 0); const licenseName = String(input.license_name ?? ""); const generationMode = input.generation_mode == null ? null : String(input.generation_mode);
        if (!["text", "image", "video"].includes(modelType) || !["openai_compatible", "modelscope", "comfyui", "nunchux"].includes(adapterType)) return failure("INVALID_REQUEST", "不支持的模型类型或适配器类型");
        if (!["draft", "standard", "cinematic"].includes(qualityTier) || (estimatedCost != null && (!Number.isFinite(estimatedCost) || estimatedCost < 0 || estimatedCost > 1000)) || !Number.isFinite(expectedLatency) || expectedLatency < 0 || expectedLatency > 86400 || !Number.isFinite(minVram) || minVram < 0 || minVram > 512 || licenseName.length > 120) return failure("INVALID_REQUEST", "模型质量档位、费用、延迟、显存或许可证元数据无效");
        if ((adapterType === "openai_compatible" && modelType !== "text") || (adapterType === "comfyui" && modelType === "text") || ((adapterType === "modelscope" || adapterType === "nunchux") && ((modelType === "video" && !["image_to_video", "text_to_video"].includes(String(generationMode))) || (modelType !== "video" && generationMode != null))) || (!["modelscope", "nunchux"].includes(adapterType) && generationMode != null)) return failure("INVALID_REQUEST", "OpenAI 兼容模型仅支持文本；魔塔与 Nunchux 支持图像和显式声明模式的视频；ComfyUI 仅支持图像和视频");
        if (adapterType === "nunchux" && modelType === "text") return failure("INVALID_REQUEST", "Nunchux 适配器只支持图像和视频模型");
        if (adapterType === "nunchux" && !input.credential_env) return failure("INVALID_REQUEST", "Nunchux 适配器必须登记读取 API Key 的环境变量名");
        if (adapterType === "nunchux" && modelType === "image" && !mockNunchuxImageModels.has(String(input.model_name))) return failure("INVALID_REQUEST", "浏览器预览仅接受 Nunchux Optimized 官方文生图模型 ID");
        if (adapterType === "nunchux" && modelType === "video" && !mockNunchuxVideoModels.has(String(input.model_name))) return failure("INVALID_REQUEST", "浏览器预览中的 Nunchux 视频仅接受 LTX 2.5/2.3");
        if (adapterType !== "comfyui" && input.workflow_json != null) return failure("INVALID_REQUEST", "workflow_json 只适用于 ComfyUI 适配器");
        if (input.workflow_json != null && (typeof input.workflow_json !== "object" || Array.isArray(input.workflow_json))) return failure("INVALID_REQUEST", "ComfyUI 工作流必须是对象");
        const suppliedWorkflow = adapterType === "comfyui" && input.workflow_json && typeof input.workflow_json === "object" ? input.workflow_json as Record<string, unknown> : null;
        const workflowError = adapterType === "comfyui" ? validateMockComfyWorkflow(suppliedWorkflow, modelType) : null;
        if (workflowError) return failure("INVALID_REQUEST", workflowError);
        const id = (adapterType === "comfyui" ? "comfy-" : adapterType === "modelscope" ? "modelscope-" : adapterType === "nunchux" ? "nunchux-" : "http-llm-") + crypto.randomUUID().slice(0, 8); const stamp = now();
        const capabilities = adapterType === "comfyui" ? mockComfyCapabilities(id, modelType, suppliedWorkflow) : adapterType === "modelscope" ? mockModelScopeCapabilities(id, modelType, String(generationMode ?? "")) : adapterType === "nunchux" ? mockNunchuxCapabilities(id, modelType, String(input.model_name), String(generationMode ?? "")) : { model_id: id, model_type: "text", supported_tasks: ["chat_completions"], supported_inputs: ["text"], supported_outputs: ["text"], supports_reference_images: false, supports_negative_prompt: false, supports_seed: false, description: "浏览器预览中的 OpenAI 兼容文本模型配置" };
        const model = { ...input, id, adapter_type: adapterType, model_type: modelType, generation_mode: (adapterType === "modelscope" || adapterType === "nunchux") && modelType === "video" ? generationMode : null, workflow_json: suppliedWorkflow, model_name: String(input.model_name), endpoint, enabled: input.enabled !== false, loaded: false, registered: true, status: input.enabled === false ? "disabled" : "available", quality_tier: qualityTier, estimated_cost_usd: estimatedCost, expected_latency_seconds: expectedLatency, min_vram_gb: minVram, license_name: licenseName, created_at: stamp, updated_at: stamp, credential_configured: Boolean(input.credential_env), capabilities };
        state.models[id] = model; saveState(state); return ok(clone(model));
      }
      case "model_update": {
        const id = String(args.model_id); const model = state.models[id]; if (!model || !model.registered) return failure("MODEL_UNAVAILABLE", "只有已注册的外部模型可以修改");
        const patch = (args.patch as Record<string, unknown> | undefined) ?? {}; const next: Record<string, unknown> = { ...model, ...patch, updated_at: now() };
        const nextQuality = String(next.quality_tier ?? "standard"); const rawNextCost = next.estimated_cost_usd; const nextCost = rawNextCost == null || rawNextCost === "" ? null : Number(rawNextCost); const nextLatency = Number(next.expected_latency_seconds ?? 0); const nextVram = Number(next.min_vram_gb ?? 0); const nextLicense = String(next.license_name ?? ""); if (!["draft", "standard", "cinematic"].includes(nextQuality) || (nextCost != null && (!Number.isFinite(nextCost) || nextCost < 0 || nextCost > 1000)) || !Number.isFinite(nextLatency) || nextLatency < 0 || nextLatency > 86400 || !Number.isFinite(nextVram) || nextVram < 0 || nextVram > 512 || nextLicense.length > 120) return failure("INVALID_REQUEST", "模型质量档位、费用、延迟、显存或许可证元数据无效"); next.quality_tier = nextQuality; next.estimated_cost_usd = nextCost; next.expected_latency_seconds = nextLatency; next.min_vram_gb = nextVram; next.license_name = nextLicense; const workflowChanged = Object.prototype.hasOwnProperty.call(patch, "workflow_json") && patch.workflow_json != null; if (Object.prototype.hasOwnProperty.call(patch, "workflow_json") && patch.workflow_json == null) next.workflow_json = model.workflow_json;
        if (model.adapter_type === "comfyui") { const workflow = next.workflow_json && typeof next.workflow_json === "object" && !Array.isArray(next.workflow_json) ? next.workflow_json as Record<string, unknown> : null; const workflowError = validateMockComfyWorkflow(workflow, String(model.model_type)); if (workflowError) return failure("INVALID_REQUEST", workflowError); next.capabilities = mockComfyCapabilities(id, String(model.model_type), workflow); }
        if (model.adapter_type === "nunchux") { const nextModelName = String(next.model_name ?? ""); const nextMode = next.model_type === "video" ? String(next.generation_mode ?? "") : ""; if (next.credential_env == null || next.credential_env === "") return failure("INVALID_REQUEST", "Nunchux 适配器必须保留读取 API Key 的环境变量名"); if (next.model_type === "image" && !mockNunchuxImageModels.has(nextModelName)) return failure("INVALID_REQUEST", "Nunchux 文生图模型 ID 不受支持"); if (next.model_type === "video" && (!mockNunchuxVideoModels.has(nextModelName) || !["image_to_video", "text_to_video"].includes(nextMode))) return failure("INVALID_REQUEST", "Nunchux 视频模型需要 LTX 2.5/2.3 与有效生成模式"); next.capabilities = mockNunchuxCapabilities(id, String(model.model_type), nextModelName, nextMode); }
        const connectionChanged = ["endpoint", "model_name", "deployment_type", "credential_env"].some((key) => Object.prototype.hasOwnProperty.call(patch, key)) || workflowChanged; if (connectionChanged || next.enabled === false) next.loaded = false;
        next.status = next.enabled === false ? "disabled" : "available"; state.models[id] = next; saveState(state); return ok(clone(next));
      }
      case "model_remove": { const id = String(args.model_id); if (!state.models[id]?.registered) return failure("MODEL_UNAVAILABLE", "内置模型不可移除或模型不存在"); delete state.models[id]; saveState(state); return ok({ removed: id }); }
      case "model_test": { const model = state.models[String(args.model_id)]; if (!model || !model.registered) return failure("INVALID_REQUEST", "内置离线模型无需连接测试"); if (model.enabled === false) return failure("MODEL_UNAVAILABLE", "模型已停用"); return ok(model.adapter_type === "nunchux" ? { model_id: model.id, connected: true, visible_models: 0, account: { plan_level: "preview", credits_remaining: 0, rpm_limit: 60, concurrent_limit: 5 } } : { model_id: model.id, connected: true, visible_models: 1 }); }
      case "model_capabilities": { const model = state.models[String(args.model_id)]; return model ? ok(clone(model.capabilities ?? {})) : failure("MODEL_UNAVAILABLE", "模型不存在"); }
      case "model_load": { const model = state.models[String(args.model_id)]; if (!model) return failure("MODEL_UNAVAILABLE", "模型不存在"); if (!model.registered) return ok(clone(model)); model.loaded = true; saveState(state); return ok(clone(model)); }
      case "model_unload": { const model = state.models[String(args.model_id)]; if (!model || !model.registered) return failure("INVALID_REQUEST", "内置模型不参与加载/卸载"); model.loaded = false; saveState(state); return ok(clone(model)); }
      case "model_status": { const model = state.models[String(args.model_id)]; return model ? ok({ model_id: model.id, status: model.status, loaded: Boolean(model.loaded) }) : failure("MODEL_UNAVAILABLE", "模型不存在"); }
      case "system_resources": return ok({ cpu: { logical_cores: 16, architecture: "x86_64" }, memory: { total: 34_359_738_368, available: 18_253_611_008 }, gpu: [{ name: "NVIDIA GeForce RTX 4070 Laptop GPU", vram_total: 8_589_934_592, vram_free: 6_227_101_696, utilization: 18 }], ffmpeg: true });
      case "asset_path": return ok(`mock://${String(args.relative_path)}`);
      default: return failure("INVALID_REQUEST", `未知命令：${command}`);
    }
  } catch (error) { return failure("INTERNAL_ERROR", error instanceof Error ? error.message : "预览引擎错误"); }
}

function buildTimeline(detail: ProjectDetail, version = 1): Timeline {
  const duration = detail.analysis?.duration ?? detail.shots.reduce((max, shot) => Math.max(max, shot.end_time), 0); const videoId = `track-video-${crypto.randomUUID().slice(0, 6)}`; const subtitleId = `track-subtitle-${crypto.randomUUID().slice(0, 6)}`; const audioId = `track-audio-${crypto.randomUUID().slice(0, 6)}`;
  const video = detail.shots.map((shot) => { const videoAsset = activeAsset(detail, shot.id, "video"); const imageAsset = activeAsset(detail, shot.id, "keyframe"); const selected = videoAsset ?? imageAsset; return { id: `clip-${crypto.randomUUID().slice(0, 8)}`, track_id: videoId, shot_id: shot.id, asset_id: selected?.id ?? null, kind: videoAsset ? "video" : imageAsset ? "image" : "color", relative_path: selected?.relative_path ?? null, text: shot.action.slice(0, 28), start_time: shot.start_time, end_time: shot.end_time, source_start: 0, source_end: shot.end_time - shot.start_time, transition: { type: "cut" as const, duration: 0 }, effects: {}, enabled: true, locked: shot.is_locked }; });
  const subtitles = (detail.analysis?.lyrics ?? []).filter((line) => line.text.trim() && line.start_time != null && line.end_time != null && line.end_time > line.start_time).map((line) => ({ id: `sub-${crypto.randomUUID().slice(0, 8)}`, track_id: subtitleId, kind: "subtitle", text: line.text.trim(), start_time: line.start_time!, end_time: line.end_time!, transition: { type: "cut" as const, duration: 0 }, effects: {}, enabled: true, locked: false }));
  const tracks: TimelineTrack[] = [{ id: videoId, name: "画面 V1", track_type: "video", muted: false, locked: false, clips: video }, { id: subtitleId, name: "歌词字幕 S1", track_type: "subtitle", muted: false, locked: false, clips: subtitles }, { id: audioId, name: "原曲 A1", track_type: "audio", muted: false, locked: false, clips: [{ id: `audio-${crypto.randomUUID().slice(0, 8)}`, track_id: audioId, kind: "audio", relative_path: detail.assets.find((asset) => asset.asset_type === "audio")?.relative_path ?? null, text: "回声车站 · 原曲", start_time: 0, end_time: duration, transition: { type: "cut" as const, duration: 0 }, effects: {}, enabled: true, locked: true }] }];
  return { id: `timeline-${crypto.randomUUID().slice(0, 8)}`, project_id: detail.project.id, version, name: "音乐驱动自动剪辑", duration, fps: detail.project.settings.fps, width: detail.project.settings.width, height: detail.project.settings.height, status: "draft", tracks };
}

function normalizeMockTimeline(timeline: Timeline): string | null {
  const allowedTransitions = new Set(["cut", "soft_cut", "dissolve", "fade", "wipe_left", "slide_left"]);
  if (!timeline || !Array.isArray(timeline.tracks) || !timeline.tracks.length) return "时间轴至少需要一条轨道";
  for (const track of timeline.tracks) {
    if (!track || !["video", "audio", "subtitle"].includes(track.track_type) || !Array.isArray(track.clips)) return "轨道结构无效";
    track.muted = track.muted === true;
    track.locked = track.locked === true;
    for (const clip of track.clips) {
      const rawTransition = clip.transition as Partial<TimelineTrack["clips"][number]["transition"]> | undefined;
      if (rawTransition != null && (typeof rawTransition !== "object" || Array.isArray(rawTransition))) return `片段 ${clip.id} 的转场结构无效`;
      const rawType = rawTransition?.type ?? "cut";
      const rawDuration = rawTransition?.duration ?? 0;
      if (typeof rawType !== "string" || !allowedTransitions.has(rawType)) return `片段 ${clip.id} 使用了不支持的转场类型`;
      if (typeof rawDuration !== "number" || !Number.isFinite(rawDuration) || rawDuration < 0 || rawDuration > 2) return `片段 ${clip.id} 的转场时长必须在 0 到 2 秒之间`;
      const normalizedType = rawType === "soft_cut" ? "cut" : rawType;
      const duration = track.track_type === "video" && normalizedType !== "cut" ? rawDuration : 0;
      if (duration > 0) {
        if (duration > clip.end_time - clip.start_time + 0.001) return `片段 ${clip.id} 的转场不能长于片段本身`;
        if (clip.start_time > 0.02 && duration > clip.start_time + 0.02) return `片段 ${clip.id} 的转场早于时间轴起点`;
      }
      clip.transition = { type: normalizedType as TimelineTrack["clips"][number]["transition"]["type"], duration };
      if (clip.enabled === undefined) clip.enabled = true;
      else if (typeof clip.enabled !== "boolean") return `片段 ${clip.id} 的 enabled 必须是布尔值`;
      if (clip.effects === undefined) clip.effects = {};
      else if (clip.effects == null || typeof clip.effects !== "object" || Array.isArray(clip.effects)) return `片段 ${clip.id} 的效果参数必须是对象`;
      const requiresMedia = track.track_type === "audio" || (track.track_type === "video" && ["video", "image"].includes(clip.kind ?? ""));
      if (requiresMedia && (typeof clip.relative_path !== "string" || !clip.relative_path)) return `片段 ${clip.id} 的素材类型缺少素材路径`;
      if (clip.relative_path != null && typeof clip.relative_path !== "string") return `片段 ${clip.id} 的素材路径必须是字符串`;
      if (track.track_type !== "subtitle") {
        if (clip.source_start !== undefined && (typeof clip.source_start !== "number" || !Number.isFinite(clip.source_start) || clip.source_start < 0)) return `片段 ${clip.id} 的素材源起点无效`;
        if (clip.source_end !== undefined && (typeof clip.source_end !== "number" || !Number.isFinite(clip.source_end) || clip.source_end <= (clip.source_start ?? 0))) return `片段 ${clip.id} 的素材源终点无效`;
      }
    }
  }
  return null;
}

function buildTimelineSuggestions(detail: ProjectDetail, timeline: Timeline): TimelineSuggestionResult {
  const track = timeline.tracks.find((item) => item.track_type === "video" && !item.muted);
  if (!track) return { timeline_id: timeline.id, timeline_version: timeline.version, generator: "local-edit-planner-v1", bpm: null, summary: { total: 0, applicable: 0, locked: 0 }, suggestions: [] };
  const bpm = detail.analysis?.bpm && detail.analysis.bpm >= 20 && detail.analysis.bpm <= 300 ? detail.analysis.bpm : null;
  const beatLength = bpm ? 60 / bpm : 0.5;
  const beats = detail.analysis?.beats.map((beat) => beat.timestamp) ?? [];
  const sections = detail.analysis?.sections ?? [];
  const clips = [...track.clips].filter((clip) => clip.enabled).sort((left, right) => left.start_time - right.start_time);
  const lockedShots = new Set(detail.shots.filter((shot) => shot.is_locked).map((shot) => shot.id));
  const suggestions: TimelineSuggestionResult["suggestions"] = [];
  clips.forEach((clip, index) => {
    const start = clip.start_time;
    const length = clip.end_time - start;
    if (length <= 0) return;
    const section = sections.find((item) => item.start_time <= start + 0.001 && start < item.end_time)
      ?? [...sections].sort((left, right) => Math.abs(left.start_time - start) - Math.abs(right.start_time - start))[0];
    let recommendedType: "cut" | "dissolve" | "fade" = "cut";
    let beatUnits = 0;
    if (section?.section_type === "intro" || section?.section_type === "outro") { recommendedType = "fade"; beatUnits = 1; }
    else if (section?.section_type === "bridge") { recommendedType = "dissolve"; beatUnits = 1; }
    else if (section?.section_type === "pre_chorus") { recommendedType = "dissolve"; beatUnits = 0.5; }
    else if ((section?.energy ?? 0.5) < 0.34) { recommendedType = "dissolve"; beatUnits = 1; }
    let duration = 0;
    if (recommendedType !== "cut") {
      const limit = Math.min(length * 0.5, 2, index > 0 ? start : Number.POSITIVE_INFINITY);
      const target = Math.max(0.2, Math.min(2, beatLength * beatUnits));
      duration = Math.round(Math.round(Math.min(target, limit) * 20) / 20 * 1000) / 1000;
      if (duration < 0.15) return;
    }
    const currentType = clip.transition.type === "soft_cut" ? "cut" : clip.transition.type;
    const currentDuration = currentType === "cut" ? 0 : clip.transition.duration;
    if (currentType === recommendedType && Math.abs(currentDuration - duration) <= 0.051) return;
    const nearestBeat = beats.reduce<number | null>((nearest, beat) => nearest == null || Math.abs(beat - start) < Math.abs(nearest - start) ? beat : nearest, null);
    const beatTime = nearestBeat != null && Math.abs(nearestBeat - start) <= beatLength * 0.75 ? nearestBeat : null;
    const label = section?.label.trim() || section?.section_type || "音乐";
    const energy = section?.energy ?? 0.5;
    const beatNote = beatTime != null ? `，起点距 ${beatTime.toFixed(2)}s 的拍点 ${Math.abs(beatTime - start).toFixed(2)}s` : "";
    const name = recommendedType === "fade" ? "淡化叠接" : recommendedType === "dissolve" ? "叠化" : "硬切";
    const sectionPhrase = label.endsWith("段") ? label : `${label}段`;
    const reason = recommendedType === "cut" ? `${sectionPhrase}（能量 ${energy.toFixed(2)}）${beatNote}，建议保持硬切，避免慢转场削弱节奏。` : `${sectionPhrase}（能量 ${energy.toFixed(2)}）${beatNote}，建议使用${name} ${duration.toFixed(2)}s 衔接，转场长度按半拍网格计算。`;
    suggestions.push({ id: `transition:${clip.id}:${recommendedType}:${Math.round(duration * 1000)}`, kind: "transition", clip_id: clip.id, track_id: track.id, title: `片段 ${String(index + 1).padStart(2, "0")} · ${clip.text || "画面"}`, reason, beat_time: beatTime, transition: { type: recommendedType, duration }, locked: track.locked || clip.locked || Boolean(clip.shot_id && lockedShots.has(clip.shot_id)) });
  });
  const locked = suggestions.filter((suggestion) => suggestion.locked).length;
  return { timeline_id: timeline.id, timeline_version: timeline.version, generator: "local-edit-planner-v1", bpm, summary: { total: suggestions.length, applicable: suggestions.length - locked, locked }, suggestions };
}
