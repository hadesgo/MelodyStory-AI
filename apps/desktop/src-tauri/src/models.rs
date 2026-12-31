use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSettings {
    pub aspect_ratio: String,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    #[serde(default)]
    pub visual_style: Option<String>,
}

impl Default for ProjectSettings {
    fn default() -> Self {
        Self {
            aspect_ratio: "16:9".into(),
            width: 1920,
            height: 1080,
            fps: 24,
            visual_style: Some("cinematic".into()),
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectCreateInput {
    pub name: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub project_path: Option<String>,
    #[serde(default)]
    pub settings: ProjectSettings,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProjectUpdateInput {
    pub name: Option<String>,
    pub description: Option<String>,
    pub current_stage: Option<String>,
    pub status: Option<String>,
    pub settings: Option<ProjectSettings>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Project {
    pub id: String,
    pub name: String,
    pub description: String,
    pub status: String,
    pub current_stage: String,
    pub settings: Value,
    pub schema_version: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoryboardRequest {
    pub target_shot_count: Option<u32>,
    pub shot_density: Option<String>,
    pub music_driven: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoryOptionsRequest {
    pub ending_type: Option<String>,
    pub character_count: Option<Value>,
    pub allow_dialogue: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoryRequest {
    pub narrative_mode: Option<String>,
    pub story_style: Option<String>,
    pub candidate_count: Option<u32>,
    pub story_options: Option<StoryOptionsRequest>,
    pub model_id: Option<String>,
    pub quality_tier: Option<String>,
    pub max_cost_usd: Option<f64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VisualRequest {
    pub style_primary: Option<String>,
    pub style_secondary: Option<String>,
    pub consistency_level: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderOptions {
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub fps: Option<u32>,
    pub output_name: Option<String>,
}
