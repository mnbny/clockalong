use futures_util::{SinkExt, StreamExt};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tauri_plugin_store::StoreExt;
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite},
    process::Command,
};
use tokio_tungstenite::{
    tungstenite::{protocol::WebSocketConfig, Message},
    WebSocketStream,
};
use url::Url;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PaseoStatus {
    available: bool,
    detail: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    path: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PaseoCommandResult {
    status: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    detail: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    agent_id: Option<String>,
}

fn executable() -> Option<PathBuf> {
    let mut paths = Vec::new();
    if let Some(home) = std::env::var_os("HOME") {
        let home = PathBuf::from(home);
        paths.push(home.join(".local/bin/paseo"));
        paths.push(home.join("Applications/Paseo.app/Contents/Resources/bin/paseo"));
    }
    paths.push(PathBuf::from(
        "/Applications/Paseo.app/Contents/Resources/bin/paseo",
    ));
    if let Some(path) = std::env::var_os("PATH") {
        paths.extend(
            std::env::split_paths(&path)
                .map(|path| path.join(if cfg!(windows) { "paseo.cmd" } else { "paseo" })),
        );
    }
    paths.into_iter().find(|path| path.is_file())
}

fn process(path: &Path) -> Command {
    let mut command = Command::new(path);
    command
        .env_remove("PASEO_AGENT_ID")
        .env_remove("PASEO_WORKSPACE_ID")
        .env_remove("PASEO_HOST")
        .env_remove("PASEO_HOME")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    command
}

fn command(path: &Path, args: &[String]) -> Command {
    let mut command = process(path);
    if let Some(home) = std::env::var_os("HOME") {
        command
            .arg("--home")
            .arg(PathBuf::from(home).join(".paseo"));
    }
    command.args(args);
    command
}

async fn read_output(reader: impl tokio::io::AsyncRead + Unpin) -> std::io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    reader.take(65_537).read_to_end(&mut bytes).await?;
    if bytes.len() > 65_536 {
        return Err(std::io::Error::other("Command output exceeded the limit"));
    }
    Ok(bytes)
}

// A failed response after spawn cannot establish whether the daemon accepted the command.
async fn run_process(
    mut command: Command,
    timeout: Duration,
) -> Result<std::process::Output, bool> {
    let mut child = command.spawn().map_err(|_| false)?;
    let stdout = child.stdout.take().ok_or(true)?;
    let stderr = child.stderr.take().ok_or(true)?;
    let result = tokio::time::timeout(timeout, async {
        tokio::try_join!(child.wait(), read_output(stdout), read_output(stderr))
    })
    .await;
    match result {
        Ok(Ok((status, stdout, stderr))) => Ok(std::process::Output {
            status,
            stdout,
            stderr,
        }),
        _ => {
            let _ = child.kill().await;
            Err(true)
        }
    }
}

