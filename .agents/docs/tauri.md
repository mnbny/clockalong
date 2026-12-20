# Tauri

Tauri owns the desktop window, native state, filesystem boundaries, and platform integrations. The frontend reaches these capabilities through typed domain clients.

## Native state

Rust publishes canonical native state through snapshot commands and change events. Shared frontend hooks subscribe before reading the snapshot, so a late initial result cannot overwrite a newer event.

Hooks expose typed state, clean up listeners, and provide browser fallbacks. Payloads use serializable data with frontend-compatible field names.

Authentication initialization and provider connection rules belong to the authentication domain.

## Paseo command boundary

Rust detects the installed Paseo CLI and checks its local daemon. Detection does not install, start, or restart Paseo. Missing or stopped installations appear as an optional integration's unavailable state.

Individual triggers control Paseo execution. Pending requests wait for availability while their trigger and source scope remain valid.

The native bridge discovers registered Git projects, enabled providers, models, thinking efforts, and permission modes. Provider discovery reads the local daemon endpoint from Paseo status and connects to the local daemon directly to retain mode identifiers and labels. The bridge checks saved selections before execution.

The bridge reads GitHub fetch remotes from registered projects and returns only normalized owner and repository names. It distinguishes failed Git reads from projects with no matching remotes. For GitHub comments it checks the matching remote again at launch. Automatic runs also require the repository to remain selected for sync.

Each worktree starts from the matching remote’s default branch. Telegram uses `origin`. Clockalong reads the local remote HEAD and asks the remote if that reference is missing or broken. If neither lookup identifies the branch, the launch stops. The user’s prompt controls PR checkout and subsequent branch changes. The bridge passes the complete prompt as one argument and does not evaluate shell scripts.

When the daemon endpoint is missing, provider discovery retries the status read a limited number of times before agent creation.

The command targets the default local Paseo home, independently of inherited agent, workspace, and host selection. Explicit permission modes are validated against the selected provider and passed to Paseo for each launch. Without an explicit mode, Paseo supplies its default permissions.

For automatic requests, the bridge rechecks trigger enable state and revision after discovery. Confirmed sample runs use the draft independently of saved trigger state. Both paths share selection checks and agent launch behavior. Execution has bounded output and a two-minute deadline.

A command may create a workspace or agent before its result reaches Clockalong. Timeouts and reported command failures therefore leave an unconfirmed result. A successful command does not establish that an agent finished its task.

## Appearance and window lifetime

The saved theme is applied before React renders. The window remains hidden until the themed shell mounts. Theme changes update the palette and native light or dark appearance together.

The header and App settings share the theme selection. Bundled daisyUI themes are grouped by appearance, with Halloween as the fallback.

On macOS, closing the main window hides it rather than ending the process. The Dock restores it. The native Quit action exits the app.

On macOS 14 and later, the main webview disables background throttling so hidden windows can continue Telegram collection and trigger dispatch.

The optional menu-bar item shows timer state and provides timer actions. Recent choices come from completed cached entries, with one entry per displayed title. Hiding the window keeps background services available.

## Native files

Clockalong saves trigger exports, settings backups, and app logs in the Downloads folder. Rust creates a new Clockalong JSON or text file for each download. If the filename already exists, Clockalong adds a number to the new filename.

If macOS requests permission, Clockalong explains why it needs access to Downloads. If macOS blocks the write, Clockalong reports the error. The app confirms the save only after the write succeeds. The user can then show the file in Finder.

Telegram image caching uses bounded binary IPC. Rust chooses cache paths, enforces limits, and invalidates scoped handles. Frontend callers cannot choose arbitrary cache paths.

MCP attachment reads are a separate boundary. Rust retains the absolute path only for a pending send. The frontend receives a filename and can claim bytes once through that request.

Attachment reads accept nonempty regular files up to 20 MiB and run off the main thread. Completed or expired requests cannot claim bytes. This reader does not grant general frontend filesystem access.

## Update experience

The root checks for updates after launch and every 30 minutes. App settings also provides a manual check.

Update-available and restart notifications remain visible until manually dismissed. This applies to automatic and manual update checks.

Available updates produce an install action. Installation and restart require user actions; active time tracking does not trigger an automatic restart. Distribution owns release artifacts and updater signing.
