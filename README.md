<h1 align="center">Clockalong</h1>
<p align="center">Clockify time tracking for Linear, GitHub, and coding agents.</p>

<p align="center">
  <img width="240" height="240" alt="Clockalong artwork" src="https://github.com/user-attachments/assets/22e68535-0e6f-49fc-8782-01d5fb33eb0e" />
</p>

I built Clockalong because bouncing between Linear, GitHub, client calls, and Clockify was a constant drag on my day. In the age of agentic workflows, starting a timer in the morning and stopping it later doesn't cut it anymore when coding agents are doing part of the work. You want an accurate record of true billable human time without constantly babysitting a web app.

Clockalong is a lightweight macOS companion for Clockify. Clockify stays your system of record for time entries, projects, workspaces, hourly rates, and reports. Clockalong sits beside your work so you can start timers straight from Linear issues, GitHub pull requests, or local presets, clean up messy entries at the end of the month, keep an eye on a Telegram group, trigger local Paseo runs, and hook into your own workflows through a local MCP server. It does not replace Clockify, manage projects, generate invoices, or act as a full Linear, GitHub, or Telegram client.

**Clockalong is independent software and is not affiliated with or endorsed by [Clockify](https://clockify.me) or [CAKE.com](https://cake.com).**

![Clockalong dashboard showing Clockify totals, Quick Timers, GitHub pull requests, Linear issues, and Telegram notifications in light and dark themes](.github/assets/readme/hero.jpg)

## Features

### Track time from Linear issues

Pull your open assigned Linear issues into the dashboard so you can start tracking straight from the work in front of you.

- **One-click timers:** Start and stop a Clockify timer from any open issue using your active project and billable setting.
- **Customizable descriptions:** Format Clockify descriptions from your own Linear template in Settings, with an internal marker that keeps entries matched to their issue.
- **Tracked totals at a glance:** See total time, estimated value, and last activity right on each row.
- **Smart sorting:** Keep the active timer and recently tracked issues at the top with relevance sorting, or sort by status, dates, or title.
- **Completed time and history:** Right-click to log completed time without interrupting a running timer, or toggle closed issues to review past totals.

|                                     Assigned issues                                     |                                      Add completed time                                      |                                          Linear settings                                           |
| :-------------------------------------------------------------------------------------: | :------------------------------------------------------------------------------------------: | :------------------------------------------------------------------------------------------------: |
| ![Linear assigned issues with an active timer](.github/assets/readme/linear-issues.jpg) | ![Right-click Add Time dialog for a Linear issue](.github/assets/readme/linear-add-time.jpg) | ![Linear sync, sort, and description template settings](.github/assets/readme/linear-settings.jpg) |

### Track time from GitHub pull requests

Follow open pull requests from the repositories you choose without turning Clockalong into a repository manager.

- **One-click timers:** Start and stop a Clockify timer straight from any open pull request across your selected repositories.
- **Automatic matching:** Build Clockify descriptions from your GitHub template so tracked time and estimated value stay tied to a pull request even after it closes.
- **Flexible filtering:** Combine filters for multiple authors, repository labels, and direct mentions or review requests, or toggle everything on for the current session.
- **Manual entries and closed review:** Right-click open pull requests to add completed time directly, or switch to closed pull requests to inspect tracked totals.

|                                                 Pull requests                                                 |                              Filter by author                               |
| :-----------------------------------------------------------------------------------------------------------: | :-------------------------------------------------------------------------: |
| ![GitHub pull requests across active repositories with an active timer](.github/assets/readme/github-prs.jpg) | ![GitHub Filter by author dialog](.github/assets/readme/github-authors.jpg) |

|                              Filter by label                              |                                                  GitHub settings                                                  |
| :-----------------------------------------------------------------------: | :---------------------------------------------------------------------------------------------------------------: |
| ![GitHub Filter by label dialog](.github/assets/readme/github-labels.jpg) | ![GitHub repository, sync interval, and description template settings](.github/assets/readme/github-settings.jpg) |

### Reuse Quick Timers for ad hoc work

Some work never gets a ticket or pull request. Quick Timers give you reusable local presets with no Linear or GitHub connection required.

- **Custom presets:** Save reusable cards with your own description templates, fillable fields, and optional icons.
- **Fast repeat runs:** Each preset remembers the last values you entered so starting a recurring call or review takes a couple of clicks.
- **Background time logging:** Right-click any preset to record completed time without touching a running timer.

|                                                   Presets grid                                                   |                                           Start with template fields                                            |                                               Edit preset & SVG icon                                                |
| :--------------------------------------------------------------------------------------------------------------: | :-------------------------------------------------------------------------------------------------------------: | :-----------------------------------------------------------------------------------------------------------------: |
| ![Quick Timers grid with 15 presets and an active Eval Sweep timer](.github/assets/readme/quick-timers-grid.jpg) | ![Quick Timer start dialog pre-filled with template field values](.github/assets/readme/quick-timers-start.jpg) | ![Edit Quick Timer dialog with template variables and SVG icon markup](.github/assets/readme/quick-timers-edit.jpg) |

### Review totals and clean up messy entries

Keep a live view of your Clockify activity and fix common month-end tracking headaches before you bill.

- **Live totals.** Active issues, pull requests, and Quick Timers pulse, even when several timers run at once. Time ticks up every second on active rows and in Today, Week, and Month. Estimated values roll as you work and adjust when Clockify saves your time.
- **Grouped time.** See this month’s total time for each work item. Sort by recency, entry count, or duration in either direction. Expand an item to review its entries.
- **Entry management.** Resume recent entries with their original details, or edit the times or duration of completed entries. To delete several entries, hold one trash button and click the others. Check the total time as you select, then choose Delete and confirm.
- **Overlap repair:** Move overlapping completed entries in the current month forward in one click while keeping every entry's duration intact.
- **Entry collapse:** Automated MCP workflows and rapid context switches can leave behind a trail of tiny, noisy entries. Collapse merges matching short entries from the current month into single entries, with invoice protection on by default so invoiced entries stay untouched.

|                                                               Totals & recent entries                                                                |                                                         Clockify settings                                                          |
| :--------------------------------------------------------------------------------------------------------------------------------------------------: | :--------------------------------------------------------------------------------------------------------------------------------: |
| ![Clockify widget expanded to show recent entries, project override, Collapse entries, and Fix overlaps](.github/assets/readme/clockify-entries.jpg) | ![Clockify settings for sync interval, entry collapse, default project, and billable](.github/assets/readme/clockify-settings.jpg) |

### Watch a Telegram group

Keep a quiet feed of messages from one Telegram group without opening a chat app. Works independently of Clockify sign-in.

- **Focused message feed:** See incoming messages from other people across all topics with sender, reply context, direct links, and a zoomable image lightbox.
- **Simple triage:** Clear cards once you have handled them, or snooze the feed temporarily when you need uninterrupted focus.

|                                                                Message feed                                                                |                                       Telegram settings                                       |
| :----------------------------------------------------------------------------------------------------------------------------------------: | :-------------------------------------------------------------------------------------------: |
| ![Telegram notification feed with edited message, quoted reply, photo album, and file attachment](.github/assets/readme/telegram-feed.jpg) | ![Telegram connection and linked group settings](.github/assets/readme/telegram-settings.jpg) |

### Trigger Paseo workflows

Start a local Paseo agent when a Telegram message or GitHub PR comment matches your trigger.

- **GitHub comments.** Choose a Paseo project. During GitHub sync, Clockalong checks new top-level PR comments in every synced repository that matches a Git remote of that project. Only you can run the trigger by default. You can use a marker without mentioning yourself. Anyone you add under Allowed commenters must mention you directly.
- **Flexible matching.** Use `!`, `#`, `$`, or `@` in a Paseo marker. Use `!` on GitHub to avoid tagging another account. Capture patterns can pull details into your prompt.
- **Safe testing:** Preview rendered prompts against sample text and confirm a manual test run before turning a trigger on.
- **Controlled launches:** Choose the Paseo project, provider, model, thinking effort, and permission mode for each trigger.
- **Share triggers.** Export one trigger as a JSON file. Importing opens a disabled copy so you can choose your local settings before enabling it.

|                                           Triggers in Settings                                           |                                                        Matching rules & flags                                                        |
| :------------------------------------------------------------------------------------------------------: | :----------------------------------------------------------------------------------------------------------------------------------: |
| ![Paseo daemon connection and configured triggers in Settings](.github/assets/readme/paseo-triggers.jpg) | ![Paseo Edit trigger dialog showing name, source, marker, regex pattern, and flags](.github/assets/readme/paseo-editor-matching.jpg) |

|                                                                           Captures, agent & prompt                                                                           |                                                        Sample match & preview                                                         |
| :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------: | :-----------------------------------------------------------------------------------------------------------------------------------: |
| ![Paseo Edit trigger dialog showing capture token mapping, project, provider, model, thinking effort, permissions, and prompt](.github/assets/readme/paseo-editor-agent.jpg) | ![Paseo Edit trigger dialog showing prompt tokens and matched sample message preview](.github/assets/readme/paseo-editor-preview.jpg) |

### Connect your own workflows with local MCP

Enable the optional local MCP server to expose Clockalong's tracking tools to your own scripts and agentic workflows, so you can customize when and how timers start and stop to capture true billable human time.

- **Built-in setup helpers:** Turn the server on in App settings to see its local port and copy registration commands for Claude Code and Codex.
- **Tracking and cleanup tools:** List open trackable work, start or stop timers, log completed time, check status, and trigger current-month overlap repair or entry collapse.
- **Non-disruptive timers:** Automation hooks can start and stop timers without cutting off or overwriting whatever you are actively tracking, and overlap repair keeps your timesheet clean before billing.
- **Telegram sending:** Post status updates or local file attachments (up to 20 MiB) to your connected Telegram group.

### Other features

Handy quality-of-life controls built into Settings and the desktop shell.

- **Menu-bar control:** Turn on the optional macOS menu-bar item to check and control timers even when the main window is hidden.
- **Settings backup:** Export and import your Quick Timers and app settings when you move to a new Mac.
- **Themes:** Switch between bundled light and dark themes from the header or Settings.

## Getting started

Download the signed, notarized Apple Silicon `.dmg` from [GitHub Releases](https://github.com/mnbny/clockalong/releases), drag Clockalong to Applications, and open it.

First launch walks you through connecting your accounts. Only Clockify is required; everything else is optional and stays in native secure storage on your Mac.

- **Clockify (required):** Paste an API key from [Clockify API key settings](https://app.clockify.me/manage-api-keys).
- **Linear (optional):** Authorize read access in your browser through OAuth.
- **GitHub (optional):** Paste a [fine-grained personal access token](https://github.com/settings/personal-access-tokens/new) with read access to `Metadata`, `Issues`, and `Pull requests`, then pick your repositories in Settings.
- **Telegram (optional):** Scan the QR code with the official Telegram mobile app, then paste your group's invite link in Settings.

## Development

```sh
git clone https://github.com/mnbny/clockalong.git
cd clockalong
pnpm install              # install dependencies
scripts/worktree-setup.sh # or set up a new Git worktree
pnpm run worktree:run     # launch the Tauri desktop app
pnpm validate             # format, lint, and typecheck
pnpm test                 # JavaScript/TypeScript tests
pnpm test:rust            # Rust tests
```

- **Toolchain:** Pinned in [.tool-versions](./.tool-versions) (Node.js 26.11.1, pnpm 12.11.2, Rust 1.99.0).
- **Local provider config:** Copy `.env.development.example` to `.env.development.local` to test Linear OAuth and Telegram locally (run only one Telegram-enabled instance at a time).
- **Releases:** Managed through the repository's `distribution.*` tokens in [woof.config.json](./woof.config.json) using local woof secrets.
- **Technical docs:** Architecture and domain documentation live in [.agents/docs/index.md](./.agents/docs/index.md).
