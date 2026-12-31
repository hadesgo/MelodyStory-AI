from __future__ import annotations

import json
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


QualityTier = Literal["draft", "standard", "cinematic"]


class AnalyzeOptions(StrictModel):
    detect_structure: bool = True
    detect_beats: bool = True
    detect_emotion: bool = True
    analyze_lyrics: bool = True


class AnalyzeRequest(StrictModel):
    project_id: str | None = None
    audio_asset_id: str
    audio_path: str
    lyrics_text: str | None = None
    options: AnalyzeOptions = Field(default_factory=AnalyzeOptions)


class ProbeAudioRequest(StrictModel):
    audio_path: str = Field(min_length=1, max_length=32768)


class BeatEvent(StrictModel):
    timestamp: float
    beat_index: int
    bar_index: int
    strength: float = Field(ge=0, le=1)
    event_type: str = "beat"


class SongSection(StrictModel):
    id: str
    section_type: str
    start_time: float = Field(ge=0)
    end_time: float = Field(gt=0)
    confidence: float = Field(ge=0, le=1)
    order_index: int
    energy: float = Field(default=0, ge=0, le=1)
    label: str = ""


class LyricLine(StrictModel):
    id: str
    line_index: int
    text: str
    start_time: float | None = Field(default=None, ge=0)
    end_time: float | None = Field(default=None, ge=0)
    section_id: str | None = None
    emotion: str = "neutral"
    metadata: dict[str, Any] = Field(default_factory=dict)

    @model_validator(mode="after")
    def times_are_ordered(self):
        if self.start_time is not None and self.end_time is not None and self.end_time <= self.start_time:
            raise ValueError("歌词结束时间必须晚于开始时间")
        return self


class EmotionPoint(StrictModel):
    timestamp: float
    valence: float = Field(ge=-1, le=1)
    arousal: float = Field(ge=0, le=1)
    intensity: float = Field(ge=0, le=1)
    emotion_label: str
    source: str = "signal"


class LyricUnderstanding(StrictModel):
    core_theme: str
    narrative_perspective: str
    main_characters: list[str]
    relationships: list[str]
    time_and_space: list[str]
    emotional_shift: str
    key_imagery: list[str]
    metaphors: list[str]
    story_conflict: str
    ending_tendency: str
    evidence: list[str] = Field(default_factory=list)
    confidence: float = Field(ge=0, le=1)
    source: str = "local-lexical-v1"


class MusicAnalysis(StrictModel):
    id: str
    audio_asset_id: str
    duration: float
    bpm: float
    key_signature: str = "unknown"
    time_signature: str = "4/4"
    beats: list[BeatEvent]
    sections: list[SongSection]
    lyrics: list[LyricLine]
    emotion_curve: list[EmotionPoint]
    lyric_understanding: LyricUnderstanding | None = None
    confidence: float = Field(ge=0, le=1)
    metadata: dict[str, Any] = Field(default_factory=dict)


class AnalysisPatch(StrictModel):
    bpm: float | None = Field(default=None, gt=0, le=300)
    key_signature: str | None = None
    sections: list[SongSection] | None = None
    beats: list[BeatEvent] | None = None
    lyrics: list[LyricLine] | None = None
    reason: str | None = None


class StoryOptions(StrictModel):
    ending_type: str = "flexible"
    character_count: Literal["auto"] | int = "auto"
    allow_dialogue: bool = False


class StoryGenerateRequest(StrictModel):
    analysis_id: str | None = None
    analysis: MusicAnalysis | None = None
    narrative_mode: Literal["imagery_expansion", "narrative_adaptation", "symbolic_fable"] = "imagery_expansion"
    story_style: str = "cinematic"
    story_options: StoryOptions = Field(default_factory=StoryOptions)
    candidate_count: int = Field(default=1, ge=1, le=4)
    model_id: str | None = None
    quality_tier: QualityTier | None = None
    max_cost_usd: float | None = Field(default=None, ge=0, le=1000)

    @model_validator(mode="after")
    def needs_analysis(self):
        if not self.analysis_id and not self.analysis:
            raise ValueError("analysis_id 或 analysis 必须提供一个")
        return self


