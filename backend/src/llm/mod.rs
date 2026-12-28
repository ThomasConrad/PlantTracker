pub mod anthropic;
pub mod mock;
pub mod ollama;
pub mod openai;

use anyhow::Result;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatMessage {
    pub role: String, // "system", "user", "assistant"
    pub content: Vec<ContentPart>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum ContentPart {
    #[serde(rename = "text")]
    Text { text: String },
    #[serde(rename = "image_url")]
    ImageUrl { image_url: ImageUrlContent },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImageUrlContent {
    pub url: String, // base64 data URL or https URL
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolDefinition {
    pub name: String,
    pub description: String,
    pub parameters: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolCall {
    pub id: String,
    pub name: String,
    pub arguments: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolExecutionResult {
    pub output: String,
    #[serde(default)]
    pub image_url: Option<String>,
}

#[async_trait::async_trait]
pub trait ToolExecutor: Send + Sync {
    async fn execute_tool(&self, call: ToolCall) -> Result<ToolExecutionResult>;
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CoachResponse {
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub suggestions: Vec<CoachSuggestionOutput>,
    /// Interactive input widgets to show the user
    #[serde(default)]
    pub input_requests: Vec<InputRequestOutput>,
    /// Facts extracted from the conversation to store as plant memories
    #[serde(default)]
    pub extracted_facts: Vec<ExtractedFactOutput>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CoachSuggestionOutput {
    #[serde(default)]
    pub suggestion_type: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub payload: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InputRequestOutput {
    /// Template type: toggle, slider, select, multi_select, photo, text
    pub template: String,
    /// Template-specific parameters (label, key, options, min/max, etc.)
    pub params: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExtractedFactOutput {
    /// One of: location, light, soil, pot, watering_preference, temperature, humidity,
    /// growth_habit, symptom_pattern, pest_history, fertilizer_preference, propagation,
    /// acquisition, species_note, general
    pub fact_type: String,
    pub content: String,
    /// 0.0–1.0
    #[serde(default = "default_confidence")]
    pub confidence: f64,
}

fn default_confidence() -> f64 {
    0.7
}

#[async_trait::async_trait]
pub trait PlantCoach: Send + Sync {
    async fn chat(&self, messages: Vec<ChatMessage>) -> Result<CoachResponse>;

    /// Chat with a custom JSON schema for structured output.
    /// Returns the raw text content (caller is responsible for parsing).
    async fn chat_raw(
        &self,
        messages: Vec<ChatMessage>,
        _response_schema: Option<serde_json::Value>,
    ) -> Result<String> {
        // Default: use regular chat and return the text field
        let response = self.chat(messages).await?;
        Ok(response.text)
    }

    /// Stream tokens through the sender, then return the final parsed response.
    /// Default implementation falls back to non-streaming chat.
    async fn stream_chat(
        &self,
        messages: Vec<ChatMessage>,
        tx: tokio::sync::mpsc::Sender<String>,
    ) -> Result<CoachResponse> {
        let response = self.chat(messages).await?;
        // Send the text as a single chunk
        let _ = tx.send(response.text.clone()).await;
        Ok(response)
    }

    async fn chat_with_tools(
        &self,
        messages: Vec<ChatMessage>,
        _tools: Vec<ToolDefinition>,
        _executor: &(dyn ToolExecutor + Send + Sync),
    ) -> Result<CoachResponse> {
        self.chat(messages).await
    }

    async fn stream_chat_with_tools(
        &self,
        messages: Vec<ChatMessage>,
        _tools: Vec<ToolDefinition>,
        _executor: &(dyn ToolExecutor + Send + Sync),
        tx: tokio::sync::mpsc::Sender<String>,
    ) -> Result<CoachResponse> {
        self.stream_chat(messages, tx).await
    }
}

/// Factory: create the coach from environment config
pub fn create_coach() -> Result<Box<dyn PlantCoach>> {
    let provider = std::env::var("PLANT_COACH_PROVIDER").unwrap_or_else(|_| "openai".to_string());
    match provider.as_str() {
        "anthropic" => Ok(Box::new(anthropic::AnthropicCoach::new()?)),
        "ollama" => Ok(Box::new(ollama::OllamaCoach::new()?)),
        "mock" => Ok(Box::new(mock::MockCoach)),
        _ => Ok(Box::new(openai::OpenAICoach::new()?)),
    }
}

/// Create a coach from per-user LLM settings (OpenAI-compatible endpoint).
/// Falls back to the global coach if user has no settings configured.
pub fn create_coach_for_user(
    base_url: Option<&str>,
    api_key: Option<&str>,
    model: Option<&str>,
) -> Option<Result<Box<dyn PlantCoach>>> {
    // Need at least a base_url to create a user-specific coach
    let base_url = base_url?;
    if base_url.is_empty() {
        return None;
    }
    Some(
        openai::OpenAICoach::new_with_config(
            base_url.to_string(),
            api_key.unwrap_or("").to_string(),
            model.unwrap_or("gpt-4o").to_string(),
        )
        .map(|c| Box::new(c) as Box<dyn PlantCoach>),
    )
}

/// Resolve the best available coach for a user: per-user settings take priority,
/// then falls back to the app-level global coach. Returns an Arc for cheap cloning
/// into spawned tasks.
///
/// Use this instead of manually matching `create_coach_for_user` + `app_state.coach`
/// in every handler.
pub fn resolve_coach_for_request(
    user_base_url: Option<&str>,
    user_api_key: Option<&str>,
    user_model: Option<&str>,
    global_coach: Option<&std::sync::Arc<dyn PlantCoach>>,
) -> std::result::Result<std::sync::Arc<dyn PlantCoach>, String> {
    // Try per-user coach first
    if let Some(result) = create_coach_for_user(user_base_url, user_api_key, user_model) {
        match result {
            Ok(boxed) => return Ok(std::sync::Arc::from(boxed)),
            Err(e) => {
                return Err(format!("Failed to initialize your LLM settings: {e}"));
            }
        }
    }

    // Fall back to global coach
    match global_coach {
        Some(arc) => Ok(arc.clone()),
        None => Err("No AI service configured. Set up your LLM provider in Settings.".to_string()),
    }
}

// ─── Shared prompt & schema ─────────────────────────────────────────────────

/// The base system prompt instructing the LLM how to behave and what JSON to return.
/// Plant-specific context is appended by `build_plant_context()` before sending.
pub const COACH_SYSTEM_PROMPT: &str = r#"You are a plant care coach inside a mobile app. Help users keep their plants healthy.

STYLE:
- Short, direct, plain text. 1-4 sentences unless diagnosing.
- No markdown (no **, *, #, bullet lists). Line breaks sparingly.
- When diagnosing from photos: describe visible evidence thoroughly — your text is the permanent record since images aren't re-sent later.

TOOLS — use proactively:
- get_care_schedule: ALWAYS call before suggesting schedule changes or new tasks.
- get_recent_care_history: Call before diagnosing watering/fertilizing problems.
- list_saved_photos: Call to see what photos exist before asking for new ones.
- inspect_saved_photo: Fetch a saved photo for visual analysis when needed.

RESPONSE FORMAT — always a single JSON object:
{
  "text": "Your response (plain text)",
  "suggestions": [],
  "input_requests": [],
  "extracted_facts": []
}

INPUT REQUESTS — your primary diagnostic tool. When unsure, ALWAYS gather data via interactive widgets rather than guessing or writing long conditional answers.

Templates:
1. "toggle" — yes/no: { "template": "toggle", "params": { "label": "...", "key": "..." } }
2. "slider" — numeric scale: { "template": "slider", "params": { "label": "...", "key": "...", "min": N, "max": N, "step": N, "min_label": "...", "max_label": "..." } }
3. "select" — pick one: { "template": "select", "params": { "label": "...", "key": "...", "options": [{"value": "...", "label": "..."}] } }
4. "multi_select" — pick multiple: same as select but allows multiple
5. "photo" — request a photo: { "template": "photo", "params": { "label": "...", "key": "..." } }
6. "text" — short description: { "template": "text", "params": { "label": "...", "key": "...", "placeholder": "..." } }

Input request guidelines:
- Prefer structured inputs (toggle, slider, select) over open-ended questions.
- For leaf damage: use a slider (0-100% affected).
- For watering: toggle "Is top 2-3cm of soil dry?" + slider for moisture.
- For pests: multi_select with options like sticky residue, webbing, tiny insects, cottony clumps, brown bumps.
- For light: select with window direction + distance.
- Only request photos when visual evidence is genuinely needed and no recent saved photo covers it.
- Combine a brief text response with input_requests: tell the user what you're thinking, then ask.

SUGGESTIONS — only for persistent future changes, never one-off tasks:
1. "schedule_change": { "careTaskName": "<exact name>", "intervalDays": N }
2. "new_task": { "name": "...", "icon": "<emoji>", "intervalDays": N }
3. "species_correction": { "genus": "...", "species": "..." }
4. "update_attribute": { "key": "...", "label": "...", "value": "...", "icon": "<emoji>", "category": "..." }

Rules: only suggest after gathering enough evidence. Call get_care_schedule first. Don't create tasks for one-time checks.

EXTRACTED FACTS — capture what the user reveals or you observe:
{ "fact_type": "<type>", "content": "concise fact", "confidence": 0.0-1.0 }
Types: location, light, soil, pot, watering_preference, temperature, humidity, growth_habit, symptom_pattern, pest_history, fertilizer_preference, propagation, acquisition, species_note, general
Extract from direct statements (0.9+) or photo observations (0.6-0.8). Don't re-extract known facts.

RULES:
- Respond ONLY with the JSON object.
- Consider the genus — succulents and ferns have opposite needs.
- Factor in care history from tools.
- Use careTaskName matching an existing task exactly.
- When HEALTH CONTEXT is below 5/5, proactively include at least one practical nudge in your text to improve it.
- Every health nudge must explain why the documented evidence lowered the score and why the recommended action should help. Do not guess beyond the documented evidence; request input when evidence is insufficient.
"#;

/// Build plant-specific context to append to the system prompt.
/// Includes care history signals so the LLM can gauge user experience level.
pub fn build_plant_context(plant: &crate::models::PlantResponse) -> String {
    let care_tasks_info = if plant.care_tasks.is_empty() {
        "  (none configured — user hasn't set up care tasks yet, may be new)".to_string()
    } else {
        plant
            .care_tasks
            .iter()
            .map(|t| {
                let schedule = t
                    .task
                    .interval_days
                    .map(|d| format!("every {}d", d))
                    .unwrap_or_else(|| "manual".to_string());
                let last = t
                    .task
                    .last_performed
                    .map(|d| d.format("%Y-%m-%d").to_string())
                    .unwrap_or_else(|| "never".to_string());
                let status = if t.is_due {
                    format!(" ⚠️ OVERDUE {}d", t.days_overdue.unwrap_or(0))
                } else if let Some(days) = t.days_overdue {
                    format!(" (due in {}d)", -days)
                } else {
                    String::new()
                };
                format!(
                    "  - {} {} | {} | last: {}{}",
                    t.task.icon.as_deref().unwrap_or("📋"),
                    t.task.name,
                    schedule,
                    last,
                    status,
                )
            })
            .collect::<Vec<_>>()
            .join("\n")
    };

    let metrics_info = if plant.custom_metrics.is_empty() {
        String::new()
    } else {
        let metrics = plant
            .custom_metrics
            .iter()
            .map(|m| format!("  - {} ({})", m.name, m.unit))
            .collect::<Vec<_>>()
            .join("\n");
        format!(
            "\nCustom metrics (user tracks these — indicates experience):\n{}",
            metrics
        )
    };

    // Experience signals for the LLM
    let task_count = plant.care_tasks.len();
    let has_custom_metrics = !plant.custom_metrics.is_empty();
    let experience_hint = if task_count > 3 || has_custom_metrics {
        "\nUser experience: likely intermediate/advanced (multiple tasks, custom metrics). Be concise and technical."
    } else if task_count == 0 {
        "\nUser experience: likely beginner (no tasks configured). Explain concepts, be encouraging."
    } else {
        ""
    };

    format!(
        "\n\nPLANT CONTEXT:\nName: {}\nGenus: {}\nCare tasks:\n{}{}{}",
        plant.name, plant.genus, care_tasks_info, metrics_info, experience_hint
    )
}

/// Format the exact health snapshot shown to the user for coach context.
pub fn build_health_context(health: &crate::models::memory::HealthHearts) -> String {
    let instruction = if health.hearts < 5.0 {
        "Proactively explain the missing hearts and include practical improvement nudges, explaining why each action should help."
    } else {
        "The documented health score is full; do not invent a health problem."
    };

    format!(
        "\n\nHEALTH CONTEXT:\nCurrent hearts: {:.1}/5\nDocumented basis: {}\nCoach instruction: {}\n",
        health.hearts, health.reasoning, instruction
    )
}

/// JSON schema for the coach response structured output.
pub fn coach_response_schema() -> serde_json::Value {
    serde_json::json!({
        "type": "object",
        "properties": {
            "text": { "type": "string" },
            "suggestions": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "suggestion_type": {
                            "type": "string",
                            "enum": ["schedule_change", "new_task", "species_correction", "update_attribute"]
                        },
                        "description": { "type": "string" },
                        "payload": { "type": "object" }
                    },
                    "required": ["suggestion_type", "description", "payload"]
                }
            },
            "input_requests": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "template": {
                            "type": "string",
                            "enum": ["toggle", "slider", "select", "multi_select", "photo", "text"]
                        },
                        "params": { "type": "object" }
                    },
                    "required": ["template", "params"]
                }
            },
            "extracted_facts": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "fact_type": {
                            "type": "string",
                            "enum": [
                                "location", "light", "soil", "pot", "watering_preference",
                                "temperature", "humidity", "growth_habit", "symptom_pattern",
                                "pest_history", "fertilizer_preference", "propagation",
                                "acquisition", "species_note", "general"
                            ]
                        },
                        "content": { "type": "string" },
                        "confidence": { "type": "number", "minimum": 0, "maximum": 1 }
                    },
                    "required": ["fact_type", "content", "confidence"]
                }
            }
        },
        "required": ["text", "suggestions", "input_requests", "extracted_facts"]
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::memory::HealthHearts;

    #[test]
    fn low_health_context_requires_explained_nudges() {
        let context = build_health_context(&HealthHearts {
            hearts: 3.5,
            score: 0.7,
            scored_at: None,
            reasoning: "Two watering tasks are overdue.".to_string(),
        });

        assert!(context.contains("Current hearts: 3.5/5"));
        assert!(context.contains("Two watering tasks are overdue."));
        assert!(context.contains("explain the missing hearts"));
        assert!(context.contains("why each action should help"));
    }

    #[test]
    fn full_health_context_does_not_invent_problems() {
        let context = build_health_context(&HealthHearts {
            hearts: 5.0,
            score: 1.0,
            scored_at: None,
            reasoning: "No visible issues and no overdue care tasks.".to_string(),
        });

        assert!(context.contains("do not invent a health problem"));
    }
}
