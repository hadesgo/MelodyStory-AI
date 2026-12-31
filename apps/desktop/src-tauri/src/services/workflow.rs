use std::{
    collections::{BTreeMap, HashSet},
    fs::{self, File},
    io::{copy, Read},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use uuid::Uuid;
use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};

use crate::{
    database::{open_project_database, utc_now},
    error::{CoreError, CoreResult},
    models::{RenderOptions, StoryRequest, StoryboardRequest, VisualRequest},
};

use super::{list_projects, project_connection, project_path, read_project, AppState};

fn value_string(value: &Value, key: &str) -> String {
    value
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string()
}
fn value_array(value: Option<&Value>) -> Value {
    value
        .cloned()
        .filter(Value::is_array)
        .unwrap_or_else(|| json!([]))
}
fn sha256_file(path: &Path) -> CoreResult<String> {
    let mut file = File::open(path)?;
    let mut buffer = [0_u8; 64 * 1024];
    let mut hasher = Sha256::new();
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(hex::encode(hasher.finalize()))
}

pub fn get_project_detail(state: &AppState, project_id: &str) -> CoreResult<Value> {
    let connection = project_connection(state, project_id)?;
    let project = read_project(&connection, project_id)?;
    let analysis: Option<Value> = connection.query_row("SELECT analysis_json FROM audio_analyses WHERE project_id=?1 ORDER BY created_at DESC LIMIT 1", params![project_id], |row| row.get::<_, String>(0)).optional()?.and_then(|raw| serde_json::from_str(&raw).ok());
    let story: Option<Value> = connection
        .query_row(
            "SELECT story_json FROM stories WHERE project_id=?1 ORDER BY version DESC LIMIT 1",
            params![project_id],
            |row| row.get::<_, String>(0),
        )
        .optional()?
        .and_then(|raw| serde_json::from_str(&raw).ok());
    let visual_bible: Option<Value> = connection.query_row("SELECT bible_json FROM visual_bibles WHERE project_id=?1 ORDER BY version DESC LIMIT 1", params![project_id], |row| row.get::<_, String>(0)).optional()?.and_then(|raw| serde_json::from_str(&raw).ok());
    let storyboard: Option<Value> = connection.query_row("SELECT storyboard_json FROM storyboards WHERE project_id=?1 ORDER BY version DESC LIMIT 1", params![project_id], |row| row.get::<_, String>(0)).optional()?.and_then(|raw| serde_json::from_str(&raw).ok());
    let mut statement =
        connection.prepare("SELECT shot_json FROM shots ORDER BY order_index, shot_code")?;
    let shots: Vec<Value> = statement
        .query_map([], |row| row.get::<_, String>(0))?
        .filter_map(Result::ok)
        .filter_map(|raw| serde_json::from_str(&raw).ok())
        .collect();
    drop(statement);
    let timeline: Option<Value> = connection
        .query_row(
            "SELECT timeline_json FROM timelines WHERE project_id=?1 ORDER BY version DESC LIMIT 1",
            params![project_id],
            |row| row.get::<_, String>(0),
        )
        .optional()?
        .and_then(|raw| serde_json::from_str(&raw).ok());
    let assets = list_assets(&connection, project_id).unwrap_or_default();
    let tasks = list_tasks(state, Some(project_id), None, None)?;
    let lyrics_text =
        fs::read_to_string(project_path(state, project_id)?.join("source/lyrics/lyrics.lrc")).ok();
    Ok(
        json!({ "project": project, "analysis": analysis, "story": story, "visual_bible": visual_bible, "storyboard": storyboard, "shots": shots, "timeline": timeline, "assets": assets, "tasks": tasks, "lyrics_text": lyrics_text }),
    )
}

fn list_assets(connection: &Connection, project_id: &str) -> CoreResult<Vec<Value>> {
    let mut statement = connection.prepare("SELECT id,asset_type,relative_path,mime_type,file_size,checksum,width,height,duration,metadata_json,created_at FROM assets WHERE project_id=?1 ORDER BY created_at DESC")?;
    let rows = statement.query_map(params![project_id], |row| {
        let metadata: String = row.get(9)?;
        Ok(json!({"id":row.get::<_,String>(0)?,"project_id":project_id,"asset_type":row.get::<_,String>(1)?,"relative_path":row.get::<_,String>(2)?,"mime_type":row.get::<_,String>(3)?,"file_size":row.get::<_,i64>(4)?,"checksum":row.get::<_,String>(5)?,"width":row.get::<_,Option<i64>>(6)?,"height":row.get::<_,Option<i64>>(7)?,"duration":row.get::<_,Option<f64>>(8)?,"metadata":serde_json::from_str::<Value>(&metadata).unwrap_or_else(|_|json!({})),"created_at":row.get::<_,String>(10)?}))
    })?;
    Ok(rows.filter_map(Result::ok).collect())
}

pub fn import_audio(state: &AppState, project_id: &str, source_path: &str) -> CoreResult<Value> {
    let source = PathBuf::from(source_path);
    if !source.is_file() {
        return Err(CoreError::File("找不到音频文件".into()));
    }
    let extension = source
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_lowercase();
    if !["wav", "mp3", "flac", "m4a", "aac", "ogg", "opus"].contains(&extension.as_str()) {
        return Err(CoreError::File(
            "仅支持 wav / mp3 / flac / m4a / aac / ogg / opus".into(),
        ));
    }
    let root = project_path(state, project_id)?;
    let original_name = source
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("audio")
        .to_string();
    let safe_name = original_name
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || "._-".contains(character) {
                character
            } else {
                '_'
            }
        })
        .collect::<String>();
    let relative = format!(
        "source/audio/{}_{}",
        &Uuid::new_v4().simple().to_string()[..8],
        safe_name
    );
    let destination = root.join(&relative);
    fs::copy(&source, &destination)?;
    let checksum = sha256_file(&destination)?;
    let metadata = fs::metadata(&destination)?;
    let mime = match extension.as_str() {
        "wav" => "audio/wav",
        "mp3" => "audio/mpeg",
        "flac" => "audio/flac",
        "m4a" => "audio/mp4",
        _ => "audio/ogg",
    };
    let asset_id = Uuid::new_v4().to_string();
    let source_id = Uuid::new_v4().to_string();
    let connection = project_connection(state, project_id)?;
    let now = utc_now();
    connection.execute("INSERT INTO assets(id,project_id,asset_type,relative_path,mime_type,file_size,checksum,metadata_json,created_at) VALUES(?1,?2,'audio',?3,?4,?5,?6,?7,?8)", params![asset_id, project_id, relative, mime, metadata.len() as i64, checksum, json!({"original_name":original_name}).to_string(), now])?;
    connection.execute("INSERT INTO audio_sources(id,project_id,asset_id,format,checksum,created_at) VALUES(?1,?2,?3,?4,?5,?6)", params![source_id, project_id, asset_id, extension, checksum, now])?;
    connection.execute(
        "UPDATE projects SET current_stage='music',updated_at=?2 WHERE id=?1",
        params![project_id, now],
    )?;
    Ok(
        json!({"id":asset_id,"asset_type":"audio","relative_path":relative,"mime_type":mime,"file_size":metadata.len(),"checksum":checksum,"audio_source_id":source_id,"original_name":original_name}),
    )
}

pub fn import_lyrics(
    state: &AppState,
    project_id: &str,
    source_path: Option<String>,
    content: Option<String>,
) -> CoreResult<Value> {
    let text = if let Some(content) = content {
        content
    } else if let Some(path) = source_path {
        fs::read_to_string(path)
            .map_err(|error| CoreError::File(format!("无法读取歌词文件：{error}")))?
    } else {
        return Err(CoreError::Invalid("需要歌词文本或文件路径".into()));
    };
    if text.len() > 2_000_000 {
        return Err(CoreError::Invalid("歌词文件超过 2 MB".into()));
    }
    let root = project_path(state, project_id)?;
    let destination = root.join("source/lyrics/lyrics.lrc");
    fs::write(&destination, &text)?;
    Ok(
        json!({"text":text,"relative_path":"source/lyrics/lyrics.lrc","line_count":text.lines().filter(|line| !line.trim().is_empty()).count()}),
    )
}

pub fn get_lyrics(state: &AppState, project_id: &str) -> CoreResult<Value> {
    let path = project_path(state, project_id)?.join("source/lyrics/lyrics.lrc");
    let text = fs::read_to_string(&path).unwrap_or_default();
    Ok(json!({"text":text,"relative_path":"source/lyrics/lyrics.lrc","exists":path.is_file()}))
}

pub fn resolve_asset_path(
    state: &AppState,
    project_id: &str,
    relative_path: &str,
) -> CoreResult<String> {
    let relative = Path::new(relative_path);
    if relative.is_absolute()
        || relative
            .components()
            .any(|component| matches!(component, std::path::Component::ParentDir))
    {
        return Err(CoreError::File("素材路径必须是项目内相对路径".into()));
    }
    let root = project_path(state, project_id)?.canonicalize()?;
    let target = root
        .join(relative)
        .canonicalize()
        .map_err(|_| CoreError::NotFound)?;
    if !target.starts_with(&root) || !target.is_file() {
        return Err(CoreError::File("素材不存在或不在授权项目目录内".into()));
    }
    Ok(target.to_string_lossy().to_string())
}

fn reference_entity(entity_type: &str) -> CoreResult<(&'static str, &'static str, &'static str)> {
    match entity_type {
        "character" => Ok(("characters", "character_bibles", "character_reference")),
        "location" => Ok(("locations", "location_bibles", "location_reference")),
        other => Err(CoreError::Invalid(format!(
            "参考资产对象类型仅支持 character 或 location，收到 {other}"
        ))),
    }
}

/// Import a user-selected image into the project and attach it to one Visual Bible
/// entity. Replacing a reference always creates a new asset and Bible version.
pub fn import_reference_asset(
    state: &AppState,
    project_id: &str,
    entity_type: &str,
    entity_id: &str,
    source_path: &str,
) -> CoreResult<Value> {
    let (table, bible_key, role) = reference_entity(entity_type)?;
    let source = PathBuf::from(source_path);
    if !source.is_file() {
        return Err(CoreError::File("找不到参考图片文件".into()));
    }
    let extension = source
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_lowercase();
    let mime = match extension.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        _ => {
            return Err(CoreError::File("参考图片仅支持 PNG、JPG 或 WebP".into()));
        }
    };
    let source_size = fs::metadata(&source)?.len();
    if source_size == 0 || source_size > 20 * 1024 * 1024 {
        return Err(CoreError::File(
            "参考图片必须大于 0 字节且不超过 20 MB".into(),
        ));
    }
    let mut header = [0_u8; 12];
    let header_length = File::open(&source)?.read(&mut header)?;
    let signature_matches = match extension.as_str() {
        "png" => header_length >= 8 && header[..8] == [137, 80, 78, 71, 13, 10, 26, 10],
        "jpg" | "jpeg" => header_length >= 3 && header[..3] == [255, 216, 255],
        "webp" => header_length >= 12 && &header[..4] == b"RIFF" && &header[8..12] == b"WEBP",
        _ => false,
    };
    if !signature_matches {
        return Err(CoreError::File(
            "参考图片内容与 PNG / JPG / WebP 扩展名不匹配".into(),
        ));
    }
    let root = project_path(state, project_id)?;
    let connection = project_connection(state, project_id)?;
    let (bible_id, version, raw_bible, locked): (String, i64, String, bool) = connection
        .query_row(
            "SELECT id,version,bible_json,is_locked FROM visual_bibles WHERE project_id=?1 ORDER BY version DESC LIMIT 1",
            params![project_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get::<_, i64>(3)? != 0)),
        )
        .optional()?
        .ok_or_else(|| CoreError::Invalid("请先生成视觉规范".into()))?;
    if locked {
        return Err(CoreError::Locked);
    }
    let mut bible: Value = serde_json::from_str(&raw_bible)?;
    let entries = bible[bible_key]
        .as_array_mut()
        .ok_or_else(|| CoreError::Storage("视觉规范结构无效".into()))?;
    if !entries
        .iter()
        .any(|entry| entry["id"].as_str() == Some(entity_id))
    {
        return Err(CoreError::NotFound);
    }

    let safe_entity = entity_id
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || "-_".contains(character) {
                character
            } else {
                '_'
            }
        })
        .take(48)
        .collect::<String>();
    let destination_dir = root.join("assets/references").join(table);
    fs::create_dir_all(&destination_dir)?;
    let relative = format!(
        "assets/references/{table}/{safe_entity}_{}.{extension}",
        &Uuid::new_v4().simple().to_string()[..8]
    );
    let destination = root.join(&relative);
    fs::copy(&source, &destination)?;
    let canonical_root = root.canonicalize()?;
    let canonical_destination = destination.canonicalize()?;
    if !canonical_destination.starts_with(&canonical_root) {
        let _ = fs::remove_file(&destination);
        return Err(CoreError::File("参考图片目标路径越界".into()));
    }

    let asset_id = Uuid::new_v4().to_string();
    let now = utc_now();
    let original_name = source
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("reference")
        .to_string();
    let metadata = json!({
        "role": role,
        "entity_type": entity_type,
        "entity_id": entity_id,
        "original_name": original_name
    });
    let persistence = (|| -> CoreResult<i64> {
        let checksum = sha256_file(&destination)?;
        let tx = connection.unchecked_transaction()?;
        tx.execute(
            "INSERT INTO assets(id,project_id,asset_type,relative_path,mime_type,file_size,checksum,metadata_json,created_at) VALUES(?1,?2,'image',?3,?4,?5,?6,?7,?8)",
            params![asset_id, project_id, relative, mime, source_size as i64, checksum, metadata.to_string(), now],
        )?;
        let updated = if table == "characters" {
            tx.execute(
                "UPDATE characters SET reference_asset_id=?1,status='reference_ready' WHERE id=?2 AND project_id=?3",
                params![asset_id, entity_id, project_id],
            )?
        } else {
            tx.execute(
                "UPDATE locations SET reference_asset_id=?1 WHERE id=?2 AND project_id=?3",
                params![asset_id, entity_id, project_id],
            )?
        };
        if updated != 1 {
            return Err(CoreError::NotFound);
        }
        for entry in bible[bible_key].as_array_mut().into_iter().flatten() {
            if entry["id"].as_str() == Some(entity_id) {
                entry["reference_asset_id"] = json!(asset_id);
            }
        }
        let next_version = version + 1;
        bible["version"] = json!(next_version);
        bible["status"] = json!("draft");
        tx.execute(
            "UPDATE visual_bibles SET version=?2,bible_json=?3,status='draft',updated_at=?4 WHERE id=?1",
            params![bible_id, next_version, bible.to_string(), now],
        )?;
        record_version(
            &tx,
            project_id,
            "visual_bible",
            &bible_id,
            version,
            &serde_json::from_str(&raw_bible)?,
            &format!(
                "导入{}参考图：{original_name}",
                if entity_type == "character" {
                    "角色"
                } else {
                    "场景"
                }
            ),
        )?;
        tx.execute(
            "UPDATE projects SET updated_at=?2 WHERE id=?1",
            params![project_id, now],
        )?;
        tx.commit()?;
        Ok(next_version)
    })();
    let next_version = match persistence {
        Ok(version) => version,
        Err(error) => {
            let _ = fs::remove_file(&destination);
            return Err(error);
        }
    };
    Ok(json!({
        "id": asset_id,
        "project_id": project_id,
        "asset_type": "image",
        "relative_path": relative,
        "mime_type": mime,
        "file_size": source_size,
        "checksum": sha256_file(&destination)?,
        "metadata": metadata,
        "created_at": now,
        "visual_bible_version": next_version
    }))
}

fn insert_local_task(
    connection: &Connection,
    project_id: &str,
    task_type: &str,
    shot_id: Option<&str>,
    prompt: &str,
    parameters: &Value,
    parent: Option<&str>,
    retry_count: i64,
) -> CoreResult<String> {
    let id = Uuid::new_v4().to_string();
    connection.execute("INSERT INTO generation_tasks(id,project_id,parent_task_id,shot_id,task_type,provider,model_id,model_version,prompt,parameters_json,input_assets_json,output_assets_json,status,progress,retry_count,created_at) VALUES(?1,?2,?3,?4,?5,'melodystory','local-procedural-v1','1.0.0',?6,?7,'[]','[]','queued',0,?8,?9)", params![id, project_id, parent, shot_id, task_type, prompt, parameters.to_string(), retry_count, utc_now()])?;
    connection.execute("INSERT INTO task_logs(id,task_id,level,message,created_at) VALUES(?1,?2,'info','任务已创建并持久化',?3)", params![Uuid::new_v4().to_string(), id, utc_now()])?;
    Ok(id)
}

fn update_task(connection: &Connection, task_id: &str, status: &str, progress: f64, message: &str) {
    let _ = connection.execute("UPDATE generation_tasks SET status=?2,progress=?3,started_at=CASE WHEN ?2='running' AND started_at IS NULL THEN ?4 ELSE started_at END,finished_at=CASE WHEN ?2 IN ('completed','failed','cancelled') THEN ?4 ELSE finished_at END WHERE id=?1", params![task_id, status, progress, utc_now()]);
    let _ = connection.execute(
        "INSERT INTO task_logs(id,task_id,level,message,created_at) VALUES(?1,?2,?3,?4,?5)",
        params![
            Uuid::new_v4().to_string(),
            task_id,
            if status == "failed" { "error" } else { "info" },
            message,
            utc_now()
        ],
    );
}

