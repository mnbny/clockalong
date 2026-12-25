# Linear

Linear supplies issues assigned to the connected user as trackable work. Clockalong reads issue context and creates Clockify time entries; it does not edit Linear issues or provide a general workspace browser.

The frontend uses the official Linear TypeScript SDK, including focused GraphQL queries for compact issue records. Rust owns OAuth and credentials.

## Sync scope

Sync fetches every open issue assigned to a verified viewer. Open issues have the triage, backlog, unstarted, or started workflow type. Sync reads all result pages. A setting controls only the background interval.

A complete valid fetch replaces the saved issues for its viewer. Sync removes each saved issue that the fetch does not return, such as a reassigned or closed issue. An empty response removes all saved issues for the viewer. Failed, partial, or mixed-viewer responses do not change the cache.

A session must verify its viewer before displaying saved issues. An established viewer remains available after a transient fetch failure. A fresh offline launch cannot establish that identity from the cache alone.

## Dashboard

The widget shows all saved open issues in one sorted list, without pagination.

Show Closed replaces the list with the viewer's closed assigned issues. Closed issues load directly from Linear in pages, and the app does not save them. They appear in order of most recent update, and the sort selection does not apply. Closed issues are not billable, so closed rows show Clockify tracked time and value but offer no timer or completed-time controls.

Relevance sorting puts the issue with the running Clockify timer first, then recently tracked issues, followed by other open work. Recent tracking uses Clockify activity within seven days.

Other sorting choices use status, created date, updated date, or title. Workflow type and position preserve meaningful status ordering. Status badges use Linear's color with a contrasting foreground.

Rows combine issue context with Clockify tracked time and value. On open issues, users can start or stop a timer, add completed time, or open the issue in Linear.

## Entry descriptions

Linear settings own the issue description template and missing-value fallback. Available variables come from the compact assigned-issue record. Creating an entry does not require fetching full issue details.

Internal references identify the workspace and issue for Clockify matching. Displayed tracking summaries remain Clockify-derived rather than Linear-owned data.
