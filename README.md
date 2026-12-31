# @dumbmice/pi-todo

[![npm version](https://img.shields.io/npm/v/@dumbmice/pi-todo)](https://www.npmjs.com/package/@dumbmice/pi-todo)
[![tests](https://github.com/DumbMice/pi-todo/actions/workflows/test.yml/badge.svg)](https://github.com/DumbMice/pi-todo/actions/workflows/test.yml)
[![pi 1.12.0 tested](https://img.shields.io/badge/pi-1.12.0%20tested-8250df)](https://pi.dev)
[![Node.js 22.19.0 or newer](https://img.shields.io/badge/Node.js-%3E%3D22.19.0-43853d?logo=nodedotjs&logoColor=white)](https://nodejs.org/)

Track **persistent goals and todos** in the [pi coding agent](https://pi.dev). See the current goal, acceptance criteria and task progress in your terminal. The agent’s default task list returns only open work.

![Goal details and task widget in Alacritty. Export CSV is 2/4 complete. Testing quoted fields is active and publishing examples depends on it.](https://raw.githubusercontent.com/DumbMice/pi-todo/main/docs/goal.png)

Use `/goals 2` to inspect goal #2 above. Press **Alt+G** to preview up to five unfinished goals without switching the active goal.

![Goals overview in Alacritty. Export CSV is active at 2/4 and Check imports is paused at 0/1.](https://raw.githubusercontent.com/DumbMice/pi-todo/main/docs/goals.png)

## Quick start

For automatic continuation and verification prompts, we recommend pairing `pi-todo` with [pi-todo-loop](https://github.com/DumbMice/pi-todo-loop). Install the loop first. If you only want tracking, install just `pi-todo`.

```sh
pi install npm:@dumbmice/pi-todo-loop
pi install npm:@dumbmice/pi-todo
```

Use **one** task manager. If another extension such as `rpiv-todo` registers `todo`, disable it in `pi config` first. Back up important sessions before [switching tools](#legacy-sessions). Goals require `pi-todo` 0.2.0 or later. If you use the loop, upgrade it to 0.5.0 or later before creating goals.

Start a new session or run `/reload`. Try this prompt:

```text
Create a goal to verify the CSV export. The acceptance criteria are that quotes
round-trip and the test suite passes. Track the steps with todo. Save your
findings in goal progress, then verify each criterion before completing the goal.
```

Run `/goals` to find the goal ID. For example, `/goals 2` shows goal #2. When all tasks are done, the widget shows **verification pending** until the agent closes the goal or changes its status. If the agent stops at this point, the optional loop prompts it to check the criteria. `/todoloop` shows `phase: goal verification`.

## Persistent goals

Use standalone todos for routine work. Use a goal when the work spans requests, needs approval or has acceptance criteria. A goal is an objective, independent of any one user message. Only one goal can be active. New todos belong to it automatically. With no active goal the tool and loop return to standalone work, including any unfinished standalone tasks. A paused or blocked goal needs explicit resumption. Closing a goal never activates another goal automatically.

| Action | Example |
| --- | --- |
| Start an objective | `goal({action:"create", subject:"Export CSV", acceptanceCriteria:["Quotes round-trip", "Tests pass"]})` |
| Read the objective and progress | `goal({action:"get"})` |
| Save a checkpoint | `goal({action:"update", progress:"Fixture added. Run the round-trip test next."})` |
| Pause or wait | `goal({action:"pause"})` or `goal({action:"block", reason:"Need a fixture"})` |
| Return to a goal | `goal({action:"resume", id:1})` |
| Verify and finish | `goal({action:"complete", evidence:"The quoted CSV fixture round-tripped and 12 tests passed."})` |
| Archive without success | `goal({action:"cancel", reason:"User withdrew the request"})` |

If you know the first steps, pass the same task drafts as `todo create` in the optional `tasks` array. `goal create` saves the goal and all its pending tasks in one snapshot and returns their global task IDs. If any draft is invalid, nothing is saved.

```js
goal({
  action: "create", subject: "Export CSV",
  acceptanceCriteria: ["Quotes round-trip", "Tests pass"],
  tasks: [{subject: "Add a quoted CSV fixture"}, {subject: "Run the tests"}]
})
```

If the returned IDs are `#7` and `#8`, finish the fixture and start the tests in one call:

```js
todo({action: "update", id: 7, status: "completed", startNextId: 8})
```

Both tasks must be in the current scope (the active goal or standalone work). Task `#7` must be open and unblocked. The tool releases dependencies on `#7` before checking that `#8` is pending and unblocked, so `#8` can depend on `#7`. Either both changes are saved in one snapshot or neither is saved.

Task IDs stay unique across goals. `todo list` and `todo get` accept `goalId` to inspect another goal or `0` for standalone tasks. Writes, dependencies and `clear` stay inside the current scope. Use `goal list` with `includeClosed: true` for closed goals. Cancelling a paused goal by ID leaves the active goal unchanged.

An active goal with no tasks also starts in verification. Completion requires zero open tasks and nonempty evidence. **The tool does not check whether the evidence is true.** Blocking a goal requires an explicit resume. `todo_loop_block` instead suspends continuation temporarily without changing the goal’s status.

Enable `todo`, `goal` and `todo_loop_block` for automatic goal continuation. Upgrade the loop first. An older loop can continue paused tasks and miss goal verification. An older task manager can drop goal records when writing tasks. Back up sessions before switching versions. If a session reports invalid goal state, restore a backup or use `/tree` to return to the last consistent snapshot with both goal-aware extensions loaded.

## Standalone tasks

![Standalone task widget in Alacritty, with two open tasks and two recent completions](https://raw.githubusercontent.com/DumbMice/pi-todo/main/docs/widget.png)

Checkmarks stay visible until your next request or a change of scope. The agent’s default `list` call skips completed work. With 314 completed tasks and three open ones, that means **3 rows instead of 317**.

With no active goal, try this prompt:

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
| Persistent goals and acceptance criteria | No | Yes |
| Default `list` | All tasks except deleted ones | Pending and in-progress tasks |
| Get only open tasks | Filter each status separately | One `list` call |
| Get completed tasks | `status: "completed"` | `status: "completed"` |
| Get all non-deleted tasks | `list` | `list` with `includeCompleted: true` |

[pi-todo-loop](https://github.com/DumbMice/pi-todo-loop) is a separate, optional extension. `pi-todo` tracks work. `pi-todo-loop` asks the agent to continue when it stops with unfinished tasks. Install **one** task list alongside the loop.

## Switch widget views

Press **Alt+G** to switch between the active goal’s indented tasks and an overview of up to five unfinished goals. The overview shows the active goal first, then paused or blocked goals. The header shows the key and the view it opens when space permits. Switching views does not switch goals or change task state. Without an active goal, the task view shows standalone work.

`/todo view`, `/todos view` and `/goals toggle` perform the same switch. `/todo toggle` still collapses or expands the task widget. From the overview it returns to expanded tasks.

To rebind the key, set `viewKey` in `~/.pi/agent/pi-todo.json` (or `$PI_CODING_AGENT_DIR/pi-todo.json`) and run `/reload`:

```json
{ "viewKey": "alt+t" }
```

Use a letter or digit with `alt`, `ctrl` or `super`, optionally with `shift`, or a function key `f1`–`f12`. Choose a free binding supported by your terminal. `ctrl+h`, `ctrl+i`, `ctrl+j` and `ctrl+m` are reserved for Backspace, Tab, newline and Enter. Set `"viewKey": "off"` to use commands only. If the file is missing, the default is `alt+g`. Invalid bindings fall back to that default with a warning.

The header shows the configured binding. Modifiers are normalized to pi’s default order (`shift`, `ctrl`, `alt`, `super`). Check custom bindings for equivalent combinations in other orders. Pi can skip registration if a valid key is reserved for another action, such as `ctrl+g` for the external editor. In that case, use `/todo view`, check `/hotkeys` for conflicts, and choose a different key.

## Commands

`/todo` and `/todos` are aliases. Type either command followed by a space to see suggestions. Press Tab to complete a filter and Enter to run it. `/goals` also suggests goal IDs and resumable goals. The terminal groups `/todo all` by goal and uses the active theme. The agent still receives plain text.

| Command | What it does |
| --- | --- |
| `/goals` | List unfinished goals. |
| `/goals all` | Include completed and cancelled goals. |
| `/goals 2` | Show goal #2, including its criteria and any saved progress or evidence. |
| `/goals pause` | Pause the active goal while pi is idle. Standalone work can continue. |
| `/goals resume 2` | Resume paused or blocked goal #2 while pi is idle and no other goal is active. |
| `/goals toggle` | Switch views without changing the active goal. |
| `/todos` | Show open tasks and recent completions in the current scope. |
| `/todos open` | Show only unfinished tasks. |
| `/todos all` | Show non-deleted tasks from all scopes, grouped by goal. Use `/goals all` to include empty goals. |
| `/todos active` | Show in-progress tasks in the current scope. |
| `/todos pending` | Show waiting tasks, including ones with prerequisites. |
| `/todos blocked` | Show tasks waiting on prerequisites. |
| `/todos completed` | Show completed tasks in the current scope. |
| `/todos view` | Switch between the task list and the goals overview. |
| `/todos toggle` | Collapse or expand the widget above the editor. |
| `/todos import` | Adopt a legacy list after a [migration warning](#legacy-sessions). |
| `/todos dismiss` | Decline a pending legacy import and start empty. |

The widget shows up to four open tasks and the three most recent completions, newest first. `▶` marks active work, `○` pending tasks, `◇` tasks waiting on prerequisites, and `✓` completed work. IDs after `←` identify prerequisites.

The collapsed view keeps the first active task visible. Below 36 columns the widget hides the ID column and the standalone completed count while work is open. Goal headings retain their progress fraction when space permits. These display limits do not affect `/todos` or the agent’s tool results.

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

`delete` removes one task from the visible list. `clear` removes all tasks in the current scope. Both retain the records and remove dependency links to and from deleted tasks in the current snapshot. `get` can still retrieve deleted records by ID.

</details>

## Session state

Tasks survive reloads, tree navigation, and compaction. Each change saves a full snapshot on the current branch in the `rpiv-todo-state` format. Only a goal-aware loop understands goal membership. The snapshot stays out of the model’s tool response. **Saved session files still grow with task history.**

A fork starts with its own list. When pi copies a parent’s `pi-todo` entries, the extension writes an empty snapshot so the loop also sees an empty list. New snapshots record the session ID and parent-session boundary so even a saved fork reusing the same ID stays separate. Text already copied into the conversation remains visible.

### Legacy sessions

`rpiv-todo` snapshots lack session IDs. Ordinary saved sessions keep their tasks. Importing history does not mark old completions as recent. A newer task-only result can update a goal snapshot without resetting its goals or ID counters. The extension refuses to overwrite conflicting goal membership.

If an in-memory session starts with a legacy snapshot that may belong to its parent, the widget starts empty and pi warns you. Run `/todos import` **before changing the list** to adopt the snapshot and preserve its IDs. Import cannot overwrite newer work. Before creating a goal, resolve a pending import while idle with `/todos import` or `/todos dismiss`.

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
# Requires the sibling pi-todo-loop checkout (v0.5.0 or later). Uses a scripted provider.
node test/integration/goals.mjs
```