pub(crate) fn sync_remote_logs(connection: &Connection, local_id: &str, task: &Value) {
    for entry in task["logs"].as_array().into_iter().flatten() {
        let Some(id) = entry["id"].as_str().filter(|value| !value.is_empty()) else {
            continue;
        };
        let message = value_string(entry, "message");
        if message.is_empty() {
            continue;
        }
        let level = match value_string(entry, "level").as_str() {
            "debug" | "warning" | "error" => value_string(entry, "level"),
            _ => "info".into(),
        };
        let created_at = entry
            .get("created_at")
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty())
            .map(str::to_string)
            .unwrap_or_else(utc_now);
        let metadata = json!({
            "source": "ai_service",
            "stage": value_string(entry, "stage"),
            "progress": entry["progress"].as_f64()
        });
        let _ = connection.execute(
            "INSERT OR IGNORE INTO task_logs(id,task_id,level,message,metadata_json,created_at) VALUES(?1,?2,?3,?4,?5,?6)",
            params![id, local_id, level, message, metadata.to_string(), created_at],
        );
    }
}

pub fn spawn_remote(
    state: AppState,
    project_id: String,
    local_id: String,
    task_type: String,
    endpoint: String,
    body: Value,
    shot_id: Option<String>,
    prompt: String,
) {
    spawn_remote_with_id(
        state, project_id, local_id, task_type, endpoint, body, shot_id, prompt, None,
    );
}

#[allow(clippy::too_many_arguments)]
fn spawn_remote_with_id(
    state: AppState,
    project_id: String,
    local_id: String,
    task_type: String,
    endpoint: String,
    body: Value,
    shot_id: Option<String>,
    _prompt: String,
    existing_remote_id: Option<String>,
) {
    tauri::async_runtime::spawn(async move {
        let root = match project_path(&state, &project_id) {
            Ok(value) => value,
            Err(error) => {
                mark_failed(&state, &project_id, &local_id, error.to_string());
                return;
            }
        };
        let remote_id = if let Some(remote_id) = existing_remote_id {
            if let Ok(connection) = open_project_database(&root.join("database/project.db")) {
                update_task(
                    &connection,
                    &local_id,
                    "running",
                    2.0,
                    "正在恢复已提交的 AI 任务",
                );
            }
            remote_id
        } else {
            if let Ok(connection) = open_project_database(&root.join("database/project.db")) {
                update_task(&connection, &local_id, "running", 2.0, "正在提交给 AI 服务");
            }
            let started = match state.service.post(&endpoint, body.clone()).await {
                Ok(value) => value,
                Err(error) => {
                    mark_failed(&state, &project_id, &local_id, error.to_string());
                    return;
                }
            };
            let remote_id = value_string(&started, "task_id");
            if remote_id.is_empty() {
                mark_failed(
                    &state,
                    &project_id,
                    &local_id,
                    "AI 服务未返回任务 ID".into(),
                );
                return;
            }
            if let Ok(connection) = open_project_database(&root.join("database/project.db")) {
                let _ = connection.execute(
                    "UPDATE generation_tasks SET remote_task_id=?2 WHERE id=?1",
                    params![local_id, remote_id],
                );
            }
            remote_id
        };
        let configured_timeout = std::env::var("MELODYSTORY_TASK_TIMEOUT_SECONDS")
            .ok()
            .and_then(|value| value.parse::<f64>().ok())
            .filter(|value| value.is_finite() && *value > 0.0 && *value <= 86_400.0)
            .unwrap_or(1800.0);
        let deadline = Instant::now() + Duration::from_secs_f64(configured_timeout + 30.0);
        loop {
            if Instant::now() > deadline {
                mark_failed_value(
                    &state,
                    &root,
                    &local_id,
                    &json!({"code":"TASK_TIMEOUT","message":"任务执行超时，已取消远端任务"}),
                );
                let _ = state.service.cancel(&remote_id).await;
                return;
            }
            let cancelled = open_project_database(&root.join("database/project.db"))
                .ok()
                .and_then(|connection| {
                    connection
                        .query_row(
                            "SELECT status FROM generation_tasks WHERE id=?1",
                            params![local_id],
                            |row| row.get::<_, String>(0),
                        )
                        .ok()
                })
                .map(|status| status == "cancelled")
                .unwrap_or(false);
            if cancelled {
                let _ = state.service.cancel(&remote_id).await;
                return;
            }
            match state.service.get(&format!("/tasks/{remote_id}")).await {
                Ok(task) => {
                    if let Ok(connection) = open_project_database(&root.join("database/project.db"))
                    {
                        sync_remote_logs(&connection, &local_id, &task);
                    }
                    match task
                        .get("status")
                        .and_then(Value::as_str)
                        .unwrap_or("running")
                    {
                        "completed" => {
                            let result = task.get("result").cloned().unwrap_or(Value::Null);
                            match apply_task_result(
                                &state,
                                &project_id,
                                &local_id,
                                &root,
                                &task_type,
                                &result,
                                shot_id.as_deref(),
                            ) {
                                Ok(outputs) => {
                                    if let Ok(connection) =
                                        open_project_database(&root.join("database/project.db"))
                                    {
                                        let _ = connection.execute("UPDATE generation_tasks SET status='completed',progress=100,result_json=?2,output_assets_json=?3,finished_at=?4 WHERE id=?1", params![local_id, result.to_string(), outputs.to_string(), utc_now()]);
                                        update_task(
                                            &connection,
                                            &local_id,
                                            "completed",
                                            100.0,
                                            "任务完成，结果已写入项目",
                                        );
                                    }
                                }
                                Err(error) => {
                                    mark_failed(&state, &project_id, &local_id, error.to_string())
                                }
                            }
                            return;
                        }
                        "failed" => {
                            let error = task
                                .get("error")
                                .cloned()
                                .unwrap_or_else(|| json!({"message":"AI 任务失败"}));
                            mark_failed_value(&state, &root, &local_id, &error);
                            return;
                        }
                        "cancelled" => {
                            if let Ok(connection) =
                                open_project_database(&root.join("database/project.db"))
                            {
                                update_task(&connection, &local_id, "cancelled", 0.0, "任务已取消");
                            }
                            return;
                        }
                        _ => {
                            let progress =
                                task.get("progress").and_then(Value::as_f64).unwrap_or(5.0);
                            let message = value_string(&task, "message");
                            if let Ok(connection) =
                                open_project_database(&root.join("database/project.db"))
                            {
                                let _ = connection.execute("UPDATE generation_tasks SET status='running',progress=?2,prompt=CASE WHEN ?3='' THEN prompt ELSE ?3 END WHERE id=?1", params![local_id, progress, message]);
                            }
                        }
                    }
                }
                Err(error) => {
                    mark_failed(&state, &project_id, &local_id, error.to_string());
                    return;
                }
            }
            tokio::time::sleep(Duration::from_millis(180)).await;
        }
    });
}

#[derive(Debug, Clone)]
pub(crate) struct PendingTaskSnapshot {
    pub project_id: String,
    pub id: String,
    pub task_type: String,
    pub shot_id: Option<String>,
    pub prompt: String,
    pub parameters: Value,
    pub remote_task_id: Option<String>,
}

/// Read the durable task rows that must be reattached after the desktop process starts.
pub(crate) fn pending_task_snapshots(state: &AppState) -> CoreResult<Vec<PendingTaskSnapshot>> {
    let mut snapshots = Vec::new();
    for project in list_projects(state)? {
        let connection = project_connection(state, &project.id)?;
        let mut statement = connection.prepare(
            "SELECT id,task_type,shot_id,prompt,parameters_json,remote_task_id FROM generation_tasks WHERE project_id=?1 AND status IN ('queued','running') ORDER BY created_at",
        )?;
        let rows = statement.query_map(params![project.id], |row| {
            Ok(PendingTaskSnapshot {
                project_id: project.id.clone(),
                id: row.get(0)?,
                task_type: row.get(1)?,
                shot_id: row.get(2)?,
                prompt: row.get(3)?,
                parameters: serde_json::from_str::<Value>(&row.get::<_, String>(4)?)
                    .unwrap_or_else(|_| json!({})),
                remote_task_id: row.get(5)?,
            })
        })?;
        snapshots.extend(rows.filter_map(Result::ok));
    }
    Ok(snapshots)
}

fn endpoint_for_task(
    task_type: &str,
    project_id: &str,
    shot_id: Option<&str>,
) -> CoreResult<String> {
    let endpoint = match task_type {
        "music_analysis" => format!("/projects/{project_id}/music/analyze"),
        "story_generation" => format!("/projects/{project_id}/stories/generate"),
        "visual_bible_generation" => format!("/projects/{project_id}/visual-bibles/generate"),
        "storyboard_generation" => format!("/projects/{project_id}/storyboards/generate"),
        "image_generation" => format!("/shots/{}/images/generate", shot_id.unwrap_or_default()),
        "video_generation" => format!("/shots/{}/videos/generate", shot_id.unwrap_or_default()),
        "final_render" => format!("/projects/{project_id}/render"),
        _ => return Err(CoreError::Invalid("未知任务类型".into())),
    };
    Ok(endpoint)
}

/// Reattach polling to Python tasks that survived a desktop restart. Tasks submitted without a
/// persisted remote id are safely recreated from their durable request body.
pub fn recover_pending_tasks(state: AppState) {
    let snapshots = match pending_task_snapshots(&state) {
        Ok(value) => value,
        Err(_) => return,
    };
    for task in snapshots {
        let endpoint =
            match endpoint_for_task(&task.task_type, &task.project_id, task.shot_id.as_deref()) {
                Ok(value) => value,
                Err(_) => continue,
            };
        spawn_remote_with_id(
            state.clone(),
            task.project_id,
            task.id,
            task.task_type,
            endpoint,
            task.parameters,
            task.shot_id,
            task.prompt,
            task.remote_task_id,
        );
    }
}

fn mark_failed(state: &AppState, project_id: &str, local_id: &str, message: String) {
    if let Ok(path) = project_path(state, project_id) {
        if let Ok(connection) = open_project_database(&path.join("database/project.db")) {
            mark_failed_value(
                state,
                &path,
                local_id,
                &json!({"code":"SERVICE_UNAVAILABLE","message":message}),
            );
            let _ = connection;
        }
    }
}
fn mark_failed_value(_state: &AppState, root: &Path, local_id: &str, error: &Value) {
    if let Ok(connection) = open_project_database(&root.join("database/project.db")) {
        let message = error
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("任务失败");
        let _ = connection.execute(
            "UPDATE generation_tasks SET status='failed',error_json=?2,finished_at=?3 WHERE id=?1",
            params![local_id, error.to_string(), utc_now()],
        );
        let _ = connection.execute("INSERT INTO task_logs(id,task_id,level,message,created_at) VALUES(?1,?2,'error',?3,?4)", params![Uuid::new_v4().to_string(), local_id, message, utc_now()]);
    }
}

fn apply_task_result(
    state: &AppState,
    project_id: &str,
    local_id: &str,
    root: &Path,
    task_type: &str,
    result: &Value,
    shot_id: Option<&str>,
) -> CoreResult<Value> {
    let mut connection = open_project_database(&root.join("database/project.db"))?;
    let now = utc_now();
    match task_type {
        "music_analysis" => apply_analysis(&mut connection, project_id, result, &now)?,
        "story_generation" => apply_story(&mut connection, project_id, result, &now)?,
        "visual_bible_generation" => apply_visual_bible(&mut connection, project_id, result, &now)?,
        "storyboard_generation" => apply_storyboard(&mut connection, project_id, result, &now)?,
        "image_generation" | "video_generation" => {
            let asset = register_generated_asset(
                &mut connection,
                project_id,
                root,
                result,
                if task_type == "image_generation" {
                    "image"
                } else {
                    "video"
                },
                if task_type == "image_generation" {
                    "keyframe"
                } else {
                    "video"
                },
                shot_id,
                &now,
            )?;
            return Ok(json!([{ "id": asset["id"] }]));
        }
        "final_render" => {
            let asset = register_generated_asset(
                &mut connection,
                project_id,
                root,
                result,
                "video",
                "render",
                None,
                &now,
            )?;
            connection.execute("UPDATE timelines SET status='rendered',updated_at=?2 WHERE id=(SELECT id FROM timelines WHERE project_id=?1 ORDER BY version DESC LIMIT 1)", params![project_id, now])?;
            return Ok(json!([{ "id": asset["id"] }]));
        }
        _ => return Err(CoreError::Invalid(format!("未知任务类型：{task_type}"))),
    }
    connection.execute(
        "UPDATE projects SET current_stage=?2,updated_at=?3 WHERE id=?1",
        params![
            project_id,
            match task_type {
                "music_analysis" => "music",
                "story_generation" => "story",
                "visual_bible_generation" => "visual",
                "storyboard_generation" => "storyboard",
                _ => "creation",
            },
            now
        ],
    )?;
    let _ = local_id;
    let _ = state;
    Ok(json!([]))
}

fn apply_analysis(
    connection: &mut Connection,
    project_id: &str,
    result: &Value,
    now: &str,
) -> CoreResult<()> {
    let id = value_string(result, "id");
    if id.is_empty() {
        return Err(CoreError::Invalid("分析结果缺少 ID".into()));
    }
    let audio_asset = value_string(result, "audio_asset_id");
    let audio_source: Option<String> = connection
        .query_row(
            "SELECT id FROM audio_sources WHERE project_id=?1 AND asset_id=?2",
            params![project_id, audio_asset],
            |row| row.get(0),
        )
        .optional()?;
    let tx = connection.transaction()?;
    tx.execute("INSERT OR REPLACE INTO audio_analyses(id,project_id,audio_source_id,version,bpm,duration,key_signature,time_signature,analysis_json,status,created_at) VALUES(?1,?2,?3,COALESCE((SELECT MAX(version)+1 FROM audio_analyses WHERE project_id=?2),1),?4,?5,?6,?7,?8,'ready',?9)", params![id, project_id, audio_source, result["bpm"].as_f64().unwrap_or(0.0), result["duration"].as_f64().unwrap_or(0.0), value_string(result, "key_signature"), value_string(result, "time_signature"), result.to_string(), now])?;
    for (index, section) in result["sections"]
        .as_array()
        .into_iter()
        .flatten()
        .enumerate()
    {
        tx.execute("INSERT OR REPLACE INTO song_sections(id,analysis_id,section_type,start_time,end_time,confidence,order_index,metadata_json) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)", params![value_string(section,"id"), id, value_string(section,"section_type"), section["start_time"].as_f64().unwrap_or(0.0), section["end_time"].as_f64().unwrap_or(0.0), section["confidence"].as_f64().unwrap_or(0.0), index as i64, json!({"label":value_string(section,"label"),"energy":section["energy"]}).to_string()])?;
    }
    for beat in result["beats"].as_array().into_iter().flatten() {
        tx.execute("INSERT OR REPLACE INTO beat_events(id,analysis_id,timestamp,beat_index,bar_index,beat_strength,event_type) VALUES(?1,?2,?3,?4,?5,?6,?7)", params![Uuid::new_v4().to_string(), id, beat["timestamp"].as_f64().unwrap_or(0.0), beat["beat_index"].as_i64().unwrap_or(0), beat["bar_index"].as_i64().unwrap_or(0), beat["strength"].as_f64().unwrap_or(0.0), value_string(beat,"event_type")])?;
    }
    for point in result["emotion_curve"].as_array().into_iter().flatten() {
        tx.execute("INSERT OR REPLACE INTO emotion_curves(id,analysis_id,timestamp,valence,arousal,intensity,emotion_label,source) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)", params![Uuid::new_v4().to_string(), id, point["timestamp"].as_f64().unwrap_or(0.0), point["valence"].as_f64().unwrap_or(0.0), point["arousal"].as_f64().unwrap_or(0.0), point["intensity"].as_f64().unwrap_or(0.0), value_string(point,"emotion_label"), value_string(point,"source")])?;
    }
    tx.execute(
        "DELETE FROM lyrics WHERE project_id=?1",
        params![project_id],
    )?;
    for line in result["lyrics"].as_array().into_iter().flatten() {
        tx.execute("INSERT OR REPLACE INTO lyrics(id,project_id,analysis_id,line_index,text,start_time,end_time,section_id,emotion,metadata_json) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)", params![value_string(line,"id"), project_id, id, line["line_index"].as_i64().unwrap_or(0), value_string(line,"text"), line["start_time"].as_f64(), line["end_time"].as_f64(), line["section_id"].as_str(), value_string(line,"emotion"), line.get("metadata").cloned().unwrap_or_else(||json!({})).to_string()])?;
    }
    let version: i64 = tx.query_row(
        "SELECT version FROM audio_analyses WHERE id=?1",
        params![id],
        |row| row.get(0),
    )?;
    record_version(
        &tx,
        project_id,
        "music_analysis",
        &id,
        version,
        result,
        "AI 音乐分析",
    )?;
    tx.commit()?;
    Ok(())
}

