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
    let recovery_state = state.clone();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(state)
        .setup(move |_app| {
            services::workflow::recover_pending_tasks(recovery_state.clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::project_create,
            commands::project_list,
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
            commands::story_update,
            commands::story_approve,
            commands::visual_generate,
            commands::visual_bible_update,
            commands::visual_bible_approve,
            commands::storyboard_generate,
            commands::storyboard_approve,
            commands::shot_update,
            commands::shot_reorder,
            commands::shot_duplicate,
            commands::shot_delete,
            commands::shot_image_generate,
            commands::shot_video_generate,
            commands::timeline_auto_build,
            commands::timeline_get,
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
            "candidateCount": 1,
            "storyOptions": {
                "endingType": "hopeful",
                "characterCount": "auto",
                "allowDialogue": false
            }
        }))
        .expect("story request");
        assert_eq!(story.narrative_mode.as_deref(), Some("imagery_expansion"));
        assert_eq!(story.candidate_count, Some(1));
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
        assert_eq!(section_count, 2);
        assert_eq!(lyric, "校准后的歌词");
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

        let mut connection =
            crate::database::open_project_database(&root.join("database/project.db"))
                .expect("database for regeneration");
        let regenerated = serde_json::json!({
            "id": "bible-ref-2", "story_id": "story-ref", "version": 1,
            "art_style": {"primary": "cinematic"}, "color_palette": [], "camera_rules": [], "lighting_rules": [], "global_prompt": "",
            "character_bibles": [{"id": "character-1", "name": "林夏"}],
            "location_bibles": [{"id": "location-1", "name": "旧站"}]
        });
        workflow::apply_visual_bible(
            &mut connection,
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
        connection.execute("INSERT INTO storyboards(id,project_id,version,title,status,settings_json,storyboard_json,is_locked,created_at,updated_at) VALUES('board-edit',?1,1,'可编辑分镜','draft','{}','{}',0,?2,?2)", rusqlite::params![project.id, stamp]).expect("insert storyboard");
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
}
