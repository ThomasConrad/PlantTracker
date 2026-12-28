use axum::{
    extract::{Path, State},
    http::StatusCode,
    response::Json,
    routing::{get, post, put},
    Router,
};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use serde::Deserialize;
use tracing::{error, info, warn};
use uuid::Uuid;

use crate::app_state::AppState;
use crate::database::memory as db;
use crate::database::photos as db_photos;
use crate::extractors::AuthenticatedUser;
use crate::llm::{ChatMessage, ContentPart, ImageUrlContent};
use crate::models::memory::{
    CreateMemoryRequest, HealthHearts, MemorySource, PlantMemoriesResponse, PlantMemory,
    UpdateMemoryRequest,
};
use crate::utils::errors::AppError;

/// Result of a health assessment — returned so callers can decide
/// whether to fire push notifications or other side effects.
#[derive(Debug, Clone)]
#[allow(dead_code)]
pub struct HealthAssessmentResult {
    /// Blended 0.0-1.0 score (stored in DB)
    pub blended_score: f64,
    /// Raw AI score 1-5
    pub raw_ai_score: u8,
    /// AI reasoning text
    pub reasoning: String,
    /// The plant name (for notification messages)
    pub plant_name: String,
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route(
            "/plants/:plant_id/memories",
            get(list_memories).post(create_memory),
        )
        .route(
            "/plants/:plant_id/memories/:memory_id",
            put(update_memory).delete(delete_memory),
        )
        .route("/plants/:plant_id/health", get(get_health))
        .route("/plants/:plant_id/assess-health", post(assess_health))
}

#[utoipa::path(
    get,
    path = "/coach/plants/{plant_id}/memories",
    params(("plant_id" = Uuid, Path, description = "Plant ID")),
    responses(
        (status = 200, description = "Plant memories", body = PlantMemoriesResponse),
        (status = 401, description = "Unauthorized"),
    ),
    tag = "coach"
)]
async fn list_memories(
    State(app_state): State<AppState>,
    AuthenticatedUser(user): AuthenticatedUser,
    Path(plant_id): Path<Uuid>,
) -> Result<Json<PlantMemoriesResponse>, AppError> {
    let response = db::list_memories_for_plant(&app_state.pool, &plant_id, &user.id).await?;
    Ok(Json(response))
}

#[utoipa::path(
    post,
    path = "/coach/plants/{plant_id}/memories",
    params(("plant_id" = Uuid, Path, description = "Plant ID")),
    request_body = CreateMemoryRequest,
    responses(
        (status = 201, description = "Memory created", body = PlantMemory),
        (status = 401, description = "Unauthorized"),
    ),
    tag = "coach"
)]
async fn create_memory(
    State(app_state): State<AppState>,
    AuthenticatedUser(user): AuthenticatedUser,
    Path(plant_id): Path<Uuid>,
    Json(payload): Json<CreateMemoryRequest>,
) -> Result<(StatusCode, Json<PlantMemory>), AppError> {
    let memory = db::create_memory(
        &app_state.pool,
        &plant_id,
        &user.id,
        &payload.fact_type,
        &payload.content,
        1.0, // User-created facts have full confidence
        MemorySource::User,
        None,
    )
    .await?;

    Ok((StatusCode::CREATED, Json(memory)))
}

#[utoipa::path(
    put,
    path = "/coach/plants/{plant_id}/memories/{memory_id}",
    params(
        ("plant_id" = Uuid, Path, description = "Plant ID"),
        ("memory_id" = Uuid, Path, description = "Memory ID"),
    ),
    request_body = UpdateMemoryRequest,
    responses(
        (status = 200, description = "Memory updated", body = PlantMemory),
        (status = 401, description = "Unauthorized"),
        (status = 404, description = "Not found"),
    ),
    tag = "coach"
)]
async fn update_memory(
    State(app_state): State<AppState>,
    AuthenticatedUser(user): AuthenticatedUser,
    Path((_plant_id, memory_id)): Path<(Uuid, Uuid)>,
    Json(payload): Json<UpdateMemoryRequest>,
) -> Result<Json<PlantMemory>, AppError> {
    let memory = db::update_memory(
        &app_state.pool,
        &memory_id,
        &user.id,
        payload.content.as_deref(),
        payload.fact_type.as_ref(),
    )
    .await?;

    Ok(Json(memory))
}

