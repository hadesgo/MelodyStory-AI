use rusqlite::{params, Connection};

use crate::error::CoreResult;

const V1: &str = r#"
CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', cover_asset_id TEXT,
    project_path TEXT NOT NULL DEFAULT '.', status TEXT NOT NULL DEFAULT 'active', current_stage TEXT NOT NULL DEFAULT 'setup',
    settings_json TEXT NOT NULL, schema_version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS assets (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, asset_type TEXT NOT NULL,
    relative_path TEXT NOT NULL, mime_type TEXT NOT NULL DEFAULT 'application/octet-stream', file_size INTEGER NOT NULL DEFAULT 0,
    checksum TEXT NOT NULL DEFAULT '', width INTEGER, height INTEGER, duration REAL, metadata_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audio_sources (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, asset_id TEXT NOT NULL REFERENCES assets(id),
    duration REAL NOT NULL DEFAULT 0, sample_rate INTEGER NOT NULL DEFAULT 0, channels INTEGER NOT NULL DEFAULT 0, format TEXT NOT NULL, checksum TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audio_analyses (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, audio_source_id TEXT,
    version INTEGER NOT NULL DEFAULT 1, bpm REAL NOT NULL DEFAULT 0, duration REAL NOT NULL DEFAULT 0, key_signature TEXT, time_signature TEXT,
    analysis_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'ready', created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS song_sections (
    id TEXT PRIMARY KEY, analysis_id TEXT NOT NULL REFERENCES audio_analyses(id) ON DELETE CASCADE, section_type TEXT NOT NULL,
    start_time REAL NOT NULL, end_time REAL NOT NULL, confidence REAL NOT NULL DEFAULT 0, order_index INTEGER NOT NULL, metadata_json TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS lyrics (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, analysis_id TEXT, line_index INTEGER NOT NULL,
    text TEXT NOT NULL, start_time REAL, end_time REAL, section_id TEXT, emotion TEXT, metadata_json TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS beat_events (
    id TEXT PRIMARY KEY, analysis_id TEXT NOT NULL REFERENCES audio_analyses(id) ON DELETE CASCADE, timestamp REAL NOT NULL,
    beat_index INTEGER NOT NULL, bar_index INTEGER NOT NULL, beat_strength REAL NOT NULL DEFAULT 0, event_type TEXT NOT NULL DEFAULT 'beat'
);
CREATE TABLE IF NOT EXISTS emotion_curves (
    id TEXT PRIMARY KEY, analysis_id TEXT NOT NULL REFERENCES audio_analyses(id) ON DELETE CASCADE, timestamp REAL NOT NULL,
    valence REAL NOT NULL, arousal REAL NOT NULL, intensity REAL NOT NULL, emotion_label TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'signal'
);
CREATE TABLE IF NOT EXISTS stories (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, version INTEGER NOT NULL DEFAULT 1,
    title TEXT NOT NULL, synopsis TEXT NOT NULL DEFAULT '', theme TEXT NOT NULL DEFAULT '', narrative_mode TEXT NOT NULL DEFAULT 'imagery_expansion',
    story_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft', is_locked INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS story_events (
    id TEXT PRIMARY KEY, story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
    event_type TEXT NOT NULL DEFAULT 'beat', start_time REAL NOT NULL DEFAULT 0, end_time REAL NOT NULL DEFAULT 0, order_index INTEGER NOT NULL DEFAULT 0, emotion_json TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS characters (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
    appearance_json TEXT NOT NULL DEFAULT '[]', personality_json TEXT NOT NULL DEFAULT '[]', costume_json TEXT NOT NULL DEFAULT '[]',
    reference_asset_id TEXT, character_json TEXT NOT NULL DEFAULT '{}', status TEXT NOT NULL DEFAULT 'draft', is_locked INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS locations (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
    environment_json TEXT NOT NULL DEFAULT '{}', lighting_json TEXT NOT NULL DEFAULT '{}', location_json TEXT NOT NULL DEFAULT '{}', reference_asset_id TEXT, is_locked INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS visual_bibles (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, version INTEGER NOT NULL DEFAULT 1, art_style TEXT NOT NULL,
    color_palette_json TEXT NOT NULL DEFAULT '[]', camera_style_json TEXT NOT NULL DEFAULT '[]', lighting_style_json TEXT NOT NULL DEFAULT '[]',
    global_prompt TEXT NOT NULL DEFAULT '', bible_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft', is_locked INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS storyboards (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, story_id TEXT, visual_bible_id TEXT,
    version INTEGER NOT NULL DEFAULT 1, title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft', settings_json TEXT NOT NULL DEFAULT '{}', storyboard_json TEXT NOT NULL DEFAULT '{}', is_locked INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS shots (
    id TEXT PRIMARY KEY, storyboard_id TEXT NOT NULL REFERENCES storyboards(id) ON DELETE CASCADE, shot_code TEXT NOT NULL, title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '', start_time REAL NOT NULL DEFAULT 0, end_time REAL NOT NULL DEFAULT 0, shot_type TEXT NOT NULL DEFAULT 'narrative',
    shot_size TEXT, camera_angle TEXT, camera_motion TEXT, action_json TEXT NOT NULL DEFAULT '{}', emotion_json TEXT NOT NULL DEFAULT '{}',
    visual_prompt TEXT NOT NULL DEFAULT '', video_prompt TEXT NOT NULL DEFAULT '', generation_strategy TEXT NOT NULL DEFAULT 'image_to_video',
    order_index INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'draft', is_locked INTEGER NOT NULL DEFAULT 0, shot_json TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS shot_characters (shot_id TEXT NOT NULL REFERENCES shots(id) ON DELETE CASCADE, character_id TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'cast', PRIMARY KEY (shot_id, character_id));
CREATE TABLE IF NOT EXISTS shot_locations (shot_id TEXT NOT NULL REFERENCES shots(id) ON DELETE CASCADE, location_id TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'setting', PRIMARY KEY (shot_id, location_id));
CREATE TABLE IF NOT EXISTS shot_assets (shot_id TEXT NOT NULL REFERENCES shots(id) ON DELETE CASCADE, asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE, role TEXT NOT NULL, is_primary INTEGER NOT NULL DEFAULT 0, order_index INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (shot_id, asset_id, role));
CREATE TABLE IF NOT EXISTS generation_tasks (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, parent_task_id TEXT, shot_id TEXT,
    task_type TEXT NOT NULL, provider TEXT NOT NULL DEFAULT '', model_id TEXT NOT NULL DEFAULT '', model_version TEXT NOT NULL DEFAULT '',
    prompt TEXT NOT NULL DEFAULT '', negative_prompt TEXT NOT NULL DEFAULT '', parameters_json TEXT NOT NULL DEFAULT '{}', input_assets_json TEXT NOT NULL DEFAULT '[]',
    output_assets_json TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'created', progress REAL NOT NULL DEFAULT 0, retry_count INTEGER NOT NULL DEFAULT 0,
    error_json TEXT, cost_json TEXT NOT NULL DEFAULT '{}', started_at TEXT, finished_at TEXT, created_at TEXT NOT NULL, result_json TEXT, remote_task_id TEXT
);
CREATE TABLE IF NOT EXISTS task_logs (id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES generation_tasks(id) ON DELETE CASCADE, level TEXT NOT NULL, message TEXT NOT NULL, metadata_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS timelines (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, version INTEGER NOT NULL DEFAULT 1, name TEXT NOT NULL,
    duration REAL NOT NULL DEFAULT 0, fps REAL NOT NULL DEFAULT 24, width INTEGER NOT NULL DEFAULT 1920, height INTEGER NOT NULL DEFAULT 1080, timeline_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS timeline_tracks (
    id TEXT PRIMARY KEY, timeline_id TEXT NOT NULL REFERENCES timelines(id) ON DELETE CASCADE, name TEXT NOT NULL, track_type TEXT NOT NULL, order_index INTEGER NOT NULL, muted INTEGER NOT NULL DEFAULT 0, locked INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS timeline_clips (
    id TEXT PRIMARY KEY, track_id TEXT NOT NULL REFERENCES timeline_tracks(id) ON DELETE CASCADE, asset_id TEXT, shot_id TEXT, start_time REAL NOT NULL, end_time REAL NOT NULL, source_start REAL NOT NULL DEFAULT 0, source_end REAL NOT NULL DEFAULT 0, effects_json TEXT NOT NULL DEFAULT '{}', transition_json TEXT NOT NULL DEFAULT '{}', order_index INTEGER NOT NULL DEFAULT 0, is_locked INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS reviews (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, entity_type TEXT NOT NULL, entity_id TEXT NOT NULL, stage TEXT NOT NULL, decision TEXT NOT NULL, comment TEXT NOT NULL DEFAULT '', reviewed_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS project_versions (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, entity_type TEXT NOT NULL, entity_id TEXT NOT NULL, version INTEGER NOT NULL, snapshot_json TEXT NOT NULL, change_summary TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS model_configs (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, provider TEXT NOT NULL, model_type TEXT NOT NULL, model_version TEXT NOT NULL DEFAULT '', deployment_type TEXT NOT NULL, endpoint TEXT NOT NULL DEFAULT '', capabilities_json TEXT NOT NULL DEFAULT '{}', resource_json TEXT NOT NULL DEFAULT '{}', config_json TEXT NOT NULL DEFAULT '{}', enabled INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_shots_board ON shots(storyboard_id, order_index);
CREATE INDEX IF NOT EXISTS idx_tasks_project ON generation_tasks(project_id, created_at);
CREATE INDEX IF NOT EXISTS idx_assets_project ON assets(project_id, asset_type);
"#;

// v2 keeps the published v1 migration untouched and rebuilds child tables that
// previously accepted dangling references. Invalid legacy references are cleared
// or removed so upgrading an older preview database remains possible.
const V2: &str = r#"
CREATE TABLE shot_characters_v2 (
    shot_id TEXT NOT NULL REFERENCES shots(id) ON DELETE CASCADE,
    character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'cast',
    PRIMARY KEY (shot_id, character_id)
);
INSERT INTO shot_characters_v2(shot_id, character_id, role)
SELECT sc.shot_id, sc.character_id, sc.role
FROM shot_characters sc
JOIN shots s ON s.id = sc.shot_id
JOIN storyboards b ON b.id = s.storyboard_id
JOIN characters c ON c.id = sc.character_id AND c.project_id = b.project_id;
DROP TABLE shot_characters;
ALTER TABLE shot_characters_v2 RENAME TO shot_characters;

CREATE TABLE shot_locations_v2 (
    shot_id TEXT NOT NULL REFERENCES shots(id) ON DELETE CASCADE,
    location_id TEXT NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'setting',
    PRIMARY KEY (shot_id, location_id)
);
INSERT INTO shot_locations_v2(shot_id, location_id, role)
SELECT sl.shot_id, sl.location_id, sl.role
FROM shot_locations sl
JOIN shots s ON s.id = sl.shot_id
JOIN storyboards b ON b.id = s.storyboard_id
JOIN locations l ON l.id = sl.location_id AND l.project_id = b.project_id;
DROP TABLE shot_locations;
ALTER TABLE shot_locations_v2 RENAME TO shot_locations;

CREATE TABLE lyrics_v2 (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    analysis_id TEXT REFERENCES audio_analyses(id) ON DELETE SET NULL,
    line_index INTEGER NOT NULL,
    text TEXT NOT NULL,
    start_time REAL,
    end_time REAL,
    section_id TEXT,
    emotion TEXT,
    metadata_json TEXT NOT NULL DEFAULT '{}'
);
INSERT INTO lyrics_v2(id, project_id, analysis_id, line_index, text, start_time, end_time, section_id, emotion, metadata_json)
SELECT l.id, l.project_id,
       CASE WHEN aa.id IS NULL THEN NULL ELSE l.analysis_id END,
       l.line_index, l.text, l.start_time, l.end_time, l.section_id, l.emotion, l.metadata_json
FROM lyrics l
LEFT JOIN audio_analyses aa ON aa.id = l.analysis_id;
DROP TABLE lyrics;
ALTER TABLE lyrics_v2 RENAME TO lyrics;

CREATE TABLE timeline_clips_v2 (
    id TEXT PRIMARY KEY,
    track_id TEXT NOT NULL REFERENCES timeline_tracks(id) ON DELETE CASCADE,
    asset_id TEXT REFERENCES assets(id) ON DELETE SET NULL,
    shot_id TEXT REFERENCES shots(id) ON DELETE SET NULL,
    start_time REAL NOT NULL,
    end_time REAL NOT NULL,
    source_start REAL NOT NULL DEFAULT 0,
    source_end REAL NOT NULL DEFAULT 0,
    effects_json TEXT NOT NULL DEFAULT '{}',
    transition_json TEXT NOT NULL DEFAULT '{}',
    order_index INTEGER NOT NULL DEFAULT 0,
    is_locked INTEGER NOT NULL DEFAULT 0
);
INSERT INTO timeline_clips_v2(id, track_id, asset_id, shot_id, start_time, end_time, source_start, source_end, effects_json, transition_json, order_index, is_locked)
SELECT tc.id, tc.track_id,
       CASE WHEN a.id IS NULL THEN NULL ELSE tc.asset_id END,
       CASE WHEN s.id IS NULL THEN NULL ELSE tc.shot_id END,
       tc.start_time, tc.end_time, tc.source_start, tc.source_end,
       tc.effects_json, tc.transition_json, tc.order_index, tc.is_locked
FROM timeline_clips tc
LEFT JOIN assets a ON a.id = tc.asset_id
LEFT JOIN shots s ON s.id = tc.shot_id;
DROP TABLE timeline_clips;
ALTER TABLE timeline_clips_v2 RENAME TO timeline_clips;

UPDATE projects SET schema_version = 2 WHERE schema_version < 2;
"#;

pub fn migrate(connection: &mut Connection) -> CoreResult<()> {
    let mut version: i64 = connection.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    if version < 1 {
        let transaction = connection.transaction()?;
        transaction.execute_batch(V1)?;
        transaction.pragma_update(None, "user_version", 1)?;
        transaction.commit()?;
        version = 1;
    }
    // Forward-compatible additive migration: installations created from an earlier preview keep their data.
    let columns: Vec<String> = {
        let mut statement = connection.prepare("PRAGMA table_info(generation_tasks)")?;
        let rows = statement.query_map([], |row| row.get::<_, String>(1))?;
        rows.filter_map(Result::ok).collect()
    };
    for (name, ddl) in [
        (
            "result_json",
            "ALTER TABLE generation_tasks ADD COLUMN result_json TEXT",
        ),
        (
            "remote_task_id",
            "ALTER TABLE generation_tasks ADD COLUMN remote_task_id TEXT",
        ),
    ] {
        if !columns.iter().any(|column| column == name) {
            connection.execute(ddl, params![])?;
        }
    }
    if version < 2 {
        let transaction = connection.transaction()?;
        transaction.execute_batch(V2)?;
        transaction.pragma_update(None, "user_version", 2)?;
        transaction.commit()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn v2_migration_adds_referential_integrity_without_losing_children() {
        let mut connection = Connection::open_in_memory().expect("memory database");
        connection
            .pragma_update(None, "foreign_keys", "ON")
            .expect("foreign keys");
        connection.execute_batch(V1).expect("v1 schema");
        connection
            .pragma_update(None, "user_version", 1)
            .expect("v1 version");
        connection
            .execute_batch(
                r#"
                INSERT INTO projects(id,name,settings_json,created_at,updated_at) VALUES('p1','项目','{}','2026-01-01','2026-01-01');
                INSERT INTO storyboards(id,project_id,version,title,status,settings_json,storyboard_json,is_locked,created_at,updated_at) VALUES('b1','p1',2,'分镜','draft','{}','{}',0,'2026-01-01','2026-01-01');
                INSERT INTO shots(id,storyboard_id,shot_code,title,shot_json) VALUES('s1','b1','S001','镜头','{}');
                INSERT INTO characters(id,project_id,name,character_json) VALUES('c1','p1','角色','{}');
                INSERT INTO locations(id,project_id,name,location_json) VALUES('l1','p1','场景','{}');
                INSERT INTO shot_characters(shot_id,character_id) VALUES('s1','c1');
                INSERT INTO shot_characters(shot_id,character_id) VALUES('s1','ghost-character');
                INSERT INTO shot_locations(shot_id,location_id) VALUES('s1','l1');
                INSERT INTO shot_locations(shot_id,location_id) VALUES('s1','ghost-location');
                INSERT INTO timelines(id,project_id,version,name,duration,fps,width,height,timeline_json,status,created_at,updated_at) VALUES('timeline-1','p1',1,'时间轴',2,24,1920,1080,'{}','draft','2026-01-01','2026-01-01');
                INSERT INTO timeline_tracks(id,timeline_id,name,track_type,order_index) VALUES('t1','timeline-1','画面','video',0);
                INSERT INTO timeline_clips(id,track_id,asset_id,shot_id,start_time,end_time) VALUES('clip-1','t1',NULL,'ghost-shot',0,2);
                INSERT INTO lyrics(id,project_id,analysis_id,line_index,text) VALUES('lyric-1','p1','ghost-analysis',0,'歌词');
                "#,
            )
            .expect("legacy data");

        migrate(&mut connection).expect("migrate v2");
        let version: i64 = connection
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .expect("version");
        assert_eq!(version, 2);
        let schema_version: i64 = connection
            .query_row(
                "SELECT schema_version FROM projects WHERE id='p1'",
                [],
                |row| row.get(0),
            )
            .expect("project version");
        assert_eq!(schema_version, 2);
        let valid_characters: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM shot_characters WHERE character_id='c1'",
                [],
                |row| row.get(0),
            )
            .expect("character link");
        let invalid_characters: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM shot_characters WHERE character_id='ghost-character'",
                [],
                |row| row.get(0),
            )
            .expect("invalid character link");
        assert_eq!(valid_characters, 1);
        assert_eq!(invalid_characters, 0);
        let (clip_shot, clip_asset): (Option<String>, Option<String>) = connection
            .query_row(
                "SELECT shot_id,asset_id FROM timeline_clips WHERE id='clip-1'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("clip retained");
        assert_eq!(clip_shot, None);
        assert_eq!(clip_asset, None);
        let lyric_analysis: Option<String> = connection
            .query_row(
                "SELECT analysis_id FROM lyrics WHERE id='lyric-1'",
                [],
                |row| row.get(0),
            )
            .expect("lyric retained");
        assert_eq!(lyric_analysis, None);
    }
}
