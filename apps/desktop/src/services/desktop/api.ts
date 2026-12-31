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
  storySchema,
  taskSchema,
  taskLogSchema,
  taskStatusSchema,
  timelineSchema,
  timelineSuggestionResultSchema,
  visualBibleSchema,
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

import { chooseNativeFile, desktopInvoke, isDesktopRuntime, resolveAssetUrl } from "./client";

const projectListSchema = z.array(projectSchema);
const taskListSchema = z.array(taskSchema);
const taskLogListSchema = z.array(taskLogSchema);
const versionListSchema = z.array(projectVersionSchema);
const shotListSchema = z.array(shotSchema);
const assetListSchema = z.array(assetSchema);
const acceptedTaskSchema = z.object({ task_id: z.string(), status: taskStatusSchema }).passthrough();
const projectBackupSchema = z.object({ backup_path: z.string(), file_size: z.number().optional() }).passthrough();
const projectRestoreSchema = z.object({ project_id: z.string(), restored_to: z.string().optional() }).passthrough();
const lyricsImportSchema = z.object({ text: z.string(), relative_path: z.string(), line_count: z.number() }).passthrough();
const lyricsSchema = z.object({ text: z.string(), exists: z.boolean() }).passthrough();
const registryIssueSchema = z.object({ project_id: z.string(), path: z.string(), message: z.string() }).passthrough();
const modelSchema = z.object({
  id: z.string(),
  name: z.string(),
  provider: z.string(),
  model_type: z.string(),
}).passthrough();
const modelListSchema = z.array(modelSchema);
const modelStatusSchema = z.object({ model_id: z.string(), status: z.string(), loaded: z.boolean() }).passthrough();
const modelTestSchema = z.object({
  model_id: z.string(),
  connected: z.boolean(),
  visible_models: z.number(),
  system: z.record(z.string(), z.unknown()).optional(),
}).passthrough();
const serviceStatusSchema = z.object({
  status: z.string(),
  health: z.object({ version: z.string() }).passthrough().optional(),
  managed: z.boolean().optional(),
  message: z.string().optional(),
}).passthrough();
const resourcesSchema = z.object({
  cpu: z.object({ logical_cores: z.number(), architecture: z.string() }).passthrough(),
  memory: z.object({ total: z.number(), available: z.number() }).passthrough(),
  gpu: z.array(z.object({
    name: z.string(), vram_total: z.number(), vram_free: z.number(), utilization: z.number(),
  }).passthrough()),
  ffmpeg: z.boolean(),
}).passthrough();

export interface ProjectCreateInput {
  name: string;
  description?: string;
  projectPath?: string;
  settings: { aspectRatio: "16:9" | "9:16" | "1:1" | "custom"; width: number; height: number; fps: number; visualStyle?: string };
}

export type QualityTier = "draft" | "standard" | "cinematic";

