PRAGMA foreign_keys = ON;

-- 1. USERS & TIER FEATURE FLAGS
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    user_tier TEXT DEFAULT 'pro', -- 'free', 'premium', 'pro'
    tickets INTEGER DEFAULT 15,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 2. CLUBS
CREATE TABLE IF NOT EXISTS clubs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    name TEXT UNIQUE NOT NULL,
    badge_color TEXT DEFAULT '#10b981',
    stadium_color TEXT DEFAULT '#0f172a',
    youth_squad_name TEXT DEFAULT 'Youth Academy',
    formation TEXT DEFAULT '4-4-2',
    mentality TEXT DEFAULT 'BALANCED', -- DEFENSIVE, BALANCED, ATTACKING
    tempo TEXT DEFAULT 'NORMAL',         -- SLOW, NORMAL, FAST
    captain_id INTEGER,

    -- Financials
    credits INTEGER DEFAULT 2500000,
    locked_credits INTEGER DEFAULT 0,

    -- Infrastructure (Tiers 1-6)
    stadium_name TEXT NOT NULL DEFAULT 'Stadion',
    stadium_tier INTEGER DEFAULT 1,
    stadium_capacity INTEGER DEFAULT 1000,
    stadium_condition INTEGER DEFAULT 100,
    ticket_price INTEGER DEFAULT 5,
    last_sold_out INTEGER DEFAULT 0,
    pitch_level INTEGER DEFAULT 1,
    training_level INTEGER DEFAULT 1,
    physio_level INTEGER DEFAULT 1,

    -- Metrics & League
    supporter_count INTEGER DEFAULT 500,
    vifa_points INTEGER DEFAULT 1000,
    league_division INTEGER DEFAULT 1,
    league_points INTEGER DEFAULT 0,
    goals_for INTEGER DEFAULT 0,
    goals_against INTEGER DEFAULT 0,
    win_streak INTEGER DEFAULT 0,
    youth_pulls_this_week INTEGER DEFAULT 0,
    last_reset_date TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- 3. STAFF
CREATE TABLE IF NOT EXISTS staff (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    club_id INTEGER NOT NULL,
    role TEXT NOT NULL, -- 'TRAINER' or 'SCOUT'
    name TEXT NOT NULL,
    youth_rating INTEGER DEFAULT 10,
    outfield_rating INTEGER DEFAULT 10,
    keeper_rating INTEGER DEFAULT 10,
    potential_assessment INTEGER DEFAULT 10,
    ability_assessment INTEGER DEFAULT 10,
    motivation INTEGER DEFAULT 10,
    discipline INTEGER DEFAULT 10,
    weekly_wage INTEGER DEFAULT 5000,
    FOREIGN KEY (club_id) REFERENCES clubs(id) ON DELETE CASCADE
);

-- 4. PLAYERS
CREATE TABLE IF NOT EXISTS players (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    club_id INTEGER,
    squad_type TEXT DEFAULT 'SENIOR', -- 'SENIOR' or 'YOUTH'
    lineup_order INTEGER DEFAULT 99,
    first_name TEXT NOT NULL,
    last_name TEXT NOT NULL,
    age INTEGER NOT NULL,
    primary_position TEXT NOT NULL,   -- GK, DEF, MID, ATT
    secondary_position TEXT,
    instruction TEXT DEFAULT 'NONE',  -- NONE, STAY_FORWARD, HOLD_POSITION

    -- Core Attributes (0-100+)
    passing INTEGER NOT NULL,
    dribbling INTEGER NOT NULL,
    tackling INTEGER NOT NULL,
    shooting INTEGER NOT NULL,
    stamina INTEGER NOT NULL,
    acceleration INTEGER NOT NULL,
    speed INTEGER NOT NULL,
    leadership INTEGER NOT NULL,
    perseverance INTEGER NOT NULL,

    -- Derived & Dynamic State
    overall_rating INTEGER NOT NULL,
    potential INTEGER NOT NULL,
    scouted_potential TEXT,
    energy INTEGER DEFAULT 100,       -- 0-100%
    mood INTEGER DEFAULT 85,          -- 0-100%
    contract_days INTEGER DEFAULT 21, -- Max 21 days
    market_value INTEGER NOT NULL,
    wage INTEGER NOT NULL,
    distinction TEXT DEFAULT 'Standard',
    injured_days INTEGER DEFAULT 0,
    suspended_matches INTEGER DEFAULT 0,

    -- Training XP Buckets
    training_focus TEXT DEFAULT 'BALANCED',
    training_intensity TEXT DEFAULT 'NORMAL',
    auto_train INTEGER DEFAULT 0,
    trained_today INTEGER DEFAULT 0,
    last_trained_at TEXT,
    xp_passing REAL DEFAULT 0,
    xp_dribbling REAL DEFAULT 0,
    xp_tackling REAL DEFAULT 0,
    xp_shooting REAL DEFAULT 0,
    xp_stamina REAL DEFAULT 0,
    xp_acceleration REAL DEFAULT 0,
    xp_speed REAL DEFAULT 0,

    FOREIGN KEY (club_id) REFERENCES clubs(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_players_club ON players(club_id);
CREATE INDEX IF NOT EXISTS idx_players_overall ON players(overall_rating);

-- 5. MATCHES
CREATE TABLE IF NOT EXISTS matches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    home_club_id INTEGER NOT NULL,
    away_club_id INTEGER NOT NULL,
    is_cup INTEGER DEFAULT 0,
    home_score INTEGER DEFAULT 0,
    away_score INTEGER DEFAULT 0,
    attendance INTEGER DEFAULT 0,
    gate_receipts INTEGER DEFAULT 0,
    event_log TEXT,
    played_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (home_club_id) REFERENCES clubs(id),
    FOREIGN KEY (away_club_id) REFERENCES clubs(id)
);

-- 6. TRANSFERS
CREATE TABLE IF NOT EXISTS transfers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    player_id INTEGER NOT NULL,
    seller_club_id INTEGER NOT NULL,
    highest_bidder_club_id INTEGER,
    list_price INTEGER NOT NULL,
    current_bid INTEGER NOT NULL,
    auction_started INTEGER DEFAULT 0,
    expires_at DATETIME,
    status TEXT DEFAULT 'ACTIVE',
    FOREIGN KEY (player_id) REFERENCES players(id),
    FOREIGN KEY (seller_club_id) REFERENCES clubs(id),
    FOREIGN KEY (highest_bidder_club_id) REFERENCES clubs(id)
);

-- 7. SPONSORSHIPS
CREATE TABLE IF NOT EXISTS sponsorships (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    club_id INTEGER NOT NULL,
    sponsor_name TEXT NOT NULL,
    base_weekly_income INTEGER NOT NULL,
    bonus_target_wins INTEGER DEFAULT 3,
    bonus_amount INTEGER NOT NULL,
    penalty_amount INTEGER DEFAULT 50000,
    FOREIGN KEY (club_id) REFERENCES clubs(id) ON DELETE CASCADE
);

-- 8. SCOUT REPORTS
CREATE TABLE IF NOT EXISTS scout_reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    club_id INTEGER NOT NULL,
    player_id INTEGER,
    criteria TEXT,
    grade TEXT NOT NULL,
    summary TEXT NOT NULL,
    ready_at DATETIME NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (club_id) REFERENCES clubs(id)
);
