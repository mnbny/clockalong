use crate::mcp_bridge::{CachedMcpSnapshot, McpBridgeError, McpBridgeState};
use serde_json::{json, Map, Value};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Runtime};

const CURRENT_PROTOCOL_VERSION: &str = "2025-06-18";
const PREVIOUS_PROTOCOL_VERSION: &str = "2025-03-26";
const SERVER_INSTRUCTIONS: &str = "Clockalong tracks time in Clockify against Linear tickets, GitHub pull requests, and local Quick Timer presets. Call `list_trackable_work` to sync all connected providers and see what can be tracked; pass refresh: false for cached results. Use `refresh` to sync without listing work, including before reading tracking status or recent entries. Use `start_timer` to begin billing against a listed item. It returns a timerId for `stop_timer`. If you no longer have it, call `get_tracking_status` and pass a timer's stopArguments to `stop_timer`, or call `stop_timer` with no arguments to stop the only running timer. Starts automatically use an internal concurrent timer when Clockify is occupied; existing timers are untouched. Optional callerId identifies your worktree or session but does not deduplicate starts. Multiple timers for the same task are allowed. Use `get_tracking_status` to find your timers. Internal timers become completed entries when stopped and never change mode. After an uncertain result, inspect status and Clockify; never compensate by automatically adding time or repeating a start. Use `add_time_entry` to add completed time in minutes for a listed item without changing the running timer. Overlaps are allowed. Use `fix_overlaps` with no arguments to repair completed-entry overlaps in the current calendar month using cached entries. Use `collapse_entries` with no arguments to combine short cached entries using the saved collapse settings. Both actions use the dashboard operations and resync afterward. Collapse allows overlaps; repair them separately if requested. Use `list_telegram_destinations` and `send_telegram_message` for the selected Telegram group only. No other Telegram groups are exposed. A send with unconfirmed delivery must not be automatically retried.";
const STARTUP_ERROR: &str = "Clockalong is still starting up. Try again in a moment.";
const TIMEOUT_ERROR: &str = "Clockalong did not respond in time.";
const CLOCKIFY_ERROR: &str =
    "Clockify is not connected. Connect it in Clockalong before tracking time.";
const PROJECT_ERROR: &str =
    "No Clockify project is selected. Choose a default project in Clockalong settings.";
const TARGET_ERROR: &str =
    "No trackable work item matches that id. Call list_trackable_work first.";

pub enum McpProtocolReply {
    Json(Value),
    Accepted,
}

pub async fn handle_message<R: Runtime>(
    app: &AppHandle<R>,
    state: &McpBridgeState,
    body: &str,
) -> McpProtocolReply {
    let request = match serde_json::from_str::<Value>(body) {
        Ok(request) => request,
        Err(_) => {
            return McpProtocolReply::Json(error_response(Value::Null, -32700, "Parse error"))
        }
    };
    let Some(request_object) = request.as_object() else {
        return McpProtocolReply::Json(error_response(Value::Null, -32600, "Invalid Request"));
    };
    let Some(id) = request_object.get("id").cloned() else {
        return McpProtocolReply::Accepted;
    };
    if !id.is_string() && !id.is_number()
        || request_object.get("jsonrpc").and_then(Value::as_str) != Some("2.0")
        || !request_object.get("method").is_some_and(Value::is_string)
    {
        return McpProtocolReply::Json(error_response(Value::Null, -32600, "Invalid Request"));
    }

    let method = request_object
        .get("method")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let params = request_object
        .get("params")
        .cloned()
        .unwrap_or_else(|| json!({}));

    let result = match method {
        "initialize" => initialize(&params),
        "notifications/initialized" | "ping" => validate_request_params(&params).map(|_| json!({})),
        "tools/list" => validate_list_tools(&params).map(|()| json!({ "tools": tool_catalog() })),
        "tools/call" => call_tool(app, state, &params).await,
        _ => {
            return McpProtocolReply::Json(error_response(id, -32601, "Method not found"));
        }
    };

    McpProtocolReply::Json(match result {
        Ok(result) => success_response(id, result),
        Err(error) => error_response(id, error.code, error.message),
    })
}

#[derive(Debug)]
struct ProtocolError {
    code: i64,
    message: &'static str,
}

fn initialize(params: &Value) -> Result<Value, ProtocolError> {
    let params = validate_request_params(params)?;
    let requested_version = params
        .get("protocolVersion")
        .and_then(Value::as_str)
        .ok_or(invalid_params())?;
    params
        .get("capabilities")
        .and_then(Value::as_object)
        .ok_or(invalid_params())?;
    let client_info = params
        .get("clientInfo")
        .and_then(Value::as_object)
        .ok_or(invalid_params())?;
    required_string(client_info, "name")?;
    required_string(client_info, "version")?;
    if client_info
        .get("title")
        .is_some_and(|title| !title.is_string())
    {
        return Err(invalid_params());
    }
    let protocol_version = match requested_version {
        CURRENT_PROTOCOL_VERSION => CURRENT_PROTOCOL_VERSION,
        PREVIOUS_PROTOCOL_VERSION => PREVIOUS_PROTOCOL_VERSION,
        _ => CURRENT_PROTOCOL_VERSION,
    };

    Ok(json!({
        "protocolVersion": protocol_version,
        "capabilities": { "tools": {} },
        "serverInfo": {
            "name": "clockalong",
            "title": "Clockalong",
            "version": app_version(),
        },
        "instructions": SERVER_INSTRUCTIONS,
    }))
}

