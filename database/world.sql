-- =====================================================================
-- VERDENSSKEMA (v2): lande, ligaer, pyramide, hold, sæsoner, turneringer
-- Køres af migrateWorld() i engine/season.js. Alt er CREATE IF NOT EXISTS.
--
-- Hovedidéer
--  * Et HOLD (teams) er det, der spiller kampe. En klub har et seniorhold
--    og evt. et U23-hold. Landshold er også hold (kind = 'NATIONAL'), så
--    kampe, kampprogram og turneringer kun skal kende én slags deltager.
--  * Pyramiden gemmes som RÆKKER (pools). Division n har 2^(n-1) rækker,
--    hver række har 16 hold. Række p i division n har to børn i division n+1:
--    2p og 2p+1 (parent_pool_id). Op/nedrykning er et bytte mellem forælder
--    og barn, så rækkerne forbliver fyldt.
--  * Stillingen ligger i sin egen tabel pr. sæson, så historikken bevares.
-- =====================================================================

PRAGMA foreign_keys = ON;

-- 1. LANDE: 200+ nationaliteter, 14 af dem spilbare klub-nationer
CREATE TABLE IF NOT EXISTS countries (
    code            TEXT PRIMARY KEY,            -- FIFA-kode: DEN, ENG, SCO ...
    name_da         TEXT NOT NULL,
    continent       TEXT NOT NULL,               -- Europa, Asien, Afrika, Nordamerika, Sydamerika, Oceanien
    is_playable     INTEGER NOT NULL DEFAULT 0,  -- 1 = har klub-ligasystem
    top_league_name TEXT,                        -- kun spilbare lande
    cup_name        TEXT,
    max_divisions   INTEGER                      -- loft for dynamisk skalering
);

-- 2. LIGAER: ét isoleret ligasystem pr. spilbart land og holdtype
CREATE TABLE IF NOT EXISTS leagues (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    country_code    TEXT NOT NULL REFERENCES countries(code),
    kind            TEXT NOT NULL CHECK (kind IN ('SENIOR', 'U23')),
    name            TEXT NOT NULL,
    pool_size       INTEGER NOT NULL DEFAULT 16,
    min_divisions   INTEGER NOT NULL DEFAULT 2,
    max_divisions   INTEGER NOT NULL,
    current_season  INTEGER NOT NULL DEFAULT 1,
    UNIQUE (country_code, kind)
);

-- 3. DIVISIONER (niveauer): 1 = topligaen
CREATE TABLE IF NOT EXISTS divisions (
    league_id INTEGER NOT NULL REFERENCES leagues(id) ON DELETE CASCADE,
    level     INTEGER NOT NULL,
    name      TEXT NOT NULL,
    PRIMARY KEY (league_id, level)
);

