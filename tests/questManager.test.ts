import test from 'node:test';
import assert from 'node:assert/strict';
import { Quest } from '../src/quest';
import { QuestManager } from '../src/questManager';

function makeQuestShape(overrides: Record<string, any> = {}) {
	const future = new Date(Date.now() + 86_400_000).toISOString();
	return {
		id: '1570625271126818867',
		config: {
			id: '1570625271126818867',
			config_version: 2,
			starts_at: new Date(Date.now() - 86_400_000).toISOString(),
			expires_at: future,
			application: { id: '123456789012345678', name: 'Test Game' },
			messages: { quest_name: 'Test Quest' },
			task_config: {
				type: 1,
				join_operator: 'or',
				tasks: {
					WATCH_VIDEO: { type: 'WATCH_VIDEO', target: 30 },
				},
			},
			...overrides.config,
		},
		user_status: overrides.user_status ?? null,
		targeted_content: [],
		preview: false,
		...overrides,
	} as any;
}

test('Quest.isExpired handles valid, expired, and invalid dates', () => {
	const valid = Quest.create(makeQuestShape());
	assert.equal(valid.isExpired(), false);

	const expired = Quest.create(
		makeQuestShape({
			config: { expires_at: new Date(Date.now() - 10_000).toISOString() },
		}),
	);
	assert.equal(expired.isExpired(), true);

	const invalid = Quest.create(
		makeQuestShape({ config: { expires_at: 'not-a-date' } }),
	);
	assert.equal(invalid.isExpired(), false);
});

test('Quest.updateUserStatus ignores undefined and updates valid status', () => {
	const q = Quest.create(
		makeQuestShape({ user_status: { enrolled_at: '2026-01-01T00:00:00Z' } }),
	);
	q.updateUserStatus(undefined as any);
	assert.equal(q.isEnrolledQuest(), true);

	q.updateUserStatus({
		enrolled_at: '2026-01-01T00:00:00Z',
		completed_at: '2026-01-01T00:05:00Z',
		claimed_at: null,
	} as any);
	assert.equal(q.isCompleted(), true);
	assert.equal(q.hasClaimedRewards(), false);
});

test('QuestManager filters valid and claimable quests and reads task_config_v2', () => {
	const qValid = Quest.create(makeQuestShape({ id: '1000000000000000001' }));
	const qDoneUnclaimed = Quest.create(
		makeQuestShape({
			id: '1000000000000000002',
			user_status: {
				enrolled_at: '2026-01-01T00:00:00Z',
				completed_at: '2026-01-01T00:05:00Z',
				claimed_at: null,
			},
		}),
	);
	const qV2 = Quest.create(
		makeQuestShape({
			id: '1000000000000000003',
			config: {
				expires_at: new Date(Date.now() + 86_400_000).toISOString(),
				task_config: undefined,
				task_config_v2: {
					tasks: { PLAY_ACTIVITY: { target: 60 } },
				},
			},
		}),
	);

	const manager = new QuestManager({} as any, [qValid, qDoneUnclaimed, qV2]);
	assert.deepEqual(
		manager.filterQuestsValid().map((q) => q.id),
		['1000000000000000001', '1000000000000000003'],
	);
	assert.deepEqual(
		manager.getClaimable().map((q) => q.id),
		['1000000000000000002'],
	);
	assert.equal(manager.getTaskType(qV2), 'PLAY_ACTIVITY');
});

test('QuestManager rejects invalid snowflake IDs before REST calls', async () => {
	const manager = new QuestManager({
		rest: { post: async () => ({}) },
	} as any);

	await assert.rejects(() => manager.acceptQuest('../evil'), /Invalid questId/);
	const claim = await manager.claimQuest('bad-id').catch((e) => e);
	assert.match(String(claim.message), /Invalid questId/);
});

test('QuestManager fast-fails on non-retryable 403 errors', async () => {
	let calls = 0;
	const fakeClient = {
		rest: {
			post: async () => {
				calls++;
				const err: any = new Error('Forbidden');
				err.status = 403;
				throw err;
			},
		},
	} as any;

	const q = Quest.create(makeQuestShape());
	const manager = new QuestManager(fakeClient, [q]);
	await assert.rejects(() => manager.doingQuest(q), /Forbidden/);
	assert.equal(calls, 1);
});

