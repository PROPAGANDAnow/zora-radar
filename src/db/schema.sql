-- Create tables
CREATE TABLE IF NOT EXISTS profile_followers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    profile_handle TEXT NOT NULL,
    chat_id INTEGER NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(profile_handle, chat_id)
);

CREATE TABLE IF NOT EXISTS token_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    profile_handle TEXT NOT NULL,          -- Zora profile handle
    token_address TEXT NOT NULL,           -- Token contract address
    token_name TEXT NOT NULL,              -- Token name for display
    creator_address TEXT NOT NULL,         -- Creator's address (needed to detect if token was created by profile)
    raw_balance TEXT NOT NULL,             -- Raw uint256 balance in wei
    balance_formatted TEXT NOT NULL,       -- Human readable balance (e.g., "10000000.5")
    price_usdc REAL NOT NULL DEFAULT 0,    -- Price per token in USDC
    value_usdc REAL NOT NULL DEFAULT 0,    -- Total value of holdings in USDC (balance * price)
    token_type TEXT NOT NULL,              -- Token type (GraphQLZora20CreatorToken or GraphQLZora20V4Token)
    snapshot_timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Create indexes for better performance
CREATE INDEX IF NOT EXISTS idx_token_snapshots_profile_time ON token_snapshots(profile_handle, snapshot_timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_token_snapshots_token_time ON token_snapshots(token_address, snapshot_timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_profile_followers_handle ON profile_followers(profile_handle);
CREATE INDEX IF NOT EXISTS idx_profile_followers_chat_id ON profile_followers(chat_id); 