import { ClientQuest } from './client';
import type { AllQuestsResponse, QuestTaskConfigType } from './interface';
import { Quest } from './quest';

export type QuestRunStatus = 'Running' | 'Done' | 'Unsupported' | 'Failed';

export type QuestProgressCallback = (
	questId: string,
	remainingSeconds: number,
	status: QuestRunStatus,
) => void;

export type ClaimResult = {
	questId: string;
	questName: string;
	claimed: boolean;
	reason?: string;
};

export const SUPPORTED_TASKS: QuestTaskConfigType[] = [
	'WATCH_VIDEO',
	'PLAY_ON_DESKTOP',
	'STREAM_ON_DESKTOP',
	'PLAY_ACTIVITY',
	'WATCH_VIDEO_ON_MOBILE',
] as QuestTaskConfigType[];

const SNOWFLAKE_RE = /^\d{15,22}$/;

function assertSnowflake(id: string, label = 'ID'): string {
	if (!SNOWFLAKE_RE.test(id)) {
		throw new Error(`Invalid ${label} format`);
	}
	return id;
}

export class QuestManager implements Iterable<Quest> {
	private readonly quests = new Map<string, Quest>();
	public readonly client: ClientQuest;
	private cachedActivityChannelId: string | null | undefined = undefined;

	constructor(client: ClientQuest, quests: Quest[] = []) {
		this.client = client;
		quests.forEach((quest) => this.quests.set(quest.id, quest));
	}

	static fromResponse(
		client: ClientQuest,
		response: AllQuestsResponse,
	): QuestManager {
		return new QuestManager(
			client,
			response.quests.map((quest) => Quest.create(quest)),
		);
	}

	[Symbol.iterator](): IterableIterator<Quest> {
		return this.quests.values();
	}

	get size(): number {
		return this.quests.size;
	}

	list(): Quest[] {
		return Array.from(this.quests.values());
	}

	get(id: string): Quest | undefined {
		return this.quests.get(id);
	}

	upsert(quest: Quest): void {
		this.quests.set(quest.id, quest);
	}

	remove(id: string): boolean {
		return this.quests.delete(id);
	}

	clear(): void {
		this.quests.clear();
		this.cachedActivityChannelId = undefined;
	}

	getExpired(date: Date = new Date()): Quest[] {
		return this.list().filter((quest) => quest.isExpired(date));
	}

	getCompleted(): Quest[] {
		return this.list().filter((quest) => quest.isCompleted());
	}

	getClaimable(): Quest[] {
		return this.list().filter(
			(quest) => quest.isCompleted() && !quest.hasClaimedRewards(),
		);
	}

	hasQuest(id: string): boolean {
		return this.quests.has(id);
	}

	filterQuestsValid(): Quest[] {
		return this.list().filter(
			(quest) =>
				quest.id !== '1412491570820812933' &&
				!quest.isCompleted() &&
				!quest.isExpired(),
		);
	}

	getTaskConfig(quest: Quest) {
		const config = quest.config as unknown as Record<string, any>;
		return config?.task_config_v2 ?? quest.config?.task_config;
	}

	getTaskType(quest: Quest): QuestTaskConfigType | undefined {
		const taskConfig = this.getTaskConfig(quest);
		return SUPPORTED_TASKS.find((x) => taskConfig?.tasks?.[x] != null);
	}

	getQuestName(quest: Quest): string {
		return quest.config?.messages?.quest_name?.trim() || quest.id;
	}

	getApplicationData(ids: string[]) {
		const query = new URLSearchParams();
		ids.forEach((id) => query.append('application_ids', assertSnowflake(id, 'applicationId')));
		return this.client.rest.get(`/applications/public`, {
			query,
		}) as Promise<
			{
				id: string;
				name: string;
				icon: string;
				description: string;
				executables: {
					os: string;
					name: string;
					is_launcher: boolean;
				}[];
			}[]
		>;
	}

	async acceptQuest(questId: string) {
		const safeId = assertSnowflake(questId, 'questId');
		return this.client.rest
			.post(`/quests/${safeId}/enroll`, {
				body: {
					location: 11,
					is_targeted: false,
					metadata_raw: null,
				},
			})
			.then((r) => {
				const quest = this.get(safeId);
				quest?.updateUserStatus(r as any);
				return quest;
			});
	}

	async claimQuest(questId: string): Promise<ClaimResult> {
		const safeId = assertSnowflake(questId, 'questId');
		const quest = this.get(safeId);
		const questName = quest ? this.getQuestName(quest) : safeId;
		try {
			const res = await this.client.rest.post(
				`/quests/${safeId}/claim-reward`,
				{
					body: {
						platform: 0,
						location: 11,
					},
				},
			);
			quest?.updateUserStatus(res as any);
			return { questId: safeId, questName, claimed: true };
		} catch (err: any) {
			const message = err?.rawError?.message || err?.message || 'Cannot auto-claim';
			return { questId: safeId, questName, claimed: false, reason: message };
		}
	}

