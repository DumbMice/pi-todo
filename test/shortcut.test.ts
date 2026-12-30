import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { viewBinding } from "../src/shortcut.ts";

function configuredBinding(t: TestContext) {
	const dir = mkdtempSync(join(tmpdir(), "pi-shortcut-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return (viewKey?: string) => {
		writeFileSync(join(dir, "pi-todo.json"), JSON.stringify({ viewKey }));
		return viewBinding(dir);
	};
}

test("viewBinding rejects ambiguous Backspace and other control keys", t => {
	const read = configuredBinding(t);
	for (const key of ["ctrl+h", " Ctrl+H ", "ctrl+i", "ctrl+j", "ctrl+m"]) {
		const binding = read(key);
		assert.equal(binding.key, "alt+g", key);
		assert.equal(binding.label, "Alt+G", key);
		assert.ok(binding.warning, key);
	}
});

test("viewBinding uses pi's modifier order for reserved shortcut checks and labels", t => {
	const read = configuredBinding(t);
	for (const key of ["Ctrl+Shift+P", "shift+ctrl+p"]) {
		assert.deepEqual(read(key), { key: "shift+ctrl+p", label: "Shift+Ctrl+P" });
	}
	assert.deepEqual(read("super+alt+ctrl+shift+a"), { key: "shift+ctrl+alt+super+a", label: "Shift+Ctrl+Alt+Super+A" });
	for (const key of ["ctrl+shift+ctrl+p", "meta+shift+p"]) assert.ok(read(key).warning, key);
});

test("viewBinding preserves the default, custom Alt+T and commands-only mode", t => {
	const read = configuredBinding(t);
	assert.deepEqual(read(), { key: "alt+g", label: "Alt+G" });
	assert.deepEqual(read("Alt+T"), { key: "alt+t", label: "Alt+T" });
	assert.deepEqual(read("off"), { label: "/todo view" });
});
