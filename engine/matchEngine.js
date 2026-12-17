/**
 * ProManager Web - Match Simulation Engine (with 2D Pitch Ball Coordinates & Match Fitness)
 */

export const FORMATIONS = {
    '4-4-2': ['GK', 'DEF', 'DEF', 'DEF', 'DEF', 'MID', 'MID', 'MID', 'MID', 'ATT', 'ATT'],
    '4-3-3': ['GK', 'DEF', 'DEF', 'DEF', 'DEF', 'MID', 'MID', 'MID', 'ATT', 'ATT', 'ATT'],
    '3-5-2': ['GK', 'DEF', 'DEF', 'DEF', 'MID', 'MID', 'MID', 'MID', 'MID', 'ATT', 'ATT']
};

function getEffectivePlayerStats(player, assignedRole, minute, isPro = false) {
    let posMult = 0.50;
    if (player.primary_position === assignedRole) posMult = 1.00;
    else if (player.secondary_position === assignedRole) posMult = 0.80;

    const baseEnergy = Math.max(25, Number(player.energy) || 100);
    const stamina = Number(player.stamina) || 65;
    const minuteDrain = (minute / 90) * (22 * (1 - (stamina / 135)));
    const liveEnergy = Math.max(18, baseEnergy - minuteDrain);
    const energyMult = 0.72 + ((liveEnergy / 100) * 0.28);

    let shootMod = 1.0, tackleMod = 1.0, passMod = 1.0;
    if (isPro && player.instruction) {
        if (player.instruction === 'STAY_FORWARD') { shootMod = 1.08; tackleMod = 0.90; }
        else if (player.instruction === 'HOLD_POSITION') { tackleMod = 1.08; passMod = 1.05; shootMod = 0.92; }
    }

    const totalMult = posMult * energyMult;

    return {
        ...player,
        assignedRole,
        liveEnergy: Math.round(liveEnergy),
        effPassing: (Number(player.passing) || 60) * totalMult * passMod,
        effDribbling: (Number(player.dribbling) || 60) * totalMult,
        effTackling: (Number(player.tackling) || 60) * totalMult * tackleMod,
        effShooting: (Number(player.shooting) || 60) * totalMult * shootMod,
        effSpeed: ((Number(player.speed) || 60) * 0.6 + (Number(player.acceleration) || 60) * 0.4) * totalMult,
        effLeadership: Number(player.leadership) || 50,
        effPerseverance: Math.max(10, Number(player.perseverance) || 10)
    };
}

function evaluateLineup(club, lineup, minute) {
    const slots = FORMATIONS[club.formation] || FORMATIONS['4-4-2'];
    const isPro = club.user_tier === 'pro';
    const starters = lineup.slice(0, 11).map((p, i) => getEffectivePlayerStats(p, slots[i] || 'MID', minute, isPro));

    const mentalityMods = {
        DEFENSIVE: { att: 0.90, mid: 0.98, def: 1.10 },
        BALANCED: { att: 1.00, mid: 1.00, def: 1.00 },
        ATTACKING: { att: 1.10, mid: 1.04, def: 0.91 }
    };
    const mMod = mentalityMods[club.mentality] || mentalityMods.BALANCED;

    const gk = starters.find(p => p.assignedRole === 'GK') || starters[0];
    const defs = starters.filter(p => p.assignedRole === 'DEF');
    const mids = starters.filter(p => p.assignedRole === 'MID');
    const atts = starters.filter(p => p.assignedRole === 'ATT');

    const avg = (arr, fn) => arr.length ? arr.reduce((s, p) => s + fn(p), 0) / arr.length : 45;
    const captain = starters.find(p => p.id === club.captain_id) || starters[0];
    const captainLeadership = captain ? captain.effLeadership : 50;

    return {
        starters,
        captain,
        captainLeadership,
        totalPerseverance: starters.reduce((sum, p) => sum + p.effPerseverance, 0),
        gkRating: (gk.effTackling * 0.55) + (gk.effSpeed * 0.25) + (gk.effPassing * 0.20),
        defRating: avg(defs, p => (p.effTackling * 0.60) + (p.effSpeed * 0.25) + (p.effPassing * 0.15)) * mMod.def,
        midRating: avg(mids, p => (p.effPassing * 0.45) + (p.effDribbling * 0.30) + (p.effTackling * 0.25)) * mMod.mid,
        attRating: avg(atts, p => (p.effShooting * 0.50) + (p.effDribbling * 0.25) + (p.effSpeed * 0.25)) * mMod.att,
        atts,
        mids
    };
}

function pickRandom(arr) {
    return arr[Math.floor(Math.random() * arr.length)];
}

