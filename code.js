// Auto-Quest Browser/Desktop Script (Auto-Enroll, All Quests, Auto-Claim)
(() => {
delete window.$;
let wpRequire = webpackChunkdiscord_app.push([[Symbol()], {}, (r) => r]);
webpackChunkdiscord_app.pop();

const modules = Object.values(wpRequire.c);
const findModule = (predicate) => {
	for (const mod of modules) {
		const exp = mod?.exports;
		if (!exp || (typeof exp !== 'object' && typeof exp !== 'function')) continue;
		if (predicate(exp)) return exp;
		for (const key of Object.keys(exp)) {
			try {
				const val = exp[key];
				if (val && (typeof val === 'object' || typeof val === 'function') && predicate(val)) {
					return val;
				}
			} catch {}
		}
	}
	return undefined;
};

let ApplicationStreamingStore = findModule(
	(e) => typeof e?.__proto__?.getStreamerActiveStreamMetadata === 'function',
);
let RunningGameStore = findModule(
	(e) =>
		typeof e?.getRunningGames === 'function' &&
		typeof e?.getGameForPID === 'function',
);
let QuestsStore = findModule(
	(e) =>
		(typeof e?.__proto__?.getQuest === 'function' ||
			typeof e?.getQuest === 'function') &&
		e?.quests instanceof Map,
);
let ChannelStore = findModule(
	(e) =>
		typeof e?.__proto__?.getAllThreadsForParent === 'function' &&
		typeof e?.getChannel === 'function',
);
let GuildChannelStore = findModule(
	(e) =>
		typeof e?.getSFWDefaultChannel === 'function' &&
		typeof e?.getChannels === 'function',
);
let FluxDispatcher = findModule(
	(e) =>
		typeof e?.__proto__?.flushWaitQueue === 'function' &&
		typeof e?.subscribe === 'function' &&
		typeof e?.dispatch === 'function',
);
let api = findModule(
	(e) =>
		typeof e?.get === 'function' &&
		typeof e?.post === 'function' &&
		typeof e?.put === 'function' &&
		typeof e?.patch === 'function' &&
		typeof e?.del === 'function' &&
		!e?.Request &&
		!e?.getToken,
);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const getQuestName = (q) =>
	q?.config?.messages?.questName ?? q?.config?.messages?.quest_name ?? q?.id;

const getExpiresMs = (q) =>
	new Date(q?.config?.expiresAt ?? q?.config?.expires_at ?? 0).getTime();

const SUPPORTED_TASKS = [
	'WATCH_VIDEO',
	'WATCH_VIDEO_ON_MOBILE',
	'PLAY_ON_DESKTOP',
	'STREAM_ON_DESKTOP',
	'PLAY_ACTIVITY',
];

const getTaskConfig = (q) =>
	q?.config?.taskConfig ??
	q?.config?.taskConfigV2 ??
	q?.config?.task_config ??
	q?.config?.task_config_v2;

const getTaskType = (q) => {
	const tc = getTaskConfig(q);
	return SUPPORTED_TASKS.find((x) => tc?.tasks?.[x] != null);
};

async function claimQuest(quest) {
	const questName = getQuestName(quest);
	try {
		await api.post({
			url: `/quests/${quest.id}/claim-reward`,
			body: { platform: 0, location: 11 },
		});
		console.log(`🎁 Claimed reward: ${questName}`);
		return true;
	} catch (err) {
		console.log(`ℹ️ Auto-claim skipped for "${questName}" (${err?.body?.message ?? err?.message ?? 'manual/auto'})`);
		return false;
	}
}

const sharedFakeGames = [];
let runningGamesHooked = false;
let realGetRunningGames = null;
let realGetGameForPID = null;

function addFakeGame(fakeGame) {
	if (!runningGamesHooked) {
		realGetRunningGames = RunningGameStore.getRunningGames;
		realGetGameForPID = RunningGameStore.getGameForPID;
		RunningGameStore.getRunningGames = () => [...realGetRunningGames(), ...sharedFakeGames];
		RunningGameStore.getGameForPID = (p) =>
			sharedFakeGames.find((x) => x.pid === p) ?? realGetGameForPID(p);
		runningGamesHooked = true;
	}
	sharedFakeGames.push(fakeGame);
	FluxDispatcher.dispatch({
		type: 'RUNNING_GAMES_CHANGE',
		removed: [],
		added: [fakeGame],
		games: RunningGameStore.getRunningGames(),
	});
}

function removeFakeGame(fakeGame) {
	const idx = sharedFakeGames.indexOf(fakeGame);
	if (idx !== -1) sharedFakeGames.splice(idx, 1);
	FluxDispatcher.dispatch({
		type: 'RUNNING_GAMES_CHANGE',
		removed: [fakeGame],
		added: [],
		games: sharedFakeGames.length > 0 ? RunningGameStore.getRunningGames() : realGetRunningGames(),
	});
	if (sharedFakeGames.length === 0 && runningGamesHooked) {
		RunningGameStore.getRunningGames = realGetRunningGames;
		RunningGameStore.getGameForPID = realGetGameForPID;
		runningGamesHooked = false;
	}
}

async function completeQuest(quest, isApp) {
	const questName = getQuestName(quest);
	let enrolledAtStr = quest.userStatus?.enrolledAt ?? quest.user_status?.enrolled_at;

	if (!enrolledAtStr) {
		console.log(`📝 Auto-enrolling in quest: ${questName}...`);
		const enrollRes = await api.post({
			url: `/quests/${quest.id}/enroll`,
			body: { location: 11, is_targeted: false, metadata_raw: null },
		});
		enrolledAtStr = enrollRes?.body?.enrolled_at ?? new Date().toISOString();
	}

	const applicationId = quest.config?.application?.id ?? quest.config?.id;
	const applicationName = quest.config?.application?.name ?? questName;
	const taskConfig = getTaskConfig(quest);
	const taskName = getTaskType(quest);

	if (!taskName) {
		console.log(`⚠️ Unknown task type for "${questName}", skipping.`);
		return { questName, status: 'skipped' };
	}

	const secondsNeeded = taskConfig.tasks[taskName].target;
	let secondsDone =
		quest.userStatus?.progress?.[taskName]?.value ??
		quest.user_status?.progress?.[taskName]?.value ??
		0;

	if (taskName === 'WATCH_VIDEO' || taskName === 'WATCH_VIDEO_ON_MOBILE') {
		const maxFuture = 10;
		const speed = 7;
		const interval = 1;
		const enrolledAt = new Date(enrolledAtStr).getTime();
		let completed = false;

		console.log(`🎬 Spoofing video for "${questName}" (${secondsDone}/${secondsNeeded}s)...`);
		while (true) {
			const maxAllowed = Math.floor((Date.now() - enrolledAt) / 1000) + maxFuture;
			const diff = maxAllowed - secondsDone;
			const timestamp = secondsDone + speed;
			if (diff >= speed) {
				const res = await api.post({
					url: `/quests/${quest.id}/video-progress`,
					body: {
						timestamp: Math.min(secondsNeeded, timestamp + Math.random()),
					},
				});
				completed = res?.body?.completed_at != null;
				secondsDone = Math.min(secondsNeeded, timestamp);
			}

			if (timestamp >= secondsNeeded || completed) break;
			await sleep(interval * 1000);
		}
		if (!completed) {
			await api.post({
				url: `/quests/${quest.id}/video-progress`,
				body: { timestamp: secondsNeeded },
			});
		}
		console.log(`✅ Quest completed: ${questName}`);
		await claimQuest(quest);
		return { questName, status: 'completed' };
	}

	if (taskName === 'PLAY_ON_DESKTOP') {
		if (!isApp) {
			console.log(`⚠️ "${questName}" (${applicationName}) is PLAY_ON_DESKTOP and requires Discord Desktop App (browser REST heartbeat does not advance it).`);
			return { questName, status: 'requires_desktop_app' };
		}

		const pid = Math.floor(Math.random() * 30000) + 1000;
		let appData = null;
		try {
			const res = await api.get({
				url: `/applications/public?application_ids=${applicationId}`,
			});
			appData = res?.body?.[0] ?? null;
		} catch {}
		const appName = appData?.name ?? applicationName;
		const exeName =
			appData?.executables?.find((x) => x.os === 'win32')?.name?.replace('>', '') ??
			`${appName.toLowerCase().replace(/[^a-z0-9]/g, '') || 'game'}.exe`;

		const fakeGame = {
			cmdLine: `C:\\Program Files\\${appName}\\${exeName}`,
			exeName,
			exePath: `c:/program files/${appName.toLowerCase()}/${exeName}`,
			hidden: false,
			isLauncher: false,
			id: applicationId,
			name: appName,
			pid,
			pidPath: [pid],
			processName: appName,
			start: Date.now(),
		};
		addFakeGame(fakeGame);

		await new Promise((resolve, reject) => {
			let timeoutId = null;
			const cleanup = () => {
				if (timeoutId) clearTimeout(timeoutId);
				removeFakeGame(fakeGame);
				FluxDispatcher.unsubscribe('QUESTS_SEND_HEARTBEAT_SUCCESS', fn);
			};
			const fn = (data) => {
				const eventQuestId = data?.questId ?? data?.userStatus?.questId;
				if (eventQuestId && eventQuestId !== quest.id) return;
				const rawProgress =
					quest.config.configVersion === 1
						? data?.userStatus?.streamProgressSeconds
						: data?.userStatus?.progress?.PLAY_ON_DESKTOP?.value;
				if (rawProgress == null) return;
				const progress = Math.floor(rawProgress);
				console.log(`⏳ [${questName}] Progress: ${progress}/${secondsNeeded}s`);
				if (progress >= secondsNeeded) {
					cleanup();
					resolve();
				}
			};
			timeoutId = setTimeout(() => {
				cleanup();
				reject(new Error(`Timeout waiting for ${questName}`));
			}, Math.max((secondsNeeded - secondsDone + 300) * 1000, 600_000));
			FluxDispatcher.subscribe('QUESTS_SEND_HEARTBEAT_SUCCESS', fn);
			console.log(`🎮 Spoofed game "${appName}" for "${questName}" (${secondsDone}/${secondsNeeded}s).`);
		});
		console.log(`✅ Quest completed: ${questName}`);
		await claimQuest(quest);
		return { questName, status: 'completed' };
	}

	if (taskName === 'PLAY_ACTIVITY') {
		const channelId =
			ChannelStore.getSortedPrivateChannels()[0]?.id ??
			Object.values(GuildChannelStore.getAllGuilds()).find(
				(x) => x != null && x.VOCAL?.length > 0,
			)?.VOCAL?.[0]?.channel?.id;
		if (!channelId) {
			console.log(`⚠️ No DM or voice channel found for "${questName}".`);
			return { questName, status: 'skipped' };
		}
		const streamKey = `call:${channelId}:1`;
		console.log(`🕹️ Completing activity quest: ${questName}...`);
		while (true) {
			const res = await api.post({
				url: `/quests/${quest.id}/heartbeat`,
				body: { stream_key: streamKey, terminal: false },
			});
			const progress = res?.body?.progress?.PLAY_ACTIVITY?.value ?? 0;
			console.log(`⏳ [${questName}] Progress: ${progress}/${secondsNeeded}s`);
			if (progress >= secondsNeeded || res?.body?.completed_at != null) {
				await api.post({
					url: `/quests/${quest.id}/heartbeat`,
					body: { stream_key: streamKey, terminal: true },
				});
				break;
			}
			await sleep(20 * 1000);
		}
		console.log(`✅ Quest completed: ${questName}`);
		await claimQuest(quest);
		return { questName, status: 'completed' };
	}

	if (taskName === 'STREAM_ON_DESKTOP') {
		if (!isApp) {
			console.log(`⚠️ "${questName}" requires Discord Desktop App (STREAM_ON_DESKTOP).`);
			return { questName, status: 'unsupported_in_browser' };
		}
		const pid = Math.floor(Math.random() * 30000) + 1000;
		const realFunc = ApplicationStreamingStore.getStreamerActiveStreamMetadata;
		ApplicationStreamingStore.getStreamerActiveStreamMetadata = () => ({
			id: applicationId,
			pid,
			sourceName: null,
		});
		await new Promise((resolve, reject) => {
			let timeoutId = null;
			const cleanup = () => {
				if (timeoutId) clearTimeout(timeoutId);
				ApplicationStreamingStore.getStreamerActiveStreamMetadata = realFunc;
				FluxDispatcher.unsubscribe('QUESTS_SEND_HEARTBEAT_SUCCESS', fn);
			};
			const fn = (data) => {
				const eventQuestId = data?.questId ?? data?.userStatus?.questId;
				if (eventQuestId && eventQuestId !== quest.id) return;
				const rawProgress =
					quest.config.configVersion === 1
						? data?.userStatus?.streamProgressSeconds
						: data?.userStatus?.progress?.STREAM_ON_DESKTOP?.value;
				if (rawProgress == null) return;
				const progress = Math.floor(rawProgress);
				console.log(`⏳ [${questName}] Progress: ${progress}/${secondsNeeded}s`);
				if (progress >= secondsNeeded) {
					cleanup();
					resolve();
				}
			};
			timeoutId = setTimeout(() => {
				cleanup();
				reject(new Error(`Timeout waiting for stream quest ${questName}`));
			}, Math.max((secondsNeeded - secondsDone + 300) * 1000, 600_000));
			FluxDispatcher.subscribe('QUESTS_SEND_HEARTBEAT_SUCCESS', fn);
			console.log(`📺 Spoofed stream for "${questName}". Need 1 other person in VC.`);
		});
		console.log(`✅ Quest completed: ${questName}`);
		await claimQuest(quest);
		return { questName, status: 'completed' };
	}

	return { questName, status: 'skipped' };
}

(async () => {
	const isApp = typeof DiscordNative !== 'undefined';
	const questMap = new Map();
	for (const q of QuestsStore.quests.values()) {
		questMap.set(q.id, q);
	}
	try {
		const res = await api.get({ url: '/quests/@me' });
		const serverQuests = res?.body?.quests ?? [];
		for (const sq of serverQuests) {
			if (!questMap.has(sq.id)) {
				questMap.set(sq.id, sq);
			}
		}
	} catch (err) {
		console.log('⚠️ Could not fetch /quests/@me, using local QuestsStore cache.');
	}
	const allQuests = [...questMap.values()];

	// 1. Auto-claim any already completed but unclaimed quests
	const claimable = allQuests.filter(
		(x) =>
			(x.userStatus?.completedAt || x.user_status?.completed_at) &&
			!(x.userStatus?.claimedAt || x.user_status?.claimed_at),
	);
	for (const q of claimable) {
		await claimQuest(q);
	}

	// 2. Find ALL active, uncompleted, non-expired quests (even if not enrolled yet)
	const pendingQuests = allQuests.filter(
		(x) =>
			x.id !== '1412491570820812933' &&
			!(x.userStatus?.completedAt || x.user_status?.completed_at) &&
			getExpiresMs(x) > Date.now(),
	);

	console.log(`📋 Found ${allQuests.length} total quests, ${pendingQuests.length} active uncompleted quests.`);
	if (pendingQuests.length === 0) {
		console.log("✨ All active quests are already completed!");
		return;
	}

	const videoQuests = pendingQuests.filter((q) => {
		const t = getTaskType(q);
		return t === 'WATCH_VIDEO' || t === 'WATCH_VIDEO_ON_MOBILE';
	});
	const streamQuests = pendingQuests.filter((q) => getTaskType(q) === 'STREAM_ON_DESKTOP');
	const otherQuests = pendingQuests.filter((q) => {
		const t = getTaskType(q);
		return t !== 'WATCH_VIDEO' && t !== 'WATCH_VIDEO_ON_MOBILE' && t !== 'STREAM_ON_DESKTOP';
	});

	const results = [];
	for (let i = 0; i < videoQuests.length; i += 2) {
		const batch = videoQuests.slice(i, i + 2);
		const batchResults = await Promise.allSettled(
			batch.map((q) => completeQuest(q, isApp)),
		);
		results.push(...batchResults);
	}
	// Run all PLAY_ON_DESKTOP / PLAY_ACTIVITY quests in parallel (shared RunningGameStore hook)
	const otherResults = await Promise.allSettled(
		otherQuests.map((q) => completeQuest(q, isApp)),
	);
	results.push(...otherResults);
	// Run STREAM_ON_DESKTOP sequentially so ApplicationStreamingStore hook isn't clobbered
	for (const q of streamQuests) {
		const [res] = await Promise.allSettled([completeQuest(q, isApp)]);
		results.push(res);
	}
	console.log(
		'🏁 All quests processed:',
		results.map((r) => (r.status === 'fulfilled' ? r.value : { status: 'error', reason: r.reason?.message })),
	);
})();
})();