-- 4. RÆKKER (puljer): 2^(level-1) pr. division
CREATE TABLE IF NOT EXISTS pools (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    league_id      INTEGER NOT NULL,
    division_level INTEGER NOT NULL,
    pool_index     INTEGER NOT NULL,                       -- 0 .. 2^(level-1)-1
    name           TEXT NOT NULL,
    parent_pool_id INTEGER REFERENCES pools(id),           -- NULL i topdivisionen
    UNIQUE (league_id, division_level, pool_index),
    FOREIGN KEY (league_id, division_level) REFERENCES divisions(league_id, level) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_pools_parent ON pools(parent_pool_id);

-- 5. HOLD: seniorhold, U23-hold og landshold
--    club_id er NULL for landshold. pool_id er holdets nuværende række.
CREATE TABLE IF NOT EXISTS teams (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    kind        TEXT NOT NULL CHECK (kind IN ('SENIOR', 'U23', 'NATIONAL')),
    club_id     INTEGER REFERENCES clubs(id) ON DELETE CASCADE,
    nation_code TEXT REFERENCES countries(code),
    league_id   INTEGER REFERENCES leagues(id),
    pool_id     INTEGER REFERENCES pools(id),
    CHECK ((kind = 'NATIONAL' AND nation_code IS NOT NULL AND club_id IS NULL)
        OR (kind <> 'NATIONAL' AND club_id IS NOT NULL AND league_id IS NOT NULL AND pool_id IS NOT NULL)),
    UNIQUE (club_id, kind)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_teams_nation ON teams(nation_code) WHERE kind = 'NATIONAL';
CREATE INDEX IF NOT EXISTS idx_teams_pool ON teams(pool_id);
CREATE INDEX IF NOT EXISTS idx_teams_league ON teams(league_id, kind);

-- Landsholdstrup: udtages automatisk blandt alle spillere med samme nationalitet
CREATE TABLE IF NOT EXISTS national_squads (
    team_id   INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    season_no INTEGER NOT NULL,
    player_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    PRIMARY KEY (team_id, season_no, player_id)
);

-- 6. SÆSONER OG STILLINGER
CREATE TABLE IF NOT EXISTS league_seasons (
    league_id   INTEGER NOT NULL REFERENCES leagues(id) ON DELETE CASCADE,
    season_no   INTEGER NOT NULL,
    status      TEXT NOT NULL DEFAULT 'RUNNING' CHECK (status IN ('RUNNING', 'FINISHED')),
    started_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
    finished_at DATETIME,
    PRIMARY KEY (league_id, season_no)
);

CREATE TABLE IF NOT EXISTS standings (
    season_no     INTEGER NOT NULL,
    team_id       INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    league_id     INTEGER NOT NULL REFERENCES leagues(id),
    pool_id       INTEGER NOT NULL REFERENCES pools(id),   -- rækken HOLDET SPILLEDE I den sæson
    played        INTEGER NOT NULL DEFAULT 0,
    won           INTEGER NOT NULL DEFAULT 0,
    drawn         INTEGER NOT NULL DEFAULT 0,
    lost          INTEGER NOT NULL DEFAULT 0,
    goals_for     INTEGER NOT NULL DEFAULT 0,
    goals_against INTEGER NOT NULL DEFAULT 0,
    points        INTEGER NOT NULL DEFAULT 0,
    final_rank    INTEGER,                                 -- sættes ved sæsonskifte
    PRIMARY KEY (season_no, team_id)
);
CREATE INDEX IF NOT EXISTS idx_standings_pool ON standings(pool_id, season_no);

-- Hvem rykkede hvorhen ved sæsonskifte (revisionsspor)
CREATE TABLE IF NOT EXISTS season_moves (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    league_id    INTEGER NOT NULL REFERENCES leagues(id),
    season_no    INTEGER NOT NULL,
    team_id      INTEGER NOT NULL REFERENCES teams(id),
    from_pool_id INTEGER NOT NULL REFERENCES pools(id),
    to_pool_id   INTEGER NOT NULL REFERENCES pools(id),
    reason       TEXT NOT NULL CHECK (reason IN ('PROMOTED', 'RELEGATED'))
);
CREATE INDEX IF NOT EXISTS idx_moves_league ON season_moves(league_id, season_no);

-- 7. TURNERINGER (nationale cups, internationale, U23-cups, brugercups, landshold)
CREATE TABLE IF NOT EXISTS tournaments (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    kind             TEXT NOT NULL CHECK (kind IN ('NATIONAL_CUP', 'CLUB_INTERNATIONAL', 'U23_CUP', 'USER_CUP', 'NATIONAL_TEAMS')),
    name             TEXT NOT NULL,
    scope            TEXT NOT NULL CHECK (scope IN ('COUNTRY', 'CONTINENT', 'WORLD')),
    country_code     TEXT REFERENCES countries(code),      -- nationale cups
    continent        TEXT,                                 -- kontinentale turneringer
    team_kind        TEXT NOT NULL DEFAULT 'SENIOR' CHECK (team_kind IN ('SENIOR', 'U23', 'NATIONAL')),
    season_no        INTEGER NOT NULL,
    format           TEXT NOT NULL CHECK (format IN ('KNOCKOUT', 'GROUP_KNOCKOUT')),
    enrollment_mode  TEXT NOT NULL DEFAULT 'MANUAL' CHECK (enrollment_mode IN ('MANUAL', 'QUALIFICATION', 'MIXED')),
    max_participants INTEGER,                              -- 8, 16, 32, 64 ...
    status           TEXT NOT NULL DEFAULT 'ENROLLING' CHECK (status IN ('ENROLLING', 'SEEDED', 'RUNNING', 'FINISHED', 'CANCELLED')),
    enroll_deadline  DATETIME,
    -- Brugerskabte cups (VIP/premium)
    owner_user_id    INTEGER REFERENCES users(id),
    is_private       INTEGER NOT NULL DEFAULT 0,
    req_max_avg_age  REAL,
    req_min_prestige INTEGER,
    req_max_prestige INTEGER,
    req_continent    TEXT,
    entry_fee        INTEGER NOT NULL DEFAULT 0,
    fee_currency     TEXT NOT NULL DEFAULT 'CREDITS' CHECK (fee_currency IN ('CREDITS', 'TICKETS')),
    prize_pool       INTEGER NOT NULL DEFAULT 0,
    prize_split      TEXT,                                 -- JSON, fx [50,30,20] (procent)
    created_at       DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_tournaments_season ON tournaments(season_no, kind, status);

-- Automatisk adgang: fx "nr. 1-3 i Superligaen" eller "top 16 på prestige-ranglisten"
CREATE TABLE IF NOT EXISTS tournament_entry_rules (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    tournament_id  INTEGER NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
    source         TEXT NOT NULL CHECK (source IN ('LEAGUE_FINISH', 'PRESTIGE_RANK', 'CUP_WINNER')),
    country_code   TEXT REFERENCES countries(code),
    division_level INTEGER,
    rank_from      INTEGER,
    rank_to        INTEGER,
    slots          INTEGER
);

-- Faser: gruppespil og/eller knockout
CREATE TABLE IF NOT EXISTS tournament_stages (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    tournament_id      INTEGER NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
    stage_no           INTEGER NOT NULL,
    kind               TEXT NOT NULL CHECK (kind IN ('GROUP', 'KNOCKOUT')),
    name               TEXT NOT NULL,
    legs               INTEGER NOT NULL DEFAULT 1,         -- 1 = én kamp, 2 = ude/hjemme
    advance_per_group  INTEGER,
    UNIQUE (tournament_id, stage_no)
);

CREATE TABLE IF NOT EXISTS tournament_groups (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    stage_id INTEGER NOT NULL REFERENCES tournament_stages(id) ON DELETE CASCADE,
    group_no INTEGER NOT NULL,
    UNIQUE (stage_id, group_no)
);

CREATE TABLE IF NOT EXISTS tournament_participants (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    tournament_id       INTEGER NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
    team_id             INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    seed                INTEGER,
    group_id            INTEGER REFERENCES tournament_groups(id),
    status              TEXT NOT NULL DEFAULT 'ENROLLED' CHECK (status IN ('ENROLLED', 'ACTIVE', 'ELIMINATED', 'WINNER', 'WITHDRAWN')),
    eliminated_in_stage INTEGER,
    entered_via         TEXT NOT NULL DEFAULT 'MANUAL' CHECK (entered_via IN ('MANUAL', 'LEAGUE_FINISH', 'PRESTIGE_RANK', 'CUP_WINNER')),
    fee_paid            INTEGER NOT NULL DEFAULT 0,
    enrolled_at         DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (tournament_id, team_id)
);

CREATE TABLE IF NOT EXISTS group_standings (
    group_id      INTEGER NOT NULL REFERENCES tournament_groups(id) ON DELETE CASCADE,
    team_id       INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    played        INTEGER NOT NULL DEFAULT 0,
    won           INTEGER NOT NULL DEFAULT 0,
    drawn         INTEGER NOT NULL DEFAULT 0,
    lost          INTEGER NOT NULL DEFAULT 0,
    goals_for     INTEGER NOT NULL DEFAULT 0,
    goals_against INTEGER NOT NULL DEFAULT 0,
    points        INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (group_id, team_id)
);

-- 8. KAMPE: resultater/detaljer, og KAMPPROGRAM for både liga og turnering
CREATE TABLE IF NOT EXISTS matches (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    home_team_id  INTEGER NOT NULL REFERENCES teams(id),
    away_team_id  INTEGER NOT NULL REFERENCES teams(id),
    home_club_id  INTEGER REFERENCES clubs(id),            -- NULL for landshold
    away_club_id  INTEGER REFERENCES clubs(id),
    is_cup        INTEGER DEFAULT 0,
    home_score    INTEGER DEFAULT 0,
    away_score    INTEGER DEFAULT 0,
    attendance    INTEGER DEFAULT 0,
    gate_receipts INTEGER DEFAULT 0,
    event_log     TEXT,
    played_at     DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS fixtures (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    competition   TEXT NOT NULL CHECK (competition IN ('LEAGUE', 'TOURNAMENT')),
    league_id     INTEGER REFERENCES leagues(id),
    pool_id       INTEGER REFERENCES pools(id),
    tournament_id INTEGER REFERENCES tournaments(id),
    stage_id      INTEGER REFERENCES tournament_stages(id),
    group_id      INTEGER REFERENCES tournament_groups(id),
    season_no     INTEGER NOT NULL,
    round         INTEGER NOT NULL,
    leg           INTEGER NOT NULL DEFAULT 1,
    home_team_id  INTEGER NOT NULL REFERENCES teams(id),
    away_team_id  INTEGER NOT NULL REFERENCES teams(id),
    status        TEXT NOT NULL DEFAULT 'SCHEDULED' CHECK (status IN ('SCHEDULED', 'PLAYED')),
    home_score    INTEGER,
    away_score    INTEGER,
    home_pens     INTEGER,                                 -- straffesparkskonkurrence i knockout
    away_pens     INTEGER,
    match_id      INTEGER REFERENCES matches(id),
    net_credits   INTEGER NOT NULL DEFAULT 0,
    CHECK ((competition = 'LEAGUE' AND league_id IS NOT NULL AND pool_id IS NOT NULL)
        OR (competition = 'TOURNAMENT' AND tournament_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_fixtures_league ON fixtures(league_id, season_no, status, round);
CREATE INDEX IF NOT EXISTS idx_fixtures_home ON fixtures(home_team_id);
CREATE INDEX IF NOT EXISTS idx_fixtures_away ON fixtures(away_team_id);
CREATE INDEX IF NOT EXISTS idx_fixtures_tournament ON fixtures(tournament_id, stage_id, round);
