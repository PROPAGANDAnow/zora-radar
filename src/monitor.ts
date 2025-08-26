import { spawn } from 'child_process';
import { join } from 'path';

class BotMonitor {
    private botProcess: any = null;
    private restartCount: number = 0;
    private maxRestarts: number = 5;
    private lastRestartTime: number = 0;
    private restartDelay: number = 1000; // Start with 1 second

    constructor() {
        // Reset restart count every hour
        setInterval(() => {
            this.restartCount = 0;
            this.restartDelay = 1000;
        }, 60 * 60 * 1000);
    }

    public start() {
        if (this.botProcess) {
            console.log('Bot process already running');
            return;
        }

        this.startBot();
    }

    private startBot() {
        const now = Date.now();
        
        // If we've restarted too many times, exit
        if (this.restartCount >= this.maxRestarts) {
            console.error(`❌ Bot has crashed ${this.maxRestarts} times in the last hour. Exiting...`);
            process.exit(1);
        }

        // Calculate delay based on exponential backoff
        if (now - this.lastRestartTime < 60000) { // If last restart was less than 1 minute ago
            this.restartDelay = Math.min(this.restartDelay * 2, 30000); // Max 30 second delay
            this.restartCount++;
        } else {
            // Reset delay if it's been more than a minute
            this.restartDelay = 1000;
        }

        console.log(`Starting bot process (attempt ${this.restartCount + 1}/${this.maxRestarts})...`);
        
        // Start the bot process
        this.botProcess = spawn('node', [join(process.cwd(), 'dist', 'index.js')], {
            stdio: 'inherit',
            env: process.env
        });

        this.lastRestartTime = now;

        // Handle process events
        this.botProcess.on('exit', (code: number, signal: string) => {
            console.log(`Bot process exited with code ${code} and signal ${signal}`);
            this.botProcess = null;

            if (code !== 0) {
                console.log(`Restarting bot in ${this.restartDelay}ms...`);
                setTimeout(() => this.startBot(), this.restartDelay);
            }
        });

        this.botProcess.on('error', (error: Error) => {
            console.error('Bot process error:', error);
            this.botProcess = null;
            setTimeout(() => this.startBot(), this.restartDelay);
        });
    }

    public stop() {
        if (this.botProcess) {
            console.log('Stopping bot process...');
            this.botProcess.kill();
            this.botProcess = null;
        }
    }
}

// Start the monitor
const monitor = new BotMonitor();

// Handle process signals
process.on('SIGINT', () => {
    console.log('Received SIGINT, shutting down...');
    monitor.stop();
    process.exit(0);
});

process.on('SIGTERM', () => {
    console.log('Received SIGTERM, shutting down...');
    monitor.stop();
    process.exit(0);
});

// Start the monitor
monitor.start(); 