class Character(StrictModel):
    id: str
    name: str
    role: str
    description: str
    appearance: list[str]
    personality: list[str]
    costume: list[str]
    arc: str


class StoryEvent(StrictModel):
    id: str
    title: str
    description: str
    event_type: str
    start_time: float
    end_time: float
    order_index: int
    music_section_id: str | None = None
    emotion: str = ""


class MusicMapping(StrictModel):
    section_id: str
    story_event_id: str
    intensity: float = Field(ge=0, le=1)
    visual_idea: str


class Story(StrictModel):
    id: str
    analysis_id: str
    version: int = 1
    title: str
    theme: str
    logline: str
    synopsis: str
    narrative_mode: str
    narrative_style: str
    characters: list[Character]
    events: list[StoryEvent]
    conflicts: list[str]
    turning_points: list[str]
    climax: dict[str, Any]
    ending: dict[str, Any]
    music_mapping: list[MusicMapping]
    generation_meta: dict[str, Any] = Field(default_factory=dict)
    status: str = "draft"
    is_locked: bool = False


class StoryPatch(StrictModel):
    title: str | None = None
    theme: str | None = None
    logline: str | None = None
    synopsis: str | None = None
    characters: list[Character] | None = None
    events: list[StoryEvent] | None = None
    conflicts: list[str] | None = None
    turning_points: list[str] | None = None
    climax: dict[str, Any] | None = None
    ending: dict[str, Any] | None = None
    status: str | None = None
    is_locked: bool | None = None
    change_summary: str = "手动修改"


StoryRewriteSection = Literal[
    "title",
    "theme",
    "logline",
    "synopsis",
    "characters",
    "events",
    "conflicts",
    "turning_points",
    "climax",
    "ending",
    "music_mapping",
]


class StoryRewriteRequest(StrictModel):
    story: Story
    analysis: MusicAnalysis | None = None
    section: StoryRewriteSection
    instruction: str = Field(default="", max_length=500)
    model_id: str | None = None


class StoryCharacterPlan(StrictModel):
    name: str = Field(min_length=1, max_length=40)
    role: str = Field(min_length=1, max_length=40)
    description: str = Field(min_length=1, max_length=1000)
    appearance: list[str] = Field(min_length=1, max_length=8)
    personality: list[str] = Field(min_length=1, max_length=8)
    costume: list[str] = Field(min_length=1, max_length=8)
    arc: str = Field(min_length=1, max_length=500)


class StoryEventPlan(StrictModel):
    title: str = Field(min_length=1, max_length=80)
    description: str = Field(min_length=1, max_length=1500)
    emotion: str = Field(min_length=1, max_length=80)


class StoryPlan(StrictModel):
    """Model-facing story shape; IDs and music timing are assigned by the service."""

    title: str = Field(min_length=1, max_length=80)
    theme: str = Field(min_length=1, max_length=500)
    logline: str = Field(min_length=1, max_length=500)
    synopsis: str = Field(min_length=1, max_length=5000)
    characters: list[StoryCharacterPlan] = Field(min_length=1, max_length=4)
    events: list[StoryEventPlan] = Field(min_length=1, max_length=24)
    conflicts: list[str] = Field(min_length=1, max_length=6)
    turning_points: list[str] = Field(min_length=1, max_length=8)
    climax_index: int = Field(ge=0)
    climax_title: str = Field(min_length=1, max_length=120)
    climax_description: str = Field(min_length=1, max_length=1500)
    ending_title: str = Field(min_length=1, max_length=120)
    ending_description: str = Field(min_length=1, max_length=1500)


class ArtStyle(StrictModel):
    primary: str = "cinematic_anime"
    secondary: str = "cinematic"
    description: str = ""


class ColorSwatch(StrictModel):
    hex: str = Field(pattern=r"^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$")
    name: str = Field(min_length=1, max_length=40)