#[utoipa::path(
    delete,
    path = "/coach/plants/{plant_id}/memories/{memory_id}",
    params(
        ("plant_id" = Uuid, Path, description = "Plant ID"),
        ("memory_id" = Uuid, Path, description = "Memory ID"),
    ),
    responses(
        (status = 204, description = "Memory deleted"),
        (status = 401, description = "Unauthorized"),
        (status = 404, description = "Not found"),
    ),
    tag = "coach"
)]
async fn delete_memory(
    State(app_state): State<AppState>,
    AuthenticatedUser(user): AuthenticatedUser,
    Path((_plant_id, memory_id)): Path<(Uuid, Uuid)>,
) -> Result<StatusCode, AppError> {
    db::delete_memory(&app_state.pool, &memory_id, &user.id).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(
    get,
    path = "/coach/plants/{plant_id}/health",
    params(("plant_id" = Uuid, Path, description = "Plant ID")),
    responses(
        (status = 200, description = "Plant health score as hearts", body = HealthHearts),
        (status = 401, description = "Unauthorized"),
    ),
    tag = "coach"
)]
async fn get_health(
    State(app_state): State<AppState>,
    AuthenticatedUser(user): AuthenticatedUser,
    Path(plant_id): Path<Uuid>,
) -> Result<Json<HealthHearts>, AppError> {
    Ok(Json(
        get_health_snapshot(&app_state.pool, &plant_id, &user.id).await?,
    ))
}

/// Get the same documented health snapshot shown in the UI so other features,
/// such as the coach, can explain and act on the score consistently.
pub(crate) async fn get_health_snapshot(
    pool: &crate::database::DatabasePool,
    plant_id: &Uuid,
    user_id: &str,
) -> Result<HealthHearts, AppError> {
    match db::get_latest_health_score(pool, plant_id, user_id).await? {
        Some(score) => Ok(score.to_hearts()),
        None => Ok(compute_basic_health(pool, plant_id, user_id).await),
    }
}

/// Compute a basic health score from care task adherence (no stored score yet)
async fn compute_basic_health(
    pool: &crate::database::DatabasePool,
    plant_id: &Uuid,
    user_id: &str,
) -> HealthHearts {
    let tasks =
        crate::database::care_tasks::list_care_tasks_for_plant(pool, plant_id, user_id, false)
            .await
            .ok();

    let (score, reasoning) = match tasks {
        Some(resp) if !resp.tasks.is_empty() => {
            let total = resp.tasks.len() as f64;
            let overdue_tasks = resp
                .tasks
                .iter()
                .filter(|t| t.is_due)
                .map(|t| t.task.name.as_str())
                .collect::<Vec<_>>();
            let overdue = overdue_tasks.len() as f64;
            // Simple: 1.0 if nothing overdue, decreases with overdue ratio
            let score = (1.0 - (overdue / total) * 0.6).max(0.2);
            let overdue_detail = if overdue_tasks.is_empty() {
                "none".to_string()
            } else {
                overdue_tasks.join(", ")
            };
            (
                score,
                format!(
                    "Provisional health based on documented care adherence: {} of {} care tasks overdue ({}). A photo assessment is needed to document the plant's visible condition.",
                    overdue as usize, total as usize, overdue_detail
                ),
            )
        }
        _ => (
            0.8,
            "Provisional 4/5 baseline because no photo health assessment or care tasks are documented yet. Add a current photo and care schedule for an evidence-based score.".to_string(),
        ),
    };

    let hearts = (score * 5.0 * 2.0).round() / 2.0;
    HealthHearts {
        hearts,
        score,
        scored_at: None,
        reasoning,
    }
}

// ─── Health Assessment (AI Vision) ──────────────────────────────────────────

