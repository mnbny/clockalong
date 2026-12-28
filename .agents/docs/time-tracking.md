# Time tracking

The dashboard helps users find work, control Clockify timers, and review completed time. Source widgets combine work context with Clockify activity. Provider-specific filtering and sorting belong to each work source.

## Timer workflow

Users start timers from Linear issues, GitHub pull requests, or Quick Timer presets. While a timer runs in the dashboard workspace, its row or preset pulses. Users can stop the Clockify timer from the main stopwatch or the matching open work item. Each internal timer has its own stop control below the stopwatch.

New source entries use the dashboard project override when present, otherwise the default project, plus the saved billable preference. Resuming an existing entry creates a new running entry from its trackable fields.

The Clockify widget shows time and estimated earnings for Today, Week, and Month. Its entry table uses the same calendar periods. Clockalong uses the Clockify profile timezone and week start. If these settings are missing, it uses the device timezone and Monday.

One clock updates elapsed time and estimated value every second for active rows and period totals. Each timer contributes separately, even when several timers track the same item. Only the digits that change in a monetary value roll. With reduced motion, active items stay highlighted and values update without animation.

Entries appear newest first by start time. Today shows the full cached list. Week and Month use pagination. When the user changes periods or pages, the app uses the local cache and does not refresh Clockify. Cached entries can cover less history than the summary reports.

Grouped combines the Month entries and active internal timers in one list without pagination. Each work item starts collapsed and shows its total duration and entry count. Users can expand each section independently. The most recent entry sets the section title. Internal timers appear as read-only rows until saved.

By default, Grouped lists work items with the most recent activity first. Users can sort work items by recency, entry count, or total duration in either direction. Duration includes elapsed time on each active timer. Entries within each section stay in order from newest to oldest.

Each entry belongs to one group. Clockalong uses the first valid Linear or GitHub reference in the description. For entries without a reference, Clockalong matches the description within the same Clockify project and task. Grouping changes only the display and keeps the original entries intact.

The app header owns manual tracking sync and its activity indicator. Individual widgets do not provide separate refresh buttons.

## Concurrent agent timers

Manual starts and resumes represent sequential work. They use Clockify and replace its current timer. MCP starts represent concurrent agent work and preserve the existing timer.

A fresh check of the destination workspace determines whether an MCP start can use Clockify. If the workspace has a running entry, the start uses internal tracking. If the workspace has a real timer reference that Clockify did not confirm as ended, the start also uses internal tracking. Clockify's running list can omit a new entry for a short time, so the check does not rely on that list alone. Internal timers keep their mode when Clockify becomes idle.

Each MCP start has a separate timer identity, even for the same work item or caller. Caller labels help agents recognize their timers without merging them or enforcing ownership.

Stopping an internal timer creates a completed Clockify entry from its saved interval and billing details. A real timer stop targets its original Clockify entry. If that entry already ended, Clockalong returns its actual interval without changing a replacement timer. A failed Clockify stop returns an error without creating local unsaved time.

Confirmed stops and deletions remove the corresponding real timer references. Clockalong retires other references only when Clockify confirms that the entry ended or no longer exists. Absence from the running list does not retire a reference. A Clockify start without a confirmed entry expires after the running list settles. Retirement applies only to the requested account and workspace. A stop of a removed reference adds no time.

The Clockify widget lists only internal timers below its main stopwatch. During a save, the widget hides the timer row and keeps the frozen interval in the totals. If the save fails, the widget excludes the interval from totals and marks it Unsaved. Users can retry or dismiss it. A retry uses the original interval and can duplicate time if the previous save succeeded without confirmation. Dismissal discards only the failed internal record. It cannot interrupt a save or remove time from Clockify.

One frontend coordinator owns timer state and orders Clockify timer operations across UI and MCP callers. Callers refresh display caches after a confirmed stop. A failed display refresh does not reopen a completed timer. Other app instances and external Clockify clients remain outside this coordination.

## Entry management

Right-clicking a source play control or Quick Timer card opens completed-time entry. Keyboard context-menu actions provide the same access. Left-click retains the normal timer action.

The manual form accepts fractional minutes and editable start and end times. New entries end at the time the form opens; changing duration moves the start backward. When editing an existing entry, changing duration keeps the start and moves the end.

Completed entry creation leaves the running timer unchanged. Overlaps are permitted. Provider entries keep their configured descriptions and internal references; copies of existing entries retain their trackable fields.

Successful writes update the local cache when the response identifies the entry, then refresh entries and reports. Stopping a timer makes its completed activity available for source summaries and ordering.

All four Clockify views let users edit and delete completed entries. A click on the trash button opens confirmation for one entry. A long press or Shift+F10 selects the first entry for bulk deletion. Subsequent clicks on trash buttons select or deselect entries.

The selection persists across pages, group expansion, and sort changes within one view. A persistent toast shows the number of selected entries and their total duration. Delete opens a confirmation dialog. Cancel in the dialog preserves the selection. Cancel in the toast or Escape outside a dialog clears it. A change of view, date range, account, or workspace also clears the selection.

After Clockify confirms deletion, Clockalong removes the entries from the cache and refreshes entries, reports, and timer state. If a batch fails or Clockify omits a result, Clockalong stops and checks the affected range. The remaining entries stay selected for review.

## Overlap repair

The Clockify header and MCP share one overlap repair operation. It repairs completed entries from the current calendar month and ignores running timers. The header action sits beside the timer status.

The range starts at midnight on the first day of the month and ends when repair starts. It uses the Clockify profile timezone, with the device timezone as a fallback.

The header action appears as a red badge only when cached entries show overlaps. It disappears when no overlaps remain. A click starts repair immediately from the cache, without a provider fetch first. Invoiced entries remain eligible for repair.

Repair preserves durations and moves overlapping entries forward while retaining entries that need no adjustment. Repairs use sequential bounded batches for one Clockify user and workspace. Rate-limit retries retain the calculated timestamps. Each response must confirm the batch before the next one proceeds.

Partial success remains saved. A failed request is not proof that no entries changed. After a repair attempt, the app refreshes the full month and reports. Only that sync updates the entry cache. A month without overlaps succeeds without changes.

## Entry collapse

The Clockify header and MCP share an entry collapse operation. It combines short completed entries from the cached current month across the active workspace. Its date range follows the same calendar and timezone rules as overlap repair.

The maximum entry duration defaults to five minutes, inclusive. Entries with zero duration are eligible. A group can also have a total duration of zero.

The chunk size defaults to one hour. Each group starts at its first eligible entry. Later entries must start before that window ends and do not extend it. Groups require at least two entries with matching project, task, description, billable state, tags, rates, type, and custom fields.

Collapse creates one replacement at the first original entry's start, with the exact sum of the grouped durations. After it confirms the replacement, collapse deletes that group's originals in bounded bulk requests. There is no option to zero the originals. A separate setting excludes invoiced entries and entries with unknown invoice status; this setting defaults to enabled.

Collapse and overlap repair are independent actions. Collapse permits overlaps, which users can repair afterward. Both actions plan from the cache and refresh Clockify entries and reports after writes, including partial failures. They do not update cached entries directly.

The collapse badge appears when cached entries qualify or an unfinished operation needs attention. Saved progress lets retries resume deletions without creating another replacement. An uncertain create response must be resolved from a later sync before deletion can continue.

## Local list behavior

Widgets read saved work and time data reactively. Display-filter and sorting changes retain the last result until the next read completes. Changes to account, workspace, or repository scope clear the previous result.

Local read failures remain visible with a retry action. Each provider brief defines whether retained rows represent a full reconciled open set or a bounded lookback window.
