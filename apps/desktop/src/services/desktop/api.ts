import {
  analysisSchema,
  type Asset,
  assetSchema,
  impactRegenerateResultSchema,
  impactReportSchema,
  projectDetailSchema,
  projectSchema,
  referenceAssetImportSchema,
  shotSchema,
  taskSchema,
  taskLogSchema,
  timelineSchema,
  timelineSuggestionResultSchema,
  versionRestoreResultSchema,
  projectVersionSchema,
  type MusicAnalysis,
  type ImpactRegenerateResult,
  type ImpactRegenerateTarget,
  type ImpactReport,
  type ImpactSourceType,
  type Project,
  type ReferenceAssetImport,
  type ProjectDetail,
  type Shot,
  type Story,
  type Task,
  type TaskLog,
  type Timeline,
  type TimelineSuggestionResult,
  type VersionEntityType,
  type VersionRestoreResult,
  type ProjectVersion,
  type VisualBible,
} from "@melodystory/shared-types";
import { z } from "zod";

import { desktopInvoke } from "./client";

const projectListSchema = z.array(projectSchema);
const taskListSchema = z.array(taskSchema);
const taskLogListSchema = z.array(taskLogSchema);
const versionListSchema = z.array(projectVersionSchema);
const shotListSchema = z.array(shotSchema);
const assetListSchema = z.array(assetSchema);

export interface ProjectCreateInput {
  name: string;
  description?: string;
  projectPath?: string;
  settings: { aspectRatio: "16:9" | "9:16" | "1:1" | "custom"; width: number; height: number; fps: number; visualStyle?: string };
}

