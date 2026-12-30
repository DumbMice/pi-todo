import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JsonValue } from "@earendil-works/pi-ai";
import { SessionManager, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Value } from "typebox/value";
import todo from "../src/index.ts";
import type { taskWidget } from "../src/widget.ts";

import { viewBinding, type ViewBinding } from "../src/shortcut.ts";

function load(manager = SessionManager.inMemory(), reason = "startup", binding: ViewBinding = { key: "alt+g", label: "Alt+G" }) {
	const tools: Record<string, any> = {};
	const commands: Record<string, any> = {};
	const shortcuts: Record<string, any> = {};
	let widget: string[] | undefined;
	let notice = "";
	const hooks: Record<string, (event: object, ctx: object) => void> = {};
	let idle = true;
	const ctx = { sessionManager: manager, mode: "tui", isIdle: () => idle, ui: {
		notify: (text: string) => { notice = text; },
		setWidget: (_: string, factory: ReturnType<typeof taskWidget>) => {
			widget = factory?.(null, { fg: (_, s) => s, bold: s => s }).render(90);
		},
	} };
	const api: Pick<ExtensionAPI, "registerTool" | "registerCommand" | "registerShortcut" | "on" | "appendEntry"> = {
		registerTool: t => { tools[t.name] = t; },
		registerCommand: (name, c) => { commands[name] = c; },
		registerShortcut: (name, shortcut) => { shortcuts[name] = shortcut; },
		on: (event: string, handler: any) => { hooks[event] = handler; return () => { delete hooks[event]; }; },
		appendEntry: (key, data) => manager.appendCustomEntry(key, data),
	};
	todo(api as ExtensionAPI, binding);
	hooks.session_start({ reason }, ctx);
	const tool = tools.todo;
	const command = commands.todos;
	assert.equal(tool.name, "todo");
	assert.equal(tools.goal.name, "goal");
	return {
		manager, widget: () => widget, toggle: () => command.handler("toggle", ctx),
		parameters: { todo: tool.parameters, goal: tools.goal.parameters },
		switchView: (key = "alt+g") => shortcuts[key].handler(ctx),
		keys: Object.keys(shortcuts),
		setIdle(value: boolean) { idle = value; },
		tree: () => hooks.session_tree({}, ctx),
		request() {
			const message = { role: "user" as const, content: "Continue", timestamp: Date.now() };
			hooks.message_start({ message }, ctx);
			return manager.appendMessage(message);
		},
		complete(name: string, prefix: string) {
			return commands[name].getArgumentCompletions(prefix)?.map((item: { value: string }) => item.value) ?? [];
		},
		async goals(args = "") { await commands.goals.handler(args, ctx); return notice; },
		async goal(action: string, args = {}) {
			const result = await tools.goal.execute("call", { action, ...args }, undefined, undefined, ctx);
			assert.deepEqual(result.details, { action });
			return result.content[0].text as string;
		},
		async show(args = "") { await command.handler(args, ctx); return notice; },
		adopt: () => command.handler("import", ctx),
		async call(action: string, args = {}) {
			const result = await tool.execute("call", { action, ...args }, undefined, undefined, ctx);
			assert.deepEqual(result.details, { action });
			return result.content[0].text as string;
		},
	};
}

