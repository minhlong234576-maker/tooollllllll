import { Client, APIGatewayBotInfo } from '@discordjs/core';
import { RequestInit } from 'undici';
import { REST, DefaultRestOptions, ResponseLike } from '@discordjs/rest';
import { WebSocketManager, WebSocketShard } from '@discordjs/ws';
import { GatewaySendPayload, GatewayOpcodes } from 'discord-api-types/v10';
import { QuestManager } from './questManager';
import { AllQuestsResponse } from './interface';
import { Constants } from './constants';

const SUPER_PROPERTIES_B64 = Buffer.from(
	JSON.stringify(Constants.Properties),
).toString('base64');

async function makeRequest(
	url: string,
	init: RequestInit,
): Promise<ResponseLike> {
	if (init.headers) {
		const myHeaders = new Headers(init.headers as any);
		if (myHeaders.has('User-Agent')) {
			myHeaders.set('User-Agent', Constants.USER_AGENT);
		}
		if (myHeaders.has('Authorization')) {
			myHeaders.set(
				'Authorization',
				myHeaders.get('Authorization')!.replace('Bot ', ''),
			);
		}
		myHeaders.set('accept-language', 'vi');
		myHeaders.set('origin', 'https://discord.com');
		myHeaders.set('pragma', 'no-cache');
		myHeaders.set('priority', 'u=1, i');
		myHeaders.set('referer', 'https://discord.com/channels/@me');
		myHeaders.set('sec-ch-ua', '"Not)A;Brand";v="8", "Chromium";v="138"');
		myHeaders.set('sec-ch-ua-mobile', '?0');
		myHeaders.set('sec-ch-ua-platform', '"Windows"');
		myHeaders.set('sec-fetch-dest', 'empty');
		myHeaders.set('sec-fetch-mode', 'cors');
		myHeaders.set('sec-fetch-site', 'same-origin');
		myHeaders.set('x-debug-options', 'bugReporterEnabled');
		myHeaders.set('x-discord-locale', 'en-US');
		myHeaders.set('x-discord-timezone', 'Asia/Saigon');
		myHeaders.set('x-super-properties', SUPER_PROPERTIES_B64);
		init.headers = Object.fromEntries(myHeaders.entries());
	}
	return DefaultRestOptions.makeRequest(url, init);
}

const originalSend = WebSocketShard.prototype.send;
WebSocketShard.prototype.send = async function (payload: GatewaySendPayload) {
	if (payload.op === GatewayOpcodes.Identify) {
		payload.d = {
			token: payload.d.token,
			properties: {
				...Constants.Properties,
				is_fast_connect: false,
				gateway_connect_reasons: 'AppSkeleton',
			},
			capabilities: 0,
			presence: payload.d.presence,
			compress: payload.d.compress,
			client_state: {
				guild_versions: {},
			},
		} as any;
	}
	return originalSend.call(this, payload);
};

export class ClientQuest extends Client {
	public questManager: QuestManager | null = null;
	public websocketManager: WebSocketManager;
	constructor(token: string) {
		const rest = new REST({ version: '10', makeRequest }).setToken(token);
		const gateway = new WebSocketManager({
			token: token,
			intents: 0,
			rest,
		});
		gateway.fetchGatewayInformation = (
			force?: boolean,
		): Promise<APIGatewayBotInfo> => {
			return Promise.resolve({
				url: 'wss://gateway.discord.gg',
				shards: 1,
				session_start_limit: {
					total: 1000,
					remaining: 1000,
					reset_after: 14400000,
					max_concurrency: 1,
				},
			});
		};
		super({ rest, gateway });
		this.websocketManager = gateway;
	}
	connect() {
		return this.websocketManager.connect();
	}
	fetchQuests() {
		return this.rest.get('/quests/@me').then((response) => {
			this.questManager = QuestManager.fromResponse(
				this,
				response as AllQuestsResponse,
			);
			return this.questManager;
		});
	}
}
