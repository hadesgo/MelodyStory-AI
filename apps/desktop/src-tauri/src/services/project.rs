use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
};

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{
    database::{open_project_database, utc_now},
    error::{CoreError, CoreResult},
    models::{Project, ProjectCreateInput, ProjectSettings, ProjectUpdateInput},
};

use super::AppState;

const DIRECTORIES: &[&str] = &[
    "database",
    "source/audio",
    "source/lyrics",
    "analysis/music",
    "analysis/lyrics",
    "analysis/emotion",
    "story/versions",
    "story/characters",
    "visual/bible",
    "visual/characters",
    "visual/locations",
    "visual/props",
    "storyboard/shots",
    "storyboard/keyframes",
    "assets/generated/images",
    "assets/generated/videos",
    "assets/generated/audio",
    "assets/references/characters",
    "assets/references/locations",
    "timeline",
    "renders",
    "logs",
    "backups",
];

fn registry_path(state: &AppState) -> PathBuf {
    state.data_root.join("registry.json")
}

fn registry_backup_path(state: &AppState) -> PathBuf {
    state.data_root.join("registry.json.bak")
}

pub(crate) fn read_registry(state: &AppState) -> CoreResult<BTreeMap<String, String>> {
    let primary = registry_path(state);
    let backup = registry_backup_path(state);
    if !primary.exists() && !backup.exists() {
        return Ok(BTreeMap::new());
    }
    let parse = |path: &Path| -> CoreResult<BTreeMap<String, String>> {
        let raw = fs::read_to_string(path)?;
        serde_json::from_str(&raw)
            .map_err(|error| CoreError::Storage(format!("项目注册表损坏：{error}")))
    };
    if primary.exists() {
        match parse(&primary) {
            Ok(registry) => return Ok(registry),
            Err(primary_error) if backup.exists() => parse(&backup).or(Err(primary_error)),
            Err(error) => Err(error),
        }
    } else {
        parse(&backup)
    }
}

pub(crate) fn write_registry(
    state: &AppState,
    registry: &BTreeMap<String, String>,
) -> CoreResult<()> {
    fs::create_dir_all(&state.data_root)?;
    let temporary = state.data_root.join("registry.tmp");
    fs::write(&temporary, serde_json::to_vec_pretty(registry)?)?;
    fs::OpenOptions::new()
        .write(true)
        .open(&temporary)?
        .sync_all()?;
    let primary = registry_path(state);
    let backup = registry_backup_path(state);
    if backup.exists() {
        fs::remove_file(&backup)?;
    }
    if primary.exists() {
        fs::rename(&primary, &backup)?;
    }
    if let Err(error) = fs::rename(&temporary, &primary) {
        if backup.exists() {
            let _ = fs::rename(&backup, &primary);
        }
        return Err(error.into());
    }
    // Keep the previous registry as a recovery copy. The next write replaces it
    // after moving the then-current primary out of the way.
    Ok(())
}

pub fn project_path(state: &AppState, project_id: &str) -> CoreResult<PathBuf> {
    let registry = read_registry(state)?;
    let path = registry
        .get(project_id)
        .map(PathBuf::from)
        .ok_or(CoreError::ProjectNotFound)?;
    if !path.join("database/project.db").is_file() {
        return Err(CoreError::ProjectNotFound);
    }
    Ok(path)
}

pub fn project_connection(state: &AppState, project_id: &str) -> CoreResult<Connection> {
    open_project_database(&project_path(state, project_id)?.join("database/project.db"))
}

type ProjectRow = (
    String,
    String,
    String,
    String,
    String,
    String,
    i64,
    String,
    String,
);

pub fn read_project(connection: &Connection, project_id: &str) -> CoreResult<Project> {
    let row: Option<ProjectRow> =
        connection
            .query_row(
                "SELECT id,name,description,status,current_stage,settings_json,schema_version,created_at,updated_at FROM projects WHERE id=?1 AND deleted_at IS NULL",
                params![project_id],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                        row.get(5)?,
                        row.get(6)?,
                        row.get(7)?,
                        row.get(8)?,
                    ))
                },
            )
            .optional()?;
    let (
        id,
        name,
        description,
        status,
        current_stage,
        raw_settings,
        schema_version,
        created_at,
        updated_at,
    ) = row.ok_or(CoreError::ProjectNotFound)?;
    let settings: Value = serde_json::from_str(&raw_settings)?;
    Ok(Project {
        id,
        name,
        description,
        status,
        current_stage,
        settings,
        schema_version,
        created_at,
        updated_at,
    })
}

fn validate_settings(settings: &ProjectSettings) -> CoreResult<()> {
    if !(12..=240).contains(&settings.fps)
        || !(256..=7680).contains(&settings.width)
        || !(256..=4320).contains(&settings.height)
    {
        return Err(CoreError::Invalid("项目画幅或帧率超出支持范围".into()));
    }
    Ok(())
}

