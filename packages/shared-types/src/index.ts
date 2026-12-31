import { z } from "zod";

export const projectSettingsSchema = z.object({
  aspectRatio: z.string().default("16:9"),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  fps: z.number().int().positive(),
  visualStyle: z.string().nullable().optional(),
});

export const projectSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  status: z.string(),
  current_stage: z.string(),
  settings: projectSettingsSchema,
  schema_version: z.number(),
  created_at: z.string(),
  updated_at: z.string(),
});

export const taskStatusSchema = z.enum(["created", "queued", "running", "completed", "failed", "cancelled"]);
export const taskSchema = z.object({
  id: z.string(),
  project_id: z.string(),
  parent_task_id: z.string().nullable().optional(),
  shot_id: z.string().nullable().optional(),
  task_type: z.string(),
  provider: z.string(),
  model_id: z.string(),
  prompt: z.string(),
  status: taskStatusSchema,
  progress: z.number(),
  retry_count: z.number(),
  error: z.object({ code: z.string().optional(), message: z.string() }).passthrough().nullable().optional(),
  created_at: z.string(),
  started_at: z.string().nullable().optional(),
  finished_at: z.string().nullable().optional(),
  result: z.unknown().optional(),
}).passthrough();
export const taskLogSchema = z.object({
  id: z.string(),
  task_id: z.string(),
  level: z.enum(["debug", "info", "warning", "error"]).catch("info"),
  message: z.string(),
  metadata: z.record(z.string(), z.unknown()).default({}),
  created_at: z.string(),
});

export const beatSchema = z.object({ timestamp: z.number(), beat_index: z.number(), bar_index: z.number(), strength: z.number(), event_type: z.string() });
export const sectionSchema = z.object({ id: z.string(), section_type: z.string(), label: z.string().default(""), start_time: z.number(), end_time: z.number(), confidence: z.number(), order_index: z.number(), energy: z.number() });
export const lyricSchema = z.object({ id: z.string(), line_index: z.number(), text: z.string(), start_time: z.number().nullable().optional(), end_time: z.number().nullable().optional(), section_id: z.string().nullable().optional(), emotion: z.string().default("neutral"), metadata: z.record(z.string(), z.unknown()).default({}) });
export const emotionPointSchema = z.object({ timestamp: z.number(), valence: z.number(), arousal: z.number(), intensity: z.number(), emotion_label: z.string(), source: z.string() });
export const lyricUnderstandingSchema = z.object({
  core_theme: z.string(),
  narrative_perspective: z.string(),
  main_characters: z.array(z.string()),
  relationships: z.array(z.string()),
  time_and_space: z.array(z.string()),
  emotional_shift: z.string(),
  key_imagery: z.array(z.string()),
  metaphors: z.array(z.string()),
  story_conflict: z.string(),
  ending_tendency: z.string(),
  evidence: z.array(z.string()).default([]),
  confidence: z.number(),
  source: z.string(),
});
export const analysisSchema = z.object({ id: z.string(), audio_asset_id: z.string(), duration: z.number(), bpm: z.number(), key_signature: z.string(), time_signature: z.string(), confidence: z.number(), beats: z.array(beatSchema), sections: z.array(sectionSchema), lyrics: z.array(lyricSchema), emotion_curve: z.array(emotionPointSchema), lyric_understanding: lyricUnderstandingSchema.nullable().default(null), metadata: z.record(z.string(), z.unknown()).default({}) });