	async claimAllRewards(): Promise<ClaimResult[]> {
		const claimable = this.getClaimable();
		const results: ClaimResult[] = [];
		for (const quest of claimable) {
			results.push(await this.claimQuest(quest.id));
		}
		return results;
	}

	private async timeout(ms: number) {
		return new Promise((resolve) => setTimeout(resolve, ms));
	}

	private async withRetry<T>(
		fn: () => Promise<T>,
		maxRetries = 3,
		delayMs = 5000,
	): Promise<T> {
		let lastError: unknown;
		for (let attempt = 1; attempt <= maxRetries; attempt++) {
			try {
				return await fn();
			} catch (err: any) {
				lastError = err;
				const status = err?.status;
				if (
					typeof status === 'number' &&
					status >= 400 &&
					status < 500 &&
					status !== 429
				) {
					throw err;
				}
				if (attempt < maxRetries) {
					const retryAfterSec = Number(err?.rawError?.retry_after);
					const waitMs =
						status === 429 && !Number.isNaN(retryAfterSec) && retryAfterSec > 0
							? Math.ceil(retryAfterSec * 1000) + 500
							: delayMs * attempt;
					await this.timeout(waitMs);
				}
			}
		}
		throw lastError;
	}

	private async getActivityChannelId(): Promise<string | null> {
		if (this.cachedActivityChannelId !== undefined) {
			return this.cachedActivityChannelId;
		}

		try {
			const dms = (await this.client.rest.get(
				'/users/@me/channels',
			)) as { id: string }[];
			if (Array.isArray(dms) && dms.length > 0) {
				this.cachedActivityChannelId = dms[0].id;
				return this.cachedActivityChannelId;
			}
		} catch {
			// Fallback to guild voice channels
		}

		try {
			const guilds = (await this.client.rest.get(
				'/users/@me/guilds',
			)) as { id: string }[];
			for (const guild of guilds.slice(0, 10)) {
				const safeGuildId = assertSnowflake(guild.id, 'guildId');
				const channels = (await this.client.rest.get(
					`/guilds/${safeGuildId}/channels`,
				)) as { id: string; type: number }[];
				const voice = channels.find(
					(c) => c.type === 2 || c.type === 13,
				);
				if (voice) {
					this.cachedActivityChannelId = voice.id;
					return this.cachedActivityChannelId;
				}
			}
		} catch {
			// No accessible voice channel
		}

		this.cachedActivityChannelId = null;
		return null;
	}

	private async runVideoQuest(
		quest: Quest,
		safeQuestId: string,
		secondsNeeded: number,
		secondsDone: number,
		onProgress?: QuestProgressCallback,
	): Promise<void> {
		const maxFuture = 10;
		const speed = 7;
		const intervalMs = 1000;
		const enrolledAt = new Date(
			quest.userStatus?.enrolled_at ?? Date.now(),
		).getTime();
		const maxIterations = Math.ceil(secondsNeeded / speed) + 30;
		let completed = false;
		let done = secondsDone;

		for (let i = 0; i < maxIterations; i++) {
			const maxAllowed =
				Math.floor((Date.now() - enrolledAt) / 1000) + maxFuture;
			const diff = maxAllowed - done;
			const timestamp = done + speed;

			if (diff >= speed) {
				const res = (await this.withRetry(() =>
					this.client.rest.post(
						`/quests/${safeQuestId}/video-progress`,
						{
							body: {
								timestamp: Math.min(
									secondsNeeded,
									timestamp + Math.random(),
								),
							},
						},
					),
				)) as any;
				if (res) {
					quest.updateUserStatus(res);
				}
				completed = res?.completed_at != null;
				done = Math.min(secondsNeeded, timestamp);
				onProgress?.(
					quest.id,
					Math.max(0, secondsNeeded - done),
					'Running',
				);
			}

			if (timestamp >= secondsNeeded || completed) {
				break;
			}
			await this.timeout(intervalMs);
		}

		if (!completed) {
			const res = await this.withRetry(() =>
				this.client.rest.post(`/quests/${safeQuestId}/video-progress`, {
					body: { timestamp: secondsNeeded },
				}),
			);
			quest.updateUserStatus(res as any);
		}
	}

