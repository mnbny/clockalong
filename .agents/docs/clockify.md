# Clockify

Clockify owns time entries, projects, workspaces, rates, and reports. Clockalong reads and writes through frontend clients using a validated native credential.

Generated Zodios clients cover the regular API and the separate reports host. Generation owns request types and schemas; app services own authentication, request timeouts, and domain behavior.

## Tracking context

The read workspace follows the user's active workspace, then the default workspace, then the first available workspace. New source entries use the selected dashboard project override or default project and the saved billable preference.

Timer occupancy checks and writes use the timer's destination workspace, which can differ from the dashboard's read workspace. Internal timers retain that destination and their billing details until saved.

Provider services create both running and completed entries. Completed intervals require valid dates and cannot end before they start. Manual additions require a positive duration. Completed entries do not replace a running timer, and overlaps are allowed.

Clockalong owns unsaved internal timer intervals. The dashboard includes these intervals in live estimates. Clockify reports and MCP work totals exclude unsaved internal time. After a successful save, Clockify owns the completed entry.

When the app resumes an entry, it preserves that entry's trackable fields in a new entry. Editing, deletion, overlap repair, and entry collapse change Clockify-owned records. Clockalong does not create a separate authoritative time ledger.

## Synchronization and reports

Entry sync fetches the recent 30-day window before changing the local cache. Only a complete fetch reconciles entries and missing records within that window. Entries outside it remain as last-known data; their edits and deletions remain unknown until fetched.

Clockify entry-list date filters use the profile's local clock, while entry timestamps use UTC. Sync converts the request boundary and keeps cache reconciliation in UTC.

Normal entry sync also reads all pages of the detailed report filtered to invoiced entries for the same user and date range. Cached completed entries within that range receive an invoice status only after the report completes. A failed or malformed report leaves status unknown but does not prevent entry sync. Collapse excludes unknown statuses when invoice protection is enabled.

The cache is scoped by user and workspace. Direct writes and newer syncs take precedence over older in-flight results. Disconnect prevents stale results from restoring a previous session.

The background interval is a performance setting. Manual interval mode still permits the initial fetch and explicit refresh. Small direct reads retrieve the running timer; completed-entry views read the local cache.

Overlap repair and entry collapse use cached entries without fetching originals first. After writes, each action refreshes its affected date range and summary reports. These actions leave cache updates to sync.

Clockify summary reports supply the totals for Today, Week, and Month. Work-item totals include all completed entries that the cache retains for that item.

The dashboard counts each active timer for the same user and workspace once. This includes the Clockify timer and all active internal timers. Each period includes only the time since that period began.

Before a report refresh, Clockalong checks the running timer for external stops and switches. A stop freezes the estimate. A work item uses the saved entry as soon as it appears in the cache. Each period replaces the estimate when its own report refreshes after the save. Estimated end times never enter Clockify history.

## Source matching

Linear and GitHub templates include a stable internal reference in the Clockify description. Linear references identify workspace and issue; GitHub references identify repository, item type, and number.

Shared parsing and matching keep widgets and agent tools consistent. Entries without supported references remain unlinked. Matching uses the first known reference within the applicable source scope.

Work-item summaries provide last tracked time, duration, and rate-derived value. Cached open entries accrue time only when they match the current Clockify timer. Internal timers identify their source directly. A reference in the description can also link an internal timer to another source.

Work-item values include time with an hourly rate, even if the time is not billable. Period earnings include only billable time. If the entry has no rate, Clockalong estimates its value from an available project, member, or workspace rate. Only rates in the displayed currency contribute. An estimate is neither an invoice nor approval to bill.

Quick Timers use local associations for active presets. Clockify owns their historical entries.

Template variables and missing-value fallbacks belong to each work source. The shared entry path preserves these descriptions for both running and completed time.
