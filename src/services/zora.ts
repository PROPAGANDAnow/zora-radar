import { getProfile, getProfileBalances, setApiKey } from '@zoralabs/coins-sdk';
import dotenv from 'dotenv';

dotenv.config();

const API_KEY = process.env.ZORA_API_KEY;
if (API_KEY) {
    setApiKey(API_KEY);
} else {
    console.error('❌ ZORA_API_KEY not found in environment variables');
    process.exit(1);
}

export interface ProfileInfo {
    handle: string;
    walletAddress: string;
    displayName: string;
    profileId: string;
}

export async function normalizeProfile(identifier: string): Promise<ProfileInfo | null> {
    try {
        const response = await getProfile({ identifier });
        const profile = response?.data?.profile;
        
        if (!profile) {
            return null;
        }

        return {
            handle: profile.handle,
            walletAddress: profile.publicWallet?.walletAddress || '',
            displayName: profile.displayName || profile.handle,
            profileId: profile.id
        };
    } catch (error) {
        console.error(`❌ Error normalizing profile ${identifier}:`, error);
        return null;
    }
}

export class ZoraService {
    private static instance: ZoraService;

    private constructor() {}

    public static getInstance(): ZoraService {
        if (!ZoraService.instance) {
            ZoraService.instance = new ZoraService();
        }
        return ZoraService.instance;
    }

    public async getProfileBalances(handle: string): Promise<any[]> {
        try {
            // Get profile information first
            const profileResponse = await getProfile({
                identifier: handle
            });

            if (!profileResponse?.data?.profile) {
                console.error(`❌ Profile not found: ${handle}`);
                return [];
            }

            // Get ALL portfolio balances (paginate through all pages)
            const allBalances = [];
            let hasNextPage = true;
            let cursor = undefined;
            let pageCount = 1;
            const pageSize = 500; // Increased page size for large profiles like jacob

            while (hasNextPage) {
                const response = await getProfileBalances({
                    identifier: handle,
                    count: pageSize,
                    after: cursor
                });

                const balances = response?.data?.profile?.coinBalances;
                
                if (balances?.edges && balances.edges.length > 0) {
                    allBalances.push(...balances.edges.map(edge => edge.node));
                    
                    // Check if there's a next page
                    hasNextPage = balances.pageInfo?.hasNextPage || false;
                    cursor = balances.pageInfo?.endCursor;
                    
                    pageCount++;
                } else {
                    hasNextPage = false;
                }

                // Small delay to avoid rate limits
                await new Promise(resolve => setTimeout(resolve, 100));
            }

            return allBalances;

        } catch (error) {
            console.error(`❌ Error fetching profile balances:`, error);
            throw error;
        }
    }
}

export const zoraService = ZoraService.getInstance();
export default ZoraService;