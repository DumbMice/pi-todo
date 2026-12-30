import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type { KeyId } from "@earendil-works/pi-tui";

export type ViewBinding = { key?: KeyId; label: string; warning?: string };
const fallback: ViewBinding = { key: "alt+g", label: "Alt+G" };

export function viewBinding(dir = getAgentDir()): ViewBinding {
	const path = join(dir, "pi-todo.json");
	try {
		const config = JSON.parse(readFileSync(path, "utf8"));
		if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error("Invalid config");
		if (config.viewKey === undefined) return fallback;
		if (typeof config.viewKey !== "string") throw new Error("Invalid viewKey");
		const key: string = config.viewKey.trim().toLowerCase();
		if (key === "off") return { label: "/todo view" };
		const parts = key.split("+");
		const base = parts.at(-1)!;
		const modifiers = parts.slice(0, -1);
		const fn = /^f([1-9]|1[0-2])$/.test(base);
		// Never consume ordinary typing as a shortcut, including Shift-only letters.
		if (["ctrl+i", "ctrl+j", "ctrl+m"].includes(key) || new Set(parts).size !== parts.length
			|| !modifiers.every(m => ["alt", "ctrl", "shift", "super"].includes(m))
			|| !(fn || (/^[a-z0-9]$/.test(base) && modifiers.some(m => m !== "shift")))) {
			throw new Error("Invalid viewKey");
		}
		const label = [...modifiers.map(m => m[0].toUpperCase() + m.slice(1)), base.toUpperCase()].join("+");
		return { key: key as KeyId, label };
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback;
		return { ...fallback, warning: `Cannot read viewKey in ${path}. Using ${fallback.label}.` };
	}
}