export const api = {
  desktop: {
    isAvailable: () => isDesktopRuntime,
    chooseFile: chooseNativeFile,
    resolveAssetUrl,
  },
  projects: {
    async list(): Promise<Project[]> { return projectListSchema.parse(await desktopInvoke("project_list")); },
    async registryIssues() { return z.array(registryIssueSchema).parse(await desktopInvoke("project_registry_issues")); },
    async open(projectId: string): Promise<ProjectDetail> { return projectDetailSchema.parse(await desktopInvoke("project_open", { project_id: projectId })); },
    async create(input: ProjectCreateInput): Promise<Project> { return projectSchema.parse(await desktopInvoke("project_create", { input })); },
    async update(projectId: string, input: { name?: string; description?: string; currentStage?: string; status?: string; settings?: Record<string, unknown> }): Promise<Project> { return projectSchema.parse(await desktopInvoke("project_update", { project_id: projectId, input })); },
    async remove(projectId: string): Promise<void> { await desktopInvoke("project_delete", { project_id: projectId }); },
    async backup(projectId: string): Promise<{ backup_path: string; file_size?: number }> { return projectBackupSchema.parse(await desktopInvoke("project_backup", { project_id: projectId })); },
    async restore(backupPath: string): Promise<{ project_id: string; restored_to?: string }> { return projectRestoreSchema.parse(await desktopInvoke("project_restore", { backup_path: backupPath })); },
  },
  music: {
    async importAudio(projectId: string, sourcePath: string): Promise<Asset> { return assetSchema.parse(await desktopInvoke("audio_import", { project_id: projectId, source_path: sourcePath })); },
    async importLyrics(projectId: string, input: { sourcePath?: string; content?: string }) { return lyricsImportSchema.parse(await desktopInvoke("lyrics_import", { project_id: projectId, source_path: input.sourcePath ?? null, content: input.content ?? null })); },
    async getLyrics(projectId: string) { return lyricsSchema.parse(await desktopInvoke("lyrics_get", { project_id: projectId })); },
    async analyze(projectId: string): Promise<{ task_id: string; status: string }> { return acceptedTaskSchema.parse(await desktopInvoke("analysis_start", { project_id: projectId })); },
    async updateAnalysis(projectId: string, analysisId: string, patch: Partial<Pick<MusicAnalysis, "bpm" | "key_signature" | "sections" | "lyrics" | "beats">>, reason = "手动校准分析结果"): Promise<MusicAnalysis> { return analysisSchema.parse(await desktopInvoke("analysis_update", { project_id: projectId, analysis_id: analysisId, patch, reason })); },
  },
  story: {
    async generate(projectId: string, request: { narrativeMode: string; storyStyle?: string; candidateCount?: number; storyOptions?: { endingType?: string; characterCount?: "auto" | number; allowDialogue?: boolean }; modelId?: string; qualityTier?: QualityTier; maxCostUsd?: number }): Promise<{ task_id: string; status: string }> { return acceptedTaskSchema.parse(await desktopInvoke("story_generate", { project_id: projectId, request: { ...request, modelId: request.modelId ?? null } })); },
    async rewrite(projectId: string, storyId: string, section: "title" | "theme" | "logline" | "synopsis" | "characters" | "events" | "conflicts" | "turning_points" | "climax" | "ending" | "music_mapping", instruction = "", modelId?: string): Promise<{ task_id: string; status: string }> { return acceptedTaskSchema.parse(await desktopInvoke("story_rewrite", { project_id: projectId, story_id: storyId, section, instruction, model_id: modelId ?? null })); },
    async update(projectId: string, storyId: string, patch: Record<string, unknown>, summary?: string): Promise<Story> { return storySchema.parse(await desktopInvoke("story_update", { project_id: projectId, story_id: storyId, patch, summary: summary ?? null })); },
    async approve(projectId: string, storyId: string, comment = ""): Promise<Story> { return storySchema.parse(await desktopInvoke("story_approve", { project_id: projectId, story_id: storyId, comment })); },
  },
  visual: {
    async generate(projectId: string, request: { stylePrimary?: string; styleSecondary?: string; consistencyLevel?: string }): Promise<{ task_id: string; status: string }> { return acceptedTaskSchema.parse(await desktopInvoke("visual_generate", { project_id: projectId, request })); },
    async update(projectId: string, bibleId: string, patch: Record<string, unknown>, summary?: string): Promise<VisualBible> { return visualBibleSchema.parse(await desktopInvoke("visual_bible_update", { project_id: projectId, bible_id: bibleId, patch, summary: summary ?? null })); },
    async approve(projectId: string, bibleId: string, comment = ""): Promise<VisualBible> { return visualBibleSchema.parse(await desktopInvoke("visual_bible_approve", { project_id: projectId, bible_id: bibleId, comment })); },
    async importReference(projectId: string, entityType: "character" | "location", entityId: string, sourcePath: string): Promise<ReferenceAssetImport> { return referenceAssetImportSchema.parse(await desktopInvoke("reference_asset_import", { project_id: projectId, entity_type: entityType, entity_id: entityId, source_path: sourcePath })); },
  },
  storyboard: {
    async generate(projectId: string, request: { targetShotCount?: number; shotDensity?: string; musicDriven?: boolean }): Promise<{ task_id: string; status: string }> { return acceptedTaskSchema.parse(await desktopInvoke("storyboard_generate", { project_id: projectId, request })); },
    async approve(projectId: string, storyboardId: string, comment = ""): Promise<void> { await desktopInvoke("storyboard_approve", { project_id: projectId, storyboard_id: storyboardId, comment }); },
  },
  shots: {
    async update(projectId: string, shotId: string, patch: Partial<Pick<Shot, "title" | "description" | "action" | "emotion" | "composition" | "visual_description" | "image_prompt" | "video_prompt" | "shot_type" | "shot_size" | "camera_angle" | "camera_motion" | "generation_strategy" | "continuity_constraints" | "characters" | "locations" | "story_event_id" | "music_section_id" | "start_time" | "end_time" | "is_locked">>, summary?: string): Promise<Shot> { return shotSchema.parse(await desktopInvoke("shot_update", { project_id: projectId, shot_id: shotId, patch, summary: summary ?? null })); },
    async regenerate(projectId: string, shotId: string, instruction = ""): Promise<{ task_id: string; status: string }> { return acceptedTaskSchema.parse(await desktopInvoke("shot_regenerate", { project_id: projectId, shot_id: shotId, instruction })); },
    async reorder(projectId: string, shotId: string, targetIndex: number): Promise<Shot[]> { return shotListSchema.parse(await desktopInvoke("shot_reorder", { project_id: projectId, shot_id: shotId, target_index: targetIndex })); },
    async duplicate(projectId: string, shotId: string): Promise<Shot[]> { return shotListSchema.parse(await desktopInvoke("shot_duplicate", { project_id: projectId, shot_id: shotId })); },
    async remove(projectId: string, shotId: string): Promise<Shot[]> { return shotListSchema.parse(await desktopInvoke("shot_delete", { project_id: projectId, shot_id: shotId })); },
    async generateImage(projectId: string, shotId: string, options: { prompt?: string; negativePrompt?: string; width?: number; height?: number; seed?: number; modelId?: string; qualityTier?: QualityTier; maxCostUsd?: number } = {}) { return acceptedTaskSchema.parse(await desktopInvoke("shot_image_generate", { project_id: projectId, shot_id: shotId, prompt: options.prompt ?? null, negative_prompt: options.negativePrompt ?? null, width: options.width ?? null, height: options.height ?? null, seed: options.seed ?? null, model_id: options.modelId ?? null, quality_tier: options.qualityTier ?? null, max_cost_usd: options.maxCostUsd ?? null })); },
    async generateVideo(projectId: string, shotId: string, options: { prompt?: string; negativePrompt?: string; generationMode?: "image_to_video" | "text_to_video"; duration?: number; fps?: number; width?: number; height?: number; seed?: number; modelId?: string; qualityTier?: QualityTier; maxCostUsd?: number } = {}) { return acceptedTaskSchema.parse(await desktopInvoke("shot_video_generate", { project_id: projectId, shot_id: shotId, prompt: options.prompt ?? null, negative_prompt: options.negativePrompt ?? null, generation_mode: options.generationMode ?? null, duration: options.duration ?? null, fps: options.fps ?? null, width: options.width ?? null, height: options.height ?? null, seed: options.seed ?? null, model_id: options.modelId ?? null, quality_tier: options.qualityTier ?? null, max_cost_usd: options.maxCostUsd ?? null })); },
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
    async create(projectId: string, options: { width?: number; height?: number; fps?: number; outputName?: string } = {}) { return acceptedTaskSchema.parse(await desktopInvoke("export_create", { project_id: projectId, options: { width: options.width ?? null, height: options.height ?? null, fps: options.fps ?? null, outputName: options.outputName ?? null } })); },
  },
  tasks: {
    async list(projectId?: string): Promise<Task[]> { return taskListSchema.parse(await desktopInvoke("task_list", { project_id: projectId ?? null, status: null, task_type: null })); },
    async get(projectId: string, taskId: string): Promise<Task> { return taskSchema.parse(await desktopInvoke("task_get", { project_id: projectId, task_id: taskId })); },
    async logs(projectId: string, taskId: string): Promise<TaskLog[]> { return taskLogListSchema.parse(await desktopInvoke("task_logs", { project_id: projectId, task_id: taskId })); },
    async cancel(projectId: string, taskId: string): Promise<Task> { return taskSchema.parse(await desktopInvoke("task_cancel", { project_id: projectId, task_id: taskId })); },
    async retry(projectId: string, taskId: string): Promise<{ task_id: string; status: string }> { return acceptedTaskSchema.parse(await desktopInvoke("task_retry", { project_id: projectId, task_id: taskId })); },
  },
  system: {
    async status() { return serviceStatusSchema.parse(await desktopInvoke("service_status")); },
    async models() { return modelListSchema.parse(await desktopInvoke("model_list")); },
    async modelGet(modelId: string) { return modelSchema.parse(await desktopInvoke("model_get", { model_id: modelId })); },
    async modelRegister(input: Record<string, unknown>) { return modelSchema.parse(await desktopInvoke("model_register", { input })); },
    async modelUpdate(modelId: string, patch: Record<string, unknown>) { return modelSchema.parse(await desktopInvoke("model_update", { model_id: modelId, patch })); },
    async modelRemove(modelId: string) { return desktopInvoke<{ removed: string }>("model_remove", { model_id: modelId }); },
    async modelTest(modelId: string) { return modelTestSchema.parse(await desktopInvoke("model_test", { model_id: modelId })); },
    async modelCapabilities(modelId: string) { return z.record(z.string(), z.unknown()).parse(await desktopInvoke("model_capabilities", { model_id: modelId })); },
    async modelLoad(modelId: string) { return modelSchema.parse(await desktopInvoke("model_load", { model_id: modelId })); },
    async modelUnload(modelId: string) { return modelSchema.parse(await desktopInvoke("model_unload", { model_id: modelId })); },
    async modelStatus(modelId: string) { return modelStatusSchema.parse(await desktopInvoke("model_status", { model_id: modelId })); },
    async resources() { return resourcesSchema.parse(await desktopInvoke("system_resources")); },
  },
  assets: assetListSchema,
};

export type AnalysisResult = MusicAnalysis;
