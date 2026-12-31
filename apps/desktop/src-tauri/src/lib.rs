#![cfg_attr(mobile, tauri::mobile_entry_point)]

mod commands;
mod database;
mod error;
mod models;
mod services;

use tauri::Manager;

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
    let recovery_state = state.clone();
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(state)
        .setup(move |_app| {
            services::workflow::recover_pending_tasks(recovery_state.clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::project_create,
            commands::project_list,
            commands::project_registry_issues,
            commands::project_open,
            commands::project_update,
            commands::project_delete,
            commands::project_close,
            commands::version_list,
            commands::version_restore,
            commands::project_backup,
            commands::project_restore,
            commands::audio_import,
            commands::lyrics_import,
            commands::lyrics_get,
            commands::analysis_update,
            commands::asset_path,
            commands::reference_asset_import,
            commands::analysis_start,
            commands::story_generate,
            commands::story_rewrite,
            commands::story_update,
            commands::story_approve,
            commands::visual_generate,
            commands::visual_bible_update,
            commands::visual_bible_approve,
            commands::storyboard_generate,
            commands::storyboard_approve,
            commands::shot_regenerate,
            commands::shot_update,
            commands::shot_reorder,
            commands::shot_duplicate,
            commands::shot_delete,
            commands::shot_image_generate,
            commands::shot_video_generate,
            commands::generation_asset_review,
            commands::timeline_auto_build,
            commands::timeline_get,
            commands::timeline_suggest,
            commands::timeline_save,
            commands::export_create,
            commands::impact_analyze,
            commands::impact_regenerate,
            commands::task_list,
            commands::task_get,
            commands::task_logs,
            commands::task_cancel,
            commands::task_retry,
            commands::model_list,
            commands::model_get,
            commands::model_register,
            commands::model_update,
            commands::model_remove,
            commands::model_test,
            commands::model_capabilities,
            commands::model_load,
            commands::model_unload,
            commands::model_status,
            commands::system_resources,
            commands::service_status
        ])
        .build(tauri::generate_context!())
        .expect("failed to start MelodyStory AI");
    app.run(|handle, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            let state = handle.state::<services::AppState>();
            if let Ok(mut guard) = state.service_process.lock() {
                if let Some(child) = guard.as_mut() {
                    let _ = child.kill();
                    let _ = child.wait();
                }
            };
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    use crate::models::{ProjectCreateInput, ProjectSettings, ProjectUpdateInput};
    use crate::services::workflow;

    fn test_state(root: &std::path::Path) -> services::AppState {
        services::AppState {
            data_root: root.to_path_buf(),
            service: services::ServiceClient::new("http://127.0.0.1:9".into(), "test".into()),
            service_process: Arc::new(Mutex::new(None)),
            registry_lock: Arc::new(Mutex::new(())),
            project_io_lock: Arc::new(Mutex::new(())),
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
    fn tauri_manifest_version_matches_the_compiled_desktop_crate() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).expect("tauri config");
        assert_eq!(config["version"], env!("CARGO_PKG_VERSION"));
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

        // Keep a live connection open while backing up so the latest committed
        // change is still represented by WAL frames at snapshot time.
        let live_connection =
            services::project_connection(&reopened, &created.id).expect("live project connection");
        live_connection
            .execute(
                "UPDATE projects SET name='WAL 最新状态' WHERE id=?1",
                rusqlite::params![created.id],
            )
            .expect("write through WAL");
        let backup = workflow::backup_project(&reopened, &created.id).expect("backup");
        let backup_path = backup["backup_path"]
            .as_str()
            .expect("backup path")
            .to_string();
        assert!(std::path::Path::new(&backup_path).is_file());
        {
            let mut archive =
                zip::ZipArchive::new(std::fs::File::open(&backup_path).expect("open backup"))
                    .expect("zip backup");
            let mut manifest_text = String::new();
            let mut manifest_entry = archive.by_name("manifest.json").expect("backup manifest");
            std::io::Read::read_to_string(&mut manifest_entry, &mut manifest_text)
                .expect("read manifest");
            let manifest: serde_json::Value =
                serde_json::from_str(&manifest_text).expect("manifest json");
            assert_eq!(manifest["format"], "MelodyStoryBackup");
            assert_eq!(manifest["databaseSchemaVersion"], 2);
            assert!(manifest["files"]
                .as_array()
                .expect("manifest files")
                .iter()
                .any(|entry| entry["path"] == "database/project.db"));
        }
        drop(live_connection);
        services::delete_project(&reopened, &created.id).expect("archive project");
        let restored = workflow::restore_project(&reopened, &backup_path).expect("restore backup");
        assert_eq!(restored["project_id"], created.id);
        let restored_detail =
            workflow::get_project_detail(&reopened, &created.id).expect("open restored project");
        assert_eq!(restored_detail["project"]["name"], "WAL 最新状态");
        assert!(restored_detail["lyrics_text"]
            .as_str()
            .unwrap_or_default()
            .contains("旧站台"));
    }

    #[test]
    fn restore_rejects_backup_payload_that_does_not_match_its_manifest() {
        let directory = tempfile::tempdir().expect("temp directory");
        let state = test_state(directory.path());
        let project = services::create_project(
            &state,
            ProjectCreateInput {
                name: "完整性".into(),
                description: None,
                project_path: None,
                settings: ProjectSettings::default(),
            },
        )
        .expect("create project");
        let backup = workflow::backup_project(&state, &project.id).expect("backup");
        let backup_path =
            std::path::PathBuf::from(backup["backup_path"].as_str().expect("backup path"));
        let mut archive =
            zip::ZipArchive::new(std::fs::File::open(&backup_path).expect("open backup"))
                .expect("zip backup");
        let mut entries: Vec<(String, Vec<u8>)> = Vec::new();
        for index in 0..archive.len() {
            let mut entry = archive.by_index(index).expect("zip entry");
            let name = entry.name().expect("zip entry name").to_string();
            let mut bytes = Vec::new();
            std::io::Read::read_to_end(&mut entry, &mut bytes).expect("read entry");
            entries.push((name, bytes));
        }
        for (name, bytes) in &mut entries {
            if name == "manifest.json" {
                let mut manifest: serde_json::Value =
                    serde_json::from_slice(bytes).expect("manifest");
                let project_json = manifest["files"]
                    .as_array_mut()
                    .expect("files")
                    .iter_mut()
                    .find(|entry| entry["path"] == "project.json")
                    .expect("project.json entry");
                project_json["sha256"] = serde_json::json!("0".repeat(64));
                *bytes = serde_json::to_vec(&manifest).expect("tampered manifest");
            }
        }
        let tampered = directory.path().join("tampered.melodystory");
        let mut zip =
            zip::ZipWriter::new(std::fs::File::create(&tampered).expect("tampered archive"));
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        for (name, bytes) in entries {
            zip.start_file(name, options).expect("write entry");
            std::io::Write::write_all(&mut zip, &bytes).expect("write bytes");
        }
        zip.finish().expect("finish tampered archive");
        let error = workflow::restore_project(&state, &tampered.to_string_lossy())
            .expect_err("tampered backup must fail");
        assert!(error.to_string().contains("完整性校验失败"));
    }

    #[test]
    fn nested_command_requests_match_the_typescript_contract() {
        let story: crate::models::StoryRequest = serde_json::from_value(serde_json::json!({
            "narrativeMode": "imagery_expansion",
            "storyStyle": "cinematic",
            "candidateCount": 1,
            "storyOptions": {
                "endingType": "hopeful",
                "characterCount": "auto",
                "allowDialogue": false
            },
            "qualityTier": "standard",
            "maxCostUsd": 0.25
        }))
        .expect("story request");
        assert_eq!(story.narrative_mode.as_deref(), Some("imagery_expansion"));
        assert_eq!(story.candidate_count, Some(1));
        assert_eq!(story.quality_tier.as_deref(), Some("standard"));
        assert_eq!(story.max_cost_usd, Some(0.25));
        assert_eq!(
            story
                .story_options
                .as_ref()
                .and_then(|options| options.ending_type.as_deref()),
            Some("hopeful")
        );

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
    fn generation_routing_request_is_validated_and_persisted_for_recovery() {
        let directory = tempfile::tempdir().expect("temp directory");
        let state = test_state(directory.path());
        let project = services::create_project(
            &state,
            ProjectCreateInput {
                name: "路由参数".into(),
                description: None,
                project_path: None,
                settings: ProjectSettings::default(),
            },
        )
        .expect("create project");
        let connection = services::project_connection(&state, &project.id).expect("connection");
        connection
            .execute(
                "INSERT INTO audio_analyses(id,project_id,version,bpm,duration,analysis_json,status,created_at) VALUES('analysis-routing',?1,1,120,4,'{\"id\":\"analysis-routing\"}','ready','2026-12-31T00:00:00Z')",
                rusqlite::params![project.id],
            )
            .expect("analysis");
        drop(connection);

        let accepted = workflow::start_story(
            &state,
            &project.id,
            crate::models::StoryRequest {
                narrative_mode: None,
                story_style: None,
                candidate_count: None,
                story_options: None,
                model_id: None,
                quality_tier: Some("Standard".into()),
                max_cost_usd: Some(0.25),
            },
        )
        .expect("routed story task");
        let task_id = accepted["task_id"].as_str().expect("task id");
        let connection = services::project_connection(&state, &project.id).expect("connection");
        let (provider, model_id, parameters): (String, String, String) = connection
            .query_row(
                "SELECT provider,model_id,parameters_json FROM generation_tasks WHERE id=?1",
                rusqlite::params![task_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .expect("persisted parameters");
        assert_eq!(provider, "Model Router");
        assert_eq!(model_id, "auto:standard");
        let parameters: serde_json::Value = serde_json::from_str(&parameters).expect("json");
        assert_eq!(parameters["quality_tier"], "standard");
        assert_eq!(parameters["max_cost_usd"], 0.25);
        assert!(parameters["model_id"].is_null());

        let invalid_tier = workflow::start_story(
            &state,
            &project.id,
            crate::models::StoryRequest {
                narrative_mode: None,
                story_style: None,
                candidate_count: None,
                story_options: None,
                model_id: None,
                quality_tier: Some("ultra".into()),
                max_cost_usd: None,
            },
        )
        .expect_err("unknown quality tier");
        assert!(matches!(invalid_tier, crate::error::CoreError::Invalid(_)));

        let invalid_cost = workflow::start_story(
            &state,
            &project.id,
            crate::models::StoryRequest {
                narrative_mode: None,
                story_style: None,
                candidate_count: None,
                story_options: None,
                model_id: None,
                quality_tier: Some("draft".into()),
                max_cost_usd: Some(-0.01),
            },
        )
        .expect_err("negative cost cap");
        assert!(matches!(invalid_cost, crate::error::CoreError::Invalid(_)));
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

    #[test]
    fn remote_task_logs_are_synced_idempotently_and_read_in_order() {
        let directory = tempfile::tempdir().expect("temp directory");
        let state = test_state(directory.path());
        let project = services::create_project(
            &state,
            ProjectCreateInput {
                name: "任务日志".into(),
                description: None,
                project_path: None,
                settings: ProjectSettings::default(),
            },
        )
        .expect("create project");
        let connection = services::project_connection(&state, &project.id).expect("connection");
        connection
            .execute(
                "INSERT INTO generation_tasks(id,project_id,task_type,status,created_at) VALUES('local-task',?1,'image_generation','running','2026-12-31T00:00:00Z')",
                rusqlite::params![project.id],
            )
            .expect("insert task");
        let remote = serde_json::json!({
            "logs": [
                {"id": "remote-log-1", "level": "info", "message": "开始构图", "stage": "composing", "progress": 20, "created_at": "2026-12-31T00:00:01Z"},
                {"id": "remote-log-2", "level": "warning", "message": "等待写入", "stage": "saving", "progress": 80, "created_at": "2026-12-31T00:00:02Z"},
                {"id": "", "level": "info", "message": "忽略无效日志"},
                {"id": "remote-log-empty", "level": "info", "message": ""}
            ]
        });
        workflow::sync_remote_logs(&connection, "local-task", &remote);
        workflow::sync_remote_logs(&connection, "local-task", &remote);
        drop(connection);

        let reopened = test_state(directory.path());
        let logs = workflow::get_task_logs(&reopened, &project.id, "local-task").expect("logs");
        let entries = logs.as_array().expect("log array");
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0]["message"], "开始构图");
        assert_eq!(entries[0]["metadata"]["source"], "ai_service");
        assert_eq!(entries[0]["metadata"]["progress"], 20.0);
        assert_eq!(entries[1]["level"], "warning");
        assert!(workflow::get_task_logs(&reopened, &project.id, "missing").is_err());
    }

    #[test]
    fn pending_task_snapshots_restore_polling_inputs_after_reopen() {
        let directory = tempfile::tempdir().expect("temp directory");
        let state = test_state(directory.path());
        let project = services::create_project(
            &state,
            ProjectCreateInput {
                name: "任务恢复".into(),
                description: None,
                project_path: None,
                settings: ProjectSettings::default(),
            },
        )
        .expect("create project");
        let connection = services::project_connection(&state, &project.id).expect("connection");
        connection
            .execute(
                "INSERT INTO generation_tasks(id,project_id,shot_id,task_type,prompt,parameters_json,status,created_at) VALUES('queued-task',?1,'shot-1','image_generation','prompt','{\"project_id\":\"p\",\"shot_id\":\"shot-1\"}','queued','2026-12-31T00:00:00Z')",
                rusqlite::params![project.id],
            )
            .expect("insert queued task");
        connection
            .execute(
                "INSERT INTO generation_tasks(id,project_id,task_type,prompt,parameters_json,status,remote_task_id,created_at) VALUES('running-task',?1,'final_render','render','{}','running','remote-render','2026-12-31T00:00:01Z')",
                rusqlite::params![project.id],
            )
            .expect("insert running task");
        connection
            .execute(
                "INSERT INTO generation_tasks(id,project_id,task_type,status,created_at) VALUES('done-task',?1,'music_analysis','completed','2026-12-31T00:00:02Z')",
                rusqlite::params![project.id],
            )
            .expect("insert completed task");
        drop(connection);

        let reopened = test_state(directory.path());
        let pending = workflow::pending_task_snapshots(&reopened).expect("pending snapshots");
        assert_eq!(pending.len(), 2);
        assert_eq!(pending[0].id, "queued-task");
        assert_eq!(pending[0].shot_id.as_deref(), Some("shot-1"));
        assert_eq!(pending[0].parameters["project_id"], "p");
        assert_eq!(pending[0].remote_task_id, None);
        assert_eq!(pending[1].id, "running-task");
        assert_eq!(pending[1].remote_task_id.as_deref(), Some("remote-render"));
    }

    #[test]
    fn manual_analysis_calibration_updates_json_and_normalized_rows_atomically() {
        let directory = tempfile::tempdir().expect("temp directory");
        let state = test_state(directory.path());
        let project = services::create_project(
            &state,
            ProjectCreateInput {
                name: "分析校准".into(),
                description: None,
                project_path: None,
                settings: ProjectSettings::default(),
            },
        )
        .expect("create project");
        let analysis = serde_json::json!({
            "id": "analysis-calibrate", "audio_asset_id": "audio-1", "duration": 24.0, "bpm": 120.0,
            "key_signature": "unknown", "time_signature": "4/4", "confidence": 0.8,
            "beats": [], "sections": [{"id":"section-1","section_type":"verse","label":"主歌","start_time":0.0,"end_time":24.0,"confidence":0.7,"order_index":0,"energy":0.5}],
            "lyrics": [{"id":"line-1","line_index":0,"text":"旧歌词","start_time":0.0,"end_time":4.0,"section_id":"section-1","emotion":"neutral"}],
            "emotion_curve": [], "metadata": {"analyzer":"test"}
        });
        let connection = services::project_connection(&state, &project.id).expect("connection");
        connection
            .execute(
                "INSERT INTO audio_analyses(id,project_id,version,bpm,duration,key_signature,time_signature,analysis_json,status,created_at) VALUES('analysis-calibrate',?1,1,120,24,'unknown','4/4',?2,'ready','2026-12-31T00:00:00Z')",
                rusqlite::params![project.id, analysis.to_string()],
            )
            .expect("insert analysis");
        drop(connection);

        let calibrated = workflow::update_analysis(
            &state,
            &project.id,
            "analysis-calibrate",
            &serde_json::json!({
                "bpm": 86.5,
                "key_signature": "D minor",
                "sections": [
                    {"id":"section-1","section_type":"verse","label":"主歌","start_time":0.0,"end_time":12.0,"confidence":0.7,"order_index":0,"energy":0.5},
                    {"id":"section-2","section_type":"chorus","label":"副歌","start_time":12.0,"end_time":24.0,"confidence":0.9,"order_index":1,"energy":0.9}
                ],
                "beats": [
                    {"timestamp":0.5,"strength":0.8,"event_type":"downbeat"},
                    {"timestamp":1.0,"strength":0.6,"event_type":"beat"}
                ],
                "lyrics": [{"id":"line-1","line_index":0,"text":"校准后的歌词","start_time":1.0,"end_time":5.0,"section_id":"section-1","emotion":"明亮"}]
            }),
            "人工校准",
        )
        .expect("calibrate analysis");
        assert_eq!(calibrated["bpm"], 86.5);
        assert_eq!(calibrated["key_signature"], "D minor");
        assert_eq!(
            calibrated["metadata"]["manual_calibration"]["reason"],
            "人工校准"
        );
        let connection = services::project_connection(&state, &project.id).expect("connection");
        let version: i64 = connection
            .query_row(
                "SELECT version FROM audio_analyses WHERE id='analysis-calibrate'",
                [],
                |row| row.get(0),
            )
            .expect("version");
        assert_eq!(version, 2);
        let section_count: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM song_sections WHERE analysis_id='analysis-calibrate'",
                [],
                |row| row.get(0),
            )
            .expect("sections");
        let lyric: String = connection
            .query_row(
                "SELECT text FROM lyrics WHERE analysis_id='analysis-calibrate'",
                [],
                |row| row.get(0),
            )
            .expect("lyric");
        let beat_count: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM beat_events WHERE analysis_id='analysis-calibrate'",
                [],
                |row| row.get(0),
            )
            .expect("beats");
        assert_eq!(section_count, 2);
        assert_eq!(lyric, "校准后的歌词");
        assert_eq!(beat_count, 2);
        assert_eq!(calibrated["beats"][1]["beat_index"], 1);
        assert_eq!(calibrated["beats"][1]["bar_index"], 0);
        drop(connection);

        let invalid = workflow::update_analysis(
            &state,
            &project.id,
            "analysis-calibrate",
            &serde_json::json!({"sections": [
                {"id":"section-1","section_type":"verse","label":"主歌","start_time":0.0,"end_time":14.0,"confidence":0.7,"order_index":0,"energy":0.5},
                {"id":"section-2","section_type":"chorus","label":"副歌","start_time":13.0,"end_time":24.0,"confidence":0.9,"order_index":1,"energy":0.9}
            ]}),
            "错误校准",
        )
        .expect_err("overlap must be rejected");
        assert!(invalid.to_string().contains("连续且不能重叠"));

        let versions = workflow::list_versions(&state, &project.id, Some("music_analysis"))
            .expect("analysis history");
        let before_calibration = versions
            .as_array()
            .into_iter()
            .flatten()
            .find(|entry| entry["change_summary"] == "人工校准")
            .expect("pre-calibration snapshot");
        let restored = workflow::restore_version(
            &state,
            &project.id,
            before_calibration["id"].as_str().expect("version id"),
        )
        .expect("restore analysis");
        assert_eq!(restored["entity_type"], "music_analysis");
        assert_eq!(restored["version"], 3);
        assert_eq!(restored["entity"]["bpm"], 120.0);
        assert_eq!(restored["entity"]["beats"].as_array().unwrap().len(), 0);
        let connection = services::project_connection(&state, &project.id).expect("connection");
        let restored_beats: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM beat_events WHERE analysis_id='analysis-calibrate'",
                [],
                |row| row.get(0),
            )
            .expect("restored beats");
        let restored_lyric: String = connection
            .query_row(
                "SELECT text FROM lyrics WHERE analysis_id='analysis-calibrate'",
                [],
                |row| row.get(0),
            )
            .expect("restored lyric");
        assert_eq!(restored_beats, 0);
        assert_eq!(restored_lyric, "旧歌词");
    }

    #[test]
    fn full_story_and_visual_content_edits_sync_structured_and_relational_data() {
        let directory = tempfile::tempdir().expect("temp directory");
        let state = test_state(directory.path());
        let project = services::create_project(
            &state,
            ProjectCreateInput {
                name: "内容编辑".into(),
                description: None,
                project_path: None,
                settings: ProjectSettings::default(),
            },
        )
        .expect("create project");
        let story = serde_json::json!({
            "id":"story-edit","analysis_id":"analysis-1","version":1,"title":"旧故事","theme":"旧主题","logline":"旧一句话","synopsis":"旧梗概","narrative_mode":"imagery_expansion","narrative_style":"cinematic",
            "characters":[{"id":"character-1","name":"林夏","role":"主角","description":"旧描述","appearance":["黑发"],"personality":["克制"],"costume":["风衣"],"arc":"旧弧线"}],
            "events":[{"id":"event-1","title":"旧事件","description":"旧事件描述","event_type":"verse","start_time":0.0,"end_time":12.0,"order_index":0,"music_section_id":"section-1","emotion":"内省"}],
            "conflicts":["旧冲突"],"turning_points":["旧转折"],"climax":{"event_id":"event-1","title":"旧高潮","description":"旧高潮描述"},"ending":{"type":"flexible","title":"旧结局","description":"旧结局描述"},
            "music_mapping":[{"section_id":"section-1","story_event_id":"event-1","intensity":0.6,"visual_idea":"旧映射"}],"status":"draft","is_locked":false
        });
        let bible = serde_json::json!({
            "id":"bible-edit","story_id":"story-edit","version":1,"art_style":{"primary":"cinematic_anime","secondary":"cinematic","description":"旧风格"},
            "color_palette":[{"hex":"#102B3A","name":"深海蓝"}],"lighting_rules":["旧光"],"camera_rules":["旧镜头"],"texture_rules":["旧材质"],
            "character_bibles":[{"id":"character-1","name":"林夏","role":"主角","description":"旧角色","appearance":["黑发"],"costume":["风衣"],"prompt":"旧角色提示词"}],
            "location_bibles":[{"id":"location-1","name":"旧站","description":"旧场景","motifs":["雨"],"lighting":"暖光","base_prompt":"旧场景提示词"}],
            "prop_bibles":[{"id":"prop-1","name":"怀表","description":"旧道具","continuity":["旧锚点"]}],"global_prompt":"旧全局提示词","negative_prompt":"","consistency_level":"high","status":"draft","is_locked":false
        });
        let connection = services::project_connection(&state, &project.id).expect("connection");
        connection.execute("INSERT INTO stories(id,project_id,version,title,synopsis,theme,narrative_mode,story_json,status,is_locked,created_at,updated_at) VALUES('story-edit',?1,1,'旧故事','旧梗概','旧主题','imagery_expansion',?2,'draft',0,'2026-12-31T00:00:00Z','2026-12-31T00:00:00Z')", rusqlite::params![project.id, story.to_string()]).expect("insert story");
        connection.execute("INSERT INTO visual_bibles(id,project_id,version,art_style,color_palette_json,camera_style_json,lighting_style_json,global_prompt,bible_json,status,is_locked,created_at,updated_at) VALUES('bible-edit',?1,1,'cinematic_anime','[]','[]','[]','旧全局提示词',?2,'draft',0,'2026-12-31T00:00:00Z','2026-12-31T00:00:00Z')", rusqlite::params![project.id, bible.to_string()]).expect("insert visual");
        drop(connection);

        let updated_story = workflow::update_story(&state, &project.id, "story-edit", serde_json::json!({
            "title":"新故事","theme":"新主题","logline":"新一句话","synopsis":"新梗概",
            "characters":[{"id":"character-1","name":"林夏·新","role":"导演","description":"新人物描述","appearance":["银发","琥珀眼"],"personality":["勇敢"],"costume":["白色外套"],"arc":"新人物弧线"}],
            "events":[{"id":"event-1","title":"新事件","description":"新事件描述","event_type":"chorus","start_time":0.0,"end_time":12.0,"order_index":0,"music_section_id":"section-1","emotion":"明亮"}],
            "conflicts":["新冲突","第二冲突"],"turning_points":["新转折"],"climax":{"event_id":"event-1","title":"新高潮","description":"新高潮描述"},"ending":{"type":"hopeful","title":"新结局","description":"新结局描述"}
        }), "完整故事编辑").expect("update story content");
        assert_eq!(updated_story["characters"][0]["arc"], "新人物弧线");
        let connection = services::project_connection(&state, &project.id).expect("connection");
        let (name, arc): (String, String) = connection
            .query_row(
                "SELECT name,character_json FROM characters WHERE id='character-1'",
                [],
                |row| {
                    let raw: String = row.get(1)?;
                    let value: serde_json::Value = serde_json::from_str(&raw).unwrap_or_default();
                    Ok((
                        row.get(0)?,
                        value["arc"].as_str().unwrap_or_default().to_string(),
                    ))
                },
            )
            .expect("character row");
        let event_title: String = connection
            .query_row(
                "SELECT title FROM story_events WHERE id='event-1'",
                [],
                |row| row.get(0),
            )
            .expect("event row");
        assert_eq!(name, "林夏·新");
        assert_eq!(arc, "新人物弧线");
        assert_eq!(event_title, "新事件");
        drop(connection);

        let updated_bible = workflow::update_visual(&state, &project.id, "bible-edit", serde_json::json!({
            "art_style":{"primary":"cinematic_realism","secondary":"noir","description":"新风格"},"color_palette":[{"hex":"#112233","name":"新蓝"},{"hex":"#E7A544","name":"琥珀"}],
            "lighting_rules":["暖主光","冷轮廓光"],"camera_rules":["缓慢推近"],"texture_rules":["细颗粒"],
            "character_bibles":[{"id":"character-1","name":"林夏·视觉","role":"主角","description":"视觉角色描述","appearance":["银发"],"personality":["沉静","敏锐"],"costume":["白色外套"],"age_appearance":"二十多岁","hairstyle":["银发齐肩"],"body_features":["清瘦身形"],"emotional_expression":"克制的凝视","locked_traits":["face","hairstyle","costume_color"],"prompt":"新角色提示词","negative_prompt":"不要改变脸型","reference_asset_id":"reference-character"}],
            "location_bibles":[{"id":"location-1","name":"新站台","description":"新场景描述","motifs":["霓虹","雨水"],"lighting":"蓝色侧光","base_prompt":"新场景提示词","reference_asset_id":"reference-location"}],
            "prop_bibles":[{"id":"prop-1","name":"停摆怀表","description":"新道具描述","continuity":["停在11:47","由主角保管"]}],"global_prompt":"新全局提示词","negative_prompt":"低清晰度","consistency_level":"medium"
        }), "完整视觉编辑").expect("update visual content");
        assert_eq!(updated_bible["color_palette"].as_array().unwrap().len(), 2);
        let connection = services::project_connection(&state, &project.id).expect("connection");
        let (character_name, character_reference, character_json, personality): (String, Option<String>, String, String) = connection
            .query_row(
                "SELECT name,reference_asset_id,character_json,personality_json FROM characters WHERE id='character-1'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .expect("synced character");
        let (location_name, location_reference): (String, Option<String>) = connection
            .query_row(
                "SELECT name,reference_asset_id FROM locations WHERE id='location-1'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("synced location");
        let (art_style, palette, lighting): (String, String, String) = connection
            .query_row(
                "SELECT art_style,color_palette_json,lighting_style_json FROM visual_bibles WHERE id='bible-edit'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .expect("projected visual columns");
        assert_eq!(character_name, "林夏·视觉");
        assert_eq!(character_reference.as_deref(), Some("reference-character"));
        let character_payload: serde_json::Value =
            serde_json::from_str(&character_json).expect("character json");
        assert_eq!(character_payload["age_appearance"], "二十多岁");
        assert_eq!(
            character_payload["hairstyle"],
            serde_json::json!(["银发齐肩"])
        );
        assert_eq!(
            character_payload["body_features"],
            serde_json::json!(["清瘦身形"])
        );
        assert_eq!(character_payload["negative_prompt"], "不要改变脸型");
        assert!(personality.contains("敏锐"));
        assert_eq!(location_name, "新站台");
        assert_eq!(location_reference.as_deref(), Some("reference-location"));
        assert_eq!(art_style, "cinematic_realism");
        assert!(palette.contains("#112233"));
        assert!(lighting.contains("暖主光"));
        drop(connection);
        let removed_character = workflow::update_story(
            &state,
            &project.id,
            "story-edit",
            serde_json::json!({"characters": []}),
            "尝试删除仍被引用的角色",
        )
        .expect_err("stable character IDs cannot be removed");
        assert!(matches!(
            removed_character,
            crate::error::CoreError::Invalid(_)
        ));
        let removed_location = workflow::update_visual(
            &state,
            &project.id,
            "bible-edit",
            serde_json::json!({"location_bibles": []}),
            "尝试删除仍被引用的场景",
        )
        .expect_err("stable location IDs cannot be removed");
        assert!(matches!(
            removed_location,
            crate::error::CoreError::Invalid(_)
        ));
    }

    #[test]
    fn reference_images_are_copied_versioned_backed_up_and_respect_visual_lock() {
        let directory = tempfile::tempdir().expect("temp directory");
        let state = test_state(directory.path());
        let project = services::create_project(
            &state,
            ProjectCreateInput {
                name: "参考资产".into(),
                description: None,
                project_path: None,
                settings: ProjectSettings::default(),
            },
        )
        .expect("create project");
        let root = services::project_path(&state, &project.id).expect("project path");
        assert!(root.join("assets/references/characters").is_dir());
        let connection = services::project_connection(&state, &project.id).expect("connection");
        let bible = serde_json::json!({
            "id": "bible-ref", "story_id": "story-ref", "version": 1, "art_style": {"primary": "cinematic"},
            "character_bibles": [{"id": "character-1", "name": "林夏"}],
            "location_bibles": [{"id": "location-1", "name": "旧站"}],
            "is_locked": false, "status": "draft"
        });
        let stamp = "2026-12-31T00:00:00.000Z";
        connection
            .execute(
                "INSERT INTO characters(id,project_id,name) VALUES('character-1',?1,'林夏')",
                rusqlite::params![project.id],
            )
            .expect("insert character");
        connection
            .execute(
                "INSERT INTO locations(id,project_id,name) VALUES('location-1',?1,'旧站')",
                rusqlite::params![project.id],
            )
            .expect("insert location");
        connection
            .execute(
                "INSERT INTO visual_bibles(id,project_id,version,art_style,color_palette_json,camera_style_json,lighting_style_json,global_prompt,bible_json,status,is_locked,created_at,updated_at) VALUES('bible-ref',?1,1,'cinematic','[]','[]','[]','',?2,'draft',0,?3,?3)",
                rusqlite::params![project.id, bible.to_string(), stamp],
            )
            .expect("insert visual bible");
        drop(connection);

        let incoming = directory.path().join("incoming");
        std::fs::create_dir_all(&incoming).expect("incoming directory");
        let disguised = incoming.join("not-an-image.png");
        std::fs::write(&disguised, b"plain text").expect("invalid image source");
        let invalid_image = workflow::import_reference_asset(
            &state,
            &project.id,
            "character",
            "character-1",
            disguised.to_str().expect("path"),
        )
        .expect_err("invalid image signature");
        assert!(matches!(invalid_image, crate::error::CoreError::File(_)));
        let character_source = incoming.join("linxia.png");
        std::fs::write(&character_source, b"\x89PNG\r\n\x1a\nportrait-bytes")
            .expect("character source");
        let imported = workflow::import_reference_asset(
            &state,
            &project.id,
            "character",
            "character-1",
            character_source.to_str().expect("path"),
        )
        .expect("import character reference");
        assert_eq!(imported["visual_bible_version"], 2);
        assert!(imported["relative_path"]
            .as_str()
            .unwrap_or_default()
            .starts_with("assets/references/characters/character-1_"));
        assert_eq!(
            std::fs::read(root.join(imported["relative_path"].as_str().unwrap()))
                .expect("copied image"),
            b"\x89PNG\r\n\x1a\nportrait-bytes"
        );
        let detail = workflow::get_project_detail(&state, &project.id).expect("detail");
        assert_eq!(detail["visual_bible"]["version"], 2);
        assert_eq!(
            detail["visual_bible"]["character_bibles"][0]["reference_asset_id"],
            imported["id"]
        );
        assert!(detail["assets"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|asset| asset["id"] == imported["id"]
                && asset["metadata"]["role"] == "character_reference"));

        let invalid = workflow::import_reference_asset(
            &state,
            &project.id,
            "character",
            "../unknown",
            character_source.to_str().expect("path"),
        )
        .expect_err("unknown entity");
        assert!(matches!(invalid, crate::error::CoreError::NotFound));

        let connection = services::project_connection(&state, &project.id).expect("connection");
        connection
            .execute(
                "UPDATE visual_bibles SET is_locked=1 WHERE id='bible-ref'",
                [],
            )
            .expect("lock bible");
        drop(connection);
        let location_source = incoming.join("station.webp");
        std::fs::write(&location_source, b"RIFF\0\0\0\0WEBPlocation-bytes")
            .expect("location source");
        let locked = workflow::import_reference_asset(
            &state,
            &project.id,
            "location",
            "location-1",
            location_source.to_str().expect("path"),
        )
        .expect_err("locked bible");
        assert!(matches!(locked, crate::error::CoreError::Locked));

        let connection = services::project_connection(&state, &project.id).expect("connection");
        connection
            .execute(
                "UPDATE visual_bibles SET is_locked=0 WHERE id='bible-ref'",
                [],
            )
            .expect("unlock bible");
        drop(connection);
        let location = workflow::import_reference_asset(
            &state,
            &project.id,
            "location",
            "location-1",
            location_source.to_str().expect("path"),
        )
        .expect("import location reference");
        assert_eq!(location["visual_bible_version"], 3);
        assert!(location["relative_path"]
            .as_str()
            .unwrap_or_default()
            .starts_with("assets/references/locations/location-1_"));

        let backup = workflow::backup_project(&state, &project.id).expect("backup");
        let backup_file =
            std::fs::File::open(backup["backup_path"].as_str().unwrap()).expect("zip");
        let mut archive = zip::ZipArchive::new(backup_file).expect("archive");
        let names: Vec<String> = (0..archive.len())
            .filter_map(|index| {
                archive
                    .by_index(index)
                    .ok()
                    .and_then(|entry| entry.name().map(|name| name.to_string()).ok())
            })
            .collect();
        assert!(names.contains(&imported["relative_path"].as_str().unwrap().to_string()));
        assert!(names.contains(&location["relative_path"].as_str().unwrap().to_string()));

        let connection = crate::database::open_project_database(&root.join("database/project.db"))
            .expect("database for regeneration");
        let regenerated = serde_json::json!({
            "id": "bible-ref-2", "story_id": "story-ref", "version": 1,
            "art_style": {"primary": "cinematic"}, "color_palette": [], "camera_rules": [], "lighting_rules": [], "global_prompt": "",
            "character_bibles": [{"id": "character-1", "name": "林夏"}],
            "location_bibles": [{"id": "location-1", "name": "旧站"}]
        });
        workflow::apply_visual_bible(
            &connection,
            &project.id,
            &regenerated,
            "2027-01-01T00:00:00.000Z",
        )
        .expect("apply regenerated visual bible");
        drop(connection);
        let regenerated_detail = workflow::get_project_detail(&state, &project.id).expect("detail");
        assert_eq!(regenerated_detail["visual_bible"]["version"], 4);
        assert_eq!(
            regenerated_detail["visual_bible"]["character_bibles"][0]["reference_asset_id"],
            imported["id"]
        );
        assert_eq!(
            regenerated_detail["visual_bible"]["location_bibles"][0]["reference_asset_id"],
            location["id"]
        );
        let visual_versions = workflow::list_versions(&state, &project.id, Some("visual_bible"))
            .expect("visual versions");
        let regenerated_version = visual_versions
            .as_array()
            .into_iter()
            .flatten()
            .find(|entry| entry["entity_id"] == "bible-ref-2")
            .expect("regenerated visual snapshot");
        let restored_visual = workflow::restore_version(
            &state,
            &project.id,
            regenerated_version["id"]
                .as_str()
                .expect("visual version id"),
        )
        .expect("restore visual bible");
        assert_eq!(restored_visual["version"], 5);
        let restored_detail = workflow::get_project_detail(&state, &project.id).expect("detail");
        assert_eq!(
            restored_detail["visual_bible"]["character_bibles"][0]["reference_asset_id"],
            imported["id"]
        );
        assert_eq!(
            restored_detail["visual_bible"]["location_bibles"][0]["reference_asset_id"],
            location["id"]
        );
    }

    #[test]
    fn version_history_restores_a_story_as_a_new_draft_and_requires_unlock() {
        let directory = tempfile::tempdir().expect("temp directory");
        let state = test_state(directory.path());
        let project = services::create_project(
            &state,
            ProjectCreateInput {
                name: "故事恢复".into(),
                description: None,
                project_path: None,
                settings: ProjectSettings::default(),
            },
        )
        .expect("create project");
        let story = serde_json::json!({
            "id": "story-restore", "analysis_id": "analysis-1", "version": 1, "title": "第一版",
            "theme": "主题", "logline": "旧故事", "synopsis": "第一版梗概", "narrative_mode": "imagery_expansion", "narrative_style": "cinematic",
            "characters": [], "events": [], "conflicts": [], "turning_points": [], "climax": {}, "ending": {}, "music_mapping": [], "status": "draft", "is_locked": false
        });
        let connection = services::project_connection(&state, &project.id).expect("connection");
        connection
            .execute(
                "INSERT INTO stories(id,project_id,version,title,synopsis,theme,narrative_mode,story_json,status,is_locked,created_at,updated_at) VALUES('story-restore',?1,1,'第一版','第一版梗概','主题','imagery_expansion',?2,'draft',0,'2026-12-31T00:00:00Z','2026-12-31T00:00:00Z')",
                rusqlite::params![project.id, story.to_string()],
            )
            .expect("insert story");
        drop(connection);

        workflow::update_story(
            &state,
            &project.id,
            "story-restore",
            serde_json::json!({"title": "第二版", "logline": "新故事"}),
            "手动修改故事",
        )
        .expect("first edit");
        workflow::approve_story(&state, &project.id, "story-restore", "确认").expect("approve");
        let versions =
            workflow::list_versions(&state, &project.id, Some("story")).expect("versions");
        let original = versions
            .as_array()
            .into_iter()
            .flatten()
            .find(|entry| entry["snapshot"]["title"] == "第一版")
            .expect("original snapshot");
        let original_id = original["id"].as_str().expect("snapshot id");
        let locked = workflow::restore_version(&state, &project.id, original_id)
            .expect_err("locked story cannot be replaced");
        assert!(matches!(locked, crate::error::CoreError::Locked));

        workflow::update_story(
            &state,
            &project.id,
            "story-restore",
            serde_json::json!({"is_locked": false}),
            "解锁故事",
        )
        .expect("unlock");
        let restored =
            workflow::restore_version(&state, &project.id, original_id).expect("restore story");
        assert_eq!(restored["entity"]["title"], "第一版");
        assert_eq!(restored["entity"]["status"], "draft");
        assert_eq!(restored["entity"]["is_locked"], false);
        assert_eq!(restored["version"], 5);
        let detail = workflow::get_project_detail(&state, &project.id).expect("detail");
        assert_eq!(detail["story"]["title"], "第一版");
        assert_eq!(detail["story"]["version"], 5);
        let history = workflow::list_versions(&state, &project.id, Some("story"))
            .expect("history after restore");
        assert!(history.as_array().expect("history array").len() >= 4);
        assert!(history
            .as_array()
            .into_iter()
            .flatten()
            .any(|entry| entry["change_summary"] == "恢复历史版本前自动保存当前故事"));
    }

    #[test]
    fn version_history_restores_shots_and_timeline_children() {
        let directory = tempfile::tempdir().expect("temp directory");
        let state = test_state(directory.path());
        let project = services::create_project(
            &state,
            ProjectCreateInput {
                name: "剪辑恢复".into(),
                description: None,
                project_path: None,
                settings: ProjectSettings::default(),
            },
        )
        .expect("create project");
        let stamp = "2026-12-31T00:00:00.000Z";
        let shot = serde_json::json!({
            "id": "shot-r", "storyboard_id": "board-r", "shot_code": "S001", "title": "第一镜", "description": "", "story_event_id": "",
            "start_time": 0, "end_time": 2, "shot_type": "narrative", "shot_size": "wide", "camera_angle": "eye_level", "camera_motion": "locked",
            "action": "动作", "emotion": "平静", "visual_description": "", "image_prompt": "", "video_prompt": "", "generation_strategy": "image_to_video",
            "characters": ["character-1"], "locations": ["location-1"], "continuity_constraints": [], "order_index": 0, "status": "draft", "is_locked": false
        });
        let old_timeline = serde_json::json!({
            "id": "timeline-r", "project_id": project.id, "version": 1, "name": "旧时间轴", "duration": 2, "fps": 24, "width": 1920, "height": 1080, "status": "draft",
            "tracks": [{"id": "track-old", "name": "旧画面", "track_type": "video", "muted": false, "locked": false, "clips": [{"id": "clip-old", "track_id": "track-old", "start_time": 0, "end_time": 2, "source_start": 0, "source_end": 2, "text": "旧片段", "locked": false}]}]
        });
        let connection = services::project_connection(&state, &project.id).expect("connection");
        connection.execute("INSERT INTO storyboards(id,project_id,version,title,status,settings_json,storyboard_json,is_locked,created_at,updated_at) VALUES('board-r',?1,1,'分镜','draft','{}','{}',0,?2,?2)", rusqlite::params![project.id, stamp]).expect("insert storyboard");
        connection.execute("INSERT INTO characters(id,project_id,name,character_json) VALUES('character-1',?1,'角色','{}')", rusqlite::params![project.id]).expect("insert character");
        connection.execute("INSERT INTO locations(id,project_id,name,location_json) VALUES('location-1',?1,'场景','{}')", rusqlite::params![project.id]).expect("insert location");
        connection.execute("INSERT INTO shots(id,storyboard_id,shot_code,title,description,start_time,end_time,shot_type,shot_size,camera_angle,camera_motion,action_json,emotion_json,visual_prompt,video_prompt,generation_strategy,order_index,status,is_locked,shot_json) VALUES('shot-r','board-r','S001','第一镜','',0,2,'narrative','wide','eye_level','locked','{}','{}','','','image_to_video',0,'draft',0,?1)", rusqlite::params![shot.to_string()]).expect("insert shot");
        connection.execute("INSERT INTO timelines(id,project_id,version,name,duration,fps,width,height,timeline_json,status,created_at,updated_at) VALUES('timeline-r',?1,1,'旧时间轴',2,24,1920,1080,?2,'draft',?3,?3)", rusqlite::params![project.id, old_timeline.to_string(), stamp]).expect("insert timeline");
        drop(connection);

        workflow::update_shot(
            &state,
            &project.id,
            "shot-r",
            serde_json::json!({"title": "第二镜", "locations": []}),
            "修改镜头",
        )
        .expect("update shot");
        workflow::update_shot(
            &state,
            &project.id,
            "shot-r",
            serde_json::json!({"is_locked": true}),
            "锁定镜头",
        )
        .expect("lock shot");
        let shot_version =
            workflow::list_versions(&state, &project.id, Some("shot")).expect("shot versions");
        let original_shot = shot_version
            .as_array()
            .into_iter()
            .flatten()
            .find(|entry| entry["snapshot"]["title"] == "第一镜")
            .expect("original shot snapshot");
        let original_shot_id = original_shot["id"].as_str().expect("version id");
        assert!(matches!(
            workflow::restore_version(&state, &project.id, original_shot_id),
            Err(crate::error::CoreError::Locked)
        ));
        workflow::update_shot(
            &state,
            &project.id,
            "shot-r",
            serde_json::json!({"is_locked": false}),
            "解锁镜头",
        )
        .expect("unlock shot");
        let restored_shot =
            workflow::restore_version(&state, &project.id, original_shot_id).expect("restore shot");
        assert_eq!(restored_shot["entity"]["title"], "第一镜");
        assert_eq!(restored_shot["entity"]["is_locked"], false);
        let restored_detail = workflow::get_project_detail(&state, &project.id).expect("detail");
        assert_eq!(restored_detail["shots"][0]["title"], "第一镜");
        let connection = services::project_connection(&state, &project.id).expect("connection");
        let location_count: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM shot_locations WHERE shot_id='shot-r'",
                [],
                |row| row.get(0),
            )
            .expect("location references");
        assert_eq!(location_count, 1);
        drop(connection);

        let mut edited_timeline = old_timeline.clone();
        edited_timeline["name"] = serde_json::json!("新时间轴");
        edited_timeline["tracks"][0]["name"] = serde_json::json!("新画面");
        edited_timeline["tracks"][0]["clips"][0]["id"] = serde_json::json!("clip-new");
        workflow::save_timeline(&state, &project.id, edited_timeline).expect("save timeline");
        let timeline_versions = workflow::list_versions(&state, &project.id, Some("timeline"))
            .expect("timeline versions");
        let original_timeline = timeline_versions
            .as_array()
            .into_iter()
            .flatten()
            .find(|entry| entry["snapshot"]["name"] == "旧时间轴")
            .expect("original timeline snapshot");
        let original_timeline_id = original_timeline["id"]
            .as_str()
            .expect("timeline version id");
        let restored_timeline =
            workflow::restore_version(&state, &project.id, original_timeline_id)
                .expect("restore timeline");
        assert_eq!(restored_timeline["entity"]["name"], "旧时间轴");
        assert_eq!(restored_timeline["version"], 3);
        let current_timeline = workflow::get_timeline(&state, &project.id).expect("timeline");
        assert_eq!(current_timeline["name"], "旧时间轴");
        assert_eq!(current_timeline["tracks"][0]["clips"][0]["id"], "clip-old");
    }

    #[test]
    fn storyboard_workspace_reorders_duplicates_and_deletes_without_breaking_coverage() {
        let directory = tempfile::tempdir().expect("temp directory");
        let state = test_state(directory.path());
        let project = services::create_project(
            &state,
            ProjectCreateInput {
                name: "分镜工作台".into(),
                description: None,
                project_path: None,
                settings: ProjectSettings::default(),
            },
        )
        .expect("create project");
        let stamp = "2026-12-31T00:00:00.000Z";
        let connection = services::project_connection(&state, &project.id).expect("connection");
        connection.execute("INSERT INTO storyboards(id,project_id,version,title,status,settings_json,storyboard_json,is_locked,created_at,updated_at) VALUES('board-edit',?1,1,'可编辑分镜','approved','{}','{}',1,?2,?2)", rusqlite::params![project.id, stamp]).expect("insert storyboard");
        connection.execute("INSERT INTO characters(id,project_id,name,character_json) VALUES('character-1',?1,'角色','{}')", rusqlite::params![project.id]).expect("insert character");
        connection.execute("INSERT INTO locations(id,project_id,name,location_json) VALUES('location-1',?1,'场景','{}')", rusqlite::params![project.id]).expect("insert location");
        for (index, id, start, end, locked) in [
            (0, "shot-a", 0.0, 2.0, 0),
            (1, "shot-b", 2.0, 4.0, 0),
            (2, "shot-c", 4.0, 6.0, 0),
            (3, "shot-d", 6.0, 8.0, 1),
        ] {
            let code = format!("S{:03}", index + 1);
            let shot = serde_json::json!({
                "id": id, "storyboard_id": "board-edit", "shot_code": code, "title": format!("镜头{index}"), "description": "", "story_event_id": "",
                "start_time": start, "end_time": end, "shot_type": "narrative", "shot_size": "wide", "camera_angle": "eye_level", "camera_motion": "locked",
                "action": "动作", "emotion": "平静", "visual_description": "", "image_prompt": "", "video_prompt": "", "generation_strategy": "image_to_video",
                "characters": ["character-1"], "locations": ["location-1"], "continuity_constraints": [], "order_index": index, "status": if locked == 1 { "approved" } else { "draft" }, "is_locked": locked == 1
            });
            connection.execute("INSERT INTO shots(id,storyboard_id,shot_code,title,description,start_time,end_time,shot_type,shot_size,camera_angle,camera_motion,action_json,emotion_json,visual_prompt,video_prompt,generation_strategy,order_index,status,is_locked,shot_json) VALUES(?1,'board-edit',?2,?3,'',?4,?5,'narrative','wide','eye_level','locked','{}','{}','','','image_to_video',?6,?7,?8,?9)", rusqlite::params![id, code, format!("镜头{index}"), start, end, index, if locked == 1 { "approved" } else { "draft" }, locked, shot.to_string()]).expect("insert shot");
        }
        drop(connection);

        let reordered = workflow::reorder_shot(&state, &project.id, "shot-a", 2).expect("reorder");
        let shots = reordered.as_array().expect("shots");
        assert_eq!(shots[0]["id"], "shot-b");
        assert_eq!(shots[2]["id"], "shot-a");
        assert_eq!(shots[2]["start_time"], 4.0);
        assert_eq!(shots[2]["end_time"], 6.0);
        assert_eq!(shots[2]["shot_code"], "S003");
        let connection = services::project_connection(&state, &project.id).expect("connection");
        let (status, locked, snapshot): (String, i64, String) = connection
            .query_row(
                "SELECT status,is_locked,storyboard_json FROM storyboards WHERE id='board-edit'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .expect("storyboard state");
        assert_eq!(status, "draft");
        assert_eq!(locked, 0);
        let snapshot: serde_json::Value =
            serde_json::from_str(&snapshot).expect("storyboard snapshot");
        assert_eq!(snapshot["shots"][0]["id"], "shot-b");
        drop(connection);
        assert!(matches!(
            workflow::reorder_shot(&state, &project.id, "shot-d", 1),
            Err(crate::error::CoreError::Locked)
        ));

        let duplicated =
            workflow::duplicate_shot(&state, &project.id, "shot-a").expect("duplicate");
        let shots = duplicated.as_array().expect("shots after duplicate");
        assert_eq!(shots.len(), 5);
        let original = shots
            .iter()
            .find(|shot| shot["id"] == "shot-a")
            .expect("original");
        let copy = shots
            .iter()
            .find(|shot| shot["shot_code"] == "S003-C1")
            .expect("copy");
        assert_eq!(original["start_time"], 4.0);
        assert_eq!(original["end_time"], 5.0);
        assert_eq!(copy["start_time"], 5.0);
        assert_eq!(copy["end_time"], 6.0);
        assert_eq!(copy["is_locked"], false);
        assert!(matches!(
            workflow::duplicate_shot(&state, &project.id, "shot-d"),
            Err(crate::error::CoreError::Locked)
        ));

        let copy_id = copy["id"].as_str().expect("copy id");
        let deleted = workflow::delete_shot(&state, &project.id, copy_id).expect("delete copy");
        let remaining = deleted.as_array().expect("remaining");
        assert_eq!(remaining.len(), 4);
        assert!(remaining.iter().all(|shot| shot["id"] != copy_id));
        for pair in remaining.windows(2) {
            assert!(
                (pair[0]["end_time"].as_f64().unwrap() - pair[1]["start_time"].as_f64().unwrap())
                    .abs()
                    < 0.0001
            );
        }
        assert_eq!(remaining.first().unwrap()["start_time"], 0.0);
        assert_eq!(remaining.last().unwrap()["end_time"], 8.0);
        assert!(matches!(
            workflow::delete_shot(&state, &project.id, "shot-d"),
            Err(crate::error::CoreError::Locked)
        ));
        let versions =
            workflow::list_versions(&state, &project.id, Some("shot")).expect("shot history");
        assert!(versions.as_array().expect("versions").len() >= 5);
    }

    #[test]
    fn impact_analysis_reads_persisted_references_after_reopening_the_project() {
        let directory = tempfile::tempdir().expect("temp directory");
        let state = test_state(directory.path());
        let project = services::create_project(
            &state,
            ProjectCreateInput {
                name: "增量测试".into(),
                description: None,
                project_path: None,
                settings: ProjectSettings::default(),
            },
        )
        .expect("create project");
        let connection = services::project_connection(&state, &project.id).expect("connection");
        let stamp = "2026-12-31T00:00:00Z";
        let story = serde_json::json!({
            "id": "story-1", "analysis_id": "analysis-1", "version": 1, "title": "回声",
            "characters": [{"id": "c1", "name": "林夏"}, {"id": "c2", "name": "闻舟"}],
            "events": [], "is_locked": false
        });
        let bible = serde_json::json!({
            "id": "bible-1", "story_id": "story-1", "version": 1, "art_style": {"primary": "cinematic"},
            "character_bibles": [{"id": "c1", "name": "林夏"}, {"id": "c2", "name": "闻舟"}],
            "location_bibles": [], "is_locked": false
        });
        let board =
            serde_json::json!({"id": "board-1", "title": "分镜", "version": 1, "is_locked": false});
        connection
            .execute(
                "INSERT INTO stories(id,project_id,version,title,synopsis,theme,narrative_mode,story_json,status,is_locked,created_at,updated_at) VALUES('story-1',?1,1,'回声','','','imagery_expansion',?2,'draft',0,?3,?3)",
                rusqlite::params![project.id, story.to_string(), stamp],
            )
            .expect("insert story");
        connection
            .execute(
                "INSERT INTO visual_bibles(id,project_id,version,art_style,color_palette_json,camera_style_json,lighting_style_json,global_prompt,bible_json,status,is_locked,created_at,updated_at) VALUES('bible-1',?1,1,'cinematic','[]','[]','[]','',?2,'draft',0,?3,?3)",
                rusqlite::params![project.id, bible.to_string(), stamp],
            )
            .expect("insert visual bible");
        connection
            .execute(
                "INSERT INTO storyboards(id,project_id,story_id,visual_bible_id,version,title,status,settings_json,storyboard_json,is_locked,created_at,updated_at) VALUES('board-1',?1,'story-1','bible-1',1,'分镜','draft','{}',?2,0,?3,?3)",
                rusqlite::params![project.id, board.to_string(), stamp],
            )
            .expect("insert storyboard");
        for (id, code, character, locked) in [
            ("shot-1", "S001", "c1", 0),
            ("shot-2", "S002", "c2", 0),
            ("shot-3", "S003", "c1", 1),
            ("shot-4", "S004", "c1", 0),
        ] {
            let shot = serde_json::json!({
                "id": id, "storyboard_id": "board-1", "shot_code": code, "title": id, "story_event_id": "",
                "characters": [character], "locations": [], "is_locked": locked == 1, "start_time": 0, "end_time": 1
            });
            connection
                .execute(
                    "INSERT INTO shots(id,storyboard_id,shot_code,title,description,start_time,end_time,shot_type,shot_size,camera_angle,camera_motion,action_json,emotion_json,visual_prompt,video_prompt,generation_strategy,order_index,status,is_locked,shot_json) VALUES(?1,'board-1',?2,?1,'',0,1,'narrative','wide','eye_level','locked','{}','{}','','','image_to_video',0,'draft',?3,?4)",
                    rusqlite::params![id, code, locked, shot.to_string()],
                )
                .expect("insert shot");
        }
        connection
            .execute(
                "INSERT INTO assets(id,project_id,asset_type,relative_path,mime_type,file_size,checksum,metadata_json,created_at) VALUES('image-1',?1,'image','assets/generated/images/shot-1.png','image/png',1,'',?2,?3)",
                rusqlite::params![project.id, serde_json::json!({"shot_id": "shot-1"}).to_string(), stamp],
            )
            .expect("insert asset");
        drop(connection);

        let reopened = test_state(directory.path());
        let report =
            services::impact::analyze_impact(&reopened, &project.id, "character", Some("c1"))
                .expect("persisted impact");
        assert_eq!(report["source"]["label"], "角色 · 林夏");
        assert_eq!(
            report["selectable_shot_ids"],
            serde_json::json!(["shot-1", "shot-4"])
        );
        let shot_ids: Vec<&str> = report["affected"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|node| node["node_type"] == "shot")
            .filter_map(|node| node["id"].as_str())
            .collect();
        assert_eq!(shot_ids, vec!["shot-1", "shot-3", "shot-4"]);
        assert!(report["affected"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|node| node["id"] == "image-1" && node["locked"] == false));

        let locked = workflow::regenerate_impact(
            &reopened,
            &project.id,
            "character",
            Some("c1"),
            vec!["shot-3".into()],
            Some("keyframe"),
            None,
            None,
            None,
        )
        .expect("locked shot is skipped");
        assert_eq!(locked["tasks"], serde_json::json!([]));
        assert_eq!(locked["skipped"][0]["reason"], "locked");

        let missing = workflow::regenerate_impact(
            &reopened,
            &project.id,
            "character",
            Some("c1"),
            vec!["shot-4".into()],
            Some("video"),
            None,
            None,
            None,
        )
        .expect("missing keyframe is skipped");
        assert_eq!(missing["tasks"], serde_json::json!([]));
        assert_eq!(missing["skipped"][0]["reason"], "missing_keyframe");

        let unrelated = workflow::regenerate_impact(
            &reopened,
            &project.id,
            "character",
            Some("c1"),
            vec!["shot-2".into()],
            Some("keyframe"),
            None,
            None,
            None,
        )
        .expect_err("unrelated shot is rejected");
        assert!(unrelated.to_string().contains("不在本次影响范围内"));
    }

    #[test]
    fn remote_error_codes_and_project_validation_are_preserved() {
        let response: crate::error::ApiResponse<serde_json::Value> = crate::error::respond(
            Err(crate::error::CoreError::Remote {
                code: "MODEL_TIMEOUT".into(),
                message: "模型超时".into(),
            }),
            "request-1".into(),
        );
        assert_eq!(response.error.expect("error").code, "MODEL_TIMEOUT");

        let directory = tempfile::tempdir().expect("temp directory");
        let state = test_state(directory.path());
        let project = services::create_project(
            &state,
            ProjectCreateInput {
                name: "设置校验".into(),
                description: None,
                project_path: None,
                settings: ProjectSettings::default(),
            },
        )
        .expect("create project");
        let invalid = services::update_project(
            &state,
            &project.id,
            ProjectUpdateInput {
                settings: Some(ProjectSettings {
                    fps: 0,
                    ..ProjectSettings::default()
                }),
                ..ProjectUpdateInput::default()
            },
        )
        .expect_err("invalid settings are rejected");
        assert!(matches!(invalid, crate::error::CoreError::Invalid(_)));
        std::fs::write(directory.path().join("registry.json"), "{broken")
            .expect("corrupt registry");
        let error = services::list_projects(&state).expect_err("corrupt registry is visible");
        assert!(matches!(error, crate::error::CoreError::Storage(_)));
    }

    #[test]
    fn targeted_story_rewrite_applies_as_a_new_version_and_preserves_history() {
        let directory = tempfile::tempdir().expect("temp directory");
        let state = test_state(directory.path());
        let project = services::create_project(
            &state,
            ProjectCreateInput {
                name: "局部重写".into(),
                description: None,
                project_path: None,
                settings: ProjectSettings::default(),
            },
        )
        .expect("create project");
        let root = services::project_path(&state, &project.id).expect("root");
        let character = serde_json::json!({"id":"character-r","name":"林夏","role":"主角","description":"","appearance":["黑发"],"personality":["克制"],"costume":["风衣"],"arc":"原来的弧线"});
        let event = serde_json::json!({"id":"event-r","title":"原事件","description":"原描述","event_type":"verse","start_time":0.0,"end_time":5.0,"order_index":0,"music_section_id":"section-r","emotion":"内省"});
        let story = serde_json::json!({
            "id":"story-r","analysis_id":"analysis-r","version":1,"title":"原标题","theme":"原主题","logline":"原一句话","synopsis":"原梗概",
            "narrative_mode":"imagery_expansion","narrative_style":"cinematic","characters":[character],"events":[event],
            "conflicts":["原冲突"],"turning_points":["原转折"],"climax":{"title":"原高潮"},"ending":{"title":"原结局"},
            "music_mapping":[{"section_id":"section-r","story_event_id":"event-r","intensity":0.6,"visual_idea":"原映射"}],
            "generation_meta":{"engine":"local-procedural-v1"},"status":"draft","is_locked":false
        });
        let connection = services::project_connection(&state, &project.id).expect("connection");
        connection
            .execute("INSERT INTO stories(id,project_id,version,title,synopsis,theme,narrative_mode,story_json,status,is_locked,created_at,updated_at) VALUES('story-r',?1,1,'原标题','原梗概','原主题','imagery_expansion',?2,'draft',0,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')", rusqlite::params![project.id, story.to_string()])
            .expect("insert story");
        connection
            .execute("INSERT INTO generation_tasks(id,project_id,task_type,status,prompt,created_at) VALUES('rewrite-task',?1,'story_rewrite','running','局部重写','2026-01-01T00:00:00Z')", rusqlite::params![project.id])
            .expect("insert task");
        drop(connection);
        let mut rewritten = story.clone();
        rewritten["title"] = serde_json::json!("模型重写标题");
        rewritten["generation_meta"] = serde_json::json!({"engine":"registered-text","model_id":"text-model","section":"title"});
        workflow::apply_task_result(
            &project.id,
            "rewrite-task",
            &root,
            "story_rewrite",
            &rewritten,
            None,
        )
        .expect("apply rewrite");
        let connection = services::project_connection(&state, &project.id).expect("reconnect");
        let (version, title, status, locked, raw): (i64, String, String, bool, String) = connection
            .query_row(
                "SELECT version,title,status,is_locked,story_json FROM stories WHERE id='story-r'",
                [],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                    ))
                },
            )
            .expect("rewritten story");
        assert_eq!(version, 2);
        assert_eq!(title, "模型重写标题");
        assert_eq!(status, "draft");
        assert!(!locked);
        let current: serde_json::Value = serde_json::from_str(&raw).expect("story json");
        assert_eq!(current["generation_meta"]["section"], "title");
        assert_eq!(current["events"][0]["id"], "event-r");
        let (snapshot, summary): (String, String) = connection
            .query_row("SELECT snapshot_json,change_summary FROM project_versions WHERE entity_type='story' AND entity_id='story-r' ORDER BY created_at DESC LIMIT 1", [], |row| Ok((row.get(0)?,row.get(1)?)))
            .expect("previous snapshot");
        let previous: serde_json::Value = serde_json::from_str(&snapshot).expect("snapshot json");
        assert_eq!(previous["title"], "原标题");
        assert_eq!(summary, "局部重写故事：title");
        let task_status: String = connection
            .query_row(
                "SELECT status FROM generation_tasks WHERE id='rewrite-task'",
                [],
                |row| row.get(0),
            )
            .expect("task status");
        assert_eq!(task_status, "completed");
    }

    #[test]
    fn audio_import_persists_probe_metadata_before_analysis() {
        let directory = tempfile::tempdir().expect("temp directory");
        let state = test_state(directory.path());
        let project = services::create_project(
            &state,
            ProjectCreateInput {
                name: "音频元数据".into(),
                description: None,
                project_path: None,
                settings: ProjectSettings::default(),
            },
        )
        .expect("create project");
        let input = directory.path().join("probe.wav");
        std::fs::write(&input, b"probe-test-audio").expect("write input");
        let probe = serde_json::json!({"duration": 42.5, "sample_rate": 48000, "channels": 2, "format": "wav", "codec": "pcm_s24le"});
        let imported = workflow::import_audio_with_metadata(
            &state,
            &project.id,
            &input.to_string_lossy(),
            Some(&probe),
        )
        .expect("import with metadata");
        assert_eq!(imported["duration"], 42.5);
        assert_eq!(imported["sample_rate"], 48000);
        let connection = services::project_connection(&state, &project.id).expect("connection");
        let (duration, rate, channels, metadata, asset_duration): (f64, i64, i64, String, f64) = connection
            .query_row(
                "SELECT s.duration,s.sample_rate,s.channels,a.metadata_json,a.duration FROM audio_sources s JOIN assets a ON a.id=s.asset_id WHERE s.project_id=?1",
                rusqlite::params![project.id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
            )
            .expect("audio metadata");
        assert_eq!(duration, 42.5);
        assert_eq!(rate, 48000);
        assert_eq!(channels, 2);
        assert_eq!(asset_duration, 42.5);
        let asset_metadata: serde_json::Value =
            serde_json::from_str(&metadata).expect("asset metadata");
        assert_eq!(asset_metadata["audio_probe"]["codec"], "pcm_s24le");
    }

    #[test]
    fn backup_rejects_path_like_project_ids_and_excessive_entries() {
        let directory = tempfile::tempdir().expect("temp directory");
        let state = test_state(directory.path());
        let error = workflow::backup_project(&state, "..\\..\\escape").expect_err("invalid id");
        assert!(matches!(error, crate::error::CoreError::Invalid(_)));
        assert!(workflow::backup_entry_allowance(0, 4 * 1024 * 1024 * 1024 + 1).is_err());
        assert!(workflow::backup_entry_allowance(16 * 1024 * 1024 * 1024, 1).is_err());
        assert_eq!(
            workflow::backup_entry_allowance(0, 1024).expect("allowed"),
            4 * 1024 * 1024 * 1024
        );
    }

    #[test]
    fn generated_results_normalize_relational_versions_into_json_and_task_results() {
        let directory = tempfile::tempdir().expect("temp directory");
        let state = test_state(directory.path());
        let project = services::create_project(
            &state,
            ProjectCreateInput {
                name: "版本规范化".into(),
                description: None,
                project_path: None,
                settings: ProjectSettings::default(),
            },
        )
        .expect("create project");
        let root = services::project_path(&state, &project.id).expect("root");
        let connection = services::project_connection(&state, &project.id).expect("connection");
        connection.execute_batch(&format!(
            "INSERT INTO stories(id,project_id,version,title,story_json,created_at,updated_at) VALUES('story-old','{}',1,'旧故事','{{}}','2026-01-01','2026-01-01');
             INSERT INTO visual_bibles(id,project_id,version,art_style,bible_json,created_at,updated_at) VALUES('bible-old','{}',1,'cinematic','{{}}','2026-01-01','2026-01-01');
             INSERT INTO storyboards(id,project_id,version,title,storyboard_json,created_at,updated_at) VALUES('board-old','{}',1,'旧分镜','{{}}','2026-01-01','2026-01-01');
             INSERT INTO generation_tasks(id,project_id,task_type,status,created_at) VALUES('task-story','{}','story_generation','running','2026-01-01');
             INSERT INTO generation_tasks(id,project_id,task_type,status,created_at) VALUES('task-bible','{}','visual_bible_generation','running','2026-01-01');
             INSERT INTO generation_tasks(id,project_id,task_type,status,created_at) VALUES('task-board','{}','storyboard_generation','running','2026-01-01');",
            project.id, project.id, project.id, project.id, project.id, project.id
        )).expect("seed rows");
        drop(connection);
        let story = serde_json::json!({"id":"story-new","version":1,"title":"新故事","synopsis":"梗概","theme":"主题","narrative_mode":"imagery_expansion","characters":[],"events":[],"music_mapping":[]});
        workflow::apply_task_result(
            &project.id,
            "task-story",
            &root,
            "story_generation",
            &story,
            None,
        )
        .expect("apply story");
        let bible = serde_json::json!({"id":"bible-new","version":1,"art_style":{"primary":"cinematic"},"color_palette":[],"camera_rules":[],"lighting_rules":[],"global_prompt":"","character_bibles":[],"location_bibles":[]});
        workflow::apply_task_result(
            &project.id,
            "task-bible",
            &root,
            "visual_bible_generation",
            &bible,
            None,
        )
        .expect("apply bible");
        let board = serde_json::json!({"id":"board-new","version":1,"story_id":"story-new","visual_bible_id":"bible-new","title":"新分镜","settings":{},"shots":[]});
        workflow::apply_task_result(
            &project.id,
            "task-board",
            &root,
            "storyboard_generation",
            &board,
            None,
        )
        .expect("apply board");
        let connection = services::project_connection(&state, &project.id).expect("reconnect");
        for (table, id, column) in [
            ("stories", "story-new", "story_json"),
            ("visual_bibles", "bible-new", "bible_json"),
            ("storyboards", "board-new", "storyboard_json"),
        ] {
            let version: i64 = connection
                .query_row(
                    &format!("SELECT version FROM {table} WHERE id=?1"),
                    rusqlite::params![id],
                    |row| row.get(0),
                )
                .expect("relational version");
            let raw: String = connection
                .query_row(
                    &format!("SELECT {column} FROM {table} WHERE id=?1"),
                    rusqlite::params![id],
                    |row| row.get(0),
                )
                .expect("snapshot json");
            let value: serde_json::Value = serde_json::from_str(&raw).expect("json");
            assert_eq!(version, 2);
            assert_eq!(value["version"], 2);
        }
        let task_result: String = connection
            .query_row(
                "SELECT result_json FROM generation_tasks WHERE id='task-story'",
                [],
                |row| row.get(0),
            )
            .expect("task result");
        let task_result: serde_json::Value =
            serde_json::from_str(&task_result).expect("result json");
        assert_eq!(task_result["version"], 2);
    }

    #[test]
    fn task_result_and_completion_status_are_atomic_and_idempotent() {
        let directory = tempfile::tempdir().expect("temp directory");
        let state = test_state(directory.path());
        let project = services::create_project(
            &state,
            ProjectCreateInput {
                name: "任务幂等".into(),
                description: None,
                project_path: None,
                settings: ProjectSettings::default(),
            },
        )
        .expect("create project");
        let root = services::project_path(&state, &project.id).expect("root");
        std::fs::write(
            root.join("assets/generated/images/task.png"),
            b"fake-png-content",
        )
        .expect("write generated asset");
        let connection = services::project_connection(&state, &project.id).expect("connection");
        connection
            .execute(
                "INSERT INTO generation_tasks(id,project_id,task_type,status,prompt,created_at) VALUES('task-ok',?1,'image_generation','running','原提示词',?2)",
                rusqlite::params![project.id, "2026-01-01T00:00:00Z"],
            )
            .expect("insert running task");
        connection
            .execute(
                "INSERT INTO generation_tasks(id,project_id,task_type,status,prompt,created_at) VALUES('task-bad',?1,'image_generation','running','原提示词',?2)",
                rusqlite::params![project.id, "2026-01-01T00:00:00Z"],
            )
            .expect("insert failing task");
        connection
            .execute(
                "INSERT INTO generation_tasks(id,project_id,task_type,status,prompt,created_at) VALUES('task-cancelled',?1,'image_generation','cancelled','已取消任务',?2)",
                rusqlite::params![project.id, "2026-01-01T00:00:00Z"],
            )
            .expect("insert cancelled task");
        drop(connection);
        let result = serde_json::json!({"id":"asset-task-ok","asset_type":"image","relative_path":"assets/generated/images/task.png","mime_type":"image/png","width":640,"height":360});
        workflow::apply_task_result(
            &project.id,
            "task-ok",
            &root,
            "image_generation",
            &result,
            None,
        )
        .expect("apply result and status");
        workflow::apply_task_result(
            &project.id,
            "task-ok",
            &root,
            "image_generation",
            &result,
            None,
        )
        .expect("completed task is idempotent");
        let missing = workflow::apply_task_result(
            &project.id,
            "task-bad",
            &root,
            "image_generation",
            &serde_json::json!({"id":"missing","relative_path":"assets/generated/images/missing.png"}),
            None,
        )
        .expect_err("missing output rolls back");
        assert!(matches!(missing, crate::error::CoreError::File(_)));
        let connection = services::project_connection(&state, &project.id).expect("reconnect");
        let asset_count: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM assets WHERE id='asset-task-ok'",
                [],
                |row| row.get(0),
            )
            .expect("asset count");
        assert_eq!(asset_count, 1);
        let (status, logs, prompt): (String, i64, String) = connection
            .query_row(
                "SELECT g.status,(SELECT COUNT(*) FROM task_logs l WHERE l.task_id='task-ok' AND l.message='任务完成，结果已写入项目'),g.prompt FROM generation_tasks g WHERE g.id='task-ok'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .expect("task state");
        assert_eq!(status, "completed");
        assert_eq!(logs, 1);
        assert_eq!(prompt, "原提示词");
        workflow::mark_failed_value(
            &state,
            &root,
            "task-cancelled",
            &serde_json::json!({"code":"SERVICE_UNAVAILABLE","message":"迟到错误"}),
        );
        let (cancelled_status, cancelled_errors): (String, i64) = connection
            .query_row(
                "SELECT g.status,(SELECT COUNT(*) FROM task_logs l WHERE l.task_id='task-cancelled' AND l.level='error') FROM generation_tasks g WHERE g.id='task-cancelled'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("cancelled task remains terminal");
        assert_eq!(cancelled_status, "cancelled");
        assert_eq!(cancelled_errors, 0);
        let failed_status: String = connection
            .query_row(
                "SELECT status FROM generation_tasks WHERE id='task-bad'",
                [],
                |row| row.get(0),
            )
            .expect("failed task still running");
        assert_eq!(failed_status, "running");
    }

    #[test]
    fn locked_shot_protection_and_timeline_validation_are_enforced_in_the_core() {
        let directory = tempfile::tempdir().expect("temp directory");
        let state = test_state(directory.path());
        let project = services::create_project(
            &state,
            ProjectCreateInput {
                name: "锁定与时间轴".into(),
                description: None,
                project_path: None,
                settings: ProjectSettings::default(),
            },
        )
        .expect("create project");
        let input_audio = directory.path().join("input.wav");
        std::fs::write(&input_audio, b"fake-audio").expect("write input");
        workflow::import_audio(&state, &project.id, &input_audio.to_string_lossy())
            .expect("import audio");
        let analysis_task = workflow::start_analysis(&state, &project.id, None, None, None, None)
            .expect("queue analysis");
        let stored_task = workflow::get_task(
            &state,
            &project.id,
            analysis_task["task_id"].as_str().expect("task id"),
        )
        .expect("stored task");
        assert_eq!(stored_task["model_id"], "melodystory-signal-v2");
        assert_eq!(stored_task["prompt"], "分析歌曲结构、节拍、歌词与情绪");
        assert_eq!(stored_task["input_assets"][0]["role"], "audio");
        let stamp = "2026-01-01T00:00:00Z";
        let connection = services::project_connection(&state, &project.id).expect("connection");
        connection
            .execute("INSERT INTO storyboards(id,project_id,version,title,status,settings_json,storyboard_json,is_locked,created_at,updated_at) VALUES('board-lock',?1,1,'锁定测试','draft','{}','{}',0,?2,?2)", rusqlite::params![project.id, stamp])
            .expect("board");
        connection
            .execute("INSERT INTO characters(id,project_id,name,character_json) VALUES('char-lock',?1,'角色','{}')", rusqlite::params![project.id])
            .expect("character");
        connection
            .execute("INSERT INTO locations(id,project_id,name,location_json) VALUES('loc-lock',?1,'场景','{}')", rusqlite::params![project.id])
            .expect("location");
        for (id, code, start, end, locked) in [
            ("shot-free", "S001", 0.0, 2.0, 0),
            ("shot-locked", "S002", 2.0, 4.0, 1),
        ] {
            let shot = serde_json::json!({
                "id":id,"storyboard_id":"board-lock","shot_code":code,"title":code,"description":"","story_event_id":"event-1",
                "start_time":start,"end_time":end,"shot_type":"narrative","shot_size":"wide","camera_angle":"eye_level","camera_motion":"locked",
                "characters":["char-lock"],"locations":["loc-lock"],"action":"动作","emotion":"平静","visual_description":"","image_prompt":"p","video_prompt":"v",
                "generation_strategy":"image_to_video","continuity_constraints":[],"order_index":if locked==1 {1} else {0},"status":if locked==1 {"approved"} else {"draft"},"is_locked":locked==1
            });
            connection
                .execute("INSERT INTO shots(id,storyboard_id,shot_code,title,start_time,end_time,action_json,emotion_json,order_index,status,is_locked,shot_json) VALUES(?1,'board-lock',?2,?2,?3,?4,'{}','{}',?5,?6,?7,?8)", rusqlite::params![id, code, start, end, if locked==1 {1} else {0}, if locked==1 {"approved"} else {"draft"}, locked, shot.to_string()])
                .expect("shot");
        }
        drop(connection);
        let locked_error = workflow::generate_shot_image(
            &state,
            &project.id,
            "shot-locked",
            None,
            None,
            None,
            None,
        )
        .expect_err("locked shot cannot generate");
        assert!(matches!(locked_error, crate::error::CoreError::Locked));

        let timeline = workflow::build_timeline(&state, &project.id).expect("auto timeline");
        let mut overlapping_subtitles = timeline.clone();
        let subtitle_track = overlapping_subtitles["tracks"]
            .as_array_mut()
            .expect("tracks")
            .iter_mut()
            .find(|track| track["track_type"] == "subtitle")
            .expect("subtitle track");
        let subtitle_track_id = subtitle_track["id"]
            .as_str()
            .expect("subtitle track id")
            .to_string();
        subtitle_track["clips"] = serde_json::json!([
            {"id":"subtitle-overlap-a","track_id":subtitle_track_id.clone(),"kind":"subtitle","text":"第一句","start_time":0.0,"end_time":2.0,"locked":false},
            {"id":"subtitle-overlap-b","track_id":subtitle_track_id,"kind":"subtitle","text":"第二句","start_time":1.5,"end_time":3.0,"locked":false}
        ]);
        let subtitle_error = workflow::save_timeline(&state, &project.id, overlapping_subtitles)
            .expect_err("overlapping subtitles must be rejected");
        assert!(subtitle_error.to_string().contains("不能重叠"));
        let locked_clip = timeline["tracks"][0]["clips"]
            .as_array()
            .expect("clips")
            .iter()
            .find(|clip| clip["shot_id"] == "shot-locked")
            .expect("locked clip");
        assert_eq!(locked_clip["locked"], true);
        let mut invalid_transition = timeline.clone();
        let free_transition = invalid_transition["tracks"][0]["clips"]
            .as_array_mut()
            .expect("clips")
            .iter_mut()
            .find(|clip| clip["shot_id"] == "shot-free")
            .expect("free clip");
        free_transition["transition"] = serde_json::json!({"type": "explode", "duration": 0.4});
        let invalid_transition = workflow::save_timeline(&state, &project.id, invalid_transition)
            .expect_err("unsupported transition");
        assert!(invalid_transition.to_string().contains("不支持的转场类型"));

        let mut malformed_transition = timeline.clone();
        malformed_transition["tracks"][0]["clips"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .find(|clip| clip["shot_id"] == "shot-free")
            .unwrap()["transition"] = serde_json::json!({"type": "dissolve", "duration": "0.4"});
        let malformed_transition =
            workflow::save_timeline(&state, &project.id, malformed_transition)
                .expect_err("transition duration must be numeric");
        assert!(malformed_transition
            .to_string()
            .contains("转场时长必须是数字"));

        let mut malformed_enabled = timeline.clone();
        malformed_enabled["tracks"][0]["clips"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .find(|clip| clip["shot_id"] == "shot-free")
            .unwrap()["enabled"] = serde_json::json!("false");
        let malformed_enabled = workflow::save_timeline(&state, &project.id, malformed_enabled)
            .expect_err("enabled must be boolean");
        assert!(malformed_enabled.to_string().contains("必须是布尔值"));

        let mut missing_media = timeline.clone();
        let missing_media_clip = missing_media["tracks"][0]["clips"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .find(|clip| clip["shot_id"] == "shot-free")
            .unwrap();
        missing_media_clip["kind"] = serde_json::json!("image");
        missing_media_clip["relative_path"] = serde_json::Value::Null;
        let missing_media = workflow::save_timeline(&state, &project.id, missing_media)
            .expect_err("media clips need a path");
        assert!(missing_media.to_string().contains("缺少素材路径"));

        let mut styled = timeline.clone();
        let free_transition = styled["tracks"][0]["clips"]
            .as_array_mut()
            .expect("clips")
            .iter_mut()
            .find(|clip| clip["shot_id"] == "shot-free")
            .expect("free clip");
        free_transition["transition"] = serde_json::json!({"type": "dissolve", "duration": 0.4});
        let styled =
            workflow::save_timeline(&state, &project.id, styled).expect("save valid transition");
        assert_eq!(
            styled["tracks"][0]["clips"][0]["transition"]["type"],
            "dissolve"
        );
        assert_eq!(
            workflow::get_timeline(&state, &project.id).unwrap()["tracks"][0]["clips"][0]
                ["transition"]["duration"],
            0.4
        );

        let render_clips = workflow::render_video_clip_payload(&styled);
        assert_eq!(render_clips[0]["transition_type"], "dissolve");
        assert_eq!(render_clips[0]["transition_duration"], 0.4);
        let mut draft = styled.clone();
        draft["version"] = serde_json::json!(99);
        let suggestions = workflow::get_timeline_suggestions(&state, &project.id, Some(draft))
            .expect("draft suggestions");
        assert_eq!(suggestions["timeline_version"], 99);
        assert!(matches!(
            workflow::get_timeline_suggestions(&state, &project.id, Some(serde_json::json!([]))),
            Err(crate::error::CoreError::Invalid(_))
        ));

        let mut locked_transition = timeline.clone();
        let clip = locked_transition["tracks"][0]["clips"]
            .as_array_mut()
            .expect("clips")
            .iter_mut()
            .find(|clip| clip["shot_id"] == "shot-locked")
            .expect("locked clip");
        clip["transition"] = serde_json::json!({"type": "dissolve", "duration": 0.4});
        assert!(matches!(
            workflow::save_timeline(&state, &project.id, locked_transition),
            Err(crate::error::CoreError::Locked)
        ));

        let mut tampered = timeline.clone();
        let clip = tampered["tracks"][0]["clips"]
            .as_array_mut()
            .expect("clips")
            .iter_mut()
            .find(|clip| clip["shot_id"] == "shot-locked")
            .expect("locked clip");
        clip["end_time"] = serde_json::json!(3.0);
        clip["source_end"] = serde_json::json!(1.0);
        assert!(matches!(
            workflow::save_timeline(&state, &project.id, tampered),
            Err(crate::error::CoreError::Locked)
        ));

        let mut overlapping = timeline;
        let free_clip = overlapping["tracks"][0]["clips"]
            .as_array_mut()
            .expect("clips")
            .iter_mut()
            .find(|clip| clip["shot_id"] == "shot-free")
            .expect("free clip");
        free_clip["end_time"] = serde_json::json!(2.5);
        free_clip["source_end"] = serde_json::json!(2.5);
        let overlap =
            workflow::save_timeline(&state, &project.id, overlapping).expect_err("overlap");
        assert!(overlap.to_string().contains("不能重叠"));
    }

    #[test]
    fn restoring_a_single_shot_cannot_create_overlap_or_gaps() {
        let directory = tempfile::tempdir().expect("temp directory");
        let state = test_state(directory.path());
        let project = services::create_project(
            &state,
            ProjectCreateInput {
                name: "恢复连续覆盖".into(),
                description: None,
                project_path: None,
                settings: ProjectSettings::default(),
            },
        )
        .expect("create project");
        let stamp = "2026-01-01T00:00:00Z";
        let first = serde_json::json!({
            "id":"shot-1","storyboard_id":"board-1","shot_code":"S001","title":"第一镜","start_time":0.0,"end_time":2.0,
            "characters":[],"locations":[],"order_index":0,"status":"draft","is_locked":false
        });
        let connection = services::project_connection(&state, &project.id).expect("connection");
        connection.execute("INSERT INTO storyboards(id,project_id,version,title,status,settings_json,storyboard_json,is_locked,created_at,updated_at) VALUES('board-1',?1,1,'恢复连续性','draft','{}','{}',0,?2,?2)", rusqlite::params![project.id, stamp]).expect("board");
        for (id, code, start, end, order) in [
            ("shot-1", "S001", 0.0, 2.0, 0),
            ("shot-2", "S002", 2.0, 4.0, 1),
        ] {
            let shot = serde_json::json!({"id":id,"storyboard_id":"board-1","shot_code":code,"title":code,"start_time":start,"end_time":end,"characters":[],"locations":[],"order_index":order,"status":"draft","is_locked":false});
            connection.execute("INSERT INTO shots(id,storyboard_id,shot_code,title,start_time,end_time,order_index,status,is_locked,shot_json) VALUES(?1,'board-1',?2,?2,?3,?4,?5,'draft',0,?6)", rusqlite::params![id, code, start, end, order, shot.to_string()]).expect("shot");
        }
        let mut overlapping_snapshot = first.clone();
        overlapping_snapshot["end_time"] = serde_json::json!(3.0);
        connection.execute("INSERT INTO project_versions(id,project_id,entity_type,entity_id,version,snapshot_json,change_summary,created_at) VALUES('bad-shot-version',?1,'shot','shot-1',1,?2,'旧镜头','2026-01-01T00:00:00Z')", rusqlite::params![project.id, overlapping_snapshot.to_string()]).expect("version");
        drop(connection);
        let error = workflow::restore_version(&state, &project.id, "bad-shot-version")
            .expect_err("overlap is rejected");
        assert!(matches!(error, crate::error::CoreError::Invalid(_)));
        let detail = workflow::get_project_detail(&state, &project.id).expect("detail");
        assert_eq!(detail["shots"][0]["end_time"], 2.0);
        let first = detail["shots"]
            .as_array()
            .and_then(|shots| shots.iter().find(|shot| shot["id"] == "shot-1"));
        assert!(first.is_some());
    }

    #[test]
    fn project_detail_only_returns_the_current_storyboard_and_defaults_legacy_composition() {
        let directory = tempfile::tempdir().expect("temp directory");
        let state = test_state(directory.path());
        let project = services::create_project(
            &state,
            ProjectCreateInput {
                name: "当前分镜".into(),
                description: None,
                project_path: None,
                settings: ProjectSettings::default(),
            },
        )
        .expect("create project");
        let connection = services::project_connection(&state, &project.id).expect("connection");
        let stamp = "2026-01-01T00:00:00Z";
        for (id, version) in [("board-old", 1), ("board-new", 2)] {
            connection
                .execute(
                    "INSERT INTO storyboards(id,project_id,version,title,status,settings_json,storyboard_json,is_locked,created_at,updated_at) VALUES(?1,?2,?3,'分镜','draft','{}','{}',0,?4,?4)",
                    rusqlite::params![id, project.id, version, stamp],
                )
                .expect("insert board");
            let shot = serde_json::json!({
                "id": format!("{id}-shot"), "storyboard_id": id, "shot_code": "S001", "title": id,
                "start_time": 0.0, "end_time": 4.0, "shot_type": "narrative", "shot_size": "wide",
                "camera_angle": "eye_level", "camera_motion": "locked", "characters": [], "locations": [],
                "order_index": 0, "status": "draft", "is_locked": false
            });
            connection
                .execute(
                    "INSERT INTO shots(id,storyboard_id,shot_code,title,start_time,end_time,order_index,status,is_locked,shot_json) VALUES(?1,?2,'S001',?3,0,4,0,'draft',0,?4)",
                    rusqlite::params![format!("{id}-shot"), id, id, shot.to_string()],
                )
                .expect("insert shot");
        }
        drop(connection);
        let detail = workflow::get_project_detail(&state, &project.id).expect("detail");
        let shots = detail["shots"].as_array().expect("shots");
        assert_eq!(shots.len(), 1);
        assert_eq!(shots[0]["storyboard_id"], "board-new");
        assert!(shots[0]["composition"]
            .as_str()
            .is_some_and(|value| !value.is_empty()));
    }

    #[test]
    fn single_shot_regeneration_preserves_slot_history_and_rejects_locked_overwrite() {
        let directory = tempfile::tempdir().expect("temp directory");
        let state = test_state(directory.path());
        let project = services::create_project(
            &state,
            ProjectCreateInput {
                name: "单镜头重生成".into(),
                description: None,
                project_path: None,
                settings: ProjectSettings::default(),
            },
        )
        .expect("create project");
        let stamp = "2026-01-01T00:00:00Z";
        let analysis = serde_json::json!({"id":"analysis-1","sections":[{"id":"section-1"}]});
        let story = serde_json::json!({
            "id":"story-1","analysis_id":"analysis-1","version":1,"title":"回声",
            "characters":[{"id":"character-1","name":"林夏"}],
            "events":[{"id":"event-1","title":"启程","start_time":0.0,"end_time":4.0}],
            "is_locked":false
        });
        let bible = serde_json::json!({
            "id":"bible-1","story_id":"story-1","version":1,"art_style":{"primary":"cinematic"},
            "character_bibles":[{"id":"character-1","name":"林夏"}],
            "location_bibles":[{"id":"location-1","name":"旧站"}],"is_locked":false
        });
        let shot = serde_json::json!({
            "id":"shot-1","storyboard_id":"board-1","shot_code":"S001","title":"旧镜头","description":"旧描述",
            "story_event_id":"event-1","music_section_id":"section-1","start_time":0.0,"end_time":4.0,
            "shot_type":"narrative","shot_size":"wide","camera_angle":"eye_level","camera_motion":"locked",
            "characters":["character-1"],"locations":["location-1"],"action":"旧动作","emotion":"平静",
            "composition":"旧构图","visual_description":"旧视觉","image_prompt":"旧图片提示词","video_prompt":"旧视频提示词",
            "generation_strategy":"image_to_video","continuity_constraints":["旧约束"],"order_index":0,"status":"edited","is_locked":false
        });
        let connection = services::project_connection(&state, &project.id).expect("connection");
        connection.execute("INSERT INTO audio_analyses(id,project_id,version,bpm,duration,analysis_json,status,created_at) VALUES('analysis-1',?1,1,92,4,?2,'ready',?3)", rusqlite::params![project.id, analysis.to_string(), stamp]).expect("analysis");
        connection.execute("INSERT INTO stories(id,project_id,version,title,synopsis,theme,narrative_mode,story_json,status,is_locked,created_at,updated_at) VALUES('story-1',?1,1,'回声','','','imagery_expansion',?2,'draft',0,?3,?3)", rusqlite::params![project.id, story.to_string(), stamp]).expect("story");
        connection.execute("INSERT INTO visual_bibles(id,project_id,version,art_style,color_palette_json,camera_style_json,lighting_style_json,global_prompt,bible_json,status,is_locked,created_at,updated_at) VALUES('bible-1',?1,1,'cinematic','[]','[]','[]','',?2,'draft',0,?3,?3)", rusqlite::params![project.id, bible.to_string(), stamp]).expect("bible");
        connection.execute("INSERT INTO storyboards(id,project_id,story_id,visual_bible_id,version,title,status,settings_json,storyboard_json,is_locked,created_at,updated_at) VALUES('board-1',?1,'story-1','bible-1',1,'分镜','draft','{}','{}',0,?2,?2)", rusqlite::params![project.id, stamp]).expect("board");
        connection.execute("INSERT INTO characters(id,project_id,name,character_json) VALUES('character-1',?1,'林夏','{}')", rusqlite::params![project.id]).expect("character");
        connection.execute("INSERT INTO locations(id,project_id,name,location_json) VALUES('location-1',?1,'旧站','{}')", rusqlite::params![project.id]).expect("location");
        connection.execute("INSERT INTO shots(id,storyboard_id,shot_code,title,start_time,end_time,order_index,status,is_locked,shot_json) VALUES('shot-1','board-1','S001','旧镜头',0,4,0,'edited',0,?1)", rusqlite::params![shot.to_string()]).expect("shot");
        connection
            .execute(
                "INSERT INTO shot_characters(shot_id,character_id) VALUES('shot-1','character-1')",
                [],
            )
            .expect("shot character");
        connection
            .execute(
                "INSERT INTO shot_locations(shot_id,location_id) VALUES('shot-1','location-1')",
                [],
            )
            .expect("shot location");
        connection.execute("INSERT INTO generation_tasks(id,project_id,shot_id,task_type,status,created_at) VALUES('task-regen',?1,'shot-1','shot_regeneration','queued',?2)", rusqlite::params![project.id, stamp]).expect("task");
        drop(connection);
        let mut regenerated = shot.clone();
        regenerated["title"] = serde_json::json!("新镜头");
        regenerated["action"] = serde_json::json!("新动作");
        regenerated["composition"] = serde_json::json!("新构图");
        regenerated["image_prompt"] = serde_json::json!("新图片提示词");
        regenerated["video_prompt"] = serde_json::json!("新视频提示词");
        let root = services::project_path(&state, &project.id).expect("root");
        workflow::apply_task_result(
            &project.id,
            "task-regen",
            &root,
            "shot_regeneration",
            &regenerated,
            Some("shot-1"),
        )
        .expect("apply regeneration");
        let detail = workflow::get_project_detail(&state, &project.id).expect("detail");
        let applied = &detail["shots"][0];
        assert_eq!(applied["id"], "shot-1");
        assert_eq!(applied["start_time"], 0.0);
        assert_eq!(applied["end_time"], 4.0);
        assert_eq!(applied["title"], "新镜头");
        assert_eq!(applied["composition"], "新构图");
        assert_eq!(detail["project"]["current_stage"], "storyboard");
        let versions =
            workflow::list_versions(&state, &project.id, Some("shot")).expect("shot history");
        assert!(versions
            .as_array()
            .into_iter()
            .flatten()
            .any(|entry| entry["change_summary"] == "单镜头重生成前保存镜头"));

        let connection = services::project_connection(&state, &project.id).expect("connection");
        let regenerated_bible = serde_json::json!({
            "id":"bible-2","story_id":"story-1","version":1,"art_style":{"primary":"cinematic"},
            "color_palette":[],"camera_rules":[],"lighting_rules":[],"global_prompt":"新规范",
            "character_bibles":[{"id":"character-1","name":"林夏"}],
            "location_bibles":[{"id":"location-1","name":"旧站"}],"prop_bibles":[]
        });
        workflow::apply_visual_bible(&connection, &project.id, &regenerated_bible, stamp)
            .expect("apply visual");
        let linked_locations: i64 = connection.query_row("SELECT COUNT(*) FROM shot_locations WHERE shot_id='shot-1' AND location_id='location-1'", [], |row| row.get(0)).expect("linked location");
        assert_eq!(linked_locations, 1);
        connection
            .execute("UPDATE shots SET is_locked=1 WHERE id='shot-1'", [])
            .expect("lock shot");
        connection.execute("INSERT INTO generation_tasks(id,project_id,shot_id,task_type,status,created_at) VALUES('task-locked',?1,'shot-1','shot_regeneration','queued',?2)", rusqlite::params![project.id, stamp]).expect("locked task");
        drop(connection);
        let mut attempted = regenerated.clone();
        attempted["title"] = serde_json::json!("不应覆盖");
        let error = workflow::apply_task_result(
            &project.id,
            "task-locked",
            &root,
            "shot_regeneration",
            &attempted,
            Some("shot-1"),
        )
        .expect_err("locked overwrite");
        assert!(matches!(error, crate::error::CoreError::TaskConflict(_)));
        let detail =
            workflow::get_project_detail(&state, &project.id).expect("detail after rejection");
        assert_eq!(detail["shots"][0]["title"], "新镜头");
        let submit_error = workflow::start_shot_regeneration(&state, &project.id, "shot-1", "")
            .expect_err("locked shot cannot be queued");
        assert!(matches!(
            submit_error,
            crate::error::CoreError::TaskConflict(_)
        ));
        let instruction_error =
            workflow::start_shot_regeneration(&state, &project.id, "shot-1", &"长".repeat(501))
                .expect_err("oversized instruction");
        assert!(matches!(
            instruction_error,
            crate::error::CoreError::Invalid(_)
        ));
    }

    #[test]
    fn locked_upstream_entities_reject_new_tasks_and_late_task_results() {
        let directory = tempfile::tempdir().expect("temp directory");
        let state = test_state(directory.path());
        let project = services::create_project(
            &state,
            ProjectCreateInput {
                name: "上游锁定".into(),
                description: None,
                project_path: None,
                settings: ProjectSettings::default(),
            },
        )
        .expect("create project");
        let stamp = "2026-01-01T00:00:00Z";
        let connection = services::project_connection(&state, &project.id).expect("connection");
        connection.execute("INSERT INTO stories(id,project_id,version,title,synopsis,theme,narrative_mode,story_json,status,is_locked,created_at,updated_at) VALUES('story-locked',?1,1,'锁定故事','','','imagery_expansion','{}','approved',1,?2,?2)", rusqlite::params![project.id, stamp]).expect("story");
        connection.execute("INSERT INTO visual_bibles(id,project_id,version,art_style,color_palette_json,camera_style_json,lighting_style_json,global_prompt,bible_json,status,is_locked,created_at,updated_at) VALUES('bible-locked',?1,1,'cinematic','[]','[]','[]','','{}','approved',1,?2,?2)", rusqlite::params![project.id, stamp]).expect("bible");
        connection.execute("INSERT INTO storyboards(id,project_id,version,title,status,settings_json,storyboard_json,is_locked,created_at,updated_at) VALUES('board-locked',?1,1,'锁定分镜','approved','{}','{}',1,?2,?2)", rusqlite::params![project.id, stamp]).expect("board");
        for task_id in ["task-story-race", "task-visual-race", "task-board-race"] {
            connection.execute("INSERT INTO generation_tasks(id,project_id,task_type,status,created_at) VALUES(?1,?2,'visual_bible_generation','queued',?3)", rusqlite::params![task_id, project.id, stamp]).expect("task");
        }
        drop(connection);

        let story_error = workflow::start_story(
            &state,
            &project.id,
            crate::models::StoryRequest {
                narrative_mode: None,
                story_style: None,
                candidate_count: None,
                story_options: None,
                model_id: None,
                quality_tier: None,
                max_cost_usd: None,
            },
        )
        .expect_err("locked story task");
        assert!(matches!(
            story_error,
            crate::error::CoreError::TaskConflict(_)
        ));
        let visual_error = workflow::start_visual(
            &state,
            &project.id,
            crate::models::VisualRequest {
                style_primary: None,
                style_secondary: None,
                consistency_level: None,
            },
        )
        .expect_err("locked visual task");
        assert!(matches!(
            visual_error,
            crate::error::CoreError::TaskConflict(_)
        ));
        let board_error = workflow::start_storyboard(
            &state,
            &project.id,
            crate::models::StoryboardRequest {
                target_shot_count: None,
                shot_density: None,
                music_driven: None,
            },
        )
        .expect_err("locked board task");
        assert!(matches!(
            board_error,
            crate::error::CoreError::TaskConflict(_)
        ));

        let root = services::project_path(&state, &project.id).expect("root");
        for (task_id, task_type) in [
            ("task-story-race", "story_generation"),
            ("task-visual-race", "visual_bible_generation"),
            ("task-board-race", "storyboard_generation"),
        ] {
            let error = workflow::apply_task_result(
                &project.id,
                task_id,
                &root,
                task_type,
                &serde_json::json!({"id": format!("{task_type}-late")}),
                None,
            )
            .expect_err("late result must be rejected after lock");
            assert!(matches!(error, crate::error::CoreError::Locked));
        }
        let connection = services::project_connection(&state, &project.id).expect("connection");
        let completed: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM generation_tasks WHERE status='completed'",
                [],
                |row| row.get(0),
            )
            .expect("completed count");
        assert_eq!(completed, 0);
    }

    #[test]
    fn generation_reviews_keep_primary_asset_fallback_and_actual_model_provenance() {
        let directory = tempfile::tempdir().expect("temp directory");
        let state = test_state(directory.path());
        let project = services::create_project(
            &state,
            ProjectCreateInput {
                name: "生成审核".into(),
                description: None,
                project_path: None,
                settings: ProjectSettings::default(),
            },
        )
        .expect("create project");
        let root = services::project_path(&state, &project.id).expect("root");
        let images = root.join("assets/generated/images");
        std::fs::create_dir_all(&images).expect("image directory");
        std::fs::write(images.join("first.png"), b"first").expect("first");
        std::fs::write(images.join("second.png"), b"second").expect("second");
        let stamp = "2026-01-01T00:00:00Z";
        let connection = services::project_connection(&state, &project.id).expect("connection");
        connection
            .execute("INSERT INTO storyboards(id,project_id,version,title,status,settings_json,storyboard_json,is_locked,created_at,updated_at) VALUES('board-review',?1,1,'审核','draft','{}','{}',0,?2,?2)", rusqlite::params![project.id, stamp])
            .expect("board");
        connection
            .execute("INSERT INTO shots(id,storyboard_id,shot_code,title,start_time,end_time,shot_json) VALUES('shot-review','board-review','S001','审核镜头',0,4,'{\"id\":\"shot-review\",\"storyboard_id\":\"board-review\",\"shot_code\":\"S001\",\"title\":\"审核镜头\",\"description\":\"\",\"story_event_id\":\"event-1\",\"start_time\":0.0,\"end_time\":4.0,\"action\":\"动作\",\"is_locked\":false}')", [])
            .expect("shot");
        connection
            .execute("INSERT INTO assets(id,project_id,asset_type,relative_path,mime_type,file_size,checksum,metadata_json,created_at) VALUES('audio-review',?1,'audio','source/audio/review.wav','audio/wav',10,'audio','{}',?2)", rusqlite::params![project.id, stamp])
            .expect("audio asset");
        connection
            .execute("INSERT INTO audio_sources(id,project_id,asset_id,duration,sample_rate,channels,format,checksum,created_at) VALUES('audio-source-review',?1,'audio-review',4.0,44100,2,'wav','audio',?2)", rusqlite::params![project.id, stamp])
            .expect("audio source");
        for (id, path, checksum) in [
            ("image-first", "assets/generated/images/first.png", "first"),
            (
                "image-second",
                "assets/generated/images/second.png",
                "second",
            ),
        ] {
            connection
                .execute("INSERT INTO assets(id,project_id,asset_type,relative_path,mime_type,file_size,checksum,metadata_json,created_at) VALUES(?1,?2,'image',?3,'image/png',10,?4,'{}',?5)", rusqlite::params![id, project.id, path, checksum, stamp])
                .expect("asset");
        }
        connection
            .execute("INSERT INTO shot_assets(shot_id,asset_id,role,is_primary,order_index) VALUES('shot-review','image-first','keyframe',0,1)", [])
            .expect("first link");
        connection
            .execute("INSERT INTO shot_assets(shot_id,asset_id,role,is_primary,order_index) VALUES('shot-review','image-second','keyframe',1,2)", [])
            .expect("second link");
        connection
            .execute("INSERT INTO generation_tasks(id,project_id,shot_id,task_type,provider,model_id,model_version,prompt,parameters_json,status,created_at) VALUES('task-review',?1,'shot-review','image_generation','Registered model','comfy-review','registered','p','{}','running',?2)", rusqlite::params![project.id, stamp])
            .expect("task");
        drop(connection);
        let result = serde_json::json!({
            "id":"image-comfy",
            "asset_type":"image",
            "relative_path":"assets/generated/images/second.png",
            "mime_type":"image/png",
            "width":1024,
            "height":576,
            "provider":"ComfyUI",
            "model_id":"comfy-review",
            "model_version":"sdxl-v1",
            "prompt":"雨夜站台",
            "parameters":{"seed":41},
            "workflow_sha256":"abc"
        });
        workflow::apply_task_result(
            &project.id,
            "task-review",
            &root,
            "image_generation",
            &result,
            Some("shot-review"),
        )
        .expect("register generated asset");
        let connection = services::project_connection(&state, &project.id).expect("reconnect");
        let (provider, model_id, model_version): (String, String, String) = connection
            .query_row(
                "SELECT provider,model_id,model_version FROM generation_tasks WHERE id='task-review'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .expect("actual provenance");
        assert_eq!(
            (provider.as_str(), model_id.as_str(), model_version.as_str()),
            ("ComfyUI", "comfy-review", "sdxl-v1")
        );
        drop(connection);
        let rejected = workflow::review_generated_asset(
            &state,
            &project.id,
            "image-comfy",
            "reject",
            "构图不连续",
        )
        .expect("reject generated image");
        assert_eq!(rejected["review_status"], "reject");
        assert_eq!(rejected["is_primary"], false);
        let fallback = workflow::get_project_detail(&state, &project.id).expect("detail");
        assert_eq!(
            fallback["assets"]
                .as_array()
                .unwrap()
                .iter()
                .find(|asset| asset["id"] == "image-second")
                .unwrap()["is_primary"],
            true
        );
        let approved = workflow::review_generated_asset(
            &state,
            &project.id,
            "image-first",
            "approve",
            "肤色与服装稳定",
        )
        .expect("approve generated image");
        assert_eq!(approved["review_status"], "approve");
        assert_eq!(approved["is_primary"], true);
        let timeline = workflow::build_timeline(&state, &project.id).expect("build timeline");
        assert_eq!(timeline["tracks"][0]["clips"][0]["asset_id"], "image-first");
        for asset_id in ["image-second", "image-first"] {
            workflow::review_generated_asset(&state, &project.id, asset_id, "reject", "全部拒绝")
                .expect("reject remaining keyframes");
        }
        let regeneration = workflow::regenerate_impact(
            &state,
            &project.id,
            "shot",
            Some("shot-review"),
            vec!["shot-review".into()],
            Some("video"),
            None,
            None,
            None,
        )
        .expect("selective regeneration");
        assert_eq!(regeneration["tasks"], serde_json::json!([]));
        assert_eq!(regeneration["skipped"][0]["reason"], "missing_keyframe");
        let connection = services::project_connection(&state, &project.id).expect("connection");
        connection
            .execute("UPDATE shots SET is_locked=1 WHERE id='shot-review'", [])
            .expect("lock shot");
        drop(connection);
        let locked = workflow::review_generated_asset(
            &state,
            &project.id,
            "image-first",
            "reject",
            "锁定后",
        )
        .expect_err("locked asset review must fail");
        assert!(matches!(locked, crate::error::CoreError::Locked));
        let reviews: i64 = services::project_connection(&state, &project.id)
            .expect("connection")
            .query_row(
                "SELECT COUNT(*) FROM reviews WHERE project_id=?1 AND entity_type='asset' AND entity_id IN ('image-comfy','image-first','image-second')",
                rusqlite::params![project.id],
                |row| row.get(0),
            )
            .expect("review history");
        assert_eq!(reviews, 4);
    }

    #[test]
    fn registry_issues_are_isolated_from_healthy_projects() {
        let directory = tempfile::tempdir().expect("temp directory");
        let state = test_state(directory.path());
        let project = services::create_project(
            &state,
            ProjectCreateInput {
                name: "健康项目".into(),
                description: None,
                project_path: None,
                settings: ProjectSettings::default(),
            },
        )
        .expect("create project");
        let mut registry = services::project::read_registry(&state).expect("registry");
        registry.insert(
            "missing-project".into(),
            directory
                .path()
                .join("not-there")
                .to_string_lossy()
                .to_string(),
        );
        services::project::write_registry(&state, &registry).expect("write registry");

        let projects = services::list_projects(&state).expect("healthy list");
        assert_eq!(projects.len(), 1);
        assert_eq!(projects[0].id, project.id);
        let issues = services::registry_issues(&state).expect("issues");
        assert_eq!(issues.len(), 1);
        assert_eq!(issues[0]["project_id"], "missing-project");
    }

    #[test]
    fn backup_refuses_pending_tasks_and_cancel_cannot_overwrite_completed() {
        let directory = tempfile::tempdir().expect("temp directory");
        let state = test_state(directory.path());
        let project = services::create_project(
            &state,
            ProjectCreateInput {
                name: "任务一致性".into(),
                description: None,
                project_path: None,
                settings: ProjectSettings::default(),
            },
        )
        .expect("create project");
        let connection = services::project_connection(&state, &project.id).expect("connection");
        connection
            .execute(
                "INSERT INTO generation_tasks(id,project_id,task_type,status,created_at,finished_at) VALUES('pending-task',?1,'image_generation','queued','2026-12-31T00:00:00Z',NULL)",
                rusqlite::params![project.id],
            )
            .expect("pending task");
        let backup = workflow::backup_project(&state, &project.id)
            .expect_err("live backup must be rejected");
        assert!(matches!(backup, crate::error::CoreError::TaskConflict(_)));

        let unconfirmed = tauri::async_runtime::block_on(workflow::cancel_task(
            &state,
            &project.id,
            "pending-task",
        ))
        .expect_err("cancel without a remote id must remain unconfirmed");
        assert!(matches!(
            unconfirmed,
            crate::error::CoreError::Remote { ref code, .. } if code == "TASK_CANCEL_FAILED"
        ));
        let still_queued: String = connection
            .query_row(
                "SELECT status FROM generation_tasks WHERE id='pending-task'",
                [],
                |row| row.get(0),
            )
            .expect("still queued");
        assert_eq!(still_queued, "queued");

        connection
            .execute(
                "UPDATE generation_tasks SET status='completed',finished_at='2026-12-31T00:00:01Z' WHERE id='pending-task'",
                [],
            )
            .expect("complete task");
        assert!(!workflow::mark_task_cancelled(
            &connection,
            "pending-task",
            "2026-12-31T00:00:02Z",
        )
        .expect("conditional cancel"));
        let status: String = connection
            .query_row(
                "SELECT status FROM generation_tasks WHERE id='pending-task'",
                [],
                |row| row.get(0),
            )
            .expect("status");
        assert_eq!(status, "completed");
    }

    #[test]
    fn completed_render_does_not_mark_a_newer_timeline_version_as_rendered() {
        let directory = tempfile::tempdir().expect("temp directory");
        let state = test_state(directory.path());
        let project = services::create_project(
            &state,
            ProjectCreateInput {
                name: "渲染版本归属".into(),
                description: None,
                project_path: None,
                settings: ProjectSettings::default(),
            },
        )
        .expect("create project");
        let root = services::project_path(&state, &project.id).expect("root");
        std::fs::write(root.join("renders/mv.mp4"), b"rendered-video-placeholder")
            .expect("render output");
        let stamp = "2026-01-01T00:00:00Z";
        let connection = services::project_connection(&state, &project.id).expect("connection");
        connection
            .execute(
                "INSERT INTO timelines(id,project_id,version,name,duration,fps,width,height,timeline_json,status,created_at,updated_at) VALUES('timeline-render',?1,1,'待渲染',4,24,1920,1080,'{}','draft',?2,?2)",
                rusqlite::params![project.id, stamp],
            )
            .expect("timeline");
        connection
            .execute(
                "INSERT INTO generation_tasks(id,project_id,task_type,provider,model_id,model_version,prompt,parameters_json,input_assets_json,status,created_at) VALUES('task-render',?1,'final_render','MelodyStory','ffmpeg','system','渲染最终 MV','{}','[{\"id\":\"timeline-render\",\"role\":\"timeline\",\"version\":1}]','running',?2)",
                rusqlite::params![project.id, stamp],
            )
            .expect("render task");
        connection
            .execute(
                "UPDATE timelines SET version=2,status='draft' WHERE id='timeline-render'",
                [],
            )
            .expect("simulate edit while rendering");
        drop(connection);

        let result = serde_json::json!({
            "id":"rendered-asset",
            "relative_path":"renders/mv.mp4",
            "mime_type":"video/mp4",
            "width":1920,
            "height":1080,
            "duration":4.0,
            "provider":"MelodyStory",
            "model_id":"ffmpeg",
            "model_version":"system"
        });
        workflow::apply_task_result(
            &project.id,
            "task-render",
            &root,
            "final_render",
            &result,
            None,
        )
        .expect("register stale render");

        let connection = services::project_connection(&state, &project.id).expect("reconnect");
        let (task_status, result_json): (String, String) = connection
            .query_row(
                "SELECT status,result_json FROM generation_tasks WHERE id='task-render'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("task result");
        let normalized: serde_json::Value = serde_json::from_str(&result_json).expect("json");
        let timeline_status: String = connection
            .query_row(
                "SELECT status FROM timelines WHERE id='timeline-render'",
                [],
                |row| row.get(0),
            )
            .expect("timeline status");
        let warning_count: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM task_logs WHERE task_id='task-render' AND level='warning'",
                [],
                |row| row.get(0),
            )
            .expect("stale render warning");
        assert_eq!(task_status, "completed");
        assert_eq!(normalized["timeline_id"], "timeline-render");
        assert_eq!(normalized["timeline_version"], 1);
        assert_eq!(timeline_status, "draft");
        assert_eq!(warning_count, 1);
    }
}
