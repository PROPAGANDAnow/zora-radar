import dotenv from 'dotenv';
dotenv.config();

import TelegramBot from 'node-telegram-bot-api';
import DB, { BalanceSnapshot } from '../db/index';
import { SnapshotService } from './snapshots';

const PROFILE_MONITOR_INTERVAL_MINUTES = 5;
const PROFILE_MONITOR_INTERVAL_MS = PROFILE_MONITOR_INTERVAL_MINUTES * 60 * 1000;

interface QueuedMessage {
    chatId: number;
    message: string;
    parseMode?: 'MarkdownV2' | 'HTML' | 'Markdown';
    disableWebPreview?: boolean;
    retryCount?: number;
}

interface TokenEvent {
    type: 'token_sold' | 'token_increased';
    profile_handle: string;
    token: {
        name: string;
        address: string;
        creator_address: string;
        balance_formatted: string;
        price_usdc: number;
        value_usdc: number;
        previous_balance: string;
        balance_change: string;
        previous_value_usdc: number;
        value_change_usdc: number;
    };
    timestamp: string;
}

export class ProfileMonitor {
    private bot: TelegramBot;
    private messageQueue: QueuedMessage[] = [];
    private isProcessingQueue = false;
    private readonly MAX_RETRIES = 3;
    private readonly MONITORING_INTERVAL = PROFILE_MONITOR_INTERVAL_MS; // 5 minutes
    
    private static readonly processingProfiles = new Set<string>();
    
    private static notificationsPaused: boolean = false;

    constructor(bot: TelegramBot) {
        this.bot = bot;
    }

    static pauseNotifications(): void {
        ProfileMonitor.notificationsPaused = false;
        console.log('🔇 All user notifications have been PAUSED');
    }

    static resumeNotifications(): void {
        ProfileMonitor.notificationsPaused = false;
        console.log('🔔 All user notifications have been RESUMED');
    }

    static areNotificationsPaused(): boolean {
        return ProfileMonitor.notificationsPaused;
    }

    static isProfileBeingProcessed(profileHandle: string): boolean {
        return ProfileMonitor.processingProfiles.has(profileHandle.toLowerCase());
    }

    static acquireProfileLock(profileHandle: string): boolean {
        const normalizedHandle = profileHandle.toLowerCase();
        if (ProfileMonitor.processingProfiles.has(normalizedHandle)) {
            return false; // Lock already held
        }
        ProfileMonitor.processingProfiles.add(normalizedHandle);
        return true;
    }

    static releaseProfileLock(profileHandle: string): void {
        const normalizedHandle = profileHandle.toLowerCase();
        ProfileMonitor.processingProfiles.delete(normalizedHandle);
    }

    async startMonitoring(): Promise<void> {
        console.log('🚀 Starting profile monitoring...');

        // Initial health check
        try {
            await DB.checkHealth();
        } catch (error) {
            console.error('❌ Database health check failed, skipping monitoring cycle');
            return;
        }

        // Start monitoring loop
        while (true) {
            try {
                // Get all followed profiles
                const profiles = await DB.getAllFollowedProfiles();
                console.log(`📋 Found ${profiles.length} profiles to monitor`);

                // Get recent token count from database as estimate
                const profilePromises = profiles.map(async (profileHandle) => {
                    try {
                        const estimatedTokens = await this.getEstimatedTokenCount(profileHandle);
                        const dynamicTimeout = Math.min(2 * 60 * 1000 + Math.floor(estimatedTokens / 1000) * 30 * 1000, 10 * 60 * 1000);
                        console.log(`⏱️ Processing ${profileHandle} with ${dynamicTimeout/1000}s timeout (estimated ${estimatedTokens} tokens)`);
                        await this.processProfileWithTimeout(profileHandle, dynamicTimeout);
                    } catch (error) {
                        console.error(`❌ Error processing profile ${profileHandle}:`, error);
                    }
                });

                const results = await Promise.allSettled(profilePromises);
                const successful = results.filter(r => r.status === 'fulfilled').length;
                const failed = results.filter(r => r.status === 'rejected').length;
                console.log(`✅ Profile monitoring cycle completed: ${successful} successful, ${failed} failed`);

                await DB.vacuum();

            } catch (error) {
                console.error('❌ Error during profile snapshot monitoring:', error);
            }

            await this.sleep(this.MONITORING_INTERVAL);
        }
    }

