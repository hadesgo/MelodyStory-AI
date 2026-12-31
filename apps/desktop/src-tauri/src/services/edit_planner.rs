use std::collections::HashSet;

use serde_json::{json, Value};

fn rounded(value: f64, digits: i32) -> f64 {
    let factor = 10_f64.powi(digits);
    (value * factor).round() / factor
}

fn transition_type(clip: &Value) -> &str {
    match clip["transition"]["type"].as_str().unwrap_or("cut") {
        "soft_cut" => "cut",
        value @ ("cut" | "dissolve" | "fade" | "wipe_left" | "slide_left") => value,
        _ => "cut",
    }
}

fn transition_duration(clip: &Value) -> f64 {
    if transition_type(clip) == "cut" {
        0.0
    } else {
        clip["transition"]["duration"]
            .as_f64()
            .unwrap_or(0.0)
            .max(0.0)
    }
}

fn section_kind(section: &Value) -> &str {
    section["section_type"].as_str().unwrap_or("verse")
}

fn recommendation(section: Option<&Value>) -> (&'static str, f64) {
    let kind = section.map(section_kind).unwrap_or("verse");
    let energy = section
        .and_then(|value| value["energy"].as_f64())
        .unwrap_or(0.5);
    match kind {
        "intro" | "outro" => ("fade", 1.0),
        "bridge" => ("dissolve", 1.0),
        "pre_chorus" => ("dissolve", 0.5),
        "chorus" => ("cut", 0.0),
        _ if energy < 0.34 => ("dissolve", 1.0),
        _ => ("cut", 0.0),
    }
}

fn transition_name(kind: &str) -> &'static str {
    match kind {
        "dissolve" => "叠化",
        "fade" => "淡化叠接",
        "wipe_left" => "左擦除",
        "slide_left" => "左滑入",
        _ => "硬切",
    }
}