const HEALTH_ASSESSMENT_PROMPT: &str = r#"You are an expert plant health assessor. Analyze this photo of a plant and evaluate its overall health condition.

EVALUATION CRITERIA:
- Leaf color: vibrant green = healthy, yellowing/browning/pale = issues
- Leaf condition: firm and turgid = healthy, wilting/drooping/curling = stress
- Spots/marks: none = healthy, fungal spots/pest damage/burns = issues
- Growth: compact and proportional = healthy, leggy/sparse = light stress
- Soil visible: moist appropriate = good, bone dry or waterlogged = concern
- Overall vigor: new growth visible = thriving, stagnant or declining = concern

SCORING GUIDE:
- 5: Excellent — plant is thriving, vibrant color, active growth, no issues
- 4: Good — healthy overall with very minor cosmetic issues (one yellow leaf, slight dust)
- 3: Fair — noticeable issues that need attention (several yellowing leaves, slight wilting, minor pest signs)
- 2: Poor — significant problems (widespread wilting, heavy pest infestation, major leaf loss)
- 1: Critical — plant is in serious decline (severe rot, mostly dead leaves, needs immediate intervention)

For every score below 5, provide practical improvement nudges. Each nudge must explain why the documented visual evidence supports the action and why the action should help. Do not guess beyond visible evidence.

Respond with ONLY a JSON object, no other text."#;

/// AI response schema for health assessment
fn health_assessment_schema() -> serde_json::Value {
    serde_json::json!({
        "type": "object",
        "properties": {
            "score": {
                "type": "integer",
                "minimum": 1,
                "maximum": 5,
                "description": "Health score from 1 (critical) to 5 (excellent)"
            },
            "reasoning": {
                "type": "string",
                "description": "Brief explanation (1-2 sentences) of what you observe that determines this score"
            },
            "observations": {
                "type": "array",
                "items": { "type": "string" },
                "description": "List of specific observations (e.g. 'yellowing lower leaves', 'new growth tips visible')"
            },
            "nudges": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "action": { "type": "string" },
                        "why": { "type": "string" }
                    },
                    "required": ["action", "why"]
                },
                "description": "Practical improvement actions with evidence-based explanations; required for scores below 5"
            }
        },
        "required": ["score", "reasoning", "observations", "nudges"]
    })
}

#[derive(Debug, Clone, Deserialize)]
struct AiHealthNudge {
    action: String,
    why: String,
}

/// AI response from health assessment
#[derive(Debug, Deserialize)]
struct AiHealthAssessment {
    score: u8,
    reasoning: String,
    observations: Vec<String>,
    nudges: Vec<AiHealthNudge>,
}

#[derive(Debug)]
struct CareAdherenceAssessment {
    score: f64,
    reasoning: String,
}