    private async processProfileWithTimeout(profileHandle: string, timeoutMs: number): Promise<void> {
        return new Promise(async (resolve, reject) => {
            const timeout = setTimeout(() => {
                reject(new Error(`Profile ${profileHandle} processing timed out after ${timeoutMs}ms`));
            }, timeoutMs);

            try {
                await this.checkProfile(profileHandle);
                clearTimeout(timeout);
                resolve();
            } catch (error) {
                clearTimeout(timeout);
                reject(error);
            }
        });
    }

    private async checkProfile(profileHandle: string): Promise<void> {
        if (!ProfileMonitor.acquireProfileLock(profileHandle)) {
            console.log(`⏭️ Skipping ${profileHandle} - already being processed`);
            return;
        }

        try {
            const followers = await DB.getProfileFollowers(profileHandle);
            if (followers.length === 0) {
                console.log(`⚠️ No followers for ${profileHandle}, cleaning up...`);
                await DB.cleanupOrphanedProfile(profileHandle);
                return;
            }

            const snapshotResult = await SnapshotService.captureSnapshot(profileHandle);

            const snapshotHistory = await DB.getSnapshotHistory(profileHandle);

            const tokensWithMultipleSnapshots = Array.from(snapshotHistory.values()).filter((tokenSnapshots: BalanceSnapshot[]) => tokenSnapshots.length >= 2);
            const totalTokens = snapshotHistory.size;
            
            console.log(`📊 ${profileHandle}: ${totalTokens} total tokens, ${tokensWithMultipleSnapshots.length} with multiple snapshots`);

            if (tokensWithMultipleSnapshots.length === 0) {
                console.log(`📋 Not enough snapshot history for ${profileHandle}, skipping notifications`);
                return;
            }

            const tokenEvents = await this.detectTokenChangesFromHistory(profileHandle, snapshotHistory);

            if (ProfileMonitor.areNotificationsPaused()) {
                console.log(`🔇 Notifications are paused - skipping ${tokenEvents.length} events for ${profileHandle}`);
            } else {
                let eventsToSend = tokenEvents;
                if (tokenEvents.length > 3) {
                    eventsToSend = tokenEvents
                        .sort((a, b) => Math.abs(b.token.value_change_usdc) - Math.abs(a.token.value_change_usdc))
                        .slice(0, 3);
                    
                    console.log(`📊 ${profileHandle}: Limiting to top 3 of ${tokenEvents.length} events by USD value`);
                    console.log(`   Skipped: ${tokenEvents.length - 3} lower-value events`);
                }

                for (const event of eventsToSend) {
                    this.logNotificationEvent(event);
                    
                    const message = this.formatTokenEventMessage(event);                                                              
                    for (const chatId of followers) {
                        await this.addToQueue({
                            chatId,
                            message,
                            parseMode: 'MarkdownV2',
                            disableWebPreview: false
                        });
                    }                
                }

                console.log(`📊 ${profileHandle}: ${eventsToSend.length} notifications sent`);
                if (eventsToSend.length < tokenEvents.length) {
                    console.log(`   (${tokenEvents.length - eventsToSend.length} additional events detected but not sent)`);
                }
            }

        } catch (error) {
            console.error(`❌ Error checking profile ${profileHandle}:`, error);
        } finally {
            ProfileMonitor.releaseProfileLock(profileHandle);
        }
    }

