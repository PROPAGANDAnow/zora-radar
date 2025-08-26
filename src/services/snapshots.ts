import { ZoraService, normalizeProfile } from './zora';
import DB, { BalanceSnapshot } from '../db/index';

interface SnapshotResult {
    handle: string;
    snapshotCount: number;
    timestamp: string;
}

export class SnapshotService {
    private static instance: SnapshotService;
    private zoraService: ZoraService;

    private constructor() {
        this.zoraService = ZoraService.getInstance();
    }

    public static getInstance(): SnapshotService {
        if (!SnapshotService.instance) {
            SnapshotService.instance = new SnapshotService();
        }
        return SnapshotService.instance;
    }

    static async captureSnapshot(handle: string): Promise<SnapshotResult> {
        const instance = SnapshotService.getInstance();
        return instance.captureSnapshot(handle);
    }

    async captureSnapshot(handle: string): Promise<SnapshotResult> {
        const profileInfo = await this.zoraService.getProfileInfo(handle);
        const normalizedHandle = profileInfo?.handle || handle;
        try {
            const batchTimestamp = new Date().toISOString();
            const balances = await this.zoraService.getProfileBalances(handle);
            const aggregatedBalances = this.aggregateBalancesByToken(balances);
            console.log(`📊 ${handle}: Aggregated ${balances.length} balance entries into ${aggregatedBalances.length} unique tokens`);
            const snapshots = aggregatedBalances.map(balance => this.transformToSnapshot(normalizedHandle, balance, batchTimestamp));
            await this.saveSnapshots(snapshots);
            await this.cleanupOrphanedTokens(normalizedHandle, snapshots);
            return {
                handle: normalizedHandle,
                snapshotCount: snapshots.length,
                timestamp: batchTimestamp
            };
        } catch (error) {
            console.error(`❌ Error capturing snapshot for ${handle}:`, error);
            throw error;
        }
    }

    private aggregateBalancesByToken(balances: any[]): any[] {
        const aggregated = new Map<string, any>();
        for (const balance of balances) {
            const tokenAddress = balance.coin?.address;
            if (!tokenAddress) {
                console.warn('⚠️ Skipping balance entry without token address:', balance);
                continue;
            }
            if (aggregated.has(tokenAddress)) {
                const existing = aggregated.get(tokenAddress)!;
                const existingBalance = BigInt(existing.balance || '0');
                const newBalance = BigInt(balance.balance || '0');
                const totalBalance = existingBalance + newBalance;
                existing.balance = totalBalance.toString();
                console.log(`🔄 Aggregating ${balance.coin?.name || tokenAddress}: ${existingBalance.toString()} + ${newBalance.toString()} = ${totalBalance.toString()}`);
            } else {
                aggregated.set(tokenAddress, { ...balance });
            }
        }
        return Array.from(aggregated.values());
    }

    private transformToSnapshot(handle: string, balance: any, timestamp: string): BalanceSnapshot {
        try {
            if (!balance.balance || !balance.coin) {
                return {
                    profile_handle: handle,
                    token_address: balance.coin?.address || '',
                    token_name: balance.coin?.name || 'Unknown Token',
                    creator_address: balance.coin?.creatorAddress || '',
                    raw_balance: '0',
                    balance_formatted: '0',
                    price_usdc: 0,
                    value_usdc: 0,
                    snapshot_timestamp: timestamp,
                    coin: {
                        __typename: balance.coin?.__typename || '',
                        name: balance.coin?.name || '',
                        address: balance.coin?.address || '',
                        creatorAddress: balance.coin?.creatorAddress || '',
                        tokenPrice: { priceInUsdc: 0 }
                    }
                };
            }
            const rawBalance = balance.balance.toString();
            const decimals = BigInt(18);
            const divisor = BigInt(10) ** decimals;
            const balanceFormatted = (BigInt(rawBalance) * BigInt(1000000) / divisor).toString();
            const balanceInTokens = Number(balanceFormatted) / 1000000;
            const priceInUsdc = balance.coin.tokenPrice?.priceInUsdc || 0;
            const valueInUsdc = balanceInTokens * priceInUsdc;
            return {
                profile_handle: handle,
                token_address: balance.coin.address,
                token_name: balance.coin.name,
                creator_address: balance.coin.creatorAddress,
                raw_balance: rawBalance,
                balance_formatted: balanceFormatted,
                price_usdc: priceInUsdc,
                value_usdc: valueInUsdc,
                snapshot_timestamp: timestamp,
                coin: {
                    __typename: balance.coin.__typename,
                    name: balance.coin.name,
                    address: balance.coin.address,
                    creatorAddress: balance.coin.creatorAddress,
                    tokenPrice: { priceInUsdc: priceInUsdc }
                }
            };
        } catch (error) {
            console.error(`❌ Error transforming balance for ${handle}:`, error);
            return {
                profile_handle: handle,
                token_address: balance.coin?.address || '',
                token_name: balance.coin?.name || 'Unknown Token',
                creator_address: balance.coin?.creatorAddress || '',
                raw_balance: '0',
                balance_formatted: '0',
                price_usdc: 0,
                value_usdc: 0,
                snapshot_timestamp: new Date().toISOString(),
                coin: {
                    __typename: balance.coin?.__typename || '',
                    name: balance.coin?.name || '',
                    address: balance.coin?.address || '',
                    creatorAddress: balance.coin?.creatorAddress || '',
                    tokenPrice: { priceInUsdc: 0 }
                }
            };
        }
    }

    private async cleanupOrphanedTokens(profileHandle: string, currentSnapshots: BalanceSnapshot[]): Promise<void> {
        try {
            const currentTokenAddresses = new Set(currentSnapshots.map(snapshot => snapshot.token_address.toLowerCase()));
            const existingSnapshots = await DB.getLatestProfileTokens(profileHandle);
            const existingTokenAddresses = Array.from(existingSnapshots.keys()).map(addr => addr.toLowerCase());
            const orphanedTokens = existingTokenAddresses.filter(tokenAddress => !currentTokenAddresses.has(tokenAddress));
            if (orphanedTokens.length > 0) {
                console.log(`🧹 ${profileHandle}: Found ${orphanedTokens.length} orphaned tokens no longer in API response`);
                for (const tokenAddress of orphanedTokens) {
                    const tokenSnapshot = existingSnapshots.get(tokenAddress);
                    if (tokenSnapshot) {
                        console.log(`🗑️ Removing orphaned token: ${tokenSnapshot.token_name} (${tokenAddress})`);
                        await DB.removeTokenSnapshots(profileHandle, tokenAddress);
                    }
                }
            }
        } catch (error) {
            console.error(`❌ Error cleaning up orphaned tokens for ${profileHandle}:`, error);
        }
    }

    static async getLatestSnapshotTime(profileHandle: string): Promise<string | null> {
        try {
            const snapshots = await DB.getLatestProfileTokens(profileHandle);
            if (snapshots.size === 0) {
                return null;
            }
            let latestTime = '';
            for (const [, snapshot] of snapshots) {
                if (snapshot.snapshot_timestamp > latestTime) {
                    latestTime = snapshot.snapshot_timestamp;
                }
            }
            return latestTime || null;
        } catch (error) {
            console.error('Error getting latest snapshot time:', error);
            return null;
        }
    }
} 