export const characterSchema = z.object({ id: z.string(), name: z.string(), role: z.string(), description: z.string(), appearance: z.array(z.string()), personality: z.array(z.string()), costume: z.array(z.string()), arc: z.string() });
export const storyEventSchema = z.object({ id: z.string(), title: z.string(), description: z.string(), event_type: z.string(), start_time: z.number(), end_time: z.number(), order_index: z.number(), music_section_id: z.string().nullable().optional(), emotion: z.string().default("") });
export const musicMappingSchema = z.object({ section_id: z.string(), story_event_id: z.string(), intensity: z.number(), visual_idea: z.string() });
export const storySchema = z.object({ id: z.string(), analysis_id: z.string(), version: z.number(), title: z.string(), theme: z.string(), logline: z.string(), synopsis: z.string(), narrative_mode: z.string(), narrative_style: z.string(), characters: z.array(characterSchema), events: z.array(storyEventSchema), conflicts: z.array(z.string()), turning_points: z.array(z.string()), climax: z.record(z.string(), z.unknown()), ending: z.record(z.string(), z.unknown()), music_mapping: z.array(musicMappingSchema), generation_meta: z.record(z.string(), z.unknown()).default({}), status: z.string(), is_locked: z.boolean() });

export const colorSwatchSchema = z.object({ hex: z.string(), name: z.string() });
export const characterBibleSchema = z.object({
  id: z.string(),
  name: z.string(),
  role: z.string().default(""),
  description: z.string().default(""),
  appearance: z.array(z.string()).default([]),
  personality: z.array(z.string()).default([]),
  costume: z.array(z.string()).default([]),
  age_appearance: z.string().default(""),
  hairstyle: z.array(z.string()).default([]),
  body_features: z.array(z.string()).default([]),
  emotional_expression: z.string().default(""),
  locked_traits: z.array(z.string()).default([]),
  prompt: z.string().default(""),
  negative_prompt: z.string().default(""),
  reference_asset_id: z.string().nullable().optional(),
}).passthrough();
export const locationBibleSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().default(""),
  motifs: z.array(z.string()).default([]),
  lighting: z.string().default(""),
  base_prompt: z.string().default(""),
  negative_prompt: z.string().default(""),
  reference_asset_id: z.string().nullable().optional(),
}).passthrough();
export const propBibleSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().default(""),
  continuity: z.array(z.string()).default([]),
  prompt: z.string().default(""),
  negative_prompt: z.string().default(""),
}).passthrough();
export const visualBibleSchema = z.object({ id: z.string(), story_id: z.string(), version: z.number(), art_style: z.object({ primary: z.string(), secondary: z.string(), description: z.string() }), color_palette: z.array(colorSwatchSchema), lighting_rules: z.array(z.string()), camera_rules: z.array(z.string()), texture_rules: z.array(z.string()), character_bibles: z.array(characterBibleSchema), location_bibles: z.array(locationBibleSchema), prop_bibles: z.array(propBibleSchema), global_prompt: z.string(), negative_prompt: z.string().default(""), consistency_level: z.string(), status: z.string(), is_locked: z.boolean() });

export const shotSchema = z.object({ id: z.string(), storyboard_id: z.string(), shot_code: z.string(), title: z.string(), description: z.string(), story_event_id: z.string(), music_section_id: z.string().nullable().optional(), start_time: z.number(), end_time: z.number(), shot_type: z.string(), shot_size: z.string(), camera_angle: z.string(), camera_motion: z.string(), characters: z.array(z.string()), locations: z.array(z.string()), action: z.string(), emotion: z.string(), composition: z.string().default(""), visual_description: z.string(), image_prompt: z.string(), video_prompt: z.string(), generation_strategy: z.string(), continuity_constraints: z.array(z.string()).default([]), order_index: z.number(), status: z.string(), is_locked: z.boolean() });
export const storyboardSchema = z.object({ id: z.string(), story_id: z.string(), visual_bible_id: z.string(), version: z.number(), title: z.string(), shots: z.array(shotSchema), status: z.string(), is_locked: z.boolean(), settings: z.record(z.string(), z.unknown()).default({}) });

