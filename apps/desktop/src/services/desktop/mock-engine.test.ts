import { describe, expect, it } from "vitest";

import { analysisSchema, projectVersionSchema, referenceAssetImportSchema, shotSchema, taskLogSchema, timelineSchema, timelineSuggestionResultSchema, versionRestoreResultSchema, type ProjectDetail, type ProjectVersion, type Task, type Timeline } from "@melodystory/shared-types";

import { computeMockImpactReport, mockInvoke } from "./mock-engine";

const stamp = "2026-12-31T00:00:00.000Z";
const fixture = {
  project: { id: "p1", name: "Impact", description: "", status: "active", current_stage: "storyboard", settings: { aspectRatio: "16:9", width: 1920, height: 1080, fps: 24 }, schema_version: 1, created_at: stamp, updated_at: stamp },
  analysis: null,
  story: {
    id: "story-1", analysis_id: "analysis-1", version: 1, title: "回声", theme: "", logline: "", synopsis: "", narrative_mode: "imagery_expansion", narrative_style: "cinematic",
    characters: [{ id: "c1", name: "林夏", role: "主角", description: "", appearance: [], personality: [], costume: [], arc: "" }, { id: "c2", name: "闻舟", role: "同行者", description: "", appearance: [], personality: [], costume: [], arc: "" }],
    events: [{ id: "e1", title: "启程", description: "", event_type: "verse", start_time: 0, end_time: 10, order_index: 0, emotion: "" }], conflicts: [], turning_points: [], climax: {}, ending: {}, music_mapping: [], status: "draft", is_locked: false,
  },
  visual_bible: {
    id: "v1", story_id: "story-1", version: 1, art_style: { primary: "cinematic", secondary: "anime", description: "" }, color_palette: [], lighting_rules: [], camera_rules: [], texture_rules: [],
    character_bibles: [{ id: "c1", name: "林夏" }, { id: "c2", name: "闻舟" }], location_bibles: [{ id: "l1", name: "旧站" }], prop_bibles: [], global_prompt: "", consistency_level: "strict", status: "draft", is_locked: false,
  },
  storyboard: { id: "b1", story_id: "story-1", visual_bible_id: "v1", version: 1, title: "分镜", status: "draft", is_locked: false, settings: {}, shots: [] },
  shots: [
    { id: "s1", storyboard_id: "b1", shot_code: "S001", title: "雨夜", description: "", story_event_id: "e1", start_time: 0, end_time: 5, shot_type: "narrative", shot_size: "wide", camera_angle: "eye_level", camera_motion: "locked", characters: ["c1"], locations: ["l1"], action: "", emotion: "", visual_description: "", image_prompt: "", video_prompt: "", generation_strategy: "image_to_video", continuity_constraints: [], order_index: 0, status: "draft", is_locked: false },
    { id: "s2", storyboard_id: "b1", shot_code: "S002", title: "列车", description: "", story_event_id: "e1", start_time: 5, end_time: 10, shot_type: "narrative", shot_size: "wide", camera_angle: "eye_level", camera_motion: "locked", characters: ["c2"], locations: [], action: "", emotion: "", visual_description: "", image_prompt: "", video_prompt: "", generation_strategy: "image_to_video", continuity_constraints: [], order_index: 1, status: "draft", is_locked: false },
    { id: "s3", storyboard_id: "b1", shot_code: "S003", title: "晨光", description: "", story_event_id: "e1", start_time: 10, end_time: 15, shot_type: "narrative", shot_size: "wide", camera_angle: "eye_level", camera_motion: "locked", characters: ["c1"], locations: ["l1"], action: "", emotion: "", visual_description: "", image_prompt: "", video_prompt: "", generation_strategy: "image_to_video", continuity_constraints: [], order_index: 2, status: "approved", is_locked: true },
  ],
  timeline: {
    id: "t1", project_id: "p1", version: 2, name: "主时间轴", duration: 15, fps: 24, width: 1920, height: 1080, status: "rendered",
    tracks: [{ id: "video", name: "画面", track_type: "video", muted: false, locked: false, clips: [{ id: "clip-1", track_id: "video", shot_id: "s1", start_time: 0, end_time: 5, text: "", locked: false }, { id: "clip-3", track_id: "video", shot_id: "s3", start_time: 10, end_time: 15, text: "", locked: true }] }],
  },
  assets: [
    { id: "img-1", asset_type: "image", relative_path: "assets/s1.png", mime_type: "image/png", file_size: 1, metadata: { shot_id: "s1" } },
    { id: "vid-1", asset_type: "video", relative_path: "assets/s1.mp4", mime_type: "video/mp4", file_size: 1, metadata: { shot_id: "s1" } },
    { id: "img-3", asset_type: "image", relative_path: "assets/s3.png", mime_type: "image/png", file_size: 1, metadata: { shot_id: "s3" } },
    { id: "render-1", asset_type: "video", relative_path: "renders/mv.mp4", mime_type: "video/mp4", file_size: 1, metadata: {} },
  ],
  tasks: [],
} as unknown as ProjectDetail;