#[utoipa::path(
    post,
    path = "/coach/plants/{plant_id}/assess-health",
    params(("plant_id" = Uuid, Path, description = "Plant ID")),
    responses(
        (status = 200, description = "Health assessment complete", body = HealthHearts),
        (status = 404, description = "No photos available for this plant"),
        (status = 401, description = "Unauthorized"),
        (status = 503, description = "AI service unavailable"),
    ),
    tag = "coach"
)]
async fn assess_health(
    State(app_state): State<AppState>,
    AuthenticatedUser(user): AuthenticatedUser,
    Path(plant_id): Path<Uuid>,
) -> Result<Json<HealthHearts>, AppError> {
    // Get plant info for context
    let plant = crate::database::plants::get_plant_by_id(&app_state.pool, plant_id).await?;

    // Verify ownership
    if plant.user_id != user.id {
        return Err(AppError::NotFound {
            resource: format!("Plant with id {plant_id}"),
        });
    }

    // Get latest photo data
    let photos_resp = db_photos::get_photos_for_plant_paginated(
        &app_state.pool,
        &plant_id,
        &user.id,
        Some(1),
        None,
        Some(true),
    )
    .await?;

    let latest_photo = photos_resp.photos.first().ok_or(AppError::NotFound {
        resource: "No photos available for health assessment".to_string(),
    })?;

    // Get raw photo data and encode as base64 data URL
    let (photo_data, content_type) =
        db_photos::get_photo_data(&app_state.pool, &plant_id, &latest_photo.id, &user.id).await?;
    let base64_data = BASE64.encode(&photo_data);
    let data_url = format!("data:{};base64,{}", content_type, base64_data);

    // Resolve LLM coach (per-user settings take priority)
    let coach = user.resolve_coach(app_state.coach.as_ref())?;

    // Build messages for the vision model
    let system_message = ChatMessage {
        role: "system".to_string(),
        content: vec![ContentPart::Text {
            text: HEALTH_ASSESSMENT_PROMPT.to_string(),
        }],
    };

    let user_content = vec![
        ContentPart::ImageUrl {
            image_url: ImageUrlContent { url: data_url },
        },
        ContentPart::Text {
            text: format!(
                "Assess the health of this plant. It is a {} ({}).",
                plant.name, plant.genus
            ),
        },
    ];

    let user_message = ChatMessage {
        role: "user".to_string(),
        content: user_content,
    };

    info!(
        "Health assessment request for plant {} ({}) by user {}",
        plant.name, plant_id, user.id
    );

    // Call AI with structured response schema
    let raw_response = coach
        .chat_raw(
            vec![system_message, user_message],
            Some(health_assessment_schema()),
        )
        .await
        .map_err(|e| {
            error!("Health assessment AI call failed: {}", e);
            AppError::External {
                message: format!("AI health assessment failed: {e}"),
            }
        })?;

    // Parse AI response
    let assessment: AiHealthAssessment = serde_json::from_str(&raw_response).map_err(|e| {
        warn!(
            "Failed to parse health assessment response: {}. Raw: {}",
            e,
            &raw_response[..raw_response.len().min(500)]
        );
        AppError::External {
            message: "AI returned an invalid health assessment format".to_string(),
        }
    })?;

    // Clamp score to 1-5 range
    let clamped_score = assessment.score.clamp(1, 5);
    // Convert 1-5 integer to 0.0-1.0 float for storage
    let normalized_score = (clamped_score as f64 - 1.0) / 4.0;

    // Also compute care adherence for a blended score
    let care = compute_care_adherence(&app_state.pool, &plant_id, &user.id).await;

    // Blend: 70% AI vision, 30% care adherence
    let blended_score = normalized_score * 0.7 + care.score * 0.3;
    let documented_reasoning =
        build_documented_health_reasoning(&assessment, care.score, &care.reasoning, blended_score);

    // Store the score
    let stored = db::store_health_score(
        &app_state.pool,
        &plant_id,
        &user.id,
        blended_score,
        Some(care.score),
        None,
        Some(normalized_score),
        Some(&documented_reasoning),
    )
    .await?;

    let hearts = stored.to_hearts();
    if hearts.hearts < 5.0 {
        let nudges = health_nudges_with_care_context(&assessment.nudges, &care);
        if let Err(error) = store_health_nudge_message(
            &app_state.pool,
            &plant_id,
            &user.id,
            &plant.name,
            &hearts,
            &nudges,
        )
        .await
        {
            warn!("Failed to store automatic health nudges: {}", error);
        }
    }

    info!(
        "Health assessment stored for plant {}: score={:.2} (AI={}, care={:.2}, blended={:.2})",
        plant_id, stored.score, clamped_score, care.score, blended_score
    );

    Ok(Json(hearts))
}

