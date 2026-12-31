from __future__ import annotations

import pytest

from app.creative import generate_storyboard, generate_visual_bible
from app.schemas import (
    ArtStyle,
    BeatEvent,
    Character,
    MusicAnalysis,
    MusicMapping,
    SongSection,
    Story,
    StoryEvent,
    StoryboardGenerateRequest,
    VisualGenerateRequest,
)


def short_form_fixture() -> tuple[Story, MusicAnalysis]:
    analysis = MusicAnalysis(
        id="analysis-short",
        audio_asset_id="audio-short",
        duration=0.5,
        bpm=120,
        beats=[BeatEvent(timestamp=round(index * 0.05, 2), beat_index=index, bar_index=index // 4, strength=0.8) for index in range(10)],
        sections=[SongSection(id="section-short", section_type="verse", label="短句", start_time=0, end_time=0.5, confidence=0.9, order_index=0, energy=0.5)],
        lyrics=[],
        emotion_curve=[],
        confidence=0.8,
    )
    story = Story(
        id="story-short",
        analysis_id=analysis.id,
        title="短歌",
        theme="在很短的时间里完成告别",
        logline="人物发现一枚旧物。",
        synopsis="短促而完整的叙事。",
        narrative_mode="imagery_expansion",
        narrative_style="cinematic",
        characters=[Character(id="character-short", name="林夏", role="主角", description="克制的记录者", appearance=["二十多岁", "微卷黑发"], personality=["沉静"], costume=["深蓝风衣"], arc="学会告别")],
        events=[StoryEvent(id="event-short", title="短句", description="人物转身。", event_type="verse", start_time=0, end_time=0.5, order_index=0, music_section_id="section-short", emotion="克制")],
        conflicts=["想留住旧物"],
        turning_points=["意识到告别已经发生"],
        climax={"event_id": "event-short", "title": "打开旧物", "description": "人物打开旧物。"},
        ending={"title": "继续前行", "description": "光落在出口。"},
        music_mapping=[MusicMapping(section_id="section-short", story_event_id="event-short", intensity=0.5, visual_idea="雨夜里的旧物")],
    )
    return story, analysis


def test_short_audio_still_produces_positive_contiguous_shot_slots():
    story, analysis = short_form_fixture()
    bible = generate_visual_bible(story, VisualGenerateRequest(story=story, style=ArtStyle(primary="cinematic_anime", secondary="cinematic")))
    board = generate_storyboard(StoryboardGenerateRequest(story=story, visual_bible=bible, analysis=analysis, target_shot_count=8, shot_density="dynamic", music_driven=True))
    assert len(board.shots) == 8
    assert board.shots[0].start_time == 0
    assert board.shots[-1].end_time == pytest.approx(analysis.duration)
    assert all(shot.end_time > shot.start_time for shot in board.shots)
    assert all(shot.composition and shot.characters and shot.locations for shot in board.shots)
    for left, right in zip(board.shots, board.shots[1:]):
        assert left.end_time == pytest.approx(right.start_time)
