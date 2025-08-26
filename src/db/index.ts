import sqlite3 from 'sqlite3';
import { Database, open } from 'sqlite';
import { promises as fs } from 'fs';
import path from 'path';

export interface PortfolioSnapshot {
    id?: number;
    address: string;
    total_portfolio_value: number;
    creator_token_value: number;
    coin_holdings_count: number;
    portfolio_data: string; // JSON stringified portfolio details
    captured_at: string;
}

export interface BalanceSnapshot {
    id?: number;
    profile_handle: string;
    token_address: string;
    token_name: string;
    creator_address: string;
    raw_balance: string;      // Raw uint256 balance in wei
    balance_formatted: string; // Human readable balance
    price_usdc: number;
    value_usdc: number;
    snapshot_timestamp: string;
    coin?: {
        __typename: string;
        name: string;
        address: string;
        creatorAddress: string;
        tokenPrice?: {
            priceInUsdc: number;
        };
    };
}

export interface FollowedProfile {
    id?: number;
    chat_id: number;
    profile_handle: string;
    created_at: string;
    last_snapshot_at?: string;
}

export interface ProfileFollower {
    id?: number;
    profile_handle: string;
    follower_chat_id: number;
    created_at: string;
    last_snapshot_at?: string;
}

export default class DB {
    private static instance: Database | null = null;
    private static readonly dbPath = path.join(__dirname, '../../data/zora_tracker.db');

    public static async init(): Promise<void> {
        try {
            const dataDir = path.dirname(this.dbPath);
            await fs.mkdir(dataDir, { recursive: true });

            await this.ensureDbPermissions();

            this.instance = await open({
                filename: this.dbPath,
                driver: sqlite3.Database
            });

            await this.instance.run('PRAGMA foreign_keys = ON');

            const schemaPath = path.join(process.cwd(), 'src', 'db', 'schema.sql');
            console.log('📄 Reading schema from:', schemaPath);
            
            const schema = await fs.readFile(schemaPath, 'utf-8');
            await this.instance.exec(schema);
            console.log('✅ Database schema initialized');

            // Verify write access
            await this.verifyWriteAccess();

            console.log('✅ Database initialized successfully');
        } catch (error) {
            console.error('❌ Failed to initialize database:', error);
            throw error;
        }
    }

    private static async ensureDbPermissions(): Promise<void> {
        try {
            const exists = await fs.access(this.dbPath).then(() => true).catch(() => false);
            
            if (exists) {
                const stats = await fs.stat(this.dbPath);
                
                if (!(stats.mode & 0o200)) {                                        
                    await fs.chmod(this.dbPath, 0o666);
                }
                
                const dirStats = await fs.stat(path.dirname(this.dbPath));
                if (!(dirStats.mode & 0o200)) {                    
                    await fs.chmod(path.dirname(this.dbPath), 0o755);
                }
            }
        } catch (error) {
            console.error('❌ Error setting database permissions:', error);
            throw error;
        }
    }

    private static async verifyWriteAccess(): Promise<void> {
        if (!this.instance) throw new Error('Database not initialized');
        
        try {
            await this.instance.exec('CREATE TABLE IF NOT EXISTS test_write_access (id INTEGER)');
            await this.instance.exec('DROP TABLE IF EXISTS test_write_access');            
        } catch (error) {
            throw new Error(`Database is read-only or corrupted: ${error}`);
        }
    }

    public static async checkHealth(): Promise<boolean> {
        try {
            if (!this.instance) {
                await this.init();
                return true;
            }

            await this.verifyWriteAccess();
            
            const integrityCheck = await this.instance.get('PRAGMA integrity_check');
            if (integrityCheck.integrity_check !== 'ok') {
                throw new Error('Database integrity check failed');
            }

            return true;
        } catch (error) {
            console.error('❌ Database health check failed:', error);            
            try {
                if (this.instance) {
                    await this.instance.close();
                    this.instance = null;
                }
                await this.init();
                return true;
            } catch (reinitError) {
                console.error('❌ Failed to reinitialize database:', reinitError);
                return false;
            }
        }
    }