async fn call_tool<R: Runtime>(
    app: &AppHandle<R>,
    state: &McpBridgeState,
    params: &Value,
) -> Result<Value, ProtocolError> {
    let (name, arguments) = validate_call_tool(params)?;

    let output = match name {
        "list_trackable_work" => {
            let arguments = validate_list_trackable_work(&arguments)?;
            if arguments.source.as_deref() == Some("quick_timer") {
                list_work_with_refresh(state, arguments, || refresh_tool(app, state)).await
            } else {
                query_list_with_refresh(
                    state,
                    arguments,
                    || refresh_tool(app, state),
                    |snapshot, arguments| async move {
                        if !requires_work_query(&snapshot, arguments.source.as_deref()) {
                            return list_trackable_work(&snapshot, arguments);
                        }
                        state
                            .dispatch_command(
                                app,
                                "list_trackable_work".to_string(),
                                json!({
                                    "capturedAt": snapshot.captured_at,
                                    "source": arguments.source,
                                    "query": arguments.query,
                                    "limit": arguments.limit,
                                }),
                            )
                            .await
                            .map_err(bridge_error_message)
                    },
                )
                .await
            }
        }
        "refresh" => {
            validate_empty_arguments(&arguments)?;
            refresh_tool(app, state).await
        }
        "list_telegram_destinations" | "send_telegram_message" => {
            if name == "list_telegram_destinations" {
                validate_empty_arguments(&arguments)?;
            } else {
                validate_send_telegram_message(&arguments)?;
            }
            match state.snapshot() {
                Ok(_) => state
                    .dispatch_command(app, name.to_string(), arguments)
                    .await
                    .map_err(bridge_error_message),
                Err(error) => Err(bridge_error_message(error)),
            }
        }
        "start_timer" => {
            validate_start_timer(&arguments)?;
            write_tool(app, state, name, arguments).await
        }
        "add_time_entry" => {
            validate_add_time_entry(&arguments)?;
            write_tool(app, state, name, arguments).await
        }
        "stop_timer" => {
            validate_stop_timer(&arguments)?;
            write_tool(app, state, name, arguments).await
        }
        "fix_overlaps" | "collapse_entries" => {
            validate_empty_arguments(&arguments)?;
            write_tool(app, state, name, arguments).await
        }
        "get_tracking_status" => {
            validate_empty_arguments(&arguments)?;
            read_tool(state, tracking_status)
        }
        "list_recent_entries" => {
            let arguments = validate_list_recent_entries(&arguments)?;
            read_tool(state, |snapshot| list_recent_entries(snapshot, arguments))
        }
        "list_clockify_projects" => {
            let query = validate_list_clockify_projects(&arguments)?;
            read_tool(state, |snapshot| list_clockify_projects(snapshot, query))
        }
        _ => return Err(invalid_params()),
    };

    Ok(match output {
        Ok(output) => tool_success(output),
        Err(message) => tool_error(&message),
    })
}

fn read_tool(
    state: &McpBridgeState,
    read: impl FnOnce(&CachedMcpSnapshot) -> Result<Value, String>,
) -> Result<Value, String> {
    let snapshot = state.snapshot().map_err(bridge_error_message)?;
    read(&snapshot)
}

async fn refresh_tool<R: Runtime>(
    app: &AppHandle<R>,
    state: &McpBridgeState,
) -> Result<Value, String> {
    // A published snapshot means the webview command listener is ready.
    state.snapshot().map_err(bridge_error_message)?;
    state
        .dispatch_command(app, "refresh".to_string(), json!({}))
        .await
        .map_err(bridge_error_message)
}

async fn list_work_with_refresh<F, Fut>(
    state: &McpBridgeState,
    arguments: ListTrackableWorkArguments,
    refresh: F,
) -> Result<Value, String>
where
    F: FnOnce() -> Fut,
    Fut: std::future::Future<Output = Result<Value, String>>,
{
    if arguments.refresh {
        refresh().await?;
    }
    read_tool(state, |snapshot| list_trackable_work(snapshot, arguments))
}

async fn query_list_with_refresh<F, Fut, Q, QueryFuture>(
    state: &McpBridgeState,
    arguments: ListTrackableWorkArguments,
    refresh: F,
    query: Q,
) -> Result<Value, String>
where
    F: FnOnce() -> Fut,
    Fut: std::future::Future<Output = Result<Value, String>>,
    Q: FnOnce(CachedMcpSnapshot, ListTrackableWorkArguments) -> QueryFuture,
    QueryFuture: std::future::Future<Output = Result<Value, String>>,
{
    if arguments.refresh {
        refresh().await?;
    }
    let snapshot = state.snapshot().map_err(bridge_error_message)?;
    query(snapshot, arguments).await
}

async fn write_tool<R: Runtime>(
    app: &AppHandle<R>,
    state: &McpBridgeState,
    name: &str,
    arguments: Value,
) -> Result<Value, String> {
    let snapshot = state.snapshot().map_err(bridge_error_message)?;
    let status = tracking_status(&snapshot)?;
    if status.get("clockifyConnected").and_then(Value::as_bool) != Some(true) {
        return Err(CLOCKIFY_ERROR.to_string());
    }
    if matches!(name, "start_timer" | "add_time_entry") {
        if status.get("projectName").is_none_or(Value::is_null) {
            return Err(PROJECT_ERROR.to_string());
        }
        let source = arguments
            .get("source")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let id = arguments
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or_default();
        if !work_target_allowed(&snapshot, source, id) {
            return Err(TARGET_ERROR.to_string());
        }
    }

    state
        .dispatch_command(app, name.to_string(), arguments)
        .await
        .map_err(bridge_error_message)
}

fn work_target_allowed(snapshot: &CachedMcpSnapshot, source: &str, id: &str) -> bool {
    let status = snapshot.value.get("trackingStatus");
    match source {
        "github" => {
            status
                .and_then(|s| s.get("githubConnected"))
                .and_then(Value::as_bool)
                == Some(true)
        }
        "linear" => {
            status
                .and_then(|s| s.get("linearConnected"))
                .and_then(Value::as_bool)
                == Some(true)
        }
        "quick_timer" => snapshot_has_target(snapshot, source, id),
        _ => false,
    }
}

fn requires_work_query(snapshot: &CachedMcpSnapshot, source: Option<&str>) -> bool {
    let status = snapshot.value.get("trackingStatus");
    let connected =
        |name: &str| status.and_then(|s| s.get(name)).and_then(Value::as_bool) == Some(true);
    match source {
        Some("linear") => connected("linearConnected"),
        Some("github") => connected("githubConnected"),
        Some("quick_timer") => false,
        _ => connected("linearConnected") || connected("githubConnected"),
    }
}

fn list_trackable_work(
    snapshot: &CachedMcpSnapshot,
    arguments: ListTrackableWorkArguments,
) -> Result<Value, String> {
    let rows = snapshot
        .value
        .get("trackableWork")
        .and_then(Value::as_array)
        .ok_or_else(|| "MCP snapshot does not contain trackable work".to_string())?;
    let query = arguments.query.map(|query| query.to_lowercase());
    let mut filtered = rows
        .iter()
        .filter(|row| {
            arguments
                .source
                .as_deref()
                .is_none_or(|source| row.get("source").and_then(Value::as_str) == Some(source))
        })
        .filter(|row| !is_closed_work_item(row))
        .filter(|row| {
            query.as_deref().is_none_or(|query| {
                ["title", "identifier", "repository"].iter().any(|field| {
                    row.get(field)
                        .and_then(Value::as_str)
                        .is_some_and(|value| value.to_lowercase().contains(query))
                })
            })
        })
        .cloned()
        .collect::<Vec<_>>();
    let truncated = filtered.len() > arguments.limit;
    filtered.truncate(arguments.limit);
    for row in &mut filtered {
        if let Some(row) = row.as_object_mut() {
            row.remove("isClosed");
            row.remove("statusType");
        }
    }

    Ok(json!({
        "rows": filtered,
        "capturedAt": snapshot.captured_at,
        "truncated": truncated,
    }))
}

