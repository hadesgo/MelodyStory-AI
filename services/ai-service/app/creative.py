from __future__ import annotations

import math
import re
from collections import Counter

from .protocol import new_id
from .schemas import (
    ArtStyle,
    Character,
    MusicAnalysis,
    MusicMapping,
    Shot,
    SongSection,
    Story,
    StoryEvent,
    StoryGenerateRequest,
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


def generate_story(analysis: MusicAnalysis, req: StoryGenerateRequest, variant: int = 0) -> Story:
    sections = sorted(analysis.sections, key=lambda section: section.start_time)
    if not sections:
        sections = [SongSection(id=new_id(), section_type="full", label="全曲", start_time=0, end_time=analysis.duration, confidence=0.5, order_index=0, energy=0.5)]
    lyric_lines = [line.text for line in analysis.lyrics]
    keywords = _keywords(lyric_lines)
    motif = keywords[0][0] if keywords else ["潮汐", "旧站台", "回声", "未寄出的信"][variant % 4]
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
    theme = {"imagery_expansion": "记忆并非为了将人留在过去，而是让我们辨认出真正想去的方向。", "narrative_adaptation": "一次未完成的告别，只有在当事人愿意重新讲述时才会结束。", "symbolic_fable": "我们追逐的远方，往往一直住在被忽略的当下。"}[req.narrative_mode]
    supporting = f"与{companion_name}从并肩寻找到彼此坦白。" if len(characters) > 1 else "与旧物所承载的自己达成和解。"
    logline = f"一只承载「{motif}」的旧物，让{protagonist_name}走进记忆与现实的交界，在歌声里完成一次迟到但温柔的告别。"
    synopsis = f"{protagonist_name}过着秩序井然却总像缺少一格底片的生活。一次偶然，{('与' + companion_name)}循着「{motif}」留下的线索，来到一座收藏人们未竟心愿的旧站。每穿过一道门，歌词中的意象便在现实里浮现：雨、灯光、奔跑与沉默，都指向同一段被误读的往事。{supporting}当副歌再次响起，主角终于明白告别并不意味着遗忘。最后的回声里，主角没有回到过去，而是把过去带到了更远的未来。"
    return Story(
        id=new_id(), analysis_id=analysis.id, title=title, theme=theme, logline=logline, synopsis=synopsis,
        narrative_mode=req.narrative_mode, narrative_style=req.story_style, characters=characters, events=events,
        conflicts=["主角想保存记忆，却发现唯有改变与记忆的关系才能继续前行", "同行者对真相的沉默让信任出现裂缝"],
        turning_points=["旧物上出现不属于现在的日期", "副歌中的乐句让主角意识到记忆里的告别被自己误读了多年", "同行者坦白自己也曾是被这段记忆留下的人"],
        climax={"event_id": peak_event.id, "title": "灯光重新亮起", "description": "在音乐能量最强的段落，所有被回避的画面同时出现，主角做出主动选择。", "music_section_id": peak.id},
        ending={"type": req.story_options.ending_type, "title": "带着回声出发", "description": "旧站的门在身后合上，前方并非圆满的童话，而是一种清醒、明亮而自愿的继续。"},
        music_mapping=mappings,
    )


def generate_visual_bible(story: Story, req: VisualGenerateRequest) -> VisualBible:
    style_key = next((key for key in _STYLE_PALETTES if key in req.style.primary.lower()), "cinematic")
    palette = [{"hex": color, "name": name} for color, name in _STYLE_PALETTES[style_key]]
    locations_raw = [("旧站大厅", "废弃车站被改造成存放记忆的中转站", ["高窗", "悬挂的旧钟", "湿润地面倒影"]), ("雨夜长街", "霓虹被雨水揉开的城市边缘", ["玻璃橱窗", "远处的有轨电车", "手写路牌"]), ("屋顶花园", "可以看见整座城市呼吸的开阔屋顶", ["玻璃温室", "风中的白布", "落日轮廓"]), ("记忆放映室", "播放未完成记忆的小影院", ["旧式放映机", "浮动尘埃", "红色座椅"])]
    location_count = min(4, max(2, math.ceil(len(story.events) / 2)))
    locations = [{"id": new_id(), "name": raw[0], "description": raw[1], "motifs": raw[2], "lighting": "主光来自画外窗与实用光源，人物轮廓保持琥珀色边光", "base_prompt": f"{raw[1]}，{raw[2]}，雨夜与暖光并存"} for raw in locations_raw[:location_count]]
    characters = [{"id": char.id, "name": char.name, "role": char.role, "description": char.description, "appearance": char.appearance, "costume": char.costume, "locked_traits": ["face", "hairstyle", "costume_color"], "prompt": f"{char.name}，{char.description}，{'，'.join(char.appearance)}，{'，'.join(char.costume)}，保持同一张脸和服装材质"} for char in story.characters]
    props = [{"id": new_id(), "name": "开启的旧怀表", "description": "黄铜外壳带一道细划痕，表盖内侧刻着未完成日期", "continuity": ["始终由主角保管", "表盘停在 11:47"]}, {"id": new_id(), "name": "折射光的玻璃片", "description": "来自旧站窗上的不规则蓝色玻璃", "continuity": ["只折射暖色与青色两束光"]}]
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


def generate_storyboard(req: StoryboardGenerateRequest) -> Storyboard:
    story, bible, analysis = req.story, req.visual_bible, req.analysis
    assert story is not None and bible is not None and analysis is not None
    sections = sorted(analysis.sections, key=lambda item: item.start_time)
    events = sorted(story.events, key=lambda item: item.start_time)
    count = req.target_shot_count
    density_gap = {"slow": 10.0, "balanced": 6.0, "dynamic": 4.0}[req.shot_density]
    # Honor target count while gently preventing implausibly long shots on short excerpts.
    if analysis.duration / count > density_gap * 1.8:
        count = max(4, min(80, round(analysis.duration / density_gap)))
    beat_times = [beat.timestamp for beat in analysis.beats]
    bounds = [0.0]
    for index in range(1, count):
        target = analysis.duration * index / count
        if req.music_driven and beat_times:
            snapped = min(beat_times, key=lambda beat: abs(beat - target))
            if abs(snapped - target) <= min(0.6, analysis.duration / count * 0.28):
                target = snapped
        lower, upper = bounds[-1] + 0.45, analysis.duration - 0.45 * (count - index)
        bounds.append(max(lower, min(upper, target)))
    bounds.append(analysis.duration)
    sizes = ["extreme_wide", "wide", "medium", "medium_close", "close_up", "detail"]
    angles = ["eye_level", "low_angle", "high_angle", "over_shoulder", "dutch_angle"]
    motions = ["slow_push_in", "locked", "pan_left", "pan_right", "handheld_follow", "crane_up", "rack_focus"]
    strategies = ["image_to_video", "image_to_video", "still_with_motion", "keyframe_only"]
    shots: list[Shot] = []
    storyboard_id = new_id()
    characters = [entry["id"] for entry in bible.character_bibles]
    locations = [entry for entry in bible.location_bibles]
    for index in range(count):
        start, end = bounds[index], bounds[index + 1]
        midpoint = (start + end) / 2
        section = _section_at(sections, midpoint)
        event = next((item for item in events if item.start_time <= midpoint < item.end_time), events[-1] if events else None)
        location = locations[index % len(locations)] if locations else {"id": "", "name": "主场景", "base_prompt": "", "lighting": ""}
        chars = [characters[index % len(characters)]] if characters and index % 5 != 4 else []
        character_text = "，".join(entry["prompt"] for entry in bible.character_bibles if entry["id"] in chars)
        size, angle, motion = sizes[index % len(sizes)], angles[(index * 2) % len(angles)], motions[(index * 3) % len(motions)]
        if section.section_type == "chorus":
            size, motion = ("wide", "crane_up") if index % 3 == 0 else ("medium_close", "slow_push_in")
        action_pool = ["脚步停在一扇反光的玻璃门前", "手指抚过旧物边缘，抬头望向光源", "穿过人群，衣角被风与回声托起", "在空间中央转身，光线随动作改变方向", "拾起一张只写着半句话的纸页", "望向远处，眼底从犹疑变为笃定"]
        action = action_pool[(index + len(section.section_type)) % len(action_pool)]
        description = f"{event.title if event else section.label}：{action}。镜头以{size}景别捕捉{section.label}段落的能量，画面保留前一个镜头的运动方向。"
        image_prompt = f"{bible.global_prompt}。{character_text}。场景：{location['base_prompt']}，{location.get('lighting', '')}。动作：{action}。构图：{size}，{angle}，电影画幅 16:9，主体清晰，环境叙事细节丰富。"
        video_prompt = f"{action}，摄影机{motion}，动作速度与 {analysis.bpm:.0f} BPM 的音乐呼吸一致；保持人物面部、服装与场景光线连续，不切镜，不生成文字。"
        shots.append(Shot(id=new_id(), storyboard_id=storyboard_id, shot_code=f"S{index + 1:03d}", title=f"{section.label} · {action[:10]}", description=description, story_event_id=event.id if event else "", music_section_id=section.id, start_time=round(start, 3), end_time=round(end, 3), shot_size=size, camera_angle=angle, camera_motion=motion, characters=chars, locations=[location["id"]] if location["id"] else [], action=action, emotion="明亮而坚定" if section.section_type in {"chorus", "outro"} else "克制内省", visual_description=description, image_prompt=image_prompt, video_prompt=video_prompt, generation_strategy=strategies[index % len(strategies)], continuity_constraints=["同一角色脸型与服装配色", "主光方向承接上一镜头", "屏幕运动方向匹配音乐重拍"], order_index=index))
    return Storyboard(id=storyboard_id, story_id=story.id, visual_bible_id=bible.id, title=f"《{story.title}》视觉分镜", shots=shots, settings={"target_shot_count": count, "shot_density": req.shot_density, "music_driven": req.music_driven, "bpm": analysis.bpm})
