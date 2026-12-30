# Changelog

## [Unreleased] (`feature/goals`)

- The model sees the same task and goal fields with shorter parameter schemas. The extension enforces ID bounds and nonempty inputs locally before reading or saving state.
- `goal create` now accepts optional `tasks` drafts just like `todo create`. It saves the goal and all pending tasks in one atomic snapshot and returns their global task IDs.
- `todo update` with `status: "completed"` and `startNextId` completes an unblocked open task and starts a pending task in the current scope. It checks the next task after releasing dependencies. If either step fails, neither change is saved.

## [0.1.0] - 2026-12-30

First regular release of `@dumbmice/pi-todo` for pi.

- The agent sees pending and in-progress tasks by default. It can request history and task details separately.
- The terminal widget keeps recent completions visible until the next user request. Use `/todos`, `/todos open`, `/todos all`, and `/todos toggle` to switch views.
- Task notes, dependencies, and progress survive compaction. Forked sessions start with independent lists.
- The package works with `@dumbmice/pi-todo-loop`. Disable other extensions that register `todo` before installing.

```sh
pi install npm:@dumbmice/pi-todo
```

## [0.0.1] - 2026-12-30

Bootstrap preview for npm registration.