class CharacterBible(StrictModel):
    """Structured visual anchors for one story character."""

    id: str = Field(min_length=1)
    name: str = Field(min_length=1, max_length=80)
    role: str = ""
    description: str = ""
    appearance: list[str] = Field(default_factory=list)
    personality: list[str] = Field(default_factory=list)
    costume: list[str] = Field(default_factory=list)
    age_appearance: str = ""
    hairstyle: list[str] = Field(default_factory=list)
    body_features: list[str] = Field(default_factory=list)
    emotional_expression: str = ""
    locked_traits: list[str] = Field(default_factory=lambda: ["face", "hairstyle", "costume_color"])
    prompt: str = ""
    negative_prompt: str = ""
    reference_asset_id: str | None = None


class LocationBible(StrictModel):
    id: str = Field(min_length=1)
    name: str = Field(min_length=1, max_length=80)
    description: str = ""
    motifs: list[str] = Field(default_factory=list)
    lighting: str = ""
    base_prompt: str = ""
    negative_prompt: str = ""
    reference_asset_id: str | None = None


class PropBible(StrictModel):
    id: str = Field(min_length=1)
    name: str = Field(min_length=1, max_length=80)
    description: str = ""
    continuity: list[str] = Field(default_factory=list)
    prompt: str = ""
    negative_prompt: str = ""


class VisualGenerateRequest(StrictModel):
    story_id: str | None = None
    story: Story | None = None
    style: ArtStyle = Field(default_factory=ArtStyle)
    consistency_level: Literal["low", "medium", "high"] = "high"

    @model_validator(mode="after")
    def needs_story(self):
        if not self.story_id and not self.story:
            raise ValueError("story_id 或 story 必须提供一个")
        return self


class VisualBible(StrictModel):
    id: str
    story_id: str
    version: int = 1
    art_style: ArtStyle
    color_palette: list[ColorSwatch]
    lighting_rules: list[str]
    camera_rules: list[str]
    texture_rules: list[str]
    character_bibles: list[CharacterBible]
    location_bibles: list[LocationBible]
    prop_bibles: list[PropBible]
    global_prompt: str
    negative_prompt: str
    consistency_level: str = "high"
    status: str = "draft"
    is_locked: bool = False


class VisualPatch(StrictModel):
    art_style: ArtStyle | None = None
    color_palette: list[ColorSwatch] | None = None
    lighting_rules: list[str] | None = None
    camera_rules: list[str] | None = None
    texture_rules: list[str] | None = None
    character_bibles: list[CharacterBible] | None = None
    location_bibles: list[LocationBible] | None = None
    prop_bibles: list[PropBible] | None = None
    global_prompt: str | None = None
    status: str | None = None
    is_locked: bool | None = None
    change_summary: str = "手动修改"


class StoryboardGenerateRequest(StrictModel):
    story_id: str | None = None
    visual_bible_id: str | None = None
    story: Story | None = None
    visual_bible: VisualBible | None = None
    analysis: MusicAnalysis | None = None
    target_shot_count: int = Field(default=36, ge=4, le=80)
    shot_density: Literal["slow", "balanced", "dynamic"] = "balanced"
    music_driven: bool = True

    @model_validator(mode="after")
    def needs_context(self):
        if self.story is None or self.visual_bible is None or self.analysis is None:
            raise ValueError("story、visual_bible、analysis 上下文必须完整")
        return self


class Shot(StrictModel):
    id: str
    storyboard_id: str
    shot_code: str
    title: str
    description: str
    story_event_id: str
    music_section_id: str | None = None
    start_time: float = Field(ge=0)
    end_time: float = Field(gt=0)
    shot_type: str = "narrative"
    shot_size: str
    camera_angle: str
    camera_motion: str
    characters: list[str] = Field(default_factory=list)
    locations: list[str] = Field(default_factory=list)
    action: str
    emotion: str
    composition: str = ""
    visual_description: str
    image_prompt: str
    video_prompt: str
    generation_strategy: str = "image_to_video"
    continuity_constraints: list[str] = Field(default_factory=list)
    order_index: int
    status: str = "draft"
    is_locked: bool = False