export function simulateMatch(homeClub, homePlayers, awayClub, awayPlayers, isCup = false) {
    const events = [];
    let homeScore = 0;
    let awayScore = 0;

    const homeLineup = [...homePlayers];
    const awayLineup = [...awayPlayers];
    const minutesPlayed = {};
    homeLineup.slice(0, 11).forEach(p => { minutesPlayed[p.id] = 0; });

    const initHome = evaluateLineup(homeClub, homeLineup, 1);
    const initAway = evaluateLineup(awayClub, awayLineup, 1);

    let homeAdv = isCup ? 0.01 : 0.05;
    if (initHome.totalPerseverance >= 2 * initAway.totalPerseverance) homeAdv = 0.10;
    else if (initAway.totalPerseverance >= 2 * initHome.totalPerseverance) homeAdv = 0.00;

    const homeLeadBonus = (initHome.captainLeadership / 100) * 0.06;
    const awayLeadBonus = (initAway.captainLeadership / 100) * 0.06;

    const totalHomeBonus = Math.min(0.10, homeAdv + homeLeadBonus);
    const totalAwayBonus = Math.min(0.10, awayLeadBonus);

    const tempoChanceMap = { SLOW: 0.28, NORMAL: 0.35, FAST: 0.42 };
    const phaseRate = tempoChanceMap[homeClub.tempo] || 0.35;

    events.push({
        minute: 0,
        type: 'KICKOFF',
        isHighlight: true,
        ball: { x: 50, y: 50 },
        text: `Kickoff! ${homeClub.name} (${homeClub.formation}, ${homeClub.tempo || 'NORMAL'} tempo) vs ${awayClub.name}. Home Bonus: +${(totalHomeBonus * 100).toFixed(1)}%.`
    });

    for (let minute = 1; minute <= 90; minute++) {
        homeLineup.slice(0, 11).forEach(p => {
            minutesPlayed[p.id] = (minutesPlayed[p.id] || 0) + 1;
        });

        const home = evaluateLineup(homeClub, homeLineup, minute);
        const away = evaluateLineup(awayClub, awayLineup, minute);

        // 60th-minute low-energy alert for manual substitution / tactical shift
        if (minute === 60) {
            const tired = home.starters.reduce((low, cur) => (cur.liveEnergy < low.liveEnergy ? cur : low), home.starters[0]);
            if (tired) {
                events.push({
                    minute: 60,
                    type: 'FATIGUE_ALERT',
                    isHighlight: true,
                    ball: { x: 50, y: 50 },
                    text: `⚡ 60' - Fitness Alert: ${tired.first_name} ${tired.last_name}'s energy is down to ${tired.liveEnergy}%. Pause to make a substitution or shift Mentality.`
                });
            }
        }

        if (Math.random() > phaseRate) continue;

        const homeMult = 1 + totalHomeBonus;
        const awayMult = 1 + totalAwayBonus;
        const homeMid = home.midRating * homeMult;
        const awayMid = away.midRating * awayMult;
        const isHomeAttacking = Math.random() < (homeMid / Math.max(1, homeMid + awayMid));

        const attTeam = isHomeAttacking ? homeClub : awayClub;
        const defTeam = isHomeAttacking ? awayClub : homeClub;
        const attSectors = isHomeAttacking ? home : away;
        const defSectors = isHomeAttacking ? away : home;
        const attMult = isHomeAttacking ? homeMult : awayMult;
        const defMult = isHomeAttacking ? awayMult : homeMult;

        const shooter = pickRandom(attSectors.atts.length ? attSectors.atts : attSectors.starters);
        const creator = pickRandom(attSectors.mids.length ? attSectors.mids : attSectors.starters);

        const attVsDef = (attSectors.attRating * attMult) / Math.max(25, defSectors.defRating * defMult);
        const chanceProb = Math.max(0.22, Math.min(0.82, 0.52 * attVsDef));

        const ballY = 20 + Math.floor(Math.random() * 60);

        if (Math.random() < chanceProb) {
            const finisherScore = (shooter.effShooting * 0.55) + (shooter.effDribbling * 0.25) + (creator.effPassing * 0.20);
            const stopperScore = (defSectors.gkRating * 0.65) + (defSectors.defRating * 0.35);
            const goalProb = Math.max(0.06, Math.min(0.45, 0.19 * ((finisherScore * attMult) / Math.max(25, stopperScore * defMult))));

            if (Math.random() < goalProb) {
                if (isHomeAttacking) homeScore++;
                else awayScore++;

                events.push({
                    minute,
                    type: 'GOAL',
                    isHighlight: true,
                    ball: { x: isHomeAttacking ? 96 : 4, y: 50 },
                    text: `⚽ ${minute}' - GOAL! ${creator.first_name} ${creator.last_name} slips it to ${shooter.first_name} ${shooter.last_name} for ${attTeam.name}! (${homeScore}-${awayScore})`
                });
            } else {
                events.push({
                    minute,
                    type: 'SAVE',
                    isHighlight: true,
                    ball: { x: isHomeAttacking ? 91 : 9, y: ballY },
                    text: `🧤 ${minute}' - ${shooter.first_name} ${shooter.last_name} (${attTeam.name}) fires on target, parried away by ${defTeam.name}'s keeper!`
                });
            }
        } else {
            events.push({
                minute,
                type: 'MIDFIELD',
                isHighlight: false,
                ball: { x: isHomeAttacking ? 66 : 34, y: ballY },
                text: `• ${minute}' - ${creator.first_name} ${creator.last_name} (${attTeam.name}) probes through midfield.`
            });
        }
    }

    events.push({
        minute: 90,
        type: 'FULLTIME',
        isHighlight: true,
        ball: { x: 50, y: 50 },
        text: `Full Time! ${homeClub.name} ${homeScore} - ${awayScore} ${awayClub.name}.`
    });

    const matchFitnessIds = Object.entries(minutesPlayed)
        .filter(([, mins]) => mins >= 60)
        .map(([id]) => Number(id));

    return {
        homeScore,
        awayScore,
        events,
        matchFitnessIds,
        analytics: {
            homeAdvantageBonus: `+${(totalHomeBonus * 100).toFixed(1)}%`,
            homePerseverance: Math.round(initHome.totalPerseverance),
            awayPerseverance: Math.round(initAway.totalPerseverance)
        }
    };
}
