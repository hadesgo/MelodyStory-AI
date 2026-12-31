from __future__ import annotations

import math
import re
import json
from collections import Counter

from .errors import ServiceError
from .protocol import new_id
from .schemas import (
    ArtStyle,
    Character,
    CharacterBible,
    ColorSwatch,
    LocationBible,
    MusicAnalysis,
    MusicMapping,
    PropBible,
    Shot,
    ShotRegenerateRequest,
    SongSection,
    Story,
    StoryEvent,
    StoryGenerateRequest,
    StoryPlan,
    StoryRewriteRequest,
    Storyboard,
    StoryboardGenerateRequest,
    VisualBible,
    VisualGenerateRequest,
)


_STYLE_PALETTES: dict[str, list[tuple[str, str]]] = {
    "cinematic": [("#071923", "深海夜蓝"), ("#E7A544", "钨丝琥珀"), ("#F4E9D8", "雾白"), ("#D6533D", "暮色朱红")],
    "anime": [("#172554", "靛青"), ("#38BDF8", "晴空蓝"), ("#FDE68A", "晨光金"), ("#FB7185", "珊瑚粉")],
    "watercolor": [("#233D4D", "墨青"), ("#A1C181", "苔绿"), ("#FCCA46", "藤黄"), ("#FE7F2D", "柿橙")],
    "noir": [("#0B0C10", "炭黑"), ("#45A29E", "冷青"), ("#C5C6C7", "银灰"), ("#F2E9E4", "月白")],
}


def _keywords(lines: list[str]) -> list[tuple[str, int]]:
    stop = {"the", "and", "you", "that", "with", "for", "was", "were", "are", "but", "not", "this", "from", "into", "你的", "我的", "我们", "他们", "一个", "没有", "不是", "还是", "已经", "如果", "然后", "就是", "只是"}
    words: list[str] = []
    for line in lines:
        words.extend(re.findall(r"[A-Za-z]{4,}|[\u4e00-\u9fff]{2,4}", line.lower()))
    return [(word, count) for word, count in Counter(w for w in words if w not in stop).most_common(6)]


def _display_title(analysis: MusicAnalysis) -> str:
    for line in analysis.lyrics:
        candidate = re.sub(r"[（(].*?[）)]", "", line.text).strip(" -—·")
        if 2 <= len(candidate) <= 18:
            return candidate
    return "循光而行"


def _motif(analysis: MusicAnalysis) -> str:
    understanding = analysis.lyric_understanding
    if understanding and understanding.key_imagery:
        return understanding.key_imagery[0].split("（")[0]
    keywords = _keywords([line.text for line in analysis.lyrics])
    if keywords:
        return keywords[0][0]
    return ["潮汐", "旧站台", "回声", "未寄出的信"][0]


