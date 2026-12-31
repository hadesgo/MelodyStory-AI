use std::collections::HashSet;

use serde_json::{json, Value};

use crate::error::{CoreError, CoreResult};

use super::{workflow, AppState};

fn text(value: &Value, key: &str) -> String {
    value
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string()
}

fn boolean(value: &Value, key: &str) -> bool {
    value.get(key).and_then(Value::as_bool).unwrap_or(false)
}

fn contains_string(value: Option<&Value>, expected: &str) -> bool {
    value
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .any(|candidate| candidate == expected)
}

fn art_style_label(value: &Value) -> String {
    text(&value["art_style"], "primary")
}

struct Collector {
    nodes: Vec<Value>,
    seen: HashSet<(String, String)>,
}

impl Collector {
    fn new() -> Self {
        Self {
            nodes: Vec::new(),
            seen: HashSet::new(),
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn push(
        &mut self,
        node_type: &str,
        id: &str,
        label: String,
        reason: &str,
        depth: u8,
        locked: bool,
        shot_id: Option<&str>,
        asset_type: Option<&str>,
    ) {
        let key = (node_type.to_string(), id.to_string());
        if !self.seen.insert(key) {
            return;
        }
        self.nodes.push(json!({
            "id": id,
            "node_type": node_type,
            "label": label,
            "reason": reason,
            "depth": depth,
            "locked": locked,
            "shot_id": shot_id,
            "asset_type": asset_type
        }));
    }
}

fn shot_assets<'a>(detail: &'a Value, shot_id: &str) -> Vec<&'a Value> {
    detail["assets"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|asset| {
            asset["metadata"]["shot_id"].as_str() == Some(shot_id)
                && matches!(asset["asset_type"].as_str(), Some("image" | "video"))
        })
        .collect()
}

fn add_asset_nodes(collector: &mut Collector, detail: &Value, shot: &Value, depth: u8) {
    let shot_id = text(shot, "id");
    let locked = boolean(shot, "is_locked");
    for asset in shot_assets(detail, &shot_id) {
        let asset_type = text(asset, "asset_type");
        let role = if asset_type == "video" {
            "视频镜头"
        } else {
            "关键帧"
        };
        collector.push(
            "asset",
            &text(asset, "id"),
            format!("{} · {role}", text(shot, "shot_code")),
            if locked {
                "所属镜头已锁定；保留当前素材，除非你明确解锁并重新生成"
            } else {
                "构图或连续性依据已变化；可生成新素材，历史文件会继续保留"
            },
            depth,
            locked,
            Some(&shot_id),
            Some(&asset_type),
        );
    }
}

fn add_shot_downstream(collector: &mut Collector, detail: &Value, shots: &[&Value]) {
    for shot in shots {
        let locked = boolean(shot, "is_locked");
        let shot_id = text(shot, "id");
        collector.push(
            "shot",
            &shot_id,
            format!("{} · {}", text(shot, "shot_code"), text(shot, "title")),
            if locked {
                "镜头已锁定；增量任务会跳过它，保持已确认内容"
            } else {
                "镜头引用了发生变化的上游设定，建议复核提示词与画面"
            },
            1,
            locked,
            Some(&shot_id),
            Some("shot"),
        );
        add_asset_nodes(collector, detail, shot, 2);
    }

    let Some(timeline) = detail["timeline"].as_object() else {
        return;
    };
    let shot_ids: HashSet<&str> = shots
        .iter()
        .filter_map(|shot| shot["id"].as_str())
        .collect();
    let timeline_references_shot = timeline
        .get("tracks")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .flat_map(|track| track["clips"].as_array().into_iter().flatten())
        .filter_map(|clip| clip["shot_id"].as_str())
        .any(|shot_id| shot_ids.contains(shot_id));
    if timeline_references_shot {
        collector.push(
            "timeline",
            &text(&detail["timeline"], "id"),
            format!(
                "{} · v{}",
                text(&detail["timeline"], "name"),
                detail["timeline"]["version"].as_i64().unwrap_or(1)
            ),
            "时间轴仍引用旧素材；请先复核受影响镜头，再决定替换与重新导出",
            3,
            false,
            None,
            Some("timeline"),
        );
        add_render_nodes(collector, detail);
    }
}

