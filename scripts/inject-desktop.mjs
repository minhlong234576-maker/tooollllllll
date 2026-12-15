import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { spawn, execSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CODE_PATH = join(__dirname, '..', 'code.js');
const PORT = Number(process.env.DISCORD_CDP_PORT) || 9222;
const CDP_URL = `http://127.0.0.1:${PORT}/json/list`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getTargets() {
	try {
		const res = await fetch(CDP_URL);
		if (!res.ok) return null;
		return await res.json();
	} catch {
		return null;
	}
}

function findDiscordExe() {
	const base = join(process.env.LOCALAPPDATA || '', 'Discord');
	if (!existsSync(base)) return null;
	const appDirs = readdirSync(base)
		.filter((d) => d.startsWith('app-'))
		.sort()
		.reverse();
	for (const dir of appDirs) {
		const candidate = join(base, dir, 'Discord.exe');
		if (existsSync(candidate)) return candidate;
	}
	return null;
}

function stopExistingDiscord() {
	if (process.platform !== 'win32') return;
	try {
		execSync('taskkill /F /IM Discord.exe', { stdio: 'ignore' });
		console.log('🔄 Closed existing Discord instance without remote debugging.');
	} catch {
		// Discord was not running
	}
}

async function waitForDiscordPage(timeoutMs = 60_000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const targets = await getTargets();
		const page = targets?.find(
			(t) =>
				t.type === 'page' &&
				t.webSocketDebuggerUrl &&
				t.url.includes('discord.com') &&
				!t.url.includes('updater'),
		);
		if (page) return page;
		await sleep(1000);
	}
	return null;
}

function cdpEval(ws, id, expression, awaitPromise = false) {
	return new Promise((resolve, reject) => {
		const onMessage = (ev) => {
			const msg = JSON.parse(String(ev.data));
			if (msg.id === id) {
				ws.removeEventListener('message', onMessage);
				if (msg.result?.exceptionDetails) {
					reject(
						new Error(
							msg.result.exceptionDetails.exception?.description ||
								msg.result.exceptionDetails.text,
						),
					);
				} else {
					resolve(msg.result?.result?.value);
				}
			}
		};
		ws.addEventListener('message', onMessage);
		ws.send(
			JSON.stringify({
				id,
				method: 'Runtime.evaluate',
				params: {
					expression,
					awaitPromise,
					returnByValue: true,
					userGesture: true,
				},
			}),
		);
	});
}

async function waitForWebpackReady(ws, timeoutMs = 45_000) {
	const deadline = Date.now() + timeoutMs;
	let reqId = 10;
	while (Date.now() < deadline) {
		try {
			const ready = await cdpEval(
				ws,
				reqId++,
				`Boolean(window.webpackChunkdiscord_app && window.webpackChunkdiscord_app.length > 0 && typeof DiscordNative !== 'undefined')`,
			);
			if (ready) {
				// Give QuestsStore a moment to hydrate after login/boot
				await sleep(3000);
				return true;
			}
		} catch {
			// Page may still be navigating
		}
		await sleep(1500);
	}
	return false;
}

async function main() {
	let targets = await getTargets();
	if (!targets) {
		const discordExe = findDiscordExe();
		if (!discordExe) {
			throw new Error('Discord.exe not found in %LOCALAPPDATA%\\Discord');
		}
		stopExistingDiscord();
		await sleep(2000);
		console.log(`🚀 Launching Discord with remote debugging on port ${PORT}...`);
		spawn(
			discordExe,
			[`--remote-debugging-port=${PORT}`, '--remote-allow-origins=*'],
			{ detached: true, stdio: 'ignore' },
		).unref();
	} else {
		console.log(`✅ Connected to existing Discord debug port ${PORT}.`);
	}

	console.log('⏳ Waiting for Discord main window...');
	const target = await waitForDiscordPage();
	if (!target) {
		throw new Error(
			`Timed out waiting for Discord renderer on port ${PORT}.`,
		);
	}

	const ws = new WebSocket(target.webSocketDebuggerUrl);
	await new Promise((resolve, reject) => {
		ws.addEventListener('open', resolve, { once: true });
		ws.addEventListener('error', reject, { once: true });
	});

	// Enable console log forwarding so user sees quest progress in terminal
	ws.send(JSON.stringify({ id: 1, method: 'Runtime.enable' }));
	ws.addEventListener('message', (ev) => {
		const msg = JSON.parse(String(ev.data));
		if (msg.method === 'Runtime.consoleAPICalled') {
			const args = (msg.params?.args || [])
				.map((a) => a.value ?? a.description ?? '')
				.join(' ');
			if (
				args.includes('📋') ||
				args.includes('🎬') ||
				args.includes('🎮') ||
				args.includes('⏳') ||
				args.includes('✅') ||
				args.includes('🎁') ||
				args.includes('ℹ️') ||
				args.includes('⚠️') ||
				args.includes('📝') ||
				args.includes('🏁') ||
				args.includes('✨')
			) {
				console.log('[Discord]', args);
			}
		}
	});

	console.log('⏳ Waiting for Discord webpack & stores to load...');
	const ready = await waitForWebpackReady(ws);
	if (!ready) {
		ws.close();
		throw new Error('Discord webpack did not finish loading in time.');
	}

	const script = readFileSync(CODE_PATH, 'utf8');
	console.log('💉 Injecting code.js into Discord Desktop App...');
	await cdpEval(ws, 999, script, false);
	console.log('✅ Injected! Streaming initial quest logs for 12s...');
	await sleep(12_000);
	console.log('✨ Done injecting. Quests will keep running inside Discord Desktop App.');
	ws.close();
}

main().catch((err) => {
	console.error('❌', err?.message || err);
	process.exit(1);
});
