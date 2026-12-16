use reqwest::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE};
use serde_json::Value;
use std::time::Duration;

/// Send AniList GraphQL requests from the native process so packaged WebView
/// origins do not depend on AniList's browser CORS policy.
#[tauri::command]
pub async fn anilist_graphql(
    query: String,
    variables: Value,
    token: Option<String>,
) -> Result<Value, String> {
    if query.trim().is_empty() || query.len() > 100_000 {
        return Err("Invalid AniList GraphQL query".to_string());
    }

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|error| format!("Could not initialize AniList client: {error}"))?;

    let mut request = client
        .post("https://graphql.anilist.co")
        .header(CONTENT_TYPE, "application/json")
        .header(ACCEPT, "application/json")
        .json(&serde_json::json!({ "query": query, "variables": variables }));

    if let Some(value) = token.as_deref().filter(|value| !value.trim().is_empty()) {
        request = request.header(AUTHORIZATION, format!("Bearer {}", value.trim()));
    }

    let response = request
        .send()
        .await
        .map_err(|error| format!("AniList request failed: {error}"))?;
    let status = response.status();
    let body = response
        .json::<Value>()
        .await
        .map_err(|error| format!("Could not read AniList response: {error}"))?;

    if !status.is_success() {
        return Err(format!("AniList responded {status}: {body}"));
    }
    Ok(body)
}

/// Fetch anime details from the fixed KitaWatch metadata API using native HTTP.
#[tauri::command]
pub async fn kitawatch_anime_info(id: u64) -> Result<Value, String> {
    if id == 0 {
        return Err("Invalid AniList ID".to_string());
    }

    let url = format!("https://api.kitawatch.free.nf/anime/info/{id}");
    let response = reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|error| format!("Could not initialize KitaWatch API client: {error}"))?
        .get(url)
        .header(ACCEPT, "application/json")
        .send()
        .await
        .map_err(|error| format!("KitaWatch metadata request failed: {error}"))?;

    let status = response.status();
    let body = response
        .json::<Value>()
        .await
        .map_err(|error| format!("Could not read KitaWatch metadata response: {error}"))?;
    if !status.is_success() {
        return Err(format!("KitaWatch API responded {status}: {body}"));
    }
    Ok(body)
}