	private async runPlayOnDesktopQuest(
		quest: Quest,
		safeQuestId: string,
		secondsNeeded: number,
		initialDone: number,
		onProgress?: QuestProgressCallback,
	): Promise<void> {
		const intervalMs = 60_000;
		const applicationId = quest.config?.application?.id ?? quest.config?.id;
		const maxHeartbeats = Math.ceil(secondsNeeded / 60) + 5;
		let lastProgress = initialDone;
		let stalledCount = 0;

		for (let i = 0; i < maxHeartbeats; i++) {
			const res = (await this.withRetry(() =>
				this.client.rest.post(`/quests/${safeQuestId}/heartbeat`, {
					body: {
						application_id: applicationId,
						terminal: false,
					},
				}),
			)) as any;
			quest.updateUserStatus(res);

			const currentDone =
				(quest.userStatus?.progress?.PLAY_ON_DESKTOP?.value as number) ??
				lastProgress;
			onProgress?.(
				quest.id,
				Math.max(0, secondsNeeded - currentDone),
				'Running',
			);

			if (currentDone >= secondsNeeded || quest.isCompleted()) {
				const finalRes = await this.withRetry(() =>
					this.client.rest.post(`/quests/${safeQuestId}/heartbeat`, {
						body: {
							application_id: applicationId,
							terminal: true,
						},
					}),
				);
				quest.updateUserStatus(finalRes as any);
				return;
			}

			if (currentDone <= lastProgress) {
				stalledCount++;
				if (stalledCount >= 3) {
					onProgress?.(quest.id, 0, 'Unsupported');
					throw new Error('PLAY_ON_DESKTOP stalled (requires Desktop App)');
				}
			} else {
				stalledCount = 0;
				lastProgress = currentDone;
			}

			await this.timeout(intervalMs);
		}

		throw new Error('PLAY_ON_DESKTOP heartbeat timeout');
	}

	private async runPlayActivityQuest(
		quest: Quest,
		safeQuestId: string,
		secondsNeeded: number,
		onProgress?: QuestProgressCallback,
	): Promise<void> {
		const channelId = await this.getActivityChannelId();
		if (!channelId) {
			onProgress?.(quest.id, 0, 'Unsupported');
			throw new Error('No DM or voice channel found for activity');
		}
		const streamKey = `call:${channelId}:1`;
		const intervalMs = 20_000;
		const maxHeartbeats = Math.ceil(secondsNeeded / 20) + 10;
		let lastProgress = 0;
		let stalledCount = 0;

		for (let i = 0; i < maxHeartbeats; i++) {
			const res = (await this.withRetry(() =>
				this.client.rest.post(`/quests/${safeQuestId}/heartbeat`, {
					body: { stream_key: streamKey, terminal: false },
				}),
			)) as any;
			quest.updateUserStatus(res);

			const progress = res?.progress?.PLAY_ACTIVITY?.value ?? 0;
			onProgress?.(
				quest.id,
				Math.max(0, secondsNeeded - progress),
				'Running',
			);

			if (progress >= secondsNeeded || quest.isCompleted()) {
				const finalRes = await this.withRetry(() =>
					this.client.rest.post(`/quests/${safeQuestId}/heartbeat`, {
						body: { stream_key: streamKey, terminal: true },
					}),
				);
				quest.updateUserStatus(finalRes as any);
				return;
			}

			if (progress <= lastProgress) {
				stalledCount++;
				if (stalledCount >= 5) {
					throw new Error('PLAY_ACTIVITY stalled');
				}
			} else {
				stalledCount = 0;
				lastProgress = progress;
			}

			await this.timeout(intervalMs);
		}

		throw new Error('PLAY_ACTIVITY heartbeat timeout');
	}

	async doingQuest(
		quest: Quest,
		options?: {
			autoClaim?: boolean;
			onProgress?: QuestProgressCallback;
		},
	): Promise<string> {
		const autoClaim = options?.autoClaim ?? true;
		const onProgress = options?.onProgress;
		const safeQuestId = assertSnowflake(quest.id, 'questId');
		const questName = this.getQuestName(quest);

		if (!quest.isEnrolledQuest()) {
			await this.withRetry(() => this.acceptQuest(safeQuestId));
		}

		const taskConfig = this.getTaskConfig(quest);
		const taskName = this.getTaskType(quest);

		if (!taskName) {
			onProgress?.(quest.id, 0, 'Unsupported');
			throw new Error('Unsupported quest task type');
		}

		const secondsNeeded = taskConfig.tasks[taskName].target;
		const secondsDone = quest.userStatus?.progress?.[taskName]?.value ?? 0;

		if (
			taskName === 'WATCH_VIDEO' ||
			taskName === 'WATCH_VIDEO_ON_MOBILE'
		) {
			await this.runVideoQuest(
				quest,
				safeQuestId,
				secondsNeeded,
				secondsDone,
				onProgress,
			);
		} else if (taskName === 'PLAY_ON_DESKTOP') {
			await this.runPlayOnDesktopQuest(
				quest,
				safeQuestId,
				secondsNeeded,
				secondsDone,
				onProgress,
			);
		} else if (taskName === 'PLAY_ACTIVITY') {
			await this.runPlayActivityQuest(
				quest,
				safeQuestId,
				secondsNeeded,
				onProgress,
			);
		} else {
			onProgress?.(quest.id, 0, 'Unsupported');
			throw new Error(`${taskName} requires Discord Desktop App`);
		}

		onProgress?.(quest.id, 0, 'Done');

		if (autoClaim && !quest.hasClaimedRewards()) {
			const claim = await this.claimQuest(safeQuestId);
			return claim.claimed
				? `Claimed (${questName})`
				: 'Completed (Claim in Discord)';
		}

		return 'Completed';
	}
}