describe("browser dependency impact preview", () => {
  it("uses character IDs to limit downstream shots and protects locked shots", () => {
    const report = computeMockImpactReport(fixture, "character", "c1");
    expect(report.affected.filter((node) => node.node_type === "shot").map((node) => node.id)).toEqual(["s1", "s3"]);
    expect(report.selectable_shot_ids).toEqual(["s1"]);
    expect(report.summary).toMatchObject({ total: 8, shots: 2, assets: 4, timeline_affected: true });
    expect(report.affected.find((node) => node.id === "img-3")?.locked).toBe(true);
  });

  it("rejects an unsupported source the same way as the desktop contract", () => {
    expect(() => computeMockImpactReport(fixture, "story_event", "missing")).toThrow("故事事件不存在");
  });

  it("returns ordered, schema-valid execution logs for a task", async () => {
    const response = await mockInvoke<unknown>("task_logs", { project_id: "project-echo-station", task_id: "task-demo-analysis" });
    expect(response.success).toBe(true);
    const logs = taskLogSchema.array().parse(response.data);
    expect(logs.length).toBeGreaterThanOrEqual(2);
    expect(logs[0]).toMatchObject({ task_id: "task-demo-analysis", level: "info", message: "任务已创建并持久化" });
    expect(logs.at(-1)?.message).toBe("任务完成，结果已写入项目");
  });

  it("rejects direct generation for a locked shot with the same error code as Rust", async () => {
    const opened = await mockInvoke<ProjectDetail>("project_open", { project_id: "project-echo-station" });
    const locked = opened.data?.shots.find((shot) => shot.is_locked);
    expect(locked).toBeDefined();
    const response = await mockInvoke<unknown>("shot_image_generate", { project_id: "project-echo-station", shot_id: locked!.id, prompt: "ignored" });
    expect(response.success).toBe(false);
    expect(response.error?.code).toBe("TASK_CONFLICT");
  });

  it("keeps a cancelled browser task terminal even after its delayed timers fire", async () => {
    const opened = await mockInvoke<ProjectDetail>("project_open", { project_id: "project-echo-station" });
    const shot = opened.data!.shots.find((item) => !item.is_locked)!;
    const queued = await mockInvoke<{ task_id: string }>("shot_image_generate", { project_id: "project-echo-station", shot_id: shot.id });
    expect(queued.success).toBe(true);
    const cancelled = await mockInvoke<Task>("task_cancel", { project_id: "project-echo-station", task_id: queued.data!.task_id });
    expect(cancelled.data?.status).toBe("cancelled");
    await new Promise((resolve) => setTimeout(resolve, 900));
    const fetched = await mockInvoke<Task>("task_get", { project_id: "project-echo-station", task_id: queued.data!.task_id });
    expect(fetched.data?.status).toBe("cancelled");
    const again = await mockInvoke<unknown>("task_cancel", { project_id: "project-echo-station", task_id: queued.data!.task_id });
    expect(again.success).toBe(false);
    expect(again.error?.code).toBe("TASK_CONFLICT");
  });

  it("versions and registers a reference image only after the visual bible is unlocked", async () => {
    const locked = await mockInvoke<unknown>("reference_asset_import", { project_id: "project-echo-station", entity_type: "character", entity_id: "character-linxia", source_path: "D:/Art/linxia.png" });
    expect(locked.success).toBe(false);
    expect(locked.error?.code).toBe("TASK_CONFLICT");
    const unlocked = await mockInvoke<unknown>("visual_bible_update", { project_id: "project-echo-station", bible_id: "bible-echo-001", patch: { is_locked: false }, summary: "解锁参考资产编辑" });
    expect(unlocked.success).toBe(true);
    const imported = await mockInvoke<unknown>("reference_asset_import", { project_id: "project-echo-station", entity_type: "character", entity_id: "character-linxia", source_path: "D:/Art/linxia.png" });
    expect(imported.success).toBe(true);
    const asset = referenceAssetImportSchema.parse(imported.data);
    expect(asset.relative_path).toContain("mock://references/character/character-linxia.png");
    expect(asset.metadata).toMatchObject({ role: "character_reference", entity_id: "character-linxia" });
    const opened = await mockInvoke<ProjectDetail>("project_open", { project_id: "project-echo-station" });
    expect(opened.data?.visual_bible?.version).toBe(asset.visual_bible_version);
    expect(opened.data?.visual_bible?.character_bibles.find((item) => item.id === "character-linxia")?.reference_asset_id).toBe(asset.id);
    const regenerated = await mockInvoke<{ task_id: string }>("visual_generate", { project_id: "project-echo-station", request: { stylePrimary: "cinematic_anime", styleSecondary: "cinematic", consistencyLevel: "high" } });
    expect(regenerated.success).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 800));
    const afterRegeneration = await mockInvoke<ProjectDetail>("project_open", { project_id: "project-echo-station" });
    expect(afterRegeneration.data?.visual_bible?.version).toBeGreaterThan(asset.visual_bible_version);
    expect(afterRegeneration.data?.visual_bible?.character_bibles.find((item) => item.id === "character-linxia")?.reference_asset_id).toBe(asset.id);
  });

  it("lists snapshots and restores a story as a new unlocked draft", async () => {
    const lockedAttempt = await mockInvoke<unknown>("version_restore", { project_id: "project-echo-station", version_id: "version-seed-story" });
    expect(lockedAttempt.success).toBe(false);
    expect(lockedAttempt.error?.code).toBe("TASK_CONFLICT");
    const unlocked = await mockInvoke<unknown>("story_update", { project_id: "project-echo-station", story_id: "story-echo-001", patch: { is_locked: false }, summary: "解锁故事" });
    expect(unlocked.success).toBe(true);
    const listed = await mockInvoke<unknown>("version_list", { project_id: "project-echo-station", entity_type: "story" });
    const versions = projectVersionSchema.array().parse(listed.data);
    const original = versions.find((version) => version.id === "version-seed-story");
    expect(original?.change_summary).toBe("初稿故事提案");
    const restored = await mockInvoke<unknown>("version_restore", { project_id: "project-echo-station", version_id: "version-seed-story" });
    const result = versionRestoreResultSchema.parse(restored.data);
    expect(result.version).toBeGreaterThan(2);
    expect(result.entity.title).toBe("回声车站 · 初稿");
    const opened = await mockInvoke<ProjectDetail>("project_open", { project_id: "project-echo-station" });
    expect(opened.data?.story).toMatchObject({ title: "回声车站 · 初稿", status: "draft", is_locked: false, version: result.version });
    const history = await mockInvoke<unknown>("version_list", { project_id: "project-echo-station", entity_type: "story" });
    expect(projectVersionSchema.array().parse(history.data).some((version) => version.change_summary === "恢复历史版本前自动保存当前故事")).toBe(true);
  });

  it("reorders, duplicates and deletes shots while preserving continuous coverage", async () => {
    const reordered = await mockInvoke<ProjectDetail["shots"]>("shot_reorder", { project_id: "project-echo-station", shot_id: "shot-001", target_index: 1 });
    const shots = reordered.data!;
    expect(shots[0]?.id).toBe("shot-002");
    expect(shots[1]?.id).toBe("shot-001");
    expect(shots[1]).toMatchObject({ shot_code: "S002", order_index: 1 });
    const duplicated = await mockInvoke<ProjectDetail["shots"]>("shot_duplicate", { project_id: "project-echo-station", shot_id: "shot-001" });
    const copy = duplicated.data!.find((shot) => shot.shot_code === "S002-C1");
    expect(copy).toMatchObject({ is_locked: false, status: "draft" });
    expect(duplicated.data).toHaveLength(19);
    const deleted = await mockInvoke<ProjectDetail["shots"]>("shot_delete", { project_id: "project-echo-station", shot_id: copy!.id });
    expect(deleted.data).toHaveLength(18);
    for (let index = 1; index < deleted.data!.length; index += 1) expect(deleted.data![index]!.start_time).toBeCloseTo(deleted.data![index - 1]!.end_time, 3);
    const locked = await mockInvoke<unknown>("shot_duplicate", { project_id: "project-echo-station", shot_id: "shot-011" });
    expect(locked.success).toBe(false);
    expect(locked.error?.code).toBe("TASK_CONFLICT");
  });

  it("regenerates one unlocked shot in place while preserving its slot and history", async () => {
    const opened = await mockInvoke<ProjectDetail>("project_open", { project_id: "project-echo-station" });
    const parsedShots = opened.data!.shots.map((shot) => shotSchema.parse(shot));
    expect(parsedShots.every((shot) => shot.composition.length > 0)).toBe(true);
    const original = opened.data!.shots.find((shot) => !shot.is_locked && shot.id === "shot-001") ?? opened.data!.shots.find((shot) => !shot.is_locked)!;
    const queued = await mockInvoke<{ task_id: string }>("shot_regenerate", { project_id: "project-echo-station", shot_id: original.id, instruction: "低机位并加强雨水反射" });
    expect(queued.success).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 700));
    const reopened = await mockInvoke<ProjectDetail>("project_open", { project_id: "project-echo-station" });
    const regenerated = reopened.data!.shots.find((shot) => shot.id === original.id)!;
    expect(regenerated).toMatchObject({ id: original.id, storyboard_id: original.storyboard_id, start_time: original.start_time, end_time: original.end_time, status: "draft", is_locked: false });
    expect(reopened.data?.storyboard).toMatchObject({ status: "draft", is_locked: false });
    expect(reopened.data?.storyboard?.shots.find((shot) => shot.id === original.id)?.composition).toBe(regenerated.composition);
    expect(regenerated.composition).not.toBe(original.composition);
    expect(regenerated.action).toContain("低机位并加强雨水反射");
    const versions = await mockInvoke<ProjectVersion[]>("version_list", { project_id: "project-echo-station", entity_type: "shot" });
    expect(versions.data?.some((version) => version.entity_id === original.id && version.change_summary === "单镜头重生成前保存镜头")).toBe(true);
    const locked = reopened.data!.shots.find((shot) => shot.is_locked)!;
    const rejected = await mockInvoke<unknown>("shot_regenerate", { project_id: "project-echo-station", shot_id: locked.id });
    expect(rejected.success).toBe(false);
    expect(rejected.error?.code).toBe("TASK_CONFLICT");
  });

  it("passes story mode, style and ending through and rejects unsupported multi-candidate generation", async () => {
    const rejected = await mockInvoke<unknown>("story_generate", { project_id: "project-echo-station", request: { narrativeMode: "symbolic_fable", candidateCount: 2 } });
    expect(rejected.success).toBe(false);
    expect(rejected.error?.code).toBe("INVALID_REQUEST");
    const generated = await mockInvoke<unknown>("story_generate", {
      project_id: "project-echo-station",
      request: { narrativeMode: "narrative_adaptation", storyStyle: "poetic", candidateCount: 1, storyOptions: { endingType: "twist" } },
    });
    expect(generated.success).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 800));
    const opened = await mockInvoke<ProjectDetail>("project_open", { project_id: "project-echo-station" });
    expect(opened.data?.story).toMatchObject({ narrative_mode: "narrative_adaptation", narrative_style: "poetic", ending: { type: "twist" }, generation_meta: { engine: "local-procedural-v1", prompt_version: "story-v0.2" } });
  });

  it("understands lyrics and rewrites one story section while preserving references", async () => {
    const opened = await mockInvoke<ProjectDetail>("project_open", { project_id: "project-echo-station" });
    const story = opened.data!.story!;
    expect(opened.data?.analysis?.lyric_understanding).toMatchObject({ source: "local-lexical-v1", core_theme: expect.stringContaining("告别") });
    const eventIds = story.events.map((event) => event.id);
    if (story.is_locked) await mockInvoke("story_update", { project_id: "project-echo-station", story_id: story.id, patch: { is_locked: false }, summary: "局部重写前解锁" });
    const unsupported = await mockInvoke<unknown>("story_rewrite", { project_id: "project-echo-station", story_id: story.id, section: "synopsis", instruction: "", model_id: "registered-model" });
    expect(unsupported.success).toBe(false);
    expect(unsupported.error?.code).toBe("MODEL_UNAVAILABLE");
    const unsupportedInstruction = await mockInvoke<unknown>("story_rewrite", { project_id: "project-echo-station", story_id: story.id, section: "synopsis", instruction: "减少解释", model_id: null });
    expect(unsupportedInstruction.success).toBe(false);
    expect(unsupportedInstruction.error?.code).toBe("INVALID_REQUEST");
    const queued = await mockInvoke<{ task_id: string }>("story_rewrite", { project_id: "project-echo-station", story_id: story.id, section: "title", instruction: "", model_id: null });
    expect(queued.success).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 800));
    const rewritten = await mockInvoke<ProjectDetail>("project_open", { project_id: "project-echo-station" });
    expect(rewritten.data?.story).toMatchObject({ id: story.id, status: "draft", is_locked: false, generation_meta: { section: "title", engine: "local-procedural-v1" } });
    expect(rewritten.data?.story?.title).not.toBe(story.title);
    expect(rewritten.data?.story?.events.map((event) => event.id)).toEqual(eventIds);
  });

  it("preserves per-line lyric metadata through the Zod API boundary", async () => {
    const opened = await mockInvoke<ProjectDetail>("project_open", { project_id: "project-echo-station" });
    const raw = opened.data!.analysis!;
    const withMetadata = { ...raw, lyrics: raw.lyrics.map((line, index) => ({ ...line, metadata: { source: index === 0 ? "lrc_timing" : "estimated_timing", valence: -0.35 } })) };
    const parsed = analysisSchema.parse(withMetadata);
    expect(parsed.lyrics[0]?.metadata).toEqual({ source: "lrc_timing", valence: -0.35 });
  });

  it("calibrates analysis values and rejects invalid musical ranges in browser preview", async () => {
    const opened = await mockInvoke<ProjectDetail>("project_open", { project_id: "project-echo-station" });
    const analysis = opened.data!.analysis!;
    const invalid = await mockInvoke<unknown>("analysis_update", { project_id: "project-echo-station", analysis_id: analysis.id, patch: { bpm: 10 } });
    expect(invalid.success).toBe(false);
    expect(invalid.error?.code).toBe("INVALID_REQUEST");
    const lyrics = analysis.lyrics.map((line, index) => index === 0 ? { ...line, text: "校准后的首行歌词", start_time: 1 } : line);
    const updated = await mockInvoke<unknown>("analysis_update", { project_id: "project-echo-station", analysis_id: analysis.id, patch: { bpm: 96.5, key_signature: "D minor", lyrics, beats: [{ timestamp: 0.5, beat_index: 0, bar_index: 0, strength: 0.8, event_type: "downbeat" }, { timestamp: 1, beat_index: 1, bar_index: 0, strength: 0.6, event_type: "beat" }] }, reason: "预览校准" });
    expect(updated.success).toBe(true);
    const reopened = await mockInvoke<ProjectDetail>("project_open", { project_id: "project-echo-station" });
    expect(reopened.data?.analysis).toMatchObject({ bpm: 96.5, key_signature: "D minor", metadata: { manual_calibration: { reason: "预览校准" } } });
    expect(reopened.data?.analysis?.lyrics[0]).toMatchObject({ text: "校准后的首行歌词", start_time: 1 });
    expect(reopened.data?.analysis?.beats).toHaveLength(2);
    const versions = await mockInvoke<ProjectVersion[]>("version_list", { project_id: "project-echo-station", entity_type: "music_analysis" });
    const snapshot = versions.data?.find((version) => version.change_summary === "预览校准");
    expect(snapshot).toBeDefined();
    const restored = await mockInvoke<unknown>("version_restore", { project_id: "project-echo-station", version_id: snapshot!.id });
    expect(restored.success).toBe(true);
    const afterRestore = await mockInvoke<ProjectDetail>("project_open", { project_id: "project-echo-station" });
    expect(afterRestore.data?.analysis?.bpm).toBe(analysis.bpm);
    expect(afterRestore.data?.analysis?.beats).toHaveLength(analysis.beats.length);
  });

  it("saves full structured story and visual content edits in browser preview", async () => {
    const opened = await mockInvoke<ProjectDetail>("project_open", { project_id: "project-echo-station" });
    const story = opened.data!.story!;
    const characters = story.characters.map((character) => ({ ...character, arc: `${character.arc} · 编辑后`, appearance: [...character.appearance, "银色耳饰"] }));
    const events = story.events.map((event, index) => index === 0 ? { ...event, title: "编辑后的启程", emotion: "坚定" } : event);
    const storyUpdate = await mockInvoke<unknown>("story_update", { project_id: "project-echo-station", story_id: story.id, patch: { title: "完整编辑故事", theme: "主动选择", logline: "编辑后的一句话", synopsis: "编辑后的完整梗概", characters, events, conflicts: ["新冲突"], turning_points: ["新转折"], climax: { ...story.climax, title: "新高潮" }, ending: { ...story.ending, type: "hopeful", title: "新结局" } }, summary: "完整故事编辑" });
    expect(storyUpdate.success).toBe(true);
    const bible = opened.data!.visual_bible!;
    const visualUpdate = await mockInvoke<unknown>("visual_bible_update", { project_id: "project-echo-station", bible_id: bible.id, patch: { art_style: { primary: "cinematic_realism", secondary: "noir", description: "新风格" }, color_palette: [{ hex: "#112233", name: "新蓝" }, { hex: "#E7A544", name: "琥珀" }], lighting_rules: ["暖主光", "冷轮廓光"], camera_rules: ["推近"], texture_rules: ["颗粒"], character_bibles: [{ ...bible.character_bibles[0], name: "编辑后的角色", role: "主角" }], location_bibles: bible.location_bibles, prop_bibles: [{ id: "prop-new", name: "新道具", description: "可编辑", continuity: ["始终出现"] }], global_prompt: "新的全局提示词", negative_prompt: "低质量" }, summary: "完整视觉编辑" });
    expect(visualUpdate.success).toBe(true);
    const reopened = await mockInvoke<ProjectDetail>("project_open", { project_id: "project-echo-station" });
    expect(reopened.data?.story).toMatchObject({ title: "完整编辑故事", conflicts: ["新冲突"], climax: { title: "新高潮" }, ending: { type: "hopeful", title: "新结局" } });
    expect(reopened.data?.story?.characters[0]).toMatchObject({ arc: expect.stringContaining("编辑后"), appearance: expect.arrayContaining(["银色耳饰"]) });
    expect(reopened.data?.visual_bible).toMatchObject({ art_style: { primary: "cinematic_realism", secondary: "noir" }, color_palette: [{ hex: "#112233", name: "新蓝" }, { hex: "#E7A544", name: "琥珀" }], global_prompt: "新的全局提示词", prop_bibles: [{ id: "prop-new", name: "新道具" }] });
    expect(reopened.data?.visual_bible?.character_bibles[0]).toMatchObject({ name: "编辑后的角色" });
  });

  it("registers, tests, updates and removes an external text model in browser preview", async () => {
    const registered = await mockInvoke<Record<string, unknown>>("model_register", { input: { name: "预览文本模型", provider: "Preview", model_type: "text", deployment_type: "local", endpoint: "http://127.0.0.1:9000/v1", model_name: "preview-chat", credential_env: "PREVIEW_API_KEY" } });
    expect(registered.success).toBe(true);
    const id = String(registered.data?.id);
    expect(registered.data).toMatchObject({ registered: true, model_type: "text", credential_configured: true });
    const tested = await mockInvoke<{ connected: boolean }>("model_test", { model_id: id });
    expect(tested.data?.connected).toBe(true);
    const loaded = await mockInvoke<Record<string, unknown>>("model_load", { model_id: id });
    expect(loaded.data?.loaded).toBe(true);
    const unloaded = await mockInvoke<Record<string, unknown>>("model_unload", { model_id: id });
    expect(unloaded.data?.loaded).toBe(false);
    const updated = await mockInvoke<Record<string, unknown>>("model_update", { model_id: id, patch: { enabled: false, name: "停用模型" } });
    expect(updated.data).toMatchObject({ enabled: false, name: "停用模型", status: "disabled" });
    const listed = await mockInvoke<Array<Record<string, unknown>>>("model_list", {});
    expect(listed.data?.some((model) => model.id === id)).toBe(true);
    expect((await mockInvoke("model_remove", { model_id: id })).success).toBe(true);
    expect((await mockInvoke("model_get", { model_id: id })).success).toBe(false);
  });

  it("registers ModelScope text and AIGC models in browser preview", async () => {
    const registered = await mockInvoke<Record<string, unknown>>("model_register", { input: { name: "魔塔流式推理模型", provider: "ModelScope 魔塔", model_type: "text", adapter_type: "modelscope", deployment_type: "cloud", endpoint: "https://api-inference.modelscope.cn/v1", model_name: "Tencent-Hunyuan/Hy4.1-flash", credential_env: "MODELSCOPE_API_KEY" } });
    expect(registered.success).toBe(true);
    expect(registered.data).toMatchObject({ adapter_type: "modelscope", registered: true, credential_env: "MODELSCOPE_API_KEY", capabilities: { transport: "openai_compatible_sse", reasoning_content_handling: "ignored", description: expect.stringContaining("魔塔 API-Inference") } });
    expect(String(registered.data?.id)).toMatch(/^modelscope-/);
    const image = await mockInvoke<Record<string, unknown>>("model_register", { input: { name: "魔塔文生图", provider: "ModelScope 魔塔", model_type: "image", adapter_type: "modelscope", deployment_type: "cloud", endpoint: "https://api-inference.modelscope.cn", model_name: "Qwen/Qwen-Image", credential_env: "MODELSCOPE_API_KEY" } });
    expect(image.data).toMatchObject({ generation_mode: null, capabilities: { supported_tasks: ["text_to_image"], supports_negative_prompt: true, supports_seed: true, async_task_type: "image_generation" } });
    const video = await mockInvoke<Record<string, unknown>>("model_register", { input: { name: "魔塔图生视频", provider: "ModelScope 魔塔", model_type: "video", adapter_type: "modelscope", generation_mode: "image_to_video", deployment_type: "cloud", endpoint: "https://api-inference.modelscope.cn", model_name: "video-model", credential_env: "MODELSCOPE_API_KEY" } });
    expect(video.data).toMatchObject({ generation_mode: "image_to_video", capabilities: { supported_tasks: ["image_to_video"], supports_reference_images: true, async_task_type: "video_generation" } });
    const invalid = await mockInvoke("model_register", { input: { name: "缺少模式", provider: "ModelScope 魔塔", model_type: "video", adapter_type: "modelscope", endpoint: "https://api-inference.modelscope.cn", model_name: "x" } });
    expect(invalid).toMatchObject({ success: false, error: { code: "INVALID_REQUEST" } });
  });

  it("registers Nunchux Optimized image and LTX video models without pretending browser preview can call them", async () => {
    const image = await mockInvoke<Record<string, unknown>>("model_register", { input: { name: "Nunchux 文生图", provider: "Nunchux AI", model_type: "image", adapter_type: "nunchux", deployment_type: "cloud", endpoint: "https://api.nunchux.com", model_name: "nunchux-qwen-image-2.1", credential_env: "NUNCHUX_API_KEY" } });
    expect(image.success).toBe(true);
    expect(String(image.data?.id)).toMatch(/^nunchux-/);
    expect(image.data).toMatchObject({ adapter_type: "nunchux", generation_mode: null, credential_env: "NUNCHUX_API_KEY", capabilities: { supported_tasks: ["text_to_image"], supports_negative_prompt: true, supports_seed: true, transport: "nunchux_optimized_sync" } });
    const tested = await mockInvoke<Record<string, unknown>>("model_test", { model_id: String(image.data?.id) });
    expect(tested.data).toMatchObject({ connected: true, visible_models: 0, account: { plan_level: "preview", credits_remaining: 0 } });

    const video = await mockInvoke<Record<string, unknown>>("model_register", { input: { name: "Nunchux LTX 图生视频", provider: "Nunchux AI", model_type: "video", adapter_type: "nunchux", generation_mode: "image_to_video", deployment_type: "cloud", endpoint: "https://api.nunchux.com", model_name: "nunchux-ltx-2.5-video", credential_env: "NUNCHUX_API_KEY" } });
    expect(video.success).toBe(true);
    expect(video.data).toMatchObject({ generation_mode: "image_to_video", capabilities: { supported_tasks: ["image_to_video"], supported_resolutions: ["1280x720", "1920x1080"], supported_frame_rates: [24], max_duration: 15, supports_negative_prompt: false, supports_reference_images: true, transport: "nunchux_optimized_sync" } });

    const missingMode = await mockInvoke("model_register", { input: { name: "缺少模式", provider: "Nunchux AI", model_type: "video", adapter_type: "nunchux", endpoint: "https://api.nunchux.com", model_name: "nunchux-ltx-2.5-video", credential_env: "NUNCHUX_API_KEY" } });
    expect(missingMode).toMatchObject({ success: false, error: { code: "INVALID_REQUEST" } });
    const publicUrlOnly = await mockInvoke("model_register", { input: { name: "本地关键帧不支持", provider: "Nunchux AI", model_type: "video", adapter_type: "nunchux", generation_mode: "image_to_video", endpoint: "https://api.nunchux.com", model_name: "nunchux-cosmos-3-super-i2v", credential_env: "NUNCHUX_API_KEY" } });
    expect(publicUrlOnly).toMatchObject({ success: false, error: { code: "INVALID_REQUEST" } });
    const missingCredential = await mockInvoke("model_register", { input: { name: "缺少凭证变量", provider: "Nunchux AI", model_type: "image", adapter_type: "nunchux", endpoint: "https://api.nunchux.com", model_name: "nunchux-flux.2-klein-4b" } });
    expect(missingCredential).toMatchObject({ success: false, error: { code: "INVALID_REQUEST" } });

    await mockInvoke("model_load", { model_id: String(image.data?.id) });
    const opened = await mockInvoke<ProjectDetail>("project_open", { project_id: "project-echo-station" });
    const shot = opened.data!.shots.find((item) => !item.is_locked)!;
    const externalCall = await mockInvoke<unknown>("shot_image_generate", { project_id: "project-echo-station", shot_id: shot.id, model_id: String(image.data?.id), prompt: "浏览器不得伪造远端生成", width: 1024, height: 1024 });
    expect(externalCall).toMatchObject({ success: false, error: { code: "MODEL_UNAVAILABLE" } });
  });

  it("routes browser preview requests by tier and cost without silently downgrading", async () => {
    const registered = await mockInvoke<Record<string, unknown>>("model_register", { input: { name: "预览标准图像模型", provider: "Preview", model_type: "image", adapter_type: "comfyui", deployment_type: "local", endpoint: "http://127.0.0.1:8188", model_name: "preview.safetensors", quality_tier: "standard", estimated_cost_usd: 0.6, expected_latency_seconds: 5, min_vram_gb: 2, license_name: "Preview License" } });
    expect(registered.data).toMatchObject({ quality_tier: "standard", estimated_cost_usd: 0.6, min_vram_gb: 2, license_name: "Preview License" });
    const modelId = String(registered.data?.id);
    await mockInvoke("model_load", { model_id: modelId });
    const updated = await mockInvoke<Record<string, unknown>>("model_update", { model_id: modelId, patch: { estimated_cost_usd: 0.4, expected_latency_seconds: 3, min_vram_gb: 1 } });
    expect(updated.data).toMatchObject({ estimated_cost_usd: 0.4, expected_latency_seconds: 3, min_vram_gb: 1, loaded: true });
    const opened = await mockInvoke<ProjectDetail>("project_open", { project_id: "project-echo-station" });
    const shot = opened.data!.shots.find((item) => !item.is_locked)!;

    const overBudget = await mockInvoke<unknown>("shot_image_generate", { project_id: "project-echo-station", shot_id: shot.id, quality_tier: "standard", max_cost_usd: 0.3 });
    expect(overBudget.success).toBe(false);
    expect(overBudget.error?.code).toBe("MODEL_BUDGET_EXCEEDED");

    const external = await mockInvoke<unknown>("shot_image_generate", { project_id: "project-echo-station", shot_id: shot.id, quality_tier: "standard", max_cost_usd: 1 });
    expect(external.success).toBe(false);
    expect(external.error?.code).toBe("MODEL_UNAVAILABLE");

    const draft = await mockInvoke<{ task_id: string }>("shot_image_generate", { project_id: "project-echo-station", shot_id: shot.id, quality_tier: "draft", max_cost_usd: 0, prompt: "草稿档路由" });
    expect(draft.success).toBe(true);
    expect(draft.data?.task_id).toBeTruthy();

    const invalidBudget = await mockInvoke<unknown>("shot_video_generate", { project_id: "project-echo-station", shot_id: shot.id, quality_tier: "draft", max_cost_usd: -1 });
    expect(invalidBudget.success).toBe(false);
    expect(invalidBudget.error?.code).toBe("INVALID_REQUEST");
    await mockInvoke("model_unload", { model_id: modelId });
    const unsupportedNegative = await mockInvoke<unknown>("shot_image_generate", { project_id: "project-echo-station", shot_id: shot.id, quality_tier: "draft", negative_prompt: "必须被工作流消费的反向约束" });
    expect(unsupportedNegative.success).toBe(false);
    expect(unsupportedNegative.error?.code).toBe("MODEL_UNAVAILABLE");
    const unsupportedSeed = await mockInvoke<unknown>("shot_video_generate", { project_id: "project-echo-station", shot_id: shot.id, quality_tier: "draft", seed: 7 });
    expect(unsupportedSeed.success).toBe(false);
    expect(unsupportedSeed.error?.code).toBe("MODEL_UNAVAILABLE");
    const unknownCost = await mockInvoke<Record<string, unknown>>("model_register", { input: { name: "未填写估价的模型", provider: "Preview", model_type: "image", adapter_type: "comfyui", endpoint: "http://127.0.0.1:8188", model_name: "unknown-cost.safetensors" } });
    expect(unknownCost.data?.estimated_cost_usd).toBeNull();
    await mockInvoke("model_load", { model_id: String(unknownCost.data?.id) });
    const unknownBudget = await mockInvoke<unknown>("shot_image_generate", { project_id: "project-echo-station", shot_id: shot.id, quality_tier: "standard", max_cost_usd: 0 });
    expect(unknownBudget.success).toBe(false);
    expect(unknownBudget.error?.code).toBe("MODEL_BUDGET_EXCEEDED");
    await mockInvoke("model_remove", { model_id: String(unknownCost.data?.id) });
    await mockInvoke("model_remove", { model_id: modelId });
  });

  it("registers traceable ComfyUI workflows and reviews generated images without losing history", async () => {
    const invalidVideo = await mockInvoke("model_register", { input: { name: "无工作流视频", provider: "ComfyUI", model_type: "video", adapter_type: "comfyui", endpoint: "http://127.0.0.1:8188", model_name: "video" } });
    expect(invalidVideo.success).toBe(false);
    expect(invalidVideo.error?.code).toBe("INVALID_REQUEST");
    const workflow = { "1": { class_type: "FakeImage", inputs: { text: "{{prompt}}", negative: "{{negative_prompt}}", seed: "{{seed}}" } } };
    const registered = await mockInvoke<Record<string, unknown>>("model_register", { input: { name: "预览 ComfyUI", provider: "ComfyUI", model_type: "image", adapter_type: "comfyui", endpoint: "http://127.0.0.1:8188", model_name: "preview-workflow", workflow_json: workflow } });
    expect(registered.success).toBe(true);
    expect(registered.data).toMatchObject({ adapter_type: "comfyui", model_type: "image", loaded: false, capabilities: { supported_tasks: ["text_to_image"], supports_negative_prompt: true, supports_seed: true } });
    const comfyId = String(registered.data?.id);
    const defaultImage = await mockInvoke<Record<string, unknown>>("model_register", { input: { name: "默认 ComfyUI 图像", provider: "ComfyUI", model_type: "image", adapter_type: "comfyui", endpoint: "http://127.0.0.1:8188", model_name: "default-checkpoint" } });
    expect(defaultImage.data).toMatchObject({ capabilities: { supported_tasks: ["text_to_image"], supports_negative_prompt: true, supports_seed: true } });
    const sourceVideo = { "1": { class_type: "FakeVideo", inputs: { source: "{{source_image}}" } } };
    const sourceVideoModel = await mockInvoke<Record<string, unknown>>("model_register", { input: { name: "源图视频", provider: "ComfyUI", model_type: "video", adapter_type: "comfyui", endpoint: "http://127.0.0.1:8188", model_name: "source-video", workflow_json: sourceVideo } });
    expect(sourceVideoModel.data).toMatchObject({ capabilities: { supported_tasks: ["image_to_video"], supports_reference_images: true } });
    const textVideoModel = await mockInvoke<Record<string, unknown>>("model_register", { input: { name: "文生视频", provider: "ComfyUI", model_type: "video", adapter_type: "comfyui", endpoint: "http://127.0.0.1:8188", model_name: "text-video", workflow_json: { "1": { class_type: "FakeVideo", inputs: { prompt: "{{prompt}}" } } } } });
    expect(textVideoModel.data).toMatchObject({ capabilities: { supported_tasks: ["text_to_video"], supports_reference_images: false } });
    const badPlaceholder = await mockInvoke("model_register", { input: { name: "坏占位符", provider: "ComfyUI", model_type: "image", adapter_type: "comfyui", endpoint: "http://127.0.0.1:8188", model_name: "bad", workflow_json: { "1": { class_type: "Bad", inputs: { text: "{{PROMPT}}" } } } } });
    expect(badPlaceholder.success).toBe(false);
    expect((await mockInvoke<Record<string, unknown>>("model_load", { model_id: String(defaultImage.data?.id) })).data?.loaded).toBe(true);
    await mockInvoke("model_update", { model_id: String(defaultImage.data?.id), patch: { endpoint: "http://127.0.0.1:8189" } });
    expect((await mockInvoke<Record<string, unknown>>("model_get", { model_id: String(defaultImage.data?.id) })).data?.loaded).toBe(false);
    await mockInvoke<Record<string, unknown>>("model_load", { model_id: String(defaultImage.data?.id) });
    expect((await mockInvoke<Record<string, unknown>>("model_update", { model_id: String(defaultImage.data?.id), patch: { enabled: false } })).data?.loaded).toBe(false);
    expect((await mockInvoke<Record<string, unknown>>("model_update", { model_id: String(defaultImage.data?.id), patch: { enabled: true } })).data?.loaded).toBe(false);
    const opened = await mockInvoke<ProjectDetail>("project_open", { project_id: "project-echo-station" });
    const shot = opened.data!.shots.find((item) => !item.is_locked)!;
    const unavailable = await mockInvoke<unknown>("shot_image_generate", { project_id: "project-echo-station", shot_id: shot.id, model_id: comfyId, prompt: "外部模型" });
    expect(unavailable.success).toBe(false);
    expect(unavailable.error?.code).toBe("MODEL_UNAVAILABLE");

    const first = await mockInvoke<{ task_id: string }>("shot_image_generate", { project_id: "project-echo-station", shot_id: shot.id, prompt: "审核候选一", negative_prompt: "", width: 1024, height: 576, seed: 7 });
    expect(first.success).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 800));
    const afterFirst = await mockInvoke<ProjectDetail>("project_open", { project_id: "project-echo-station" });
    const firstAsset = afterFirst.data!.assets.find((asset) => asset.metadata?.prompt === "审核候选一")!;
    expect(firstAsset).toMatchObject({ review_status: "pending", is_primary: true, metadata: { provider: "local-procedural", model_id: "local-procedural-v1", negative_prompt: "", seed: 7 } });
    const approved = await mockInvoke<ProjectDetail["assets"][number]>("generation_asset_review", { project_id: "project-echo-station", asset_id: firstAsset.id, decision: "approve", comment: "人物与光线一致" });
    expect(approved.data).toMatchObject({ review_status: "approve", review_comment: "人物与光线一致", is_primary: true });

    const second = await mockInvoke<{ task_id: string }>("shot_image_generate", { project_id: "project-echo-station", shot_id: shot.id, prompt: "审核候选二" });
    expect(second.success).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 800));
    const afterSecond = await mockInvoke<ProjectDetail>("project_open", { project_id: "project-echo-station" });
    const secondAsset = afterSecond.data!.assets.find((asset) => asset.metadata?.prompt === "审核候选二")!;
    const rejected = await mockInvoke<ProjectDetail["assets"][number]>("generation_asset_review", { project_id: "project-echo-station", asset_id: secondAsset.id, decision: "reject", comment: "构图不连续" });
    expect(rejected.data).toMatchObject({ review_status: "reject", is_primary: false });
    const afterReview = await mockInvoke<ProjectDetail>("project_open", { project_id: "project-echo-station" });
    expect(afterReview.data!.assets.find((asset) => asset.id === firstAsset.id)?.is_primary).toBe(true);
    expect(afterReview.data!.assets.find((asset) => asset.id === secondAsset.id)).toMatchObject({ review_status: "reject", is_primary: false });
  });

  it("rejects unsupported browser video modes without pretending a real model ran", async () => {
    const opened = await mockInvoke<ProjectDetail>("project_open", { project_id: "project-echo-station" });
    const shot = opened.data!.shots.find((item) => !item.is_locked && opened.data!.assets.some((asset) => asset.asset_type === "image" && asset.metadata?.shot_id === item.id && asset.review_status !== "reject"))!;
    const response = await mockInvoke<unknown>("shot_video_generate", { project_id: "project-echo-station", shot_id: shot.id, generation_mode: "text_to_video", prompt: "不应伪造" });
    expect(response.success).toBe(false);
    expect(response.error?.code).toBe("MODEL_UNAVAILABLE");
  });

  it("retries a cancelled browser image task with its original parameters and creates a new asset", async () => {
    const opened = await mockInvoke<ProjectDetail>("project_open", { project_id: "project-echo-station" });
    const shot = opened.data!.shots.find((item) => !item.is_locked)!;
    const queued = await mockInvoke<{ task_id: string }>("shot_image_generate", { project_id: "project-echo-station", shot_id: shot.id, prompt: "重试生成的候选", width: 1024, height: 768, seed: 88 });
    expect((await mockInvoke("task_cancel", { project_id: "project-echo-station", task_id: queued.data!.task_id })).success).toBe(true);
    const retried = await mockInvoke<{ task_id: string }>("task_retry", { project_id: "project-echo-station", task_id: queued.data!.task_id });
    expect(retried.success).toBe(true);
    expect(retried.data?.task_id).not.toBe(queued.data?.task_id);
    await new Promise((resolve) => setTimeout(resolve, 800));
    const task = await mockInvoke<Task>("task_get", { project_id: "project-echo-station", task_id: retried.data!.task_id });
    expect(task.data).toMatchObject({ status: "completed", retry_count: 1, parent_task_id: queued.data?.task_id, prompt: "重试生成的候选" });
    const reopened = await mockInvoke<ProjectDetail>("project_open", { project_id: "project-echo-station" });
    expect(reopened.data!.assets.some((asset) => asset.metadata?.prompt === "重试生成的候选" && asset.metadata?.seed === 88 && asset.is_primary)).toBe(true);
  });

  it("suggests beat-aware transitions, saves the chosen transition and reports it to the render task", async () => {
    const built = await mockInvoke<Timeline>("timeline_auto_build", { project_id: "project-echo-station" });
    expect(built.success).toBe(true);
    const timeline = timelineSchema.parse(built.data);
    expect(timeline.tracks.find((track) => track.track_type === "video")?.clips.every((clip) => clip.transition.type === "cut")).toBe(true);
    const response = await mockInvoke<unknown>("timeline_suggest", { project_id: "project-echo-station" });
    expect(response.success).toBe(true);
    const suggestions = timelineSuggestionResultSchema.parse(response.data);
    expect(suggestions).toMatchObject({ timeline_id: timeline.id, timeline_version: timeline.version, generator: "local-edit-planner-v1", bpm: 92 });
    const suggested = suggestions.suggestions.find((item) => !item.locked);
    expect(suggested).toBeDefined();
    expect(["dissolve", "fade"]).toContain(suggested!.transition.type);
    expect(suggested!.transition.duration).toBeGreaterThanOrEqual(0.2);
    const malformed = structuredClone(timeline);
    malformed.tracks[0]!.clips[0]!.transition = { type: "dissolve", duration: 0.4 };
    Reflect.set(malformed.tracks[0]!.clips[0]!.transition, "duration", "0.4");
    const malformedSaved = await mockInvoke<unknown>("timeline_save", { project_id: "project-echo-station", timeline: malformed });
    expect(malformedSaved.success).toBe(false);
    expect(malformedSaved.error?.code).toBe("INVALID_REQUEST");
    const missingMedia = structuredClone(timeline);
    missingMedia.tracks[0]!.clips[0]!.kind = "image";
    missingMedia.tracks[0]!.clips[0]!.relative_path = null;
    const missingMediaSaved = await mockInvoke<unknown>("timeline_save", { project_id: "project-echo-station", timeline: missingMedia });
    expect(missingMediaSaved.success).toBe(false);
    expect(missingMediaSaved.error?.message).toContain("缺少素材路径");
    const edited = structuredClone(timeline);
    const clip = edited.tracks.find((track) => track.track_type === "video")!.clips.find((item) => item.id === suggested!.clip_id)!;
    clip.transition = { ...suggested!.transition };
    const invalidDraft = await mockInvoke<unknown>("timeline_suggest", { project_id: "project-echo-station", timeline: "invalid" });
    expect(invalidDraft.success).toBe(false);
    expect(invalidDraft.error?.code).toBe("INVALID_REQUEST");
    const draftResponse = await mockInvoke<unknown>("timeline_suggest", { project_id: "project-echo-station", timeline: edited });
    const draftSuggestions = timelineSuggestionResultSchema.parse(draftResponse.data);
    expect(draftSuggestions.timeline_version).toBe(timeline.version);
    expect(draftSuggestions.suggestions.some((item) => item.clip_id === suggested!.clip_id && item.transition.type === suggested!.transition.type)).toBe(false);
    const saved = await mockInvoke<Timeline>("timeline_save", { project_id: "project-echo-station", timeline: edited });
    expect(saved.success).toBe(true);
    expect(timelineSchema.parse(saved.data).tracks[0]!.clips.find((item) => item.id === suggested!.clip_id)?.transition).toEqual(suggested!.transition);
    const reopened = await mockInvoke<ProjectDetail>("project_open", { project_id: "project-echo-station" });
    expect(reopened.data!.timeline!.tracks[0]!.clips.find((item) => item.id === suggested!.clip_id)?.transition).toEqual(suggested!.transition);
    const exported = await mockInvoke<{ task_id: string }>("export_create", { project_id: "project-echo-station", options: {} });
    expect(exported.success).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 1_350));
    const task = await mockInvoke<Task>("task_get", { project_id: "project-echo-station", task_id: exported.data!.task_id });
    expect(task.data).toMatchObject({ status: "completed", result: { transition_count: 1 } });
  });
});