fn add_render_nodes(collector: &mut Collector, detail: &Value) {
    for asset in detail["assets"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|asset| {
            asset["metadata"]["render"].as_bool() == Some(true)
                || text(asset, "relative_path")
                    .replace('\\', "/")
                    .starts_with("renders/")
        })
    {
        collector.push(
            "render",
            &text(asset, "id"),
            format!("成片 · {}", text(asset, "relative_path")),
            "成片基于旧内容生成；重新导出会写入新的渲染文件",
            4,
            false,
            None,
            Some("render"),
        );
    }
}

fn current_board_shots<'a>(detail: &'a Value, board_id: &str) -> Vec<&'a Value> {
    detail["shots"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|shot| text(shot, "storyboard_id") == board_id)
        .collect()
}

fn find_named<'a>(items: Option<&'a Value>, id: &str) -> Option<&'a Value> {
    items
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .find(|item| text(item, "id") == id)
}

/// Resolve the selected impact source against the persisted project snapshot.
pub fn analyze_impact(
    state: &AppState,
    project_id: &str,
    source_type: &str,
    source_id: Option<&str>,
) -> CoreResult<Value> {
    let detail = workflow::get_project_detail(state, project_id)?;
    build_impact_report(&detail, source_type, source_id)
}

pub fn build_impact_report(
    detail: &Value,
    source_type: &str,
    source_id: Option<&str>,
) -> CoreResult<Value> {
    let requested_id = source_id.map(str::trim).filter(|value| !value.is_empty());
    let singleton = |key: &str| -> CoreResult<&Value> {
        detail
            .get(key)
            .filter(|value| value.is_object())
            .ok_or(CoreError::NotFound)
    };
    let ensure_id = |value: &Value, fallback: &str| -> CoreResult<String> {
        let actual = text(value, fallback);
        if actual.is_empty() {
            return Err(CoreError::NotFound);
        }
        if requested_id.is_some_and(|id| id != actual) {
            return Err(CoreError::NotFound);
        }
        Ok(actual)
    };

    let mut collector = Collector::new();
    let (actual_id, source_label, source_locked) = match source_type {
        "analysis" => {
            let value = singleton("analysis")?;
            let id = ensure_id(value, "id")?;
            let analysis = value;
            if detail["story"].is_object() {
                if text(&detail["story"], "analysis_id") == id {
                    collector.push(
                        "story",
                        &text(&detail["story"], "id"),
                        format!("故事 · {}", text(&detail["story"], "title")),
                        "音乐段落、拍点或歌词变化后，故事的音乐映射与事件时间需要重新核对",
                        1,
                        boolean(&detail["story"], "is_locked"),
                        None,
                        Some("story"),
                    );
                    if detail["visual_bible"].is_object() {
                        collector.push(
                            "visual_bible",
                            &text(&detail["visual_bible"], "id"),
                            format!("视觉规范 · {}", art_style_label(&detail["visual_bible"])),
                            "视觉节奏与角色、场景锚点需要随新的叙事同步复核",
                            2,
                            boolean(&detail["visual_bible"], "is_locked"),
                            None,
                            Some("visual_bible"),
                        );
                    }
                    if detail["storyboard"].is_object() {
                        let board_id = text(&detail["storyboard"], "id");
                        collector.push(
                            "storyboard",
                            &board_id,
                            format!("分镜 · {}", text(&detail["storyboard"], "title")),
                            "镜头时间与拍点映射需要重新对齐",
                            3,
                            boolean(&detail["storyboard"], "is_locked"),
                            None,
                            Some("storyboard"),
                        );
                        let shots = current_board_shots(detail, &board_id);
                        add_shot_downstream(&mut collector, detail, &shots);
                    }
                }
            }
            (
                id,
                format!(
                    "音乐分析 · {} BPM · {} 段落",
                    analysis["bpm"],
                    analysis["sections"].as_array().map_or(0, Vec::len)
                ),
                false,
            )
        }
        "story" => {
            let value = singleton("story")?;
            let id = ensure_id(value, "id")?;
            if detail["visual_bible"].is_object() {
                collector.push(
                    "visual_bible",
                    &text(&detail["visual_bible"], "id"),
                    format!("视觉规范 · {}", art_style_label(&detail["visual_bible"])),
                    "故事角色、事件或主题已变化，视觉锚点需要重新核对",
                    1,
                    boolean(&detail["visual_bible"], "is_locked"),
                    None,
                    Some("visual_bible"),
                );
            }
            if detail["storyboard"].is_object() {
                let board_id = text(&detail["storyboard"], "id");
                collector.push(
                    "storyboard",
                    &board_id,
                    format!("分镜 · {}", text(&detail["storyboard"], "title")),
                    "分镜引用的故事事件、动作与情绪需要重新核对",
                    2,
                    boolean(&detail["storyboard"], "is_locked"),
                    None,
                    Some("storyboard"),
                );
                let shots = current_board_shots(detail, &board_id);
                add_shot_downstream(&mut collector, detail, &shots);
            }
            (
                id,
                format!("故事 · {}", text(value, "title")),
                boolean(value, "is_locked"),
            )
        }
        "character" => {
            let id = requested_id
                .ok_or_else(|| CoreError::Invalid("角色影响分析需要 character_id".into()))?;
            let story_character = find_named(detail["story"].get("characters"), id);
            let bible = detail.get("visual_bible").filter(|value| value.is_object());
            let bible_character =
                bible.and_then(|value| find_named(value.get("character_bibles"), id));
            let character = story_character
                .or(bible_character)
                .ok_or(CoreError::NotFound)?;
            if let Some(bible) = bible.filter(|_| bible_character.is_some()) {
                collector.push(
                    "character_bible",
                    id,
                    format!("角色设定 · {}", text(character, "name")),
                    "需要同步外貌、服装、锁定特征与角色提示词",
                    1,
                    boolean(bible, "is_locked"),
                    None,
                    Some("character_bible"),
                );
            }
            let board_id = detail["storyboard"]
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let shots: Vec<&Value> = current_board_shots(detail, board_id)
                .into_iter()
                .filter(|shot| contains_string(shot.get("characters"), id))
                .collect();
            add_shot_downstream(&mut collector, detail, &shots);
            (
                id.to_string(),
                format!("角色 · {}", text(character, "name")),
                false,
            )
        }
        "location" => {
            let id = requested_id
                .ok_or_else(|| CoreError::Invalid("场景影响分析需要 location_id".into()))?;
            let bible = detail.get("visual_bible").filter(|value| value.is_object());
            let bible_location =
                bible.and_then(|value| find_named(value.get("location_bibles"), id));
            let board_id = detail["storyboard"]
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let shot_reference = current_board_shots(detail, board_id)
                .into_iter()
                .find(|shot| contains_string(shot.get("locations"), id));
            let location = bible_location
                .or(shot_reference)
                .ok_or(CoreError::NotFound)?;
            if let Some(bible) = bible.filter(|_| bible_location.is_some()) {
                collector.push(
                    "location_bible",
                    id,
                    format!("场景设定 · {}", text(location, "name")),
                    "需要同步环境、材质、灯光与场景基础提示词",
                    1,
                    boolean(bible, "is_locked"),
                    None,
                    Some("location_bible"),
                );
            }
            let shots: Vec<&Value> = current_board_shots(detail, board_id)
                .into_iter()
                .filter(|shot| contains_string(shot.get("locations"), id))
                .collect();
            add_shot_downstream(&mut collector, detail, &shots);
            (
                id.to_string(),
                format!("场景 · {}", text(location, "name")),
                false,
            )
        }
        "story_event" => {
            let id = requested_id
                .ok_or_else(|| CoreError::Invalid("故事事件影响分析需要 event_id".into()))?;
            let story = singleton("story")?;
            let event = find_named(story.get("events"), id).ok_or(CoreError::NotFound)?;
            let board_id = detail["storyboard"]
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let shots: Vec<&Value> = current_board_shots(detail, board_id)
                .into_iter()
                .filter(|shot| text(shot, "story_event_id") == id)
                .collect();
            add_shot_downstream(&mut collector, detail, &shots);
            (
                id.to_string(),
                format!("故事事件 · {}", text(event, "title")),
                boolean(story, "is_locked"),
            )
        }
        "visual_bible" => {
            let value = singleton("visual_bible")?;
            let id = ensure_id(value, "id")?;
            if detail["storyboard"].is_object() {
                let board_id = text(&detail["storyboard"], "id");
                collector.push(
                    "storyboard",
                    &board_id,
                    format!("分镜 · {}", text(&detail["storyboard"], "title")),
                    "角色、场景与镜头提示词需要跟随视觉规范更新",
                    1,
                    boolean(&detail["storyboard"], "is_locked"),
                    None,
                    Some("storyboard"),
                );
                let shots = current_board_shots(detail, &board_id);
                add_shot_downstream(&mut collector, detail, &shots);
            }
            (
                id,
                format!("视觉规范 · {}", art_style_label(value)),
                boolean(value, "is_locked"),
            )
        }
        "storyboard" => {
            let value = singleton("storyboard")?;
            let id = ensure_id(value, "id")?;
            let shots = current_board_shots(detail, &id);
            add_shot_downstream(&mut collector, detail, &shots);
            (
                id,
                format!("分镜 · {}", text(value, "title")),
                boolean(value, "is_locked"),
            )
        }
        "shot" => {
            let id = requested_id
                .ok_or_else(|| CoreError::Invalid("镜头影响分析需要 shot_id".into()))?;
            let shot = detail["shots"]
                .as_array()
                .into_iter()
                .flatten()
                .find(|shot| text(shot, "id") == id)
                .ok_or(CoreError::NotFound)?;
            add_shot_downstream(&mut collector, detail, &[shot]);
            (
                id.to_string(),
                format!("镜头 {} · {}", text(shot, "shot_code"), text(shot, "title")),
                boolean(shot, "is_locked"),
            )
        }
        "timeline" => {
            let value = singleton("timeline")?;
            let id = ensure_id(value, "id")?;
            add_render_nodes(&mut collector, detail);
            (id, format!("时间轴 · {}", text(value, "name")), false)
        }
        other => {
            return Err(CoreError::Invalid(format!("不支持的影响源类型：{other}")));
        }
    };

    let affected = Value::Array(collector.nodes);
    let nodes = affected.as_array().map_or(&[][..], Vec::as_slice);
    let count_type = |node_type: &str| {
        nodes
            .iter()
            .filter(|node| node["node_type"].as_str() == Some(node_type))
            .count()
    };
    let timeline_affected = count_type("timeline") > 0;
    let selectable_shot_ids: Vec<String> = nodes
        .iter()
        .filter(|node| {
            node["node_type"].as_str() == Some("shot") && node["locked"].as_bool() == Some(false)
        })
        .filter_map(|node| node["id"].as_str().map(str::to_string))
        .collect();
    let locked = nodes
        .iter()
        .filter(|node| node["locked"].as_bool() == Some(true))
        .count();
    Ok(json!({
        "protocol_version": "v1",
        "source": {"type": source_type, "id": actual_id, "label": source_label, "locked": source_locked},
        "summary": {
            "total": nodes.len(),
            "shots": count_type("shot"),
            "assets": count_type("asset") + count_type("render"),
            "locked": locked,
            "timeline_affected": timeline_affected
        },
        "affected": affected,
        "selectable_shot_ids": selectable_shot_ids
    }))
}