fn section_at<'a>(sections: &'a [&'a Value], time: f64) -> Option<&'a Value> {
    sections
        .iter()
        .copied()
        .find(|section| {
            let start = section["start_time"].as_f64().unwrap_or(0.0);
            let end = section["end_time"].as_f64().unwrap_or(start);
            start <= time + 0.001 && time < end
        })
        .or_else(|| {
            sections.iter().copied().min_by(|left, right| {
                let left_distance = (left["start_time"].as_f64().unwrap_or(0.0) - time).abs();
                let right_distance = (right["start_time"].as_f64().unwrap_or(0.0) - time).abs();
                left_distance
                    .partial_cmp(&right_distance)
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
        })
}

/// Deterministic local edit advice. Suggestions never mutate the timeline and are
/// recomputed from the current clips and music analysis each time they are requested.
pub fn timeline_suggestions(
    timeline: &Value,
    analysis: Option<&Value>,
    locked_shots: &HashSet<String>,
) -> Value {
    let tracks = timeline["tracks"].as_array().cloned().unwrap_or_default();
    let Some(track) = tracks
        .iter()
        .find(|track| track["track_type"] == "video" && track["muted"] != true)
    else {
        return json!({
            "timeline_id": timeline["id"],
            "timeline_version": timeline["version"].as_i64().unwrap_or(0),
            "generator": "local-edit-planner-v1",
            "bpm": null,
            "summary": {"total": 0, "applicable": 0, "locked": 0},
            "suggestions": []
        });
    };

    let mut clips = track["clips"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|clip| clip["enabled"] != false)
        .collect::<Vec<_>>();
    clips.sort_by(|left, right| {
        left["start_time"]
            .as_f64()
            .partial_cmp(&right["start_time"].as_f64())
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    let bpm = analysis
        .and_then(|value| value["bpm"].as_f64())
        .filter(|value| (20.0..=300.0).contains(value));
    let beat_length = bpm.map(|value| 60.0 / value).unwrap_or(0.5);
    let beats = analysis
        .and_then(|value| value["beats"].as_array())
        .into_iter()
        .flatten()
        .filter_map(|beat| beat["timestamp"].as_f64().filter(|time| time.is_finite()))
        .collect::<Vec<_>>();
    let sections = analysis
        .and_then(|value| value["sections"].as_array())
        .into_iter()
        .flatten()
        .collect::<Vec<_>>();

    let track_locked = track["locked"].as_bool().unwrap_or(false);
    let mut suggestions = Vec::new();
    for (index, clip) in clips.iter().enumerate() {
        let clip_id = clip["id"].as_str().unwrap_or_default();
        let start = clip["start_time"].as_f64().unwrap_or(0.0);
        let end = clip["end_time"].as_f64().unwrap_or(start);
        let length = end - start;
        if clip_id.is_empty() || length <= 0.0 {
            continue;
        }
        let section = section_at(&sections, start);
        let (recommended_type, beat_units) = recommendation(section);
        let mut duration = 0.0;
        if recommended_type != "cut" {
            let mut limit = (length * 0.5).min(2.0);
            if index > 0 {
                limit = limit.min(start);
            }
            let target = (beat_length * beat_units).clamp(0.2, 2.0);
            let snapped = rounded((target.min(limit) * 20.0).round() / 20.0, 3);
            if snapped < 0.15 {
                continue;
            }
            duration = snapped;
        }

        if transition_type(clip) == recommended_type
            && (transition_duration(clip) - duration).abs() <= 0.051
        {
            continue;
        }
        let nearest_beat = beats
            .iter()
            .copied()
            .min_by(|left, right| {
                (left - start)
                    .abs()
                    .partial_cmp(&(right - start).abs())
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
            .filter(|beat| (beat - start).abs() <= beat_length * 0.75);
        let section_label = section
            .and_then(|value| value["label"].as_str())
            .map(str::trim)
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| section.map(section_kind).unwrap_or("音乐"));
        let energy = section
            .and_then(|value| value["energy"].as_f64())
            .unwrap_or(0.5);
        let beat_note = nearest_beat
            .map(|beat| format!("，起点距 {beat:.2}s 的拍点 {:.2}s", (beat - start).abs()))
            .unwrap_or_default();
        let section_phrase = if section_label.ends_with('段') {
            section_label.to_string()
        } else {
            format!("{section_label}段")
        };
        let reason = if recommended_type == "cut" {
            format!(
                "{section_phrase}（能量 {energy:.2}）{beat_note}，建议保持硬切，避免慢转场削弱节奏。"
            )
        } else {
            format!(
                "{section_phrase}（能量 {energy:.2}）{beat_note}，建议使用{} {duration:.2}s 衔接，转场长度按半拍网格计算。",
                transition_name(recommended_type)
            )
        };
        let shot_locked = clip["shot_id"]
            .as_str()
            .is_some_and(|shot_id| locked_shots.contains(shot_id));
        suggestions.push(json!({
            "id": format!("transition:{}:{}:{}", clip_id, recommended_type, (duration * 1000.0).round() as i64),
            "kind": "transition",
            "clip_id": clip_id,
            "track_id": track["id"],
            "title": format!("片段 {:02} · {}", index + 1, clip["text"].as_str().unwrap_or("画面")),
            "reason": reason,
            "beat_time": nearest_beat,
            "transition": {"type": recommended_type, "duration": duration},
            "locked": track_locked || clip["locked"] == true || shot_locked
        }));
    }

    let locked = suggestions
        .iter()
        .filter(|suggestion| suggestion["locked"] == true)
        .count();
    let total = suggestions.len();
    json!({
        "timeline_id": timeline["id"],
        "timeline_version": timeline["version"].as_i64().unwrap_or(0),
        "generator": "local-edit-planner-v1",
        "bpm": bpm,
        "summary": {"total": total, "applicable": total.saturating_sub(locked), "locked": locked},
        "suggestions": suggestions
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn timeline(clip_transition: Value) -> Value {
        json!({
            "id": "timeline-1",
            "version": 3,
            "tracks": [{
                "id": "video-1",
                "track_type": "video",
                "locked": false,
                "clips": [
                    {"id": "a", "shot_id": "shot-a", "start_time": 0.0, "end_time": 4.0, "text": "序曲", "transition": clip_transition, "locked": false},
                    {"id": "b", "shot_id": "shot-b", "start_time": 4.0, "end_time": 8.0, "text": "副歌", "transition": {"type": "cut", "duration": 0.0}, "locked": false},
                    {"id": "c", "shot_id": "shot-c", "start_time": 8.0, "end_time": 12.0, "text": "桥段", "transition": {"type": "cut", "duration": 0.0}, "locked": true}
                ]
            }]
        })
    }

    fn analysis() -> Value {
        json!({
            "bpm": 120.0,
            "beats": [
                {"timestamp": 0.0}, {"timestamp": 4.0}, {"timestamp": 8.0}
            ],
            "sections": [
                {"section_type": "intro", "label": "序曲", "start_time": 0.0, "end_time": 4.0, "energy": 0.25},
                {"section_type": "chorus", "label": "副歌", "start_time": 4.0, "end_time": 8.0, "energy": 0.92},
                {"section_type": "bridge", "label": "桥段", "start_time": 8.0, "end_time": 12.0, "energy": 0.38}
            ]
        })
    }

    #[test]
    fn recommends_beat_sized_transitions_and_respects_locks() {
        let result = timeline_suggestions(
            &timeline(json!({"type": "cut", "duration": 0.0})),
            Some(&analysis()),
            &HashSet::from(["shot-a".to_string()]),
        );
        assert_eq!(result["generator"], "local-edit-planner-v1");
        assert_eq!(
            result["summary"],
            json!({"total": 2, "applicable": 0, "locked": 2})
        );
        let suggestions = result["suggestions"].as_array().unwrap();
        assert_eq!(suggestions.len(), 2);
        assert_eq!(suggestions[0]["clip_id"], "a");
        assert_eq!(
            suggestions[0]["transition"],
            json!({"type": "fade", "duration": 0.5})
        );
        assert_eq!(suggestions[0]["beat_time"], 0.0);
        assert_eq!(suggestions[0]["locked"], true);
        assert_eq!(suggestions[1]["clip_id"], "c");
        assert_eq!(
            suggestions[1]["transition"],
            json!({"type": "dissolve", "duration": 0.5})
        );
        assert_eq!(suggestions[1]["locked"], true);
    }

    #[test]
    fn omits_recommendations_already_present_on_the_clip() {
        let applied = json!({"type": "fade", "duration": 0.5});
        let mut current = timeline(applied);
        current["tracks"][0]["clips"][2]["transition"] =
            json!({"type": "dissolve", "duration": 0.5});
        let result = timeline_suggestions(&current, Some(&analysis()), &HashSet::new());
        assert_eq!(result["summary"]["total"], 0);
        assert_eq!(result["suggestions"], json!([]));
    }
}