/// Compute care adherence score (0.0-1.0) from care task status
async fn compute_care_adherence(
    pool: &crate::database::DatabasePool,
    plant_id: &Uuid,
    user_id: &str,
) -> CareAdherenceAssessment {
    let tasks =
        crate::database::care_tasks::list_care_tasks_for_plant(pool, plant_id, user_id, false)
            .await
            .ok();

    match tasks {
        Some(resp) if !resp.tasks.is_empty() => {
            let total = resp.tasks.len() as f64;
            let overdue_tasks = resp
                .tasks
                .iter()
                .filter(|t| t.is_due)
                .map(|t| t.task.name.as_str())
                .collect::<Vec<_>>();
            let overdue = overdue_tasks.len() as f64;
            CareAdherenceAssessment {
                score: (1.0 - (overdue / total)).max(0.0),
                reasoning: if overdue_tasks.is_empty() {
                    format!("0 of {} documented care tasks are overdue", total as usize)
                } else {
                    format!(
                        "{} of {} documented care tasks are overdue: {}",
                        overdue as usize,
                        total as usize,
                        overdue_tasks.join(", ")
                    )
                },
            }
        }
        _ => CareAdherenceAssessment {
            score: 1.0,
            reasoning: "no care tasks are documented, so care adherence is provisionally treated as complete".to_string(),
        },
    }
}

fn build_documented_health_reasoning(
    assessment: &AiHealthAssessment,
    care_score: f64,
    care_reasoning: &str,
    blended_score: f64,
) -> String {
    let observations = if assessment.observations.is_empty() {
        "no separate visual observations documented".to_string()
    } else {
        assessment.observations.join("; ")
    };

    format!(
        "Documented health basis: visual assessment {}/5, weighted 70% ({}) with observations: {}. Care adherence {:.0}%, weighted 30% ({}). Combined health: {:.1}/5.",
        assessment.score.clamp(1, 5),
        assessment.reasoning,
        observations,
        care_score * 100.0,
        care_reasoning,
        blended_score * 5.0
    )
}

fn health_nudges_with_care_context(
    visual_nudges: &[AiHealthNudge],
    care: &CareAdherenceAssessment,
) -> Vec<AiHealthNudge> {
    let mut nudges = visual_nudges.to_vec();
    if care.score < 1.0 {
        nudges.push(AiHealthNudge {
            action: "Complete the overdue care tasks, checking the plant before each action."
                .to_string(),
            why: format!(
                "{}; restoring documented care adherence removes that source of lost hearts.",
                care.reasoning
            ),
        });
    }
    nudges
}

async fn store_health_nudge_message(
    pool: &crate::database::DatabasePool,
    plant_id: &Uuid,
    user_id: &str,
    plant_name: &str,
    health: &HealthHearts,
    nudges: &[AiHealthNudge],
) -> anyhow::Result<()> {
    let conversation =
        crate::database::coach::get_or_create_conversation(pool, &plant_id.to_string(), user_id)
            .await?;
    let nudge_text = if nudges.is_empty() {
        "Nudge: Gather more current evidence before changing care. Why: the documented score is below full, but it does not support a specific corrective action yet.".to_string()
    } else {
        nudges
            .iter()
            .map(|nudge| format!("Nudge: {} Why: {}", nudge.action, nudge.why))
            .collect::<Vec<_>>()
            .join("\n")
    };
    let content = format!(
        "{} is at {:.1}/5 hearts.\nWhy: {}\n{}",
        plant_name, health.hearts, health.reasoning, nudge_text
    );
    let already_latest = crate::database::coach::get_messages(pool, &conversation.id)
        .await?
        .last()
        .is_some_and(|message| message.role == "assistant" && message.content == content);
    if already_latest {
        return Ok(());
    }

    crate::database::coach::insert_message(
        pool,
        &conversation.id,
        "assistant",
        &content,
        None,
        None,
    )
    .await?;
    Ok(())
}

// ─── Background Health Assessment (for photo upload hook) ────────────────────

/// Trigger a health assessment in the background after a photo upload.
/// This is fire-and-forget — failures are logged but don't affect the caller.
pub fn trigger_background_assessment(
    app_state: AppState,
    plant_id: Uuid,
    user_id: String,
    coach: std::sync::Arc<dyn crate::llm::PlantCoach>,
) {
    tokio::spawn(async move {
        match run_health_assessment(&app_state, &plant_id, &user_id, coach.as_ref()).await {
            Ok(result) => {
                // Send push notification if health is concerning (score <= 2 out of 5)
                if result.raw_ai_score <= 2 {
                    send_health_alert_push(&app_state, &user_id, &result).await;
                }
            }
            Err(e) => {
                warn!(
                    "Background health assessment failed for plant {}: {}",
                    plant_id, e
                );
            }
        }
    });
}

