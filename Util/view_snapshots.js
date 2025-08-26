#!/usr/bin/env node

const sqlite3 = require('sqlite3').verbose();
const path = require('path');

// Path to your database
const dbPath = path.join(__dirname, 'data/zora_tracker.db');

// Get profile handle and optional token address from command line arguments
const profileHandle = process.argv[2];
const tokenAddress = process.argv[3];

if (!profileHandle) {
    console.log('Provide a profile handle as an argument');
    process.exit(1);
}

console.log(`📊 Checking snapshot history for profile: ${profileHandle}`);
if (tokenAddress) {
    console.log(`🎯 Filtering for token: ${tokenAddress}`);
}
console.log('=' .repeat(80));

const db = new sqlite3.Database(dbPath, (err) => {
    if (err) {
        console.error('❌ Error opening database:', err);
        process.exit(1);
    }
    
    console.log('✅ Connected to database');
    
    // First check if profile exists and is followed
    db.get(
        'SELECT COUNT(*) as follower_count FROM profile_followers WHERE profile_handle = ?',
        [profileHandle.toLowerCase()],
        (err, followerResult) => {
            if (err) {
                console.error('❌ Error checking followers:', err);
                db.close();
                return;
            }
            
            const followerCount = followerResult.follower_count;
            if (followerCount === 0) {
                console.log(`⚠️ Profile "${profileHandle}" is not being followed by anyone`);                
            } else {
                console.log(`👥 Profile is followed by ${followerCount} user(s)`);
            }
            console.log('');
            
            // Get snapshot history for the profile (optionally filtered by token address)
            let query = `
                SELECT ts.* FROM token_snapshots ts
                INNER JOIN (
                    SELECT token_address,
                           snapshot_timestamp,
                           ROW_NUMBER() OVER (
                               PARTITION BY token_address 
                               ORDER BY snapshot_timestamp DESC
                           ) as rn
                    FROM token_snapshots 
                    WHERE profile_handle = ?
                    ${tokenAddress ? 'AND LOWER(token_address) = LOWER(?)' : ''}
                ) ranked ON ts.token_address = ranked.token_address 
                         AND ts.snapshot_timestamp = ranked.snapshot_timestamp
                         AND ts.profile_handle = ?
                WHERE ranked.rn <= 4
                ORDER BY ts.token_name, ts.snapshot_timestamp DESC
            `;
            
            const queryParams = tokenAddress 
                ? [profileHandle.toLowerCase(), tokenAddress, profileHandle.toLowerCase()]
                : [profileHandle.toLowerCase(), profileHandle.toLowerCase()];
            
            db.all(query, queryParams, (err, rows) => {
                if (err) {
                    console.error('❌ Error querying snapshots:', err);
                    db.close();
                    return;
                }
                
                if (rows.length === 0) {
                    if (tokenAddress) {
                        console.log(`📭 No snapshot history found for ${profileHandle} with token ${tokenAddress}`);
                        console.log('💡 This token might not exist in the profile or might be a new token');
                    } else {
                        console.log(`📭 No snapshot history found for ${profileHandle}`);
                        if (followerCount > 0) {
                            console.log('💡 This might be a new profile - snapshots are taken every 5 minutes');
                        }
                    }
                    db.close();
                    return;
                }
                
                // Group snapshots by token
                const tokenGroups = {};
                rows.forEach(row => {
                    if (!tokenGroups[row.token_address]) {
                        tokenGroups[row.token_address] = [];
                    }
                    tokenGroups[row.token_address].push(row);
                });
                
                if (tokenAddress) {
                    console.log(`📋 Found snapshot history for token ${tokenAddress}:`);
                } else {
                    console.log(`📋 Found ${Object.keys(tokenGroups).length} tokens with snapshot history:`);
                }
                console.log('');
                
                // Display each token's history
                Object.entries(tokenGroups).forEach(([tokenAddr, snapshots]) => {
                    const tokenName = snapshots[0].token_name;
                    const isCreatorToken = snapshots[0].token_type === 'GraphQLZora20CreatorToken';
                    const tokenType = isCreatorToken ? '👑 CREATOR' : '🪙 TOKEN';
                    
                    console.log(`${tokenType}: ${tokenName}`);
                    console.log(`   Address: ${tokenAddr}`);
                    console.log(`   Snapshots (${snapshots.length}/4):`);
                    
                    let hasChanges = false;
                    let latestValue = 0;
                    let previousValue = 0;
                    
                    snapshots.forEach((snapshot, index) => {
                        const status = index === 0 ? '(LATEST)' : 
                                     index === 1 ? '(PREVIOUS)' : 
                                     `(HISTORY-${index})`;
                        const balance = parseFloat(snapshot.balance_formatted).toLocaleString();
                        const value = parseFloat(snapshot.value_usdc);
                        const price = parseFloat(snapshot.price_usdc);
                        const date = new Date(snapshot.snapshot_timestamp).toLocaleString();
                        
                        // Track values for change detection
                        if (index === 0) latestValue = value;
                        if (index === 1) previousValue = value;
                        
                        // Color code based on value
                        let valueDisplay = `$${value.toFixed(2)}`;
                        if (index === 1 && snapshots.length >= 2) {
                            const currentVal = parseFloat(snapshots[0].value_usdc);
                            const prevVal = value;
                            if (currentVal > prevVal) {
                                valueDisplay += ' 📈';
                            } else if (currentVal < prevVal) {
                                valueDisplay += ' 📉';
                            }
                        }
                        
                        console.log(`     ${index + 1}. ${balance} tokens (${valueDisplay}) ${status}`);
                        console.log(`        💰 $${price.toFixed(6)} per token`);
                        console.log(`        📅 ${date}`);
                    });
                    
                    // Show change analysis for notification eligibility
                    if (snapshots.length >= 2) {
                        const valueChange = Math.abs(latestValue - previousValue);
                        const balanceChanged = snapshots[0].balance_formatted !== snapshots[1].balance_formatted;
                        const wouldNotify = balanceChanged && valueChange >= 1.0;
                        
                        console.log(`   📊 Change Analysis:`);
                        console.log(`      Value change: $${valueChange.toFixed(2)}`);
                        console.log(`      Balance changed: ${balanceChanged ? 'Yes' : 'No'}`);
                        console.log(`      Would notify: ${wouldNotify ? '✅ Yes' : '❌ No'} (need $1+ USD change + balance change)`);
                    } else {
                        console.log(`   📊 Change Analysis: Need at least 2 snapshots for comparison`);
                    }
                    
                    console.log('   ' + '─'.repeat(60));
                });
                
                // Summary
                const totalSnapshots = rows.length;
                const tokensWithMultipleSnapshots = Object.values(tokenGroups).filter(snapshots => snapshots.length >= 2).length;
                const creatorTokens = Object.values(tokenGroups).filter(snapshots => snapshots[0].token_type === 'GraphQLZora20CreatorToken').length;
                const totalValue = rows.filter((_, index) => index % 4 === 0) // Only latest snapshots
                    .reduce((sum, snapshot) => sum + parseFloat(snapshot.value_usdc), 0);
                
                console.log('');
                console.log('📈 Summary:');
                console.log(`   Profile: ${profileHandle}`);
                if (tokenAddress) {
                    console.log(`   Token filter: ${tokenAddress}`);
                    console.log(`   Filtered snapshots: ${totalSnapshots}`);
                    console.log(`   Token value: $${totalValue.toFixed(2)} (latest snapshot)`);
                    const hasMultipleSnapshots = Object.values(tokenGroups)[0]?.length >= 2;
                    console.log(`   Can trigger notifications: ${hasMultipleSnapshots ? 'Yes' : 'No'} (${hasMultipleSnapshots ? '2+' : Object.values(tokenGroups)[0]?.length || 0} snapshots)`);
                } else {
                    console.log(`   Total portfolio value: $${totalValue.toFixed(2)} (latest snapshots)`);
                    console.log(`   Total snapshots: ${totalSnapshots}`);
                    console.log(`   Total tokens: ${Object.keys(tokenGroups).length}`);
                    console.log(`   Creator tokens: ${creatorTokens}`);
                    console.log(`   Regular tokens: ${Object.keys(tokenGroups).length - creatorTokens}`);
                    console.log(`   Tokens with 2+ snapshots: ${tokensWithMultipleSnapshots} (can trigger notifications)`);
                    console.log(`   Tokens with 1 snapshot: ${Object.keys(tokenGroups).length - tokensWithMultipleSnapshots} (need 1 more for notifications)`);
                }
                console.log(`   Followers: ${followerCount}`);
                
                db.close();
            });
        }
    );
});