#[tauri::command]
pub async fn paseo_detect() -> PaseoStatus {
    let Some(path) = executable() else {
        return PaseoStatus {
            available: false,
            path: None,
            detail: "Install Paseo to use triggers.".into(),
        };
    };
    let args = vec!["status".into(), "--json".into()];
    let reachable = match run_process(command(&path, &args), Duration::from_secs(10)).await {
        Ok(output) if output.status.success() => {
            serde_json::from_slice::<serde_json::Value>(&output.stdout)
                .ok()
                .is_some_and(|value| value["connectedDaemon"] == "reachable")
        }
        _ => false,
    };
    PaseoStatus {
        available: reachable,
        path: Some(path.to_string_lossy().into()),
        detail: if reachable {
            "Paseo is ready. Enabled triggers can run automatically."
        } else {
            "Paseo is installed but unavailable. Open Paseo, then check again."
        }
        .into(),
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PaseoProject {
    project_id: String,
    name: String,
    kind: String,
    path: String,
    #[serde(skip_deserializing)]
    github_repositories: Option<Vec<String>>,
}

#[derive(Debug, PartialEq, Eq, Deserialize, Serialize)]
pub struct PaseoMode {
    id: String,
    label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    description: Option<String>,
}

#[derive(Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PaseoProvider {
    id: String,
    label: String,
    default_mode_id: Option<String>,
    modes: Vec<PaseoMode>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PaseoRuntime {
    home: PathBuf,
    listen: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PaseoModel {
    id: String,
    #[serde(rename(deserialize = "model", serialize = "label"))]
    label: String,
    #[serde(default)]
    thinking_option_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    default_thinking_option_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaseoLaunch {
    project_id: String,
    provider: String,
    model: String,
    thinking: String,
    #[serde(default)]
    mode: String,
    prompt: String,
    title: String,
    run_id: String,
    trigger_id: String,
    revision: String,
    scope: String,
    github_repository: Option<String>,
}

async fn read_cli<T: DeserializeOwned>(args: Vec<String>) -> Result<T, String> {
    let path = executable().ok_or("Paseo is not installed.")?;
    let output = run_process(command(&path, &args), Duration::from_secs(30))
        .await
        .map_err(|_| "Could not read Paseo configuration. Open Paseo and try again.")?;
    if !output.status.success() {
        return Err(
            "Paseo could not return its configuration. Check the connection and try again.".into(),
        );
    }
    serde_json::from_slice(&output.stdout).map_err(|_| {
        "Paseo returned an unsupported configuration format. Update Paseo and try again.".into()
    })
}

async fn registered_projects() -> Result<Vec<PaseoProject>, String> {
    let projects =
        read_cli::<Vec<PaseoProject>>(vec!["project".into(), "ls".into(), "--json".into()]).await?;
    Ok(projects
        .into_iter()
        .filter(|project| project.kind == "git")
        .collect())
}

#[tauri::command]
pub async fn paseo_projects(project_ids: Option<Vec<String>>) -> Result<Vec<PaseoProject>, String> {
    let mut projects = registered_projects().await?;
    if let Some(ids) = project_ids {
        projects.retain(|project| ids.contains(&project.project_id));
    }
    for project in &mut projects {
        project.github_repositories = github_remotes(Path::new(&project.path))
            .await
            .map(|remotes| remotes.into_iter().map(|(_, repo)| repo).collect());
    }
    Ok(projects)
}

const MAX_DAEMON_MESSAGE_BYTES: usize = 16 * 1024 * 1024;
const PROVIDER_READ_ERROR: &str =
    "Could not read Paseo permission modes. Open Paseo and try again.";

#[derive(Debug, PartialEq, Eq)]
enum DaemonTarget {
    Tcp(String),
    #[cfg(unix)]
    Unix(PathBuf),
}

fn default_true() -> bool {
    true
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SnapshotProviderEntry {
    provider: String,
    #[serde(default = "default_true")]
    enabled: bool,
    #[serde(default)]
    status: String,
    #[serde(default)]
    label: Option<String>,
    #[serde(default)]
    default_mode_id: Option<String>,
    #[serde(default)]
    modes: Vec<PaseoMode>,
}

#[derive(Deserialize)]
struct CompactProvidersSnapshot {
    #[serde(default)]
    entries: Vec<SnapshotProviderEntry>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProvidersSnapshotPayload {
    #[serde(default)]
    request_id: Option<String>,
    #[serde(default)]
    entries: Vec<SnapshotProviderEntry>,
    #[serde(default)]
    compact_snapshot: Option<CompactProvidersSnapshot>,
}

fn parse_daemon_target(listen: &str) -> Result<DaemonTarget, String> {
    let trimmed = listen.trim();
    if trimmed.is_empty() {
        return Err("Paseo status details are unavailable. Try again shortly.".into());
    }
    #[cfg(unix)]
    if let Some(raw) = trimmed
        .strip_prefix("unix://")
        .or_else(|| (trimmed.starts_with('/') || trimmed.starts_with("~/")).then_some(trimmed))
    {
        let path = if let Some(rest) = raw.strip_prefix("~/") {
            let home = std::env::var_os("HOME").ok_or(PROVIDER_READ_ERROR)?;
            PathBuf::from(home).join(rest)
        } else {
            PathBuf::from(raw)
        };
        if path.as_os_str().is_empty() || raw == "~" {
            return Err("Paseo returned an invalid daemon endpoint.".into());
        }
        return Ok(DaemonTarget::Unix(path));
    }
    let parsed = Url::parse(&format!("tcp://{trimmed}"))
        .map_err(|_| "Paseo returned an invalid daemon endpoint.")?;
    if !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
        || (!parsed.path().is_empty() && parsed.path() != "/")
    {
        return Err("Paseo returned an invalid daemon endpoint.".into());
    }
    let host = match parsed
        .host_str()
        .ok_or("Paseo returned an invalid daemon endpoint.")?
    {
        "0.0.0.0" => "127.0.0.1",
        "[::]" => "[::1]",
        other => other,
    };
    let port = parsed
        .port()
        .ok_or("Paseo returned an invalid daemon endpoint.")?;
    Ok(DaemonTarget::Tcp(format!("{host}:{port}")))
}

fn daemon_auth(home: &Path, env_password: Option<&str>) -> Option<serde_json::Value> {
    if let Some(password) = env_password.filter(|value| !value.is_empty()) {
        return Some(serde_json::json!({ "kind": "password", "password": password }));
    }
    let raw = std::fs::read_to_string(home.join("local-credential")).ok()?;
    let token = raw.trim();
    if token.len() == 43
        && token
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    {
        Some(serde_json::json!({ "kind": "localCredential", "token": token }))
    } else {
        None
    }
}

async fn next_json<S>(ws: &mut WebSocketStream<S>) -> Result<serde_json::Value, String>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    loop {
        match ws.next().await {
            Some(Ok(Message::Text(text))) => {
                if let Ok(value) = serde_json::from_str(&text) {
                    return Ok(value);
                }
            }
            Some(Ok(Message::Close(_))) | Some(Err(_)) | None => {
                return Err(PROVIDER_READ_ERROR.into());
            }
            Some(Ok(_)) => {}
        }
    }
}

async fn fetch_providers_over_ws<S>(
    ws_url: &str,
    stream: S,
    auth: Option<serde_json::Value>,
) -> Result<Vec<PaseoProvider>, String>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let config = WebSocketConfig::default()
        .max_message_size(Some(MAX_DAEMON_MESSAGE_BYTES))
        .max_frame_size(Some(MAX_DAEMON_MESSAGE_BYTES));
    let (mut ws, _) = tokio_tungstenite::client_async_with_config(ws_url, stream, Some(config))
        .await
        .map_err(|_| PROVIDER_READ_ERROR.to_string())?;

    // Without all_providers, Paseo hides providers beyond claude and codex.
    let mut hello = serde_json::json!({
        "type": "hello",
        "clientId": "clockalong",
        "clientType": "cli",
        "protocolVersion": 1,
        "capabilities": { "all_providers": true, "hello_rejection": true },
    });
    if let Some(auth) = auth {
        hello["auth"] = auth;
    }
    ws.send(Message::Text(hello.to_string().into()))
        .await
        .map_err(|_| PROVIDER_READ_ERROR.to_string())?;

    loop {
        let value = next_json(&mut ws).await?;
        if value["type"] == "hello_rejected" {
            return Err(PROVIDER_READ_ERROR.into());
        }
        if value["type"] == "session"
            && value["message"]["type"] == "status"
            && value["message"]["payload"]["status"] == "server_info"
        {
            break;
        }
    }

    let request_id = format!("clockalong-{:016x}", rand::random::<u64>());
    let request = serde_json::json!({
        "type": "session",
        "message": { "type": "get_providers_snapshot_request", "requestId": request_id },
    });
    ws.send(Message::Text(request.to_string().into()))
        .await
        .map_err(|_| PROVIDER_READ_ERROR.to_string())?;

    let snapshot = loop {
        let value = next_json(&mut ws).await?;
        if value["type"] != "session"
            || value["message"]["type"] != "get_providers_snapshot_response"
        {
            continue;
        }
        let parsed: ProvidersSnapshotPayload =
            serde_json::from_value(value["message"]["payload"].clone()).map_err(|_| {
                "Paseo returned unsupported provider metadata. Update Paseo and try again."
                    .to_string()
            })?;
        if parsed
            .request_id
            .as_deref()
            .is_some_and(|received| received != request_id)
        {
            continue;
        }
        break parsed;
    };

    let _ = ws.close(None).await;
    let entries = snapshot
        .compact_snapshot
        .map(|compact| compact.entries)
        .unwrap_or(snapshot.entries);
    Ok(entries
        .into_iter()
        .filter(|entry| entry.enabled && entry.status == "ready")
        .map(|entry| PaseoProvider {
            label: entry.label.unwrap_or_else(|| entry.provider.clone()),
            id: entry.provider,
            default_mode_id: entry.default_mode_id,
            modes: entry.modes,
        })
        .collect())
}

async fn fetch_providers_from_target(
    target: &DaemonTarget,
    auth: Option<serde_json::Value>,
) -> Result<Vec<PaseoProvider>, String> {
    tokio::time::timeout(Duration::from_secs(30), async move {
        match target {
            DaemonTarget::Tcp(addr) => {
                let stream = tokio::net::TcpStream::connect(addr)
                    .await
                    .map_err(|_| PROVIDER_READ_ERROR.to_string())?;
                fetch_providers_over_ws(&format!("ws://{addr}/ws"), stream, auth).await
            }
            #[cfg(unix)]
            DaemonTarget::Unix(path) => {
                let stream = tokio::net::UnixStream::connect(path)
                    .await
                    .map_err(|_| PROVIDER_READ_ERROR.to_string())?;
                fetch_providers_over_ws("ws://localhost/ws", stream, auth).await
            }
        }
    })
    .await
    .map_err(|_| PROVIDER_READ_ERROR.to_string())?
}

#[tauri::command]
pub async fn paseo_providers() -> Result<Vec<PaseoProvider>, String> {
    let mut runtime = read_cli::<PaseoRuntime>(vec!["status".into(), "--json".into()]).await?;
    // Paseo can exit successfully with partial status while the daemon is starting.
    let mut listen = None;
    for attempt in 0..=2 {
        listen = runtime
            .listen
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(String::from);
        if listen.is_some() || attempt == 2 {
            break;
        }
        let retry = attempt + 1;
        log::warn!("[paseo] Status response missing daemon endpoint; retrying ({retry}/2).");
        tokio::time::sleep(Duration::from_secs(2)).await;
        runtime = read_cli::<PaseoRuntime>(vec!["status".into(), "--json".into()]).await?;
    }
    let listen = listen.ok_or("Paseo status details are unavailable. Try again shortly.")?;
    let target = parse_daemon_target(&listen)?;
    let env_password = std::env::var("PASEO_PASSWORD").ok();
    fetch_providers_from_target(&target, daemon_auth(&runtime.home, env_password.as_deref())).await
}

#[tauri::command]
pub async fn paseo_models(provider: String) -> Result<Vec<PaseoModel>, String> {
    if provider.is_empty()
        || provider.len() > 100
        || provider.starts_with('-')
        || !provider
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || "-_.".contains(character))
    {
        return Err("Select an available provider.".into());
    }
    read_cli(vec![
        "provider".into(),
        "models".into(),
        provider,
        "--thinking".into(),
        "--json".into(),
    ])
    .await
}

async fn git_output(directory: &Path, args: &[&str]) -> Option<String> {
    let mut git = process(Path::new("git"));
    git.current_dir(directory)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("LC_ALL", "C")
        .args(args);
    let output = run_process(git, Duration::from_secs(15)).await.ok()?;
    if !output.status.success() {
        return None;
    }
    String::from_utf8(output.stdout).ok()
}

// Only owner/repository crosses the bridge. A remote URL can contain credentials.
fn github_remote(line: &str) -> Option<(String, String)> {
    // Partial clones append a filter such as [blob:none] after the fetch label.
    let (name, details) = line.split_once('\t')?;
    let (raw, _) = details.split_once(" (fetch)")?;
    let url = if let Some((host, path)) = raw
        .split_once(':')
        .filter(|(_, path)| !path.starts_with("//"))
    {
        Url::parse(&format!("ssh://{host}/{path}")).ok()?
    } else {
        Url::parse(raw).ok()?
    };
    if !matches!(url.scheme(), "https" | "http" | "ssh" | "git")
        || !matches!(
            url.host_str()?.to_ascii_lowercase().as_str(),
            "github.com" | "ssh.github.com"
        )
    {
        return None;
    }
    let path = url.path().trim_matches('/').to_ascii_lowercase();
    let repo = path.strip_suffix(".git").unwrap_or(&path);
    let (owner, project) = repo.split_once('/')?;
    if [owner, project].iter().any(|part| {
        part.is_empty()
            || !part
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
    }) {
        return None;
    }
    Some((name.to_owned(), repo.to_owned()))
}

async fn github_remotes(directory: &Path) -> Option<Vec<(String, String)>> {
    // A removed checkout ends its watch. A transient Git failure keeps the window for retry.
    if !directory.try_exists().ok()? {
        return Some(Vec::new());
    }
    let Some(output) = git_output(directory, &["remote", "-v"]).await else {
        return (!directory.join(".git").try_exists().ok()?).then(Vec::new);
    };
    Some(output.lines().filter_map(github_remote).collect())
}

async fn worktree_base(directory: &Path, repository: Option<&str>) -> Result<String, String> {
    let remote = if let Some(repo) = repository {
        github_remotes(directory)
            .await
            .ok_or("Could not read the selected Paseo project's Git remotes.")?
            .into_iter()
            .filter(|(_, full_name)| full_name.eq_ignore_ascii_case(repo))
            .min_by_key(|(name, _)| name != "origin")
            .map(|(name, _)| name)
            .ok_or("This GitHub repository is no longer a remote of the selected Paseo project.")?
    } else {
        "origin".to_owned()
    };
    // for-each-ref skips a symbolic HEAD if its target no longer exists locally.
    let prefix = format!("refs/remotes/{remote}/");
    let local = git_output(
        directory,
        &[
            "for-each-ref",
            "--format=%(symref)",
            &format!("{prefix}HEAD"),
        ],
    )
    .await;
    if let Some(branch) = local
        .as_deref()
        .and_then(|s| s.trim().strip_prefix(&prefix))
    {
        return Ok(format!("{remote}/{branch}"));
    }

    let refs = git_output(directory, &["ls-remote", "--symref", "--", &remote, "HEAD"]).await;
    refs.as_deref().unwrap_or_default().lines()
        .find_map(|line| line.strip_prefix("ref: refs/heads/")?.strip_suffix("\tHEAD"))
        .filter(|branch| !branch.is_empty())
        .map(|branch| format!("{remote}/{branch}"))
        .ok_or_else(|| "Could not determine the default branch for this Paseo project. Check Git and access to the remote.".into())
}

async fn launch_arguments(request: &PaseoLaunch) -> Result<(Vec<String>, PathBuf), String> {
    if request.prompt.trim().is_empty()
        || request.prompt.len() > 65_536
        || request.prompt.contains('\0')
        || request.title.chars().count() > 100
        || request.run_id.len() > 2000
    {
        return Err("The prompt or trigger details are invalid or too large.".into());
    }
    let (projects, providers) = tokio::try_join!(registered_projects(), paseo_providers())?;
    let project = projects.iter().find(|project| project.project_id == request.project_id)
        .ok_or("The saved project is no longer available in Paseo. Edit the trigger to choose a project.")?;
    let provider = providers
        .iter()
        .find(|provider| provider.id == request.provider)
        .ok_or("The saved provider is unavailable. Enable it in Paseo or edit the trigger.")?;
    if !request.mode.is_empty() && !provider.modes.iter().any(|mode| mode.id == request.mode) {
        return Err(
            "The saved permissions are unavailable for this provider. Edit the trigger.".into(),
        );
    }
    let models = paseo_models(request.provider.clone()).await?;
    let model = models
        .iter()
        .find(|model| model.id == request.model)
        .ok_or("The saved model is no longer available. Edit the trigger to choose a model.")?;
    if (!model.thinking_option_ids.is_empty()
        && !model.thinking_option_ids.contains(&request.thinking))
        || (model.thinking_option_ids.is_empty() && !request.thinking.is_empty())
    {
        return Err(
            "The saved thinking effort is unavailable for this model. Edit the trigger.".into(),
        );
    }
    let directory = PathBuf::from(&project.path);
    if !directory.is_absolute() || !directory.is_dir() {
        return Err("The selected project's directory is unavailable on this computer.".into());
    }
    let mut args = vec![
        "run".into(),
        "--cwd".into(),
        project.path.clone(),
        "--new-workspace".into(),
        "worktree".into(),
        "--worktree-mode".into(),
        "branch-off".into(),
        "--base".into(),
        worktree_base(&directory, request.github_repository.as_deref()).await?,
        "--new-branch".into(),
        format!("clockalong-{:016x}", rand::random::<u64>()),
        "--provider".into(),
        request.provider.clone(),
        "--model".into(),
        request.model.clone(),
        "--title".into(),
        request.title.clone(),
        "--label".into(),
        format!("clockalong-run={}", request.run_id),
        "--no-wait".into(),
        "--json".into(),
    ];
    if !request.mode.is_empty() {
        args.extend(["--mode".into(), request.mode.clone()]);
    }
    if !request.thinking.is_empty() {
        args.extend(["--thinking".into(), request.thinking.clone()]);
    }
    args.extend(["--".into(), request.prompt.clone()]);
    Ok((args, directory))
}

#[tauri::command]
pub async fn paseo_execute(app: tauri::AppHandle, request: PaseoLaunch) -> PaseoCommandResult {
    execute_paseo(request, Some(app)).await
}

// Explicit sample runs use the confirmed draft, independently of saved trigger enable state.
#[tauri::command]
pub async fn paseo_execute_sample(request: PaseoLaunch) -> PaseoCommandResult {
    let run_id = request.run_id.clone();
    log::info!("[paseo] Sample run {run_id}: launching.");
    let result = execute_paseo(request, None).await;
    let summary = format!(
        "[paseo] Sample run {run_id}: {}. Agent: {}. {}",
        result.status,
        result.agent_id.as_deref().unwrap_or("none"),
        result.detail.as_deref().unwrap_or("")
    );
    if result.status == "failed" || result.status == "unconfirmed" {
        log::warn!("{summary}");
    } else {
        log::info!("{summary}");
    }
    result
}

async fn execute_paseo(request: PaseoLaunch, app: Option<tauri::AppHandle>) -> PaseoCommandResult {
    let result = |status, detail: &str| PaseoCommandResult {
        status,
        detail: Some(detail.into()),
        agent_id: None,
    };
    let (args, directory) = match launch_arguments(&request).await {
        Ok(value) => value,
        Err(error) => return result("failed", &error),
    };
    if let Some(app) = app {
        // Discovery can take time. Respect edits or disabling while it was in progress.
        let settings = app.store(crate::storage_config::STORAGE_PATH).ok();
        if let Some(repo) = &request.github_repository {
            let selected = settings
                .as_ref()
                .and_then(|store| store.get("githubSelectedRepositories"));
            if !selected
                .as_ref()
                .and_then(|value| value.as_array())
                .is_some_and(|repos| {
                    repos.iter().any(|entry| {
                        entry["fullName"]
                            .as_str()
                            .is_some_and(|name| name.eq_ignore_ascii_case(repo))
                    })
                })
            {
                return result(
                    "cancelled",
                    "The repository was removed from GitHub sync before launch.",
                );
            }
        }
        let enabled = settings
            .and_then(|store| store.get("paseoTriggers"))
            .and_then(|value| {
                value.as_array().map(|triggers| {
                    triggers.iter().any(|trigger| {
                        trigger["id"] == request.trigger_id
                            && trigger["revision"] == request.revision
                            && trigger["scope"] == request.scope
                            && trigger["enabled"] == true
                    })
                })
            })
            .unwrap_or(false);
        if !enabled {
            return result(
                "cancelled",
                "The trigger was disabled, edited, or removed before launch.",
            );
        }
    }
    let Some(path) = executable() else {
        return result("failed", "Paseo is no longer installed.");
    };
    let mut invocation = command(&path, &args);
    invocation.current_dir(directory);
    match run_process(invocation, Duration::from_secs(120)).await {
        Ok(output) => {
            if !output.status.success() {
                return result("unconfirmed", "Paseo reported a failure. Check Paseo before sending this request again; a workspace or agent may already exist.");
            }
            let agent_id = serde_json::from_slice::<serde_json::Value>(&output.stdout).ok()
                .and_then(|value| value.get("agentId").and_then(|id| id.as_str()).map(String::from));
            if agent_id.is_none() {
                return result("unconfirmed", "Paseo returned no agent ID. Check Paseo before sending this request again.");
            }
            PaseoCommandResult { status: "started", detail: None, agent_id }
        }
        Err(false) => result("failed", "Could not start the Paseo CLI. Check the installation."),
        Err(true) => result("unconfirmed", "No confirmed result within the command limits. Check Paseo before sending this request again."),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    #[test]
    fn github_fetch_remotes_expose_only_the_normalized_repository() {
        assert_eq!(
            github_remote("origin\tgit@github.com:Owner/Repo.git (fetch) [blob:none]"),
            Some(("origin".into(), "owner/repo".into()))
        );
        for url in [
            "git@github.com:Owner/Repo.git",
            "https://user@example.invalid@github.com/OWNER/repo/",
            "ssh://git@ssh.github.com:443/owner/repo.git",
        ] {
            assert_eq!(
                github_remote(&format!("upstream\t{url} (fetch)")),
                Some(("upstream".into(), "owner/repo".into()))
            );
        }
        for line in [
            "origin\tgit@github.com:owner/repo.git (push)",
            "origin\thttps://github.com.example.org/owner/repo (fetch)",
            "origin\t/tmp/owner/repo (fetch)",
            "origin\thttps://github.com/owner/repo/issues (fetch)",
        ] {
            assert!(github_remote(line).is_none());
        }
    }

    #[tokio::test]
    async fn missing_checkout_ends_the_watch_but_a_broken_git_read_can_retry() {
        let dir =
            std::env::temp_dir().join(format!("clockalong-remotes-{}", rand::random::<u64>()));
        assert_eq!(github_remotes(&dir).await, Some(vec![]));
        std::fs::create_dir(&dir).unwrap();
        assert_eq!(github_remotes(&dir).await, Some(vec![]));
        std::fs::write(dir.join(".git"), "gitdir: missing").unwrap();
        assert_eq!(github_remotes(&dir).await, None);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn worktree_base_prefers_local_origin_head_and_recovers_when_it_is_missing_or_broken() {
        let dir = std::env::temp_dir().join(format!("clockalong-base-{}", rand::random::<u64>()));
        std::fs::create_dir(&dir).unwrap();
        let git = |args: &[&str]| {
            let output = std::process::Command::new("git")
                .current_dir(&dir)
                .args([
                    "-c",
                    "core.hooksPath=/dev/null",
                    "-c",
                    "user.name=Test",
                    "-c",
                    "user.email=test@example.test",
                ])
                .args(args)
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
        };
        git(&["init", "-b", "release/stable"]);
        git(&["commit", "--allow-empty", "--no-gpg-sign", "-m", "Initial"]);
        git(&["remote", "add", "origin", "./missing"]);
        assert!(worktree_base(&dir, None).await.is_err());

        git(&["update-ref", "refs/remotes/origin/master", "HEAD"]);
        git(&[
            "symbolic-ref",
            "refs/remotes/origin/HEAD",
            "refs/remotes/origin/master",
        ]);
        assert_eq!(worktree_base(&dir, None).await.unwrap(), "origin/master");

        git(&["remote", "set-url", "origin", "."]);
        git(&["update-ref", "-d", "refs/remotes/origin/master"]);
        assert_eq!(
            worktree_base(&dir, None).await.unwrap(),
            "origin/release/stable"
        );
        git(&["symbolic-ref", "--delete", "refs/remotes/origin/HEAD"]);
        assert_eq!(
            worktree_base(&dir, None).await.unwrap(),
            "origin/release/stable"
        );

        git(&["remote", "add", "upstream", "git@github.com:Owner/Repo.git"]);
        git(&["update-ref", "refs/remotes/upstream/trunk", "HEAD"]);
        git(&[
            "symbolic-ref",
            "refs/remotes/upstream/HEAD",
            "refs/remotes/upstream/trunk",
        ]);
        assert_eq!(
            worktree_base(&dir, Some("owner/Repo")).await.unwrap(),
            "upstream/trunk"
        );
        git(&["remote", "remove", "upstream"]);
        assert!(worktree_base(&dir, Some("owner/repo")).await.is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    async fn send_json(ws: &mut WebSocketStream<tokio::net::TcpStream>, value: serde_json::Value) {
        ws.send(Message::Text(value.to_string().into()))
            .await
            .unwrap();
    }

    async fn recv_json(ws: &mut WebSocketStream<tokio::net::TcpStream>) -> serde_json::Value {
        let text = ws.next().await.unwrap().unwrap().into_text().unwrap();
        serde_json::from_str(&text).unwrap()
    }

    async fn spawn_mock_daemon<F, Fut>(handler: F) -> DaemonTarget
    where
        F: FnOnce(WebSocketStream<tokio::net::TcpStream>) -> Fut + Send + 'static,
        Fut: std::future::Future<Output = ()> + Send,
    {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            handler(tokio_tungstenite::accept_async(stream).await.unwrap()).await;
        });
        parse_daemon_target(&addr.to_string()).unwrap()
    }

    #[tokio::test]
    async fn fetches_ready_providers_from_entries_and_compact_snapshots() {
        let dir =
            std::env::temp_dir().join(format!("clockalong-paseo-{:016x}", rand::random::<u64>()));
        std::fs::create_dir_all(&dir).unwrap();
        let token = "A".repeat(43);
        std::fs::write(dir.join("local-credential"), format!("{token}\n")).unwrap();
        let expected_token = token.clone();

        let standard = spawn_mock_daemon(move |mut ws| async move {
            let hello = recv_json(&mut ws).await;
            if hello["auth"] != serde_json::json!({ "kind": "localCredential", "token": expected_token }) {
                send_json(&mut ws, serde_json::json!({ "type": "hello_rejected", "reason": "unauthorized" })).await;
                return;
            }
            let all_providers = hello["capabilities"]["all_providers"] == true;
            send_json(&mut ws, serde_json::json!({ "type": "session", "message": { "type": "status", "payload": { "status": "server_info" } } })).await;

            let req = recv_json(&mut ws).await;
            let req_id = req["message"]["requestId"].as_str().unwrap().to_string();
            send_json(&mut ws, serde_json::json!({ "type": "session", "message": { "type": "providers_snapshot_update", "payload": {} } })).await;
            send_json(&mut ws, serde_json::json!({ "type": "session", "message": { "type": "get_providers_snapshot_response", "payload": { "requestId": "stale", "entries": [] } } })).await;

            let mut entries = vec![
                serde_json::json!({ "provider": "codex", "status": "ready", "label": "Codex", "defaultModeId": "auto-review", "modes": [{ "id": "auto", "label": "Default Permissions", "description": "Default flow", "icon": "Shield" }, { "id": "auto-review", "label": "Auto-review" }] }),
                serde_json::json!({ "provider": "copilot", "enabled": false, "status": "ready", "modes": [] }),
                serde_json::json!({ "provider": "claude", "enabled": true, "status": "unavailable", "modes": [] }),
            ];
            if all_providers {
                entries.push(serde_json::json!({ "provider": "antigravity", "enabled": true, "status": "ready", "label": "Antigravity", "defaultModeId": "full-access", "modes": [{ "id": "full-access", "label": "Full access" }] }));
            }
            send_json(&mut ws, serde_json::json!({
                "type": "session",
                "message": { "type": "get_providers_snapshot_response", "payload": { "requestId": req_id, "entries": entries } }
            })).await;
        }).await;

        let result = fetch_providers_from_target(&standard, daemon_auth(&dir, None)).await;
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(
            result.unwrap(),
            vec![
                PaseoProvider {
                    id: "codex".into(),
                    label: "Codex".into(),
                    default_mode_id: Some("auto-review".into()),
                    modes: vec![
                        PaseoMode {
                            id: "auto".into(),
                            label: "Default Permissions".into(),
                            description: Some("Default flow".into()),
                        },
                        PaseoMode {
                            id: "auto-review".into(),
                            label: "Auto-review".into(),
                            description: None,
                        },
                    ],
                },
                PaseoProvider {
                    id: "antigravity".into(),
                    label: "Antigravity".into(),
                    default_mode_id: Some("full-access".into()),
                    modes: vec![PaseoMode {
                        id: "full-access".into(),
                        label: "Full access".into(),
                        description: None,
                    }],
                },
            ]
        );

        let compact = spawn_mock_daemon(|mut ws| async move {
            let _ = recv_json(&mut ws).await;
            send_json(&mut ws, serde_json::json!({ "type": "session", "message": { "type": "status", "payload": { "status": "server_info" } } })).await;
            let req = recv_json(&mut ws).await;
            let req_id = req["message"]["requestId"].as_str().unwrap().to_string();
            send_json(&mut ws, serde_json::json!({
                "type": "session",
                "message": {
                    "type": "get_providers_snapshot_response",
                    "payload": {
                        "requestId": req_id,
                        "entries": [],
                        "compactSnapshot": {
                            "entries": [{ "provider": "claude", "enabled": true, "status": "ready", "defaultModeId": "auto", "modes": [{ "id": "auto", "label": "Auto mode" }] }],
                            "thinkingSets": []
                        }
                    }
                }
            })).await;
        }).await;

        assert_eq!(
            fetch_providers_from_target(&compact, None).await.unwrap(),
            vec![PaseoProvider {
                id: "claude".into(),
                label: "claude".into(),
                default_mode_id: Some("auto".into()),
                modes: vec![PaseoMode {
                    id: "auto".into(),
                    label: "Auto mode".into(),
                    description: None,
                }],
            }]
        );

        let rejected = spawn_mock_daemon(|mut ws| async move {
            let _ = recv_json(&mut ws).await;
            send_json(
                &mut ws,
                serde_json::json!({ "type": "hello_rejected", "reason": "incorrect_password" }),
            )
            .await;
        })
        .await;
        assert_eq!(
            fetch_providers_from_target(&rejected, None)
                .await
                .unwrap_err(),
            PROVIDER_READ_ERROR
        );
    }

    #[test]
    fn normalizes_wildcard_listen_addresses() {
        assert_eq!(
            parse_daemon_target("0.0.0.0:80").unwrap(),
            DaemonTarget::Tcp("127.0.0.1:80".into())
        );
        assert_eq!(
            parse_daemon_target("[::]:6767").unwrap(),
            DaemonTarget::Tcp("[::1]:6767".into())
        );
    }
}
