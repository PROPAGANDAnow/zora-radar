import TelegramBot from 'node-telegram-bot-api';
import DB from '../db';
import ZoraService, { normalizeProfile } from '../services/zora';
import { SnapshotService } from '../services/snapshots';
import { ProfileMonitor } from '../services/profileMonitor';

const isValidAddress = (address: string): boolean => {
    return /^0x[a-fA-F0-9]{40}$/.test(address);
};

const isValidHandle = (handle: string): boolean => {
    // Remove @ if present
    const cleanHandle = handle.startsWith('@') ? handle.slice(1) : handle;
    // Zora handles must be at least 1 character long and can contain letters, numbers, and underscores
    return /^[a-zA-Z0-9_]{1,}$/.test(cleanHandle);
};

const getTokenCountForProfile = async (profileHandle: string): Promise<number> => {
    try {
        const latestTokens = await DB.getLatestProfileTokens(profileHandle);
        return latestTokens.size;
    } catch (error) {
        console.error(`Error getting token count for ${profileHandle}:`, error);
        return 0;
    }
};

export const handleHelp = async (bot: TelegramBot, msg: TelegramBot.Message): Promise<void> => {
    const isGroup = msg.chat.type === 'group' || msg.chat.type === 'supergroup';
    const chatContext = isGroup ? ' \\(group notifications\\)' : '';
    
    const helpText = `\`/follow <handle | address>\` \\- Follow profile${chatContext}
\`/unfollow <handle>\` \\- Unfollow profile  
\`/following\` \\- List followed profiles

Support this bot by referring new users with our invite link: [https://zora\\.co/invite/propaganda](https://zora.co/invite/propaganda)`;

    await bot.sendMessage(msg.chat.id, helpText, { 
        parse_mode: 'MarkdownV2',
        disable_web_page_preview: false // Enable link preview
    });
};

export async function handleFollow(bot: TelegramBot, msg: TelegramBot.Message, args: string[]): Promise<void> {
    const chatId = msg.chat.id;
    const profileInput = args[0]?.trim();

    if (!profileInput) {
        await bot.sendMessage(chatId, '❌ Please provide a profile handle or address\nExample: `/follow alice`', { parse_mode: 'MarkdownV2' });
        return;
    }

    // Send loading message
    const loadingMessage = await bot.sendMessage(chatId, '🔄 Loading profile...');

    try {
                const userInput = profileInput.startsWith('@') ? profileInput.slice(1) : profileInput;

                const profileInfo = await normalizeProfile(userInput);
        if (!profileInfo) {
            await bot.editMessageText('❌ Profile not found\\. Please check the handle or address\\.', {
                chat_id: chatId,
                message_id: loadingMessage.message_id,
                parse_mode: 'MarkdownV2'
            });
            return;
        }

        const profileHandle = profileInfo.handle;

                const isAlreadyFollowing = await DB.isProfileFollowed(profileHandle, chatId);
        if (isAlreadyFollowing) {
            await bot.editMessageText(`⚠️ You are already following *${profileHandle.replace(/[_*[\]()~`>#+\-=|{}.!]/g, '\\$&')}*`, {
                chat_id: chatId,
                message_id: loadingMessage.message_id,
                parse_mode: 'MarkdownV2'
            });
            return;
        }

                await DB.addProfileFollower(profileHandle, chatId);

        // Send success message immediately
        await bot.editMessageText(
            `✅ Following *${profileHandle.replace(/[_*[\]()~`>#+\-=|{}.!]/g, '\\$&')}*`,
            {
                chat_id: chatId,
                message_id: loadingMessage.message_id,
                parse_mode: 'MarkdownV2'
            }
        );

                setImmediate(async () => {
            try {
                                const zoraService = ZoraService.getInstance();
                const balances = await zoraService.getProfileBalances(profileHandle);
                
                if (balances.length === 0) {
                    console.log(`⚠️ Profile ${profileHandle} not found or has no tokens, removing from followers`);
                                        await DB.removeProfileFollower(profileHandle, chatId);
                    
                    // Notify user about the issue
                    await bot.sendMessage(chatId, 
                        `⚠️ Profile *${profileHandle.replace(/[_*[\]()~`>#+\-=|{}.!]/g, '\\$&')}* was not found or has no token balances\\. Unfollowed\\.`, 
                        { parse_mode: 'MarkdownV2' }
                    );
                    return;
                }

                                if (ProfileMonitor.isProfileBeingProcessed(profileHandle)) {
                    return;
                }

                                const now = new Date();
                const latestSnapshotTime = await SnapshotService.getLatestSnapshotTime(profileHandle);
                const sixtySecondsAgo = new Date(now.getTime() - 60 * 1000);

                if (!latestSnapshotTime || new Date(latestSnapshotTime) <= sixtySecondsAgo) {
                                        if (!ProfileMonitor.acquireProfileLock(profileHandle)) {
                        return;
                    }

                    try {
                                                await SnapshotService.captureSnapshot(profileHandle);
                    } finally {
                                                ProfileMonitor.releaseProfileLock(profileHandle);
                    }
                } else {
                    console.log(`✅ Recent snapshot exists for ${profileHandle}, taken at ${latestSnapshotTime} (within 60 seconds)`);
                }
            } catch (error) {
                console.error(`❌ Error in background validation/snapshot for ${profileHandle}:`, error);
                
                // If validation fails, remove from followers and notify user
                try {
                    await DB.removeProfileFollower(profileHandle, chatId);
                    await bot.sendMessage(chatId, 
                        `❌ Error validating profile *${profileHandle.replace(/[_*[\]()~`>#+\-=|{}.!]/g, '\\$&')}*\\. Unfollowed\\.`, 
                        { parse_mode: 'MarkdownV2' }
                    );
                } catch (notifyError) {
                    console.error(`❌ Failed to notify user about validation error:`, notifyError);
                }
            }
        });

    } catch (error) {
        console.error('Error in handleFollow:', error);
        await bot.editMessageText('❌ Error adding follower', {
            chat_id: chatId,
            message_id: loadingMessage.message_id
        });
    }
}