export const assetReviewStatusSchema = z.enum(["pending", "approve", "reject"]);
export const assetSchema = z.object({ id: z.string(), asset_type: z.string(), relative_path: z.string(), mime_type: z.string(), file_size: z.number(), checksum: z.string().optional(), width: z.number().nullable().optional(), height: z.number().nullable().optional(), duration: z.number().nullable().optional(), metadata: z.record(z.string(), z.unknown()).optional(), created_at: z.string().optional(), review_status: assetReviewStatusSchema.optional(), review_comment: z.string().optional(), is_primary: z.boolean().optional() }).passthrough();
export const referenceAssetImportSchema = assetSchema.extend({ visual_bible_version: z.number().int().positive() });

export const clipTransitionTypeSchema = z.enum(["cut", "soft_cut", "dissolve", "fade", "wipe_left", "slide_left"]);
export const clipTransitionSchema = z.object({ type: clipTransitionTypeSchema.default("cut"), duration: z.number().min(0).max(2).default(0) }).passthrough();
export const timelineClipSchema = z.object({ id: z.string(), track_id: z.string(), asset_id: z.string().nullable().optional(), shot_id: z.string().nullable().optional(), kind: z.string().optional(), relative_path: z.string().nullable().optional(), text: z.string().default(""), start_time: z.number(), end_time: z.number(), source_start: z.number().nonnegative().optional(), source_end: z.number().nonnegative().optional(), transition: clipTransitionSchema.default({ type: "cut", duration: 0 }), effects: z.record(z.string(), z.unknown()).default({}), enabled: z.boolean().default(true), locked: z.boolean().default(false) }).passthrough();
export const timelineTrackSchema = z.object({ id: z.string(), name: z.string(), track_type: z.string(), muted: z.boolean().default(false), locked: z.boolean().default(false), clips: z.array(timelineClipSchema) });
export const timelineSchema = z.object({ id: z.string(), project_id: z.string(), version: z.number(), name: z.string(), duration: z.number(), fps: z.number(), width: z.number(), height: z.number(), status: z.string(), tracks: z.array(timelineTrackSchema) });
export const timelineSuggestionSchema = z.object({
  id: z.string(),
  kind: z.literal("transition"),
  clip_id: z.string(),
  track_id: z.string(),
  title: z.string(),
  reason: z.string(),
  beat_time: z.number().nullable(),
  transition: clipTransitionSchema,
  locked: z.boolean().default(false),
});
export const timelineSuggestionResultSchema = z.object({
  timeline_id: z.string(),
  timeline_version: z.number(),
  generator: z.string(),
  bpm: z.number().nullable(),
  summary: z.object({ total: z.number().int().nonnegative(), applicable: z.number().int().nonnegative(), locked: z.number().int().nonnegative() }),
  suggestions: z.array(timelineSuggestionSchema),
});

export const impactSourceTypeSchema = z.enum(["analysis", "story", "character", "location", "story_event", "visual_bible", "storyboard", "shot", "timeline"]);
export const impactNodeTypeSchema = z.enum(["analysis", "story", "character", "character_bible", "location", "location_bible", "story_event", "visual_bible", "storyboard", "shot", "asset", "timeline", "render"]);
export const impactNodeSchema = z.object({
  id: z.string(),
  node_type: impactNodeTypeSchema,
  label: z.string(),
  reason: z.string(),
  depth: z.number().int().positive(),
  locked: z.boolean(),
  shot_id: z.string().nullable().default(null),
  asset_type: z.string().nullable().default(null),
});
export const impactReportSchema = z.object({
  protocol_version: z.literal("v1"),
  source: z.object({ type: impactSourceTypeSchema, id: z.string(), label: z.string(), locked: z.boolean() }),
  summary: z.object({ total: z.number().int().nonnegative(), shots: z.number().int().nonnegative(), assets: z.number().int().nonnegative(), locked: z.number().int().nonnegative(), timeline_affected: z.boolean() }),
  affected: z.array(impactNodeSchema),
  selectable_shot_ids: z.array(z.string()),
});
export const impactRegenerateTargetSchema = z.enum(["keyframe", "video"]);
export const impactRegenerateResultSchema = z.object({
  target: impactRegenerateTargetSchema,
  tasks: z.array(z.object({ shot_id: z.string(), task_id: z.string(), status: taskStatusSchema })),
  skipped: z.array(z.object({ shot_id: z.string(), reason: z.string() })),
});

