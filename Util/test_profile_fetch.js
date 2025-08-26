const { getProfile, getProfileBalances } = require('@zoralabs/coins-sdk');
const fs = require('fs');
const path = require('path');
require('dotenv').config();

// Set API key
const { setApiKey } = require('@zoralabs/coins-sdk');
setApiKey(process.env.ZORA_API_KEY);

async function testProfile(handle) {
    if (!handle) {
        console.error('Provide a profile handle as an argument');
        process.exit(1);
    }

    try {
        console.log(`🔍 Testing ${handle} identifiers...\n`);
        
        // Test 1: Query by handle
        console.log(`1️⃣ Querying by HANDLE: "${handle}"`);
        const handleResponse = await getProfile({ identifier: handle });
        console.log(`   Profile ID: ${handleResponse.data?.profile?.id}`);
        console.log(`   Handle: ${handleResponse.data?.profile?.handle}`);
        console.log(`   Wallet: ${handleResponse.data?.profile?.publicWallet?.walletAddress}`);
        
        // Test 2: Query by wallet address if we got one
        const walletAddress = handleResponse.data?.profile?.publicWallet?.walletAddress;
        if (walletAddress) {
            console.log(`\n2️⃣ Querying by WALLET ADDRESS: "${walletAddress}"`);
            const walletResponse = await getProfile({ identifier: walletAddress });
            console.log(`   Profile ID: ${walletResponse.data?.profile?.id}`);
            console.log(`   Handle: ${walletResponse.data?.profile?.handle}`);
            console.log(`   Wallet: ${walletResponse.data?.profile?.publicWallet?.walletAddress}`);
            
            // Test 3: Compare profile IDs
            const handleId = handleResponse.data?.profile?.id;
            const walletId = walletResponse.data?.profile?.id;
            console.log(`\n🔍 COMPARISON:`);
            console.log(`   Same profile? ${handleId === walletId ? '✅ YES' : '❌ NO'}`);
            console.log(`   Handle ID: ${handleId}`);
            console.log(`   Wallet ID: ${walletId}`);
        }

        // Test 4: Get profile balances
        console.log(`\n💰 Getting balances for ${handle}...`);
        const balancesResponse = await getProfileBalances({ identifier: handle });
        
        // Save raw response to JSON file
        const filename = `${handle}.json`;
        const responseData = {
            timestamp: new Date().toISOString(),
            profile: handle,
            balancesResponse: balancesResponse
        };
        
        try {
            fs.writeFileSync(filename, JSON.stringify(responseData, null, 2));
            console.log(`💾 Raw response saved to: ${filename}`);
        } catch (error) {
            console.error(`❌ Error saving to ${filename}:`, error.message);
        }
        
        // Debug: Log the full response structure
        console.log('\n🔍 DEBUG: Full response structure:');
        console.log('Response keys:', Object.keys(balancesResponse || {}));
        console.log('Data keys:', Object.keys(balancesResponse?.data || {}));
        console.log('Profile keys:', Object.keys(balancesResponse?.data?.profile || {}));
        
        // Try different possible response structures
        const balances1 = balancesResponse?.data?.balances || [];
        const balances2 = balancesResponse?.data?.profile?.coinBalances?.edges || [];
        const balances3 = balancesResponse?.data?.profile?.balances || [];
        
        console.log(`\n📊 Balance counts:`);
        console.log(`   balances1 (data.balances): ${balances1.length}`);
        console.log(`   balances2 (data.profile.coinBalances.edges): ${balances2.length}`);
        console.log(`   balances3 (data.profile.balances): ${balances3.length}`);
        
        // Use the one that has data
        const balances = balances1.length > 0 ? balances1 : 
                        balances2.length > 0 ? balances2.map(edge => edge.node) :
                        balances3;
        
        console.log(`\n✅ Using balance structure with ${balances.length} tokens`);
        
        if (balances.length > 0) {
            console.log('\n   Top 5 tokens by value:');
            
            // Process balances to calculate proper values
            const processedBalances = balances.map(balance => {
                const tokenName = balance.coin?.name || 'Unknown';
                const balanceRaw = balance.balance || '0';
                const priceUsdc = balance.coin?.tokenPrice?.priceInUsdc || 0;
                
                // Convert balance from raw format to readable format
                const balanceNum = parseFloat(balanceRaw) / Math.pow(10, 18); // Assuming 18 decimals
                const valueUsdc = balanceNum * priceUsdc;
                
                return {
                    tokenName,
                    balanceFormatted: balanceNum.toLocaleString(),
                    valueUsdc,
                    priceUsdc,
                    balanceRaw
                };
            });
            
            const sortedBalances = processedBalances
                .filter(b => b.valueUsdc > 0)
                .sort((a, b) => b.valueUsdc - a.valueUsdc)
                .slice(0, 5);
            
            sortedBalances.forEach((balance, index) => {
                console.log(`   ${index + 1}. ${balance.tokenName}: ${balance.balanceFormatted} tokens ($${balance.valueUsdc.toFixed(2)})`);
            });
            
            console.log(`\n📊 Summary: ${processedBalances.filter(b => b.valueUsdc > 0).length} tokens with value > $0`);
        }

    } catch (error) {
        console.error('❌ Error:', error.message);
    }
}

// Get handle from command line arguments
const handle = process.argv[2];
testProfile(handle);