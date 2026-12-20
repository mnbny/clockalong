# Storage

Clockalong separates preferences, secrets, provider data, and image bytes by ownership.

- The native Tauri store holds small, versioned settings, including Quick Timer presets, SVG icons, and Paseo trigger definitions.
- Stronghold holds Clockify and GitHub credentials, Linear tokens, and the Telegram session and private group reference.
- Dexie manages IndexedDB for Clockify entries, active agent timers, collapse progress, Linear issues, GitHub work items, Telegram notifications, and Paseo execution records.
- TanStack Query holds remote request state and scoped memory caches.
- A bounded native cache holds Telegram image bytes.

Browser preview uses settings defaults. Provider caches remain subject to browser-origin quota and eviction. Settings and credentials are not bulk browser caches.

## Settings transfer

Export downloads only supported settings. Import applies only supported settings and leaves missing values unchanged. It ignores metadata, unknown keys, the notification snooze deadline, and the active Quick Timer association.

Reset clears supported settings only after Clockalong saves a backup. If the backup fails, the settings stay unchanged. Reset preserves credentials, provider caches, notification records, snooze state, and the active Quick Timer association.

Quick Timer presets and saved form values can be restored. Secrets, notification records, temporary local state, and provider caches remain outside settings backups.

Collapse duration, chunk size, and invoice exclusion settings participate in settings transfer and reset. Operation progress remains outside settings backups.

When a settings backup includes Paseo triggers, import replaces the saved list. Each trigger keeps its identity, source account, project and any Telegram group or allowed GitHub commenters. Clockalong assigns a new revision and clears the activation cutoff. All restored triggers start disabled. Reset removes trigger definitions but preserves execution records. Settings backups exclude execution records and collection checkpoints.

An individual trigger file contains the format version, name, source, matching rules, capture token names, and prompt. Import opens a disabled copy. Clockalong ignores project, agent, and account settings in the file. It also ignores the group, repository, allowed commenters, trigger identity, revision, and activation state.

When the user saves the copy, Clockalong adds a trigger with a new identity and revision. The app preserves existing triggers, including records the editor cannot display. If the app cannot read the saved list, it stops the save.

## Paseo execution records

Clockalong identifies each automatic run by its trigger, source scope, and Telegram message ID or GitHub comment ID. Duplicate messages or comments cannot start another run for that trigger in the same database.

GitHub triggers store the account scope. Older scopes with a repository ID still identify the account. Each account and repository has one comment checkpoint. Projects share a fetch and track their progress independently within that checkpoint. A successful scan saves the checkpoint and matching runs together. It advances past unmatched comments without storing a comment history. Removing a repository clears its checkpoint. Disconnecting GitHub clears all comment checkpoints.

Pending records retain the resolved prompt and project and agent selections. The dispatcher claims each record before execution and checks current trigger settings. Terminal records discard launch inputs and retain status, source identity, and any returned agent ID.

When a command result is uncertain, its record remains unconfirmed and does not automatically retry. Separate installations and development origins do not share these records. Confirmed sample runs appear in app logs and do not enter the automatic execution queue.

## Provider data

Persist compact fields that the app uses, not raw SDK or provider responses. Database indexes support scoped reads and source-reference matching.

A complete provider fetch commits its applicable updates and deletions in one transaction. Partial or failed pagination cannot reconcile the cache. Provider-specific briefs define fetch scope and retained-record behavior.

Dexie owns schema upgrades and live subscriptions. Upgrade failure rolls back the upgrade transaction. Local read errors expose retry; retry reopens the database before repeating the read.

Clockify rows belong to a user and workspace. Linear rows belong to a verified viewer. GitHub reads apply selected repositories. Tracking-provider disconnect clears its cached rows and invalidates in-flight writes.

## Agent timer records

Internal timer records own unsaved time. They retain identity, caller, source, account, destination workspace, original billing details, and interval boundaries. Clockify timer records link agent identities to their original entries; Clockify owns the time.

Active timers survive app restarts. The first internal stop fixes the interval end, including after a failed save. An internal save that stops after it sends its request remains uncertain and does not automatically repeat. The app can retry a save that stopped before its request. Failed internal records remain until saved or explicitly dismissed.

A confirmed stop removes its local record even if the display cache cannot refresh. Manual stops and confirmed deletions also remove real timer references. Clockalong retires other real timer references only when Clockify confirms that the entry ended or no longer exists. Clockify's running list can omit a new entry for a short time, so absence from that list does not retire a reference. Failed Clockify stops leave their references unchanged. Unconfirmed Clockify starts do not automatically repeat. Their records expire after the running list settles.

These records remain outside provider cache cleanup and settings backups. Disconnect preserves them. Saving requires the original Clockify account. Saved project and description details do not change when preferences or source data change.

## Clockify collapse progress

Collapse progress belongs to a user and workspace and persists independently of the entry cache. It records planned groups, replacement identities, and confirmed deletions. It survives disconnect so a returning account can resume an unfinished operation.

An unconfirmed create remains pending until synced entries identify one replacement. Retries do not blindly repeat that create. After an uncertain bulk deletion response, a complete sync can confirm which originals are absent. Retries skip confirmed deletions. A completed operation is removed only after the final refresh succeeds. Separate installations and development origins do not share this progress.

## Telegram records

Notification records retain message content, sender data, topic labels, timestamps, attachment metadata, and local clear state. Identity includes account, group kind, group ID, and message ID.

Cleared identities and the collection checkpoint survive restarts. Unlink and disconnect retain notification records, but only the selected account and group can display them. The checkpoint tracks collection progress independently of clear state.

Records exclude credentials, private access hashes, whole SDK messages, and transfer references. They are outside settings backups and MCP snapshots.

The snooze deadline is a local settings timestamp. Expired timestamps are inactive. Import and reset preserve it.

Conversation records and transfer references use connection-scoped memory. The service retains recent notification records for image retrieval. Scope teardown cancels operations and discards memory; late results cannot restore it. Send inputs last only for their request.

## Telegram image cache

Avatars, previews, and full images survive restarts for the same account and group. The cache stores bytes without messages, credentials, or transfer references.

The shared budget is 64 MiB and 1,024 images. Avatars and previews are limited to 512 KiB each; full images to 20 MiB. Eviction removes the least recently used images. Rust owns paths and restricts filesystem permissions.

Saved avatars and previews can render before network restoration. Cache misses and failures permit downloads. Unused full-image memory entries expire after 30 seconds; disk copies remain within the shared budget.

Account or group changes discard the previous image cache. Unlink, disconnect, and invalid-session cleanup remove images and invalidate access handles. Late downloads cannot restore removed images. Normal teardown retains completed cache entries.
