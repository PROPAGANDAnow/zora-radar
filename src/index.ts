import TelegramBot from 'node-telegram-bot-api';
import dotenv from 'dotenv';
import DB from './db/index';
import { ProfileMonitor } from './services/profileMonitor';
import { handleHelp, handleFollow, handleUnfollow, handleFollowing } from './commands/index';

dotenv.config();

const token = process.env.ZORA_BOT_TOKEN;
if (!token) {
    throw new Error('ZORA_BOT_TOKEN is not set in environment variables');
}

const bot = new TelegramBot(token, { polling: true });

DB.init().then(() => {
    console.log('🚀 Bot started successfully');
    
        const profileMonitor = new ProfileMonitor(bot);
    
        profileMonitor.startMonitoring().catch(error => {
        console.error('❌ Error starting profile monitor:', error);
    });
    
}).catch(error => {
    console.error('❌ Failed to initialize database:', error);
    process.exit(1);
});

setInterval(() => {
    console.log(`💓 Health check: ${new Date().toISOString()} - Bot is alive`);
}, 60 * 60 * 1000); // Every hour

console.log('🤖 ZoraTrackerBot started');
console.log('📸 Profile snapshot monitoring active (every 5 minutes):');

bot.onText(/\/start/, async (msg: TelegramBot.Message) => {
    await handleHelp(bot, msg);
});

bot.onText(/\/help/, async (msg: TelegramBot.Message) => {
    await handleHelp(bot, msg);
});

bot.onText(/\/follow (.+)/, async (msg: TelegramBot.Message, match: RegExpExecArray | null) => {
    if (!match) return;
    await handleFollow(bot, msg, [match[1]]);
});

bot.onText(/\/unfollow (.+)/, async (msg: TelegramBot.Message, match: RegExpExecArray | null) => {
    if (!match) return;
    await handleUnfollow(bot, msg, [match[1]]);
});

bot.onText(/\/following/, async (msg: TelegramBot.Message) => {
    await handleFollowing(bot, msg);
});

// Handle invalid commands - but exclude known valid commands from triggering this
bot.onText(/^\/(?!start|help|follow|unfollow|following).*/, async (msg: TelegramBot.Message) => {
    await handleHelp(bot, msg);
});

bot.on('polling_error', (error: Error) => {
    console.error('❌ Polling error:', error.message);
    console.error('Stack:', error.stack);
    
    // If polling fails repeatedly, restart polling
    if (error.message.includes('ETELEGRAM') || error.message.includes('network')) {
        console.log('🔄 Attempting to restart polling...');
        setTimeout(() => {
            try {
                bot.stopPolling();
                bot.startPolling();
                console.log('✅ Polling restarted');
            } catch (restartError) {
                console.error('❌ Failed to restart polling:', restartError);
            }
        }, 5000);
    }
});

process.on('unhandledRejection', (reason, promise) => {
    console.error('❌ Unhandled Promise Rejection at:', promise, 'reason:', reason);
});

process.on('uncaughtException', (error) => {
    console.error('❌ Uncaught Exception:', error);
    console.log('🛑 Shutting down due to uncaught exception...');
    // profileSnapshotMonitor.stopMonitoring(); // This line is removed as per the new_code
    bot.stopPolling();
    process.exit(1);
});

process.on('SIGINT', () => {    
    bot.stopPolling();
    process.exit(0);
});

process.on('SIGTERM', () => {    
    bot.stopPolling();
    process.exit(0);
});

bot.setMyCommands([
    { command: 'help', description: 'Show available commands' },
    { command: 'follow', description: 'Follow a Zora profile (handle or address)' },
    { command: 'unfollow', description: 'Unfollow a Zora profile' },
    { command: 'following', description: 'List all profiles you follow' }
]).then(() => {
    console.log('✅ Bot commands menu set up successfully');
}).catch(error => {
    console.error('❌ Failed to set up bot commands menu:', error);
});

console.log('✅ Bot is ready and monitoring Zora Coins activities!'); 