    public static async getInstance(): Promise<Database> {
        if (!this.instance) {
            await this.init();
        } else {
            try {
                await this.verifyWriteAccess();
            } catch (error) {                
                await this.checkHealth();
            }
        }
        
        if (!this.instance) {
            throw new Error('Failed to initialize database');
        }
        
        return this.instance;
    }

    static async savePortfolioSnapshot(snapshot: Omit<PortfolioSnapshot, 'id' | 'captured_at'>): Promise<void> {
        const db = await DB.getInstance();
        const currentTimestamp = new Date().toISOString();
        await db.run(
            `INSERT INTO portfolio_snapshots 
             (address, total_portfolio_value, creator_token_value, coin_holdings_count, portfolio_data, captured_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
            snapshot.address.toLowerCase(),
            snapshot.total_portfolio_value,
            snapshot.creator_token_value,
            snapshot.coin_holdings_count,
            snapshot.portfolio_data,
            currentTimestamp
        );
    }

    static async getLatestPortfolioSnapshot(address: string): Promise<PortfolioSnapshot | undefined> {
        const db = await DB.getInstance();
        return db.get<PortfolioSnapshot>(
            `SELECT * FROM portfolio_snapshots 
             WHERE address = ? 
             ORDER BY captured_at DESC 
             LIMIT 1`,
            address.toLowerCase()
        );
    }

    static async getPortfolioSnapshots(address: string, limit: number = 10): Promise<PortfolioSnapshot[]> {
        const db = await DB.getInstance();
        const results = await db.all<PortfolioSnapshot>(
            `SELECT * FROM portfolio_snapshots 
             WHERE address = ? 
             ORDER BY captured_at DESC 
             LIMIT ?`,
            address.toLowerCase(),
            limit
        );
        return Array.isArray(results) ? results : [];
    }

    static async cleanupOldSnapshots(daysToKeep: number = 30): Promise<void> {
        const db = await DB.getInstance();
        await db.run(
            `DELETE FROM portfolio_snapshots 
             WHERE captured_at < datetime('now', '-${daysToKeep} days')`,
        );
    }

    static async saveSnapshots(snapshots: BalanceSnapshot[]): Promise<void> {
        const db = await DB.getInstance();
        
        for (const snapshot of snapshots) {
            try {
                await db.run(
                    `INSERT INTO token_snapshots (
                        profile_handle, token_address, token_name, creator_address, 
                        raw_balance, balance_formatted, price_usdc, value_usdc, token_type, snapshot_timestamp
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                    snapshot.profile_handle.toLowerCase(),
                    snapshot.token_address,
                    snapshot.token_name,
                    snapshot.creator_address,
                    snapshot.raw_balance,
                    snapshot.balance_formatted,
                    snapshot.price_usdc,
                    snapshot.value_usdc,
                    snapshot.coin?.__typename || 'unknown',
                    snapshot.snapshot_timestamp
                );
            } catch (error) {
                console.error(`❌ Error saving snapshot for ${snapshot.token_name}:`, error);
            }
        }
        
        const profileHandles = new Set(snapshots.map(s => s.profile_handle.toLowerCase()));
        