def generate_story(analysis: MusicAnalysis, req: StoryGenerateRequest, variant: int = 0) -> Story:
    sections = sorted(analysis.sections, key=lambda section: section.start_time)
    if not sections:
        sections = [SongSection(id=new_id(), section_type="full", label="全曲", start_time=0, end_time=analysis.duration, confidence=0.5, order_index=0, energy=0.5)]
    lyric_lines = [line.text for line in analysis.lyrics]
    keywords = _keywords(lyric_lines)
    motif = _motif(analysis)
    title_base = _display_title(analysis)
    title = title_base if len(title_base) <= 14 else title_base[:14]
    if variant:
        title = f"{title}·{'回声' if variant % 2 else '逆光'}"
    mode_names = {"imagery_expansion": "意象延展", "narrative_adaptation": "叙事改编", "symbolic_fable": "象征寓言"}
    protagonist_name = "林夏" if variant % 2 == 0 else "阿澈"
    companion_name = "闻舟"
    if isinstance(req.story_options.character_count, int):
        character_count = max(1, min(4, req.story_options.character_count))
    else:
        character_count = 2 if len(lyric_lines) > 3 else 1
    characters = [
        Character(id=new_id(), name=protagonist_name, role="主角", description=f"一个把关于「{motif}」的记忆收藏在旧物里的年轻记录者。", appearance=["二十多岁", "微卷黑发", "沉静而敏锐的眼睛"], personality=["克制", "执着", "善于观察"], costume=["深蓝长风衣", "旧胶片相机", "琥珀色围巾"], arc="从紧握过去，到学会让记忆成为继续前行的光。")
    ]
    if character_count > 1:
        characters.append(Character(id=new_id(), name=companion_name, role="同行者", description=f"一个总能从失落里辨认出方向的人，与主角共同追寻「{motif}」的答案。", appearance=["清瘦高挑", "短黑发", "温和的侧脸轮廓"], personality=["坦率", "耐心", "带一点幽默"], costume=["米白衬衫", "炭灰马甲", "黄铜怀表"], arc="从陪伴者变为共同承担选择的人。"))
    if character_count > 2:
        characters.append(Character(id=new_id(), name="周先生", role="引路人", description="旧站的守望者，保管着一扇只在雨夜开启的门。", appearance=["花白鬓角", "旧呢帽"], personality=["寡言", "洞察"], costume=["墨绿大衣", "手杖"], arc="说出被时间掩埋的约定。"))
    if character_count > 3:
        characters.append(Character(id=new_id(), name="小满", role="记忆化身", description="只存在于主角童年记忆中的女孩，也是整段旅程的钥匙。", appearance=["十二岁模样", "麻花辫"], personality=["明亮", "勇敢"], costume=["白色连衣裙", "纸风车"], arc="让被误读的告别得到新的解释。"))

    labels = {
        "intro": "启程", "verse": "日常的裂隙", "pre_chorus": "线索浮现", "chorus": "情感迸发",
        "bridge": "真相转折", "outro": "回声与释怀", "full": "完整的凝视",
    }
    events: list[StoryEvent] = []
    mappings: list[MusicMapping] = []
    for index, section in enumerate(sections):
        inside = [line for line in analysis.lyrics if line.start_time is not None and section.start_time <= line.start_time < section.end_time]
        cue = inside[0].text.strip() if inside else ""
        label = labels.get(section.section_type, "行进")
        if section.section_type == "chorus":
            description = f"{protagonist_name}在情绪最明亮的浪峰里奔向一段被忽略的记忆；{('「' + cue[:22] + '」成为画面的回声。') if cue else '歌声与脚步重叠，旧世界出现裂缝。'}"
        elif section.section_type == "bridge":
            description = f"真相改变了旅程的方向：主角发现「{motif}」始终是一场未完成的告别，而不是一次失去。"
        elif section.section_type == "outro":
            description = "主角松开紧握的旧物，光从指缝穿过；记忆不再拉扯，而成为通往下一站的路。"
        else:
            description = f"{protagonist_name}循着与「{motif}」有关的线索前行。{('歌词中「' + cue[:24] + '」的意象化为空间里的动作与细节。') if cue else '一个日常物件，让平稳的时间线发生偏移。'}"
        event = StoryEvent(id=new_id(), title=label, description=description, event_type=section.section_type, start_time=section.start_time, end_time=section.end_time, order_index=index, music_section_id=section.id, emotion="明亮" if section.section_type in {"chorus", "outro"} else "内省")
        events.append(event)
        visual_ideas = {"intro": "雨后的玻璃反射出尚未登场的人影", "verse": "主角穿梭于真实与记忆重叠的街巷", "pre_chorus": "脚步、钟表与心跳逐渐同拍", "chorus": "空间打开，记忆以流动光影包围人物", "bridge": "同一动作在成年与童年之间匹配剪辑", "outro": "镜头上升，人物成为辽阔景色中的一点暖光", "full": "人物与空间共同完成一次情绪弧线"}
        mappings.append(MusicMapping(section_id=section.id, story_event_id=event.id, intensity=round(max(0.2, min(1, section.energy * 0.75 + 0.2)), 3), visual_idea=visual_ideas.get(section.section_type, "跟随音乐起伏推进场景")))

    peak = max(sections, key=lambda section: section.energy)
    peak_event = next(event for event in events if event.music_section_id == peak.id)
    default_theme = {"imagery_expansion": "记忆并非为了将人留在过去，而是让我们辨认出真正想去的方向。", "narrative_adaptation": "一次未完成的告别，只有在当事人愿意重新讲述时才会结束。", "symbolic_fable": "我们追逐的远方，往往一直住在被忽略的当下。"}[req.narrative_mode]
    understanding = analysis.lyric_understanding
    theme = default_theme
    if understanding:
        theme = f"{understanding.core_theme.rstrip('。')}。故事以「{motif}」为贯穿母题，把这一理解落实为人物在音乐高潮处的一次主动选择。"
    supporting = f"与{companion_name}从并肩寻找到彼此坦白。" if len(characters) > 1 else "与旧物所承载的自己达成和解。"
    logline = f"一只承载「{motif}」的旧物，让{protagonist_name}走进记忆与现实的交界，在歌声里完成一次迟到但温柔的告别。"
    synopsis = f"{protagonist_name}过着秩序井然却总像缺少一格底片的生活。一次偶然，{('与' + companion_name)}循着「{motif}」留下的线索，来到一座收藏人们未竟心愿的旧站。每穿过一道门，歌词中的意象便在现实里浮现：雨、灯光、奔跑与沉默，都指向同一段被误读的往事。{supporting}当副歌再次响起，主角终于明白告别并不意味着遗忘。最后的回声里，主角没有回到过去，而是把过去带到了更远的未来。"
    conflicts = [understanding.story_conflict] if understanding else ["主角想保存记忆，却发现唯有改变与记忆的关系才能继续前行"]
    if len(characters) > 1:
        conflicts.append("同行者对真相的沉默让信任出现裂缝")
    ending_description = "旧站的门在身后合上，前方并非圆满的童话，而是一种清醒、明亮而自愿的继续。"
    if understanding and req.story_options.ending_type == "flexible":
        ending_description = f"{understanding.ending_tendency}。旧站的门在身后合上，人物把未完成的告别改写为面向当下的选择。"
    return Story(
        id=new_id(), analysis_id=analysis.id, title=title, theme=theme, logline=logline, synopsis=synopsis,
        narrative_mode=req.narrative_mode, narrative_style=req.story_style, characters=characters, events=events,
        conflicts=conflicts,
        turning_points=["旧物上出现不属于现在的日期", "副歌中的乐句让主角意识到记忆里的告别被自己误读了多年", "同行者坦白自己也曾是被这段记忆留下的人"],
        climax={"event_id": peak_event.id, "title": "灯光重新亮起", "description": "在音乐能量最强的段落，所有被回避的画面同时出现，主角做出主动选择。", "music_section_id": peak.id},
        ending={"type": req.story_options.ending_type, "title": "带着回声出发", "description": ending_description, "lyric_tendency": understanding.ending_tendency if understanding else ""},
        music_mapping=mappings,
        generation_meta={"engine": "local-procedural-v1", "model_id": None, "prompt_version": "story-v0.2", "lyric_understanding": understanding.source if understanding else "signal-fallback"},
    )