/// Validate a selected batch and separate locked shots so callers can report them.
pub fn resolve_regeneration(
    report: &Value,
    requested: &[String],
) -> CoreResult<(Vec<String>, Vec<String>)> {
    if requested.is_empty() {
        return Err(CoreError::Invalid("请选择至少一个受影响镜头".into()));
    }
    let selectable: HashSet<&str> = report["selectable_shot_ids"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    let locked: HashSet<&str> = report["affected"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|node| {
            node["node_type"].as_str() == Some("shot") && node["locked"].as_bool() == Some(true)
        })
        .filter_map(|node| node["id"].as_str())
        .collect();
    let mut accepted = Vec::new();
    let mut skipped = Vec::new();
    let mut seen = HashSet::new();
    for shot_id in requested {
        if !seen.insert(shot_id.as_str()) {
            continue;
        }
        if selectable.contains(shot_id.as_str()) {
            accepted.push(shot_id.clone());
        } else if locked.contains(shot_id.as_str()) {
            skipped.push(shot_id.clone());
        } else {
            return Err(CoreError::Invalid(format!(
                "镜头 {shot_id} 不在本次影响范围内"
            )));
        }
    }
    Ok((accepted, skipped))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> Value {
        json!({
            "analysis": {"id": "a1", "bpm": 92, "sections": [{}]},
            "story": {
                "id": "st1", "analysis_id": "a1", "title": "回声", "is_locked": false,
                "characters": [{"id": "c1", "name": "林夏"}, {"id": "c2", "name": "闻舟"}],
                "events": [{"id": "e1", "title": "启程"}, {"id": "e2", "title": "转折"}]
            },
            "visual_bible": {
                "id": "v1", "story_id": "st1", "art_style": {"primary": "cinematic"}, "is_locked": false,
                "character_bibles": [{"id": "c1", "name": "林夏"}, {"id": "c2", "name": "闻舟"}],
                "location_bibles": [{"id": "l1", "name": "旧站"}]
            },
            "storyboard": {"id": "b1", "story_id": "st1", "visual_bible_id": "v1", "title": "分镜", "is_locked": false},
            "shots": [
                {"id": "s1", "storyboard_id": "b1", "shot_code": "S001", "title": "雨夜", "story_event_id": "e1", "characters": ["c1"], "locations": ["l1"], "is_locked": false},
                {"id": "s2", "storyboard_id": "b1", "shot_code": "S002", "title": "列车", "story_event_id": "e1", "characters": ["c2"], "locations": [], "is_locked": false},
                {"id": "s3", "storyboard_id": "b1", "shot_code": "S003", "title": "纸风车", "story_event_id": "e2", "characters": ["c2"], "locations": [], "is_locked": false},
                {"id": "s4", "storyboard_id": "b1", "shot_code": "S004", "title": "晨光", "story_event_id": "e2", "characters": ["c1"], "locations": ["l1"], "is_locked": true}
            ],
            "assets": [
                {"id": "a-img1", "asset_type": "image", "relative_path": "assets/generated/images/s1.png", "metadata": {"shot_id": "s1"}},
                {"id": "a-vid1", "asset_type": "video", "relative_path": "assets/generated/videos/s1.mp4", "metadata": {"shot_id": "s1"}},
                {"id": "a-img4", "asset_type": "image", "relative_path": "assets/generated/images/s4.png", "metadata": {"shot_id": "s4"}},
                {"id": "render1", "asset_type": "video", "relative_path": "renders/mv.mp4", "metadata": {}}
            ],
            "timeline": {
                "id": "t1", "name": "主时间轴", "version": 2, "status": "rendered",
                "tracks": [{"clips": [{"shot_id": "s1"}, {"shot_id": "s4"}]}]
            }
        })
    }

    #[test]
    fn character_impact_is_limited_to_referencing_shots_and_preserves_locked_nodes() {
        let report = build_impact_report(&fixture(), "character", Some("c1")).expect("impact");
        let nodes = report["affected"].as_array().expect("nodes");
        let shot_ids: Vec<&str> = nodes
            .iter()
            .filter(|node| node["node_type"] == "shot")
            .filter_map(|node| node["id"].as_str())
            .collect();
        assert_eq!(shot_ids, vec!["s1", "s4"]);
        assert_eq!(report["selectable_shot_ids"], json!(["s1"]));
        assert_eq!(report["summary"]["shots"], json!(2));
        assert_eq!(report["summary"]["assets"], json!(4));
        assert_eq!(report["summary"]["timeline_affected"], json!(true));
        let locked_asset = nodes
            .iter()
            .find(|node| node["id"] == "a-img4")
            .expect("locked asset");
        assert_eq!(locked_asset["locked"], json!(true));
        assert!(nodes
            .iter()
            .all(|node| node["id"] != "s2" && node["id"] != "s3"));
    }

    #[test]
    fn story_event_impact_follows_explicit_event_references() {
        let report = build_impact_report(&fixture(), "story_event", Some("e2")).expect("impact");
        let shot_ids: Vec<&str> = report["affected"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|node| node["node_type"] == "shot")
            .filter_map(|node| node["id"].as_str())
            .collect();
        assert_eq!(shot_ids, vec!["s3", "s4"]);
        assert_eq!(report["selectable_shot_ids"], json!(["s3"]));
    }

    #[test]
    fn regeneration_selection_rejects_unrelated_shots_and_reports_locked_ones() {
        let report = build_impact_report(&fixture(), "character", Some("c1")).expect("impact");
        let accepted = resolve_regeneration(&report, &["s1".into(), "s4".into(), "s1".into()])
            .expect("selection");
        assert_eq!(accepted, (vec!["s1".to_string()], vec!["s4".to_string()]));
        let rejected = resolve_regeneration(&report, &["s2".into()]).expect_err("unrelated shot");
        assert!(rejected.to_string().contains("不在本次影响范围内"));
    }
}