/// Run a health assessment for a single plant. Used by both the background
/// photo-upload trigger and the daily scheduled health check.
pub async fn run_health_assessment(
    app_state: &AppState,
    plant_id: &Uuid,
    user_id: &str,
    coach: &dyn crate::llm::PlantCoach,
) -> Result<HealthAssessmentResult, AppError> {
    // Get plant info
    let plant = crate::database::plants::get_plant_by_id(&app_state.pool, *plant_id).await?;

    // Get latest photo
    let photos_resp = db_photos::get_photos_for_plant_paginated(
        &app_state.pool,
        plant_id,
        user_id,
        Some(1),
        None,
        Some(true),
    )
    .await?;

    let latest_photo = photos_resp.photos.first().ok_or(AppError::NotFound {
        resource: "No photos".to_string(),
    })?;

    let (photo_data, content_type) =
        db_photos::get_photo_data(&app_state.pool, plant_id, &latest_photo.id, user_id).await?;
    let base64_data = BASE64.encode(&photo_data);
    let data_url = format!("data:{};base64,{}", content_type, base64_data);

    // Build messages
    let system_message = ChatMessage {
        role: "system".to_string(),
        content: vec![ContentPart::Text {
            text: HEALTH_ASSESSMENT_PROMPT.to_string(),
        }],
    };

    let user_message = ChatMessage {
        role: "user".to_string(),
        content: vec![
            ContentPart::ImageUrl {
                image_url: ImageUrlContent { url: data_url },
            },
            ContentPart::Text {
                text: format!(
                    "Assess the health of this plant. It is a {} ({}).",
                    plant.name, plant.genus
                ),
            },
        ],
    };

    let raw_response = coach
        .chat_raw(
            vec![system_message, user_message],
            Some(health_assessment_schema()),
        )
        .await
        .map_err(|e| AppError::External {
            message: format!("AI call failed: {e}"),
        })?;

    let assessment: AiHealthAssessment =
        serde_json::from_str(&raw_response).map_err(|e| AppError::External {
            message: format!("Parse failed: {e}"),
        })?;

    let clamped_score = assessment.score.clamp(1, 5);
    let normalized_score = (clamped_score as f64 - 1.0) / 4.0;
    let care = compute_care_adherence(&app_state.pool, plant_id, user_id).await;
    let blended_score = normalized_score * 0.7 + care.score * 0.3;
    let documented_reasoning =
        build_documented_health_reasoning(&assessment, care.score, &care.reasoning, blended_score);

    let stored = db::store_health_score(
        &app_state.pool,
        plant_id,
        user_id,
        blended_score,
        Some(care.score),
        None,
        Some(normalized_score),
        Some(&documented_reasoning),
    )
    .await?;
    let hearts = stored.to_hearts();
    if hearts.hearts < 5.0 {
        let nudges = health_nudges_with_care_context(&assessment.nudges, &care);
        if let Err(error) = store_health_nudge_message(
            &app_state.pool,
            plant_id,
            user_id,
            &plant.name,
            &hearts,
            &nudges,
        )
        .await
        {
            warn!("Failed to store automatic health nudges: {}", error);
        }
    }

    info!(
        "Background health assessment complete for plant {}: score={}",
        plant_id, clamped_score
    );

    Ok(HealthAssessmentResult {
        blended_score,
        raw_ai_score: clamped_score as u8,
        reasoning: documented_reasoning,
        plant_name: plant.name,
    })
}

// ─── Push Notification Helpers ──────────────────────────────────────────────