def _analysis_context(analysis: MusicAnalysis) -> dict:
    return {
        "id": analysis.id,
        "duration": analysis.duration,
        "bpm": analysis.bpm,
        "key_signature": analysis.key_signature,
        "sections": [
            {"id": section.id, "type": section.section_type, "label": section.label, "start": section.start_time, "end": section.end_time, "energy": section.energy}
            for section in sorted(analysis.sections, key=lambda item: item.start_time)
        ],
        "lyrics": [line.text for line in analysis.lyrics],
        "lyric_understanding": analysis.lyric_understanding.model_dump(mode="json") if analysis.lyric_understanding else None,
        "emotion_summary": [
            {"label": point.emotion_label, "valence": point.valence, "arousal": point.arousal}
            for point in analysis.emotion_curve[:: max(1, len(analysis.emotion_curve) // 12)]
        ],
    }


def _story_plan_messages(analysis: MusicAnalysis, req: StoryGenerateRequest) -> list[dict[str, str]]:
    context = _analysis_context(analysis)
    system = (
        "你是音乐故事编剧。只返回一个 JSON 对象，不要 Markdown、不要解释。"
        "JSON 必须含 title/theme/logline/synopsis/characters/events/conflicts/turning_points/"
        "climax_index/climax_title/climax_description/ending_title/ending_description。"
        "characters 每项含 name/role/description/appearance/personality/costume/arc，数组用简短中文词组。"
        "events 每项只含 title/description/emotion，events 数量必须等于输入 sections 数量并依次对应。"
        "故事必须消费歌词语义分析中的主题、关系、意象与冲突，不能只复述歌名；"
        "情节时间由服务映射到音乐段落，不要自行输出 ID、时间或提示词。climax_index 从 0 开始。"
    )
    user = json.dumps(
        {
            "task": "生成故事提案",
            "narrative_mode": req.narrative_mode,
            "story_style": req.story_style,
            "ending_type": req.story_options.ending_type,
            "character_count": req.story_options.character_count,
            "allow_dialogue": req.story_options.allow_dialogue,
            "music_analysis": context,
        },
        ensure_ascii=False,
    )
    return [{"role": "system", "content": system}, {"role": "user", "content": user}]


def _parse_story_plan(text: str) -> StoryPlan:
    cleaned = text.strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned, flags=re.IGNORECASE)
        cleaned = re.sub(r"\s*```$", "", cleaned)
    start, end = cleaned.find("{"), cleaned.rfind("}")
    if start < 0 or end < start:
        raise ServiceError("INVALID_SCHEMA", "文本模型没有返回 JSON 对象", 502)
    try:
        raw = json.loads(cleaned[start : end + 1])
    except json.JSONDecodeError as exc:
        raise ServiceError("INVALID_SCHEMA", "文本模型返回的 JSON 无法解析", 502, {"detail": str(exc)}) from exc
    try:
        return StoryPlan.model_validate(raw)
    except Exception as exc:
        raise ServiceError("INVALID_SCHEMA", "文本模型返回的故事未通过结构校验", 502) from exc


def _materialize_plan(plan: StoryPlan, analysis: MusicAnalysis, req: StoryGenerateRequest, model_id: str) -> Story:
    sections = sorted(analysis.sections, key=lambda section: section.start_time)
    if not sections:
        sections = [SongSection(id=new_id(), section_type="full", label="全曲", start_time=0, end_time=analysis.duration, confidence=0.5, order_index=0, energy=0.5)]
    if plan.climax_index >= len(plan.events):
        raise ServiceError("INVALID_SCHEMA", "文本模型返回的 climax_index 超出事件范围", 502)
    characters = [Character(id=new_id(), **entry.model_dump()) for entry in plan.characters]
    events: list[StoryEvent] = []
    mappings: list[MusicMapping] = []
    for index, entry in enumerate(plan.events):
        if len(plan.events) == len(sections):
            section = sections[index]
            start, end = section.start_time, section.end_time
        else:
            start = analysis.duration * index / len(plan.events)
            end = analysis.duration * (index + 1) / len(plan.events)
            section = next((item for item in sections if item.start_time <= start < item.end_time), sections[-1])
        events.append(StoryEvent(id=new_id(), title=entry.title, description=entry.description, event_type=section.section_type, start_time=round(start, 3), end_time=round(end, 3), order_index=index, music_section_id=section.id, emotion=entry.emotion))
    for section in sections:
        event = next((item for item in events if item.music_section_id == section.id), events[-1])
        mappings.append(MusicMapping(section_id=section.id, story_event_id=event.id, intensity=round(max(0.2, min(1, section.energy * 0.75 + 0.2)), 3), visual_idea=f"以「{_motif(analysis)}」为视觉锚点，承接{section.label or section.section_type}段落的情绪与叙事事件。"))
    climax = events[plan.climax_index]
    return Story(
        id=new_id(), analysis_id=analysis.id, title=plan.title, theme=plan.theme, logline=plan.logline, synopsis=plan.synopsis,
        narrative_mode=req.narrative_mode, narrative_style=req.story_style, characters=characters, events=events,
        conflicts=plan.conflicts, turning_points=plan.turning_points,
        climax={"event_id": climax.id, "title": plan.climax_title, "description": plan.climax_description, "music_section_id": climax.music_section_id},
        ending={"type": req.story_options.ending_type, "title": plan.ending_title, "description": plan.ending_description},
        music_mapping=mappings,
        generation_meta={"engine": "registered-text", "model_id": model_id, "prompt_version": "story-v0.2", "output_contract": "StoryPlan/v1"},
    )


async def generate_story_with_model(analysis: MusicAnalysis, req: StoryGenerateRequest, registry, model_id: str) -> Story:
    text = await registry.complete_text(model_id, _story_plan_messages(analysis, req))
    plan = _parse_story_plan(text)
    return _materialize_plan(plan, analysis, req, model_id)


def rewrite_story_locally(story: Story, request: StoryRewriteRequest, analysis: MusicAnalysis | None) -> Story:
    """Create a new proposal for one story section while retaining stable IDs."""
    if request.instruction.strip():
        raise ServiceError(
            "INVALID_REQUEST",
            "本地规则引擎不支持自定义补充要求；请留空或选择已加载的注册文本模型",
            422,
        )
    updated = story.model_copy(deep=True)
    seed = sum(ord(character) for character in request.instruction) + story.version
    imagery = analysis.lyric_understanding.key_imagery if analysis and analysis.lyric_understanding else []
    motif = imagery[0].split("（")[0] if imagery else (_keywords([event.title + " " + event.description for event in story.events])[0][0] if _keywords([event.title + " " + event.description for event in story.events]) else "回声")
    understanding = analysis.lyric_understanding if analysis else None
    section = request.section
    if section == "title":
        choices = [f"{motif}之后", f"向{motif}说再见", f"穿过{motif}", f"{motif}的另一端"]
        candidate = choices[seed % len(choices)]
        updated.title = candidate if candidate != story.title else choices[(seed + 1) % len(choices)]
    elif section == "theme":
        updated.theme = f"{understanding.core_theme.rstrip('。') if understanding else story.theme.rstrip('。')}。叙事围绕「{motif}」重新组织人物与过去的关系。"
    elif section == "logline":
        protagonist = story.characters[0].name if story.characters else "主人公"
        updated.logline = f"{protagonist}循着「{motif}」留下的线索重新走进那段往事，在歌声抵达高点时发现：{story.theme}"
    elif section == "synopsis":
        opening, peak = story.events[0], next((event for event in story.events if event.id == story.climax.get("event_id")), story.events[-1])
        updated.synopsis = f"{opening.description} 随着音乐推进，{story.conflicts[0] if story.conflicts else story.theme}。当叙事抵达高潮，{peak.description} 最终，{story.ending.get('description', story.synopsis)}"
    elif section == "characters":
        for index, character in enumerate(updated.characters):
            character.arc = f"在「{motif}」再次出现时，{character.name}不再沿用旧有的回避方式，而是{'主动说出真相并承担选择的后果' if index == 0 else '从旁观与陪伴走向共同承担'}。"
    elif section == "events":
        if analysis:
            fresh = generate_story(analysis, StoryGenerateRequest(analysis_id=analysis.id, narrative_mode=story.narrative_mode, story_style=story.narrative_style))
            for index, event in enumerate(story.events):
                if index < len(fresh.events):
                    event.title = fresh.events[index].title
                    event.description = fresh.events[index].description
                    event.emotion = fresh.events[index].emotion
    elif section == "conflicts":
        updated.conflicts = [understanding.story_conflict] if understanding else []
        if updated.characters:
            updated.conflicts.append(f"{updated.characters[0].name}必须在保存熟悉记忆与走向未知现实之间作出不可撤回的选择")
    elif section == "turning_points":
        updated.turning_points = (understanding.metaphors[:2] if understanding else []) + ["人物发现一直被当作答案的旧物，其实只保存了问题的一半"]
    elif section == "climax":
        peak = next((event for event in story.events if event.id == story.climax.get("event_id")), story.events[-1])
        updated.climax = {**story.climax, "title": f"{motif}被重新看见", "description": f"在能量最强的段落，{peak.title}不再只是背景；人物主动解释「{motif}」的意义，并把这个选择付诸行动。"}
    elif section == "ending":
        tendency = understanding.ending_tendency if understanding else "让人物带着新的理解继续前行"
        updated.ending = {**story.ending, "description": f"{tendency}。最后一束光没有抹去遗憾，它让人物看清可以带着什么继续出发。"}
    elif section == "music_mapping":
        metaphors = understanding.metaphors if understanding and understanding.metaphors else [f"围绕「{motif}」建立视觉母题"]
        for index, mapping in enumerate(updated.music_mapping):
            mapping.visual_idea = f"{metaphors[index % len(metaphors)]}；用空间、动作与光线呈现该段落的音乐能量。"
    updated.generation_meta = {"engine": "local-procedural-v1", "model_id": None, "prompt_version": "story-rewrite-v0.2", "section": section, "instruction": request.instruction.strip()}
    updated.status = "draft"
    updated.is_locked = False
    return updated


async def rewrite_story_with_model(story: Story, request: StoryRewriteRequest, analysis: MusicAnalysis, registry, model_id: str) -> Story:
    generation = StoryGenerateRequest(
        analysis_id=analysis.id,
        narrative_mode=story.narrative_mode,
        story_style=story.narrative_style,
        story_options={"ending_type": str(story.ending.get("type", "flexible")), "character_count": len(story.characters)},
    )
    messages = _story_plan_messages(analysis, generation)
    messages[0]["content"] += " 这是局部重写：只改变用户指定部分，其余部分应尽量延续当前故事。"
    messages.append({"role": "user", "content": json.dumps({"task": "局部重写", "section": request.section, "instruction": request.instruction, "current_story": story.model_dump(mode="json")}, ensure_ascii=False)})
    text = await registry.complete_text(model_id, messages)
    proposal = _materialize_plan(_parse_story_plan(text), analysis, generation, model_id)
    updated = story.model_copy(deep=True)
    section = request.section
    if section in {"title", "theme", "logline", "synopsis", "conflicts", "turning_points"}:
        setattr(updated, section, getattr(proposal, section))
    elif section == "characters":
        if len(proposal.characters) != len(story.characters):
            raise ServiceError("INVALID_SCHEMA", "局部重写不能改变人物数量或 ID", 502)
        updated.characters = [story.characters[index].model_copy(update={"name": item.name, "role": item.role, "description": item.description, "appearance": item.appearance, "personality": item.personality, "costume": item.costume, "arc": item.arc}) for index, item in enumerate(proposal.characters)]
    elif section == "events":
        if len(proposal.events) != len(story.events):
            raise ServiceError("INVALID_SCHEMA", "局部重写不能增删叙事事件或改变音乐时间映射", 502)
        updated.events = [story.events[index].model_copy(update={"title": item.title, "description": item.description, "emotion": item.emotion}) for index, item in enumerate(proposal.events)]
    elif section == "climax":
        updated.climax = {**story.climax, "title": proposal.climax["title"], "description": proposal.climax["description"]}
    elif section == "ending":
        updated.ending = {**story.ending, "title": proposal.ending["title"], "description": proposal.ending["description"]}
    elif section == "music_mapping":
        updated.music_mapping = [story.music_mapping[index].model_copy(update={"intensity": item.intensity, "visual_idea": item.visual_idea}) for index, item in enumerate(proposal.music_mapping)]
    updated.generation_meta = {"engine": "registered-text", "model_id": model_id, "prompt_version": "story-rewrite-v0.2", "section": section, "instruction": request.instruction.strip()}
    updated.status = "draft"
    updated.is_locked = False
    return updated


def generate_visual_bible(story: Story, req: VisualGenerateRequest) -> VisualBible:
    style_key = next((key for key in _STYLE_PALETTES if key in req.style.primary.lower()), "cinematic")
    palette = [ColorSwatch(hex=color, name=name) for color, name in _STYLE_PALETTES[style_key]]
    locations_raw = [("旧站大厅", "废弃车站被改造成存放记忆的中转站", ["高窗", "悬挂的旧钟", "湿润地面倒影"]), ("雨夜长街", "霓虹被雨水揉开的城市边缘", ["玻璃橱窗", "远处的有轨电车", "手写路牌"]), ("屋顶花园", "可以看见整座城市呼吸的开阔屋顶", ["玻璃温室", "风中的白布", "落日轮廓"]), ("记忆放映室", "播放未完成记忆的小影院", ["旧式放映机", "浮动尘埃", "红色座椅"])]
    location_count = min(4, max(2, math.ceil(len(story.events) / 2)))
    locations = [
        LocationBible(
            id=new_id(),
            name=raw[0],
            description=raw[1],
            motifs=raw[2],
            lighting="主光来自画外窗与实用光源，人物轮廓保持琥珀色边光",
            base_prompt=f"{raw[1]}，{'，'.join(raw[2])}，雨夜与暖光并存",
            negative_prompt="布局突变, 光源方向反转, 塑料质感, 随机文字",
        )
        for raw in locations_raw[:location_count]
    ]
    characters: list[CharacterBible] = []
    for char in story.characters:
        age = next((item for item in char.appearance if any(word in item for word in ("岁", "年轻", "年长", "少女", "少年"))), "与故事年龄设定一致")
        hair = next((item for item in char.appearance if any(word in item for word in ("发", "辫", "刘海", "头"))), f"{char.name}的辨识度发型")
        features = [item for item in char.appearance if item not in {age, hair}] or list(char.appearance[:2])
        expression = "，".join(char.personality[:2]) or "克制而清晰"
        prompt = "，".join(
            part
            for part in [
                char.name,
                char.description,
                age,
                hair,
                "，".join(features),
                "，".join(char.personality),
                "，".join(char.costume),
            ]
            if part
        )
        characters.append(
            CharacterBible(
                id=char.id,
                name=char.name,
                role=char.role,
                description=char.description,
                appearance=char.appearance,
                personality=char.personality,
                costume=char.costume,
                age_appearance=age,
                hairstyle=[hair],
                body_features=features,
                emotional_expression=expression,
                locked_traits=["face", "hairstyle", "costume_color"],
                prompt=f"{prompt}，保持同一张脸、发型和服装材质",
                negative_prompt=f"改变{char.name}的脸型, 更换发型, 服装颜色漂移, 多余肢体, 塑料皮肤",
            )
        )
    props = [
        PropBible(
            id=new_id(),
            name="开启的旧怀表",
            description="黄铜外壳带一道细划痕，表盖内侧刻着未完成日期",
            continuity=["始终由主角保管", "表盘停在 11:47"],
            prompt="旧黄铜怀表，表盖内侧刻着未完成日期，表盘停在 11:47，细划痕清晰",
            negative_prompt="全新表壳, 数字时钟, 多余刻字",
        ),
        PropBible(
            id=new_id(),
            name="折射光的玻璃片",
            description="来自旧站窗上的不规则蓝色玻璃",
            continuity=["只折射暖色与青色两束光"],
            prompt="不规则蓝色旧玻璃片，只折射暖色与青色两束光",
            negative_prompt="完整玻璃窗, 随机颜色光斑",
        ),
    ]
    description = req.style.description or f"以{req.style.primary}为造型主体，结合{req.style.secondary}的镜头语言；现实场景保持触感，记忆场景允许克制的超现实延展。"
    global_prompt = f"{description}。统一角色面部、服装色彩和材质；以深海蓝为阴影基底，琥珀色实用光勾勒人物，雾白留出呼吸，少量朱红只用于关键情绪物件。胶片颗粒细腻，层次清晰，避免随机更换发型与服饰。"
    return VisualBible(
        id=new_id(), story_id=story.id, art_style=ArtStyle(primary=req.style.primary, secondary=req.style.secondary, description=description), color_palette=palette,
        lighting_rules=["主光方向在相邻镜头间保持连续", "回忆段落仅使用画内实用光与柔和反射光", "高潮段落允许一道贯穿画面的琥珀色逆光"],
        camera_rules=["人物对话保持 180 度轴线", "情绪转折使用缓慢推近或横向移动", "每段副歌只使用一次显著的运动反差"],
        texture_rules=["统一细腻胶片颗粒", "湿玻璃散射高光", "服装保留织物纹理，不使用塑料质感"],
        character_bibles=characters, location_bibles=locations, prop_bibles=props, global_prompt=global_prompt,
        negative_prompt="extra fingers, deformed face, inconsistent costume, watermark, logo, low detail, oversaturated, random text",
        consistency_level=req.consistency_level,
    )


def _section_at(sections: list[SongSection], timestamp: float) -> SongSection:
    return next((section for section in sections if section.start_time <= timestamp < section.end_time), sections[-1])


def _event_at(events: list[StoryEvent], timestamp: float) -> StoryEvent | None:
    return next((event for event in events if event.start_time <= timestamp < event.end_time), events[-1] if events else None)


def _composition(size: str, index: int) -> str:
    placements = ["主体位于画面左侧三分之一，视线方向保留呼吸空间", "主体居中，利用前中后景建立纵深", "主体位于画面右侧三分之一，以引导线把视线带向转折处"]
    framing = {
        "extreme_wide": "天地占比 7:3，人物缩小为环境中的视觉锚点",
        "wide": "完整交代人物与环境关系，背景保留连续空间线索",
        "medium": "人物占画面主体，前景元素轻微遮挡形成层次",
        "medium_close": "视线落在面部与手部动作，背景适度虚化",
        "close_up": "面部居视觉中心，留出情绪转向的眼神光",
        "detail": "局部物件占画面中心，以材质与阴影提示叙事",
    }.get(size, "三分法构图，主体与留白关系清晰")
    return f"{placements[index % len(placements)]}；{framing}"


def generate_storyboard(req: StoryboardGenerateRequest) -> Storyboard:
    story, bible, analysis = req.story, req.visual_bible, req.analysis
    assert story is not None and bible is not None and analysis is not None
    sections = sorted(analysis.sections, key=lambda item: item.start_time)
    events = sorted(story.events, key=lambda item: item.start_time)
    if not sections:
        raise ServiceError("INVALID_REQUEST", "音乐分析缺少段落，无法生成分镜", 400)
    if not events:
        raise ServiceError("INVALID_REQUEST", "故事缺少叙事事件，无法生成分镜", 400)
    count = req.target_shot_count
    if analysis.duration <= 0:
        raise ServiceError("INVALID_REQUEST", "歌曲时长必须大于 0 才能规划分镜", 400)
    average = analysis.duration / count
    min_slot = average * 0.25
    beat_times = [beat.timestamp for beat in analysis.beats]
    bounds = [0.0]
    for index in range(1, count):
        target = analysis.duration * index / count
        lower = bounds[-1] + min_slot
        upper = analysis.duration - min_slot * (count - index)
        if req.music_driven and beat_times:
            snapped = min(beat_times, key=lambda beat: abs(beat - target))
            if lower <= snapped <= upper and abs(snapped - target) <= min(0.6, average * 0.28):
                target = snapped
        bounds.append(max(lower, min(upper, target)))
    bounds.append(analysis.duration)
    sizes = ["extreme_wide", "wide", "medium", "medium_close", "close_up", "detail"]
    angles = ["eye_level", "low_angle", "high_angle", "over_shoulder", "dutch_angle"]
    motions = ["slow_push_in", "locked", "pan_left", "pan_right", "handheld_follow", "crane_up", "rack_focus"]
    strategies = ["image_to_video", "image_to_video", "still_with_motion", "keyframe_only"]
    shots: list[Shot] = []
    storyboard_id = new_id()
    characters = [entry.id for entry in bible.character_bibles]
    locations = list(bible.location_bibles)
    for index in range(count):
        start, end = bounds[index], bounds[index + 1]
        midpoint = (start + end) / 2
        section = _section_at(sections, midpoint)
        event = _event_at(events, midpoint)
        location = locations[index % len(locations)] if locations else None
        chars = [characters[index % len(characters)]] if characters else []
        character_text = "，".join(entry.prompt for entry in bible.character_bibles if entry.id in chars)
        size, angle, motion = sizes[index % len(sizes)], angles[(index * 2) % len(angles)], motions[(index * 3) % len(motions)]
        if section.section_type == "chorus":
            size, motion = ("wide", "crane_up") if index % 3 == 0 else ("medium_close", "slow_push_in")
        action_pool = ["脚步停在一扇反光的玻璃门前", "手指抚过旧物边缘，抬头望向光源", "穿过人群，衣角被风与回声托起", "在空间中央转身，光线随动作改变方向", "拾起一张只写着半句话的纸页", "望向远处，眼底从犹疑变为笃定"]
        action = action_pool[(index + len(section.section_type)) % len(action_pool)]
        composition = _composition(size, index)
        emotion = (event.emotion if event and event.emotion.strip() else "") or ("明亮而坚定" if section.section_type in {"chorus", "outro"} else "克制内省")
        description = f"{event.title if event else section.label}：{action}。镜头以{size}景别捕捉{section.label}段落的能量，画面保留前一个镜头的运动方向。"
        location_text = f"场景：{location.base_prompt}，{location.lighting}。" if location else "场景：沿用相邻镜头的主场景与光线。"
        image_prompt = f"{bible.global_prompt}。{character_text}。{location_text}动作：{action}。构图：{composition}；{size}景别，{angle}机位，电影画幅 16:9，主体清晰，环境叙事细节丰富。"
        video_prompt = f"{action}，摄影机{motion}，动作速度与 {analysis.bpm:.0f} BPM 的音乐呼吸一致；保持人物面部、服装与场景光线连续，不切镜，不生成文字。"
        shots.append(Shot(id=new_id(), storyboard_id=storyboard_id, shot_code=f"S{index + 1:03d}", title=f"{section.label} · {action[:10]}", description=description, story_event_id=event.id if event else "", music_section_id=section.id, start_time=round(start, 3), end_time=round(end, 3), shot_size=size, camera_angle=angle, camera_motion=motion, characters=chars, locations=[location.id] if location else [], action=action, emotion=emotion, composition=composition, visual_description=description, image_prompt=image_prompt, video_prompt=video_prompt, generation_strategy=strategies[index % len(strategies)], continuity_constraints=["同一角色脸型与服装配色", "主光方向承接上一镜头", "屏幕运动方向匹配音乐重拍"], order_index=index))
    return Storyboard(id=storyboard_id, story_id=story.id, visual_bible_id=bible.id, title=f"《{story.title}》视觉分镜", shots=shots, settings={"target_shot_count": count, "shot_density": req.shot_density, "music_driven": req.music_driven, "bpm": analysis.bpm})


def _next_choice(options: list[str], current: str, seed: int) -> str:
    if current in options and len(options) > 1:
        return options[(options.index(current) + 1) % len(options)]
    return options[seed % len(options)]


def regenerate_shot(req: ShotRegenerateRequest) -> Shot:
    """Re-plan one unlocked shot inside its fixed time slot and reference context."""

    story, bible, analysis, shot = req.story, req.visual_bible, req.analysis, req.shot
    instruction = req.instruction.strip()
    seed = sum(ord(char) for char in f"{shot.id}:{instruction}") + shot.order_index
    sections = sorted(analysis.sections, key=lambda item: item.start_time)
    events = sorted(story.events, key=lambda item: item.start_time)
    if not sections:
        raise ServiceError("INVALID_REQUEST", "音乐分析缺少段落，无法重生成镜头", 400)
    midpoint = (shot.start_time + shot.end_time) / 2
    section = next((item for item in sections if item.id == shot.music_section_id), None) or _section_at(sections, midpoint)
    event = next((item for item in events if item.id == shot.story_event_id), None) or _event_at(events, midpoint)
    locations = list(bible.location_bibles)
    valid_characters = {entry.id for entry in bible.character_bibles}
    if shot.characters and all(character in valid_characters for character in shot.characters):
        chars = list(shot.characters)
    elif bible.character_bibles:
        chars = [bible.character_bibles[seed % len(bible.character_bibles)].id]
    else:
        chars = []
    valid_locations = {entry.id for entry in locations}
    if shot.locations and all(location in valid_locations for location in shot.locations):
        chosen_locations = list(shot.locations)
    elif locations:
        chosen_locations = [locations[seed % len(locations)].id]
    else:
        chosen_locations = []
    size = _next_choice(["extreme_wide", "wide", "medium", "medium_close", "close_up", "detail"], shot.shot_size, seed)
    angle = _next_choice(["eye_level", "low_angle", "high_angle", "over_shoulder", "dutch_angle"], shot.camera_angle, seed)
    motion = _next_choice(["slow_push_in", "locked", "pan_left", "pan_right", "handheld_follow", "crane_up", "rack_focus"], shot.camera_motion, seed)
    strategy = _next_choice(["image_to_video", "still_with_motion", "keyframe_only"], shot.generation_strategy, seed)
    actions = [
        "脚步停在反光门前，手指在玻璃上留下一道短暂雾气",
        "人物从阴影里转身，衣角与光线同时改变方向",
        "俯身拾起遗落的旧物，视线在物件与远处之间移动",
        "穿过人群后停住，呼吸与背景鼓点逐渐重合",
        "抬头迎向逆光，眼神从犹疑转为确定",
        "把一封信缓缓放回原处，随后推开下一扇门",
    ]
    action = _next_choice(actions, shot.action, seed)
    if instruction:
        action = f"{action}；导演补充：{instruction}"
    composition = _composition(size, seed)
    emotion = (event.emotion if event and event.emotion.strip() else "") or ("明亮而坚定" if section.section_type in {"chorus", "outro"} else "克制内省")
    character_text = "，".join(entry.prompt for entry in bible.character_bibles if entry.id in chars)
    location = next((entry for entry in locations if entry.id in chosen_locations), None)
    description = f"{event.title if event else section.label}：{action}。镜头以{size}景别捕捉{section.label}段落的能量，并保持本镜头时间槽不变。"
    location_text = f"场景：{location.base_prompt}，{location.lighting}。" if location else "场景：沿用相邻镜头的主场景与光线。"
    image_prompt = f"{bible.global_prompt}。{character_text}。{location_text}动作：{action}。构图：{composition}；{size}景别，{angle}机位，电影画幅 16:9，主体清晰，环境叙事细节丰富。"
    video_prompt = f"{action}，摄影机{motion}，动作速度与 {analysis.bpm:.0f} BPM 的音乐呼吸一致；保持人物面部、服装与场景光线连续，不切镜，不生成文字。"
    return shot.model_copy(
        update={
            "title": f"{section.label} · {action[:10]}",
            "description": description,
            "shot_size": size,
            "camera_angle": angle,
            "camera_motion": motion,
            "characters": chars,
            "locations": chosen_locations,
            "action": action,
            "emotion": emotion,
            "composition": composition,
            "visual_description": description,
            "image_prompt": image_prompt,
            "video_prompt": video_prompt,
            "generation_strategy": strategy,
            "continuity_constraints": ["同一角色脸型、发型与服装配色", "主光方向承接相邻镜头", "屏幕运动方向匹配音乐重拍"],
            "status": "draft",
            "is_locked": False,
        }
    )