    private async detectTokenChangesFromHistory(
        profileHandle: string,
        snapshotHistory: Map<string, BalanceSnapshot[]>
    ): Promise<TokenEvent[]> {
        const allEvents: TokenEvent[] = [];
        const USD_THRESHOLD = 1.0; // Minimum $1 USD value change to trigger notification
        
        let changedTokensCount = 0;
        let belowThresholdCount = 0;

        for (const [tokenAddress, tokenSnapshots] of snapshotHistory) {
            if (tokenSnapshots.length < 2) {
                continue;
            }

            const currentSnapshot = tokenSnapshots[0];
            const previousSnapshot = tokenSnapshots[1];
            
            console.log(`🔍 ${profileHandle} - ${currentSnapshot.token_name}: Comparing snapshot ${currentSnapshot.snapshot_timestamp} vs ${previousSnapshot.snapshot_timestamp}`);

            const previousBalance = Number(previousSnapshot.balance_formatted);
            const currentBalance = Number(currentSnapshot.balance_formatted);
            const valueChange = Math.abs(currentSnapshot.value_usdc - previousSnapshot.value_usdc);
            
            if (previousBalance !== currentBalance && valueChange >= USD_THRESHOLD) {
                const eventType: TokenEvent['type'] = currentBalance === 0 ? 'token_sold' : 'token_increased';
                const tokenEvent = await this.createTokenEvent(
                    eventType, 
                    profileHandle, 
                    currentSnapshot, 
                    previousSnapshot
                );
                allEvents.push(tokenEvent);
                changedTokensCount++;
                
                console.log(`📈 ${profileHandle} - ${currentSnapshot.token_name}: ${eventType} detected, value change: $${valueChange.toFixed(2)}`);
            } else if (previousBalance !== currentBalance) {
                belowThresholdCount++;
                console.log(`💸 ${profileHandle} - ${currentSnapshot.token_name}: Balance changed but below $${USD_THRESHOLD} threshold (${valueChange.toFixed(2)})`);
            }
        }

        console.log(`🎯🎯🎯 ${profileHandle}: ${allEvents.length} notifications generated from snapshot history`);

        return allEvents;
    }

    private async createTokenEvent(
        eventType: TokenEvent['type'],
        profileHandle: string,
        currentSnapshot: BalanceSnapshot,
        previousSnapshot: BalanceSnapshot | null
    ): Promise<TokenEvent> {
        const currentBalance = Number(currentSnapshot.balance_formatted);
        const currentValue = currentSnapshot.value_usdc;
        
        const previousBalance = previousSnapshot ? Number(previousSnapshot.balance_formatted) : 0;
        const previousValue = previousSnapshot ? previousSnapshot.value_usdc : 0;
        
        const balanceChange = currentBalance - previousBalance;
        const valueChange = currentValue - previousValue;

        return {
            type: eventType,
            profile_handle: profileHandle,
            token: {
                name: currentSnapshot.token_name,
                address: currentSnapshot.token_address,
                creator_address: currentSnapshot.creator_address,
                balance_formatted: currentSnapshot.balance_formatted,
                price_usdc: currentSnapshot.price_usdc,
                value_usdc: currentSnapshot.value_usdc,
                previous_balance: previousSnapshot?.balance_formatted || '0',
                balance_change: balanceChange.toString(),
                previous_value_usdc: previousValue,
                value_change_usdc: valueChange
            },
            timestamp: currentSnapshot.snapshot_timestamp
        };
    }

