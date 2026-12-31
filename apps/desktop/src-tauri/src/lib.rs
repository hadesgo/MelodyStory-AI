#![cfg_attr(mobile, tauri::mobile_entry_point)]

mod commands;
mod database;
mod error;
mod models;
mod services;

fn data_root() -> std::path::PathBuf {
    if let Ok(explicit) = std::env::var("MELODYSTORY_DATA_DIR") {
        return explicit.into();
    }
    directories::BaseDirs::new()
        .map(|dirs| dirs.data_local_dir().join("MelodyStory"))
        .unwrap_or_else(|| std::path::PathBuf::from(".melodystory-data"))
}

pub fn run() {
    let state = services::initialize(data_root());
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(state)
        .invoke_handler(tauri::generate_handler![
            commands::project_create,
            commands::project_list,
            commands::project_open,
            commands::project_update,
            commands::project_delete,
            commands::project_close,
            commands::project_backup,
            commands::project_restore,
            commands::audio_import,
            commands::lyrics_import,
            commands::lyrics_get,
            commands::asset_path,
            commands::analysis_start,
            commands::story_generate,
            commands::story_update,
            commands::story_approve,
            commands::visual_generate,
            commands::visual_bible_update,
            commands::visual_bible_approve,
            commands::storyboard_generate,
            commands::storyboard_approve,
            commands::shot_update,
            commands::shot_image_generate,
            commands::shot_video_generate,
            commands::timeline_auto_build,
            commands::timeline_get,
            commands::timeline_save,
            commands::export_create,
            commands::task_list,
            commands::task_get,
            commands::task_cancel,
            commands::task_retry,
            commands::model_list,
            commands::system_resources,
            commands::service_status
        ])
        .run(tauri::generate_context!())
        .expect("failed to start MelodyStory AI");
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    use crate::models::{ProjectCreateInput, ProjectSettings};
    use crate::services::workflow;

    fn test_state(root: &std::path::Path) -> services::AppState {
        services::AppState {
            data_root: root.to_path_buf(),
            service: services::ServiceClient::new("http://127.0.0.1:9".into(), "test".into()),
            service_process: Arc::new(Mutex::new(None)),
            registry_lock: Arc::new(Mutex::new(())),
        }
    }

    #[test]
    fn default_data_root_has_product_name() {
        let root = data_root();
        assert!(
            root.to_string_lossy()
                .to_lowercase()
                .contains("melodystory")
                || root.to_string_lossy().contains(".melodystory")
        );
    }

    #[test]
    fn project_persists_survives_restart_and_restores_from_backup() {
        let directory = tempfile::tempdir().expect("temp directory");
        let state = test_state(directory.path());
        let created = services::create_project(
            &state,
            ProjectCreateInput {
                name: "回声车站".into(),
                description: Some("持久化测试".into()),
                project_path: None,
                settings: ProjectSettings::default(),
            },
        )
        .expect("create project");
        assert_eq!(created.name, "回声车站");
        assert_eq!(created.current_stage, "music");
        let root = services::project_path(&state, &created.id).expect("project path");
        assert!(root.join("database/project.db").is_file());
        assert!(root.join("source/audio").is_dir());
        assert!(root.join("renders").is_dir());

        workflow::import_lyrics(
            &state,
            &created.id,
            None,
            Some("[00:00.00]雨落在旧站台".into()),
        )
        .expect("import lyrics");
        assert!(
            workflow::get_lyrics(&state, &created.id).expect("read lyrics")["text"]
                .as_str()
                .unwrap_or_default()
                .contains("旧站台")
        );

        // A fresh AppState simulates closing and reopening the desktop process.
        let reopened = test_state(directory.path());
        let projects = services::list_projects(&reopened).expect("list projects");
        assert_eq!(projects.len(), 1);
        assert_eq!(projects[0].id, created.id);
        let detail =
            workflow::get_project_detail(&reopened, &created.id).expect("open persisted project");
        assert_eq!(detail["project"]["name"], "回声车站");
        assert!(detail["lyrics_text"]
            .as_str()
            .unwrap_or_default()
            .contains("旧站台"));

        let backup = workflow::backup_project(&reopened, &created.id).expect("backup");
        let backup_path = backup["backup_path"]
            .as_str()
            .expect("backup path")
            .to_string();
        assert!(std::path::Path::new(&backup_path).is_file());
        services::delete_project(&reopened, &created.id).expect("archive project");
        let restored = workflow::restore_project(&reopened, &backup_path).expect("restore backup");
        assert_eq!(restored["project_id"], created.id);
        let restored_detail =
            workflow::get_project_detail(&reopened, &created.id).expect("open restored project");
        assert_eq!(restored_detail["project"]["name"], "回声车站");
        assert!(restored_detail["lyrics_text"]
            .as_str()
            .unwrap_or_default()
            .contains("旧站台"));
    }

    #[test]
    fn nested_command_requests_match_the_typescript_contract() {
        let story: crate::models::StoryRequest = serde_json::from_value(serde_json::json!({
            "narrativeMode": "imagery_expansion",
            "storyStyle": "cinematic",
            "candidateCount": 2
        }))
        .expect("story request");
        assert_eq!(story.narrative_mode.as_deref(), Some("imagery_expansion"));
        assert_eq!(story.candidate_count, Some(2));

        let storyboard: crate::models::StoryboardRequest =
            serde_json::from_value(serde_json::json!({
                "targetShotCount": 40,
                "shotDensity": "balanced",
                "musicDriven": true
            }))
            .expect("storyboard request");
        assert_eq!(storyboard.target_shot_count, Some(40));
        assert_eq!(storyboard.music_driven, Some(true));

        let render: crate::models::RenderOptions = serde_json::from_value(serde_json::json!({
            "width": 1920,
            "height": 1080,
            "fps": 24,
            "outputName": "mv.mp4"
        }))
        .expect("render options");
        assert_eq!(render.output_name.as_deref(), Some("mv.mp4"));
    }

    #[test]
    fn timeline_subtitles_come_from_lyrics_and_render_only_the_subtitle_track() {
        let analysis = serde_json::json!({
            "lyrics": [
                {"text": "second line", "start_time": 12.0, "end_time": 15.0},
                {"text": "first line", "start_time": 1.0, "end_time": 4.0},
                {"text": "  ", "start_time": 5.0, "end_time": 6.0},
                {"text": "beyond song", "start_time": 40.0, "end_time": 45.0}
            ]
        });
        let clips = workflow::lyric_subtitle_clips(Some(&analysis), 30.0, "subtitle-track");
        assert_eq!(clips.len(), 2);
        assert_eq!(clips[0]["text"], "first line");
        assert_eq!(clips[1]["text"], "second line");
        assert_eq!(clips[0]["track_id"], "subtitle-track");

        let mut edited_clip = clips[0].clone();
        edited_clip["text"] = serde_json::json!("edited lyric");
        edited_clip["start_time"] = serde_json::json!(1.25);
        let timeline = serde_json::json!({
            "tracks": [
                {"track_type": "video", "clips": [{"text": "visual label", "start_time": 0.0, "end_time": 30.0}]},
                {"track_type": "subtitle", "muted": false, "clips": [edited_clip, clips[1].clone()]}
            ]
        });
        let payload = workflow::render_subtitle_payload(&timeline);
        assert_eq!(payload.len(), 2);
        assert_eq!(payload[0]["text"], "edited lyric");
        assert_eq!(payload[0]["start"], 1.25);
        assert!(payload.iter().all(|item| item["text"] != "visual label"));

        let muted = serde_json::json!({
            "tracks": [{"track_type": "subtitle", "muted": true, "clips": clips}]
        });
        assert!(workflow::render_subtitle_payload(&muted).is_empty());
    }
}