fn tracking_status(snapshot: &CachedMcpSnapshot) -> Result<Value, String> {
    let mut status = snapshot
        .value
        .get("trackingStatus")
        .and_then(Value::as_object)
        .cloned()
        .ok_or_else(|| "MCP snapshot does not contain tracking status".to_string())?;
    status.insert(
        "capturedAt".to_string(),
        Value::String(snapshot.captured_at.clone()),
    );
    if let Some(running) = status.get_mut("running").and_then(Value::as_object_mut) {
        if let Some(started_at) = running.get("startedAt").and_then(Value::as_str) {
            if let Some(started_at_seconds) = parse_rfc3339_seconds(started_at) {
                let elapsed_seconds = current_epoch_seconds()
                    .unwrap_or(started_at_seconds)
                    .saturating_sub(started_at_seconds)
                    .max(0);
                running.insert("elapsedSeconds".to_string(), json!(elapsed_seconds));
            }
        }
    }

    if let Some(timers) = status.get_mut("timers").and_then(Value::as_array_mut) {
        for timer in timers {
            let start = timer
                .get("startedAt")
                .and_then(Value::as_str)
                .and_then(parse_rfc3339_seconds);
            let end = timer
                .get("endedAt")
                .and_then(Value::as_str)
                .and_then(parse_rfc3339_seconds);
            if let (Some(start), Some(object)) = (start, timer.as_object_mut()) {
                object.insert(
                    "elapsedSeconds".into(),
                    json!(end
                        .unwrap_or_else(|| current_epoch_seconds().unwrap_or(start))
                        .saturating_sub(start)
                        .max(0)),
                );
            }
        }
    }

    Ok(Value::Object(status))
}

fn list_recent_entries(
    snapshot: &CachedMcpSnapshot,
    arguments: ListRecentEntriesArguments,
) -> Result<Value, String> {
    let days = arguments.days.to_string();
    let entries = snapshot
        .value
        .get("recentEntries")
        .and_then(Value::as_object)
        .and_then(|entries| entries.get(&days))
        .and_then(Value::as_array)
        .ok_or_else(|| "MCP snapshot does not contain recent entries".to_string())?;
    let entries = entries
        .iter()
        .take(arguments.limit)
        .cloned()
        .collect::<Vec<_>>();

    Ok(json!({
        "entries": entries,
        "capturedAt": snapshot.captured_at,
    }))
}

