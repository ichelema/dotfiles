import { afterAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import hindsightMentalModels from "../hindsight-mental-models";

const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-hs-mm-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

// Repo git finto con una sottocartella: la sessione parte da lì.
execFileSync("git", ["init", "-q", root]);
const cwd = join(root, "lib");
mkdirSync(cwd);

function script(name: string, body: string) {
	const path = join(root, name);
	writeFileSync(path, `#!/usr/bin/env bash\n${body}\n`);
	return path;
}
const BLOCK =
	'printf \'{"hookSpecificOutput":{"additionalContext":"BLOCCO root=%s"}}\' "$CLAUDE_PROJECT_DIR"';
const ok = script("ok.sh", BLOCK);
const slow = script("slow.sh", `sleep 0.3\n${BLOCK}`);
const empty = script("empty.sh", "true");

type Handler = (event: unknown, ctx: unknown) => unknown;
function setup(options: { script: string; waitMs?: number }, entries = []) {
	const handlers = new Map<string, Handler>();
	hindsightMentalModels(
		{ on: (e: string, h: Handler) => handlers.set(e, h) } as never,
		options,
	);
	const ctx = { cwd, sessionManager: { getBranch: () => entries } };
	const prompt = (systemPrompt = "Sei pi.") =>
		handlers.get("before_agent_start")?.(
			{ systemPrompt, systemPromptOptions: {} },
			ctx,
		);
	handlers.get("session_start")?.({ reason: "startup" }, ctx);
	return prompt;
}

test("sessione nuova: un blocco nascosto, con la radice git in CLAUDE_PROJECT_DIR", async () => {
	const prompt = setup({ script: ok });
	expect(await prompt()).toEqual({
		message: {
			customType: "hindsight-mental-models",
			content: `BLOCCO root=${root}`,
			display: false,
		},
	});
	expect(await prompt()).toBeUndefined();
});

test("blocco già nel transcript: non lo inietta di nuovo", async () => {
	const prompt = setup({ script: ok }, [
		{ type: "custom_message", customType: "hindsight-mental-models" },
	] as never);
	expect(await prompt()).toBeUndefined();
});

test("subagente: non riceve il blocco, l'agente principale sì", async () => {
	const prompt = setup({ script: ok });
	expect(
		await prompt('Sei un subagente.\n<active_agent name="Scoper"/>\n'),
	).toBeUndefined();
	expect(await prompt()).toBeDefined();
});

test("script lento: il prompt non aspetta, il blocco arriva al prompt successivo", async () => {
	const prompt = setup({ script: slow, waitMs: 20 });
	expect(await prompt()).toBeUndefined();
	await Bun.sleep(600);
	expect(await prompt()).toBeDefined();
});

test("script assente o senza output: nessun blocco", async () => {
	expect(await setup({ script: join(root, "manca.sh") })()).toBeUndefined();
	expect(await setup({ script: empty })()).toBeUndefined();
});