test("317 legacy tasks produce only three open rows without copying snapshots on read", async t => {
	t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
	const manager = SessionManager.inMemory();
	t.mock.timers.tick(10);
	const tasks = Array.from({ length: 317 }, (_, i) => ({ id: i + 1, subject: `Task ${i + 1}`,
		status: i < 314 ? "completed" : i === 314 ? "in_progress" : "pending" }));
	manager.appendCustomEntry("rpiv-todo-state", { tasks, nextId: 318 });
	const h = load(manager);
	const text = await h.call("list");
	assert.equal(text.split("\n").length, 3);
	assert.match(text, /#315/);
	assert.doesNotMatch(text, /completed/);
	assert.equal((await h.call("list", { includeCompleted: true })).split("\n").length, 317);
	assert.equal(manager.getBranch().length, 1);
	assert.ok(h.widget()?.length === 4);
	await h.toggle();
	assert.equal(h.widget()?.length, 1);
	const reply = await h.call("update", { id: 315, status: "completed" });
	assert.doesNotMatch(reply, /#314|#316/);
	const entry = manager.getLeafEntry();
	assert.ok(entry?.type === "custom" && entry.customType === "rpiv-todo-state");
	assert.equal((entry.data as any).tasks[314].status, "completed");
});

test("reload and compaction retain state, tree navigation restores it, and fork masks it for the loop", async () => {
	const h = load();
	await h.call("create", { subject: "Parent task" });
	const first = h.manager.getLeafId()!;
	h.manager.appendCompaction("summary", null, 1000);
	assert.match(await load(h.manager).call("list"), /Parent task/);
	await h.call("update", { id: 1, status: "completed" });
	assert.equal(h.widget(), undefined);
	h.manager.branch(first);
	h.tree();
	assert.match(h.widget()!.join(" "), /Parent task/);
	h.manager.createBranchedSession(first);
	const child = load(h.manager);
	const mask = h.manager.getLeafEntry();
	assert.ok(mask?.type === "custom" && mask.customType === "rpiv-todo-state");
	assert.deepEqual((mask.data as any).tasks, []);
	await child.call("create", { subject: "Child task" });
	const text = await child.call("list");
	assert.match(text, /Child task/);
	assert.doesNotMatch(text, /Parent task/);
});

test("invalid snapshots never fall back to an older list or persist a replacement", async () => {
	for (const tasks of [null, {}, ...[0, 1, 2].map(ref => [{ id: 1, subject: "A", status: "pending", blockedBy: [ref] }])]) {
		const h = load();
		await h.call("create", { subject: "Old list" });
		const bad = h.manager.appendCustomEntry("rpiv-todo-state", { tasks });
		await assert.rejects(h.call("list"), /Invalid todo snapshot/);
		await assert.rejects(h.call("create", { subject: "New" }), /Invalid todo snapshot/);
		assert.equal(h.manager.getLeafId(), bad);
	}
});

test("a same-millisecond legacy fork stays empty even on navigation back before the mask", async t => {
	t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
	const manager = SessionManager.inMemory();
	const inherited = manager.appendCustomEntry("rpiv-todo-state", { tasks: [{ id: 1, subject: "Parent", status: "pending" }] });
	manager.createBranchedSession(inherited);
	const h = load(manager, "fork");
	assert.notEqual(manager.getLeafId(), inherited);
	assert.equal(await h.call("list"), "No matching tasks");
	manager.branch(inherited);
	h.tree();
	assert.notEqual(manager.getLeafId(), inherited);
	assert.equal(await h.call("list"), "No matching tasks");
});

function appendResult(manager: SessionManager, details: JsonValue) {
	return manager.appendMessage({ role: "toolResult", toolName: "todo", toolCallId: "test",
		content: [], isError: false, timestamp: Date.now(), details });
}

test("fork events, saved parent headers and prior masks isolate corrupt unowned snapshots", async t => {
	t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
	const dir = mkdtempSync(join(tmpdir(), "pi-todo-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	for (const saved of [false, true]) {
		for (const bad of [{ tasks: null }, { tasks: [], goals: [null] }, { tasks: [], goals: [], sessionId: "" }]) {
			const manager = saved ? SessionManager.create(dir, dir) : SessionManager.inMemory();
			const parent = manager.appendCustomEntry("rpiv-todo-state", bad);
			if (bad.goals) appendResult(manager, { tasks: bad.sessionId === "" ? [] : null });
			manager.createBranchedSession(manager.getLeafId()!);
			const h = load(manager, saved ? "startup" : "fork");
			assert.equal(await h.call("list"), "No matching tasks");
			assert.equal(await h.show("import"), "No legacy list awaiting import.");
			manager.branch(parent);
			h.tree();
			const mask = manager.getLeafEntry();
			assert.ok(mask?.type === "custom");
			assert.deepEqual(mask.data, { sessionId: manager.getSessionId(), parentSession: manager.getHeader()?.parentSession ?? null, tasks: [], nextId: 1, forkMask: true });
			assert.equal(await h.call("create", { subject: "Child" }), "Created #1");
		}
	}
});

test("local and ambiguous corrupt snapshots fail validation without a fork mask", t => {
	t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
	for (const owned of [false, true]) {
		const manager = SessionManager.inMemory();
		manager.appendCustomEntry("rpiv-todo-state", { tasks: [], goals: [], ...(owned ? { sessionId: manager.getSessionId() } : {}) });
		appendResult(manager, { tasks: null });
		const leaf = appendResult(manager, { tasks: [] });
		assert.throws(() => load(manager, "startup"), /Invalid todo snapshot/);
		assert.equal(manager.getLeafId(), leaf);
	}
});

test("an incomplete legacy result cannot roll back to an older snapshot", async () => {
	const h = load();
	await h.call("create", { subject: "Old" });
	appendResult(h.manager, { action: "create" });
	assert.match(await h.call("list"), /Old/);
	const bad = appendResult(h.manager, { nextId: 20 });
	await assert.rejects(h.call("list"), /Invalid todo snapshot/);
	await assert.rejects(h.call("create", { subject: "New" }), /Invalid todo snapshot/);
	assert.equal(h.manager.getLeafId(), bad);
});

test("a restored dependency cannot target a deleted task", async () => {
	const h = load();
	h.manager.appendCustomEntry("rpiv-todo-state", { tasks: [
		{ id: 1, subject: "Pending", status: "pending", blockedBy: [2] },
		{ id: 2, subject: "Gone", status: "deleted" },
	] });
	await assert.rejects(h.call("list"), /Invalid todo snapshot/);
});

test("in-memory startup masks an unmarked fork, and import cannot overwrite new work", async t => {
	t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
	const manager = SessionManager.inMemory();
	const id = manager.appendCustomEntry("rpiv-todo-state", { tasks: [{ id: 1, subject: "Parent", status: "pending" }] });
	manager.createBranchedSession(id);
	const child = load(manager);
	assert.equal(await child.call("list"), "No matching tasks");
	assert.equal(await child.call("create", { subject: "Child" }), "Created #1");
	await child.adopt();
	assert.equal(await child.call("list"), "[pending] #1 Child");
});

test("an ambiguous in-memory list can be explicitly imported after reload", async t => {
	t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
	const manager = SessionManager.inMemory();
	manager.appendCustomEntry("rpiv-todo-state", { tasks: [{ id: 1, subject: "Legacy", status: "pending" }], nextId: 10 });
	assert.equal(await load(manager).call("list"), "No matching tasks");
	const h = load(manager);
	await h.adopt();
	assert.match(await h.call("list"), /Legacy/);
	assert.equal(await h.call("create", { subject: "Next" }), "Created #10");
});

test("saved local legacy timestamp ties preserve tasks and nextId through an update and reload", async t => {
	t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
	const dir = mkdtempSync(join(tmpdir(), "pi-todo-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const manager = SessionManager.create(dir, dir);
	manager.appendCustomEntry("rpiv-todo-state", { tasks: [{ id: 1, subject: "First", status: "pending" }], nextId: 10 });
	await load(manager).call("update", { id: 1, status: "completed" });
	assert.equal(await load(manager).call("create", { subject: "Next" }), "Created #10");
});

test("only UI shows completions from the current request, even after compaction and reload", async () => {
	const h = load();
	h.request();
	await h.call("create", { tasks: [{ subject: "Old" }, { subject: "New" }] });
	await h.call("update", { id: 1, status: "completed" });
	assert.match(h.widget()!.join(" "), /✓ #1 +Old/);
	h.request();
	assert.doesNotMatch(h.widget()!.join(" "), /Old|done/);
	await h.call("update", { id: 1, status: "completed", description: "Edit only" });
	await h.call("update", { id: 2, status: "completed" });
	const leaf = h.manager.getLeafId()!;
	h.manager.appendCustomEntry("loop-continuation", {});
	h.manager.appendCompaction("summary", null, 1000);
	const resumed = load(h.manager);
	assert.match(resumed.widget()!.join(" "), /✓ #2 +New/);
	assert.doesNotMatch(await resumed.show(), /Old/);
	assert.match(await resumed.show(), /New/);
	assert.match(await resumed.show("all"), /Old/);
	assert.equal(await resumed.show("open"), "No matching tasks");
	assert.equal(await resumed.call("list"), "No matching tasks");
	resumed.request();
	assert.equal(resumed.widget(), undefined);
	h.manager.branch(leaf);
	resumed.tree();
	assert.match(resumed.widget()!.join(" "), /✓ #2 +New/);
	await resumed.call("update", { id: 2, status: "pending" });
	assert.doesNotMatch(resumed.widget()!.join(" "), /✓/);
});

test("recent rows are capped and newest first without losing open rows", async () => {
	const h = load();
	h.request();
	await h.call("create", { tasks: Array.from({ length: 8 }, (_, i) => ({ subject: `Task ${i+1}` })) });
	for (const id of [4, 2, 1, 3]) await h.call("update", { id, status: "completed" });
	const rows = h.widget()!;
	assert.equal(rows.length, 9);
	assert.match(rows[4], /Task 8/);
	assert.match(rows[5], /Task 3/);
	assert.doesNotMatch(rows.join(" "), /Task 4/);
	assert.match(await h.show(), /Task 4/);
});

const objective = { subject: "Export CSV", acceptanceCriteria: ["Quotes round-trip", "Tests pass"] };

test("newer todo results update tasks without replacing custom goals, ownership or reserved IDs", async t => {
	t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
	const manager = SessionManager.inMemory();
	const goal = { ...objective, status: "active", id: 1, progress: "Saved" };
	const task = { id: 1, goalId: 1, subject: "Original", status: "pending" };
	manager.appendCustomEntry("rpiv-todo-state", { sessionId: manager.getSessionId(), goals: [goal], nextGoalId: 12,
		tasks: [task, { id: 2, subject: "Standalone", status: "pending" }], nextId: 20 });
	appendResult(manager, { tasks: [task] });
	manager.appendCompaction("summary", null, 1000);
	appendResult(manager, { tasks: [{ ...task, status: "completed" }, { ...task, id: 3, subject: "Latest" }], nextId: 4 });
	const leaf = appendResult(manager, { action: "list" });
	const h = load(manager);
	assert.equal(await h.call("list"), "[pending] #3 Latest");
	assert.equal(await h.call("list", { goalId: 0 }), "No matching tasks");
	assert.deepEqual(JSON.parse(await h.goal("get")), { ...goal, done: 1, total: 2 });
	assert.equal(manager.getLeafId(), leaf);
	assert.equal(await h.call("create", { subject: "Next" }), "Created #20");
	await load(manager).goal("pause");
	assert.equal(await h.goal("create", objective), "Created active goal #12");
});

test("every result since an empty goal array reserves IDs, including through an ambiguous import", async t => {
	t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
	const manager = SessionManager.inMemory();
	const base = manager.appendCustomEntry("rpiv-todo-state", { tasks: [], goals: [] });
	appendResult(manager, { tasks: [{ id: 30, subject: "Temporary", status: "pending" }], nextGoalId: 9 });
	appendResult(manager, { action: "clear" });
	appendResult(manager, { tasks: [], nextId: 12, nextGoalId: 4 });
	assert.equal(await load(manager).call("list"), "No matching tasks");
	const h = load(manager);
	await h.adopt();
	assert.equal(await h.call("create", { subject: "Next" }), "Created #31");
	assert.equal(await h.goal("create", objective), "Created active goal #9");
	manager.branch(base);
	h.tree();
	assert.match(await h.show("import"), /Imported legacy tasks/);
});

test("an exhausted task ID reservation survives omission, save and reload", async () => {
	const h = load();
	await h.goal("create", objective);
	appendResult(h.manager, { tasks: [{ id: Number.MAX_SAFE_INTEGER, subject: "Last", status: "pending" }] });
	appendResult(h.manager, { tasks: [] });
	await h.goal("update", { progress: "Saved" });
	await assert.rejects(load(h.manager).call("create", { subject: "Another" }), /No task IDs/);
});

test("completed legacy prerequisites do not block a handoff", async () => {
	const h = load();
	const tasks = [{ id: 1, subject: "First", status: "completed" },
		{ id: 2, subject: "Second", status: "pending", blockedBy: [1] },
		{ id: 3, subject: "Third", status: "pending", blockedBy: [1, 2] }];
	h.manager.appendCustomEntry("rpiv-todo-state", { tasks, sessionId: h.manager.getSessionId() });
	assert.doesNotMatch(await h.show("blocked"), /Second/);
	await h.call("update", { id: 2, status: "completed", startNextId: 3 });
	assert.equal(await h.call("list"), "[in_progress] #3 Third");
	assert.deepEqual(tasks[1].blockedBy, [1]);
});

test("intermediate invalid snapshots and scope changes cannot be hidden by later task results", async () => {
	const goals = [{ ...objective, id: 1, status: "active" }];
	const task = { id: 7, subject: "New", status: "pending" };
	const linked = { ...task, goalId: 1 };
	const histories: JsonValue[][] = [
		[{ tasks: [linked] }, { tasks: [task] }],
		[{ tasks: [linked] }, { tasks: [] }, { tasks: [linked] }],
		[{ tasks: [task] }, { tasks: [linked] }],
		[{ tasks: [task] }, { tasks: [] }, { tasks: [linked] }],
		[{ tasks: [], goals: [] }, { tasks: [] }],
		[{ goals }, { tasks: [] }],
		[{ nextGoalId: 7 }, { tasks: [] }],
	];
	for (const results of histories) {
		const h = load();
		h.manager.appendCustomEntry("rpiv-todo-state", { sessionId: h.manager.getSessionId(), goals, tasks: [] });
		for (const details of results) appendResult(h.manager, details);
		const leaf = appendResult(h.manager, { action: "list" });
		await assert.rejects(h.call("list"), /Invalid (goal|todo) snapshot/);
		await assert.rejects(h.goal("pause"), /Invalid (goal|todo) snapshot/);
		assert.equal(h.manager.getLeafId(), leaf);
	}
});

test("todo results cannot establish goals or linked tasks without a goal-aware custom snapshot", async () => {
	const goals = [{ ...objective, id: 1, status: "active" }];
	const tasks = [{ id: 7, subject: "New", status: "pending", goalId: 1 }];
	const conflicts: JsonValue[] = [{ tasks: [], goals }, { tasks, goals }, { tasks }];
	for (const legacy of [false, true]) {
		for (const details of conflicts) {
			const h = load();
			if (legacy) h.manager.appendCustomEntry("rpiv-todo-state", { tasks: [] });
			appendResult(h.manager, details);
			await assert.rejects(h.call("list"), /Invalid goal snapshot/);
			const leaf = appendResult(h.manager, { tasks: [], sessionId: h.manager.getSessionId() });
			await assert.rejects(h.goal("create", objective), /Invalid goal snapshot/);
			assert.equal(h.manager.getLeafId(), leaf);
		}
	}
});

test("a newer task-only custom snapshot ends goal history and simple results remain latest-wins", async () => {
	const h = load();
	await h.goal("create", { ...objective, tasks: [{ subject: "Linked" }] });
	const sessionId = h.manager.getSessionId();
	const task = { id: 1, subject: "Unlinked", status: "pending" };
	h.manager.appendCustomEntry("rpiv-todo-state", { sessionId, tasks: [task] });
	assert.equal(await h.goal("list"), "No matching goals");
	assert.equal(await h.call("list"), "[pending] #1 Unlinked");
	appendResult(h.manager, { sessionId, tasks: [], nextId: 12 });
	appendResult(h.manager, { sessionId, tasks: [task], goals: [], nextId: 5 });
	assert.equal(await h.call("create", { subject: "Next" }), "Created #5");
	assert.equal(await h.goal("create", objective), "Created active goal #1");
});

test("a standalone result cannot erase an active goal with no tasks", async () => {
	const h = load();
	const goal = { ...objective, id: 1, status: "active" };
	h.manager.appendCustomEntry("rpiv-todo-state", { sessionId: h.manager.getSessionId(), goals: [goal], tasks: [] });
	const tasks = [{ id: 1, subject: "Standalone", status: "pending" }];
	appendResult(h.manager, { tasks });
	assert.equal(await h.call("list"), "No matching tasks");
	assert.match(await h.call("list", { goalId: 0 }), /Standalone/);
	appendResult(h.manager, { tasks, goals: [{ ...goal }] });
	assert.match(await h.goal("get"), /Export CSV/);
});

test("empty custom goals still reserve IDs, but legacy snapshots without goals give way to results", async t => {
	t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
	for (const legacy of [true, false]) {
		const manager = SessionManager.inMemory();
		manager.appendCustomEntry("rpiv-todo-state", { tasks: [], nextId: 15, ...(legacy ? {} : { goals: [], nextGoalId: 8 }) });
		t.mock.timers.tick(10);
		appendResult(manager, { tasks: [{ id: 1, subject: "Latest", status: "pending" }], nextId: 10, nextGoalId: 12 });
		const h = load(manager);
		if (!legacy) {
			assert.equal(await h.call("list"), "No matching tasks");
			await load(manager).adopt();
		}
		assert.match(await h.call("list"), /Latest/);
		assert.equal(await h.call("create", { subject: "Next" }), legacy ? "Created #10" : "Created #15");
		assert.equal(await h.goal("create", objective), "Created active goal #12");
	}
});

test("conflicting goal history rejects reads and writes without replacing the latest result", async () => {
	const goals = [{ ...objective, status: "active", id: 1 }, { ...objective, status: "paused", id: 2 }];
	const linked = { id: 1, subject: "Linked", status: "completed", goalId: 2 };
	const standalone = { id: 2, subject: "Standalone", status: "pending" };
	const tasks = [linked, standalone];
	const conflicts: JsonValue[] = [
		{ tasks: [standalone] }, { tasks: [{ ...standalone, id: linked.id }] }, { tasks: [{ ...linked, goalId: 1 }] },
		{ tasks: [linked, { ...standalone, goalId: 2 }] }, { tasks: [linked, { ...standalone, blockedBy: [1] }] },
		{ tasks: [...tasks, { ...linked, id: 3, goalId: 99 }] }, { tasks, goals: [] },
		{ tasks, goals: [{ ...goals[0], subject: "Replacement" }, goals[1]] },
	];
	for (const details of conflicts) {
		const h = load();
		h.manager.appendCustomEntry("rpiv-todo-state", { sessionId: h.manager.getSessionId(), goals, tasks });
		const leaf = appendResult(h.manager, details);
		await assert.rejects(h.call("list"), /Invalid goal snapshot/);
		await assert.rejects(h.call("create", { subject: "New" }), /Invalid goal snapshot/);
		await assert.rejects(h.goal("pause"), /Invalid goal snapshot/);
		assert.equal(h.manager.getLeafId(), leaf);
	}
});

test("a valid task result cannot conceal a malformed local goal snapshot", async () => {
	const h = load();
	h.manager.appendCustomEntry("rpiv-todo-state", { sessionId: h.manager.getSessionId(), tasks: [], goals: [null] });
	const leaf = appendResult(h.manager, { tasks: [] });
	await assert.rejects(h.goal("create", objective), /Invalid goal snapshot/);
	assert.equal(h.manager.getLeafId(), leaf);
});

test("foreign snapshots are masked before validating tasks or goals, even under a newer result", async () => {
	const parent = { sessionId: "parent", tasks: [{ id: 1, subject: "Parent", status: "pending" }] };
	for (const bad of [{ ...parent, tasks: null }, { ...parent, goals: [null] }]) {
		for (const source of ["custom", "result", "mixed", "malformed result", "intermediate"]) {
			const manager = SessionManager.inMemory();
			if (source === "intermediate") {
				manager.appendCustomEntry("rpiv-todo-state", { sessionId: manager.getSessionId(), goals: [], tasks: [] });
				appendResult(manager, bad);
				appendResult(manager, { tasks: [] });
			} else if (source === "result") appendResult(manager, bad);
			else manager.appendCustomEntry("rpiv-todo-state", bad);
			if (source === "mixed") appendResult(manager, { tasks: parent.tasks });
			if (source === "malformed result") appendResult(manager, { tasks: null });
			const h = load(manager);
			const mask = manager.getLeafEntry();
			assert.ok(mask?.type === "custom" && mask.customType === "rpiv-todo-state");
			assert.deepEqual(mask.data, { sessionId: manager.getSessionId(), parentSession: null, tasks: [], nextId: 1, forkMask: true });
			assert.equal(await h.call("list"), "No matching tasks");
			assert.equal(await h.show("import"), "No legacy list awaiting import.");
			assert.equal(await h.call("create", { subject: "Child" }), "Created #1");
		}
	}
});

test("advertised todo and goal parameters stay within the combined schema budget", () => {
	// Compact JSON bytes are a tokenizer-independent proxy, not a token count.
	const bytes = Object.values(load().parameters).reduce((sum, schema) => sum + Buffer.byteLength(JSON.stringify(schema)), 0);
	assert.ok(bytes <= 2050, `Review schema cost: ${bytes} bytes (formerly 2513 before compaction)`);
});

test("tool execution rejects invalid IDs before filtering or writing tasks and goals", async () => {
	const h = load();
	await h.call("create", { subject: "Standalone" });
	await h.goal("create", { ...objective, tasks: [{ subject: "Export" }] });
	const leaf = h.manager.getLeafId();
	for (const id of [0, -1, Number.MAX_SAFE_INTEGER + 1]) {
		// List would otherwise ignore id, so a missing-record lookup cannot mask a validation gap.
		await assert.rejects(h.call("list", { id }), /Invalid argument \/id/);
		await assert.rejects(h.goal("list", { id }), /Invalid argument \/id/);
		if (id !== 0) await assert.rejects(h.call("list", { goalId: id }), /Invalid argument \/goalId/);
		await assert.rejects(h.call("update", { id: 2, status: "completed", startNextId: id }), /Invalid argument \/startNextId/);
		await assert.rejects(h.call("update", { id: 2, addBlockedBy: [id] }), /Invalid argument \/addBlockedBy/);
		await assert.rejects(h.call("update", { id: 2, removeBlockedBy: [id] }), /Invalid argument \/removeBlockedBy/);
	}
	assert.equal(h.manager.getLeafId(), leaf);
	assert.match(await h.call("list", { goalId: 0 }), /Standalone/);
});

test("goal create saves pending task drafts in one snapshot and allocates global task IDs", async () => {
	const h = load();
	const draft = { subject: "Write exporter", description: "Handle quotes", activeForm: "Writing CSV",
		owner: "dev", metadata: { format: "csv" }, blockedBy: [] };
	for (const schema of Object.values(h.parameters)) {
		for (const key of Object.keys(draft)) assert.ok(key in schema.properties.tasks.items.properties, key);
	}
	assert.ok(Value.Check(h.parameters.todo, { action: "create", tasks: [draft] }));
	assert.ok(Value.Check(h.parameters.goal, { action: "create", ...objective, tasks: [draft] }));
	assert.equal(await h.goal("create", { ...objective, tasks: [draft, { subject: "Test escaping" }] }),
		"Created active goal #1; tasks #1, #2");
	assert.equal(h.manager.getBranch().length, 1);
	const resumed = load(h.manager);
	assert.equal(JSON.parse(await resumed.goal("get")).total, 2);
	assert.deepEqual(JSON.parse(await resumed.call("get", { id: 1 })), { ...draft, id: 1, goalId: 1, status: "pending" });
	assert.equal(await resumed.call("list"), "[pending] #1 Write exporter\n[pending] #2 Test escaping");
	await resumed.goal("pause");
	assert.equal(await resumed.goal("create", { ...objective, tasks: [{ subject: "Review" }] }),
		"Created active goal #2; tasks #3");
	assert.equal(await resumed.call("list"), "[pending] #3 Review");
});

test("invalid drafts, empty subjects or criteria and misplaced tasks never partially persist", async () => {
	const h = load();
	await h.call("create", { subject: "Standalone" });
	const first = h.manager.getLeafId();
	const tasks = [{ subject: "Plan" }];
	const badDependency = { subject: "Test", blockedBy: [Number.MAX_SAFE_INTEGER + 1] };
	for (const args of [{ subject: "" }, { tasks: [] }, { tasks: [...tasks, { subject: "" }] }, { tasks: [...tasks, badDependency] }]) {
		await assert.rejects(h.call("create", args), /Invalid argument/);
		await assert.rejects(h.goal("create", { ...objective, ...args }), /Invalid argument/);
	}
	for (const acceptanceCriteria of [[], [""]]) await assert.rejects(h.goal("create", { ...objective, acceptanceCriteria }));
	for (const invalid of [{ subject: " " }, { subject: "Cross-scope dependency", blockedBy: [1] }]) {
		await assert.rejects(h.goal("create", { ...objective, tasks: [...tasks, invalid] }));
	}
	assert.equal(h.manager.getLeafId(), first);
	assert.equal(await h.goal("list"), "No matching goals");
	assert.equal(await h.call("list"), "[pending] #1 Standalone");
	await h.goal("create", objective);
	const leaf = h.manager.getLeafId();
	await assert.rejects(h.goal("update", { progress: "Started", tasks }), /tasks/);
	await assert.rejects(h.goal("list", { tasks }), /tasks/);
	assert.equal(h.manager.getLeafId(), leaf);
	assert.equal(await h.call("list"), "No matching tasks");
});

test("startNextId completes open work, releases dependents and starts the next task in one snapshot", async () => {
	for (const status of ["pending", "in_progress"]) {
		const h = load();
		h.request();
		await h.goal("create", objective);
		await h.call("create", { subject: "Write exporter" });
		if (status === "in_progress") await h.call("update", { id: 1, status });
		await h.call("create", { tasks: [{ subject: "Test", blockedBy: [1] }, { subject: "Review", blockedBy: [1] }] });
		const count = h.manager.getBranch().length;
		const handoff = { id: 1, status: "completed", startNextId: 2 };
		assert.ok("startNextId" in h.parameters.todo.properties);
		assert.ok(Value.Check(h.parameters.todo, { action: "update", ...handoff }));
		await h.call("update", handoff);
		assert.equal(h.manager.getBranch().length, count + 1);
		const entry = h.manager.getLeafEntry();
		assert.ok(entry?.type === "custom" && entry.customType === "rpiv-todo-state");
		assert.equal((entry.data as any).completedId, 1);
		const resumed = load(h.manager);
		assert.equal(await resumed.call("list", { includeCompleted: true }),
			"[completed] #1 Write exporter\n[in_progress] #2 Test\n[pending] #3 Review");
		assert.match(resumed.widget()!.join(" "), /✓ #1 .*Write exporter/);
		resumed.request();
		assert.doesNotMatch(resumed.widget()!.join(" "), /Write exporter/);
	}
});

test("invalid startNextId transitions leave both tasks and dependencies unchanged", async () => {
	const h = load();
	await h.call("create", { subject: "Standalone" });
	await h.goal("create", objective);
	await h.call("create", { tasks: [{ subject: "Source" }, { subject: "Next" }] });
	await h.call("create", { subject: "Blocked", blockedBy: [2, 3] });
	await h.call("create", { tasks: [{ subject: "Started" }, { subject: "Done" }, { subject: "Gone" }] });
	await h.call("update", { id: 5, status: "in_progress" });
	await h.call("update", { id: 6, status: "completed" });
	await h.call("delete", { id: 7 });
	const all = { includeCompleted: true, includeDeleted: true };
	const before = await h.call("list", all);
	const leaf = h.manager.getLeafId();
	const advance = (id: number, startNextId: number) => h.call("update", { id, status: "completed", startNextId });
	await assert.rejects(advance(2, 2), /different/);
	await assert.rejects(advance(6, 3), /open/);
	await assert.rejects(advance(7, 3), /deleted/);
	await assert.rejects(advance(4, 3), /unblocked/);
	await assert.rejects(advance(2, 4), /prerequisites/);
	await assert.rejects(advance(2, 1), /scope/);
	await assert.rejects(advance(1, 3), /existing task/);
	for (const target of [5, 6, 7]) await assert.rejects(advance(2, target), /pending/);
	await assert.rejects(h.call("list", { status: "completed", startNextId: 3 }), /startNextId/);
	await assert.rejects(h.call("update", { id: 2, status: "in_progress", startNextId: 3 }), /startNextId/);
	await assert.rejects(h.call("update", { id: 2, description: "Edit", startNextId: 3 }), /startNextId/);
	assert.equal(h.manager.getLeafId(), leaf);
	assert.equal(await load(h.manager).call("list", all), before);
	assert.equal(await h.call("list", { goalId: 0 }), "[pending] #1 Standalone");
});

test("goals survive messages and compaction, require verification, and isolate archived work", async () => {
	const h = load();
	h.request();
	await h.call("create", { subject: "Independent" });
	await h.goal("create", objective);
	assert.match(h.widget()!.join(" "), /Export CSV.*verification pending/);
	assert.equal(await h.call("list"), "No matching tasks");
	assert.match(await h.call("list", { goalId: 0 }), /Independent/);
	await h.call("create", { subject: "Test escaping" });
	await assert.rejects(h.call("update", { id: 2, blockedBy: [1] }), /Unknown dependency/);
	await assert.rejects(h.goal("complete", { evidence: "no" }), /open tasks/);
	await h.goal("update", { progress: "Added fixture" });
	h.request();
	h.manager.appendCompaction("summary", null, 1000);
	const resumed = load(h.manager);
	const info = JSON.parse(await resumed.goal("get"));
	assert.deepEqual(info.acceptanceCriteria, objective.acceptanceCriteria);
	assert.equal(info.progress, "Added fixture");
	assert.match(await resumed.call("list"), /#2 Test escaping/);
	await resumed.call("update", { id: 2, status: "completed" });
	assert.match(resumed.widget()!.join(" "), /1\/1.*verification pending/);
	await assert.rejects(resumed.goal("complete", { evidence: " " }), /evidence/);
	await resumed.goal("complete", { evidence: "CSV round-trip tests passed" });
	assert.equal(await resumed.goal("list"), "No matching goals");
	assert.match(await resumed.goals("all"), /completed/);
	assert.match(await resumed.goal("get", { id: 1 }), /round-trip tests passed/);
	assert.match(await resumed.call("list"), /Independent/);
	await assert.rejects(resumed.call("clear", { goalId: 1 }), /scope/);
	await resumed.call("clear");
	assert.match(await resumed.call("list", { goalId: 1, includeCompleted: true }), /Test escaping/);
});

test("pause, block, switch and cancel preserve distinct task scopes", async () => {
	const h = load();
	await assert.rejects(h.goal("create", { subject: "No criteria" }), /acceptanceCriteria/);
	await h.goal("create", objective);
	await h.call("create", { tasks: [{ subject: "First" }, { subject: "Second" }] });
	await assert.rejects(h.goal("create", objective), /Pause/);
	await h.goals("pause");
	assert.equal(await h.call("list"), "No matching tasks");
	await h.goal("create", { ...objective, subject: "Another goal" });
	await h.call("create", { subject: "Third" });
	await assert.rejects(h.call("delete", { id: 1 }), /existing task/);
	await assert.rejects(h.goal("block"), /reason/);
	await h.goal("block", { reason: "Waiting for data" });
	assert.match(await h.goals("2"), /Waiting for data/);
	await h.goals("resume 1");
	assert.match(await h.call("list"), /First/);
	await h.call("clear");
	await h.goal("cancel", { reason: "Out of scope" });
	await assert.rejects(h.goal("resume", { id: 1 }), /read-only/);
	await h.goal("resume", { id: 2 });
	assert.equal(await h.call("list"), "[pending] #3 Third");
});

test("an explicit fork masks even a matching owner ID", async () => {
	const h = load();
	await h.goal("create", objective);
	const child = load(h.manager, "fork");
	assert.equal(await child.goal("list"), "No matching goals");
	await child.call("create", { subject: "Child work" });
	assert.match(await load(h.manager).call("list"), /Child work/);
});

test("tree navigation restores the objective and forks never inherit it", async () => {
	const h = load();
	await h.goal("create", objective);
	const first = h.manager.getLeafId()!;
	await h.goal("pause");
	h.manager.branch(first);
	h.tree();
	assert.match(await h.goal("get"), /Export CSV/);
	h.manager.createBranchedSession(first);
	const child = load(h.manager, "fork");
	assert.equal(await child.goal("list"), "No matching goals");
	assert.match(await child.goal("create", objective), /#1/);
});

test("reject orphaned or cross-goal tasks and multiple active goals", async () => {
	const goal = { ...objective, status: "active", id: 1 };
	const task = { subject: "Task", status: "pending", id: 1, goalId: 1 };
	for (const data of [{ goals: [], tasks: [task] }, { goals: [goal, { ...goal, id: 2 }], tasks: [] },
		{ goals: [goal], tasks: [task, { id: 2, status: "pending", subject: "Other", blockedBy: [1] }] }]) {
		const h = load();
		const leaf = h.manager.appendCustomEntry("rpiv-todo-state", data);
		await assert.rejects(h.call("create", { subject: "New" }), /Invalid goal snapshot/);
		assert.equal(h.manager.getLeafId(), leaf);
	}
});

test("both todo commands complete filters, goals offer current IDs and resumable choices", async () => {
	const h = load();
	for (const name of ["todo", "todos"]) {
		assert.deepEqual(h.complete(name, "a"), ["all", "active"]);
		assert.deepEqual(h.complete(name, "C"), ["completed"]);
		assert.deepEqual(h.complete(name, "unrecognized"), []);
	}
	await h.goal("create", objective);
	assert.ok(h.complete("goals", "").includes("pause"));
	assert.deepEqual(h.complete("goals", "1"), ["1"]);
	await h.goals("pause");
	assert.deepEqual(h.complete("goals", "res"), ["resume 1"]);
	await h.goals("resume 1");
	assert.deepEqual(h.complete("goals", "res"), []);
	await h.call("create", { subject: "First" });
	await h.call("create", { subject: "Second", blockedBy: [1] });
	assert.match(await h.show("blocked"), /Second/);
	assert.doesNotMatch(await h.show("blocked"), /First/);
	assert.match(await h.show("unknown"), /Use \/todos/);
});

test("an in-flight turn keeps its original scope even if a user tries switching goals", async () => {
	const h = load();
	await h.goal("create", objective);
	await h.call("create", { subject: "First goal" });
	h.setIdle(false);
	assert.match(await h.goals("pause"), /Wait for the current turn/);
	assert.match(await h.goals("1"), /Export CSV/);
	assert.match(await h.call("list"), /First goal/);
	h.setIdle(true);
	await h.goals("pause");
	h.setIdle(false);
	assert.match(await h.goals("resume 1"), /Wait for the current turn/);
	await h.call("clear");
	assert.match(await h.call("list", { goalId: 1 }), /First goal/);
});

test("a new goal cannot silently discard an ambiguous legacy list", async t => {
	t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
	for (const choice of ["import", "dismiss"]) {
		const manager = SessionManager.inMemory();
		manager.appendCustomEntry("rpiv-todo-state", { tasks: [{ id: 1, subject: "Legacy", status: "pending" }] });
		const h = load(manager);
		const leaf = manager.getLeafId();
		await assert.rejects(h.goal("create", objective), /import or \/todos dismiss/);
		h.setIdle(false);
		assert.match(await h.show(choice), /Wait for the current turn/);
		assert.equal(manager.getLeafId(), leaf);
		h.setIdle(true);
		await h.show(choice);
		await h.goal("create", objective);
		assert.equal(await h.call("list", { goalId: 0 }), choice === "import" ? "[pending] #1 Legacy" : "No matching tasks");
	}
});

test("Alt+G toggles indented tasks and live goals without changing scope during a turn", async () => {
	const h = load();
	await h.goal("create", objective);
	await h.goal("pause");
	await h.goal("create", { ...objective, subject: "Second" });
	await h.call("create", { subject: "A task" });
	assert.match(h.widget()![1], /^   ○ #1/);
	const leaf = h.manager.getLeafId();
	h.setIdle(false);
	await h.switchView();
	assert.match(h.widget()![1], /◆ #2 Second.*0\/1/);
	assert.match(h.widget()![2], /Export CSV.*paused/);
	assert.doesNotMatch(h.widget()!.join(" "), /A task/);
	assert.equal(h.manager.getLeafId(), leaf);
	await h.call("update", { id: 1, status: "completed" });
	assert.match(h.widget()![1], /Second.*1\/1/);
	await h.goals("toggle");
	assert.match(h.widget()![0], /Second.*verification pending/);
	await h.switchView();
	await h.switchView();
	assert.match(h.widget()![0], /Second.*verification pending/);
});

test("configured key, disabled key and slash fallback are reflected on screen", async t => {
	const dir = mkdtempSync(join(tmpdir(), "pi-view-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const read = (viewKey: unknown) => {
		writeFileSync(join(dir, "pi-todo.json"), JSON.stringify({ viewKey }));
		return viewBinding(dir);
	};
	assert.equal(viewBinding(dir).key, "alt+g");
	for (const value of ["ctrl+i", "Ctrl+M", "ctrl+j", ["off"], null, "shift+x"]) {
		const fallback = read(value);
		assert.ok(fallback.warning);
		assert.equal(fallback.key, "alt+g");
	}
	assert.ok(read("ctrl+ctrl+g").warning);
	assert.equal(read("F6").key, "f6");
	const h = load(undefined, "startup", read("Alt+T"));
	assert.deepEqual(h.keys, ["alt+t"]);
	await h.goal("create", objective);
	assert.match(h.widget()![0], /Alt\+T goals/);
	await h.switchView("alt+t");
	assert.match(h.widget()![0], /Alt\+T tasks/);
	await h.show("view");
	assert.match(h.widget()![0], /Alt\+T goals/);
	const manual = load(h.manager, "reload", read("off"));
	assert.deepEqual(manual.keys, []);
	assert.match(manual.widget()![0], /\/todo view → goals/);
	await manual.show("view");
	assert.match(manual.widget()![0], /Goals  1 open.*\/todo view → tasks/);
	await manual.goals("toggle");
	assert.match(manual.widget()![0], /Export CSV/);
});

test("a rejected mutation persists nothing", async () => {
	const h = load();
	await assert.rejects(h.call("update", { id: 1, status: "completed" }));
	assert.equal(h.manager.getBranch().length, 0);
});
