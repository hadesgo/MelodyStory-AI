use serde_json::{json, Value};
use tauri::{Manager, State};
use uuid::Uuid;

use crate::{
    error::{respond, ApiResponse, CoreError, CoreResult},
    models::{
        ProjectCreateInput, ProjectUpdateInput, RenderOptions, StoryRequest, StoryboardRequest,
        VisualRequest,
    },
    services::{self, workflow, AppState},
};

fn envelope(result: CoreResult<Value>) -> ApiResponse<Value> {
    respond(result, Uuid::new_v4().to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub fn project_create(state: State<'_, AppState>, input: ProjectCreateInput) -> ApiResponse<Value> {
    envelope(
        services::create_project(&state, input)
            .and_then(|value| serde_json::to_value(value).map_err(CoreError::from)),
    )
}

#[tauri::command(rename_all = "snake_case")]
pub fn project_list(state: State<'_, AppState>) -> ApiResponse<Value> {
    envelope(
        services::list_projects(&state)
            .and_then(|value| serde_json::to_value(value).map_err(CoreError::from)),
    )
}

#[tauri::command(rename_all = "snake_case")]
pub fn project_registry_issues(state: State<'_, AppState>) -> ApiResponse<Value> {
    envelope(
        services::registry_issues(&state)
            .and_then(|value| serde_json::to_value(value).map_err(CoreError::from)),
    )
}

#[tauri::command(rename_all = "snake_case")]
pub fn project_open(
    state: State<'_, AppState>,
    app: tauri::AppHandle,
    project_id: String,
) -> ApiResponse<Value> {
    // Grant the asset protocol only to the project the user actually opens. Managed projects and
    // user-selected project directories then both work without broadening the global scope.
    let scope = services::project_path(&state, &project_id).and_then(|root| {
        app.asset_protocol_scope()
            .allow_directory(root, true)
            .map_err(|error| CoreError::File(error.to_string()))
    });
    if let Err(error) = scope {
        return envelope(Err(error));
    }
    envelope(workflow::get_project_detail(&state, &project_id))
}

#[tauri::command(rename_all = "snake_case")]
pub fn project_update(
    state: State<'_, AppState>,
    project_id: String,
    input: ProjectUpdateInput,
) -> ApiResponse<Value> {
    envelope(
        services::update_project(&state, &project_id, input)
            .and_then(|value| serde_json::to_value(value).map_err(CoreError::from)),
    )
}

#[tauri::command(rename_all = "snake_case")]
pub fn project_delete(state: State<'_, AppState>, project_id: String) -> ApiResponse<Value> {
    envelope(services::delete_project(&state, &project_id))
}

#[tauri::command(rename_all = "snake_case")]
pub fn project_backup(state: State<'_, AppState>, project_id: String) -> ApiResponse<Value> {
    envelope(workflow::backup_project(&state, &project_id))
}

#[tauri::command(rename_all = "snake_case")]
pub fn project_restore(state: State<'_, AppState>, backup_path: String) -> ApiResponse<Value> {
    envelope(workflow::restore_project(&state, &backup_path))
}

#[tauri::command(rename_all = "snake_case")]
pub fn project_close(_project_id: String) -> ApiResponse<Value> {
    ApiResponse::ok(json!({"closed":true}))
}

#[tauri::command(rename_all = "snake_case")]
pub fn version_list(
    state: State<'_, AppState>,
    project_id: String,
    entity_type: Option<String>,
) -> ApiResponse<Value> {
    envelope(workflow::list_versions(
        &state,
        &project_id,
        entity_type.as_deref(),
    ))
}

#[tauri::command(rename_all = "snake_case")]
pub fn version_restore(
    state: State<'_, AppState>,
    project_id: String,
    version_id: String,
) -> ApiResponse<Value> {
    envelope(workflow::restore_version(&state, &project_id, &version_id))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn audio_import(
    state: State<'_, AppState>,
    project_id: String,
    source_path: String,
) -> Result<ApiResponse<Value>, String> {
    Ok(envelope(
        workflow::import_audio_with_probe(&state, &project_id, &source_path).await,
    ))
}

#[tauri::command(rename_all = "snake_case")]
pub fn lyrics_import(
    state: State<'_, AppState>,
    project_id: String,
    source_path: Option<String>,
    content: Option<String>,
) -> ApiResponse<Value> {
    envelope(workflow::import_lyrics(
        &state,
        &project_id,
        source_path,
        content,
    ))
}

#[tauri::command(rename_all = "snake_case")]
pub fn lyrics_get(state: State<'_, AppState>, project_id: String) -> ApiResponse<Value> {
    envelope(workflow::get_lyrics(&state, &project_id))
}

#[tauri::command(rename_all = "snake_case")]
pub fn analysis_update(
    state: State<'_, AppState>,
    project_id: String,
    analysis_id: String,
    patch: Value,
    reason: Option<String>,
) -> ApiResponse<Value> {
    envelope(workflow::update_analysis(
        &state,
        &project_id,
        &analysis_id,
        &patch,
        reason.as_deref().unwrap_or("手动校准分析结果"),
    ))
}

#[tauri::command(rename_all = "snake_case")]
pub fn asset_path(
    state: State<'_, AppState>,
    project_id: String,
    relative_path: String,
) -> ApiResponse<Value> {
    envelope(workflow::resolve_asset_path(&state, &project_id, &relative_path).map(Value::String))
}

#[tauri::command(rename_all = "snake_case")]
pub fn reference_asset_import(
    state: State<'_, AppState>,
    project_id: String,
    entity_type: String,
    entity_id: String,
    source_path: String,
) -> ApiResponse<Value> {
    envelope(workflow::import_reference_asset(
        &state,
        &project_id,
        &entity_type,
        &entity_id,
        &source_path,
    ))
}

#[tauri::command(rename_all = "snake_case")]
pub fn analysis_start(
    state: State<'_, AppState>,
    project_id: String,
    detect_beats: Option<bool>,
    detect_structure: Option<bool>,
    detect_emotion: Option<bool>,
    analyze_lyrics: Option<bool>,
) -> ApiResponse<Value> {
    envelope(workflow::start_analysis(
        &state,
        &project_id,
        detect_beats,
        detect_structure,
        detect_emotion,
        analyze_lyrics,
    ))
}

#[tauri::command(rename_all = "snake_case")]
pub fn story_generate(
    state: State<'_, AppState>,
    project_id: String,
    request: StoryRequest,
) -> ApiResponse<Value> {
    envelope(workflow::start_story(&state, &project_id, request))
}

#[tauri::command(rename_all = "snake_case")]
pub fn story_rewrite(
    state: State<'_, AppState>,
    project_id: String,
    story_id: String,
    section: String,
    instruction: Option<String>,
    model_id: Option<String>,
) -> ApiResponse<Value> {
    envelope(workflow::start_story_rewrite(
        &state,
        &project_id,
        &story_id,
        &section,
        instruction.as_deref().unwrap_or(""),
        model_id,
    ))
}

#[tauri::command(rename_all = "snake_case")]
pub fn story_update(
    state: State<'_, AppState>,
    project_id: String,
    story_id: String,
    patch: Value,
    summary: Option<String>,
) -> ApiResponse<Value> {
    envelope(workflow::update_story(
        &state,
        &project_id,
        &story_id,
        patch,
        summary.as_deref().unwrap_or("手动修改故事"),
    ))
}

#[tauri::command(rename_all = "snake_case")]
pub fn story_approve(
    state: State<'_, AppState>,
    project_id: String,
    story_id: String,
    comment: Option<String>,
) -> ApiResponse<Value> {
    envelope(workflow::approve_story(
        &state,
        &project_id,
        &story_id,
        comment.as_deref().unwrap_or(""),
    ))
}

#[tauri::command(rename_all = "snake_case")]
pub fn visual_generate(
    state: State<'_, AppState>,
    project_id: String,
    request: VisualRequest,
) -> ApiResponse<Value> {
    envelope(workflow::start_visual(&state, &project_id, request))
}

#[tauri::command(rename_all = "snake_case")]
pub fn visual_bible_update(
    state: State<'_, AppState>,
    project_id: String,
    bible_id: String,
    patch: Value,
    summary: Option<String>,
) -> ApiResponse<Value> {
    envelope(workflow::update_visual(
        &state,
        &project_id,
        &bible_id,
        patch,
        summary.as_deref().unwrap_or("手动修改视觉规范"),
    ))
}

#[tauri::command(rename_all = "snake_case")]
pub fn visual_bible_approve(
    state: State<'_, AppState>,
    project_id: String,
    bible_id: String,
    comment: Option<String>,
) -> ApiResponse<Value> {
    envelope(workflow::approve_visual(
        &state,
        &project_id,
        &bible_id,
        comment.as_deref().unwrap_or(""),
    ))
}

#[tauri::command(rename_all = "snake_case")]
pub fn storyboard_generate(
    state: State<'_, AppState>,
    project_id: String,
    request: StoryboardRequest,
) -> ApiResponse<Value> {
    envelope(workflow::start_storyboard(&state, &project_id, request))
}

#[tauri::command(rename_all = "snake_case")]
pub fn storyboard_approve(
    state: State<'_, AppState>,
    project_id: String,
    storyboard_id: String,
    comment: Option<String>,
) -> ApiResponse<Value> {
    envelope(workflow::approve_storyboard(
        &state,
        &project_id,
        &storyboard_id,
        comment.as_deref().unwrap_or(""),
    ))
}

#[tauri::command(rename_all = "snake_case")]
pub fn shot_regenerate(
    state: State<'_, AppState>,
    project_id: String,
    shot_id: String,
    instruction: Option<String>,
) -> ApiResponse<Value> {
    envelope(workflow::start_shot_regeneration(
        &state,
        &project_id,
        &shot_id,
        instruction.as_deref().unwrap_or(""),
    ))
}

#[tauri::command(rename_all = "snake_case")]
pub fn shot_update(
    state: State<'_, AppState>,
    project_id: String,
    shot_id: String,
    patch: Value,
    summary: Option<String>,
) -> ApiResponse<Value> {
    envelope(workflow::update_shot(
        &state,
        &project_id,
        &shot_id,
        patch,
        summary.as_deref().unwrap_or("手动修改镜头"),
    ))
}

#[tauri::command(rename_all = "snake_case")]
pub fn shot_reorder(
    state: State<'_, AppState>,
    project_id: String,
    shot_id: String,
    target_index: usize,
) -> ApiResponse<Value> {
    envelope(workflow::reorder_shot(
        &state,
        &project_id,
        &shot_id,
        target_index,
    ))
}

#[tauri::command(rename_all = "snake_case")]
pub fn shot_duplicate(
    state: State<'_, AppState>,
    project_id: String,
    shot_id: String,
) -> ApiResponse<Value> {
    envelope(workflow::duplicate_shot(&state, &project_id, &shot_id))
}

#[tauri::command(rename_all = "snake_case")]
pub fn shot_delete(
    state: State<'_, AppState>,
    project_id: String,
    shot_id: String,
) -> ApiResponse<Value> {
    envelope(workflow::delete_shot(&state, &project_id, &shot_id))
}

#[tauri::command(rename_all = "snake_case")]
#[allow(clippy::too_many_arguments)]
pub fn shot_image_generate(
    state: State<'_, AppState>,
    project_id: String,
    shot_id: String,
    prompt: Option<String>,
    negative_prompt: Option<String>,
    width: Option<u32>,
    height: Option<u32>,
    seed: Option<i64>,
    model_id: Option<String>,
    quality_tier: Option<String>,
    max_cost_usd: Option<f64>,
) -> ApiResponse<Value> {
    envelope(workflow::generate_shot_image_with_options(
        &state,
        &project_id,
        &shot_id,
        prompt,
        negative_prompt,
        width,
        height,
        seed,
        model_id,
        quality_tier,
        max_cost_usd,
    ))
}

#[tauri::command(rename_all = "snake_case")]
#[allow(clippy::too_many_arguments)]
pub fn shot_video_generate(
    state: State<'_, AppState>,
    project_id: String,
    shot_id: String,
    prompt: Option<String>,
    negative_prompt: Option<String>,
    generation_mode: Option<String>,
    duration: Option<f64>,
    fps: Option<u32>,
    width: Option<u32>,
    height: Option<u32>,
    seed: Option<i64>,
    model_id: Option<String>,
    quality_tier: Option<String>,
    max_cost_usd: Option<f64>,
) -> ApiResponse<Value> {
    envelope(workflow::generate_shot_video_with_options(
        &state,
        &project_id,
        &shot_id,
        prompt,
        negative_prompt,
        generation_mode,
        duration,
        fps,
        width,
        height,
        seed,
        model_id,
        quality_tier,
        max_cost_usd,
    ))
}

#[tauri::command(rename_all = "snake_case")]
pub fn generation_asset_review(
    state: State<'_, AppState>,
    project_id: String,
    asset_id: String,
    decision: String,
    comment: Option<String>,
) -> ApiResponse<Value> {
    envelope(workflow::review_generated_asset(
        &state,
        &project_id,
        &asset_id,
        &decision,
        comment.as_deref().unwrap_or(""),
    ))
}

#[tauri::command(rename_all = "snake_case")]
pub fn timeline_auto_build(state: State<'_, AppState>, project_id: String) -> ApiResponse<Value> {
    envelope(workflow::build_timeline(&state, &project_id))
}

#[tauri::command(rename_all = "snake_case")]
pub fn timeline_get(state: State<'_, AppState>, project_id: String) -> ApiResponse<Value> {
    envelope(workflow::get_timeline(&state, &project_id))
}

#[tauri::command(rename_all = "snake_case")]
pub fn timeline_suggest(
    state: State<'_, AppState>,
    project_id: String,
    timeline: Option<Value>,
) -> ApiResponse<Value> {
    envelope(workflow::get_timeline_suggestions(
        &state,
        &project_id,
        timeline,
    ))
}

#[tauri::command(rename_all = "snake_case")]
pub fn timeline_save(
    state: State<'_, AppState>,
    project_id: String,
    timeline: Value,
) -> ApiResponse<Value> {
    envelope(workflow::save_timeline(&state, &project_id, timeline))
}

#[tauri::command(rename_all = "snake_case")]
pub fn export_create(
    state: State<'_, AppState>,
    project_id: String,
    options: Option<RenderOptions>,
) -> ApiResponse<Value> {
    envelope(workflow::create_export(
        &state,
        &project_id,
        options.unwrap_or(RenderOptions {
            width: None,
            height: None,
            fps: None,
            output_name: None,
        }),
    ))
}

#[tauri::command(rename_all = "snake_case")]
pub fn impact_analyze(
    state: State<'_, AppState>,
    project_id: String,
    source_type: String,
    source_id: Option<String>,
) -> ApiResponse<Value> {
    envelope(services::impact::analyze_impact(
        &state,
        &project_id,
        &source_type,
        source_id.as_deref(),
    ))
}

#[tauri::command(rename_all = "snake_case")]
#[allow(clippy::too_many_arguments)]
pub fn impact_regenerate(
    state: State<'_, AppState>,
    project_id: String,
    source_type: String,
    source_id: Option<String>,
    shot_ids: Vec<String>,
    target: Option<String>,
    width: Option<u32>,
    height: Option<u32>,
    seed: Option<i64>,
) -> ApiResponse<Value> {
    envelope(workflow::regenerate_impact(
        &state,
        &project_id,
        &source_type,
        source_id.as_deref(),
        shot_ids,
        target.as_deref(),
        width,
        height,
        seed,
    ))
}

#[tauri::command(rename_all = "snake_case")]
pub fn task_list(
    state: State<'_, AppState>,
    project_id: Option<String>,
    status: Option<String>,
    task_type: Option<String>,
) -> ApiResponse<Value> {
    envelope(
        workflow::list_tasks(
            &state,
            project_id.as_deref(),
            status.as_deref(),
            task_type.as_deref(),
        )
        .and_then(|value| serde_json::to_value(value).map_err(CoreError::from)),
    )
}

#[tauri::command(rename_all = "snake_case")]
pub fn task_get(
    state: State<'_, AppState>,
    project_id: String,
    task_id: String,
) -> ApiResponse<Value> {
    envelope(workflow::get_task(&state, &project_id, &task_id))
}

#[tauri::command(rename_all = "snake_case")]
pub fn task_logs(
    state: State<'_, AppState>,
    project_id: String,
    task_id: String,
) -> ApiResponse<Value> {
    envelope(workflow::get_task_logs(&state, &project_id, &task_id))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn task_cancel(
    state: State<'_, AppState>,
    project_id: String,
    task_id: String,
) -> Result<ApiResponse<Value>, String> {
    Ok(envelope(
        workflow::cancel_task(&state, &project_id, &task_id).await,
    ))
}

#[tauri::command(rename_all = "snake_case")]
pub fn task_retry(
    state: State<'_, AppState>,
    project_id: String,
    task_id: String,
) -> ApiResponse<Value> {
    envelope(workflow::retry_task(&state, &project_id, &task_id))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn model_list(state: State<'_, AppState>) -> Result<ApiResponse<Value>, String> {
    Ok(envelope(state.service.get("/models").await))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn model_get(
    state: State<'_, AppState>,
    model_id: String,
) -> Result<ApiResponse<Value>, String> {
    Ok(envelope(
        state.service.get(&format!("/models/{model_id}")).await,
    ))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn model_register(
    state: State<'_, AppState>,
    input: Value,
) -> Result<ApiResponse<Value>, String> {
    Ok(envelope(
        state.service.post("/models/register", input).await,
    ))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn model_update(
    state: State<'_, AppState>,
    model_id: String,
    patch: Value,
) -> Result<ApiResponse<Value>, String> {
    Ok(envelope(
        state
            .service
            .request(
                reqwest::Method::PATCH,
                &format!("/models/{model_id}"),
                Some(patch),
            )
            .await,
    ))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn model_remove(
    state: State<'_, AppState>,
    model_id: String,
) -> Result<ApiResponse<Value>, String> {
    Ok(envelope(
        state.service.delete(&format!("/models/{model_id}")).await,
    ))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn model_test(
    state: State<'_, AppState>,
    model_id: String,
) -> Result<ApiResponse<Value>, String> {
    Ok(envelope(
        state
            .service
            .post(&format!("/models/{model_id}/test"), json!({}))
            .await,
    ))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn model_capabilities(
    state: State<'_, AppState>,
    model_id: String,
) -> Result<ApiResponse<Value>, String> {
    Ok(envelope(
        state
            .service
            .get(&format!("/models/{model_id}/capabilities"))
            .await,
    ))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn model_load(
    state: State<'_, AppState>,
    model_id: String,
) -> Result<ApiResponse<Value>, String> {
    Ok(envelope(
        state
            .service
            .post(&format!("/models/{model_id}/load"), json!({}))
            .await,
    ))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn model_unload(
    state: State<'_, AppState>,
    model_id: String,
) -> Result<ApiResponse<Value>, String> {
    Ok(envelope(
        state
            .service
            .post(&format!("/models/{model_id}/unload"), json!({}))
            .await,
    ))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn model_status(
    state: State<'_, AppState>,
    model_id: String,
) -> Result<ApiResponse<Value>, String> {
    Ok(envelope(
        state
            .service
            .get(&format!("/models/{model_id}/status"))
            .await,
    ))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn system_resources(state: State<'_, AppState>) -> Result<ApiResponse<Value>, String> {
    Ok(envelope(state.service.get("/system/resources").await))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn service_status(state: State<'_, AppState>) -> Result<ApiResponse<Value>, String> {
    Ok(match state.service.health().await {
        Ok(health) => ApiResponse::ok(
            json!({"status":"healthy","health":health,"managed":state.service_process.lock().ok().and_then(|guard|guard.as_ref().map(|child|child.id())).is_some()}),
        ),
        Err(error) => ApiResponse::ok(
            json!({"status":"unavailable","message":error.to_string(),"managed":false}),
        ),
    })
}
