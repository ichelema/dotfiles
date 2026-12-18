import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type {
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";

const run = promisify(execFile);
const CUSTOM_TYPE = "hindsight-mental-models";
// Lo stesso script dell'hook SessionStart di Trinity: decide bank, id delle
// pagine, budget di caratteri e testo del blocco.
const SCRIPT = join(
	homedir(),
	".claude/skills/trinity/hooks/hindsight/hindsight-mm-inject.sh",
);

async function projectRoot(cwd: string) {
	try {
		const { stdout } = await run("git", ["rev-parse", "--show-toplevel"], {
			cwd,
			timeout: 3000,
		});
		return stdout.trim() || cwd;
	} catch {
		return cwd;
	}
}

export async function loadPages(
	cwd: string,
	script = SCRIPT,
): Promise<string | undefined> {
	if (!existsSync(script)) return undefined;
	// Lo script legge hindsight.config.json del progetto solo da
	// CLAUDE_PROJECT_DIR, che in pi non esiste: senza, ignora le pagine del
	// progetto.
	const { stdout } = await run("bash", [script], {
		cwd,
		env: { ...process.env, CLAUDE_PROJECT_DIR: await projectRoot(cwd) },
		timeout: 25_000,
		maxBuffer: 1 << 20,
	});
	const text = stdout.trim();
	if (!text) return undefined;
	const context = JSON.parse(text)?.hookSpecificOutput?.additionalContext;
	return typeof context === "string" && context.trim() ? context : undefined;
}

function injected(ctx: ExtensionContext) {
	return ctx.sessionManager
		.getBranch()
		.some(
			(entry) =>
				entry.type === "custom_message" && entry.customType === CUSTOM_TYPE,
		);
}

export default function hindsightMentalModels(
	pi: ExtensionAPI,
	{ script = SCRIPT, waitMs = 5000 } = {},
) {
	let pending: Promise<string | undefined> | undefined;

	pi.on("session_start", (_event, ctx) => {
		// Un blocco per sessione: in una sessione ripresa è già nel transcript.
		pending = injected(ctx)
			? undefined
			: loadPages(ctx.cwd, script).catch(() => undefined);
	});

	pi.on("before_agent_start", async (event, ctx) => {
		if (!pending) return;
		// I subagenti di pi-subagents non ricevono le pagine, come in Trinity.
		// Stesso tag che riconosce model-behavior.ts.
		const child = /^<active_agent name="[^"\r\n]+"\/>\r?$/m.test(
			event.systemPromptOptions.customPrompt ?? event.systemPrompt,
		);
		if (child) return;
		if (injected(ctx)) {
			pending = undefined;
			return;
		}
		const late = Symbol("late");
		const content = await Promise.race([
			pending,
			new Promise<typeof late>((done) => setTimeout(done, waitMs, late)),
		]);
		// Server lento: non bloccare il prompt, riprova al prossimo.
		if (content === late) return;
		pending = undefined;
		if (!content) return;
		return {
			message: { customType: CUSTOM_TYPE, content, display: false },
		};
	});
}
