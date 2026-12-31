import { describe, expect, it } from "vitest";

import { projectVersionSchema, referenceAssetImportSchema, taskLogSchema, versionRestoreResultSchema, type ProjectDetail } from "@melodystory/shared-types";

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
    expect(opened.data?.story).toMatchObject({ narrative_mode: "narrative_adaptation", narrative_style: "poetic", ending: { type: "twist" } });
  });

  it("calibrates analysis values and rejects invalid musical ranges in browser preview", async () => {
    const opened = await mockInvoke<ProjectDetail>("project_open", { project_id: "project-echo-station" });
    const analysis = opened.data!.analysis!;
    const invalid = await mockInvoke<unknown>("analysis_update", { project_id: "project-echo-station", analysis_id: analysis.id, patch: { bpm: 10 } });
    expect(invalid.success).toBe(false);
    expect(invalid.error?.code).toBe("INVALID_REQUEST");
    const lyrics = analysis.lyrics.map((line, index) => index === 0 ? { ...line, text: "校准后的首行歌词", start_time: 1 } : line);
    const updated = await mockInvoke<unknown>("analysis_update", { project_id: "project-echo-station", analysis_id: analysis.id, patch: { bpm: 96.5, key_signature: "D minor", lyrics }, reason: "预览校准" });
    expect(updated.success).toBe(true);
    const reopened = await mockInvoke<ProjectDetail>("project_open", { project_id: "project-echo-station" });
    expect(reopened.data?.analysis).toMatchObject({ bpm: 96.5, key_signature: "D minor", metadata: { manual_calibration: { reason: "预览校准" } } });
    expect(reopened.data?.analysis?.lyrics[0]).toMatchObject({ text: "校准后的首行歌词", start_time: 1 });
  });
});