class ShotRegenerateRequest(StrictModel):
    project_id: str
    story: Story
    visual_bible: VisualBible
    analysis: MusicAnalysis
    shot: Shot
    instruction: str = Field(default="", max_length=500)


class Storyboard(StrictModel):
    id: str
    story_id: str
    visual_bible_id: str
    version: int = 1
    title: str
    shots: list[Shot]
    status: str = "draft"
    is_locked: bool = False
    settings: dict[str, Any] = Field(default_factory=dict)


class GenerateImageRequest(StrictModel):
    project_id: str
    project_dir: str
    shot_id: str
    shot_code: str
    prompt: str = Field(max_length=8000)
    negative_prompt: str = Field(default="", max_length=4000)
    parameters: dict[str, Any] = Field(default_factory=dict)
    model_id: str | None = None
    quality_tier: QualityTier | None = None
    max_cost_usd: float | None = Field(default=None, ge=0, le=1000)
    generation_mode: Literal["text_to_image"] = "text_to_image"


class GenerateVideoRequest(StrictModel):
    project_id: str
    project_dir: str
    shot_id: str
    shot_code: str
    prompt: str = Field(max_length=8000)
    source_image: str | None = None
    generation_mode: Literal["image_to_video", "text_to_video"] = "image_to_video"
    negative_prompt: str = Field(default="", max_length=4000)
    parameters: dict[str, Any] = Field(default_factory=dict)
    duration: float = Field(default=4, gt=0, le=30)
    fps: int = Field(default=24, ge=12, le=60)
    width: int = Field(default=960, ge=320, le=3840)
    height: int = Field(default=540, ge=180, le=2160)
    model_id: str | None = None
    quality_tier: QualityTier | None = None
    max_cost_usd: float | None = Field(default=None, ge=0, le=1000)


class RenderClip(StrictModel):
    shot_id: str | None = None
    image_path: str | None = None
    video_path: str | None = None
    text: str = ""
    start: float = Field(ge=0)
    end: float = Field(gt=0)
    source_start: float = Field(default=0, ge=0)
    source_end: float | None = Field(default=None, gt=0)
    transition_type: Literal["cut", "soft_cut", "dissolve", "fade", "wipe_left", "slide_left"] = "cut"
    transition_duration: float = Field(default=0, ge=0, le=2)

    @model_validator(mode="after")
    def validate_media_choice(self) -> "RenderClip":
        if self.image_path == "" or self.video_path == "":
            raise ValueError("渲染素材路径不能为空")
        if self.image_path is not None and self.video_path is not None:
            raise ValueError("同一片段不能同时指定图片和视频素材")
        return self


class RenderSubtitle(StrictModel):
    start: float = Field(ge=0)
    end: float = Field(gt=0)
    text: str = Field(min_length=1, max_length=2000)


class RenderRequest(StrictModel):
    project_id: str
    project_dir: str
    audio_path: str
    clips: list[RenderClip]
    subtitles: list[RenderSubtitle] = Field(default_factory=list)
    duration: float | None = Field(default=None, gt=0, le=86400)
    width: int = Field(default=1280, ge=320, le=3840)
    height: int = Field(default=720, ge=180, le=2160)
    fps: int = Field(default=24, ge=12, le=60)
    output_name: str = Field(default="mv-1080p.mp4", min_length=1, max_length=120)


class TaskLogView(StrictModel):
    id: str
    level: str
    message: str
    stage: str = ""
    progress: float = 0
    created_at: str


class TaskView(StrictModel):
    id: str
    project_id: str | None = None
    task_type: str
    status: str
    progress: float
    stage: str = ""
    message: str = ""
    result: Any | None = None
    error: dict[str, Any] | None = None
    retry_count: int = 0
    timeout_seconds: float = 1800.0
    logs: list[TaskLogView] = Field(default_factory=list)
    created_at: str
    started_at: str | None = None
    finished_at: str | None = None