fn sync_analysis_content(
    connection: &Connection,
    project_id: &str,
    analysis_id: &str,
    analysis: &Value,
) -> CoreResult<()> {
    connection.execute(
        "DELETE FROM song_sections WHERE analysis_id=?1",
        params![analysis_id],
    )?;
    for (index, section) in analysis["sections"]
        .as_array()
        .into_iter()
        .flatten()
        .enumerate()
    {
        connection.execute(
            "INSERT INTO song_sections(id,analysis_id,section_type,start_time,end_time,confidence,order_index,metadata_json) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
            params![
                value_string(section, "id"),
                analysis_id,
                value_string(section, "section_type"),
                section["start_time"].as_f64().unwrap_or(0.0),
                section["end_time"].as_f64().unwrap_or(0.0),
                section["confidence"].as_f64().unwrap_or(0.0),
                index as i64,
                json!({"label": value_string(section, "label"), "energy": section["energy"]}).to_string()
            ],
        )?;
    }
    connection.execute(
        "DELETE FROM beat_events WHERE analysis_id=?1",
        params![analysis_id],
    )?;
    for beat in analysis["beats"].as_array().into_iter().flatten() {
        connection.execute(
            "INSERT INTO beat_events(id,analysis_id,timestamp,beat_index,bar_index,beat_strength,event_type) VALUES(?1,?2,?3,?4,?5,?6,?7)",
            params![
                Uuid::new_v4().to_string(),
                analysis_id,
                beat["timestamp"].as_f64().unwrap_or(0.0),
                beat["beat_index"].as_i64().unwrap_or(0),
                beat["bar_index"].as_i64().unwrap_or(0),
                beat["strength"].as_f64().unwrap_or(0.0),
                value_string(beat, "event_type")
            ],
        )?;
    }
    connection.execute(
        "DELETE FROM emotion_curves WHERE analysis_id=?1",
        params![analysis_id],
    )?;
    for point in analysis["emotion_curve"].as_array().into_iter().flatten() {
        connection.execute(
            "INSERT INTO emotion_curves(id,analysis_id,timestamp,valence,arousal,intensity,emotion_label,source) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
            params![
                Uuid::new_v4().to_string(),
                analysis_id,
                point["timestamp"].as_f64().unwrap_or(0.0),
                point["valence"].as_f64().unwrap_or(0.0),
                point["arousal"].as_f64().unwrap_or(0.0),
                point["intensity"].as_f64().unwrap_or(0.0),
                value_string(point, "emotion_label"),
                value_string(point, "source")
            ],
        )?;
    }
    connection.execute(
        "DELETE FROM lyrics WHERE project_id=?1",
        params![project_id],
    )?;
    for line in analysis["lyrics"].as_array().into_iter().flatten() {
        connection.execute(
            "INSERT INTO lyrics(id,project_id,analysis_id,line_index,text,start_time,end_time,section_id,emotion,metadata_json) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
            params![
                value_string(line, "id"),
                project_id,
                analysis_id,
                line["line_index"].as_i64().unwrap_or(0),
                value_string(line, "text"),
                line["start_time"].as_f64(),
                line["end_time"].as_f64(),
                line["section_id"].as_str(),
                value_string(line, "emotion"),
                line.get("metadata").cloned().unwrap_or_else(|| json!({})).to_string()
            ],
        )?;
    }
    Ok(())
}