export const api = {
  projects: {
    async list(): Promise<Project[]> { return projectListSchema.parse(await desktopInvoke("project_list")); },
    async open(projectId: string): Promise<ProjectDetail> { return projectDetailSchema.parse(await desktopInvoke("project_open", { project_id: projectId })); },
    async create(input: ProjectCreateInput): Promise<Project> { return projectSchema.parse(await desktopInvoke("project_create", { input })); },
    async update(projectId: string, input: { name?: string; description?: string; currentStage?: string; status?: string; settings?: Record<string, unknown> }): Promise<Project> { return projectSchema.parse(await desktopInvoke("project_update", { project_id: projectId, input })); },
    async remove(projectId: string): Promise<void> { await desktopInvoke("project_delete", { project_id: projectId }); },
    async backup(projectId: string): Promise<{ backup_path: string }> { return desktopInvoke("project_backup", { project_id: projectId }); },
    async restore(backupPath: string): Promise<{ project_id: string }> { return desktopInvoke("project_restore", { backup_path: backupPath }); },
  },
  music: {
    async importAudio(projectId: string, sourcePath: string) { return desktopInvoke<{ id: string; relative_path: string; original_name: string }>("audio_import", { project_id: projectId, source_path: sourcePath }); },
    async importLyrics(projectId: string, input: { sourcePath?: string; content?: string }) { return desktopInvoke<{ text: string; relative_path: string; line_count: number }>("lyrics_import", { project_id: projectId, source_path: input.sourcePath ?? null, content: input.content ?? null }); },
    async getLyrics(projectId: string) { return desktopInvoke<{ text: string; exists: boolean }>("lyrics_get", { project_id: projectId }); },
    async analyze(projectId: string): Promise<{ task_id: string; status: string }> { return desktopInvoke("analysis_start", { project_id: projectId }); },
    async updateAnalysis(projectId: string, analysisId: string, patch: Partial<Pick<MusicAnalysis, "bpm" | "key_signature" | "sections" | "lyrics" | "beats">>, reason = "手动校准分析结果"): Promise<MusicAnalysis> { return analysisSchema.parse(await desktopInvoke("analysis_update", { project_id: projectId, analysis_id: analysisId, patch, reason })); },
  },
  story: {
    async generate(projectId: string, request: { narrativeMode: string; storyStyle?: string; candidateCount?: number; storyOptions?: { endingType?: string; characterCount?: "auto" | number; allowDialogue?: boolean }; modelId?: string }): Promise<{ task_id: string; status: string }> { return desktopInvoke("story_generate", { project_id: projectId, request: { ...request, modelId: request.modelId ?? null } }); },
    async rewrite(projectId: string, storyId: string, section: "title" | "theme" | "logline" | "synopsis" | "characters" | "events" | "conflicts" | "turning_points" | "climax" | "ending" | "music_mapping", instruction = "", modelId?: string): Promise<{ task_id: string; status: string }> { return desktopInvoke("story_rewrite", { project_id: projectId, story_id: storyId, section, instruction, model_id: modelId ?? null }); },
    async update(projectId: string, storyId: string, patch: Record<string, unknown>, summary?: string): Promise<Story> { return desktopInvoke("story_update", { project_id: projectId, story_id: storyId, patch, summary: summary ?? null }); },
    async approve(projectId: string, storyId: string, comment = ""): Promise<Story> { return desktopInvoke("story_approve", { project_id: projectId, story_id: storyId, comment }); },
  },
  visual: {
    async generate(projectId: string, request: { stylePrimary?: string; styleSecondary?: string; consistencyLevel?: string }): Promise<{ task_id: string; status: string }> { return desktopInvoke("visual_generate", { project_id: projectId, request }); },
    async update(projectId: string, bibleId: string, patch: Record<string, unknown>, summary?: string): Promise<VisualBible> { return desktopInvoke("visual_bible_update", { project_id: projectId, bible_id: bibleId, patch, summary: summary ?? null }); },
    async approve(projectId: string, bibleId: string, comment = ""): Promise<VisualBible> { return desktopInvoke("visual_bible_approve", { project_id: projectId, bible_id: bibleId, comment }); },
    async importReference(projectId: string, entityType: "character" | "location", entityId: string, sourcePath: string): Promise<ReferenceAssetImport> { return referenceAssetImportSchema.parse(await desktopInvoke("reference_asset_import", { project_id: projectId, entity_type: entityType, entity_id: entityId, source_path: sourcePath })); },
  },
  storyboard: {
    async generate(projectId: string, request: { targetShotCount?: number; shotDensity?: string; musicDriven?: boolean }): Promise<{ task_id: string; status: string }> { return desktopInvoke("storyboard_generate", { project_id: projectId, request }); },
    async approve(projectId: string, storyboardId: string, comment = ""): Promise<void> { await desktopInvoke("storyboard_approve", { project_id: projectId, storyboard_id: storyboardId, comment }); },
  },
  shots: {
    async update(projectId: string, shotId: string, patch: Partial<Pick<Shot, "title" | "description" | "action" | "emotion" | "composition" | "visual_description" | "image_prompt" | "video_prompt" | "shot_type" | "shot_size" | "camera_angle" | "camera_motion" | "generation_strategy" | "continuity_constraints" | "characters" | "locations" | "story_event_id" | "music_section_id" | "start_time" | "end_time" | "is_locked">>, summary?: string): Promise<Shot> { return desktopInvoke("shot_update", { project_id: projectId, shot_id: shotId, patch, summary: summary ?? null }); },
    async regenerate(projectId: string, shotId: string, instruction = ""): Promise<{ task_id: string; status: string }> { return desktopInvoke("shot_regenerate", { project_id: projectId, shot_id: shotId, instruction }); },
    async reorder(projectId: string, shotId: string, targetIndex: number): Promise<Shot[]> { return shotListSchema.parse(await desktopInvoke("shot_reorder", { project_id: projectId, shot_id: shotId, target_index: targetIndex })); },
    async duplicate(projectId: string, shotId: string): Promise<Shot[]> { return shotListSchema.parse(await desktopInvoke("shot_duplicate", { project_id: projectId, shot_id: shotId })); },
    async remove(projectId: string, shotId: string): Promise<Shot[]> { return shotListSchema.parse(await desktopInvoke("shot_delete", { project_id: projectId, shot_id: shotId })); },
    async generateImage(projectId: string, shotId: string, options: { prompt?: string; negativePrompt?: string; width?: number; height?: number; seed?: number; modelId?: string } = {}) { return desktopInvoke<{ task_id: string; status: string }>("shot_image_generate", { project_id: projectId, shot_id: shotId, prompt: options.prompt ?? null, negative_prompt: options.negativePrompt ?? null, width: options.width ?? null, height: options.height ?? null, seed: options.seed ?? null, model_id: options.modelId ?? null }); },
    async generateVideo(projectId: string, shotId: string, options: { prompt?: string; negativePrompt?: string; generationMode?: "image_to_video" | "text_to_video"; duration?: number; fps?: number; width?: number; height?: number; seed?: number; modelId?: string } = {}) { return desktopInvoke<{ task_id: string; status: string }>("shot_video_generate", { project_id: projectId, shot_id: shotId, prompt: options.prompt ?? null, negative_prompt: options.negativePrompt ?? null, generation_mode: options.generationMode ?? null, duration: options.duration ?? null, fps: options.fps ?? null, width: options.width ?? null, height: options.height ?? null, seed: options.seed ?? null, model_id: options.modelId ?? null }); },
    async reviewAsset(projectId: string, assetId: string, decision: "approve" | "reject", comment = ""): Promise<Asset> { return assetSchema.parse(await desktopInvoke("generation_asset_review", { project_id: projectId, asset_id: assetId, decision, comment })); },
  },
  timeline: {
    async build(projectId: string): Promise<Timeline> { return timelineSchema.parse(await desktopInvoke("timeline_auto_build", { project_id: projectId })); },
    async get(projectId: string): Promise<Timeline> { return timelineSchema.parse(await desktopInvoke("timeline_get", { project_id: projectId })); },
    async suggest(projectId: string, timeline?: Timeline): Promise<TimelineSuggestionResult> { return timelineSuggestionResultSchema.parse(await desktopInvoke("timeline_suggest", { project_id: projectId, timeline: timeline ?? null })); },
    async save(projectId: string, timeline: Timeline): Promise<Timeline> { return timelineSchema.parse(await desktopInvoke("timeline_save", { project_id: projectId, timeline })); },
  },
  impact: {
    async analyze(projectId: string, sourceType: ImpactSourceType, sourceId?: string): Promise<ImpactReport> {
      return impactReportSchema.parse(await desktopInvoke("impact_analyze", { project_id: projectId, source_type: sourceType, source_id: sourceId ?? null }));
    },
    async regenerate(projectId: string, sourceType: ImpactSourceType, sourceId: string | undefined, shotIds: string[], target: ImpactRegenerateTarget, options: { width?: number; height?: number; seed?: number } = {}): Promise<ImpactRegenerateResult> {
      return impactRegenerateResultSchema.parse(await desktopInvoke("impact_regenerate", { project_id: projectId, source_type: sourceType, source_id: sourceId ?? null, shot_ids: shotIds, target, width: options.width ?? null, height: options.height ?? null, seed: options.seed ?? null }));
    },
  },
  versions: {
    async list(projectId: string, entityType?: VersionEntityType): Promise<ProjectVersion[]> { return versionListSchema.parse(await desktopInvoke("version_list", { project_id: projectId, entity_type: entityType ?? null })); },
    async restore(projectId: string, versionId: string): Promise<VersionRestoreResult> { return versionRestoreResultSchema.parse(await desktopInvoke("version_restore", { project_id: projectId, version_id: versionId })); },
  },
  export: {
    async create(projectId: string, options: { width?: number; height?: number; fps?: number; outputName?: string } = {}) { return desktopInvoke<{ task_id: string; status: string }>("export_create", { project_id: projectId, options: { width: options.width ?? null, height: options.height ?? null, fps: options.fps ?? null, outputName: options.outputName ?? null } }); },
  },
  tasks: {
    async list(projectId?: string): Promise<Task[]> { return taskListSchema.parse(await desktopInvoke("task_list", { project_id: projectId ?? null, status: null, task_type: null })); },
    async get(projectId: string, taskId: string): Promise<Task> { return taskSchema.parse(await desktopInvoke("task_get", { project_id: projectId, task_id: taskId })); },
    async logs(projectId: string, taskId: string): Promise<TaskLog[]> { return taskLogListSchema.parse(await desktopInvoke("task_logs", { project_id: projectId, task_id: taskId })); },
    async cancel(projectId: string, taskId: string): Promise<Task> { return taskSchema.parse(await desktopInvoke("task_cancel", { project_id: projectId, task_id: taskId })); },
    async retry(projectId: string, taskId: string): Promise<{ task_id: string; status: string }> { return desktopInvoke("task_retry", { project_id: projectId, task_id: taskId }); },
  },
  system: {
    async status() { return desktopInvoke<{ status: string; health?: { version: string }; managed?: boolean; message?: string }>("service_status"); },
    async models() { return desktopInvoke<Array<Record<string, unknown>>>("model_list"); },
    async modelGet(modelId: string) { return desktopInvoke<Record<string, unknown>>("model_get", { model_id: modelId }); },
    async modelRegister(input: Record<string, unknown>) { return desktopInvoke<Record<string, unknown>>("model_register", { input }); },
    async modelUpdate(modelId: string, patch: Record<string, unknown>) { return desktopInvoke<Record<string, unknown>>("model_update", { model_id: modelId, patch }); },
    async modelRemove(modelId: string) { return desktopInvoke<{ removed: string }>("model_remove", { model_id: modelId }); },
    async modelTest(modelId: string) { return desktopInvoke<{ model_id: string; connected: boolean; visible_models: number; system?: Record<string, unknown> }>("model_test", { model_id: modelId }); },
    async modelCapabilities(modelId: string) { return desktopInvoke<Record<string, unknown>>("model_capabilities", { model_id: modelId }); },
    async modelLoad(modelId: string) { return desktopInvoke<Record<string, unknown>>("model_load", { model_id: modelId }); },
    async modelUnload(modelId: string) { return desktopInvoke<Record<string, unknown>>("model_unload", { model_id: modelId }); },
    async modelStatus(modelId: string) { return desktopInvoke<{ model_id: string; status: string; loaded: boolean }>("model_status", { model_id: modelId }); },
    async resources() { return desktopInvoke<{ cpu: { logical_cores: number; architecture: string }; memory: { total: number; available: number }; gpu: Array<{ name: string; vram_total: number; vram_free: number; utilization: number }>; ffmpeg: boolean }>("system_resources"); },
  },
  assets: assetListSchema,
};

export type AnalysisResult = MusicAnalysis;
