import { GatewayDispatchEvents } from 'discord-api-types/v10';
import chalk from 'chalk';
import Table from 'cli-table3';
import figlet from 'figlet';
import { ClientQuest } from './src/client';
import { Quest } from './src/quest';
import type { QuestRunStatus } from './src/questManager';

const TOKEN = process.env.TOKEN?.trim();
if (!TOKEN || TOKEN === 'TOKEN DISCORD ANDA') {
	console.error(
		chalk.red(
			'❌ Missing or placeholder TOKEN in .env. Please set TOKEN=<your_discord_user_token>.',
		),
	);
	process.exit(1);
}

const CHECK_INTERVAL_MINUTES = Math.max(
	1,
	Number(process.env.CHECK_INTERVAL_MINUTES) || 15,
);
const AUTO_CLAIM = process.env.AUTO_CLAIM?.toLowerCase() !== 'false';
const MAX_CONCURRENT_QUESTS = 2;
const BANNER = chalk.cyan(
	figlet.textSync('Auto Quest lfathh', {
		font: 'Slant',
	}),
);

const client = new ClientQuest(TOKEN);

const QUEST_DB: Record<string, { name: string; duration: number }> = {
	'1432436088508780675': { name: 'R.E.P.O. Monster', duration: 900 },
	'1436125144404725770': { name: 'Download Comet Browser', duration: 900 },
	'1439764528715010058': { name: 'New Season Ahsarah', duration: 900 },
	'1440059727005614090': { name: 'Opera GX', duration: 42 },
	'1418350811687419914': { name: 'The Power of Nitro', duration: 24 },
	'1425677992721514516': { name: 'Battlefield 6 Launch', duration: 900 },
	'1432424574561026070': { name: 'Dance with a Demon', duration: 900 },
	'1435391191834165398': { name: 'ABI Red Drops Fest', duration: 900 },
	'1437518140476100638': { name: 'Marvel Rivals S5.0', duration: 900 },
	'1431027486506094623': { name: 'Amazon Luna', duration: 29 },
	'1428083229587669155': { name: 'Bloons TD 6 Dart Monkey', duration: 900 },
	'1428459919212019874': { name: 'Crimson Desert', duration: 29 },
	'1435016951251603496': { name: 'Courtroom Chaos', duration: 75 },
	'1421275302923079721': { name: 'Space Marine 2 Free Demo', duration: 900 },
	'1435012985872715946': { name: 'Anno 117', duration: 158 },
	'1432205768106705070': { name: 'Battlefield REDSEC', duration: 900 },
	'1435367355759726642': { name: 'King of Meat Sale', duration: 29 },
	'1436481141711442101': { name: 'Where Winds Meet Launch', duration: 900 },
	'1430279721777762495': { name: 'PvZ Replanted', duration: 900 },
	'1432798014786764871': { name: 'Honkai: Star Rail', duration: 900 },
	'1410358070831480904': { name: 'Mobile Orbs Intro', duration: 31 },
	'1428139680477614150': { name: 'ARC Raiders', duration: 91 },
	'1432410015721062480': { name: 'ARC Raiders', duration: 900 },
	'1427820398283722833': { name: 'Painkiller', duration: 99 },
	'1427811805065121875': {
		name: 'Battlefield 6 on PS5 Video',
		duration: 29,
	},
	'1435777559475257428': { name: 'Amazon', duration: 29 },
	'1422714633357103315': { name: 'Monopoly at McD\u2019s', duration: 96 },
	'1435324548827451605': { name: 'GO Wild Area 2025', duration: 29 },
	'1437537235133005914': {
		name: 'Call of Duty: Black Ops 7',
		duration: 900,
	},
	'1438202046804136028': {
		name: 'Microsoft Edge - Your AI Browser',
		duration: 29,
	},
	'1428092429030129755': {
		name: 'Chainsaw Man \u2013 The Movie: Reze Arc',
		duration: 61,
	},
	'1434969640194539610': { name: 'Dinkum on Switch', duration: 89 },
	'1438642430571315290': {
		name: 'Alloyed Collective Gupdoption',
		duration: 900,
	},
	'1433219183411462265': { name: 'Palworld Collab', duration: 900 },
	'1435003145339273317': { name: 'The Running Man', duration: 148 },
	'1433542422268350574': { name: 'Firefox', duration: 19 },
	'1430258734113755247': { name: 'Jurassic World Rebirth', duration: 29 },
	'1432770475590684784': { name: 'Fortnite Discord', duration: 900 },
	'1438303745166409840': { name: 'EVE Online Video', duration: 89 },
	'1425291943302398073': { name: 'Discord Halloween 2025', duration: 22 },
	'1427829905323724922': { name: 'Bugonia', duration: 114 },
};

