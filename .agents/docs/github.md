# GitHub

GitHub supplies repository pull requests as trackable work. Clockalong reads pull-request context and tracks time in Clockify. It does not track GitHub issues, administer repositories, or edit pull-request reviews.

The frontend uses Octokit. Native authentication owns the user-supplied token. Repository access remains subject to the token's permissions and organization policy.

## Sync scope

Settings select repositories and the background refresh interval. Repository choices apply explicitly. Sync fetches every open pull request across all pages for each selected repository, including drafts. Direct mentions and pending direct review requests mark involvement on synced open pull requests. Team review requests and past participation do not count as involvement.

Sync waits until saved repository settings load before running. A complete valid fetch replaces the saved pull requests in Dexie atomically and removes each saved row that the fetch does not return, including closed pull requests and rows from deselected repositories. Failed, partial, or superseded fetches do not change the cache. When synced data does not change, the cache revision stays unchanged.

Background intervals and explicit refresh control synchronization. Each sync revalidates cached comment and open pull request pages with GitHub, even on consecutive manual refreshes. Dashboard author, label, Mentions, and Show all filters do not change the fetch scope.

## Paseo comment triggers

Each GitHub trigger belongs to one account and one Paseo project. On each sync, Clockalong matches that project’s GitHub fetch remotes to the repositories selected for sync. A project can match several repositories or none. The editor lists matches under Project. The sample PR picker includes open pull requests from all matches.

Clockalong checks new top-level comments once per matching repository with enabled triggers. One sync coordinates separate queries for comments, open pull requests, and mentions. It reads comments first so the following pull request snapshot can include newly opened pull requests, including drafts. If a comment fetch fails, pull request sync continues. Clockalong retries the same period on the next sync.

The connected user can always use their own triggers. With a marker, they can omit the self-mention. Pattern-only triggers still require a direct mention. Other commenters must always mention the connected user directly. Clockalong ignores edits and commands in quotes or code.

Only the connected user can run a trigger when Allowed commenters is empty or absent. The picker excludes the connected user. It shares the dashboard’s searchable list of synced PR authors and lets users add a GitHub username by hand.

Users can require an exact marker, a pattern, or both. Prompt tokens supply the pull request URL, number, title, and repository. Other tokens supply the original comment, its URL, the author, and named captures. A preview can use example data. A confirmed sample run requires an open pull request.

Enabling a trigger starts it immediately on the project’s current matches. If a Git remote changes later, the project starts watching the new match when sync first sees it. A missing checkout ends the watch. A temporary Git failure preserves that project’s window for retry while other projects on the same repository keep running.

Removing a repository from sync cancels its pending runs. A trigger keeps running for other matching repositories. Removing its last matching repository disables it. Clockalong uses the last known matches if Paseo or Git is unavailable. Re-adding a repository skips comments from the gap. Disconnecting GitHub disables all GitHub triggers.

## Dashboard

The open view displays all matching saved pull requests in one list, ordered by update time with stable item ordering, without pagination.

Author, label, and Mentions filters are additive: matching any active filter includes the pull request. The connected viewer is always a selected author. Additional authors, selected labels, and the Mentions preference persist in settings.

Label choices come from the selected repositories' label catalogs. Matching uses normalized label names across repositories. Mentions includes direct mentions and pending direct review requests.

Show all bypasses author, label, and Mentions filters for the current session.

Show Closed replaces the list with closed pull requests from the selected repositories for the current session. Closed pull requests load directly from GitHub in pages of 15, ordered by most recent update, and the app does not save them. Open-view filters hide while Show Closed is active. Closed pull requests are not billable, so closed rows show Clockify tracked time and value but offer no timer or completed-time controls.

Rows show pull-request context, tracked time, and rate-derived value. Draft pull requests display a Draft badge beside the title. On open pull requests, users can start or stop a timer, add completed time, or open the pull request in GitHub.

## Entry descriptions

GitHub settings own the pull-request description template and missing-value fallback, including head and base branch variables.

Internal references identify the repository and pull-request number. Clockify descriptions retain these markers so tracked summaries and running timers stay linked to their pull request even after it closes.