export async function handleUnfollow(bot: TelegramBot, msg: TelegramBot.Message, args: string[]): Promise<void> {
    const chatId = msg.chat.id;
    const profileInput = args[0]?.trim();

    if (!profileInput) {
        await bot.sendMessage(chatId, '❌ Please provide a profile handle or address\nExample: `/unfollow alice`', { parse_mode: 'MarkdownV2' });
        return;
    }

    try {
        // Clean up the input
        const userInput = profileInput.startsWith('@') ? profileInput.slice(1) : profileInput;

        // Try to normalize the profile to get canonical handle
        const profileInfo = await normalizeProfile(userInput);
        const profileHandle = profileInfo?.handle || userInput; // Fallback to input if normalization fails

        // Check if currently following (try both normalized and original input)
        let isFollowing = await DB.isProfileFollowed(profileHandle, chatId);
        if (!isFollowing && profileInfo && profileHandle !== userInput) {
            // Also check if following by the original input (for cleanup)
            isFollowing = await DB.isProfileFollowed(userInput, chatId);
        }
        
        if (!isFollowing) {
            await bot.sendMessage(chatId, `⚠️ You are not following *${(profileInfo?.handle || userInput).replace(/[_*[\]()~`>#+\-=|{}.!]/g, '\\$&')}*`, { parse_mode: 'MarkdownV2' });
            return;
        }

                await DB.removeProfileFollower(profileHandle, chatId);
        if (profileInfo && profileHandle !== userInput) {
            // Also remove original input variant if it exists
            await DB.removeProfileFollower(userInput, chatId);
        }

        await bot.sendMessage(chatId, `✅ Unfollowed *${(profileInfo?.handle || userInput).replace(/[_*[\]()~`>#+\-=|{}.!]/g, '\\$&')}*`, { parse_mode: 'MarkdownV2' });

    } catch (error) {
        console.error('Error in handleUnfollow:', error);
        await bot.sendMessage(chatId, '❌ Error', { parse_mode: 'MarkdownV2' });
    }
}

export async function handleFollowing(bot: TelegramBot, msg: TelegramBot.Message): Promise<void> {
    const chatId = msg.chat.id;

    try {
        // Send loading message
        const loadingMessage = await bot.sendMessage(chatId, '🔍 Loading your followed profiles...');

                const followedProfiles = await DB.getFollowedProfiles(chatId);

        if (followedProfiles.length === 0) {
            await bot.editMessageText('📭 You are not following any profiles yet\\.', {
                chat_id: chatId,
                message_id: loadingMessage.message_id,
                parse_mode: 'MarkdownV2'
            });
            return;
        }

                let message = `👥 *Following ${followedProfiles.length} profile${followedProfiles.length === 1 ? '' : 's'}:*\n\n`;
        
        for (const profileHandle of followedProfiles) {
                        const escapedHandle = profileHandle.replace(/[_*[\]()~`>#+\-=|{}.!]/g, '\\$&');
            message += `• *${escapedHandle}*\n`;
        }

        await bot.editMessageText(message, {
            chat_id: chatId,
            message_id: loadingMessage.message_id,
            parse_mode: 'MarkdownV2'
        });

    } catch (error) {
        console.error('Error in handleFollowing:', error);
        await bot.sendMessage(chatId, '❌ Error retrieving followed profiles', { parse_mode: 'MarkdownV2' });
    }
} 