pub fn update_analysis(
    state: &AppState,
    project_id: &str,
    analysis_id: &str,
    patch: &Value,
    reason: &str,
) -> CoreResult<Value> {
    let mut connection = project_connection(state, project_id)?;
    let (version, duration, raw): (i64, f64, String) = connection
        .query_row(
            "SELECT version,duration,analysis_json FROM audio_analyses WHERE id=?1 AND project_id=?2",
            params![analysis_id, project_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?
        .ok_or(CoreError::NotFound)?;
    let mut analysis: Value = serde_json::from_str(&raw)?;
    let changes = patch
        .as_object()
        .ok_or_else(|| CoreError::Invalid("分析校准内容必须是对象".into()))?;
    if let Some(key) = changes.keys().find(|key| {
        !matches!(
            key.as_str(),
            "bpm" | "key_signature" | "sections" | "lyrics" | "beats"
        )
    }) {
        return Err(CoreError::Invalid(format!("不支持修改分析字段 {key}")));
    }

    if let Some(value) = changes.get("bpm") {
        let bpm = value
            .as_f64()
            .filter(|value| value.is_finite() && (20.0..=300.0).contains(value))
            .ok_or_else(|| CoreError::Invalid("BPM 必须在 20 到 300 之间".into()))?;
        analysis["bpm"] = json!(bpm);
    }
    if let Some(value) = changes.get("key_signature") {
        let key = value
            .as_str()
            .map(str::trim)
            .filter(|value| !value.is_empty() && value.chars().count() <= 32)
            .ok_or_else(|| CoreError::Invalid("调性必须是最多 32 个字符的文本".into()))?;
        analysis["key_signature"] = json!(key);
    }

    if let Some(value) = changes.get("sections") {
        let sections = value
            .as_array()
            .ok_or_else(|| CoreError::Invalid("sections 必须是数组".into()))?;
        if sections.is_empty() {
            return Err(CoreError::Invalid("至少需要保留一个歌曲段落".into()));
        }
        let mut ids = HashSet::new();
        let mut normalized = Vec::with_capacity(sections.len());
        let mut previous_end = 0.0;
        for (index, section) in sections.iter().enumerate() {
            let object = section
                .as_object()
                .ok_or_else(|| CoreError::Invalid("段落结构无效".into()))?;
            let id = value_string(section, "id");
            if id.is_empty() || !ids.insert(id.clone()) {
                return Err(CoreError::Invalid("段落 ID 不能为空或重复".into()));
            }
            let start = section["start_time"]
                .as_f64()
                .filter(|value| value.is_finite() && *value >= 0.0)
                .ok_or_else(|| CoreError::Invalid("段落开始时间无效".into()))?;
            let end = section["end_time"]
                .as_f64()
                .filter(|value| value.is_finite() && *value > start && *value <= duration + 0.02)
                .ok_or_else(|| CoreError::Invalid("段落结束时间无效或超出歌曲时长".into()))?;
            if index == 0 && start.abs() > 0.02 {
                return Err(CoreError::Invalid("第一个段落必须从 0 秒开始".into()));
            }
            if index > 0 && (start - previous_end).abs() > 0.02 {
                return Err(CoreError::Invalid("歌曲段落必须连续且不能重叠".into()));
            }
            let section_type = value_string(section, "section_type");
            if section_type.is_empty() {
                return Err(CoreError::Invalid("段落类型不能为空".into()));
            }
            let confidence = section["confidence"]
                .as_f64()
                .filter(|value| (0.0..=1.0).contains(value))
                .ok_or_else(|| CoreError::Invalid("段落置信度必须在 0 到 1 之间".into()))?;
            let energy = section["energy"]
                .as_f64()
                .filter(|value| (0.0..=1.0).contains(value))
                .ok_or_else(|| CoreError::Invalid("段落能量必须在 0 到 1 之间".into()))?;
            let mut next = object.clone();
            next.insert("id".into(), json!(id));
            next.insert("start_time".into(), json!(start));
            next.insert("end_time".into(), json!(end));
            next.insert("order_index".into(), json!(index));
            next.insert("confidence".into(), json!(confidence));
            next.insert("energy".into(), json!(energy));
            previous_end = end;
            normalized.push(Value::Object(next));
        }
        if (previous_end - duration).abs() > 0.05 {
            return Err(CoreError::Invalid("歌曲段落必须覆盖完整音频时长".into()));
        }
        analysis["sections"] = Value::Array(normalized);
    }

    if let Some(value) = changes.get("beats") {
        let beats = value
            .as_array()
            .ok_or_else(|| CoreError::Invalid("beats 必须是数组".into()))?;
        let mut normalized = Vec::with_capacity(beats.len());
        let mut previous_timestamp = -1.0;
        for (index, beat) in beats.iter().enumerate() {
            let object = beat
                .as_object()
                .ok_or_else(|| CoreError::Invalid("拍点结构无效".into()))?;
            let timestamp = beat["timestamp"]
                .as_f64()
                .filter(|value| value.is_finite() && *value >= 0.0 && *value <= duration + 0.02)
                .ok_or_else(|| CoreError::Invalid("拍点时间无效或超出歌曲时长".into()))?;
            if timestamp <= previous_timestamp {
                return Err(CoreError::Invalid("拍点必须按时间严格递增".into()));
            }
            let strength = beat["strength"]
                .as_f64()
                .filter(|value| (0.0..=1.0).contains(value))
                .ok_or_else(|| CoreError::Invalid("拍点强度必须在 0 到 1 之间".into()))?;
            let event_type = value_string(beat, "event_type");
            if event_type.trim().is_empty() {
                return Err(CoreError::Invalid("拍点类型不能为空".into()));
            }
            let mut next = object.clone();
            next.insert("timestamp".into(), json!(timestamp));
            next.insert("beat_index".into(), json!(index));
            next.insert("bar_index".into(), json!(index / 4));
            next.insert("strength".into(), json!(strength));
            next.insert("event_type".into(), json!(event_type));
            previous_timestamp = timestamp;
            normalized.push(Value::Object(next));
        }
        analysis["beats"] = Value::Array(normalized);
    }

    if let Some(value) = changes.get("lyrics") {
        let lyrics = value
            .as_array()
            .ok_or_else(|| CoreError::Invalid("lyrics 必须是数组".into()))?;
        let section_ids: HashSet<String> = analysis["sections"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|section| value_string(section, "id"))
            .collect();
        let mut normalized = Vec::with_capacity(lyrics.len());
        for (index, line) in lyrics.iter().enumerate() {
            let object = line
                .as_object()
                .ok_or_else(|| CoreError::Invalid("歌词行结构无效".into()))?;
            let id = value_string(line, "id");
            let text = value_string(line, "text");
            if id.is_empty() || text.is_empty() || text.chars().count() > 2000 {
                return Err(CoreError::Invalid(
                    "歌词 ID 和文本不能为空，且单行不超过 2000 字".into(),
                ));
            }
            let start = line.get("start_time").and_then(Value::as_f64);
            let end = line.get("end_time").and_then(Value::as_f64);
            if let (Some(start), Some(end)) = (start, end) {
                if start < 0.0 || end <= start || end > duration + 0.02 {
                    return Err(CoreError::Invalid("歌词时间无效或超出歌曲时长".into()));
                }
            }
            if let Some(section_id) = line.get("section_id").and_then(Value::as_str) {
                if !section_ids.contains(section_id) {
                    return Err(CoreError::Invalid("歌词引用了不存在的歌曲段落".into()));
                }
            }
            let mut next = object.clone();
            next.insert("id".into(), json!(id));
            next.insert("line_index".into(), json!(index));
            next.insert("text".into(), json!(text));
            normalized.push(Value::Object(next));
        }
        analysis["lyrics"] = Value::Array(normalized);
    }

    let now = utc_now();
    if !analysis["metadata"].is_object() {
        analysis["metadata"] = json!({});
    }
    analysis["metadata"]["manual_calibration"] = json!({
        "reason": if reason.trim().is_empty() { "手动校准分析结果" } else { reason.trim() },
        "updated_at": now,
        "version": version + 1
    });
    let new_version = version + 1;
    let tx = connection.transaction()?;
    tx.execute(
        "UPDATE audio_analyses SET version=?2,bpm=?3,key_signature=?4,analysis_json=?5 WHERE id=?1 AND project_id=?6",
        params![
            analysis_id,
            new_version,
            analysis["bpm"].as_f64().unwrap_or(0.0),
            value_string(&analysis, "key_signature"),
            analysis.to_string(),
            project_id
        ],
    )?;
    record_version(
        &tx,
        project_id,
        "music_analysis",
        analysis_id,
        version,
        &serde_json::from_str(&raw)?,
        if reason.trim().is_empty() {
            "校准音乐分析"
        } else {
            reason.trim()
        },
    )?;
    tx.execute(
        "DELETE FROM song_sections WHERE analysis_id=?1",
        params![analysis_id],
    )?;
    for (index, section) in analysis["sections"]
        .as_array()
        .into_iter()
        .flatten()
        .enumerate()
    {
        tx.execute(
            "INSERT INTO song_sections(id,analysis_id,section_type,start_time,end_time,confidence,order_index,metadata_json) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
            params![
                value_string(section, "id"),
                analysis_id,
                value_string(section, "section_type"),
                section["start_time"].as_f64().unwrap_or(0.0),
                section["end_time"].as_f64().unwrap_or(0.0),
                section["confidence"].as_f64().unwrap_or(0.0),
                index as i64,
                json!({"label": value_string(section, "label"), "energy": section["energy"]}).to_string()
            ],
        )?;
    }
    tx.execute(
        "DELETE FROM beat_events WHERE analysis_id=?1",
        params![analysis_id],
    )?;
    for beat in analysis["beats"].as_array().into_iter().flatten() {
        tx.execute(
            "INSERT INTO beat_events(id,analysis_id,timestamp,beat_index,bar_index,beat_strength,event_type) VALUES(?1,?2,?3,?4,?5,?6,?7)",
            params![
                Uuid::new_v4().to_string(),
                analysis_id,
                beat["timestamp"].as_f64().unwrap_or(0.0),
                beat["beat_index"].as_i64().unwrap_or(0),
                beat["bar_index"].as_i64().unwrap_or(0),
                beat["strength"].as_f64().unwrap_or(0.0),
                value_string(beat, "event_type")
            ],
        )?;
    }
    tx.execute(
        "DELETE FROM lyrics WHERE analysis_id=?1",
        params![analysis_id],
    )?;
    for line in analysis["lyrics"].as_array().into_iter().flatten() {
        tx.execute(
            "INSERT INTO lyrics(id,project_id,analysis_id,line_index,text,start_time,end_time,section_id,emotion,metadata_json) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
            params![
                value_string(line, "id"),
                project_id,
                analysis_id,
                line["line_index"].as_i64().unwrap_or(0),
                value_string(line, "text"),
                line["start_time"].as_f64(),
                line["end_time"].as_f64(),
                line["section_id"].as_str(),
                value_string(line, "emotion"),
                line.get("metadata").cloned().unwrap_or_else(|| json!({})).to_string()
            ],
        )?;
    }
    tx.commit()?;
    Ok(analysis)
}

fn apply_story(
    connection: &mut Connection,
    project_id: &str,
    result: &Value,
    now: &str,
) -> CoreResult<()> {
    let id = value_string(result, "id");
    if id.is_empty() {
        return Err(CoreError::Invalid("故事结果缺少 ID".into()));
    }
    let version: i64 = connection.query_row(
        "SELECT COALESCE(MAX(version),0)+1 FROM stories WHERE project_id=?1",
        params![project_id],
        |row| row.get(0),
    )?;
    let tx = connection.transaction()?;
    tx.execute("INSERT INTO stories(id,project_id,version,title,synopsis,theme,narrative_mode,story_json,status,is_locked,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,'draft',0,?9,?9)", params![id, project_id, version, value_string(result,"title"), value_string(result,"synopsis"), value_string(result,"theme"), value_string(result,"narrative_mode"), result.to_string(), now])?;
    for character in result["characters"].as_array().into_iter().flatten() {
        tx.execute("INSERT OR REPLACE INTO characters(id,project_id,name,description,appearance_json,personality_json,costume_json,character_json,status,is_locked) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,'draft',0)", params![value_string(character,"id"), project_id, value_string(character,"name"), value_string(character,"description"), value_array(character.get("appearance")).to_string(), value_array(character.get("personality")).to_string(), value_array(character.get("costume")).to_string(), character.to_string()])?;
    }
    for event in result["events"].as_array().into_iter().flatten() {
        tx.execute("INSERT OR REPLACE INTO story_events(id,story_id,title,description,event_type,start_time,end_time,order_index,emotion_json) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)", params![value_string(event,"id"), id, value_string(event,"title"), value_string(event,"description"), value_string(event,"event_type"), event["start_time"].as_f64().unwrap_or(0.0), event["end_time"].as_f64().unwrap_or(0.0), event["order_index"].as_i64().unwrap_or(0), json!({"label":value_string(event,"emotion")}).to_string()])?;
    }
    tx.execute("INSERT INTO project_versions(id,project_id,entity_type,entity_id,version,snapshot_json,change_summary,created_at) VALUES(?1,?2,'story',?3,?4,?5,'AI 生成故事提案',?6)", params![Uuid::new_v4().to_string(), project_id, id, version, result.to_string(), now])?;
    tx.commit()?;
    Ok(())
}

pub(crate) fn apply_visual_bible(
    connection: &mut Connection,
    project_id: &str,
    result: &Value,
    now: &str,
) -> CoreResult<()> {
    let id = value_string(result, "id");
    if id.is_empty() {
        return Err(CoreError::Invalid("视觉规范缺少 ID".into()));
    }
    let version: i64 = connection.query_row(
        "SELECT COALESCE(MAX(version),0)+1 FROM visual_bibles WHERE project_id=?1",
        params![project_id],
        |row| row.get(0),
    )?;
    let mut enriched = result.clone();
    for (key, table) in [
        ("character_bibles", "characters"),
        ("location_bibles", "locations"),
    ] {
        for entry in enriched[key].as_array_mut().into_iter().flatten() {
            let entity_id = value_string(entry, "id");
            if entity_id.is_empty() {
                continue;
            }
            let reference_asset_id: Option<String> = connection
                .query_row(
                    &format!(
                        "SELECT reference_asset_id FROM {table} WHERE id=?1 AND project_id=?2"
                    ),
                    params![entity_id, project_id],
                    |row| row.get::<_, Option<String>>(0),
                )
                .optional()?
                .flatten();
            if let Some(asset_id) = reference_asset_id {
                entry["reference_asset_id"] = json!(asset_id);
            }
        }
    }
    enriched["version"] = json!(version);
    let tx = connection.transaction()?;
    tx.execute("INSERT INTO visual_bibles(id,project_id,version,art_style,color_palette_json,camera_style_json,lighting_style_json,global_prompt,bible_json,status,is_locked,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,'draft',0,?10,?10)", params![id, project_id, version, enriched["art_style"]["primary"].as_str().unwrap_or("cinematic"), enriched["color_palette"].to_string(), value_array(enriched.get("camera_rules")).to_string(), value_array(enriched.get("lighting_rules")).to_string(), value_string(&enriched,"global_prompt"), enriched.to_string(), now])?;
    for location in enriched["location_bibles"].as_array().into_iter().flatten() {
        tx.execute("INSERT OR REPLACE INTO locations(id,project_id,name,description,environment_json,lighting_json,location_json,reference_asset_id,is_locked) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,0)", params![value_string(location,"id"), project_id, value_string(location,"name"), value_string(location,"description"), value_array(location.get("motifs")).to_string(), json!({"rule":value_string(location,"lighting")}).to_string(), location.to_string(), location.get("reference_asset_id").and_then(Value::as_str)])?;
    }
    tx.execute("INSERT INTO project_versions(id,project_id,entity_type,entity_id,version,snapshot_json,change_summary,created_at) VALUES(?1,?2,'visual_bible',?3,?4,?5,'AI 生成视觉规范',?6)", params![Uuid::new_v4().to_string(), project_id, id, version, enriched.to_string(), now])?;
    tx.commit()?;
    Ok(())
}

fn apply_storyboard(
    connection: &mut Connection,
    project_id: &str,
    result: &Value,
    now: &str,
) -> CoreResult<()> {
    let id = value_string(result, "id");
    if id.is_empty() {
        return Err(CoreError::Invalid("分镜结果缺少 ID".into()));
    }
    let version: i64 = connection.query_row(
        "SELECT COALESCE(MAX(version),0)+1 FROM storyboards WHERE project_id=?1",
        params![project_id],
        |row| row.get(0),
    )?;
    let tx = connection.transaction()?;
    tx.execute("INSERT INTO storyboards(id,project_id,story_id,visual_bible_id,version,title,status,settings_json,storyboard_json,is_locked,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,?6,'draft',?7,?8,0,?9,?9)", params![id, project_id, result["story_id"].as_str(), result["visual_bible_id"].as_str(), version, value_string(result,"title"), result["settings"].to_string(), result.to_string(), now])?;
    for (index, shot) in result["shots"].as_array().into_iter().flatten().enumerate() {
        let shot_id = value_string(shot, "id");
        tx.execute("INSERT INTO shots(id,storyboard_id,shot_code,title,description,start_time,end_time,shot_type,shot_size,camera_angle,camera_motion,action_json,emotion_json,visual_prompt,video_prompt,generation_strategy,order_index,status,is_locked,shot_json) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,'draft',0,?18)", params![shot_id, id, value_string(shot,"shot_code"), value_string(shot,"title"), value_string(shot,"description"), shot["start_time"].as_f64().unwrap_or(0.0), shot["end_time"].as_f64().unwrap_or(0.0), value_string(shot,"shot_type"), value_string(shot,"shot_size"), value_string(shot,"camera_angle"), value_string(shot,"camera_motion"), json!(value_string(shot,"action")).to_string(), json!(value_string(shot,"emotion")).to_string(), value_string(shot,"image_prompt"), value_string(shot,"video_prompt"), value_string(shot,"generation_strategy"), index as i64, shot.to_string()])?;
        for character in shot["characters"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
        {
            tx.execute(
                "INSERT OR IGNORE INTO shot_characters(shot_id,character_id) VALUES(?1,?2)",
                params![shot_id, character],
            )?;
        }
        for location in shot["locations"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
        {
            tx.execute(
                "INSERT OR IGNORE INTO shot_locations(shot_id,location_id) VALUES(?1,?2)",
                params![shot_id, location],
            )?;
        }
    }
    tx.execute("INSERT INTO project_versions(id,project_id,entity_type,entity_id,version,snapshot_json,change_summary,created_at) VALUES(?1,?2,'storyboard',?3,?4,?5,'AI 生成音乐驱动分镜',?6)", params![Uuid::new_v4().to_string(), project_id, id, version, result.to_string(), now])?;
    tx.commit()?;
    Ok(())
}

fn register_generated_asset(
    connection: &mut Connection,
    project_id: &str,
    root: &Path,
    result: &Value,
    asset_type: &str,
    role: &str,
    shot_id: Option<&str>,
    now: &str,
) -> CoreResult<Value> {
    let relative = value_string(result, "relative_path");
    if relative.is_empty()
        || Path::new(&relative).is_absolute()
        || relative.split(['/', '\\']).any(|part| part == "..")
    {
        return Err(CoreError::File("生成结果路径无效".into()));
    }
    let full_path = root.join(&relative);
    if !full_path.is_file() {
        return Err(CoreError::File(format!("生成文件不存在：{relative}")));
    }
    let id = value_string(result, "id");
    let id = if id.is_empty() {
        Uuid::new_v4().to_string()
    } else {
        id
    };
    let size = fs::metadata(&full_path)?.len() as i64;
    let checksum = sha256_file(&full_path)?;
    let tx = connection.transaction()?;
    tx.execute("INSERT OR REPLACE INTO assets(id,project_id,asset_type,relative_path,mime_type,file_size,checksum,width,height,duration,metadata_json,created_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)", params![id, project_id, asset_type, relative, result["mime_type"].as_str().unwrap_or(if asset_type == "image" {"image/png"} else {"video/mp4"}), size, checksum, result["width"].as_i64(), result["height"].as_i64(), result["duration"].as_f64(), result.to_string(), now])?;
    if let Some(shot) = shot_id {
        if tx
            .query_row("SELECT 1 FROM shots WHERE id=?1", params![shot], |_| Ok(()))
            .optional()?
            .is_some()
        {
            tx.execute(
                "UPDATE shot_assets SET is_primary=0 WHERE shot_id=?1 AND role=?2",
                params![shot, role],
            )?;
            tx.execute("INSERT OR REPLACE INTO shot_assets(shot_id,asset_id,role,is_primary,order_index) VALUES(?1,?2,?3,1,(SELECT COALESCE(MAX(order_index),0)+1 FROM shot_assets WHERE shot_id=?1 AND role=?3))", params![shot, id, role])?;
            tx.execute(
                "UPDATE shots SET status='generated' WHERE id=?1",
                params![shot],
            )?;
        }
    }
    tx.commit()?;
    Ok(
        json!({"id":id,"asset_type":asset_type,"relative_path":relative,"file_size":size,"checksum":checksum}),
    )
}

fn latest_json(connection: &Connection, sql: &str, project_id: &str) -> CoreResult<Value> {
    let raw: String = connection
        .query_row(sql, params![project_id], |row| row.get(0))
        .optional()?
        .ok_or_else(|| CoreError::Invalid("缺少前置创作结果，请先完成上一阶段".into()))?;
    Ok(serde_json::from_str(&raw)?)
}

pub fn start_analysis(
    state: &AppState,
    project_id: &str,
    detect_beats: Option<bool>,
    detect_structure: Option<bool>,
    detect_emotion: Option<bool>,
    analyze_lyrics: Option<bool>,
) -> CoreResult<Value> {
    let root = project_path(state, project_id)?;
    let connection = project_connection(state, project_id)?;
    let (asset_id, relative): (String, String) = connection.query_row("SELECT a.id,a.relative_path FROM assets a JOIN audio_sources s ON s.asset_id=a.id WHERE a.project_id=?1 ORDER BY a.created_at DESC LIMIT 1", params![project_id], |row| Ok((row.get(0)?, row.get(1)?))).optional()?.ok_or_else(|| CoreError::Invalid("请先导入音频和歌词".into()))?;
    let lyrics = fs::read_to_string(root.join("source/lyrics/lyrics.lrc")).ok();
    let body = json!({"project_id":project_id,"audio_asset_id":asset_id,"audio_path":root.join(relative).to_string_lossy(),"lyrics_text":lyrics,"options":{"detect_structure":detect_structure.unwrap_or(true),"detect_beats":detect_beats.unwrap_or(true),"detect_emotion":detect_emotion.unwrap_or(true),"analyze_lyrics":analyze_lyrics.unwrap_or(true)}});
    let local_id = insert_local_task(
        &connection,
        project_id,
        "music_analysis",
        None,
        "分析歌曲结构、节拍、歌词与情绪",
        &body,
        None,
        0,
    )?;
    spawn_remote(
        state.clone(),
        project_id.into(),
        local_id.clone(),
        "music_analysis".into(),
        format!("/projects/{project_id}/music/analyze"),
        body,
        None,
        "分析歌曲".into(),
    );
    Ok(json!({"task_id":local_id,"status":"queued"}))
}

pub fn start_story(state: &AppState, project_id: &str, request: StoryRequest) -> CoreResult<Value> {
    let connection = project_connection(state, project_id)?;
    let analysis = latest_json(&connection, "SELECT analysis_json FROM audio_analyses WHERE project_id=?1 ORDER BY created_at DESC LIMIT 1", project_id)?;
    let candidate_count = request.candidate_count.unwrap_or(1);
    if candidate_count != 1 {
        return Err(CoreError::Invalid(
            "当前故事生成器仅支持单候选；多候选对比尚未接入".into(),
        ));
    }
    let (ending_type, character_count, allow_dialogue) = match request.story_options {
        Some(options) => (
            options.ending_type.unwrap_or_else(|| "flexible".into()),
            options
                .character_count
                .filter(|value| value.is_number() || value.as_str() == Some("auto"))
                .unwrap_or_else(|| json!("auto")),
            options.allow_dialogue.unwrap_or(false),
        ),
        None => ("flexible".into(), json!("auto"), false),
    };
    let body = json!({"analysis_id":analysis["id"],"narrative_mode":request.narrative_mode.unwrap_or_else(||"imagery_expansion".into()),"story_style":request.story_style.unwrap_or_else(||"cinematic".into()),"story_options":{"ending_type":ending_type,"character_count":character_count,"allow_dialogue":allow_dialogue},"candidate_count":candidate_count});
    let local_id = insert_local_task(
        &connection,
        project_id,
        "story_generation",
        None,
        "根据音乐分析生成故事提案",
        &body,
        None,
        0,
    )?;
    spawn_remote(
        state.clone(),
        project_id.into(),
        local_id.clone(),
        "story_generation".into(),
        format!("/projects/{project_id}/stories/generate"),
        body,
        None,
        "生成故事提案".into(),
    );
    Ok(json!({"task_id":local_id,"status":"queued"}))
}

pub fn start_visual(
    state: &AppState,
    project_id: &str,
    request: VisualRequest,
) -> CoreResult<Value> {
    let connection = project_connection(state, project_id)?;
    let story = latest_json(
        &connection,
        "SELECT story_json FROM stories WHERE project_id=?1 ORDER BY version DESC LIMIT 1",
        project_id,
    )?;
    let body = json!({"story_id":story["id"],"style":{"primary":request.style_primary.unwrap_or_else(||"cinematic_anime".into()),"secondary":request.style_secondary.unwrap_or_else(||"cinematic".into()),"description":""},"consistency_level":request.consistency_level.unwrap_or_else(||"high".into())});
    let local_id = insert_local_task(
        &connection,
        project_id,
        "visual_bible_generation",
        None,
        "生成 Visual Bible",
        &body,
        None,
        0,
    )?;
    spawn_remote(
        state.clone(),
        project_id.into(),
        local_id.clone(),
        "visual_bible_generation".into(),
        format!("/projects/{project_id}/visual-bibles/generate"),
        body,
        None,
        "建立统一视觉规范".into(),
    );
    Ok(json!({"task_id":local_id,"status":"queued"}))
}

pub fn start_storyboard(
    state: &AppState,
    project_id: &str,
    request: StoryboardRequest,
) -> CoreResult<Value> {
    let connection = project_connection(state, project_id)?;
    let story = latest_json(
        &connection,
        "SELECT story_json FROM stories WHERE project_id=?1 ORDER BY version DESC LIMIT 1",
        project_id,
    )?;
    let bible = latest_json(
        &connection,
        "SELECT bible_json FROM visual_bibles WHERE project_id=?1 ORDER BY version DESC LIMIT 1",
        project_id,
    )?;
    let analysis = latest_json(&connection, "SELECT analysis_json FROM audio_analyses WHERE project_id=?1 ORDER BY created_at DESC LIMIT 1", project_id)?;
    let duration = analysis["duration"].as_f64().unwrap_or(180.0);
    let suggested = ((duration / 6.0).round() as u32).clamp(12, 50);
    let body = json!({"story":story,"visual_bible":bible,"analysis":analysis,"story_id":story["id"],"visual_bible_id":bible["id"],"target_shot_count":request.target_shot_count.unwrap_or(suggested).clamp(4,80),"shot_density":request.shot_density.unwrap_or_else(||"balanced".into()),"music_driven":request.music_driven.unwrap_or(true)});
    let local_id = insert_local_task(
        &connection,
        project_id,
        "storyboard_generation",
        None,
        "将故事节拍映射为音乐驱动分镜",
        &body,
        None,
        0,
    )?;
    spawn_remote(
        state.clone(),
        project_id.into(),
        local_id.clone(),
        "storyboard_generation".into(),
        format!("/projects/{project_id}/storyboards/generate"),
        body,
        None,
        "生成分镜".into(),
    );
    Ok(json!({"task_id":local_id,"status":"queued"}))
}

fn get_shot(connection: &Connection, shot_id: &str) -> CoreResult<Value> {
    let raw: String = connection
        .query_row(
            "SELECT shot_json FROM shots WHERE id=?1",
            params![shot_id],
            |row| row.get(0),
        )
        .optional()?
        .ok_or(CoreError::NotFound)?;
    Ok(serde_json::from_str(&raw)?)
}

pub fn generate_shot_image(
    state: &AppState,
    project_id: &str,
    shot_id: &str,
    prompt: Option<String>,
    width: Option<u32>,
    height: Option<u32>,
    seed: Option<i64>,
) -> CoreResult<Value> {
    let connection = project_connection(state, project_id)?;
    let root = project_path(state, project_id)?;
    let shot = get_shot(&connection, shot_id)?;
    let selected_prompt = prompt
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| value_string(&shot, "image_prompt"));
    let body = json!({"project_id":project_id,"project_dir":root.to_string_lossy(),"shot_id":shot_id,"shot_code":value_string(&shot,"shot_code"),"prompt":selected_prompt,"negative_prompt":"deformed face, inconsistent costume, watermark, random text","parameters":{"width":width.unwrap_or(1280),"height":height.unwrap_or(720),"seed":seed.unwrap_or(-1)},"model_id":"local-procedural-v1"});
    let local_id = insert_local_task(
        &connection,
        project_id,
        "image_generation",
        Some(shot_id),
        &selected_prompt,
        &body,
        None,
        0,
    )?;
    spawn_remote(
        state.clone(),
        project_id.into(),
        local_id.clone(),
        "image_generation".into(),
        format!("/shots/{shot_id}/images/generate"),
        body,
        Some(shot_id.into()),
        selected_prompt,
    );
    Ok(json!({"task_id":local_id,"status":"queued"}))
}

pub fn generate_shot_video(
    state: &AppState,
    project_id: &str,
    shot_id: &str,
    prompt: Option<String>,
) -> CoreResult<Value> {
    let connection = project_connection(state, project_id)?;
    let root = project_path(state, project_id)?;
    let shot = get_shot(&connection, shot_id)?;
    let source: Option<String> = connection.query_row("SELECT a.relative_path FROM shot_assets sa JOIN assets a ON a.id=sa.asset_id WHERE sa.shot_id=?1 AND sa.role='keyframe' ORDER BY sa.is_primary DESC,sa.order_index DESC LIMIT 1", params![shot_id], |row| row.get(0)).optional()?;
    let source = source.ok_or_else(|| CoreError::Invalid("请先为该镜头生成关键帧".into()))?;
    let duration = (shot["end_time"].as_f64().unwrap_or(4.0)
        - shot["start_time"].as_f64().unwrap_or(0.0))
    .clamp(1.0, 30.0);
    let selected_prompt = prompt
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| value_string(&shot, "video_prompt"));
    let body = json!({"project_id":project_id,"project_dir":root.to_string_lossy(),"shot_id":shot_id,"shot_code":value_string(&shot,"shot_code"),"prompt":selected_prompt,"source_image":source,"duration":duration,"fps":24,"width":960,"height":540,"model_id":"local-procedural-v1"});
    let local_id = insert_local_task(
        &connection,
        project_id,
        "video_generation",
        Some(shot_id),
        &selected_prompt,
        &body,
        None,
        0,
    )?;
    spawn_remote(
        state.clone(),
        project_id.into(),
        local_id.clone(),
        "video_generation".into(),
        format!("/shots/{shot_id}/videos/generate"),
        body,
        Some(shot_id.into()),
        selected_prompt,
    );
    Ok(json!({"task_id":local_id,"status":"queued"}))
}

/// Queue selective regeneration only for shots that are explicitly present in an
/// impact report. Locked shots stay untouched and are returned as skipped.
#[allow(clippy::too_many_arguments)]
pub fn regenerate_impact(
    state: &AppState,
    project_id: &str,
    source_type: &str,
    source_id: Option<&str>,
    shot_ids: Vec<String>,
    target: Option<&str>,
    width: Option<u32>,
    height: Option<u32>,
    seed: Option<i64>,
) -> CoreResult<Value> {
    let target = target.unwrap_or("keyframe");
    if !matches!(target, "keyframe" | "video") {
        return Err(CoreError::Invalid(
            "增量生成目标仅支持 keyframe 或 video".into(),
        ));
    }
    let report = super::impact::analyze_impact(state, project_id, source_type, source_id)?;
    let (accepted, locked) = super::impact::resolve_regeneration(&report, &shot_ids)?;
    let mut skipped: Vec<Value> = locked
        .iter()
        .map(|shot_id| json!({"shot_id": shot_id, "reason": "locked"}))
        .collect();

    let mut without_keyframe = Vec::new();
    if target == "video" {
        let connection = project_connection(state, project_id)?;
        for shot_id in &accepted {
            let exists: Option<i64> = connection
                .query_row(
                    "SELECT 1 FROM shot_assets WHERE shot_id=?1 AND role='keyframe' LIMIT 1",
                    params![shot_id],
                    |row| row.get(0),
                )
                .optional()?;
            if exists.is_none() {
                without_keyframe.push(shot_id.clone());
            }
        }
    }

    let mut generated = Vec::new();
    for shot_id in accepted {
        if without_keyframe.contains(&shot_id) {
            skipped.push(json!({"shot_id": shot_id, "reason": "missing_keyframe"}));
            continue;
        }
        let result = if target == "video" {
            generate_shot_video(state, project_id, &shot_id, None)?
        } else {
            generate_shot_image(state, project_id, &shot_id, None, width, height, seed)?
        };
        generated.push(json!({
            "shot_id": shot_id,
            "task_id": result["task_id"],
            "status": result["status"]
        }));
    }
    Ok(json!({
        "target": target,
        "tasks": generated,
        "skipped": skipped
    }))
}

fn task_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    let error: Option<String> = row.get(17)?;
    let result: Option<String> = row.get(20)?;
    Ok(
        json!({"id":row.get::<_,String>(0)?,"project_id":row.get::<_,String>(1)?,"parent_task_id":row.get::<_,Option<String>>(2)?,"shot_id":row.get::<_,Option<String>>(3)?,"task_type":row.get::<_,String>(4)?,"provider":row.get::<_,String>(5)?,"model_id":row.get::<_,String>(6)?,"model_version":row.get::<_,String>(7)?,"prompt":row.get::<_,String>(8)?,"parameters":serde_json::from_str::<Value>(&row.get::<_,String>(9)?).unwrap_or_else(|_|json!({})),"input_assets":serde_json::from_str::<Value>(&row.get::<_,String>(10)?).unwrap_or_else(|_|json!([])),"output_assets":serde_json::from_str::<Value>(&row.get::<_,String>(11)?).unwrap_or_else(|_|json!([])),"status":row.get::<_,String>(12)?,"progress":row.get::<_,f64>(13)?,"retry_count":row.get::<_,i64>(14)?,"error":error.and_then(|raw|serde_json::from_str::<Value>(&raw).ok()),"started_at":row.get::<_,Option<String>>(15)?,"finished_at":row.get::<_,Option<String>>(16)?,"created_at":row.get::<_,String>(18)?,"result":result.and_then(|raw|serde_json::from_str::<Value>(&raw).ok()),"remote_task_id":row.get::<_,Option<String>>(19)?}),
    )
}

const TASK_COLUMNS: &str = "id,project_id,parent_task_id,shot_id,task_type,provider,model_id,model_version,prompt,parameters_json,input_assets_json,output_assets_json,status,progress,retry_count,started_at,finished_at,error_json,created_at,remote_task_id,result_json";

pub fn get_task(state: &AppState, project_id: &str, task_id: &str) -> CoreResult<Value> {
    let connection = project_connection(state, project_id)?;
    connection
        .query_row(
            &format!("SELECT {TASK_COLUMNS} FROM generation_tasks WHERE id=?1 AND project_id=?2"),
            params![task_id, project_id],
            task_from_row,
        )
        .optional()?
        .ok_or(CoreError::NotFound)
}

pub fn list_tasks(
    state: &AppState,
    project_id: Option<&str>,
    status: Option<&str>,
    task_type: Option<&str>,
) -> CoreResult<Vec<Value>> {
    let mut tasks = Vec::new();
    if let Some(project_id) = project_id {
        let connection = project_connection(state, project_id)?;
        let mut statement = connection.prepare(&format!("SELECT {TASK_COLUMNS} FROM generation_tasks WHERE project_id=?1 AND (?2 IS NULL OR status=?2) AND (?3 IS NULL OR task_type=?3) ORDER BY created_at DESC"))?;
        tasks.extend(
            statement
                .query_map(params![project_id, status, task_type], task_from_row)?
                .filter_map(Result::ok),
        );
    } else {
        for project in super::list_projects(state)? {
            if let Ok(connection) = project_connection(state, &project.id) {
                if let Ok(mut statement) = connection.prepare(&format!("SELECT {TASK_COLUMNS} FROM generation_tasks WHERE (?1 IS NULL OR status=?1) AND (?2 IS NULL OR task_type=?2) ORDER BY created_at DESC")) { tasks.extend(statement.query_map(params![status, task_type], task_from_row).into_iter().flatten().filter_map(Result::ok)); }
            }
        }
    }
    Ok(tasks)
}

pub fn get_task_logs(state: &AppState, project_id: &str, task_id: &str) -> CoreResult<Value> {
    let connection = project_connection(state, project_id)?;
    let exists: Option<String> = connection
        .query_row(
            "SELECT id FROM generation_tasks WHERE id=?1 AND project_id=?2",
            params![task_id, project_id],
            |row| row.get(0),
        )
        .optional()?;
    if exists.is_none() {
        return Err(CoreError::NotFound);
    }
    let mut statement = connection.prepare(
        "SELECT id,task_id,level,message,metadata_json,created_at FROM task_logs WHERE task_id=?1 ORDER BY created_at,rowid",
    )?;
    let rows = statement.query_map(params![task_id], |row| {
        let metadata: String = row.get(4)?;
        Ok(json!({
            "id": row.get::<_, String>(0)?,
            "task_id": row.get::<_, String>(1)?,
            "level": row.get::<_, String>(2)?,
            "message": row.get::<_, String>(3)?,
            "metadata": serde_json::from_str::<Value>(&metadata).unwrap_or_else(|_| json!({})),
            "created_at": row.get::<_, String>(5)?
        }))
    })?;
    Ok(Value::Array(rows.filter_map(Result::ok).collect()))
}

pub async fn cancel_task(state: &AppState, project_id: &str, task_id: &str) -> CoreResult<Value> {
    let connection = project_connection(state, project_id)?;
    let task = get_task(state, project_id, task_id)?;
    let status = value_string(&task, "status");
    if !["created", "queued", "running"].contains(&status.as_str()) {
        return Err(CoreError::TaskConflict(status));
    }
    connection.execute(
        "UPDATE generation_tasks SET status='cancelled',finished_at=?2 WHERE id=?1",
        params![task_id, utc_now()],
    )?;
    if let Some(remote) = task.get("remote_task_id").and_then(Value::as_str) {
        let _ = state.service.cancel(remote).await;
    }
    get_task(state, project_id, task_id)
}

pub fn retry_task(state: &AppState, project_id: &str, task_id: &str) -> CoreResult<Value> {
    let connection = project_connection(state, project_id)?;
    let task = get_task(state, project_id, task_id)?;
    if !["failed", "cancelled"].contains(&value_string(&task, "status").as_str()) {
        return Err(CoreError::TaskConflict(
            "只有失败或取消的任务可以重试".into(),
        ));
    }
    let task_type = value_string(&task, "task_type");
    let endpoint = endpoint_for_task(
        &task_type,
        project_id,
        task.get("shot_id").and_then(Value::as_str),
    )?;
    let body = task["parameters"].clone();
    let prompt = value_string(&task, "prompt");
    let shot = task
        .get("shot_id")
        .and_then(Value::as_str)
        .map(str::to_string);
    let id = insert_local_task(
        &connection,
        project_id,
        &task_type,
        shot.as_deref(),
        &prompt,
        &body,
        Some(task_id),
        task["retry_count"].as_i64().unwrap_or(0) + 1,
    )?;
    spawn_remote(
        state.clone(),
        project_id.into(),
        id.clone(),
        task_type,
        endpoint,
        body,
        shot,
        prompt,
    );
    Ok(json!({"task_id":id,"status":"queued"}))
}

fn record_version(
    connection: &Connection,
    project_id: &str,
    entity_type: &str,
    entity_id: &str,
    version: i64,
    snapshot: &Value,
    summary: &str,
) -> CoreResult<()> {
    connection.execute("INSERT INTO project_versions(id,project_id,entity_type,entity_id,version,snapshot_json,change_summary,created_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)", params![Uuid::new_v4().to_string(), project_id, entity_type, entity_id, version, snapshot.to_string(), summary, utc_now()])?;
    Ok(())
}

const RESTORABLE_VERSION_TYPES: &[&str] = &[
    "story",
    "visual_bible",
    "music_analysis",
    "shot",
    "timeline",
];

fn validate_version_filter(entity_type: Option<&str>) -> CoreResult<Option<&str>> {
    match entity_type.map(str::trim).filter(|value| !value.is_empty()) {
        Some(value) if !RESTORABLE_VERSION_TYPES.contains(&value) => {
            Err(CoreError::Invalid(format!(
                "版本历史仅支持 story、visual_bible、music_analysis、shot、timeline，收到 {value}"
            )))
        }
        value => Ok(value),
    }
}

fn current_board_shot_ids(
    connection: &Connection,
    project_id: &str,
) -> CoreResult<HashSet<String>> {
    let mut ids = HashSet::new();
    let mut statement = connection.prepare("SELECT id FROM shots WHERE storyboard_id=(SELECT id FROM storyboards WHERE project_id=?1 ORDER BY version DESC LIMIT 1)")?;
    for id in statement.query_map(params![project_id], |row| row.get::<_, String>(0))? {
        ids.insert(id?);
    }
    Ok(ids)
}

pub fn list_versions(
    state: &AppState,
    project_id: &str,
    entity_type: Option<&str>,
) -> CoreResult<Value> {
    let filter = validate_version_filter(entity_type)?;
    let connection = project_connection(state, project_id)?;
    let current_shot_ids = current_board_shot_ids(&connection, project_id)?;
    let mut statement = connection.prepare("SELECT id,entity_type,entity_id,version,change_summary,snapshot_json,created_at FROM project_versions WHERE project_id=?1 ORDER BY created_at DESC,rowid DESC")?;
    let mut versions = Vec::new();
    for row in statement.query_map(params![project_id], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, i64>(3)?,
            row.get::<_, String>(4)?,
            row.get::<_, String>(5)?,
            row.get::<_, String>(6)?,
        ))
    })? {
        let (id, kind, entity_id, version, summary, raw, created_at) = row?;
        let belongs_to_current = kind != "shot" || current_shot_ids.contains(&entity_id);
        if !RESTORABLE_VERSION_TYPES.contains(&kind.as_str())
            || !belongs_to_current
            || filter.is_some_and(|value| value != kind)
        {
            continue;
        }
        let snapshot: Value = serde_json::from_str(&raw)?;
        versions.push(json!({
            "id": id,
            "entity_type": kind,
            "entity_id": entity_id,
            "version": version,
            "change_summary": summary,
            "snapshot": snapshot,
            "created_at": created_at
        }));
    }
    Ok(Value::Array(versions))
}