fn list_clockify_projects(
    snapshot: &CachedMcpSnapshot,
    query: Option<String>,
) -> Result<Value, String> {
    let mut result = snapshot
        .value
        .get("clockifyProjects")
        .and_then(Value::as_object)
        .cloned()
        .ok_or_else(|| "MCP snapshot does not contain Clockify projects".to_string())?;
    if let Some(query) = query {
        let query = query.to_lowercase();
        let projects = result
            .get("projects")
            .and_then(Value::as_array)
            .map(|projects| {
                projects
                    .iter()
                    .filter(|project| {
                        project
                            .get("projectName")
                            .and_then(Value::as_str)
                            .is_some_and(|name| name.to_lowercase().contains(&query))
                    })
                    .cloned()
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        result.insert("projects".to_string(), Value::Array(projects));
    }

    Ok(Value::Object(result))
}

fn snapshot_has_target(snapshot: &CachedMcpSnapshot, source: &str, id: &str) -> bool {
    snapshot
        .value
        .get("trackableWork")
        .and_then(Value::as_array)
        .is_some_and(|rows| {
            rows.iter().any(|row| {
                row.get("source").and_then(Value::as_str) == Some(source)
                    && row.get("id").and_then(Value::as_str) == Some(id)
            })
        })
}

fn is_closed_work_item(row: &Value) -> bool {
    if row.get("isClosed").and_then(Value::as_bool) == Some(true) {
        return true;
    }
    match row.get("source").and_then(Value::as_str) {
        Some("github") => row
            .get("status")
            .and_then(Value::as_str)
            .is_some_and(|status| status.eq_ignore_ascii_case("closed")),
        Some("linear") => row
            .get("statusType")
            .and_then(Value::as_str)
            .is_some_and(|status| {
                matches!(status, "completed" | "canceled" | "duplicate" | "unknown")
            }),
        _ => false,
    }
}

struct ListTrackableWorkArguments {
    source: Option<String>,
    query: Option<String>,
    limit: usize,
    refresh: bool,
}

fn validate_list_trackable_work(
    arguments: &Value,
) -> Result<ListTrackableWorkArguments, ProtocolError> {
    let arguments = validate_object_keys(arguments, &["source", "query", "limit", "refresh"])?;
    let source = optional_string(arguments, "source")?;
    if source
        .as_deref()
        .is_some_and(|source| !matches!(source, "linear" | "github" | "quick_timer"))
    {
        return Err(invalid_params());
    }
    let query = optional_string(arguments, "query")?;
    let limit = optional_integer(arguments, "limit")?.unwrap_or(50);
    let refresh = optional_bool(arguments, "refresh")?.unwrap_or(true);
    if !(1..=200).contains(&limit) {
        return Err(invalid_params());
    }

    Ok(ListTrackableWorkArguments {
        source,
        query,
        limit: limit as usize,
        refresh,
    })
}

fn validate_start_timer(arguments: &Value) -> Result<(), ProtocolError> {
    let arguments = validate_object_keys(arguments, &["source", "id", "variables", "callerId"])?;
    if let Some(caller) = optional_string(arguments, "callerId")? {
        if caller.trim().is_empty() || caller.len() > 256 {
            return Err(invalid_params());
        }
    }
    validate_work_target(arguments)
}

fn validate_stop_timer(arguments: &Value) -> Result<(), ProtocolError> {
    let arguments = validate_object_keys(arguments, &["timerId", "entryId"])?;
    for key in ["timerId", "entryId"] {
        if optional_string(arguments, key)?.is_some_and(|id| id.trim().is_empty()) {
            return Err(invalid_params());
        }
    }
    Ok(())
}

fn validate_send_telegram_message(arguments: &Value) -> Result<(), ProtocolError> {
    let arguments = validate_object_keys(
        arguments,
        &["groupId", "topicId", "text", "filePath", "asFile"],
    )?;
    if arguments
        .get("asFile")
        .is_some_and(|value| !value.is_boolean())
    {
        return Err(invalid_params());
    }
    required_string(arguments, "groupId")?;
    match arguments.get("topicId") {
        Some(Value::Null) => {}
        Some(value)
            if value
                .as_i64()
                .is_some_and(|id| id > 0 && id <= i32::MAX as i64) => {}
        _ => return Err(invalid_params()),
    }
    let text = optional_string(arguments, "text")?;
    let path = optional_string(arguments, "filePath")?;
    if path
        .as_ref()
        .is_some_and(|path| !std::path::Path::new(path).is_absolute())
        || (path.is_none() && text.as_ref().is_none_or(|text| text.trim().is_empty()))
    {
        return Err(invalid_params());
    }
    Ok(())
}

fn validate_add_time_entry(arguments: &Value) -> Result<(), ProtocolError> {
    let arguments = validate_object_keys(
        arguments,
        &["source", "id", "variables", "durationMinutes", "endedAt"],
    )?;
    validate_work_target(arguments)?;
    let minutes = arguments
        .get("durationMinutes")
        .and_then(Value::as_f64)
        .ok_or(invalid_params())?;
    if !minutes.is_finite() || minutes <= 0.0 {
        return Err(invalid_params());
    }
    if let Some(ended_at) = optional_string(arguments, "endedAt")? {
        if parse_rfc3339_seconds(&ended_at).is_none() {
            return Err(invalid_params());
        }
    }
    Ok(())
}

fn validate_work_target(arguments: &Map<String, Value>) -> Result<(), ProtocolError> {
    let source = required_string(arguments, "source")?;
    if !matches!(source, "linear" | "github" | "quick_timer") {
        return Err(invalid_params());
    }
    required_string(arguments, "id")?;
    if let Some(variables) = arguments.get("variables") {
        let variables = variables.as_object().ok_or(invalid_params())?;
        if variables.values().any(|value| !value.is_string()) {
            return Err(invalid_params());
        }
    }

    Ok(())
}

struct ListRecentEntriesArguments {
    days: i64,
    limit: usize,
}

fn validate_list_recent_entries(
    arguments: &Value,
) -> Result<ListRecentEntriesArguments, ProtocolError> {
    let arguments = validate_object_keys(arguments, &["days", "limit"])?;
    let days = optional_integer(arguments, "days")?.unwrap_or(1);
    if !matches!(days, 1 | 3 | 7) {
        return Err(invalid_params());
    }
    let limit = optional_integer(arguments, "limit")?.unwrap_or(25);
    if !(1..=100).contains(&limit) {
        return Err(invalid_params());
    }

    Ok(ListRecentEntriesArguments {
        days,
        limit: limit as usize,
    })
}

fn validate_list_clockify_projects(arguments: &Value) -> Result<Option<String>, ProtocolError> {
    let arguments = validate_object_keys(arguments, &["query"])?;
    optional_string(arguments, "query")
}

fn validate_request_params(params: &Value) -> Result<&Map<String, Value>, ProtocolError> {
    let params = params.as_object().ok_or(invalid_params())?;
    if let Some(meta) = params.get("_meta") {
        let meta = meta.as_object().ok_or(invalid_params())?;
        if meta
            .get("progressToken")
            .is_some_and(|token| !token.is_string() && !token.is_number())
        {
            return Err(invalid_params());
        }
    }

    Ok(params)
}

fn validate_list_tools(params: &Value) -> Result<(), ProtocolError> {
    let params = validate_request_params(params)?;
    if params
        .get("cursor")
        .is_some_and(|cursor| !cursor.is_string())
    {
        return Err(invalid_params());
    }

    Ok(())
}

fn validate_call_tool(params: &Value) -> Result<(&str, Value), ProtocolError> {
    let params = validate_request_params(params)?;
    let name = params
        .get("name")
        .and_then(Value::as_str)
        .ok_or(invalid_params())?;
    let arguments = params
        .get("arguments")
        .cloned()
        .unwrap_or_else(|| json!({}));
    if !arguments.is_object() {
        return Err(invalid_params());
    }

    Ok((name, arguments))
}

fn validate_empty_arguments(arguments: &Value) -> Result<(), ProtocolError> {
    validate_object_keys(arguments, &[]).map(|_| ())
}

fn validate_object_keys<'a>(
    value: &'a Value,
    allowed: &[&str],
) -> Result<&'a Map<String, Value>, ProtocolError> {
    let object = value.as_object().ok_or(invalid_params())?;
    if object.keys().any(|key| !allowed.contains(&key.as_str())) {
        return Err(invalid_params());
    }

    Ok(object)
}

fn required_string<'a>(
    object: &'a Map<String, Value>,
    key: &str,
) -> Result<&'a str, ProtocolError> {
    object
        .get(key)
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .ok_or(invalid_params())
}

fn optional_string(
    object: &Map<String, Value>,
    key: &str,
) -> Result<Option<String>, ProtocolError> {
    object
        .get(key)
        .map(|value| value.as_str().map(str::to_string).ok_or(invalid_params()))
        .transpose()
}

fn optional_bool(object: &Map<String, Value>, key: &str) -> Result<Option<bool>, ProtocolError> {
    object
        .get(key)
        .map(|value| value.as_bool().ok_or(invalid_params()))
        .transpose()
}

fn optional_integer(object: &Map<String, Value>, key: &str) -> Result<Option<i64>, ProtocolError> {
    object
        .get(key)
        .map(|value| value.as_i64().ok_or(invalid_params()))
        .transpose()
}

fn tool_success(result: Value) -> Value {
    json!({
        "content": [{ "type": "text", "text": result.to_string() }],
        "structuredContent": result,
    })
}

fn tool_error(message: &str) -> Value {
    json!({
        "content": [{ "type": "text", "text": message }],
        "isError": true,
    })
}