pub fn create_project(state: &AppState, input: ProjectCreateInput) -> CoreResult<Project> {
    let name = input.name.trim();
    if name.is_empty() {
        return Err(CoreError::Invalid("项目名称不能为空".into()));
    }
    validate_settings(&input.settings)?;
    let _guard = state
        .registry_lock
        .lock()
        .map_err(|_| CoreError::Storage("项目注册表锁失败".into()))?;
    let id = Uuid::new_v4().to_string();
    let root = input
        .project_path
        .filter(|value| !value.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| state.data_root.join("projects").join(&id));
    if root.join("database/project.db").exists() {
        return Err(CoreError::Invalid(
            "目标目录已经包含 MelodyStory 项目".into(),
        ));
    }
    fs::create_dir_all(&root)?;
    for directory in DIRECTORIES {
        fs::create_dir_all(root.join(directory))?;
    }
    let database_path = root.join("database/project.db");
    let connection = open_project_database(&database_path)?;
    let now = utc_now();
    let settings = serde_json::to_string(&input.settings)?;
    connection.execute("INSERT INTO projects(id,name,description,project_path,status,current_stage,settings_json,schema_version,created_at,updated_at) VALUES(?1,?2,?3,'.', 'active','music',?4,2,?5,?5)", params![id, name, input.description.unwrap_or_default().trim(), settings, now])?;
    connection.execute("INSERT INTO model_configs(id,name,provider,model_type,model_version,deployment_type,capabilities_json,enabled,created_at) VALUES('local-procedural-v1','离线概念帧与运镜引擎','MelodyStory','multimodal','1.0.0','local','{}',1,?1) ON CONFLICT(id) DO NOTHING", params![now])?;
    fs::write(
        root.join("project.json"),
        serde_json::to_vec_pretty(
            &json!({"id": id, "name": name, "schemaVersion": 2, "createdAt": now, "format": "MelodyStoryProject"}),
        )?,
    )?;
    let mut registry = read_registry(state)?;
    registry.insert(id.clone(), root.to_string_lossy().to_string());
    write_registry(state, &registry)?;
    read_project(&connection, &id)
}

pub(crate) fn inspect_projects(state: &AppState) -> CoreResult<(Vec<Project>, Vec<Value>)> {
    let registry = read_registry(state)?;
    let mut projects = Vec::new();
    let mut issues = Vec::new();
    for (id, path) in registry {
        let opened = open_project_database(&PathBuf::from(&path).join("database/project.db"))
            .and_then(|connection| read_project(&connection, &id));
        match opened {
            Ok(project) => projects.push(project),
            Err(error) => {
                let message = error.to_string();
                eprintln!("跳过无法读取的项目 {id}：{message}");
                issues.push(json!({
                    "project_id": id,
                    "path": path,
                    "message": message,
                }));
            }
        }
    }
    projects.sort_by(|left, right| right.updated_at.cmp(&left.updated_at));
    issues.sort_by(|left, right| {
        value_string_for_registry(left, "project_id")
            .cmp(&value_string_for_registry(right, "project_id"))
    });
    Ok((projects, issues))
}

fn value_string_for_registry(value: &Value, key: &str) -> String {
    value
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string()
}

pub fn list_projects(state: &AppState) -> CoreResult<Vec<Project>> {
    inspect_projects(state).map(|(projects, _)| projects)
}

pub fn registry_issues(state: &AppState) -> CoreResult<Vec<Value>> {
    inspect_projects(state).map(|(_, issues)| issues)
}

pub fn update_project(
    state: &AppState,
    project_id: &str,
    input: ProjectUpdateInput,
) -> CoreResult<Project> {
    let connection = project_connection(state, project_id)?;
    let current = read_project(&connection, project_id)?;
    let name = input.name.unwrap_or(current.name);
    if name.trim().is_empty() {
        return Err(CoreError::Invalid("项目名称不能为空".into()));
    }
    let description = input.description.unwrap_or(current.description);
    let stage = input.current_stage.unwrap_or(current.current_stage);
    let status = input.status.unwrap_or(current.status);
    let settings = match input.settings {
        Some(settings) => {
            validate_settings(&settings)?;
            serde_json::to_string(&settings)?
        }
        None => {
            let settings: ProjectSettings = serde_json::from_value(current.settings)
                .map_err(|error| CoreError::Storage(format!("项目设置无效：{error}")))?;
            serde_json::to_string(&settings)?
        }
    };
    connection.execute("UPDATE projects SET name=?2,description=?3,current_stage=?4,status=?5,settings_json=?6,updated_at=?7 WHERE id=?1", params![project_id, name, description, stage, status, settings, utc_now()])?;
    read_project(&connection, project_id)
}

pub fn delete_project(state: &AppState, project_id: &str) -> CoreResult<Value> {
    let _io_guard = state
        .project_io_lock
        .lock()
        .map_err(|_| CoreError::Storage("项目文件操作锁失败".into()))?;
    let _guard = state
        .registry_lock
        .lock()
        .map_err(|_| CoreError::Storage("项目注册表锁失败".into()))?;
    let mut registry = read_registry(state)?;
    let path = registry
        .remove(project_id)
        .ok_or(CoreError::ProjectNotFound)?;
    let source = PathBuf::from(path);
    let archived = source
        .parent()
        .unwrap_or(Path::new("."))
        .join(format!(".archived-{project_id}"));
    if source.exists() {
        fs::rename(&source, &archived)?;
    }
    if let Err(error) = write_registry(state, &registry) {
        if archived.exists() && !source.exists() {
            let _ = fs::rename(&archived, &source);
        }
        return Err(error);
    }
    Ok(json!({"archived_to": archived.to_string_lossy()}))
}
