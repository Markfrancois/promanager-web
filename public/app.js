(function () {
    const STORAGE_TOKEN_KEY = 'pm_token';
    const STORAGE_CLUB_KEY = 'pm_club_id';

    const FALLBACK_COUNTRIES = [
        { code: 'DEN', name_da: 'Danmark', top_league_name: 'Danmark Liga' },
        { code: 'ENG', name_da: 'England', top_league_name: 'England Liga' },
        { code: 'GER', name_da: 'Tyskland', top_league_name: 'Tyskland Liga' },
        { code: 'ESP', name_da: 'Spanien', top_league_name: 'Spanien Liga' },
        { code: 'ITA', name_da: 'Italien', top_league_name: 'Italien Liga' },
        { code: 'FRA', name_da: 'Frankrig', top_league_name: 'Frankrig Liga' },
        { code: 'NED', name_da: 'Holland', top_league_name: 'Holland Liga' },
        { code: 'POR', name_da: 'Portugal', top_league_name: 'Portugal Liga' },
    ];

    let state = {
        auth: { isAuthenticated: false, username: 'guest', availableClubs: [] },
        club: null,
        ukTime: null,
        actionFeed: [],
        nextMatch: null,
        sponsor: null,
        staff: [],
        seniorSquad: [],
        youthSquad: [],
        scoutReports: [],
        league: [],
    };

    let activeNav = 'dashboard';
    let squadFilter = 'ALL';
    let searchQuery = '';
    let sortKey = 'overall';
    let sortDir = 'desc';
    let selectedPlayerId = null;
    let swapCandidateId = null;
    let marketTab = 'ALL';
    let hasShownWelcomePrompt = false;

    let playbackTimer = null;
    let isPaused = false;
    let speedMs = 180;
    let queuedEvents = [];
    let eventIndex = 0;
    let liveSubsUsed = 0;
    let liveReserves = [];
    let ukSecondsRemaining = 0;

    function getToken() {
        return localStorage.getItem(STORAGE_TOKEN_KEY) || '';
    }

    function setToken(token) {
        if (token) localStorage.setItem(STORAGE_TOKEN_KEY, token);
        else localStorage.removeItem(STORAGE_TOKEN_KEY);
    }

    function getSavedClubId() {
        return localStorage.getItem(STORAGE_CLUB_KEY) || '';
    }

    function setSavedClubId(id) {
        if (id) localStorage.setItem(STORAGE_CLUB_KEY, String(id));
        else localStorage.removeItem(STORAGE_CLUB_KEY);
    }

    async function apiFetch(url, options = {}) {
        const headers = { ...(options.headers || {}) };
        const token = getToken();
        const clubId = state.club?.id || getSavedClubId();
        if (token) headers.Authorization = `Bearer ${token}`;
        if (clubId) headers['x-club-id'] = String(clubId);
        return fetch(url, { ...options, headers });
    }

    async function safeJson(res) {
        try {
            return await res.json();
        } catch {
            return { error: `Serverfejl (${res.status})` };
        }
    }

    const formatCredits = (n) => `${(Number(n) || 0).toLocaleString()} C`;

    function formatCountdown(secs) {
        const s = Math.max(0, Math.floor(secs));
        const h = String(Math.floor(s / 3600)).padStart(2, '0');
        const m = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
        const sec = String(s % 60).padStart(2, '0');
        return `${h}:${m}:${sec}`;
    }

    setInterval(() => {
        if (ukSecondsRemaining > 0) ukSecondsRemaining--;
        const str = formatCountdown(ukSecondsRemaining);
        const sideEl = document.getElementById('sidebar-reset-timer');
        const dashEl = document.getElementById('dash-uk-countdown');
        const trainEl = document.getElementById('train-reset-badge');
        if (sideEl) sideEl.textContent = str;
        if (dashEl) dashEl.textContent = `Reset in ${str}`;
        if (trainEl) trainEl.textContent = `Reset in ${str}`;
    }, 1000);

    function showToast(message, isError = false) {
        const el = document.getElementById('toast');
        if (!el) return;
        el.textContent = message;
        el.className = `fixed bottom-5 right-5 z-50 max-w-sm rounded-xl glass-panel border px-4 py-3 text-xs font-medium shadow-2xl ${
            isError ? 'border-rose-500/40 text-rose-200' : 'border-emerald-500/40 text-emerald-200'
        }`;
        el.classList.remove('hidden');
        clearTimeout(showToast._timer);
        showToast._timer = setTimeout(() => el.classList.add('hidden'), 3800);
    }

    function ensureCountrySelectors(countries = FALLBACK_COUNTRIES) {
        const list = Array.isArray(countries) && countries.length ? countries : FALLBACK_COUNTRIES;
        [['reg', 'form-register'], ['newclub', 'form-newclub']].forEach(([key, formId]) => {
            const form = document.getElementById(formId);
            if (!form) return;
            const existingSelect = document.getElementById(`${key}-country`);
            const optionsHtml = list.map((c) => {
                const leagueLabel = c.top_league_name ? ` · ${c.top_league_name}` : '';
                return `<option value="${c.code}" ${c.code === 'DEN' ? 'selected' : ''}>${c.name_da}${leagueLabel}</option>`;
            }).join('');

            if (existingSelect) {
                existingSelect.innerHTML = optionsHtml;
                return;
            }

            const wrap = document.createElement('div');
            wrap.innerHTML = `<label for="${key}-country" class="block text-zinc-400 mb-1">Land</label>
                <select id="${key}-country" class="w-full rounded-lg bg-zinc-900 border border-white/10 px-3 py-2 text-xs text-zinc-100">
                    ${optionsHtml}
                </select>`;
            form.insertBefore(wrap, form.querySelector('[type="submit"], button:last-of-type'));
        });
    }

    // Auth & Club Creation Modal
    function openAuthModal(tab = 'register') {
        ensureCountrySelectors();
        document.getElementById('auth-modal').classList.remove('hidden');
        switchAuthTab(tab);
    }

    function closeAuthModal() {
        document.getElementById('auth-modal').classList.add('hidden');
    }

    function switchAuthTab(tab) {
        const tabs = {
            register: { btn: 'tab-auth-register', form: 'form-register', title: 'Opret bruger & byg klub' },
            login: { btn: 'tab-auth-login', form: 'form-login', title: 'Log ind på din managerkonto' },
            newclub: { btn: 'tab-auth-newclub', form: 'form-newclub', title: 'Byg en ny klub' },
        };
        Object.entries(tabs).forEach(([key, cfg]) => {
            const btn = document.getElementById(cfg.btn);
            const form = document.getElementById(cfg.form);
            const active = key === tab;
            btn.className = active
                ? 'py-1.5 rounded-lg font-medium bg-emerald-500 text-zinc-950 cursor-pointer'
                : 'py-1.5 rounded-lg font-medium text-zinc-400 hover:text-zinc-100 cursor-pointer';
            form.classList.toggle('hidden', !active);
            if (active) document.getElementById('auth-modal-title').textContent = cfg.title;
        });
    }

    document.getElementById('btn-open-auth').addEventListener('click', () => openAuthModal(state.auth?.isAuthenticated ? 'newclub' : 'register'));
    document.getElementById('btn-open-new-club').addEventListener('click', () => openAuthModal(state.auth?.isAuthenticated ? 'newclub' : 'register'));
    document.getElementById('btn-close-auth-modal').addEventListener('click', closeAuthModal);
    document.getElementById('tab-auth-register').addEventListener('click', () => switchAuthTab('register'));
    document.getElementById('tab-auth-login').addEventListener('click', () => switchAuthTab('login'));
    document.getElementById('tab-auth-newclub').addEventListener('click', () => switchAuthTab('newclub'));

    document.getElementById('form-register').addEventListener('submit', async (e) => {
        e.preventDefault();
        ensureCountrySelectors();
        const countryEl = document.getElementById('reg-country');
        const res = await fetch('/api/auth/register', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                username: document.getElementById('reg-username').value,
                password: document.getElementById('reg-password').value,
                clubName: document.getElementById('reg-club-name').value,
                badgeColor: document.getElementById('reg-badge-color').value,
                youthSquadName: document.getElementById('reg-youth-name').value,
                country: countryEl ? countryEl.value : 'DEN',
            }),
        });
        const data = await safeJson(res);
        if (!res.ok || data.error) return showToast(data.error || 'Kunne ikke oprette bruger', true);
        setToken(data.token);
        setSavedClubId(data.clubId);
        closeAuthModal();
        showToast(`Velkommen ${data.username}! Klubben "${data.clubName}" er oprettet.`);
        await loadClubData();
    });

    document.getElementById('form-login').addEventListener('submit', async (e) => {
        e.preventDefault();
        const res = await fetch('/api/auth/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                username: document.getElementById('login-username').value,
                password: document.getElementById('login-password').value,
            }),
        });
        const data = await safeJson(res);
        if (!res.ok || data.error) return showToast(data.error || 'Kunne ikke logge ind', true);
        setToken(data.token);
        if (data.clubId) setSavedClubId(data.clubId);
        closeAuthModal();
        showToast(`Logget ind som ${data.username}.`);
        await loadClubData();
    });

    document.getElementById('form-newclub').addEventListener('submit', async (e) => {
        e.preventDefault();
        ensureCountrySelectors();
        const countryEl = document.getElementById('newclub-country');
        const res = await apiFetch('/api/clubs', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                clubName: document.getElementById('newclub-name').value,
                badgeColor: document.getElementById('newclub-color').value,
                youthSquadName: document.getElementById('newclub-youth').value,
                country: countryEl ? countryEl.value : 'DEN',
            }),
        });
        const data = await safeJson(res);
        if (!res.ok || data.error) return showToast(data.error || 'Kunne ikke oprette klub', true);
        setSavedClubId(data.clubId);
        closeAuthModal();
        showToast(`Klubben "${data.clubName}" er oprettet!`);
        await loadClubData();
    });

    document.getElementById('sidebar-club-select').addEventListener('change', async (e) => {
        const targetId = Number(e.target.value);
        if (!targetId) return;
        const res = await apiFetch('/api/clubs/switch', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ clubId: targetId }),
        });
        const data = await safeJson(res);
        if (!res.ok || data.error) return showToast(data.error || 'Kunne ikke skifte klub', true);
        setSavedClubId(targetId);
        await loadClubData();
    });

    document.getElementById('btn-logout').addEventListener('click', async () => {
        await apiFetch('/api/auth/logout', { method: 'POST' });
        setToken('');
        setSavedClubId('');
        location.reload();
    });

    // Navigation
    function setActiveNav(nav) {
        activeNav = nav;
        document.querySelectorAll('.nav-item').forEach((btn) => {
            const isActive = btn.dataset.nav === nav;
            btn.className = isActive
                ? 'nav-item w-full flex items-center gap-3 px-3 py-2 rounded-lg text-[13px] font-medium bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 transition cursor-pointer'
                : 'nav-item w-full flex items-center gap-3 px-3 py-2 rounded-lg text-[13px] font-medium text-zinc-400 hover:text-zinc-100 hover:bg-white/5 transition cursor-pointer';
        });

        document.querySelectorAll('.view-panel').forEach((panel) => {
            panel.classList.toggle('hidden', panel.id !== `view-${nav}`);
        });

        const titles = {
            dashboard: ['Dashboard', 'Morning pulse, urgent alerts, and next fixture'],
            squad: ['Squad', 'First-team roster, health checks, and contract windows'],
            training: ['Training', 'Group XP buckets, intensity slider, and 23:00 UK cycle'],
            tactics: ['Tactics', 'Starting XI pitch visualizer and live 2D match viewer'],
            market: ['Market', 'Transfer auctions, my bids, and anti-snipe timers'],
            finances: ['Finances', 'Credits, locked bids, wages, and ticket pricing'],
            stadium: ['Stadium', 'Capacity tiers, condition repairs, pitch, and physio lab'],
            staff: ['Staff', 'Trainers, targeted scout searches, and reports'],
            settings: ['Settings', 'Tier access, Pro customization, and 23:00 UK reset'],
        };

        const [title, subtitle] = titles[nav] || titles.dashboard;
        document.getElementById('page-title').textContent = title;
        document.getElementById('page-subtitle').textContent = subtitle;

        document.getElementById('sidebar').classList.add('-translate-x-full');
        document.getElementById('sidebar-backdrop').classList.add('hidden');
        if (nav === 'market') loadMarket();
    }

    document.querySelectorAll('.nav-item').forEach((btn) => {
        btn.addEventListener('click', () => setActiveNav(btn.dataset.nav));
    });
    document.getElementById('btn-open-sidebar').addEventListener('click', () => {
        document.getElementById('sidebar').classList.remove('-translate-x-full');
        document.getElementById('sidebar-backdrop').classList.remove('hidden');
    });
    document.getElementById('btn-close-sidebar').addEventListener('click', () => {
        document.getElementById('sidebar').classList.add('-translate-x-full');
        document.getElementById('sidebar-backdrop').classList.add('hidden');
    });
    document.getElementById('sidebar-backdrop').addEventListener('click', () => {
        document.getElementById('sidebar').classList.add('-translate-x-full');
        document.getElementById('sidebar-backdrop').classList.add('hidden');
    });

    function getInitials(p) {
        return `${(p.first_name || '?')[0]}${(p.last_name || '')[0]}`.toUpperCase();
    }

    function renderDistinctionBadge(distinction) {
        const d = distinction || 'STANDARD';
        if (d === 'WONDERKID' || d === 'World Class') {
            return `<span class="inline-flex items-center px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">${d}</span>`;
        }
        if (d === 'PROSPECT' || d === 'Class') {
            return `<span class="inline-flex items-center px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-sky-500/15 text-sky-300 border border-sky-500/30">${d}</span>`;
        }
        if (d === 'VETERAN') {
            return `<span class="inline-flex items-center px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-amber-500/15 text-amber-300 border border-amber-500/30">VET</span>`;
        }
        return '';
    }

    function renderEnergyBar(energy) {
        const pct = Math.max(0, Math.min(100, Number(energy) || 0));
        const barTone = pct < 40 ? 'from-rose-500 to-amber-400' : 'from-emerald-500/70 via-emerald-500 to-teal-300';
        return `<div class="flex items-center gap-2.5">
            <div class="flex-1 h-1.5 rounded-full bg-white/10 overflow-hidden">
                <div class="h-full rounded-full bg-gradient-to-r ${barTone} transition-all duration-300" style="width:${pct}%"></div>
            </div>
            <span class="text-[11px] font-medium ${pct < 40 ? 'text-rose-400' : 'text-zinc-300'} tabular-nums w-8 text-right">${pct}%</span>
        </div>`;
    }

    function buildRadarSvg(player) {
        const axes = [
            { label: 'PAS', val: Number(player.passing) || 50 },
            { label: 'DRI', val: Number(player.dribbling) || 50 },
            { label: 'TAC', val: Number(player.tackling) || 50 },
            { label: 'SHO', val: Number(player.shooting) || 50 },
            { label: 'STA', val: Number(player.stamina) || 50 },
            { label: 'SPD', val: Math.round(((Number(player.speed) || 50) + (Number(player.acceleration) || 50)) / 2) },
            { label: 'LDR', val: Number(player.leadership) || 50 },
            { label: 'PER', val: Number(player.perseverance) || 50 },
        ];
        const size = 230, cx = 115, cy = 115, radius = 74, count = axes.length;
        const ptAt = (idx, r) => {
            const ang = (Math.PI * 2 * idx) / count - Math.PI / 2;
            return { x: cx + Math.cos(ang) * radius * r, y: cy + Math.sin(ang) * radius * r };
        };
        const rings = [0.35, 0.7, 1].map((r) => {
            const pts = axes.map((_, i) => `${ptAt(i, r).x.toFixed(1)},${ptAt(i, r).y.toFixed(1)}`).join(' ');
            return `<polygon points="${pts}" fill="none" stroke="rgba(255,255,255,0.09)" stroke-width="1" />`;
        }).join('');
        const spokes = axes.map((_, i) => {
            const p = ptAt(i, 1);
            return `<line x1="${cx}" y1="${cy}" x2="${p.x.toFixed(1)}" y2="${p.y.toFixed(1)}" stroke="rgba(255,255,255,0.07)" stroke-width="1" />`;
        }).join('');
        const poly = axes.map((a, i) => {
            const p = ptAt(i, Math.max(0.12, Math.min(1, a.val / 100)));
            return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
        }).join(' ');
        const labels = axes.map((a, i) => {
            const p = ptAt(i, 1.25);
            return `<text x="${p.x.toFixed(1)}" y="${p.y.toFixed(1)}" text-anchor="middle" dominant-baseline="central" fill="#a1a1aa" font-size="10" font-weight="500">${a.label} ${a.val}</text>`;
        }).join('');
        return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" class="overflow-visible">${rings}${spokes}<polygon points="${poly}" fill="rgba(16,185,129,0.22)" stroke="#10b981" stroke-width="1.75" />${labels}</svg>`;
    }

    function openPlayerDrawer(playerId) {
        const player = [...(state.seniorSquad || []), ...(state.youthSquad || [])].find((p) => p.id === Number(playerId));
        if (!player) return;
        selectedPlayerId = player.id;

        const accent = state.club?.badge_color || '#10b981';
        document.getElementById('drawer-header').innerHTML = `
            <div class="w-10 h-10 rounded-full flex items-center justify-center text-xs font-semibold text-zinc-950 shrink-0" style="background:${accent}">${getInitials(player)}</div>
            <div class="min-w-0">
                <div class="flex items-center gap-2 flex-wrap">
                    <h3 class="text-sm font-semibold text-zinc-100 truncate">${player.first_name} ${player.last_name}</h3>
                    ${renderDistinctionBadge(player.distinction)}
                </div>
                <p class="text-xs text-zinc-400">${player.primary_position}${player.secondary_position ? ` / ${player.secondary_position}` : ''} • ${player.age} yrs • Mood ${player.mood}%</p>
            </div>
        `;

        document.getElementById('drawer-ovr-pill').textContent = `OVR ${player.overall_rating}`;
        document.getElementById('drawer-radar-container').innerHTML = buildRadarSvg(player);
        document.getElementById('drawer-meta').innerHTML = `
            <div class="rounded-lg bg-zinc-900/60 border border-white/10 p-2.5">
                <span class="text-[10px] uppercase tracking-wider text-zinc-500 block">Energy</span>
                <span class="font-semibold text-emerald-400 tabular-nums">${player.energy}%</span>
            </div>
            <div class="rounded-lg bg-zinc-900/60 border border-white/10 p-2.5">
                <span class="text-[10px] uppercase tracking-wider text-zinc-500 block">Contract</span>
                <span class="font-semibold text-zinc-100 tabular-nums">${player.contract_days}d</span>
            </div>
            <div class="rounded-lg bg-zinc-900/60 border border-white/10 p-2.5">
                <span class="text-[10px] uppercase tracking-wider text-zinc-500 block">Wage / wk</span>
                <span class="font-semibold text-zinc-100 tabular-nums">${formatCredits(player.wage)}</span>
            </div>
        `;

        const injBox = document.getElementById('drawer-injury-box');
        if (player.injured_days > 0) {
            injBox.classList.remove('hidden');
            document.getElementById('drawer-injury-text').textContent = `Injured (${player.injured_days}d remaining)`;
        } else {
            injBox.classList.add('hidden');
        }

        const autoBtn = document.getElementById('drawer-btn-autotrain');
        autoBtn.textContent = player.auto_train ? 'Active ✓' : 'Enable (2 Tix)';

        const instrSelect = document.getElementById('drawer-instruction');
        instrSelect.value = player.instruction || 'NONE';
        instrSelect.disabled = state.club?.user_tier !== 'pro';

        document.getElementById('drawer-list-price').value = player.market_value || 250000;

        document.getElementById('player-drawer-backdrop').classList.remove('hidden');
        document.getElementById('player-drawer').classList.remove('translate-x-full');
    }

    function closePlayerDrawer() {
        document.getElementById('player-drawer').classList.add('translate-x-full');
        document.getElementById('player-drawer-backdrop').classList.add('hidden');
    }

    document.getElementById('btn-close-drawer').addEventListener('click', closePlayerDrawer);
    document.getElementById('player-drawer-backdrop').addEventListener('click', closePlayerDrawer);

    document.getElementById('drawer-btn-heal').addEventListener('click', async () => {
        if (!selectedPlayerId) return;
        const res = await apiFetch(`/api/players/${selectedPlayerId}/heal`, { method: 'POST' });
        const data = await safeJson(res);
        if (!res.ok || data.error) return showToast(data.error || 'Fejl', true);
        showToast(`Physio Lab cleared injury for ${formatCredits(data.cost)}.`);
        await loadClubData();
        openPlayerDrawer(selectedPlayerId);
    });

    document.getElementById('drawer-btn-autotrain').addEventListener('click', async () => {
        if (!selectedPlayerId) return;
        const p = [...(state.seniorSquad || []), ...(state.youthSquad || [])].find((x) => x.id === selectedPlayerId);
        const res = await apiFetch(`/api/players/${selectedPlayerId}/train`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ enableAutoTrain: !p?.auto_train }),
        });
        const data = await safeJson(res);
        if (!res.ok || data.error) return showToast(data.error || 'Fejl', true);
        showToast(data.autoTrain ? 'Auto-Train enabled for 23:00 UK reset.' : 'Auto-Train disabled.');
        await loadClubData();
        openPlayerDrawer(selectedPlayerId);
    });

    document.getElementById('drawer-instruction').addEventListener('change', async (e) => {
        if (!selectedPlayerId) return;
        const res = await apiFetch(`/api/players/${selectedPlayerId}/instruction`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ instruction: e.target.value }),
        });
        const data = await safeJson(res);
        if (!res.ok || data.error) return showToast(data.error || 'Fejl', true);
        showToast('Instruction updated.');
        await loadClubData();
    });

    document.getElementById('drawer-btn-train').addEventListener('click', async () => {
        if (!selectedPlayerId) return;
        await trainSinglePlayer(selectedPlayerId);
        openPlayerDrawer(selectedPlayerId);
    });

    document.getElementById('drawer-btn-scout').addEventListener('click', async () => {
        if (!selectedPlayerId) return;
        const res = await apiFetch(`/api/scout/evaluate/${selectedPlayerId}`, { method: 'POST' });
        const data = await safeJson(res);
        if (!res.ok || data.error) return showToast(data.error || 'Fejl', true);
        showToast(`Scout queued: ${data.grade} potential.`);
        await loadClubData();
    });

    document.getElementById('drawer-btn-renew').addEventListener('click', async () => {
        if (!selectedPlayerId) return;
        const res = await apiFetch(`/api/players/${selectedPlayerId}/renew`, { method: 'POST' });
        const data = await safeJson(res);
        if (!res.ok || data.error) return showToast(data.error || 'Fejl', true);
        showToast(`Contract renewed (21d) at ${formatCredits(data.newWage)}/wk.`);
        await loadClubData();
        openPlayerDrawer(selectedPlayerId);
    });

    document.getElementById('drawer-btn-list').addEventListener('click', async () => {
        if (!selectedPlayerId) return;
        const listPrice = Number(document.getElementById('drawer-list-price').value);
        const res = await apiFetch('/api/transfers/list', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ playerId: selectedPlayerId, listPrice }),
        });
        const data = await safeJson(res);
        if (!res.ok || data.error) return showToast(data.error || 'Fejl', true);
        showToast(`Player listed on Transfer Market for ${formatCredits(data.listPrice)}.`);
        closePlayerDrawer();
        setActiveNav('market');
    });

    // Squad Filters & Sorting
    document.querySelectorAll('.squad-filter').forEach((btn) => {
        btn.addEventListener('click', () => {
            squadFilter = btn.dataset.squadFilter;
            document.querySelectorAll('.squad-filter').forEach((b) => {
                const active = b.dataset.squadFilter === squadFilter;
                b.className = active
                    ? 'squad-filter px-2.5 py-1 rounded-lg text-xs font-medium bg-white/10 text-zinc-100 transition cursor-pointer'
                    : 'squad-filter px-2.5 py-1 rounded-lg text-xs font-medium text-zinc-400 hover:text-zinc-100 transition cursor-pointer';
            });
            renderSquadView();
        });
    });

    document.getElementById('squad-search').addEventListener('input', (e) => {
        searchQuery = e.target.value.trim().toLowerCase();
        renderSquadView();
    });

    document.querySelectorAll('.sort-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
            const key = btn.dataset.sort;
            if (sortKey === key) sortDir = sortDir === 'asc' ? 'desc' : 'asc';
            else {
                sortKey = key;
                sortDir = key === 'name' || key === 'position' ? 'asc' : 'desc';
            }
            document.querySelectorAll('.sort-indicator').forEach((el) => (el.textContent = ''));
            const ind = btn.querySelector('.sort-indicator');
            if (ind) ind.textContent = sortDir === 'asc' ? '↑' : '↓';
            renderSquadView();
        });
    });

    function renderSquadView() {
        const squad = Array.isArray(state.seniorSquad) ? state.seniorSquad : [];
        const avgEnergy = squad.length ? Math.round(squad.reduce((s, p) => s + (Number(p.energy) || 0), 0) / squad.length) : 0;
        const distCount = squad.filter((p) => p.distinction && p.distinction !== 'STANDARD').length;
        const expiringCount = squad.filter((p) => (Number(p.contract_days) || 0) < 7).length;

        document.getElementById('stat-squad-size').textContent = String(squad.length);
        document.getElementById('stat-avg-energy').textContent = `${avgEnergy}%`;
        document.getElementById('stat-distinctions').textContent = String(distCount);
        document.getElementById('stat-expiring').textContent = String(expiringCount);

        const filtered = squad
            .filter((p) => {
                if (squadFilter === 'ALL') return true;
                if (['GK', 'DEF', 'MID', 'ATT'].includes(squadFilter)) return p.primary_position === squadFilter;
                if (squadFilter === 'LOW_ENERGY') return p.energy < 40;
                if (squadFilter === 'LOW_MOOD') return p.mood < 50;
                if (squadFilter === 'EXPIRING') return p.contract_days < 7;
                if (squadFilter === 'INJURED') return p.injured_days > 0;
                return true;
            })
            .filter((p) => !searchQuery || `${p.first_name} ${p.last_name}`.toLowerCase().includes(searchQuery))
            .sort((a, b) => {
                let cmp = 0;
                if (sortKey === 'name') cmp = `${a.first_name} ${a.last_name}`.localeCompare(`${b.first_name} ${b.last_name}`);
                else if (sortKey === 'position') cmp = (a.primary_position || '').localeCompare(b.primary_position || '');
                else if (sortKey === 'energy') cmp = (a.energy || 0) - (b.energy || 0);
                else if (sortKey === 'mood') cmp = (a.mood || 0) - (b.mood || 0);
                else if (sortKey === 'contract') cmp = (a.contract_days || 0) - (b.contract_days || 0);
                else cmp = (a.overall_rating || 0) - (b.overall_rating || 0);
                return sortDir === 'asc' ? cmp : -cmp;
            });

        const accent = state.club?.badge_color || '#10b981';
        document.getElementById('squad-table-body').innerHTML = filtered.map((p) => {
            const isCap = p.id === state.club?.captain_id;
            const days = Number(p.contract_days) || 0;
            const contractTone = days <= 2 ? 'text-rose-400 font-semibold' : (days < 7 ? 'text-amber-300 font-medium' : 'text-zinc-400');
            const statusText = p.injured_days > 0
                ? `<span class="text-rose-400 font-medium">Injured (${p.injured_days}d)</span>`
                : `<span class="${p.mood < 50 ? 'text-amber-400' : 'text-zinc-400'}">Mood ${p.mood}%</span>`;

            return `<tr data-player-id="${p.id}" class="squad-row hover:bg-white/[0.035] transition cursor-pointer">
                <td class="py-3 px-4">
                    <div class="flex items-center gap-3">
                        <div class="w-8 h-8 rounded-full flex items-center justify-center text-[11px] font-semibold text-zinc-950 shrink-0" style="background:${accent}">${getInitials(p)}</div>
                        <div class="min-w-0">
                            <div class="flex items-center gap-1.5 flex-wrap">
                                <span class="font-medium text-zinc-100">${p.first_name} ${p.last_name}</span>
                                ${isCap ? '<span class="text-[10px] font-semibold text-emerald-400">C</span>' : ''}
                                ${renderDistinctionBadge(p.distinction)}
                            </div>
                            <span class="text-[11px] text-zinc-500">${p.age}y</span>
                        </div>
                    </div>
                </td>
                <td class="py-3 px-4">
                    <span class="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-medium bg-white/[0.05] text-zinc-200 border border-white/10">
                        ${p.primary_position}${p.secondary_position ? ` · ${p.secondary_position}` : ''}
                    </span>
                </td>
                <td class="py-3 px-4 font-semibold text-zinc-100 tabular-nums">${p.overall_rating}</td>
                <td class="py-3 px-4">${renderEnergyBar(p.energy)}</td>
                <td class="py-3 px-4 tabular-nums">${statusText}</td>
                <td class="py-3 px-4 tabular-nums ${contractTone}">${days}d</td>
            </tr>`;
        }).join('');

        document.querySelectorAll('.squad-row').forEach((row) => {
            row.addEventListener('click', () => openPlayerDrawer(row.dataset.playerId));
        });

        document.getElementById('squad-youth-heading').textContent = state.club?.youth_squad_name || 'Youth Academy';
        document.getElementById('squad-youth-quota').textContent = `Weekly intake quota: ${state.club?.youth_pulls_this_week || 0} / 5`;

        const youth = Array.isArray(state.youthSquad) ? state.youthSquad : [];
        document.getElementById('squad-youth-list').innerHTML = youth.map((y) => `
            <div data-player-id="${y.id}" class="youth-card rounded-xl bg-zinc-900/60 hover:bg-zinc-900 border border-white/10 p-3 flex items-center justify-between gap-2 transition cursor-pointer">
                <div class="min-w-0">
                    <p class="text-xs font-medium text-zinc-100 truncate">${y.first_name} ${y.last_name}</p>
                    <p class="text-[11px] text-zinc-500">${y.primary_position} · ${y.age}y · OVR ${y.overall_rating}</p>
                </div>
                <button data-promote-id="${y.id}" type="button" class="promote-btn px-2.5 py-1 rounded-lg bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-300 border border-emerald-500/25 text-[11px] font-medium shrink-0 cursor-pointer">Promote</button>
            </div>
        `).join('');

        document.querySelectorAll('.youth-card').forEach((card) => {
            card.addEventListener('click', (e) => {
                if (e.target.closest('.promote-btn')) return;
                openPlayerDrawer(card.dataset.playerId);
            });
        });

        document.querySelectorAll('.promote-btn').forEach((btn) => {
            btn.addEventListener('click', async (e) => {
                e.stopPropagation();
                await apiFetch(`/api/players/${btn.dataset.promoteId}/promote`, { method: 'POST' });
                showToast('Promoted to senior squad.');
                loadClubData();
            });
        });
    }

    function renderTacticsPitch() {
        const formation = state.club?.formation || '4-4-2';
        const rowsMap = {
            '4-4-2': [
                { role: 'ATT', count: 2 },
                { role: 'MID', count: 4 },
                { role: 'DEF', count: 4 },
                { role: 'GK', count: 1 },
            ],
            '4-3-3': [
                { role: 'ATT', count: 3 },
                { role: 'MID', count: 3 },
                { role: 'DEF', count: 4 },
                { role: 'GK', count: 1 },
            ],
            '3-5-2': [
                { role: 'ATT', count: 2 },
                { role: 'MID', count: 5 },
                { role: 'DEF', count: 3 },
                { role: 'GK', count: 1 },
            ],
        };

        const senior = Array.isArray(state.seniorSquad) ? state.seniorSquad : [];
        const lineup = senior.slice(0, 11);
        const reserves = senior.slice(11);

        let cursor = lineup.length;
        const rowsHtml = (rowsMap[formation] || rowsMap['4-4-2']).map((r) => {
            const startIdx = cursor - r.count;
            cursor = startIdx;
            const playersInRow = lineup.slice(Math.max(0, startIdx), startIdx + r.count);
            return `<div class="flex justify-center gap-2">
                ${playersInRow.map((p) => {
                    const fitColor = p.primary_position === r.role
                        ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200'
                        : (p.secondary_position === r.role
                            ? 'border-amber-500/50 bg-amber-500/15 text-amber-200'
                            : 'border-rose-500/50 bg-rose-500/15 text-rose-200');
                    const selectedRing = swapCandidateId === p.id ? 'ring-2 ring-white' : '';
                    return `<button data-swap-id="${p.id}" type="button" class="swap-player flex-1 max-w-[110px] rounded-lg border ${fitColor} ${selectedRing} px-2 py-1.5 text-center transition cursor-pointer">
                        <span class="block text-[10px] font-semibold uppercase">${r.role} · OVR ${p.overall_rating}</span>
                        <span class="block text-[11px] font-medium truncate">${p.last_name}</span>
                    </button>`;
                }).join('')}
            </div>`;
        }).join('');

        document.getElementById('tactics-pitch').innerHTML = rowsHtml;

        document.getElementById('tactics-reserves').innerHTML = reserves.map((p) => {
            const selectedRing = swapCandidateId === p.id ? 'ring-2 ring-emerald-400' : '';
            return `<button data-swap-id="${p.id}" type="button" class="swap-player w-full flex items-center justify-between rounded-lg bg-zinc-950/60 hover:bg-zinc-900 border border-white/10 ${selectedRing} px-2.5 py-1.5 text-left transition cursor-pointer">
                <span class="text-zinc-200 font-medium">${p.first_name} ${p.last_name}</span>
                <span class="text-zinc-500 tabular-nums">${p.primary_position} · OVR ${p.overall_rating} · ${p.energy}%</span>
            </button>`;
        }).join('');

        document.querySelectorAll('.swap-player').forEach((btn) => {
            btn.addEventListener('click', async () => {
                const clickedId = Number(btn.dataset.swapId);
                if (!swapCandidateId) {
                    swapCandidateId = clickedId;
                    renderTacticsPitch();
                    return;
                }
                if (swapCandidateId === clickedId) {
                    swapCandidateId = null;
                    renderTacticsPitch();
                    return;
                }
                const firstId = swapCandidateId;
                swapCandidateId = null;
                await apiFetch('/api/club/lineup/swap', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ playerAId: firstId, playerBId: clickedId }),
                });
                showToast('Lineup positions swapped.');
                loadClubData();
            });
        });
    }

    function renderAllViews() {
        const c = state.club;
        if (!c) return;

        setSavedClubId(c.id);
        ukSecondsRemaining = state.ukTime?.secondsUntilReset || 0;

        document.getElementById('sidebar-user-label').textContent = state.auth?.isAuthenticated
            ? `Manager: ${state.auth.username}`
            : 'Gæst (åben konto)';
        document.getElementById('btn-open-auth').textContent = state.auth?.isAuthenticated
            ? `${state.auth.username} • + Klub`
            : 'Opret bruger / Log ind';

        const clubSelect = document.getElementById('sidebar-club-select');
        const clubsList = Array.isArray(state.auth?.availableClubs) && state.auth.availableClubs.length ? state.auth.availableClubs : [c];
        clubSelect.innerHTML = clubsList.map((cl) =>
            `<option value="${cl.id}" ${cl.id === c.id ? 'selected' : ''}>${cl.name}</option>`
        ).join('');

        document.getElementById('sidebar-club-name').textContent = c.name;
        document.getElementById('sidebar-club-sub').textContent = `${c.country} • Division ${c.league_division}, række ${c.pool + 1}`;
        document.getElementById('sidebar-badge').textContent = c.name.slice(0, 2).toUpperCase();
        document.getElementById('sidebar-badge').style.borderColor = `${c.badge_color}66`;
        document.getElementById('sidebar-badge').style.color = c.badge_color;

        const availCredits = Math.max(0, (c.credits || 0) - (c.locked_credits || 0));
        document.getElementById('sidebar-credits').textContent = formatCredits(availCredits);
        document.getElementById('sidebar-tickets').textContent = String(c.tickets ?? 0);
        document.getElementById('header-locked').textContent = `Locked: ${formatCredits(c.locked_credits)}`;
        document.getElementById('sidebar-tier').value = c.user_tier || 'free';
        document.getElementById('settings-tier').value = c.user_tier || 'free';
        document.getElementById('settings-badge-color').value = c.badge_color || '#10b981';
        document.getElementById('settings-youth-name').value = c.youth_squad_name || 'Youth Academy';

        document.getElementById('dash-credits').textContent = formatCredits(availCredits);
        document.getElementById('dash-vifa').textContent = (c.vifa_points || 0).toLocaleString();
        document.getElementById('dash-supporters').textContent = (c.supporter_count || 0).toLocaleString();
        document.getElementById('dash-points').textContent = String(c.league_points || 0);

        const feedList = Array.isArray(state.actionFeed) ? state.actionFeed : [];
        document.getElementById('dash-action-feed').innerHTML = feedList.map((item) => {
            const tone = item.level === 'critical'
                ? 'border-rose-500/30 bg-rose-500/10 text-rose-200'
                : (item.level === 'warning'
                    ? 'border-amber-500/30 bg-amber-500/10 text-amber-200'
                    : 'border-emerald-500/25 bg-emerald-500/10 text-emerald-200');
            const dot = item.level === 'critical' ? 'bg-rose-400' : (item.level === 'warning' ? 'bg-amber-400' : 'bg-emerald-400');
            return `<div class="flex items-center gap-3 rounded-xl border ${tone} px-3.5 py-2.5">
                <span class="w-2 h-2 rounded-full ${dot} shrink-0"></span>
                <span>${item.text}</span>
            </div>`;
        }).join('');

        const nm = state.nextMatch;
        document.getElementById('dash-next-match').innerHTML = nm
            ? `<div class="rounded-xl bg-zinc-900/60 border border-white/10 p-3.5 space-y-2">
                <div class="flex justify-between"><span class="text-zinc-500">Opponent</span><span class="font-semibold text-zinc-100">${nm.opponentName}</span></div>
                <div class="flex justify-between"><span class="text-zinc-500">League Position</span><span class="text-zinc-200 tabular-nums">#${nm.opponentRank}</span></div>
                <div class="flex justify-between"><span class="text-zinc-500">Prestigepoint</span><span class="text-zinc-200 tabular-nums">${nm.opponentVifa}</span></div>
                <div class="flex justify-between"><span class="text-zinc-500">Predicted Difficulty</span><span class="font-semibold text-emerald-400">${nm.difficulty}</span></div>
            </div>`
            : '<p class="text-zinc-500">No upcoming fixture.</p>';

        const leagueTitle = document.getElementById('dash-league-title');
        if (leagueTitle) leagueTitle.textContent = `${state.leagueName || 'Liga'} – tabel`;
        const leagueRows = Array.isArray(state.league) ? state.league : [];
        document.getElementById('dash-league-body').innerHTML = leagueRows.map((row) => `
            <tr class="${row.id === c.id ? 'bg-emerald-500/[0.06]' : ''}">
                <td class="py-2.5 pr-3 font-medium text-zinc-100">${row.name}</td>
                <td class="py-2.5 px-2 text-zinc-400 tabular-nums">${row.vifa_points}</td>
                <td class="py-2.5 px-2 text-zinc-400 tabular-nums">${row.goals_for}</td>
                <td class="py-2.5 px-2 text-zinc-400 tabular-nums">${row.goals_against}</td>
                <td class="py-2.5 px-2 text-zinc-400 tabular-nums">${row.goals_for - row.goals_against}</td>
                <td class="py-2.5 pl-2 text-right font-semibold text-emerald-400 tabular-nums">${row.league_points}</td>
            </tr>
        `).join('');

        const seniorList = Array.isArray(state.seniorSquad) ? state.seniorSquad : [];
        document.getElementById('training-grid').innerHTML = seniorList.map((p) => {
            const done = Boolean(p.trained_today);
            return `<div class="rounded-xl glass-panel border border-white/10 p-4 flex items-center justify-between gap-3">
                <div class="min-w-0">
                    <p class="text-xs font-semibold text-zinc-100 truncate">${p.first_name} ${p.last_name}</p>
                    <p class="text-[11px] text-zinc-500">${p.primary_position} · OVR ${p.overall_rating} · Energy ${p.energy}%</p>
                </div>
                <button data-train-id="${p.id}" ${done ? 'disabled' : ''} type="button" class="train-action px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
                    done ? 'bg-white/5 text-zinc-500 cursor-not-allowed' : 'bg-emerald-500 hover:bg-emerald-400 text-zinc-950 cursor-pointer'
                }">${done ? 'Done' : 'Train'}</button>
            </div>`;
        }).join('');

        document.querySelectorAll('.train-action:not([disabled])').forEach((btn) => {
            btn.addEventListener('click', () => trainSinglePlayer(btn.dataset.trainId));
        });

        document.getElementById('tactics-formation').value = c.formation || '4-4-2';
        document.getElementById('tactics-mentality').value = c.mentality || 'BALANCED';
        document.getElementById('tactics-tempo').value = c.tempo || 'NORMAL';
        document.getElementById('tactics-captain').innerHTML = seniorList.map((p) =>
            `<option value="${p.id}" ${p.id === c.captain_id ? 'selected' : ''}>${p.first_name} ${p.last_name} (LDR ${p.leadership})</option>`
        ).join('');
        renderTacticsPitch();

        const wages = seniorList.reduce((s, p) => s + (Number(p.wage) || 0), 0);
        document.getElementById('fin-balance').textContent = formatCredits(c.credits);
        document.getElementById('fin-locked').textContent = formatCredits(c.locked_credits);
        document.getElementById('fin-wages').textContent = formatCredits(wages);
        document.getElementById('fin-ticket-input').value = c.ticket_price || 5;
        document.getElementById('fin-sellout-hint').textContent = c.last_sold_out
            ? 'Last home match sold out! Consider raising your ticket price by +1 C.'
            : `Current ticket price: ${c.ticket_price} C.`;

        document.getElementById('fin-sponsor-card').innerHTML = state.sponsor
            ? `<h3 class="text-sm font-semibold text-zinc-100">${state.sponsor.sponsor_name}</h3>
               <p>Base matchday payout: <span class="text-emerald-400 font-medium tabular-nums">${formatCredits(state.sponsor.base_weekly_income)}</span></p>
               <p>Streak bonus: <span class="text-zinc-200 font-medium tabular-nums">${formatCredits(state.sponsor.bonus_amount)}</span> every ${state.sponsor.bonus_target_wins} wins</p>`
            : '<p class="text-zinc-500">No active sponsor.</p>';

        document.getElementById('stadium-overview').innerHTML = `
            <div class="rounded-lg bg-zinc-900/60 border border-white/10 p-3">
                <span class="text-zinc-500 block">Stadium</span>
                <span class="text-zinc-100 font-semibold">${c.stadium_name} (Tier ${c.stadium_tier}/6)</span>
            </div>
            <div class="rounded-lg bg-zinc-900/60 border border-white/10 p-3">
                <span class="text-zinc-500 block">Capacity &amp; Condition</span>
                <span class="${c.stadium_condition <= 80 ? 'text-amber-400' : 'text-zinc-100'} font-semibold tabular-nums">${(c.stadium_capacity || 0).toLocaleString()} • ${c.stadium_condition}%</span>
            </div>
            <div class="rounded-lg bg-zinc-900/60 border border-white/10 p-3">
                <span class="text-zinc-500 block">Training &amp; Pitch</span>
                <span class="text-zinc-100 font-semibold tabular-nums">Lvl ${c.training_level} / Lvl ${c.pitch_level}</span>
            </div>
            <div class="rounded-lg bg-zinc-900/60 border border-white/10 p-3">
                <span class="text-zinc-500 block">Physio Lab</span>
                <span class="text-zinc-100 font-semibold tabular-nums">Lvl ${c.physio_level}/6</span>
            </div>
        `;

        const staffList = Array.isArray(state.staff) ? state.staff : [];
        document.getElementById('staff-cards').innerHTML = staffList.map((s) => `
            <div class="rounded-xl bg-zinc-900/60 border border-white/10 p-3.5">
                <p class="font-semibold text-zinc-100">${s.name} <span class="text-emerald-400 font-normal">• ${s.role}</span></p>
                <p class="text-zinc-400 mt-1 tabular-nums">${
                    s.role === 'TRAINER'
                        ? `Youth ${s.youth_rating}/20 · Outfield ${s.outfield_rating}/20 · Keeper ${s.keeper_rating}/20`
                        : `Potential ${s.potential_assessment || 14}/20 · Ability ${s.ability_assessment || 13}/20 · Motivation ${s.motivation}/20`
                }</p>
            </div>
        `).join('');

        const reports = Array.isArray(state.scoutReports) ? state.scoutReports : [];
        document.getElementById('scout-cards').innerHTML = reports.length
            ? reports.map((r) => `
                <div class="rounded-xl bg-zinc-900/60 border border-white/10 p-3.5">
                    <div class="flex justify-between font-medium text-zinc-100">
                        <span>${r.criteria || `${r.first_name} ${r.last_name}`}</span>
                        <span class="text-emerald-400">${r.grade}</span>
                    </div>
                    <p class="text-zinc-400 mt-1">${r.summary}</p>
                </div>
            `).join('')
            : '<p class="text-zinc-500">No scouting reports queued yet.</p>';
    }

    function getSelectedIntensity() {
        const val = Number(document.getElementById('train-intensity-slider')?.value || 2);
        return val === 1 ? 'LIGHT' : (val === 3 ? 'INTENSE' : 'NORMAL');
    }

    document.getElementById('train-intensity-slider').addEventListener('input', (e) => {
        const v = Number(e.target.value);
        const label = document.getElementById('train-intensity-label');
        const tip = document.getElementById('train-intensity-tooltip');
        if (v === 1) {
            label.textContent = 'Light';
            tip.textContent = 'Light intensity yields 80% base XP, drains only -6% Energy, and boosts Mood +2.';
        } else if (v === 3) {
            label.textContent = 'High';
            tip.textContent = 'High intensity will yield +20% XP but drain -15% Energy and increase injury risk.';
        } else {
            label.textContent = 'Normal';
            tip.textContent = 'Normal intensity yields 100% base XP with -10% Energy drain.';
        }
    });

    async function trainSinglePlayer(playerId) {
        const focus = document.getElementById('train-focus')?.value || 'BALANCED';
        const intensity = getSelectedIntensity();
        const res = await apiFetch(`/api/players/${playerId}/train`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ focus, intensity }),
        });
        const data = await safeJson(res);
        if (!res.ok || data.error) return showToast(data.error || 'Fejl', true);
        showToast(data.leveledUp?.length ? `Trained: +1 ${data.leveledUp.join(', ')}` : 'Training XP distributed to buckets.');
        await loadClubData();
    }

    document.getElementById('btn-start-group-training').addEventListener('click', async () => {
        const group = document.getElementById('train-group').value;
        const focus = document.getElementById('train-focus').value;
        const intensity = getSelectedIntensity();
        const res = await apiFetch('/api/training/group', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ group, focus, intensity }),
        });
        const data = await safeJson(res);
        if (!res.ok || data.error) return showToast(data.error || 'Fejl', true);
        showToast(`Trained ${data.trainedCount} players (${data.levelUps} stat increases).`);
        loadClubData();
    });

    async function updateTier(newTier) {
        const res = await apiFetch('/api/user/tier', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ tier: newTier }),
        });
        const data = await safeJson(res);
        if (!res.ok || data.error) { showToast(data.error || 'Fejl', true); return loadClubData(); }
        showToast(`Subscription tier set to ${newTier.toUpperCase()}.`);
        loadClubData();
    }
    document.getElementById('sidebar-tier').addEventListener('change', (e) => updateTier(e.target.value));
    document.getElementById('settings-tier').addEventListener('change', (e) => updateTier(e.target.value));

    document.getElementById('btn-settings-save').addEventListener('click', async () => {
        const res = await apiFetch('/api/club/customize', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                badgeColor: document.getElementById('settings-badge-color').value,
                youthSquadName: document.getElementById('settings-youth-name').value,
            }),
        });
        const data = await safeJson(res);
        if (!res.ok || data.error) return showToast(data.error || 'Fejl', true);
        showToast('Preferences saved.');
        loadClubData();
    });

    document.getElementById('btn-force-uk-reset').addEventListener('click', async () => {
        const res = await apiFetch('/api/system/reset-uk', { method: 'POST' });
        const data = await safeJson(res);
        if (!res.ok || data.error) return showToast(data.error || 'Fejl', true);
        showToast('23:00 UK daily reset executed: training & auctions updated.');
        loadClubData();
    });

    ['tactics-formation', 'tactics-mentality', 'tactics-tempo', 'tactics-captain'].forEach((id) => {
        document.getElementById(id).addEventListener('change', async () => {
            await apiFetch('/api/club/tactics', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    formation: document.getElementById('tactics-formation').value,
                    mentality: document.getElementById('tactics-mentality').value,
                    tempo: document.getElementById('tactics-tempo').value,
                    captainId: Number(document.getElementById('tactics-captain').value),
                }),
            });
            showToast('Tactics updated.');
            loadClubData();
        });
    });

    document.querySelectorAll('.infra-action').forEach((btn) => {
        btn.addEventListener('click', async () => {
            const res = await apiFetch('/api/infrastructure/upgrade', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ type: btn.dataset.infra }),
            });
            const data = await safeJson(res);
            if (!res.ok || data.error) return showToast(data.error || 'Fejl', true);
            showToast('Infrastructure upgraded.');
            loadClubData();
        });
    });

    document.getElementById('btn-fin-ticket-save').addEventListener('click', async () => {
        const ticketPrice = Number(document.getElementById('fin-ticket-input').value);
        await apiFetch('/api/stadium/ticket-price', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ticketPrice }),
        });
        showToast(`Ticket price updated to ${ticketPrice} C.`);
        loadClubData();
    });

    async function generateYouthBatch(count) {
        const res = await apiFetch('/api/academy/generate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ count }),
        });
        const data = await safeJson(res);
        if (!res.ok || data.error) return showToast(data.error || 'Fejl', true);
        showToast(`Signed ${data.created.length} youth prospect(s).`);
        loadClubData();
    }
    document.getElementById('btn-gen-1-youth').addEventListener('click', () => generateYouthBatch(1));
    document.getElementById('btn-gen-5-youth').addEventListener('click', () => generateYouthBatch(5));

    document.getElementById('btn-dispatch-scout').addEventListener('click', async () => {
        const res = await apiFetch('/api/scout/search', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                position: document.getElementById('scout-pos').value,
                ageRange: document.getElementById('scout-age').value,
                minPotential: document.getElementById('scout-pot').value,
            }),
        });
        const data = await safeJson(res);
        if (!res.ok || data.error) return showToast(data.error || 'Fejl', true);
        showToast('Scout dispatched (3-minute report queued).');
        loadClubData();
    });

    function appendFeedEvent(ev) {
        const feed = document.getElementById('playback-feed');
        const row = document.createElement('p');
        row.className = ev.type === 'GOAL'
            ? 'text-emerald-400 font-semibold'
            : (ev.type === 'FATIGUE_ALERT' ? 'text-amber-300 font-medium' : (ev.isHighlight ? 'text-zinc-100' : 'text-zinc-400'));
        row.textContent = ev.text;
        feed.appendChild(row);
        feed.scrollTop = feed.scrollHeight;

        document.getElementById('live-minute-pill').textContent = `${ev.minute || 0}'`;
        if (ev.ball) {
            const ball = document.getElementById('live-ball');
            ball.setAttribute('cx', String(ev.ball.x));
            ball.setAttribute('cy', String(Math.round((ev.ball.y / 100) * 60) + 2));
        }
    }

    function runPlayback(events, startAt = 0) {
        clearInterval(playbackTimer);
        if (startAt === 0) {
            queuedEvents = events || [];
            document.getElementById('playback-feed').innerHTML = '';
        }
        eventIndex = startAt;
        isPaused = false;
        document.getElementById('pb-toggle').textContent = 'Pause';

        playbackTimer = setInterval(() => {
            if (isPaused) return;
            if (eventIndex >= queuedEvents.length) {
                clearInterval(playbackTimer);
                return;
            }
            appendFeedEvent(queuedEvents[eventIndex++]);
        }, speedMs);
    }

    document.getElementById('pb-toggle').addEventListener('click', (e) => {
        if (!queuedEvents.length) return;
        isPaused = !isPaused;
        e.target.textContent = isPaused ? 'Resume' : 'Pause';
    });

    document.getElementById('pb-speed').addEventListener('click', (e) => {
        speedMs = speedMs === 180 ? 60 : 180;
        e.target.textContent = speedMs === 60 ? '2x Speed' : '1x Speed';
        if (queuedEvents.length && eventIndex < queuedEvents.length) runPlayback(queuedEvents, eventIndex);
    });

    document.getElementById('pb-highlight').addEventListener('click', () => {
        while (eventIndex < queuedEvents.length) {
            const ev = queuedEvents[eventIndex++];
            appendFeedEvent(ev);
            if (ev.isHighlight) break;
        }
    });

    document.getElementById('btn-live-sub').addEventListener('click', () => {
        if (liveSubsUsed >= 5) return showToast('Maximum 5 substitutions used.', true);
        const sel = document.getElementById('live-sub-select');
        const subName = sel.options[sel.selectedIndex]?.text;
        if (!subName) return;
        liveSubsUsed++;
        document.getElementById('live-subs-counter').textContent = `Subs: ${liveSubsUsed} / 5`;
        appendFeedEvent({
            minute: queuedEvents[Math.max(0, eventIndex - 1)]?.minute || 60,
            type: 'SUB',
            isHighlight: true,
            text: `🔄 Substitution (${liveSubsUsed}/5): ${subName} enters the pitch!`,
        });
        sel.remove(sel.selectedIndex);
    });

    document.getElementById('btn-topbar-match').addEventListener('click', async () => {
        setActiveNav('tactics');
        const res = await apiFetch('/api/matches/latest');
        const match = await safeJson(res);
        if (!res.ok || match.error) return showToast(match.error || 'Ingen kamp fundet', true);

        document.getElementById('playback-score').textContent = `${match.homeClub} ${match.homeScore} – ${match.awayScore} ${match.awayClub}`;
        const summary = document.getElementById('playback-summary');
        summary.classList.remove('hidden');
        summary.innerHTML = `
            <div><span class="text-zinc-500 block">Bane</span><span class="font-semibold text-emerald-400">${match.isHome ? 'Hjemme' : 'Ude'}</span></div>
            <div><span class="text-zinc-500 block">Attendance</span><span class="font-semibold text-zinc-100">${match.financials.attendance.toLocaleString()}</span></div>
            <div><span class="text-zinc-500 block">Net Credits</span><span class="font-semibold ${match.financials.netCredits >= 0 ? 'text-emerald-400' : 'text-rose-400'}">${formatCredits(match.financials.netCredits)}</span></div>
        `;

        runPlayback(match.events, 0);
        loadClubData();
    });

    document.querySelectorAll('.market-tab').forEach((btn) => {
        btn.addEventListener('click', () => {
            marketTab = btn.dataset.marketTab;
            document.querySelectorAll('.market-tab').forEach((b) => {
                const active = b.dataset.marketTab === marketTab;
                b.className = active
                    ? 'market-tab px-3 py-1 rounded-lg text-xs font-medium bg-white/10 text-zinc-100 cursor-pointer'
                    : 'market-tab px-3 py-1 rounded-lg text-xs font-medium text-zinc-400 hover:text-zinc-100 cursor-pointer';
            });
            loadMarket();
        });
    });

    async function loadMarket() {
        const res = await apiFetch('/api/transfers');
        const data = await safeJson(res);
        if (!res.ok || data.error) return;

        const badge = document.getElementById('market-badge');
        badge.textContent = data.isMarketClosed ? 'Locked (23:00–07:00 UK)' : 'Open';
        badge.className = `px-2.5 py-1 rounded-full text-xs font-medium border ${
            data.isMarketClosed
                ? 'bg-rose-500/10 text-rose-300 border-rose-500/25'
                : 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
        }`;

        const items = (data.listings || []).filter((item) =>
            marketTab === 'ALL' ? true : item.highest_bidder_club_id === data.activeClubId
        );

        const grid = document.getElementById('market-grid');
        grid.innerHTML = items.length ? items.map((item) => {
            const nextBid = item.auction_started ? item.current_bid + 25000 : item.list_price;
            let timerHtml = '<span class="text-zinc-500">Listed (15m on bid)</span>';
            if (item.auction_started && item.expires_at) {
                const secsLeft = Math.max(0, Math.floor((Date.parse(item.expires_at + 'Z') - Date.now()) / 1000));
                const urgent = secsLeft < 300;
                timerHtml = `<span class="font-mono ${urgent ? 'text-rose-400 font-semibold' : 'text-emerald-400'}">${formatCountdown(secsLeft)} left</span>`;
            }

            return `<div class="rounded-xl glass-panel border border-white/10 p-4 space-y-3">
                <div class="flex items-start justify-between gap-2">
                    <div>
                        <h3 class="text-xs font-semibold text-zinc-100">${item.first_name} ${item.last_name} <span class="text-zinc-500 font-normal">· ${item.primary_position}, ${item.age}y</span></h3>
                        <p class="text-[11px] text-zinc-500">${item.seller_name} · OVR ${item.overall_rating}</p>
                    </div>
                    ${renderDistinctionBadge(item.distinction)}
                </div>
                <div class="grid grid-cols-4 gap-2 rounded-lg bg-zinc-950/70 border border-white/10 p-2 text-center text-[11px] tabular-nums">
                    <div><span class="text-zinc-500 block">PAS</span>${item.passing}</div>
                    <div><span class="text-zinc-500 block">SHO</span>${item.shooting}</div>
                    <div><span class="text-zinc-500 block">TAC</span>${item.tackling}</div>
                    <div><span class="text-zinc-500 block">SPD</span>${item.speed}</div>
                </div>
                <div class="flex items-center justify-between text-xs tabular-nums">
                    ${timerHtml}
                    <span class="font-semibold text-emerald-400">${formatCredits(item.current_bid)}</span>
                </div>
                <button data-bid-id="${item.id}" data-bid-amount="${nextBid}" type="button" class="market-bid-btn w-full py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-semibold text-xs transition cursor-pointer">
                    ${item.auction_started ? `Place Bid (${formatCredits(nextBid)})` : `Start 15m Auction (${formatCredits(nextBid)})`}
                </button>
            </div>`;
        }).join('') : '<p class="text-xs text-zinc-500">No auctions in this view.</p>';

        document.querySelectorAll('.market-bid-btn').forEach((btn) => {
            btn.addEventListener('click', async () => {
                const res = await apiFetch(`/api/transfers/${btn.dataset.bidId}/bid`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ bidAmount: Number(btn.dataset.bidAmount) }),
                });
                const result = await safeJson(res);
                if (!res.ok || result.error) return showToast(result.error || 'Fejl', true);
                showToast(result.antiSnipe ? 'Bid placed! Anti-snipe extended auction +1 min.' : `Bid active at ${formatCredits(result.newBid)}.`);
                loadMarket();
                loadClubData();
            });
        });
    }

    async function loadClubData() {
        try {
            const savedId = getSavedClubId();
            const url = savedId ? `/api/club?clubId=${encodeURIComponent(savedId)}` : '/api/club';
            const res = await apiFetch(url);
            if (res.status === 401) {
                setToken('');
                setSavedClubId('');
                openAuthModal('register');
                return;
            }
            const data = await safeJson(res);
            if (!res.ok || data.error) {
                if (!hasShownWelcomePrompt) {
                    hasShownWelcomePrompt = true;
                    openAuthModal('register');
                }
                return;
            }
            state = data;
            renderSquadView();
            renderAllViews();
            if (activeNav === 'market') loadMarket();

            if (!state.auth?.isAuthenticated && !hasShownWelcomePrompt) {
                hasShownWelcomePrompt = true;
                openAuthModal('register');
            }
        } catch (err) {
            showToast(`Failed to load club: ${err.message}`, true);
        }
    }

    ensureCountrySelectors();

    // Landevælger: de spilbare lande hentes fra serveren, og værdien er landekoden
    fetch('/api/auth/countries')
        .then((r) => (r.ok ? r.json() : null))
        .then((list) => {
            if (Array.isArray(list) && list.length) {
                ensureCountrySelectors(list);
            }
        })
        .catch(() => {
            ensureCountrySelectors(FALLBACK_COUNTRIES);
        });

    // Kampene spilles automatisk, så de manuelle kontroller til en afsluttet kamp skjules
    ['btn-live-sub', 'live-sub-select', 'live-subs-counter'].forEach((id) => document.getElementById(id).classList.add('hidden'));
    document.getElementById('btn-topbar-match').textContent = 'Se seneste kamp';

    setActiveNav('dashboard');
    loadClubData();
})();