/// Send a push notification alerting the user about a low health score.
async fn send_health_alert_push(
    app_state: &AppState,
    user_id: &str,
    result: &HealthAssessmentResult,
) {
    use crate::utils::push::{send_push_if_allowed, PushCategory, PushPayload};

    let hearts = result.raw_ai_score;
    let title = format!("{} needs attention", result.plant_name);
    let body = if hearts <= 1 {
        format!(
            "Health critical ({}/5): {}",
            hearts,
            truncate_reasoning(&result.reasoning, 100)
        )
    } else {
        format!(
            "Health declining ({}/5): {}",
            hearts,
            truncate_reasoning(&result.reasoning, 100)
        )
    };

    let payload = PushPayload {
        title,
        body,
        url: Some("/plants".to_string()),
        icon: None,
        tag: Some(format!(
            "health-alert-{}",
            result.plant_name.to_lowercase().replace(' ', "-")
        )),
    };

    let sent = send_push_if_allowed(
        &app_state.pool,
        user_id,
        PushCategory::HealthAlert,
        &payload,
    )
    .await;
    if sent > 0 {
        info!(
            "Sent {} health alert push notification(s) for {}",
            sent, result.plant_name
        );
    }
}

/// Truncate a string to max_len chars, adding "..." if truncated.
fn truncate_reasoning(s: &str, max_len: usize) -> &str {
    if s.len() <= max_len {
        s
    } else {
        // Find a safe char boundary
        let mut end = max_len;
        while end > 0 && !s.is_char_boundary(end) {
            end -= 1;
        }
        &s[..end]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn truncate_reasoning_short_string_unchanged() {
        assert_eq!(truncate_reasoning("hello", 10), "hello");
    }

    #[test]
    fn truncate_reasoning_exact_length_unchanged() {
        assert_eq!(truncate_reasoning("hello", 5), "hello");
    }

    #[test]
    fn truncate_reasoning_long_string_truncated() {
        let result = truncate_reasoning("hello world this is long", 11);
        assert_eq!(result, "hello world");
    }

    #[test]
    fn truncate_reasoning_handles_multibyte_chars() {
        // "café" is 5 bytes in UTF-8 (é = 2 bytes)
        let s = "café latte";
        let result = truncate_reasoning(s, 5);
        // Should not split in the middle of 'é', so truncates to "caf" (4 bytes) or "café" (5 bytes)
        assert!(result.len() <= 5);
        assert!(result.is_char_boundary(result.len()));
    }

    #[test]
    fn truncate_reasoning_empty_string() {
        assert_eq!(truncate_reasoning("", 10), "");
    }

    #[test]
    fn health_assessment_result_struct_fields() {
        let result = HealthAssessmentResult {
            blended_score: 0.75,
            raw_ai_score: 4,
            reasoning: "Looks healthy".to_string(),
            plant_name: "Fern".to_string(),
        };
        assert_eq!(result.raw_ai_score, 4);
        assert_eq!(result.plant_name, "Fern");
        assert!(result.blended_score > 0.0 && result.blended_score <= 1.0);
    }

    #[test]
    fn documented_health_reasoning_includes_evidence_and_weighting() {
        let assessment = AiHealthAssessment {
            score: 3,
            reasoning: "Several lower leaves are yellowing.".to_string(),
            observations: vec![
                "yellow lower leaves".to_string(),
                "firm new growth".to_string(),
            ],
            nudges: vec![AiHealthNudge {
                action: "Check soil moisture before watering.".to_string(),
                why: "Yellowing can be associated with excess moisture.".to_string(),
            }],
        };

        let reasoning = build_documented_health_reasoning(
            &assessment,
            0.5,
            "1 of 2 documented care tasks are overdue: Water",
            0.475,
        );

        assert!(reasoning.contains("visual assessment 3/5, weighted 70%"));
        assert!(reasoning.contains("yellow lower leaves; firm new growth"));
        assert!(reasoning.contains("Care adherence 50%, weighted 30%"));
        assert!(reasoning.contains("Combined health: 2.4/5"));
    }

    #[test]
    fn overdue_care_adds_an_explained_nudge() {
        let care = CareAdherenceAssessment {
            score: 0.5,
            reasoning: "1 of 2 documented care tasks are overdue: Water".to_string(),
        };

        let nudges = health_nudges_with_care_context(&[], &care);

        assert_eq!(nudges.len(), 1);
        assert!(nudges[0].action.contains("overdue care tasks"));
        assert!(nudges[0].why.contains("source of lost hearts"));
    }
}