class ModelRegisterRequest(StrictModel):
    name: str = Field(min_length=1, max_length=80)
    provider: str = Field(min_length=1, max_length=80)
    model_type: Literal["text", "image", "video"] = "text"
    adapter_type: Literal["openai_compatible", "modelscope", "comfyui", "nunchux"] = "openai_compatible"
    model_version: str = Field(default="", max_length=80)
    deployment_type: Literal["cloud", "local"] = "cloud"
    endpoint: str = Field(min_length=4, max_length=500)
    model_name: str = Field(min_length=1, max_length=160)
    credential_env: str | None = Field(default=None, max_length=128)
    enabled: bool = True
    workflow_json: dict[str, Any] | None = None
    quality_tier: QualityTier = "standard"
    estimated_cost_usd: float | None = Field(default=None, ge=0, le=1000)
    expected_latency_seconds: float = Field(default=0, ge=0, le=86400)
    min_vram_gb: float = Field(default=0, ge=0, le=512)
    license_name: str = Field(default="", max_length=120)
    generation_mode: Literal["image_to_video", "text_to_video"] | None = None

    @model_validator(mode="after")
    def validate_adapter(self):
        if self.adapter_type == "openai_compatible" and self.model_type != "text":
            raise ValueError("通用 OpenAI 兼容适配器只支持文本模型；图像与视频请使用对应适配器")
        if self.adapter_type == "comfyui" and self.model_type == "text":
            raise ValueError("ComfyUI 适配器只支持图像和视频模型")
        if self.workflow_json is not None:
            if self.adapter_type != "comfyui":
                raise ValueError("workflow_json 只适用于 ComfyUI 适配器")
            if len(json.dumps(self.workflow_json, ensure_ascii=False).encode("utf-8")) > 1_000_000:
                raise ValueError("workflow_json 不能超过 1 MB")
        if self.adapter_type == "comfyui" and self.model_type == "video" and not self.workflow_json:
            raise ValueError("视频工作流必须显式注册 workflow_json")
        if self.adapter_type == "modelscope":
            if self.model_type == "video" and self.generation_mode is None:
                raise ValueError("魔塔视频模型必须显式登记 text_to_video 或 image_to_video")
            if self.model_type != "video" and self.generation_mode is not None:
                raise ValueError("generation_mode 只适用于魔塔视频模型")
        elif self.adapter_type == "nunchux":
            if self.model_type == "text":
                raise ValueError("Nunchux 适配器只支持图像和视频模型")
            if not self.credential_env:
                raise ValueError("Nunchux 适配器必须登记读取 API Key 的环境变量名")
            if self.model_type == "video" and self.generation_mode is None:
                raise ValueError("Nunchux 视频模型必须显式登记 text_to_video 或 image_to_video")
            if self.model_type != "video" and self.generation_mode is not None:
                raise ValueError("generation_mode 只适用于 Nunchux 视频模型")
        elif self.generation_mode is not None:
            raise ValueError("generation_mode 只适用于魔塔或 Nunchux 视频模型")
        return self


class ModelUpdateRequest(StrictModel):
    name: str | None = Field(default=None, min_length=1, max_length=80)
    provider: str | None = Field(default=None, min_length=1, max_length=80)
    model_version: str | None = Field(default=None, max_length=80)
    deployment_type: Literal["cloud", "local"] | None = None
    endpoint: str | None = Field(default=None, min_length=4, max_length=500)
    model_name: str | None = Field(default=None, min_length=1, max_length=160)
    credential_env: str | None = Field(default=None, max_length=128)
    enabled: bool | None = None
    workflow_json: dict[str, Any] | None = None
    quality_tier: QualityTier | None = None
    estimated_cost_usd: float | None = Field(default=None, ge=0, le=1000)
    expected_latency_seconds: float | None = Field(default=None, ge=0, le=86400)
    min_vram_gb: float | None = Field(default=None, ge=0, le=512)
    license_name: str | None = Field(default=None, max_length=120)
    generation_mode: Literal["image_to_video", "text_to_video"] | None = None