    private formatTokenEventMessage(event: TokenEvent): string {
        const escapedProfile = event.profile_handle.replace(/[_*[\]()~`>#+\-=|{}.!]/g, '\\$&');
        const escapedToken = event.token.name.replace(/[_*[\]()~`>#+\-=|{}.!]/g, '\\$&');
        const tokenUrl = `https://zora\\.co/coin/base\\:${event.token.address}`;

        let message = '';
        const valueChange = event.token.value_change_usdc;
        const emoji = valueChange >= 0 ? '📈' : '📉';

        if (event.type === 'token_sold') {
            message = `🔊 *${escapedProfile}* sold tokens\n`;
        } else {
            message = `🔊 *${escapedProfile}* bought tokens\n`;
        }

        message += `🪙 Token: *${escapedToken}*\n`;
        message += `🔗 ${tokenUrl}\n`;
        message += `💰 Holdings: $${event.token.previous_value_usdc.toFixed(2)} → $${event.token.value_usdc.toFixed(2)} `;
        message += `\\(${valueChange >= 0 ? '\\+' : '\\-'}$${Math.abs(valueChange).toFixed(2)} ${emoji}\\)`;

        return message;
    }

    private async addToQueue(msg: QueuedMessage): Promise<void> {
        this.messageQueue.push(msg);
        if (!this.isProcessingQueue) {
            this.processQueue();
        }
    }

    private async processQueue(): Promise<void> {
        if (this.messageQueue.length === 0) {
            this.isProcessingQueue = false;
            return;
        }

        this.isProcessingQueue = true;
        const msg = this.messageQueue[0];

        try {
            await this.bot.sendMessage(msg.chatId, msg.message, {
                parse_mode: msg.parseMode,
                disable_web_page_preview: msg.disableWebPreview
            });

            this.messageQueue.shift();

            await this.sleep(200);

            this.processQueue();

        } catch (error: any) {
            if (error.response?.body?.error_code === 429) {
                const retryAfter = error.response?.body?.parameters?.retry_after ||
                    error.response?.headers?.['retry-after'] ||
                    5;

                console.log(`⏳ Rate limited, waiting ${retryAfter}s before retry...`);
                await this.sleep(retryAfter * 1000);

                msg.retryCount = (msg.retryCount || 0) + 1;

                if (msg.retryCount >= this.MAX_RETRIES) {
                    console.error(`❌ Failed to send message after ${this.MAX_RETRIES} retries, skipping...`);
                    this.messageQueue.shift();
                }

            } else if (error.response?.body?.error_code === 403) {
                console.log(`🚫 User ${msg.chatId} blocked the bot, removing from database...`);
                try {
                    await DB.removeBlockedUser(msg.chatId);
                } catch (dbError) {
                    console.error(`❌ Failed to remove blocked user ${msg.chatId}:`, dbError);
                }
                this.messageQueue.shift();

            } else {
                console.error(`❌ Failed to send message to chat ${msg.chatId}:`, error);
                this.messageQueue.shift();
            }

            this.processQueue();
        }
    }

    private async getEstimatedTokenCount(profileHandle: string): Promise<number> {
        try {
            const db = await DB.getInstance();
            const result = await db.get<{ token_count: number }>(
                `SELECT COUNT(DISTINCT token_address) as token_count 
                 FROM token_snapshots 
                 WHERE profile_handle = ?`,
                [profileHandle.toLowerCase()]
            );
            return result?.token_count || 1000; // Default estimate if unknown
        } catch (error) {
            console.error(`Error estimating token count for ${profileHandle}:`, error);
            return 1000; // Safe default
        }
    }

    private sleep(ms: number): Promise<void> {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    private logNotificationEvent(event: TokenEvent): void {
        const previousBalance = Number(event.token.previous_balance);
        const currentBalance = Number(event.token.balance_formatted);
        const previousValue = event.token.previous_value_usdc;
        const currentValue = event.token.value_usdc;
        const valueChange = event.token.value_change_usdc;
        const balanceChange = Number(event.token.balance_change);
        
        console.log(`🔔 NOTIFICATION: ${event.profile_handle} - ${event.token.name}`);
        console.log(`   Event Type: ${event.type}`);
        console.log(`   Token Address: ${event.token.address}`);
        console.log(`   Price per Token: $${event.token.price_usdc.toFixed(6)}`);
        console.log(`   Balance Change:`);
        console.log(`     Previous: ${previousBalance.toLocaleString()} tokens ($${previousValue.toFixed(2)})`);
        console.log(`     Current:  ${currentBalance.toLocaleString()} tokens ($${currentValue.toFixed(2)})`);
        console.log(`     Delta:    ${balanceChange >= 0 ? '+' : ''}${balanceChange.toLocaleString()} tokens (${valueChange >= 0 ? '+' : ''}$${valueChange.toFixed(2)})`);
        console.log(`   Trigger: Value change of $${Math.abs(valueChange).toFixed(2)} exceeded $1.00 threshold`);
        console.log(`   Timestamp: ${event.timestamp}`);
        console.log(`   Zora URL: https://zora.co/coin/base:${event.token.address}`);
        console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
    }
} 