export const versionEntityTypeSchema = z.enum(["story", "visual_bible", "music_analysis", "shot", "timeline"]);
export const projectVersionSchema = z.object({
  id: z.string(),
  entity_type: versionEntityTypeSchema,
  entity_id: z.string(),
  version: z.number().int().positive(),
  change_summary: z.string(),
  snapshot: z.record(z.string(), z.unknown()),
  created_at: z.string(),
});
export const versionRestoreResultSchema = z.object({
  entity_type: versionEntityTypeSchema,
  entity_id: z.string(),
  version: z.number().int().positive(),
  restored_from: z.string(),
  entity: z.record(z.string(), z.unknown()),
});

export const projectDetailSchema = z.object({ project: projectSchema, analysis: analysisSchema.nullable().default(null), story: storySchema.nullable().default(null), visual_bible: visualBibleSchema.nullable().default(null), storyboard: storyboardSchema.nullable().default(null), shots: z.array(shotSchema).default([]), timeline: timelineSchema.nullable().default(null), assets: z.array(assetSchema).default([]), tasks: z.array(taskSchema).default([]), lyrics_text: z.string().nullable().optional() });

export type Project = z.infer<typeof projectSchema>;
export type ProjectDetail = z.infer<typeof projectDetailSchema>;
export type MusicAnalysis = z.infer<typeof analysisSchema>;
export type LyricUnderstanding = z.infer<typeof lyricUnderstandingSchema>;
export type Story = z.infer<typeof storySchema>;
export type VisualBible = z.infer<typeof visualBibleSchema>;
export type CharacterBible = z.infer<typeof characterBibleSchema>;
export type LocationBible = z.infer<typeof locationBibleSchema>;
export type PropBible = z.infer<typeof propBibleSchema>;
export type Shot = z.infer<typeof shotSchema>;
export type Storyboard = z.infer<typeof storyboardSchema>;
export type Asset = z.infer<typeof assetSchema>;
export type AssetReviewStatus = z.infer<typeof assetReviewStatusSchema>;
export type ReferenceAssetImport = z.infer<typeof referenceAssetImportSchema>;
export type Timeline = z.infer<typeof timelineSchema>;
export type TimelineTrack = z.infer<typeof timelineTrackSchema>;
export type TimelineClip = z.infer<typeof timelineClipSchema>;
export type ClipTransition = z.infer<typeof clipTransitionSchema>;
export type ClipTransitionType = z.infer<typeof clipTransitionTypeSchema>;
export type TimelineSuggestion = z.infer<typeof timelineSuggestionSchema>;
export type TimelineSuggestionResult = z.infer<typeof timelineSuggestionResultSchema>;
export type Task = z.infer<typeof taskSchema>;
export type TaskLog = z.infer<typeof taskLogSchema>;
export type ImpactSourceType = z.infer<typeof impactSourceTypeSchema>;
export type ImpactNodeType = z.infer<typeof impactNodeTypeSchema>;
export type ImpactNode = z.infer<typeof impactNodeSchema>;
export type ImpactReport = z.infer<typeof impactReportSchema>;
export type ImpactRegenerateTarget = z.infer<typeof impactRegenerateTargetSchema>;
export type ImpactRegenerateResult = z.infer<typeof impactRegenerateResultSchema>;
export type VersionEntityType = z.infer<typeof versionEntityTypeSchema>;
export type ProjectVersion = z.infer<typeof projectVersionSchema>;
export type VersionRestoreResult = z.infer<typeof versionRestoreResultSchema>;

export type WorkspaceSection = "overview" | "music" | "story" | "visual" | "storyboard" | "generation" | "edit" | "models" | "settings";
export interface ApiEnvelope<T> { success: boolean; request_id: string; data: T | null; error: { code: string; message: string; details?: Record<string, unknown> } | null }