        for (const profileHandle of profileHandles) {
            try {
                await db.run(`
                    DELETE FROM token_snapshots 
                    WHERE profile_handle = ? 
                    AND id NOT IN (
                        SELECT id FROM (
                            SELECT id, ROW_NUMBER() OVER (
                                PARTITION BY token_address 
                                ORDER BY snapshot_timestamp DESC
                            ) as rn
                            FROM token_snapshots 
                            WHERE profile_handle = ?
                        ) ranked 
                        WHERE rn <= 2
                    )
                `, profileHandle, profileHandle);
            } catch (cleanupError) {
                console.error(`❌ Error cleaning up old snapshots for ${profileHandle}:`, cleanupError);
            }
        }
    }

    static async getCurrentSnapshots(profileHandle: string): Promise<BalanceSnapshot[]> {
        const db = await DB.getInstance();
        
        const results = await db.all<BalanceSnapshot>(
            `SELECT ts1.* FROM token_snapshots ts1
             INNER JOIN (
                 SELECT token_address, MAX(snapshot_timestamp) as max_timestamp
                 FROM token_snapshots 
                 WHERE profile_handle = ? 
                 GROUP BY token_address
             ) ts2 ON ts1.token_address = ts2.token_address 
                  AND ts1.snapshot_timestamp = ts2.max_timestamp
                  AND ts1.profile_handle = ?
             ORDER BY ts1.token_name`,
            [profileHandle.toLowerCase(), profileHandle.toLowerCase()]
        );
        
        return Array.isArray(results) ? results : [];
    }

    static async getLatestSnapshotTime(profileHandle: string): Promise<string | null> {
        const db = await DB.getInstance();
        const result = await db.get<{ snapshot_timestamp: string }>(
            `SELECT snapshot_timestamp FROM token_snapshots 
             WHERE profile_handle = ? 
             ORDER BY snapshot_timestamp DESC 
             LIMIT 1`,
            profileHandle.toLowerCase()
        );
        return result?.snapshot_timestamp || null;
    }

    static async cleanupOldBalanceSnapshots(daysToKeep: number = 30): Promise<void> {
        console.log('cleanupOldBalanceSnapshots: No action needed with current_snapshots system');
    }

    static async addProfileFollower(profileHandle: string, chatId: number): Promise<void> {
        const db = await DB.getInstance();
        await db.run(
            `INSERT OR REPLACE INTO profile_followers 
             (profile_handle, chat_id) VALUES (?, ?)`,
            profileHandle.toLowerCase(),
            chatId
        );
    }

    static async removeProfileFollower(profileHandle: string, chatId: number): Promise<void> {
        const db = await DB.getInstance();
        await db.run(
            `DELETE FROM profile_followers 
             WHERE profile_handle = ? AND chat_id = ?`,
            profileHandle.toLowerCase(),
            chatId
        );
        
        await this.cleanupOrphanedProfile(profileHandle);
    }

    static async removeBlockedUser(chatId: number): Promise<void> {
        const db = await DB.getInstance();
        
        const results = await db.all<{ profile_handle: string }>(
            `SELECT DISTINCT profile_handle FROM profile_followers WHERE chat_id = ?`,
            [chatId]
        );
        const followedProfiles = Array.isArray(results) ? results : [];
        
        await db.run(
            `DELETE FROM profile_followers WHERE chat_id = ?`,
            [chatId]
        );
        
        console.log(`🚫 Removed blocked user ${chatId} from ${followedProfiles.length} profiles`);
        
        for (const profile of followedProfiles) {
            await this.cleanupOrphanedProfile(profile.profile_handle);
        }
    }

    static async cleanupOrphanedProfile(profileHandle: string): Promise<boolean> {
        const db = await DB.getInstance();
        
        const followers = await this.getProfileFollowers(profileHandle);
        
        if (followers.length === 0) {
            await db.run(
                `DELETE FROM token_snapshots WHERE profile_handle = ?`,
                profileHandle.toLowerCase()
            );
            
            console.log(`🧹 Cleaned up orphaned profile: ${profileHandle} (no followers remaining)`);
            return true; 
        }
        
        return false; 
    }

    static async cleanupAllOrphanedProfiles(): Promise<{ cleaned: string[], kept: string[] }> {
        const db = await DB.getInstance();
        
        const results = await db.all<{ profile_handle: string }>(
            `SELECT DISTINCT profile_handle FROM token_snapshots`
        );
        const profilesWithSnapshots = Array.isArray(results) ? results : [];
        
        const cleaned: string[] = [];
        const kept: string[] = [];
        
        for (const profile of profilesWithSnapshots) {
            const wasCleanedUp = await this.cleanupOrphanedProfile(profile.profile_handle);
            if (wasCleanedUp) {
                cleaned.push(profile.profile_handle);
            } else {
                kept.push(profile.profile_handle);
            }
        }
        
        if (cleaned.length > 0) {
            console.log(`🧹 Bulk cleanup completed: ${cleaned.length} orphaned profiles removed, ${kept.length} profiles kept`);
        }
        
        return { cleaned, kept };
    }

    static async getProfileFollowers(profileHandle: string): Promise<number[]> {
        const db = await DB.getInstance();
        const results = await db.all(
            `SELECT chat_id FROM profile_followers 
             WHERE profile_handle = ?`,
            profileHandle.toLowerCase()
        ) as { chat_id: number }[];
        return results.map(row => row.chat_id);
    }

    static async getFollowedProfiles(chatId: number): Promise<string[]> {
        const db = await DB.getInstance();
        const results = await db.all(
            `SELECT profile_handle 
            FROM profile_followers 
            WHERE chat_id = ?
            ORDER BY profile_handle ASC`,
            chatId
        ) as { profile_handle: string }[];
        return results.map(row => row.profile_handle);
    }

    static async updateLastSnapshotTime(profileHandle: string): Promise<void> {
        const db = await DB.getInstance();
        await db.run(
            `UPDATE profile_followers 
             SET last_snapshot_at = CURRENT_TIMESTAMP 
             WHERE profile_handle = ?`,
            profileHandle.toLowerCase()
        );
    }

    static async isProfileFollowed(profileHandle: string, chatId: number): Promise<boolean> {
        const db = await DB.getInstance();
        const result = await db.get(
            `SELECT COUNT(*) as count FROM profile_followers 
             WHERE profile_handle = ? AND chat_id = ?`,
            profileHandle.toLowerCase(),
            chatId
        ) as { count: number };
        return result.count > 0;
    }

    static async getAllFollowedProfiles(): Promise<string[]> {
        const db = await DB.getInstance();
        const results = await db.all<{ profile_handle: string }>(
            `SELECT DISTINCT profile_handle FROM profile_followers`
        );
        return Array.isArray(results) ? results.map(r => r.profile_handle) : [];
    }

    static async getLatestProfileTokens(profileHandle: string): Promise<Map<string, BalanceSnapshot>> {
        const db = await DB.getInstance();
        
        const results = await db.all<BalanceSnapshot>(
            `SELECT ts1.* FROM token_snapshots ts1
             INNER JOIN (
                 SELECT token_address, MAX(snapshot_timestamp) as max_timestamp
                 FROM token_snapshots 
                 WHERE profile_handle = ? 
                 GROUP BY token_address
             ) ts2 ON ts1.token_address = ts2.token_address 
                  AND ts1.snapshot_timestamp = ts2.max_timestamp
                  AND ts1.profile_handle = ?
             ORDER BY ts1.token_name`,
            [profileHandle.toLowerCase(), profileHandle.toLowerCase()]
        );
        
        const snapshots = new Map<string, BalanceSnapshot>();
        if (Array.isArray(results)) {
            results.forEach(snapshot => {
                snapshots.set(snapshot.token_address, snapshot);
            });
        }
        return snapshots;
    }

    static async getSnapshotHistory(profileHandle: string): Promise<Map<string, BalanceSnapshot[]>> {
        const db = await DB.getInstance();
        
        const results = await db.all<BalanceSnapshot>(
            `SELECT ts.* FROM token_snapshots ts
             INNER JOIN (
                 SELECT token_address,
                        snapshot_timestamp,
                        ROW_NUMBER() OVER (
                            PARTITION BY token_address 
                            ORDER BY snapshot_timestamp DESC
                        ) as rn
                 FROM token_snapshots 
                 WHERE profile_handle = ?
             ) ranked ON ts.token_address = ranked.token_address 
                      AND ts.snapshot_timestamp = ranked.snapshot_timestamp
                      AND ts.profile_handle = ?
             WHERE ranked.rn <= 4
             ORDER BY ts.token_name, ts.snapshot_timestamp DESC`,
            [profileHandle.toLowerCase(), profileHandle.toLowerCase()]
        );
        
        const snapshotHistory = new Map<string, BalanceSnapshot[]>();
        if (Array.isArray(results)) {
            results.forEach(snapshot => {
                if (!snapshotHistory.has(snapshot.token_address)) {
                    snapshotHistory.set(snapshot.token_address, []);
                }
                snapshotHistory.get(snapshot.token_address)!.push(snapshot);
            });
        }
        
        return snapshotHistory;
    }

    static async removeTokenSnapshots(profileHandle: string, tokenAddress: string): Promise<void> {
        const db = await DB.getInstance();
        
        await db.run(
            'DELETE FROM token_snapshots WHERE profile_handle = ? AND LOWER(token_address) = LOWER(?)',
            [profileHandle.toLowerCase(), tokenAddress]
        );
    }

    static async getTrackingStats(): Promise<{
        total_snapshots: number;
        total_current_snapshots: number;
        total_profile_followers: number;
        unique_tracked_profiles: number;
    }> {
        const db = await DB.getInstance();
        
        const [snapshots, currentSnapshots, followers, uniqueProfiles] = await Promise.all([
            db.get<{ count: number }>('SELECT COUNT(*) as count FROM portfolio_snapshots'),
            db.get<{ count: number }>('SELECT COUNT(*) as count FROM token_snapshots'),
            db.get<{ count: number }>('SELECT COUNT(*) as count FROM profile_followers'),
            db.get<{ count: number }>('SELECT COUNT(DISTINCT profile_handle) as count FROM profile_followers')
        ]);

        return {
            total_snapshots: snapshots?.count || 0,
            total_current_snapshots: currentSnapshots?.count || 0,
            total_profile_followers: followers?.count || 0,
            unique_tracked_profiles: uniqueProfiles?.count || 0
        };
    }

    static async vacuum(): Promise<void> {
        try {
            console.log('🧹 Running database VACUUM to optimize storage...');
            const startTime = Date.now();
            const db = await DB.getInstance();
            await db.run('VACUUM');
            const duration = Date.now() - startTime;
            console.log(`✅ Database VACUUM completed in ${duration}ms`);
        } catch (error) {
            console.error('❌ Error running database VACUUM:', error);
        }
    }

    static async runMaintenance(): Promise<void> {
        console.log('🔧 Running database maintenance...');
        
        try {
            const db = await DB.getInstance();
            const result = await db.run(`
                DELETE FROM token_snapshots 
                WHERE id NOT IN (
                    SELECT id FROM (
                        SELECT id, ROW_NUMBER() OVER (
                            PARTITION BY profile_handle, token_address 
                            ORDER BY snapshot_timestamp DESC
                        ) as rn
                        FROM token_snapshots 
                    ) ranked 
                    WHERE rn <= 2
                )
            `);
            console.log(`🗑️ Cleaned up old snapshots`);
        } catch (error) {
            console.error('❌ Error during snapshot cleanup:', error);
        }
        
        await this.vacuum();
        
        console.log('✅ Database maintenance completed');
    }

    static async mergeDuplicateProfiles(canonicalHandle: string, duplicateHandle: string): Promise<void> {
        const db = await DB.getInstance();
        
        try {
            console.log(`🔄 Merging duplicate profiles: ${duplicateHandle} → ${canonicalHandle}`);
            
            const results = await db.all<{ chat_id: number }>(
                `SELECT chat_id FROM profile_followers WHERE profile_handle = ?`,
                [duplicateHandle]
            );
            const duplicateFollowers = Array.isArray(results) ? results : [];
            
            for (const follower of duplicateFollowers) {
                await db.run(
                    `INSERT OR IGNORE INTO profile_followers (profile_handle, chat_id) VALUES (?, ?)`,
                    [canonicalHandle, follower.chat_id]
                );
            }
            
            await db.run(
                `DELETE FROM profile_followers WHERE profile_handle = ?`,
                [duplicateHandle]
            );
            
            await db.run(
                `DELETE FROM token_snapshots WHERE profile_handle = ?`,
                [duplicateHandle]
            );
            
            console.log(`✅ Merged profile ${duplicateHandle} into ${canonicalHandle}`);
            console.log(`📊 Moved ${duplicateFollowers.length} followers`);
            
        } catch (error) {
            console.error(`❌ Error merging profiles:`, error);
            throw error;
        }
    }    
} 