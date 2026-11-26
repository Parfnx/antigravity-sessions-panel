# Antigravity Sessions Panel

Standalone `Sessions` button in the Antigravity left sidebar for searching, exporting conversations to Markdown, and deleting stale Cascade trajectories.

## Features
- Lists all Cascade sessions (`GetAllCascadeTrajectories`) sorted by last activity, with live search filtering.
- One-click **Export to Markdown** (`GetCascadeTrajectory` + `ConvertTrajectoryToMarkdown`) — saves directly into `~/.gemini/antigravity/exports/` and opens the file.
- Safe two-step confirmation delete (`DeleteCascadeTrajectory`) to clear clutter or test chats.
- Theme-adaptive UI; compatible with `antigravity-mod-manager` and all sibling sidebar panels.

## Requirements
- Windows 10/11
- Python 3
- Node.js (`node --check`)

## Install
```powershell
git clone https://github.com/Parfnx/antigravity-sessions-panel.git
cd antigravity-sessions-panel
powershell -ExecutionPolicy Bypass -File .\apply.ps1
```

## Rollback
```powershell
powershell -ExecutionPolicy Bypass -File .\unpatch.ps1
```
