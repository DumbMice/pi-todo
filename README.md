# @dumbmice/pi-todo

[![npm version](https://img.shields.io/npm/v/@dumbmice/pi-todo)](https://www.npmjs.com/package/@dumbmice/pi-todo)
[![tests](https://github.com/DumbMice/pi-todo/actions/workflows/test.yml/badge.svg)](https://github.com/DumbMice/pi-todo/actions/workflows/test.yml)
[![pi 1.12.0 tested](https://img.shields.io/badge/pi-1.12.0%20tested-8250df)](https://pi.dev)
[![Node.js 22.19.0 or newer](https://img.shields.io/badge/Node.js-%3E%3D22.19.0-43853d?logo=nodedotjs&logoColor=white)](https://nodejs.org/)

A task list for the [pi coding agent](https://pi.dev). **You see what just finished. The agent sees what’s still open.**

![The pi-todo widget in Alacritty, with two open tasks and two completed since the latest request](docs/widget.png)

Checkmarks stay on screen until your next request, even after the last task finishes. The agent’s default `list` call skips completed work. In a session with 314 completed tasks and three open ones, that means **3 rows instead of 317**.

## Quick start

If you use `rpiv-todo` or another extension that registers `todo`, disable it in `pi config` first. Back up important sessions before [switching tools](#legacy-sessions).

```sh
pi install npm:@dumbmice/pi-todo
```

Start a new session or run `/reload`. Try this prompt:

```text
Use the todo tool to track two tasks: read the README and check the test scripts
in package.json. Mark each one complete as you go. Don't change any files.
```

When pi finishes, look for two checkmarks above the editor. Run `/todos` to see both completed tasks. Run `/todos open` to confirm nothing remains. Send another message and the checkmarks disappear. `/todos all` still shows the history.

To try it without installing, use a temporary session that skips your configured extensions:

```sh
pi --no-extensions -e npm:@dumbmice/pi-todo --no-session
```

## Choosing a todo extension

| | `rpiv-todo` 2.16.0 | `pi-todo` |
| --- | --- | --- |
| Default `list` | All tasks except deleted ones | Pending and in-progress tasks |
| Get only open tasks | Filter each status separately | One `list` call |
| Get completed tasks | `status: "completed"` | `status: "completed"` |
| Get all non-deleted tasks | `list` | `list` with `includeCompleted: true` |

[pi-todo-loop](https://github.com/DumbMice/pi-todo-loop) is a separate, optional extension. `pi-todo` tracks work. `pi-todo-loop` asks the agent to continue when it stops with unfinished tasks. Install **one** task list alongside the loop.

## Commands

| Command | What it does |
| --- | --- |
| `/todos` | Show all open tasks and everything completed since your latest request. |
| `/todos open` | Show only unfinished tasks. |
| `/todos all` | Include earlier completions on this branch. |
| `/todos toggle` | Collapse or expand the widget above the editor. |
| `/todos import` | Adopt a legacy list after a [migration warning](#legacy-sessions). |

The widget shows up to four open tasks and the three most recent completions, newest first. `▶` marks active work, `○` pending tasks, `◇` tasks waiting on prerequisites, and `✓` completed work. IDs after `←` identify prerequisites.

The collapsed view keeps the first active task visible. Below 36 columns the widget hides the ID column and, while work is open, the completed count. These display limits do not affect `/todos` or the agent’s tool results.

## Agent tool

`todo` supports `create`, `update`, `list`, `get`, `delete`, and `clear`. The agent can create a batch, update individual tasks, and retrieve notes after compaction.

| Tool arguments | Result |
| --- | --- |
| `{"action":"list"}` | Pending and in-progress tasks |
| `{"action":"list","status":"pending"}` | Pending tasks only |
| `{"action":"list","status":"completed"}` | Completed tasks only |
| `{"action":"list","includeCompleted":true}` | All tasks except deleted ones |
| `{"action":"get","id":1}` | One task with its description, metadata, and dependencies |

<details>
<summary>Examples: create tasks, add a dependency, and save progress</summary>

Create the tasks together:

```json
{"action":"create","tasks":[{"subject":"Reproduce the issue"},{"subject":"Verify the fix"}]}
```

Use the IDs pi returns. If they are `#1` and `#2`, make the second task wait for the first:

```json
{"action":"update","id":2,"addBlockedBy":[1]}
```

Set `blockedBy` at creation when you already know the prerequisite IDs. Use `removeBlockedBy` to remove a dependency. The tool rejects cycles and prevents starting blocked tasks.

```json
{"action":"update","id":1,"status":"in_progress","activeForm":"Reproducing the issue"}
```

```json
{"action":"update","id":1,"status":"completed","description":"Reproduced on a saved fork.","metadata":{"test":"test/extension.test.ts"}}
```

Completing `#1` releases `#2`. The notes remain available through `get` without appearing in every `list` result.

</details>

<details>
<summary>History filters and deletion</summary>

`includeDeleted` and `includeCompleted` work independently. An explicit `status` overrides both flags. Use `status: "open"` for pending and in-progress tasks or `status: "deleted"` for deleted records only.

`delete` removes one task from the visible list. `clear` removes all of them. Both retain the records and remove dependency links to and from deleted tasks in the current snapshot. `get` can still retrieve deleted records by ID.

</details>

## Session state

Tasks survive reloads, tree navigation, and compaction. Each change saves a full snapshot on the current branch in the `rpiv-todo-state` format that `pi-todo-loop` 0.4.4 reads. The snapshot stays out of the model’s tool response. **Saved session files still grow with task history.**

A fork starts with its own list. When pi copies a parent’s `pi-todo` entries, the extension writes an empty snapshot so the loop also sees an empty list. Text already copied into the conversation remains visible.

### Legacy sessions

`rpiv-todo` snapshots lack session IDs. Ordinary saved sessions keep their tasks. Importing history does not mark old completions as recent.

If an in-memory session starts with a legacy snapshot that may belong to its parent, the widget starts empty and pi warns you. Run `/todos import` **before changing the list** to adopt the snapshot and preserve its IDs. Import cannot overwrite newer work.

<details>
<summary>How pi-todo recognizes inherited legacy tasks</summary>

The extension masks copied records on a fork event and remembers the inherited branch during tree navigation. For a saved fork with a parent but no recorded boundary, or an in-memory session without parent information, it treats legacy snapshots dated at or before the session header as inherited. Clock skew can make a copied record look local. A local write in the same millisecond as the fork can look inherited.

</details>

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| pi reports a `todo` tool conflict | Disable the other task list in `pi config`, then run `/reload`. |
| The widget is empty | Run `/todos all`. Older completions remain in history. The widget appears only in interactive terminal sessions. |
| Checkmarks disappeared | A new user message starts a fresh view. Automatic loop reminders and compaction preserve recent completions. |
| The agent stopped with tasks open | Check `/todos open`. For automatic continuation, install `pi-todo-loop` and check `/todoloop`. |

## Uninstall

```sh
pi remove npm:@dumbmice/pi-todo
```

Run `/reload`. Existing session files retain their task history.

## Development

See the [changelog](CHANGELOG.md) for release notes. Tested with pi 1.12.0. Node.js 22.19.0 or newer is required for the pinned pi release.

```sh
npm ci
npm test
npm run typecheck
npm pack --dry-run
```