/// Restore a historical snapshot by creating a new draft version. The state being replaced is
/// recorded first, so restoration itself never destroys history.
pub fn restore_version(state: &AppState, project_id: &str, version_id: &str) -> CoreResult<Value> {
    let mut connection = project_connection(state, project_id)?;
    let (entity_type, version_entity_id, raw_snapshot): (String, String, String) = connection
        .query_row(
            "SELECT entity_type,entity_id,snapshot_json FROM project_versions WHERE id=?1 AND project_id=?2",
            params![version_id, project_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?
        .ok_or(CoreError::NotFound)?;
    let snapshot: Value = serde_json::from_str(&raw_snapshot)?;
    if !snapshot.is_object() {
        return Err(CoreError::Storage("历史版本快照不是有效对象".into()));
    }
    let now = utc_now();
    let (current_id, next_version, restored) = match entity_type.as_str() {
        "story" => {
            let (current_id, current_version, raw, locked): (String, i64, String, bool) = connection
                .query_row(
                    "SELECT id,version,story_json,is_locked FROM stories WHERE project_id=?1 ORDER BY version DESC LIMIT 1",
                    params![project_id],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get::<_, i64>(3)? != 0)),
                )
                .optional()?
                .ok_or(CoreError::NotFound)?;
            if locked {
                return Err(CoreError::Locked);
            }
            let current: Value = serde_json::from_str(&raw)?;
            let next_version = current_version + 1;
            record_version(
                &connection,
                project_id,
                "story",
                &current_id,
                current_version,
                &current,
                "恢复历史版本前自动保存当前故事",
            )?;
            let mut restored = snapshot;
            restored["id"] = json!(current_id);
            restored["version"] = json!(next_version);
            restored["status"] = json!("draft");
            restored["is_locked"] = json!(false);
            connection.execute("UPDATE stories SET version=?2,title=?3,synopsis=?4,theme=?5,story_json=?6,status='draft',is_locked=0,updated_at=?7 WHERE id=?1", params![current_id, next_version, value_string(&restored,"title"), value_string(&restored,"synopsis"), value_string(&restored,"theme"), restored.to_string(), now])?;
            sync_story_content(&connection, project_id, &current_id, &restored)?;
            (current_id, next_version, restored)
        }
        "visual_bible" => {
            let (current_id, current_version, raw, locked): (String, i64, String, bool) = connection
                .query_row(
                    "SELECT id,version,bible_json,is_locked FROM visual_bibles WHERE project_id=?1 ORDER BY version DESC LIMIT 1",
                    params![project_id],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get::<_, i64>(3)? != 0)),
                )
                .optional()?
                .ok_or(CoreError::NotFound)?;
            if locked {
                return Err(CoreError::Locked);
            }
            let current: Value = serde_json::from_str(&raw)?;
            let next_version = current_version + 1;
            record_version(
                &connection,
                project_id,
                "visual_bible",
                &current_id,
                current_version,
                &current,
                "恢复历史版本前自动保存当前视觉规范",
            )?;
            let mut restored = snapshot;
            restored["id"] = json!(current_id);
            restored["version"] = json!(next_version);
            restored["status"] = json!("draft");
            restored["is_locked"] = json!(false);
            let tx = connection.transaction()?;
            tx.execute("UPDATE visual_bibles SET version=?2,art_style=?3,color_palette_json=?4,camera_style_json=?5,lighting_style_json=?6,global_prompt=?7,bible_json=?8,status='draft',is_locked=0,updated_at=?9 WHERE id=?1", params![current_id, next_version, restored["art_style"]["primary"].as_str().unwrap_or("cinematic"), restored["color_palette"].to_string(), value_array(restored.get("camera_rules")).to_string(), value_array(restored.get("lighting_rules")).to_string(), value_string(&restored,"global_prompt"), restored.to_string(), now])?;
            tx.execute("UPDATE characters SET reference_asset_id=NULL,status=CASE WHEN status='reference_ready' THEN 'draft' ELSE status END WHERE project_id=?1", params![project_id])?;
            tx.execute(
                "UPDATE locations SET reference_asset_id=NULL WHERE project_id=?1",
                params![project_id],
            )?;
            for (key, table) in [
                ("character_bibles", "characters"),
                ("location_bibles", "locations"),
            ] {
                for entry in restored[key].as_array().into_iter().flatten() {
                    let entity_id = value_string(entry, "id");
                    if !entity_id.is_empty() {
                        tx.execute(&format!("UPDATE {table} SET reference_asset_id=?1 WHERE id=?2 AND project_id=?3"), params![entry.get("reference_asset_id").and_then(Value::as_str), entity_id, project_id])?;
                    }
                }
            }
            sync_visual_content(&tx, project_id, &restored)?;
            tx.commit()?;
            (current_id, next_version, restored)
        }
        "music_analysis" => {
            let (current_version, current_duration, raw): (i64, f64, String) = connection
                .query_row(
                    "SELECT version,duration,analysis_json FROM audio_analyses WHERE id=?1 AND project_id=?2",
                    params![version_entity_id, project_id],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .optional()?
                .ok_or(CoreError::NotFound)?;
            let current: Value = serde_json::from_str(&raw)?;
            let next_version = current_version + 1;
            let mut restored = snapshot;
            restored["id"] = json!(version_entity_id);
            if !restored["metadata"].is_object() {
                restored["metadata"] = json!({});
            }
            restored["metadata"]["restored_from_history"] = json!({
                "restored_at": now,
                "version_id": version_id,
                "version": next_version
            });
            let duration = restored["duration"]
                .as_f64()
                .filter(|value| value.is_finite() && *value > 0.0)
                .unwrap_or(current_duration);
            let tx = connection.transaction()?;
            record_version(
                &tx,
                project_id,
                "music_analysis",
                &version_entity_id,
                current_version,
                &current,
                "恢复历史版本前自动保存当前音乐分析",
            )?;
            tx.execute(
                "UPDATE audio_analyses SET version=?2,bpm=?3,duration=?4,key_signature=?5,time_signature=?6,analysis_json=?7,status='ready',created_at=?8 WHERE id=?1 AND project_id=?9",
                params![
                    version_entity_id,
                    next_version,
                    restored["bpm"].as_f64().unwrap_or(0.0),
                    duration,
                    value_string(&restored, "key_signature"),
                    value_string(&restored, "time_signature"),
                    restored.to_string(),
                    now,
                    project_id
                ],
            )?;
            sync_analysis_content(&tx, project_id, &version_entity_id, &restored)?;
            tx.commit()?;
            (version_entity_id, next_version, restored)
        }
        "shot" => {
            let (raw, locked): (String, bool) = connection
                .query_row(
                    "SELECT shot_json,is_locked FROM shots WHERE id=?1 AND storyboard_id=(SELECT id FROM storyboards WHERE project_id=?2 ORDER BY version DESC LIMIT 1)",
                    params![version_entity_id, project_id],
                    |row| Ok((row.get(0)?, row.get::<_, i64>(1)? != 0)),
                )
                .optional()?
                .ok_or(CoreError::NotFound)?;
            if locked {
                return Err(CoreError::Locked);
            }
            let current: Value = serde_json::from_str(&raw)?;
            let next_version: i64 = connection.query_row("SELECT COALESCE(MAX(version),0)+1 FROM project_versions WHERE project_id=?1 AND entity_type='shot' AND entity_id=?2", params![project_id, version_entity_id], |row| row.get(0))?;
            record_version(
                &connection,
                project_id,
                "shot",
                &version_entity_id,
                next_version,
                &current,
                "恢复历史版本前自动保存当前镜头",
            )?;
            let mut restored = snapshot;
            restored["id"] = json!(version_entity_id);
            restored["status"] = json!("draft");
            restored["is_locked"] = json!(false);
            let tx = connection.transaction()?;
            tx.execute("UPDATE shots SET shot_code=?2,title=?3,description=?4,start_time=?5,end_time=?6,shot_type=?7,shot_size=?8,camera_angle=?9,camera_motion=?10,action_json=?11,emotion_json=?12,visual_prompt=?13,video_prompt=?14,generation_strategy=?15,status='draft',is_locked=0,shot_json=?16 WHERE id=?1", params![version_entity_id, value_string(&restored,"shot_code"), value_string(&restored,"title"), value_string(&restored,"description"), restored["start_time"].as_f64().unwrap_or(0.0), restored["end_time"].as_f64().unwrap_or(0.0), value_string(&restored,"shot_type"), value_string(&restored,"shot_size"), value_string(&restored,"camera_angle"), value_string(&restored,"camera_motion"), json!(value_string(&restored,"action")).to_string(), json!(value_string(&restored,"emotion")).to_string(), value_string(&restored,"image_prompt"), value_string(&restored,"video_prompt"), value_string(&restored,"generation_strategy"), restored.to_string()])?;
            tx.execute(
                "DELETE FROM shot_characters WHERE shot_id=?1",
                params![version_entity_id],
            )?;
            tx.execute(
                "DELETE FROM shot_locations WHERE shot_id=?1",
                params![version_entity_id],
            )?;
            for character in restored["characters"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
            {
                tx.execute(
                    "INSERT OR IGNORE INTO shot_characters(shot_id,character_id) VALUES(?1,?2)",
                    params![version_entity_id, character],
                )?;
            }
            for location in restored["locations"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
            {
                tx.execute(
                    "INSERT OR IGNORE INTO shot_locations(shot_id,location_id) VALUES(?1,?2)",
                    params![version_entity_id, location],
                )?;
            }
            tx.commit()?;
            (version_entity_id, next_version, restored)
        }
        "timeline" => {
            let (current_id, current_version, raw): (String, i64, String) = connection
                .query_row(
                    "SELECT id,version,timeline_json FROM timelines WHERE project_id=?1 ORDER BY version DESC LIMIT 1",
                    params![project_id],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .optional()?
                .ok_or(CoreError::NotFound)?;
            let current: Value = serde_json::from_str(&raw)?;
            let next_version = current_version + 1;
            record_version(
                &connection,
                project_id,
                "timeline",
                &current_id,
                current_version,
                &current,
                "恢复历史版本前自动保存当前时间轴",
            )?;
            let mut restored = snapshot;
            restored["id"] = json!(current_id);
            restored["project_id"] = json!(project_id);
            restored["version"] = json!(next_version);
            restored["status"] = json!("draft");
            let duration = restored["tracks"]
                .as_array()
                .into_iter()
                .flatten()
                .flat_map(|track| track["clips"].as_array().into_iter().flatten())
                .filter_map(|clip| clip["end_time"].as_f64())
                .fold(0.0_f64, f64::max);
            connection.execute("UPDATE timelines SET version=?2,name=?3,duration=?4,fps=?5,width=?6,height=?7,timeline_json=?8,status='draft',updated_at=?9 WHERE id=?1", params![current_id, next_version, value_string(&restored,"name"), duration, restored["fps"].as_f64().unwrap_or(24.0), restored["width"].as_i64().unwrap_or(1920), restored["height"].as_i64().unwrap_or(1080), restored.to_string(), now])?;
            persist_timeline_children(&mut connection, &current_id, &restored)?;
            (current_id, next_version, restored)
        }
        _ => return Err(CoreError::Invalid("该历史版本类型暂不支持恢复".into())),
    };
    Ok(json!({
        "entity_type": entity_type,
        "entity_id": current_id,
        "version": next_version,
        "restored_from": version_id,
        "entity": restored
    }))
}

fn record_review(
    connection: &Connection,
    project_id: &str,
    entity_type: &str,
    entity_id: &str,
    stage: &str,
    decision: &str,
    comment: &str,
) -> CoreResult<()> {
    connection.execute("INSERT INTO reviews(id,project_id,entity_type,entity_id,stage,decision,comment,reviewed_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)", params![Uuid::new_v4().to_string(), project_id, entity_type, entity_id, stage, decision, comment, utc_now()])?;
    Ok(())
}

fn merge_patch(
    current: &mut Value,
    patch: &Value,
    allowed: &[&str],
    entity: &str,
) -> CoreResult<()> {
    let source = patch
        .as_object()
        .ok_or_else(|| CoreError::Invalid("修改内容必须是对象".into()))?;
    let unlocked = current
        .get("is_locked")
        .and_then(Value::as_bool)
        .unwrap_or(false)
        == false;
    if !unlocked && source.keys().any(|key| key != "is_locked") {
        return Err(CoreError::Locked);
    }
    let target = current
        .as_object_mut()
        .ok_or_else(|| CoreError::Storage("结果不是对象".into()))?;
    for (key, value) in source {
        if !allowed.contains(&key.as_str()) {
            return Err(CoreError::Invalid(format!("不支持修改字段 {entity}.{key}")));
        }
        target.insert(key.clone(), value.clone());
    }
    Ok(())
}

fn string_items(value: Option<&Value>, field: &str) -> CoreResult<Vec<String>> {
    let items = value
        .and_then(Value::as_array)
        .ok_or_else(|| CoreError::Invalid(format!("{field} 必须是数组")))?;
    items
        .iter()
        .map(|item| {
            item.as_str()
                .map(str::trim)
                .filter(|text| !text.is_empty())
                .map(str::to_string)
                .ok_or_else(|| CoreError::Invalid(format!("{field} 不能包含空文本")))
        })
        .collect()
}

fn validate_story_content(story: &Value) -> CoreResult<()> {
    for field in ["title", "logline", "synopsis", "theme"] {
        if value_string(story, field).trim().is_empty() {
            return Err(CoreError::Invalid(format!("故事字段 {field} 不能为空")));
        }
    }
    let characters = story["characters"]
        .as_array()
        .ok_or_else(|| CoreError::Invalid("characters 必须是数组".into()))?;
    let mut character_ids = HashSet::new();
    for character in characters {
        let id = value_string(character, "id");
        if id.is_empty()
            || !character_ids.insert(id)
            || value_string(character, "name").trim().is_empty()
        {
            return Err(CoreError::Invalid("角色 ID 和姓名不能为空或重复".into()));
        }
        for field in ["appearance", "personality", "costume"] {
            string_items(character.get(field), &format!("角色 {field}"))?;
        }
    }
    let events = story["events"]
        .as_array()
        .ok_or_else(|| CoreError::Invalid("events 必须是数组".into()))?;
    let mut event_ids = HashSet::new();
    let mut previous_end: Option<(f64, usize)> = None;
    for (index, event) in events.iter().enumerate() {
        let id = value_string(event, "id");
        let title = value_string(event, "title");
        let start = event["start_time"].as_f64().unwrap_or(-1.0);
        let end = event["end_time"].as_f64().unwrap_or(-1.0);
        if id.is_empty() || !event_ids.insert(id) || title.trim().is_empty() {
            return Err(CoreError::Invalid(
                "故事事件 ID 和标题不能为空或重复".into(),
            ));
        }
        if !start.is_finite() || !end.is_finite() || start < 0.0 || end <= start {
            return Err(CoreError::Invalid(format!(
                "故事事件 {} 的时间范围无效",
                index + 1
            )));
        }
        if let Some((last_end, last_index)) = previous_end {
            if start < last_end - 0.01 {
                return Err(CoreError::Invalid(format!(
                    "故事事件 {} 与事件 {} 重叠",
                    index + 1,
                    last_index + 1
                )));
            }
        }
        previous_end = Some((end, index));
    }
    string_items(story.get("conflicts"), "conflicts")?;
    string_items(story.get("turning_points"), "turning_points")?;
    if !story["climax"].is_object() || !story["ending"].is_object() {
        return Err(CoreError::Invalid("高潮与结局必须是结构化对象".into()));
    }
    Ok(())
}

fn sync_story_content(
    connection: &Connection,
    project_id: &str,
    story_id: &str,
    story: &Value,
) -> CoreResult<()> {
    for character in story["characters"].as_array().into_iter().flatten() {
        connection.execute(
            "INSERT INTO characters(id,project_id,name,description,appearance_json,personality_json,costume_json,character_json,status,is_locked) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,'draft',0) ON CONFLICT(id) DO UPDATE SET name=excluded.name,description=excluded.description,appearance_json=excluded.appearance_json,personality_json=excluded.personality_json,costume_json=excluded.costume_json,character_json=excluded.character_json WHERE characters.project_id=excluded.project_id",
            params![
                value_string(character, "id"),
                project_id,
                value_string(character, "name"),
                value_string(character, "description"),
                value_array(character.get("appearance")).to_string(),
                value_array(character.get("personality")).to_string(),
                value_array(character.get("costume")).to_string(),
                character.to_string()
            ],
        )?;
    }
    connection.execute(
        "DELETE FROM story_events WHERE story_id=?1",
        params![story_id],
    )?;
    for (index, event) in story["events"].as_array().into_iter().flatten().enumerate() {
        connection.execute(
            "INSERT INTO story_events(id,story_id,title,description,event_type,start_time,end_time,order_index,emotion_json) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
            params![
                value_string(event, "id"),
                story_id,
                value_string(event, "title"),
                value_string(event, "description"),
                value_string(event, "event_type"),
                event["start_time"].as_f64().unwrap_or(0.0),
                event["end_time"].as_f64().unwrap_or(0.0),
                index as i64,
                json!({"label": value_string(event, "emotion")}).to_string()
            ],
        )?;
    }
    Ok(())
}

fn validate_visual_content(bible: &Value) -> CoreResult<()> {
    let palette = bible["color_palette"]
        .as_array()
        .ok_or_else(|| CoreError::Invalid("color_palette 必须是数组".into()))?;
    for color in palette {
        let hex = value_string(color, "hex");
        if !(hex.starts_with('#')
            && (hex.len() == 7 || hex.len() == 9)
            && hex[1..]
                .chars()
                .all(|character| character.is_ascii_hexdigit()))
            || value_string(color, "name").trim().is_empty()
        {
            return Err(CoreError::Invalid(
                "调色板颜色必须包含有效十六进制色值和名称".into(),
            ));
        }
    }
    for field in ["lighting_rules", "camera_rules", "texture_rules"] {
        string_items(bible.get(field), field)?;
    }
    for field in ["character_bibles", "location_bibles", "prop_bibles"] {
        let entries = bible[field]
            .as_array()
            .ok_or_else(|| CoreError::Invalid(format!("{field} 必须是数组")))?;
        let mut ids = HashSet::new();
        for entry in entries {
            let id = value_string(entry, "id");
            if id.is_empty() || !ids.insert(id) || value_string(entry, "name").trim().is_empty() {
                return Err(CoreError::Invalid(format!(
                    "{field} 的 ID 和名称不能为空或重复"
                )));
            }
        }
    }
    if value_string(bible, "global_prompt").trim().is_empty() {
        return Err(CoreError::Invalid("全局视觉提示词不能为空".into()));
    }
    Ok(())
}

fn sync_visual_content(connection: &Connection, project_id: &str, bible: &Value) -> CoreResult<()> {
    for character in bible["character_bibles"].as_array().into_iter().flatten() {
        let character_id = value_string(character, "id");
        let existing = connection
            .query_row(
                "SELECT character_json FROM characters WHERE id=?1 AND project_id=?2",
                params![character_id, project_id],
                |row| row.get::<_, String>(0),
            )
            .optional()?
            .and_then(|raw| serde_json::from_str::<Value>(&raw).ok());
        let mut payload = existing.unwrap_or_else(|| {
            json!({
                "id": character_id,
                "name": value_string(character, "name"),
                "role": value_string(character, "role"),
                "description": "",
                "appearance": [],
                "personality": [],
                "costume": [],
                "arc": ""
            })
        });
        payload["name"] = json!(value_string(character, "name"));
        payload["description"] = json!(value_string(character, "description"));
        payload["appearance"] = value_array(character.get("appearance"));
        payload["costume"] = value_array(character.get("costume"));
        if !value_string(character, "role").trim().is_empty() {
            payload["role"] = json!(value_string(character, "role"));
        }
        connection.execute(
            "INSERT INTO characters(id,project_id,name,description,appearance_json,personality_json,costume_json,reference_asset_id,character_json,status,is_locked) VALUES(?1,?2,?3,?4,?5,'[]',?6,?7,?8,'draft',0) ON CONFLICT(id) DO UPDATE SET name=excluded.name,description=excluded.description,appearance_json=excluded.appearance_json,costume_json=excluded.costume_json,reference_asset_id=COALESCE(characters.reference_asset_id,excluded.reference_asset_id),character_json=excluded.character_json WHERE characters.project_id=excluded.project_id",
            params![
                character_id,
                project_id,
                value_string(character, "name"),
                value_string(character, "description"),
                value_array(character.get("appearance")).to_string(),
                value_array(character.get("costume")).to_string(),
                character.get("reference_asset_id").and_then(Value::as_str),
                payload.to_string()
            ],
        )?;
    }
    for location in bible["location_bibles"].as_array().into_iter().flatten() {
        connection.execute(
            "INSERT INTO locations(id,project_id,name,description,environment_json,lighting_json,location_json,reference_asset_id,is_locked) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,0) ON CONFLICT(id) DO UPDATE SET name=excluded.name,description=excluded.description,environment_json=excluded.environment_json,lighting_json=excluded.lighting_json,location_json=excluded.location_json,reference_asset_id=COALESCE(locations.reference_asset_id,excluded.reference_asset_id) WHERE locations.project_id=excluded.project_id",
            params![
                value_string(location, "id"),
                project_id,
                value_string(location, "name"),
                value_string(location, "description"),
                value_array(location.get("motifs")).to_string(),
                json!({"rule": value_string(location, "lighting")}).to_string(),
                location.to_string(),
                location.get("reference_asset_id").and_then(Value::as_str)
            ],
        )?;
    }
    Ok(())
}

pub fn update_story(
    state: &AppState,
    project_id: &str,
    story_id: &str,
    patch: Value,
    summary: &str,
) -> CoreResult<Value> {
    let mut connection = project_connection(state, project_id)?;
    let (version, raw): (i64, String) = connection
        .query_row(
            "SELECT version,story_json FROM stories WHERE id=?1 AND project_id=?2",
            params![story_id, project_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?
        .ok_or(CoreError::NotFound)?;
    let mut story: Value = serde_json::from_str(&raw)?;
    merge_patch(
        &mut story,
        &patch,
        &[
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
            "status",
            "is_locked",
        ],
        "story",
    )?;
    let new_version = version + 1;
    story["version"] = json!(new_version);
    let locked = story
        .get("is_locked")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let status = if locked {
        "approved"
    } else if patch.get("status").is_none() {
        "draft"
    } else {
        story["status"].as_str().unwrap_or("draft")
    };
    validate_story_content(&story)?;
    let tx = connection.transaction()?;
    tx.execute("UPDATE stories SET version=?2,title=?3,synopsis=?4,theme=?5,story_json=?6,status=?7,is_locked=?8,updated_at=?9 WHERE id=?1", params![story_id,new_version,value_string(&story,"title"),value_string(&story,"synopsis"),value_string(&story,"theme"),story.to_string(),status,locked as i64,utc_now()])?;
    sync_story_content(&tx, project_id, story_id, &story)?;
    record_version(
        &tx,
        project_id,
        "story",
        story_id,
        version,
        &serde_json::from_str(&raw)?,
        summary,
    )?;
    tx.commit()?;
    Ok(story)
}

pub fn approve_story(
    state: &AppState,
    project_id: &str,
    story_id: &str,
    comment: &str,
) -> CoreResult<Value> {
    let current = update_story(
        state,
        project_id,
        story_id,
        json!({"status":"approved","is_locked":true}),
        "确认并锁定故事",
    )?;
    record_review(
        &project_connection(state, project_id)?,
        project_id,
        "story",
        story_id,
        "story",
        "approve",
        comment,
    )?;
    Ok(current)
}

pub fn update_visual(
    state: &AppState,
    project_id: &str,
    bible_id: &str,
    patch: Value,
    summary: &str,
) -> CoreResult<Value> {
    let mut connection = project_connection(state, project_id)?;
    let (version, raw): (i64, String) = connection
        .query_row(
            "SELECT version,bible_json FROM visual_bibles WHERE id=?1 AND project_id=?2",
            params![bible_id, project_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?
        .ok_or(CoreError::NotFound)?;
    let mut bible: Value = serde_json::from_str(&raw)?;
    merge_patch(
        &mut bible,
        &patch,
        &[
            "art_style",
            "color_palette",
            "lighting_rules",
            "camera_rules",
            "texture_rules",
            "character_bibles",
            "location_bibles",
            "prop_bibles",
            "global_prompt",
            "negative_prompt",
            "consistency_level",
            "status",
            "is_locked",
        ],
        "visual_bible",
    )?;
    let new_version = version + 1;
    bible["version"] = json!(new_version);
    let locked = bible
        .get("is_locked")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    validate_visual_content(&bible)?;
    let tx = connection.transaction()?;
    tx.execute("UPDATE visual_bibles SET version=?2,art_style=?3,color_palette_json=?4,camera_style_json=?5,lighting_style_json=?6,global_prompt=?7,bible_json=?8,status=?9,is_locked=?10,updated_at=?11 WHERE id=?1", params![bible_id,new_version,bible["art_style"]["primary"].as_str().unwrap_or("cinematic"),value_array(bible.get("color_palette")).to_string(),value_array(bible.get("camera_rules")).to_string(),value_array(bible.get("lighting_rules")).to_string(),value_string(&bible,"global_prompt"),bible.to_string(),if locked{"approved"}else{"draft"},locked as i64,utc_now()])?;
    sync_visual_content(&tx, project_id, &bible)?;
    record_version(
        &tx,
        project_id,
        "visual_bible",
        bible_id,
        version,
        &serde_json::from_str(&raw)?,
        summary,
    )?;
    tx.commit()?;
    Ok(bible)
}

pub fn approve_visual(
    state: &AppState,
    project_id: &str,
    bible_id: &str,
    comment: &str,
) -> CoreResult<Value> {
    let current = update_visual(
        state,
        project_id,
        bible_id,
        json!({"status":"approved","is_locked":true}),
        "确认并锁定视觉规范",
    )?;
    record_review(
        &project_connection(state, project_id)?,
        project_id,
        "visual_bible",
        bible_id,
        "visual",
        "approve",
        comment,
    )?;
    Ok(current)
}

pub fn update_shot(
    state: &AppState,
    project_id: &str,
    shot_id: &str,
    patch: Value,
    summary: &str,
) -> CoreResult<Value> {
    let connection = project_connection(state, project_id)?;
    let raw: String = connection
        .query_row(
            "SELECT shot_json FROM shots WHERE id=?1",
            params![shot_id],
            |row| row.get(0),
        )
        .optional()?
        .ok_or(CoreError::NotFound)?;
    let mut shot: Value = serde_json::from_str(&raw)?;
    merge_patch(
        &mut shot,
        &patch,
        &[
            "title",
            "description",
            "start_time",
            "end_time",
            "shot_size",
            "camera_angle",
            "camera_motion",
            "action",
            "emotion",
            "visual_description",
            "image_prompt",
            "video_prompt",
            "generation_strategy",
            "continuity_constraints",
            "characters",
            "locations",
            "status",
            "is_locked",
        ],
        "shot",
    )?;
    if shot["end_time"].as_f64().unwrap_or(0.0) <= shot["start_time"].as_f64().unwrap_or(0.0) {
        return Err(CoreError::Invalid("镜头结束时间必须晚于开始时间".into()));
    }
    let locked = shot
        .get("is_locked")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    connection.execute("UPDATE shots SET title=?2,description=?3,start_time=?4,end_time=?5,shot_size=?6,camera_angle=?7,camera_motion=?8,visual_prompt=?9,video_prompt=?10,shot_json=?11,is_locked=?12,status=CASE WHEN ?12=1 THEN 'approved' ELSE 'edited' END WHERE id=?1", params![shot_id,value_string(&shot,"title"),value_string(&shot,"description"),shot["start_time"].as_f64().unwrap_or(0.0),shot["end_time"].as_f64().unwrap_or(0.0),value_string(&shot,"shot_size"),value_string(&shot,"camera_angle"),value_string(&shot,"camera_motion"),value_string(&shot,"image_prompt"),value_string(&shot,"video_prompt"),shot.to_string(),locked as i64])?;
    connection.execute(
        "DELETE FROM shot_characters WHERE shot_id=?1",
        params![shot_id],
    )?;
    for character in shot["characters"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
    {
        connection.execute(
            "INSERT OR IGNORE INTO shot_characters(shot_id,character_id) VALUES(?1,?2)",
            params![shot_id, character],
        )?;
    }
    connection.execute(
        "DELETE FROM shot_locations WHERE shot_id=?1",
        params![shot_id],
    )?;
    for location in shot["locations"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
    {
        connection.execute(
            "INSERT OR IGNORE INTO shot_locations(shot_id,location_id) VALUES(?1,?2)",
            params![shot_id, location],
        )?;
    }
    let history_version: i64 = connection.query_row(
        "SELECT COALESCE(MAX(version),0)+1 FROM project_versions WHERE project_id=?1 AND entity_type='shot' AND entity_id=?2",
        params![project_id, shot_id],
        |row| row.get(0),
    )?;
    record_version(
        &connection,
        project_id,
        "shot",
        shot_id,
        history_version,
        &serde_json::from_str(&raw)?,
        summary,
    )?;
    Ok(shot)
}

fn board_shots(connection: &Connection, storyboard_id: &str) -> CoreResult<Vec<Value>> {
    let mut statement = connection.prepare(
        "SELECT shot_json FROM shots WHERE storyboard_id=?1 ORDER BY order_index,shot_code",
    )?;
    let rows: Vec<Value> = statement
        .query_map(params![storyboard_id], |row| row.get::<_, String>(0))?
        .filter_map(Result::ok)
        .filter_map(|raw| serde_json::from_str(&raw).ok())
        .collect();
    Ok(rows)
}

fn shot_history_version(
    connection: &Connection,
    project_id: &str,
    shot_id: &str,
) -> CoreResult<i64> {
    Ok(connection.query_row(
        "SELECT COALESCE(MAX(version),0)+1 FROM project_versions WHERE project_id=?1 AND entity_type='shot' AND entity_id=?2",
        params![project_id, shot_id],
        |row| row.get(0),
    )?)
}

fn save_shot_history(
    connection: &Connection,
    project_id: &str,
    shot: &Value,
    summary: &str,
) -> CoreResult<()> {
    let shot_id = value_string(shot, "id");
    let version = shot_history_version(connection, project_id, &shot_id)?;
    record_version(
        connection, project_id, "shot", &shot_id, version, shot, summary,
    )
}

fn update_shot_row(connection: &Connection, shot: &Value) -> CoreResult<()> {
    let locked = shot["is_locked"].as_bool().unwrap_or(false);
    connection.execute(
        "UPDATE shots SET shot_code=?2,title=?3,description=?4,start_time=?5,end_time=?6,shot_type=?7,shot_size=?8,camera_angle=?9,camera_motion=?10,action_json=?11,emotion_json=?12,visual_prompt=?13,video_prompt=?14,generation_strategy=?15,order_index=?16,status=?17,is_locked=?18,shot_json=?19 WHERE id=?1",
        params![value_string(shot, "id"), value_string(shot, "shot_code"), value_string(shot, "title"), value_string(shot, "description"), shot["start_time"].as_f64().unwrap_or(0.0), shot["end_time"].as_f64().unwrap_or(0.0), value_string(shot, "shot_type"), value_string(shot, "shot_size"), value_string(shot, "camera_angle"), value_string(shot, "camera_motion"), json!(value_string(shot, "action")).to_string(), json!(value_string(shot, "emotion")).to_string(), value_string(shot, "image_prompt"), value_string(shot, "video_prompt"), value_string(shot, "generation_strategy"), shot["order_index"].as_i64().unwrap_or(0), value_string(shot, "status"), locked as i64, shot.to_string()],
    )?;
    Ok(())
}

fn insert_shot_row(connection: &Connection, storyboard_id: &str, shot: &Value) -> CoreResult<()> {
    connection.execute("INSERT INTO shots(id,storyboard_id,shot_code,title,description,start_time,end_time,shot_type,shot_size,camera_angle,camera_motion,action_json,emotion_json,visual_prompt,video_prompt,generation_strategy,order_index,status,is_locked,shot_json) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20)", params![value_string(shot,"id"),storyboard_id,value_string(shot,"shot_code"),value_string(shot,"title"),value_string(shot,"description"),shot["start_time"].as_f64().unwrap_or(0.0),shot["end_time"].as_f64().unwrap_or(0.0),value_string(shot,"shot_type"),value_string(shot,"shot_size"),value_string(shot,"camera_angle"),value_string(shot,"camera_motion"),json!(value_string(shot,"action")).to_string(),json!(value_string(shot,"emotion")).to_string(),value_string(shot,"image_prompt"),value_string(shot,"video_prompt"),value_string(shot,"generation_strategy"),shot["order_index"].as_i64().unwrap_or(0),value_string(shot,"status"),shot["is_locked"].as_bool().unwrap_or(false) as i64,shot.to_string()])?;
    for character in shot["characters"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
    {
        connection.execute(
            "INSERT OR IGNORE INTO shot_characters(shot_id,character_id) VALUES(?1,?2)",
            params![value_string(shot, "id"), character],
        )?;
    }
    for location in shot["locations"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
    {
        connection.execute(
            "INSERT OR IGNORE INTO shot_locations(shot_id,location_id) VALUES(?1,?2)",
            params![value_string(shot, "id"), location],
        )?;
    }
    Ok(())
}

fn mark_timeline_stale(connection: &Connection, project_id: &str) {
    let _ = connection.execute(
        "UPDATE timelines SET status='draft' WHERE project_id=?1 AND id=(SELECT id FROM timelines WHERE project_id=?1 ORDER BY version DESC LIMIT 1)",
        params![project_id],
    );
}

pub fn reorder_shot(
    state: &AppState,
    project_id: &str,
    shot_id: &str,
    target_index: usize,
) -> CoreResult<Value> {
    let mut connection = project_connection(state, project_id)?;
    let storyboard_id: String = connection
        .query_row(
            "SELECT storyboard_id FROM shots WHERE id=?1",
            params![shot_id],
            |row| row.get(0),
        )
        .optional()?
        .ok_or(CoreError::NotFound)?;
    let mut shots = board_shots(&connection, &storyboard_id)?;
    let old_index = shots
        .iter()
        .position(|shot| value_string(shot, "id") == shot_id)
        .ok_or(CoreError::NotFound)?;
    let target_index = target_index.min(shots.len().saturating_sub(1));
    if old_index == target_index {
        return Ok(Value::Array(shots));
    }
    let (from, to) = if old_index < target_index {
        (old_index, target_index)
    } else {
        (target_index, old_index)
    };
    if shots[from..=to]
        .iter()
        .any(|shot| shot["is_locked"].as_bool().unwrap_or(false))
    {
        return Err(CoreError::Locked);
    }
    let slots: Vec<(f64, f64)> = shots[from..=to]
        .iter()
        .map(|shot| {
            (
                shot["start_time"].as_f64().unwrap_or(0.0),
                shot["end_time"].as_f64().unwrap_or(0.0),
            )
        })
        .collect();
    let tx = connection.transaction()?;
    for shot in &shots[from..=to] {
        save_shot_history(&tx, project_id, shot, "重排分镜前保存镜头")?;
    }
    let moved = shots.remove(old_index);
    shots.insert(target_index, moved);
    for (offset, (start, end)) in slots.into_iter().enumerate() {
        let index = from + offset;
        shots[index]["start_time"] = json!(start);
        shots[index]["end_time"] = json!(end);
        shots[index]["shot_code"] = json!(format!("S{:03}", index + 1));
        shots[index]["order_index"] = json!(index);
        shots[index]["status"] = json!("edited");
        shots[index]["is_locked"] = json!(false);
        update_shot_row(&tx, &shots[index])?;
    }
    tx.execute(
        "UPDATE projects SET updated_at=?2 WHERE id=?1",
        params![project_id, utc_now()],
    )?;
    tx.commit()?;
    mark_timeline_stale(&connection, project_id);
    Ok(Value::Array(shots))
}

pub fn duplicate_shot(state: &AppState, project_id: &str, shot_id: &str) -> CoreResult<Value> {
    let mut connection = project_connection(state, project_id)?;
    let storyboard_id: String = connection
        .query_row(
            "SELECT storyboard_id FROM shots WHERE id=?1",
            params![shot_id],
            |row| row.get(0),
        )
        .optional()?
        .ok_or(CoreError::NotFound)?;
    let shots = board_shots(&connection, &storyboard_id)?;
    let index = shots
        .iter()
        .position(|shot| value_string(shot, "id") == shot_id)
        .ok_or(CoreError::NotFound)?;
    let original = shots[index].clone();
    if original["is_locked"].as_bool().unwrap_or(false) {
        return Err(CoreError::Locked);
    }
    let start = original["start_time"].as_f64().unwrap_or(0.0);
    let end = original["end_time"].as_f64().unwrap_or(0.0);
    if end - start < 0.5 {
        return Err(CoreError::Invalid(
            "镜头时长不足 0.5 秒，无法复制并拆分时间".into(),
        ));
    }
    let midpoint = ((start + end) / 2.0 * 1000.0).round() / 1000.0;
    let base_code = value_string(&original, "shot_code");
    let mut copy_number = 1;
    let copy_code = loop {
        let candidate = format!("{base_code}-C{copy_number}");
        if shots
            .iter()
            .all(|shot| value_string(shot, "shot_code") != candidate)
        {
            break candidate;
        }
        copy_number += 1;
    };
    let tx = connection.transaction()?;
    save_shot_history(&tx, project_id, &original, "复制镜头前保存原镜头")?;
    let mut shortened = original.clone();
    shortened["end_time"] = json!(midpoint);
    shortened["status"] = json!("edited");
    update_shot_row(&tx, &shortened)?;
    let mut copy = original;
    copy["id"] = json!(Uuid::new_v4().to_string());
    copy["shot_code"] = json!(copy_code);
    copy["title"] = json!(format!("{} · 副本", value_string(&copy, "title")));
    copy["start_time"] = json!(midpoint);
    copy["end_time"] = json!(end);
    copy["status"] = json!("draft");
    copy["is_locked"] = json!(false);
    insert_shot_row(&tx, &storyboard_id, &copy)?;
    record_version(
        &tx,
        project_id,
        "shot",
        &value_string(&copy, "id"),
        1,
        &copy,
        "复制镜头",
    )?;
    tx.execute(
        "UPDATE projects SET updated_at=?2 WHERE id=?1",
        params![project_id, utc_now()],
    )?;
    tx.commit()?;
    mark_timeline_stale(&connection, project_id);
    Ok(Value::Array(board_shots(&connection, &storyboard_id)?))
}

pub fn delete_shot(state: &AppState, project_id: &str, shot_id: &str) -> CoreResult<Value> {
    let mut connection = project_connection(state, project_id)?;
    let storyboard_id: String = connection
        .query_row(
            "SELECT storyboard_id FROM shots WHERE id=?1",
            params![shot_id],
            |row| row.get(0),
        )
        .optional()?
        .ok_or(CoreError::NotFound)?;
    let shots = board_shots(&connection, &storyboard_id)?;
    let index = shots
        .iter()
        .position(|shot| value_string(shot, "id") == shot_id)
        .ok_or(CoreError::NotFound)?;
    if shots[index]["is_locked"].as_bool().unwrap_or(false) {
        return Err(CoreError::Locked);
    }
    if shots.len() <= 1 {
        return Err(CoreError::Invalid("至少需要保留一个镜头".into()));
    }
    let deleted = shots[index].clone();
    let neighbor_index = if index > 0 && !shots[index - 1]["is_locked"].as_bool().unwrap_or(false) {
        Some(index - 1)
    } else if index + 1 < shots.len() && !shots[index + 1]["is_locked"].as_bool().unwrap_or(false) {
        Some(index + 1)
    } else {
        None
    };
    let neighbor_index = neighbor_index.ok_or(CoreError::Locked)?;
    let tx = connection.transaction()?;
    save_shot_history(&tx, project_id, &deleted, "删除镜头前保存快照")?;
    let mut neighbor = shots[neighbor_index].clone();
    save_shot_history(&tx, project_id, &neighbor, "扩展相邻镜头前保存快照")?;
    if neighbor_index < index {
        neighbor["end_time"] = deleted["end_time"].clone();
    } else {
        neighbor["start_time"] = deleted["start_time"].clone();
    }
    neighbor["status"] = json!("edited");
    update_shot_row(&tx, &neighbor)?;
    tx.execute("DELETE FROM shots WHERE id=?1", params![shot_id])?;
    tx.execute(
        "UPDATE projects SET updated_at=?2 WHERE id=?1",
        params![project_id, utc_now()],
    )?;
    tx.commit()?;
    mark_timeline_stale(&connection, project_id);
    Ok(Value::Array(board_shots(&connection, &storyboard_id)?))
}

pub fn approve_storyboard(
    state: &AppState,
    project_id: &str,
    storyboard_id: &str,
    comment: &str,
) -> CoreResult<Value> {
    let connection = project_connection(state, project_id)?;
    let (version, raw): (i64, String) = connection
        .query_row(
            "SELECT version,storyboard_json FROM storyboards WHERE id=?1 AND project_id=?2",
            params![storyboard_id, project_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?
        .ok_or(CoreError::NotFound)?;
    let mut board: Value = serde_json::from_str(&raw)?;
    board["status"] = json!("approved");
    board["is_locked"] = json!(true);
    let mut statement = connection
        .prepare("SELECT shot_json FROM shots WHERE storyboard_id=?1 ORDER BY order_index")?;
    let shots: Vec<Value> = statement
        .query_map(params![storyboard_id], |row| row.get::<_, String>(0))?
        .filter_map(Result::ok)
        .filter_map(|raw| serde_json::from_str(&raw).ok())
        .collect();
    if shots.is_empty() {
        return Err(CoreError::Invalid("分镜中没有镜头".into()));
    }
    board["shots"] = Value::Array(shots);
    connection.execute("UPDATE storyboards SET status='approved',storyboard_json=?2,is_locked=1,updated_at=?3 WHERE id=?1", params![storyboard_id,board.to_string(),utc_now()])?;
    record_version(
        &connection,
        project_id,
        "storyboard",
        storyboard_id,
        version,
        &serde_json::from_str(&raw)?,
        "确认分镜版本",
    )?;
    record_review(
        &connection,
        project_id,
        "storyboard",
        storyboard_id,
        "storyboard",
        "approve",
        comment,
    )?;
    Ok(board)
}

fn persist_timeline_children(
    connection: &mut Connection,
    timeline_id: &str,
    timeline: &Value,
) -> CoreResult<()> {
    let tx = connection.transaction()?;
    tx.execute(
        "DELETE FROM timeline_tracks WHERE timeline_id=?1",
        params![timeline_id],
    )?;
    for (track_index, track) in timeline["tracks"]
        .as_array()
        .into_iter()
        .flatten()
        .enumerate()
    {
        let track_id = if value_string(track, "id").is_empty() {
            Uuid::new_v4().to_string()
        } else {
            value_string(track, "id")
        };
        tx.execute("INSERT INTO timeline_tracks(id,timeline_id,name,track_type,order_index,muted,locked) VALUES(?1,?2,?3,?4,?5,?6,?7)", params![track_id,timeline_id,value_string(track,"name"),value_string(track,"track_type"),track_index as i64,track["muted"].as_bool().unwrap_or(false) as i64,track["locked"].as_bool().unwrap_or(false) as i64])?;
        for (clip_index, clip) in track["clips"].as_array().into_iter().flatten().enumerate() {
            tx.execute("INSERT INTO timeline_clips(id,track_id,asset_id,shot_id,start_time,end_time,source_start,source_end,effects_json,transition_json,order_index,is_locked) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)", params![value_string(clip,"id"),track_id,clip.get("asset_id").and_then(Value::as_str),clip.get("shot_id").and_then(Value::as_str),clip["start_time"].as_f64().unwrap_or(0.0),clip["end_time"].as_f64().unwrap_or(0.0),clip["source_start"].as_f64().unwrap_or(0.0),clip["source_end"].as_f64().unwrap_or(clip["end_time"].as_f64().unwrap_or(0.0)-clip["start_time"].as_f64().unwrap_or(0.0)),clip.get("effects").cloned().unwrap_or_else(||json!({})).to_string(),clip.get("transition").cloned().unwrap_or_else(||json!({})).to_string(),clip_index as i64,clip["locked"].as_bool().unwrap_or(false) as i64])?;
        }
    }
    tx.commit()?;
    Ok(())
}

pub(crate) fn lyric_subtitle_clips(
    analysis: Option<&Value>,
    duration: f64,
    track_id: &str,
) -> Vec<Value> {
    let mut clips: Vec<Value> = analysis
        .and_then(|value| value["lyrics"].as_array())
        .into_iter()
        .flatten()
        .filter_map(|line| {
            let text = line["text"].as_str()?.trim();
            let raw_start = line["start_time"].as_f64()?;
            let raw_end = line["end_time"].as_f64()?;
            if text.is_empty() || !raw_start.is_finite() || !raw_end.is_finite() {
                return None;
            }
            let start = raw_start.clamp(0.0, duration);
            let end = raw_end.clamp(0.0, duration);
            if end <= start + 0.001 {
                return None;
            }
            Some(json!({
                "id": Uuid::new_v4().to_string(),
                "track_id": track_id,
                "kind": "subtitle",
                "text": text,
                "start_time": start,
                "end_time": end,
                "locked": false
            }))
        })
        .collect();
    clips.sort_by(|left, right| {
        left["start_time"]
            .as_f64()
            .partial_cmp(&right["start_time"].as_f64())
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    clips
}

pub(crate) fn render_subtitle_payload(timeline: &Value) -> Vec<Value> {
    let Some(track) = timeline["tracks"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|track| value_string(track, "track_type") == "subtitle")
    else {
        return Vec::new();
    };
    if track["muted"].as_bool().unwrap_or(false) {
        return Vec::new();
    }
    let mut subtitles: Vec<Value> = track["clips"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|clip| {
            if clip.get("enabled").and_then(Value::as_bool) == Some(false) {
                return None;
            }
            let text = clip["text"].as_str()?.trim();
            let start = clip["start_time"].as_f64()?;
            let end = clip["end_time"].as_f64()?;
            if text.is_empty() || !start.is_finite() || !end.is_finite() || end <= start {
                return None;
            }
            Some(json!({"start": start, "end": end, "text": text}))
        })
        .collect();
    subtitles.sort_by(|left, right| {
        left["start"]
            .as_f64()
            .partial_cmp(&right["start"].as_f64())
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    subtitles
}

pub fn build_timeline(state: &AppState, project_id: &str) -> CoreResult<Value> {
    let connection = project_connection(state, project_id)?;
    let settings = read_project(&connection, project_id)?.settings;
    let analysis = connection.query_row("SELECT analysis_json FROM audio_analyses WHERE project_id=?1 ORDER BY created_at DESC LIMIT 1", params![project_id], |row| row.get::<_,String>(0)).optional()?.and_then(|raw|serde_json::from_str::<Value>(&raw).ok());
    let audio: Option<String> = connection.query_row("SELECT a.relative_path FROM assets a JOIN audio_sources s ON s.asset_id=a.id WHERE a.project_id=?1 ORDER BY a.created_at DESC LIMIT 1", params![project_id], |row| row.get(0)).optional()?;
    let audio = audio.ok_or_else(|| CoreError::Invalid("项目缺少音频素材".into()))?;
    let mut statement = connection.prepare("SELECT s.shot_json FROM shots s WHERE s.storyboard_id=(SELECT id FROM storyboards WHERE project_id=?1 ORDER BY version DESC LIMIT 1) ORDER BY s.order_index,s.shot_code")?;
    let shots: Vec<Value> = statement
        .query_map(params![project_id], |row| row.get::<_, String>(0))?
        .filter_map(Result::ok)
        .filter_map(|raw| serde_json::from_str::<Value>(&raw).ok())
        .collect();
    if shots.is_empty() {
        return Err(CoreError::Invalid("分镜为空，无法自动剪辑".into()));
    }
    let duration = analysis
        .as_ref()
        .and_then(|value| value["duration"].as_f64())
        .unwrap_or_else(|| {
            shots
                .iter()
                .filter_map(|shot| shot["end_time"].as_f64())
                .fold(0.0, f64::max)
        });
    let version: i64 = connection.query_row(
        "SELECT COALESCE(MAX(version),0)+1 FROM timelines WHERE project_id=?1",
        params![project_id],
        |row| row.get(0),
    )?;
    let timeline_id = Uuid::new_v4().to_string();
    let video_track_id = Uuid::new_v4().to_string();
    let subtitle_track_id = Uuid::new_v4().to_string();
    let audio_track_id = Uuid::new_v4().to_string();
    let mut video_clips = Vec::new();
    for shot in &shots {
        let shot_id = value_string(shot, "id");
        let start = shot["start_time"].as_f64().unwrap_or(0.0);
        let end = shot["end_time"].as_f64().unwrap_or(start + 4.0);
        let selected: Option<(String,String,String)> = connection.query_row("SELECT a.id,a.relative_path,sa.role FROM shot_assets sa JOIN assets a ON a.id=sa.asset_id WHERE sa.shot_id=?1 AND sa.role IN ('video','keyframe') ORDER BY CASE sa.role WHEN 'video' THEN 0 ELSE 1 END,sa.is_primary DESC,sa.order_index DESC LIMIT 1", params![shot_id], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?))).optional()?;
        let (asset_id, relative, kind) = match selected {
            Some((id, path, role)) => (
                Some(id),
                Some(path),
                if role == "video" { "video" } else { "image" },
            ),
            None => (None, None, "color"),
        };
        let text: String = value_string(shot, "action").chars().take(28).collect();
        video_clips.push(json!({"id":Uuid::new_v4().to_string(),"track_id":video_track_id,"asset_id":asset_id,"shot_id":shot_id,"kind":kind,"relative_path":relative,"start_time":start,"end_time":end,"source_start":0.0,"source_end":end-start,"text":text,"effects":{},"transition":{"type":"soft_cut","duration":0.2},"locked":false}));
    }
    drop(statement);
    let subtitle_clips = lyric_subtitle_clips(analysis.as_ref(), duration, &subtitle_track_id);
    let timeline = json!({"id":timeline_id,"project_id":project_id,"version":version,"name":"音乐驱动自动剪辑","duration":duration,"fps":settings["fps"].as_f64().unwrap_or(24.0),"width":settings["width"].as_u64().unwrap_or(1920),"height":settings["height"].as_u64().unwrap_or(1080),"status":"draft","tracks":[{"id":video_track_id,"name":"画面 V1","track_type":"video","muted":false,"locked":false,"clips":video_clips},{"id":subtitle_track_id,"name":"歌词字幕 S1","track_type":"subtitle","muted":false,"locked":false,"clips":subtitle_clips},{"id":audio_track_id,"name":"原曲 A1","track_type":"audio","muted":false,"locked":false,"clips":[{"id":Uuid::new_v4().to_string(),"track_id":audio_track_id,"kind":"audio","relative_path":audio,"start_time":0.0,"end_time":duration,"source_start":0.0,"source_end":duration,"locked":true}]}]});
    connection.execute("INSERT INTO timelines(id,project_id,version,name,duration,fps,width,height,timeline_json,status,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,'draft',?10,?10)", params![timeline_id,project_id,version,value_string(&timeline,"name"),duration,timeline["fps"].as_f64().unwrap_or(24.0),timeline["width"].as_i64().unwrap_or(1920),timeline["height"].as_i64().unwrap_or(1080),timeline.to_string(),utc_now()])?;
    let mut connection = connection;
    persist_timeline_children(&mut connection, &timeline_id, &timeline)?;
    connection.execute(
        "UPDATE projects SET current_stage='edit',updated_at=?2 WHERE id=?1",
        params![project_id, utc_now()],
    )?;
    Ok(timeline)
}

pub fn get_timeline(state: &AppState, project_id: &str) -> CoreResult<Value> {
    let connection = project_connection(state, project_id)?;
    Ok(latest_json(
        &connection,
        "SELECT timeline_json FROM timelines WHERE project_id=?1 ORDER BY version DESC LIMIT 1",
        project_id,
    )?)
}

pub fn save_timeline(state: &AppState, project_id: &str, mut timeline: Value) -> CoreResult<Value> {
    let mut connection = project_connection(state, project_id)?;
    let id = value_string(&timeline, "id");
    let (current_version, raw): (i64, String) = connection
        .query_row(
            "SELECT version,timeline_json FROM timelines WHERE id=?1 AND project_id=?2",
            params![id, project_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?
        .ok_or(CoreError::NotFound)?;
    let old: Value = serde_json::from_str(&raw)?;
    let next_version = current_version + 1;
    timeline["version"] = json!(next_version);
    timeline["status"] = json!("draft");
    let clips = &timeline["tracks"];
    let duration = clips
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|track| track["clips"].as_array().into_iter().flatten())
        .filter_map(|clip| clip["end_time"].as_f64())
        .fold(0.0_f64, f64::max);
    connection.execute("UPDATE timelines SET version=?2,duration=?3,timeline_json=?4,status='draft',updated_at=?5 WHERE id=?1", params![id,next_version,duration,timeline.to_string(),utc_now()])?;
    persist_timeline_children(&mut connection, &id, &timeline)?;
    record_version(
        &connection,
        project_id,
        "timeline",
        &id,
        current_version,
        &old,
        "手动调整时间轴",
    )?;
    Ok(timeline)
}

pub fn create_export(
    state: &AppState,
    project_id: &str,
    options: RenderOptions,
) -> CoreResult<Value> {
    let connection = project_connection(state, project_id)?;
    let root = project_path(state, project_id)?;
    let project = read_project(&connection, project_id)?;
    let timeline = match get_timeline(state, project_id) {
        Ok(value) => value,
        Err(_) => build_timeline(state, project_id)?,
    };
    let tracks = timeline["tracks"]
        .as_array()
        .ok_or_else(|| CoreError::Invalid("时间轴结构无效".into()))?;
    let audio_track = tracks
        .iter()
        .find(|track| value_string(track, "track_type") == "audio")
        .ok_or_else(|| CoreError::Invalid("时间轴缺少音频轨".into()))?;
    let audio_path = audio_track["clips"]
        .as_array()
        .into_iter()
        .flatten()
        .find_map(|clip| {
            clip.get("relative_path")
                .and_then(Value::as_str)
                .map(str::to_string)
        })
        .ok_or_else(|| CoreError::Invalid("音频轨没有素材".into()))?;
    let video_track = tracks
        .iter()
        .find(|track| value_string(track, "track_type") == "video")
        .ok_or_else(|| CoreError::Invalid("时间轴缺少画面轨".into()))?;
    let mut clips = Vec::new();
    for clip in video_track["clips"].as_array().into_iter().flatten() {
        let start = clip["start_time"].as_f64().unwrap_or(0.0);
        let end = clip["end_time"].as_f64().unwrap_or(start);
        if end <= start || clip.get("enabled").and_then(Value::as_bool) == Some(false) {
            continue;
        }
        let mut rendered = Map::new();
        rendered.insert("start".into(), json!(start));
        rendered.insert("end".into(), json!(end));
        rendered.insert("text".into(), json!(value_string(clip, "text")));
        rendered.insert(
            "source_start".into(),
            json!(clip["source_start"].as_f64().unwrap_or(0.0)),
        );
        if let Some(source_end) = clip["source_end"].as_f64() {
            rendered.insert("source_end".into(), json!(source_end));
        }
        if let Some(shot_id) = clip.get("shot_id").and_then(Value::as_str) {
            rendered.insert("shot_id".into(), json!(shot_id));
        }
        if let Some(relative) = clip.get("relative_path").and_then(Value::as_str) {
            if value_string(clip, "kind") == "video" {
                rendered.insert("video_path".into(), json!(relative));
            } else if value_string(clip, "kind") == "image" {
                rendered.insert("image_path".into(), json!(relative));
            }
        }
        clips.push(Value::Object(rendered));
    }
    let width = options
        .width
        .unwrap_or(project.settings["width"].as_u64().unwrap_or(1920) as u32);
    let height = options
        .height
        .unwrap_or(project.settings["height"].as_u64().unwrap_or(1080) as u32);
    let fps = options
        .fps
        .unwrap_or(project.settings["fps"].as_u64().unwrap_or(24) as u32);
    let output_name = options.output_name.unwrap_or_else(|| "mv-1080p.mp4".into());
    let subtitles = render_subtitle_payload(&timeline);
    let body = json!({"project_id":project_id,"project_dir":root.to_string_lossy(),"audio_path":audio_path,"clips":clips,"subtitles":subtitles,"width":width,"height":height,"fps":fps,"output_name":output_name});
    let local_id = insert_local_task(
        &connection,
        project_id,
        "final_render",
        None,
        "渲染最终 MV",
        &body,
        None,
        0,
    )?;
    spawn_remote(
        state.clone(),
        project_id.into(),
        local_id.clone(),
        "final_render".into(),
        format!("/projects/{project_id}/render"),
        body,
        None,
        "渲染最终 MV".into(),
    );
    Ok(json!({"task_id":local_id,"status":"queued"}))
}

fn archive_directory(zip: &mut ZipWriter<File>, root: &Path, directory: &Path) -> CoreResult<()> {
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        let path = entry.path();
        if path.is_dir() {
            archive_directory(zip, root, &path)?;
        } else if path.is_file() {
            let relative = path
                .strip_prefix(root)
                .map_err(|error| CoreError::File(error.to_string()))?
                .to_string_lossy()
                .replace('\\', "/");
            if relative.ends_with("-wal") || relative.ends_with("-shm") {
                continue;
            }
            zip.start_file(
                relative,
                SimpleFileOptions::default().compression_method(CompressionMethod::Deflated),
            )?;
            let mut source = File::open(&path)?;
            copy(&mut source, zip)?;
        }
    }
    Ok(())
}

pub fn backup_project(state: &AppState, project_id: &str) -> CoreResult<Value> {
    let root = project_path(state, project_id)?;
    fs::create_dir_all(root.join("backups"))?;
    let backup_dir = state.data_root.join("backups");
    fs::create_dir_all(&backup_dir)?;
    let timestamp = chrono::Utc::now().format("%Y%m%dT%H%M%SZ");
    let output = backup_dir.join(format!("{project_id}-{timestamp}.melodystory"));
    let mut zip = ZipWriter::new(File::create(&output)?);
    archive_directory(&mut zip, &root, &root)?;
    zip.finish()
        .map_err(|error| CoreError::File(error.to_string()))?;
    Ok(json!({"backup_path":output.to_string_lossy(),"file_size":fs::metadata(&output)?.len()}))
}

pub fn restore_project(state: &AppState, backup_path: &str) -> CoreResult<Value> {
    let _guard = state
        .registry_lock
        .lock()
        .map_err(|_| CoreError::Storage("项目注册表锁失败".into()))?;
    let mut archive = ZipArchive::new(File::open(backup_path)?)
        .map_err(|error| CoreError::File(error.to_string()))?;
    let id = state
        .data_root
        .join("projects")
        .join(Uuid::new_v4().to_string());
    fs::create_dir_all(&id)?;
    for index in 0..archive.len() {
        let mut entry = archive
            .by_index(index)
            .map_err(|error| CoreError::File(error.to_string()))?;
        let relative = entry
            .enclosed_name()
            .ok_or_else(|| CoreError::File("备份包含不安全的相对路径".into()))?
            .to_path_buf();
        let destination = id.join(&relative);
        if entry.is_dir() {
            fs::create_dir_all(&destination)?;
        } else {
            if let Some(parent) = destination.parent() {
                fs::create_dir_all(parent)?;
            }
            let mut output = File::create(destination)?;
            copy(&mut entry, &mut output)?;
        }
    }
    let manifest: Value = serde_json::from_str(&fs::read_to_string(id.join("project.json"))?)?;
    let project_id = value_string(&manifest, "id");
    let database = id.join("database/project.db");
    if project_id.is_empty() || !database.is_file() {
        return Err(CoreError::File(
            "备份缺少有效的 project.json 或项目数据库".into(),
        ));
    }
    let connection = open_project_database(&database)?;
    read_project(&connection, &project_id)
        .map_err(|_| CoreError::File("项目数据库与清单不一致".into()))?;
    let mut registry = serde_json::from_str::<BTreeMap<String, String>>(
        &fs::read_to_string(state.data_root.join("registry.json")).unwrap_or_else(|_| "{}".into()),
    )
    .unwrap_or_default();
    if registry.contains_key(&project_id) {
        let _ = fs::remove_dir_all(&id);
        return Err(CoreError::Invalid(
            "该项目已存在；请先归档原项目再恢复备份".into(),
        ));
    }
    registry.insert(project_id.clone(), id.to_string_lossy().to_string());
    fs::write(
        state.data_root.join("registry.json"),
        serde_json::to_vec_pretty(&registry)?,
    )?;
    Ok(json!({"project_id":project_id,"restored_to":id.to_string_lossy()}))
}