fn bridge_error_message(error: McpBridgeError) -> String {
    match error {
        McpBridgeError::NotReady => STARTUP_ERROR.to_string(),
        McpBridgeError::Timeout { tool, .. } if tool == "send_telegram_message" =>
            "Delivery could not be confirmed. The message may have been sent; check Telegram before retrying. Do not automatically resend.".to_string(),
        McpBridgeError::Timeout { tool, .. } if tool == "fix_overlaps" =>
            "Overlap repair did not finish in time. Some changes may already be saved and repair may still be running. Refresh before trying again.".to_string(),
        McpBridgeError::Timeout { tool, .. } if tool == "collapse_entries" =>
            "Entry collapse did not finish in time. Some replacements or deletions may already be saved and collapse may still be running. Refresh before resuming; do not create replacement entries yourself.".to_string(),
        McpBridgeError::Timeout { tool, .. } if tool == "start_timer" =>
            "Timer start is unconfirmed. Check get_tracking_status for your callerId before starting again; another start creates another timer.".to_string(),
        McpBridgeError::Timeout { tool, .. } if tool == "stop_timer" =>
            "Timer stop is unconfirmed. Check get_tracking_status and Clockify before retrying. Retry only with an explicit timerId or entryId, never without arguments; do not backfill automatically.".to_string(),
        McpBridgeError::Timeout { .. } => TIMEOUT_ERROR.to_string(),
        McpBridgeError::Webview(message) | McpBridgeError::Internal(message) => message,
    }
}

fn success_response(id: Value, result: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

fn error_response(id: Value, code: i64, message: &str) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": { "code": code, "message": message },
    })
}

fn invalid_params() -> ProtocolError {
    ProtocolError {
        code: -32602,
        message: "Invalid params",
    }
}

fn app_version() -> String {
    serde_json::from_str::<Value>(include_str!("../tauri.conf.json"))
        .ok()
        .and_then(|config| {
            config
                .get("version")
                .and_then(Value::as_str)
                .map(str::to_string)
        })
        .unwrap_or_else(|| env!("CARGO_PKG_VERSION").to_string())
}

fn current_epoch_seconds() -> Option<i64> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|duration| duration.as_secs().try_into().ok())
}

fn parse_rfc3339_seconds(value: &str) -> Option<i64> {
    let bytes = value.as_bytes();
    if bytes.len() < 20
        || bytes.get(4) != Some(&b'-')
        || bytes.get(7) != Some(&b'-')
        || bytes.get(10) != Some(&b'T')
        || bytes.get(13) != Some(&b':')
        || bytes.get(16) != Some(&b':')
    {
        return None;
    }
    let year = parse_digits(bytes, 0, 4)?;
    let month = parse_digits(bytes, 5, 2)?;
    let day = parse_digits(bytes, 8, 2)?;
    let hour = parse_digits(bytes, 11, 2)?;
    let minute = parse_digits(bytes, 14, 2)?;
    let second = parse_digits(bytes, 17, 2)?;
    if !(1..=12).contains(&month)
        || !(1..=31).contains(&day)
        || hour > 23
        || minute > 59
        || second > 59
    {
        return None;
    }

    let timezone_index = bytes[19..]
        .iter()
        .position(|byte| matches!(byte, b'Z' | b'+' | b'-'))?
        + 19;
    let fraction = &bytes[19..timezone_index];
    if !fraction.is_empty()
        && (fraction[0] != b'.'
            || fraction.len() == 1
            || !fraction[1..].iter().all(u8::is_ascii_digit))
    {
        return None;
    }
    let offset = match bytes[timezone_index] {
        b'Z' if timezone_index + 1 == bytes.len() => 0,
        sign @ (b'+' | b'-') if timezone_index + 6 == bytes.len() => {
            if bytes.get(timezone_index + 3) != Some(&b':') {
                return None;
            }
            let offset_hours = parse_digits(bytes, timezone_index + 1, 2)?;
            let offset_minutes = parse_digits(bytes, timezone_index + 4, 2)?;
            if offset_hours > 23 || offset_minutes > 59 {
                return None;
            }
            let seconds = offset_hours * 3_600 + offset_minutes * 60;
            if sign == b'-' {
                -seconds
            } else {
                seconds
            }
        }
        _ => return None,
    };
    let days = days_from_civil(year, month, day)?;

    Some(
        days.saturating_mul(86_400)
            .saturating_add(hour * 3_600 + minute * 60 + second)
            .saturating_sub(offset),
    )
}

fn parse_digits(bytes: &[u8], start: usize, length: usize) -> Option<i64> {
    let mut value = 0_i64;
    for byte in bytes.get(start..start + length)? {
        if !byte.is_ascii_digit() {
            return None;
        }
        value = value * 10 + i64::from(byte - b'0');
    }
    Some(value)
}