type ActiveQuest = {
	id: string;
	name: string;
	reward: string;
	remaining: number;
	status: QuestRunStatus;
};

type UserInfo = {
	username: string;
	id: string;
};

let activeQuests: ActiveQuest[] = [];
let recentLogs: string[] = [];
let isCycleRunning = false;
let pollTimer: NodeJS.Timeout | null = null;
let countdownTimer: NodeJS.Timeout | null = null;

function sanitizeText(value: string): string {
	return value.replace(/[\u0000-\u001F\u007F-\u009F]/g, '').trim();
}

function sanitizeErrorMessage(err: unknown): string {
	const raw =
		(err as { rawError?: { message?: string }; message?: string })?.rawError
			?.message ??
		(err as { message?: string })?.message ??
		'Unknown error';
	return sanitizeText(String(raw)).replace(
		/[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{20,}/g,
		'[REDACTED_TOKEN]',
	);
}

function pushLog(msg: string) {
	recentLogs.push(msg);
	if (recentLogs.length > 5) recentLogs.shift();
}

function formatTime(seconds: number): string {
	if (seconds <= 0) return chalk.bold.green('\u2714 DONE');

	const hours = Math.floor(seconds / 3600);
	const minutes = Math.floor((seconds % 3600) / 60);
	const remainingSeconds = seconds % 60;

	return `${hours > 0 ? `${hours}h ` : ''}${minutes}m ${remainingSeconds}s`;
}

function getQuestData(
	quest: Quest,
	manager: NonNullable<typeof client.questManager>,
): {
	name: string;
	duration: number;
	reward: string;
} {
	const questId = quest.id || quest.config?.id || 'unknown';
	let name = questId;
	let duration = 900;
	let reward = 'Unknown';

	if (QUEST_DB[questId]) {
		name = QUEST_DB[questId].name;
		duration = QUEST_DB[questId].duration;
	} else if (quest.config?.messages?.quest_name) {
		name = quest.config.messages.quest_name;
	} else {
		name = questId.toString().replace(/_/g, ' ').replace(/-/g, ' ');
	}

	const taskType = manager.getTaskType(quest);
	const taskConfig = manager.getTaskConfig(quest);
	const taskObj = taskType ? taskConfig?.tasks?.[taskType] : undefined;
	if (taskObj?.target) {
		const done = quest.userStatus?.progress?.[taskType!]?.value ?? 0;
		duration = Math.max(0, taskObj.target - done);
	}

	const rewards = quest.config?.rewards_config?.rewards;
	if (rewards && rewards.length > 0) {
		if (rewards[0].messages?.name) {
			reward = rewards[0].messages.name;
		} else if (rewards[0].orb_quantity) {
			reward = `${rewards[0].orb_quantity} Orbs`;
		}
	}

	return {
		name: sanitizeText(name),
		duration,
		reward: sanitizeText(reward),
	};
}

function formatStatusBadge(status: QuestRunStatus): string {
	switch (status) {
		case 'Running':
			return chalk.blue('\u25b6 Running');
		case 'Done':
			return chalk.green('\u2714 Done');
		case 'Unsupported':
			return chalk.yellow('\u26a0 Unsupported');
		case 'Failed':
			return chalk.red('\u2716 Failed');
	}
}

function renderScreen(user: UserInfo, subtitle = 'SYSTEM RUNNING (AUTO MODE)...') {
	console.clear();
	console.log(BANNER);
	console.log(chalk.bold.green(`\n\u2705  ${subtitle}`));

	const userTable = new Table({
		head: [chalk.white('User Account'), chalk.white('User ID')],
		colWidths: [30, 25],
		style: {
			border: ['white'],
			'padding-left': 1,
			'padding-right': 1,
		},
	});
	userTable.push([
		chalk.yellow(sanitizeText(user.username)),
		chalk.cyan(sanitizeText(user.id)),
	]);
	console.log(userTable.toString());

	if (activeQuests.length > 0) {
		const questTable = new Table({
			head: [
				chalk.white('No'),
				chalk.white('Quest Name'),
				chalk.white('Reward'),
				chalk.white('Time Left'),
				chalk.white('Status'),
			],
			colWidths: [6, 35, 20, 15, 16],
			colAligns: ['center', 'left', 'center', 'center', 'center'],
			style: {
				border: ['white'],
			},
		});

		activeQuests.forEach((quest, index) => {
			let timerColor = chalk.yellow;
			if (quest.remaining < 60 && quest.remaining > 0) {
				timerColor = chalk.red;
			}

			questTable.push([
				index + 1,
				chalk.cyan(quest.name),
				chalk.magenta(quest.reward),
				timerColor(formatTime(quest.remaining)),
				formatStatusBadge(quest.status),
			]);
		});

		console.log(chalk.bold.white('\n\u{1F4CB}  LIVE PROGRESS'));
		console.log(questTable.toString());
	}

	if (recentLogs.length > 0) {
		console.log(chalk.bold.white('\n\u{1F4DD}  RECENT EVENTS'));
		recentLogs.forEach((line) => console.log(line));
	}

	console.log(
		chalk.gray(
			`\n>> Auto-check every ${CHECK_INTERVAL_MINUTES}m | Auto-claim: ${AUTO_CLAIM ? 'ON' : 'OFF'} | Press Ctrl+C to stop.`,
		),
	);
}

async function runWithConcurrency<T, R>(
	items: T[],
	limit: number,
	worker: (item: T) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
	const results: PromiseSettledResult<R>[] = [];
	for (let i = 0; i < items.length; i += limit) {
		const batch = items.slice(i, i + limit);
		const batchResults = await Promise.allSettled(batch.map(worker));
		results.push(...batchResults);
	}
	return results;
}

async function runQuestCycle(user: UserInfo) {
	if (isCycleRunning) return;
	isCycleRunning = true;

	try {
		console.log(chalk.cyan('\n🔍 Checking for quests...'));
		await client.fetchQuests();
		const manager = client.questManager;
		if (!manager) return;

		if (AUTO_CLAIM) {
			const preClaimed = await manager.claimAllRewards();
			preClaimed
				.filter((c) => c.claimed)
				.forEach((c) =>
					pushLog(
						chalk.green(
							`🎁 Auto-claimed reward: ${sanitizeText(c.questName)}`,
						),
					),
				);
		}

		const validQuests = manager.filterQuestsValid();
		if (validQuests.length === 0) {
			activeQuests = [];
			renderScreen(
				user,
				`IDLE - No new quests. Next check in ${CHECK_INTERVAL_MINUTES}m...`,
			);
			return;
		}

		activeQuests = validQuests.map((quest) => {
			const details = getQuestData(quest, manager);
			return {
				id: quest.id,
				name: details.name,
				reward: details.reward,
				remaining: details.duration,
				status: 'Running',
			};
		});

		countdownTimer = setInterval(() => {
			activeQuests.forEach((quest) => {
				if (quest.status === 'Running' && quest.remaining > 0) {
					quest.remaining--;
				}
			});
			renderScreen(user);
		}, 1000);

		const results = await runWithConcurrency(
			validQuests,
			MAX_CONCURRENT_QUESTS,
			(quest) =>
				manager.doingQuest(quest, {
					autoClaim: AUTO_CLAIM,
					onProgress: (questId, remaining, status) => {
						const item = activeQuests.find((q) => q.id === questId);
						if (item) {
							item.remaining = remaining;
							item.status = status;
						}
					},
				}),
		);

		if (countdownTimer) {
			clearInterval(countdownTimer);
			countdownTimer = null;
		}

		results.forEach((result, index) => {
			const item = activeQuests[index];
			if (!item) return;
			if (result.status === 'fulfilled') {
				item.remaining = 0;
				item.status = 'Done';
			} else if (item.status === 'Running') {
				item.status = 'Failed';
			}
		});

		renderScreen(
			user,
			`CYCLE FINISHED - Next check in ${CHECK_INTERVAL_MINUTES}m...`,
		);

		console.log(chalk.bold.white('\n\u2705  FINAL EXECUTION REPORT'));
		const reportTable = new Table({
			head: ['Quest', 'Result', 'Detail'],
			style: { border: ['white'] },
		});

		results.forEach((result, index) => {
			const currentQuest = activeQuests[index];
			if (!currentQuest) return;

			if (result.status === 'fulfilled') {
				const detail = result.value || currentQuest.reward || 'Completed';
				reportTable.push([
					currentQuest.name,
					chalk.green('SUCCESS'),
					chalk.yellow(sanitizeText(String(detail))),
				]);
			} else {
				const reasonMessage = sanitizeErrorMessage(result.reason);
				reportTable.push([
					currentQuest.name,
					chalk.red(currentQuest.status.toUpperCase()),
					chalk.red(reasonMessage.substring(0, 36)),
				]);
			}
		});

		console.log(reportTable.toString());
	} catch (err: any) {
		const status = err?.status ?? err?.rawError?.code;
		if (status === 401) {
			console.error(
				chalk.red(
					'\n❌ Discord returned 401 Unauthorized. Please update TOKEN in .env and restart.',
				),
			);
			process.exit(1);
		}
		console.error(
			chalk.yellow(
				`\n⚠️ Quest cycle error: ${sanitizeErrorMessage(err)}. Will retry next cycle.`,
			),
		);
	} finally {
		if (countdownTimer) {
			clearInterval(countdownTimer);
			countdownTimer = null;
		}
		isCycleRunning = false;
	}
}

function handleFatalAuthError(err: unknown) {
	const status = (err as any)?.status;
	const msg = sanitizeErrorMessage(err);
	if (status === 401 || msg.includes('Authentication failed')) {
		console.error(
			chalk.red(
				'\n❌ Discord authentication failed. Your TOKEN in .env is invalid or expired. Update TOKEN and run again.',
			),
		);
		process.exit(1);
	}
	console.error(chalk.yellow('⚠️ Gateway/Client error:'), msg);
}

client.on('error', handleFatalAuthError);
client.websocketManager.on('error', (err) => handleFatalAuthError(err?.error ?? err));

client.once(
	GatewayDispatchEvents.Ready,
	async ({ data }: { data: { user: UserInfo } }) => {
		await runQuestCycle(data.user);
		pollTimer = setInterval(
			() => void runQuestCycle(data.user),
			CHECK_INTERVAL_MINUTES * 60 * 1000,
		);
	},
);

async function shutdown() {
	if (pollTimer) clearInterval(pollTimer);
	if (countdownTimer) clearInterval(countdownTimer);
	try {
		await client.websocketManager.destroy();
	} catch {
		// Ignore teardown errors
	}
	console.log(chalk.gray('\n👋 Shutting down Auto-Quest bot...'));
	process.exit(0);
}

process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());

client.connect();