fn days_from_civil(year: i64, month: i64, day: i64) -> Option<i64> {
    let month_days = [
        31,
        28 + i64::from(is_leap_year(year)),
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    if day > *month_days.get((month - 1) as usize)? {
        return None;
    }
    let adjusted_year = year - i64::from(month <= 2);
    let era = if adjusted_year >= 0 {
        adjusted_year
    } else {
        adjusted_year - 399
    } / 400;
    let year_of_era = adjusted_year - era * 400;
    let adjusted_month = month + if month > 2 { -3 } else { 9 };
    let day_of_year = (153 * adjusted_month + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    Some(era * 146_097 + day_of_era - 719_468)
}

fn is_leap_year(year: i64) -> bool {
    year % 4 == 0 && (year % 100 != 0 || year % 400 == 0)
}

fn tool_catalog() -> Vec<Value> {
    vec![
        json!({
            "name": "list_telegram_destinations",
            "description": "Lists only the selected Telegram group and its visible topics. Does not list other groups, read messages, or mark them read. Use the returned groupId and topicId with send_telegram_message. Telegram must be connected in Clockalong.",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false },
        }),
        json!({
            "name": "send_telegram_message",
            "description": "Sends plain text, one attachment, or an attachment with a text caption to the selected Telegram group only. Photos and playable MP4 videos default to media; other formats are documents. Set asFile only when the user asks to send as a file/document. Get groupId and topicId from list_telegram_destinations first. Files must be nonempty, at most 20 MiB, and readable on the computer running Clockalong. Sending can take up to two minutes. If delivery is unconfirmed, check Telegram before retrying; never automatically resend.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "groupId": { "type": "string", "description": "Selected group.id returned by discovery; other groups are rejected." },
                    "topicId": { "type": ["integer", "null"], "minimum": 1, "maximum": 2147483647, "description": "Returned topic ID, or null for a group without topics." },
                    "text": { "type": "string", "description": "Plain text; used as the caption when attaching a file." },
                    "filePath": { "type": "string", "description": "Absolute local path. Supported photos and videos are sent as media by default." },
                    "asFile": { "type": "boolean", "default": false, "description": "Send the original attachment as a document instead of photo/video media. Set true when the user asks to send as a file." },
                },
                "required": ["groupId", "topicId"],
                "anyOf": [{ "required": ["text"] }, { "required": ["filePath"] }],
                "additionalProperties": false,
            },
        }),
        json!({
            "name": "list_trackable_work",
            "description": "Syncs all connected providers, then lists open Linear issues, open GitHub pull requests, and Quick Timer presets for starting timers or adding completed time, with their tracked totals. Set refresh to false for cached results. Repository settings and result filters still apply.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "source": { "type": "string", "enum": ["linear", "github", "quick_timer"] },
                    "query": { "type": "string" },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 200, "default": 50 },
                    "refresh": { "type": "boolean", "default": true },
                },
                "additionalProperties": false,
            },
        }),
        json!({
            "name": "refresh",
            "description": "Runs the app's full sync: Clockify entries, running timer and summaries, plus connected Linear and GitHub sources. Waits for the updated snapshot and returns synced data groups and capturedAt. Reports an error if sync fails. Does not change the running timer or create time entries.",
            "inputSchema": {
                "type": "object",
                "properties": {},
                "additionalProperties": false,
            },
        }),
        json!({
            "name": "start_timer",
            "description": "Starts a distinct timer and returns timerId. Uses Clockify when idle or an internal timer when occupied; never stops an existing timer. Optional callerId is an informational owner label, not a deduplication key.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "source": { "type": "string", "enum": ["linear", "github", "quick_timer"] },
                    "id": { "type": "string" },
                    "variables": { "type": "object", "additionalProperties": { "type": "string" } },
                    "callerId": { "type": "string", "minLength": 1, "maxLength": 256 },
                },
                "required": ["source", "id"],
                "additionalProperties": false,
            },
        }),
        json!({
            "name": "add_time_entry",
            "description": "Adds a completed Clockify entry for an item from list_trackable_work. Supply durationMinutes; endedAt defaults to now. Uses the selected Clockify project and billable preference. Allows overlaps and does not change the running timer.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "source": { "type": "string", "enum": ["linear", "github", "quick_timer"] },
                    "id": { "type": "string" },
                    "durationMinutes": { "type": "number", "exclusiveMinimum": 0, "description": "Positive duration in minutes; fractional minutes are supported." },
                    "endedAt": { "type": "string", "format": "date-time", "description": "Optional RFC 3339 end timestamp with a timezone, for example 2026-10-12T17:00:00Z. Defaults to now; start is calculated from durationMinutes." },
                    "variables": { "type": "object", "additionalProperties": { "type": "string" }, "description": "Quick Timer template values. Omitted values use the saved preset values." },
                },
                "required": ["source", "id", "durationMinutes"],
                "additionalProperties": false,
            },
        }),
        json!({
            "name": "stop_timer",
            "description": "Stops one timer. Pass timerId from start_timer, or copy stopArguments from get_tracking_status. entryId stops a running Clockify entry, including one without a Clockalong timer; a timerId that matches no timer is also tried as an entry ID. Both may be passed when they name the same timer; different timers stop nothing. With no arguments, stops the only running timer; when several run, nothing stops and the candidates' stopArguments are returned. A repeated stop without arguments can select a different timer, so retry only with the returned timerId or entryId. Internal timers save a completed entry. Stopping an entry that already ended returns its recorded interval. Repeating a stop never creates another entry. Unconfirmed saves require inspection in Clockify, not automatic backfill.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "timerId": { "type": "string", "minLength": 1, "description": "Clockalong timer ID from start_timer or get_tracking_status." },
                    "entryId": { "type": "string", "minLength": 1, "description": "Clockify entry ID, for example running.entryId from get_tracking_status." },
                },
                "additionalProperties": false,
            },
        }),
        json!({
            "name": "fix_overlaps",
            "description": "Repairs overlapping completed entries from the current calendar month in the local cache, across all projects in the active Clockify workspace. Moves entries forward while preserving durations, including invoiced entries. Uses the Clockify profile timezone, with the device timezone as fallback. Leaves running timers unchanged. Fetches no entries before repair; resyncs entries and reports after changes. Returns updatedCount and refreshFailed. No arguments, project selection, or prior work listing are required.",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false },
        }),
        json!({
            "name": "collapse_entries",
            "description": "Combines short completed entries from the current calendar month in the local cache, across all projects in the active Clockify workspace. Uses the saved maximum duration, chunk size, and invoice exclusion settings (defaults: 5 minutes, 60 minutes, exclude invoiced or unknown). Each matching group's window starts at its first eligible entry. Creates a replacement at that entry's start with the exact summed duration, then deletes the originals. Allows overlaps; fix_overlaps is a separate action. Resyncs entries and reports afterward. Can resume interrupted deletions. Returns createdCount, deletedCount, and refreshFailed. No arguments or project selection are required.",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false },
        }),
        json!({
            "name": "get_tracking_status",
            "description": "Returns Clockify status and every Clockalong timer for the connected account, with timerId, callerId, source, sourceId, description, mode, state, elapsedSeconds and stopArguments. running is the current Clockify entry, with stopArguments even when no Clockalong timer owns it. Use callerId, source and description to recognize your timer, then pass its stopArguments to stop_timer. Internal timers remain listed when Clockify is idle. Frozen endedAt intervals no longer accrue time.",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false },
        }),
        json!({
            "name": "list_recent_entries",
            "description": "Recent completed Clockify entries from the local synced cache.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "days": { "type": "integer", "enum": [1, 3, 7], "default": 1 },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 100, "default": 25 },
                },
                "additionalProperties": false,
            },
        }),
        json!({
            "name": "list_clockify_projects",
            "description": "Projects in the selected Clockify workspace, so an agent can report where time will land. Read-only; it does not change the timer project.",
            "inputSchema": {
                "type": "object",
                "properties": { "query": { "type": "string" } },
                "additionalProperties": false,
            },
        }),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stops_accept_timer_entry_or_no_identity_and_starts_allow_caller_labels() {
        assert!(validate_start_timer(
            &json!({"source":"github", "id":"item", "callerId":"worktree"})
        )
        .is_ok());
        assert!(
            validate_start_timer(&json!({"source":"github", "id":"item", "callerId":"  "}))
                .is_err()
        );
        assert!(
            validate_start_timer(&json!({"source":"github", "id":"item", "callerId":42})).is_err()
        );
        assert!(validate_stop_timer(&json!({})).is_ok());
        assert!(validate_stop_timer(&json!({"timerId":""})).is_err());
        assert!(validate_stop_timer(&json!({"entryId":" "})).is_err());
        assert!(validate_stop_timer(&json!({"timerId":"local-timer"})).is_ok());
        assert!(validate_stop_timer(&json!({"entryId":"clockify-entry"})).is_ok());
        assert!(validate_stop_timer(&json!({"timerId":"a", "entryId":"b"})).is_ok());
        assert!(
            validate_stop_timer(&json!({"timerId":"local-timer", "callerId":"owner"})).is_err()
        );
    }

    #[test]
    fn internal_timer_status_survives_idle_clockify_and_freezes_stopped_time() {
        let snapshot = CachedMcpSnapshot {
            captured_at: "now".into(),
            value: json!({"trackingStatus": {"running": null, "timers": [
                {"timerId":"active", "startedAt":"2026-01-01T00:00:00Z", "endedAt":null},
                {"timerId":"failed", "startedAt":"2026-01-01T00:00:00Z", "endedAt":"2026-01-01T00:01:30Z"}
            ]}}),
        };
        let status = tracking_status(&snapshot).unwrap();
        assert!(status["running"].is_null());
        assert!(status["timers"][0]["elapsedSeconds"].as_i64().unwrap() > 90);
        assert_eq!(status["timers"][1]["elapsedSeconds"], 90);
    }

    #[test]
    fn linear_and_mixed_lists_use_the_webview_even_without_github() {
        let snapshot = CachedMcpSnapshot {
            captured_at: "now".into(),
            value: json!({"trackingStatus": {"linearConnected": true, "githubConnected": false}}),
        };
        assert!(requires_work_query(&snapshot, Some("linear")));
        assert!(requires_work_query(&snapshot, None));
        assert!(!requires_work_query(&snapshot, Some("github")));
        assert!(!requires_work_query(&snapshot, Some("quick_timer")));
    }

    #[test]
    fn provider_targets_require_connection_and_quick_timers_require_membership() {
        let snapshot = CachedMcpSnapshot {
            captured_at: "now".into(),
            value: json!({"trackingStatus": {"linearConnected": true, "githubConnected": false},
                "trackableWork": [{"source": "quick_timer", "id": "saved"}]}),
        };
        assert!(work_target_allowed(
            &snapshot,
            "linear",
            "checked-in-webview"
        ));
        assert!(!work_target_allowed(&snapshot, "github", "missing"));
        assert!(work_target_allowed(&snapshot, "quick_timer", "saved"));
        assert!(!work_target_allowed(&snapshot, "quick_timer", "unknown"));
        assert!(!work_target_allowed(&snapshot, "other", "saved"));
    }

    #[test]
    fn telegram_contract_rejects_unscoped_or_malformed_arguments() {
        for args in [
            json!({"groupId":"selected","topicId":1,"text":"hello"}),
            json!({"groupId":"selected","topicId":null,"filePath":"/tmp/report.pdf"}),
            json!({"groupId":"selected","topicId":1,"filePath":"/tmp/photo.jpg","asFile":true}),
        ] {
            assert!(validate_send_telegram_message(&args).is_ok());
        }
        for args in [
            json!({"topicId":1,"text":"hello"}),
            json!({"groupId":"selected","text":"hello"}),
            json!({"groupId":"selected","topicId":0,"text":"hello"}),
            json!({"groupId":"selected","topicId":1,"text":"  "}),
            json!({"groupId":"selected","topicId":1,"filePath":"relative.txt"}),
            json!({"groupId":"selected","topicId":1,"text":"hello","peer":"arbitrary"}),
            json!({"groupId":"selected","topicId":1,"filePath":"/tmp/photo.jpg","asFile":"true"}),
        ] {
            assert!(validate_send_telegram_message(&args).is_err());
        }
        assert!(validate_empty_arguments(&json!({"groupId":"other"})).is_err());
        assert!(bridge_error_message(McpBridgeError::Timeout {
            request_id: "send".to_string(),
            tool: "send_telegram_message".to_string(),
        })
        .contains("Do not automatically resend"));
    }

    #[test]
    fn refresh_contract_defaults_to_full_sync_and_allows_cached_reads() {
        assert!(validate_list_trackable_work(&json!({})).unwrap().refresh);
        assert!(
            !validate_list_trackable_work(&json!({ "refresh": false }))
                .unwrap()
                .refresh
        );
        for value in [json!(null), json!("false"), json!(0)] {
            assert!(validate_list_trackable_work(&json!({ "refresh": value })).is_err());
        }
        let catalog = tool_catalog();
        assert_eq!(
            catalog
                .iter()
                .filter(|tool| tool["name"] == "refresh")
                .count(),
            1
        );
        let list = catalog
            .iter()
            .find(|tool| tool["name"] == "list_trackable_work")
            .unwrap();
        assert_eq!(
            list["inputSchema"]["properties"]["refresh"]["default"],
            true
        );
    }

    #[test]
    fn cached_list_skips_refresh_and_refresh_failures_do_not_return_stale_rows() {
        tauri::async_runtime::block_on(async {
            let state = McpBridgeState::default();
            state
                .publish_snapshot("old".to_string(), json!({ "trackableWork": [] }))
                .unwrap();
            let cached = validate_list_trackable_work(&json!({ "refresh": false })).unwrap();
            let result =
                list_work_with_refresh(&state, cached, || async { panic!("Must not refresh") })
                    .await
                    .unwrap();
            assert_eq!(result["capturedAt"], "old");
            let fresh = validate_list_trackable_work(&json!({})).unwrap();
            let result =
                list_work_with_refresh(&state, fresh, || async { Err("Sync failed".to_string()) })
                    .await;
            assert_eq!(result.unwrap_err(), "Sync failed");
        });
    }

    #[test]
    fn github_list_requires_webview_and_propagates_query_failure() {
        tauri::async_runtime::block_on(async {
            let state = McpBridgeState::default();
            state
                .publish_snapshot("cached".to_string(), json!({ "trackableWork": [] }))
                .unwrap();
            let arguments = validate_list_trackable_work(
                &json!({ "source": "github", "query": "x", "refresh": false }),
            )
            .unwrap();
            let result = query_list_with_refresh(
                &state,
                arguments,
                || async { panic!("Must not refresh") },
                |snapshot, args| async move {
                    assert_eq!(snapshot.captured_at, "cached");
                    assert_eq!(args.query.as_deref(), Some("x"));
                    Err("webview unavailable".to_string())
                },
            )
            .await;
            assert_eq!(result.unwrap_err(), "webview unavailable");
            let arguments = validate_list_trackable_work(&json!({ "source": "github" })).unwrap();
            let result = query_list_with_refresh(
                &state,
                arguments,
                || async { Err("Sync failed".to_string()) },
                |_, _| async { panic!("Must not query") },
            )
            .await;
            assert_eq!(result.unwrap_err(), "Sync failed");
        });
    }

    #[test]
    fn accepts_claude_call_metadata_and_request_extensions() {
        let params = json!({
            "name": "get_tracking_status",
            "arguments": {},
            "_meta": {
                "claudecode/toolUseId": "tool-use-id",
                "progressToken": "progress-token",
                "clientExtension": true,
            },
            "futureRequestField": { "enabled": true },
        });

        let (name, arguments) = validate_call_tool(&params).unwrap();

        assert_eq!(name, "get_tracking_status");
        assert_eq!(arguments, json!({}));
    }

    #[test]
    fn accepts_codex_list_metadata_and_pagination_cursor() {
        let params = json!({
            "cursor": "next-page",
            "_meta": { "progressToken": 42 },
            "futureRequestField": true,
        });

        assert!(validate_list_tools(&params).is_ok());
    }

    #[test]
    fn rejects_non_string_list_cursor() {
        assert!(validate_list_tools(&json!({ "cursor": 42 })).is_err());
    }

    #[test]
    fn rejects_malformed_request_metadata() {
        assert!(validate_request_params(&json!({ "_meta": null })).is_err());
        assert!(validate_request_params(&json!({
            "_meta": { "progressToken": false }
        }))
        .is_err());
    }

    #[test]
    fn keeps_tool_arguments_strict() {
        assert!(validate_empty_arguments(&json!({})).is_ok());
        assert!(validate_empty_arguments(&json!({ "_meta": {} })).is_err());
    }

    #[test]
    fn entry_cleanup_has_no_range_arguments_and_timeout_does_not_imply_rollback() {
        let catalog = tool_catalog();
        assert!(validate_empty_arguments(&json!({ "range": "month" })).is_err());
        assert!(validate_empty_arguments(&json!({ "workspaceId": "other" })).is_err());
        for name in ["fix_overlaps", "collapse_entries"] {
            let tool = catalog.iter().find(|tool| tool["name"] == name).unwrap();
            assert_eq!(tool["inputSchema"]["properties"], json!({}));
            assert_eq!(tool["inputSchema"]["additionalProperties"], false);
            assert!(SERVER_INSTRUCTIONS.contains(name));
            let timeout = bridge_error_message(McpBridgeError::Timeout {
                request_id: "cleanup".to_string(),
                tool: name.to_string(),
            });
            assert!(timeout.contains("may already be saved"));
            assert!(timeout.contains("may still be running"));
        }
    }

    #[test]
    fn accepts_completed_time_for_each_work_source() {
        for source in ["linear", "github", "quick_timer"] {
            assert!(validate_add_time_entry(&json!({
                "source": source, "id": "work-id", "durationMinutes": 1,
            }))
            .is_ok());
        }
        assert!(validate_add_time_entry(&json!({
            "source": "quick_timer", "id": "preset-id", "durationMinutes": 1.5,
            "endedAt": "2026-10-12T14:00:00.125-07:00", "variables": { "topic": "Planning" },
        }))
        .is_ok());
        let catalog = tool_catalog();
        let tool = catalog
            .iter()
            .find(|tool| tool["name"] == "add_time_entry")
            .unwrap();
        assert_eq!(
            tool["inputSchema"]["required"],
            json!(["source", "id", "durationMinutes"])
        );
    }

    #[test]
    fn rejects_invalid_completed_time_arguments() {
        let valid = json!({ "source": "linear", "id": "work-id", "durationMinutes": 1 });
        for duration in [json!(0), json!(-1), json!("1"), json!(null), json!(true)] {
            let mut arguments = valid.clone();
            arguments["durationMinutes"] = duration;
            assert!(validate_add_time_entry(&arguments).is_err());
        }
        for (key, value) in [
            ("source", json!("other")),
            ("id", json!("")),
            ("variables", json!({ "topic": 1 })),
            ("description", json!("Unlinked work")),
            ("endedAt", json!(null)),
        ] {
            let mut arguments = valid.clone();
            arguments[key] = value;
            assert!(validate_add_time_entry(&arguments).is_err());
        }
        assert!(validate_add_time_entry(&json!({ "source": "linear", "id": "work-id" })).is_err());
        assert!(validate_start_timer(&valid).is_err());
    }

    #[test]
    fn completed_time_requires_a_valid_timestamp_with_timezone() {
        for ended_at in [
            "",
            "2026-10-12",
            "2026-10-12T14:00:00",
            "2026-02-30T14:00:00Z",
            "2026-10-12T14:00:00junkZ",
            "2026-10-12T14:00:00.Z",
            "2026-10-12T14:00:60Z",
        ] {
            assert!(
                validate_add_time_entry(&json!({
                    "source": "linear", "id": "work-id", "durationMinutes": 1, "endedAt": ended_at,
                }))
                .is_err(),
                "Accepted invalid endedAt: {ended_at}"
            );
        }
        assert_eq!(
            parse_rfc3339_seconds("2026-10-12T14:00:00.125-07:00"),
            parse_rfc3339_seconds("2026-10-12T21:00:00Z")
        );
    }

    #[test]
    fn list_trackable_work_removes_include_closed_and_describes_open_work() {
        assert!(validate_list_trackable_work(&json!({ "includeClosed": true })).is_err());
        assert!(validate_list_trackable_work(&json!({ "includeClosed": false })).is_err());
        let catalog = tool_catalog();
        let list = catalog
            .iter()
            .find(|tool| tool["name"] == "list_trackable_work")
            .unwrap();
        assert!(list["inputSchema"]["properties"]
            .get("includeClosed")
            .is_none());
        let description = list["description"].as_str().unwrap();
        assert!(description.contains("open Linear issues"));
        assert!(description.contains("open GitHub pull requests"));
        assert!(description.contains("Quick Timer presets"));
        assert!(!description.contains("sync limits"));

        let snapshot = CachedMcpSnapshot {
            captured_at: "now".into(),
            value: json!({
                "trackableWork": [
                    { "id": "open-pr", "source": "github", "status": "open", "isClosed": false, "title": "Open PR" },
                    { "id": "closed-pr", "source": "github", "status": "closed", "isClosed": true, "title": "Closed PR" },
                    { "id": "quick", "source": "quick_timer", "isClosed": false, "title": "Quick" }
                ]
            }),
        };
        let args = validate_list_trackable_work(&json!({ "refresh": false })).unwrap();
        let listed = list_trackable_work(&snapshot, args).unwrap();
        let ids = listed["rows"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| row["id"].as_str().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(ids, vec!["open-pr", "quick"]);
    }
}
