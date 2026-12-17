(function () {
    const $ = id => document.getElementById(id);
    const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
    const MENU = {
        Klubhus: [['dashboard', 'Overblik'], ['finances', 'Økonomi'], ['staff', 'Personale'], ['settings', 'Indstillinger']],
        Hold: [['overview', 'Holdoversigt'], ['squad', 'Spillere'], ['tactics', 'Taktik'], ['fixtures', 'Kommende kampe'], ['results', 'Resultater'], ['u23', 'U23-hold'], ['stadium', 'Stadion']],
        'Træning': [['training', 'Træning']],
        Marked: [['auction', 'Auktioner'], ['free', 'Fri transfer'], ['mine', 'Mine bud']]
    };
    const MARKET = ['auction', 'free', 'mine'];
    const card = 'rounded-xl glass-panel border border-white/10 p-4 ';
    const input = 'rounded-lg bg-zinc-900 border border-white/10 px-2 py-1.5 text-zinc-100 ';
    const button = 'rounded-lg bg-emerald-500 text-zinc-950 font-semibold px-3 py-1.5 cursor-pointer';
    let current = 'dashboard';

    async function api(url, options = {}) {
        const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('pm_token') || ''}` };
        const club = localStorage.getItem('pm_club_id');
        if (club) headers['x-club-id'] = club;
        const data = await (await fetch(url, { ...options, headers })).json();
        // app.js shows the login box, so stay quiet when not logged in
        if (data.error && localStorage.getItem('pm_token')) alert(data.error);
        return data;
    }

    const main = document.querySelector('main');
    ['overview', 'fixtures', 'results', 'u23'].forEach(v => {
        main.insertAdjacentHTML('beforeend', `<section id="view-${v}" class="view-panel hidden space-y-3 text-xs"></section>`);
    });

    const old = {};
    document.querySelectorAll('.nav-item').forEach(b => { old[b.dataset.nav] = b; b.style.display = 'none'; });
    document.querySelector('#sidebar nav').insertAdjacentHTML('beforeend', '<div id="submenu" class="space-y-1"></div>');
    document.querySelector('header').insertAdjacentHTML('afterend', '<div id="topmenu" class="flex gap-1 overflow-x-auto px-4 lg:px-8 py-2 border-b border-white/10 text-sm"></div>');

    function draw() {
        const section = Object.keys(MENU).find(k => MENU[k].some(i => i[0] === current));
        const item = (v, label, active) => `<button type="button" data-view="${v}" class="rounded-lg px-3 py-1.5 cursor-pointer text-left whitespace-nowrap ${active ? 'bg-emerald-500/15 text-emerald-300' : 'text-zinc-400 hover:text-zinc-100'}">${label}</button>`;
        $('topmenu').innerHTML = Object.entries(MENU).map(([k, v]) => item(v[0][0], k, k === section)).join('');
        $('submenu').innerHTML = MENU[section].map(([v, l]) => `<div>${item(v, l, v === current)}</div>`).join('');
        $('page-title').textContent = MENU[section].find(i => i[0] === current)[1];
        $('page-subtitle').textContent = section;
    }

    function show(view) {
        current = view;
        const panel = MARKET.includes(view) ? 'market' : view;
        if (old[panel]) old[panel].click();
        else document.querySelectorAll('.view-panel').forEach(p => p.classList.toggle('hidden', p.id !== `view-${panel}`));
        draw();
        if (MARKET.includes(view)) search();
        else if (!old[view]) loadOverview();
    }

    async function loadOverview() {
        const d = await api('/api/overview');
        if (d.error) return;
        $('view-overview').innerHTML = d.checks.map(c => `<button type="button" data-view="${c.view}" class="${card}block w-full text-left cursor-pointer">${c.ok ? '✅' : '⬜'} ${esc(c.text)}</button>`).join('')
            + (d.upcoming[0] ? `<div class="${card}"><b>Næste kamp:</b> ${esc(d.upcoming[0].home)} – ${esc(d.upcoming[0].away)}</div>` : '');
        const list = (rows, score) => rows.map(f => `<div class="${card}flex justify-between gap-3"><span class="text-zinc-500">S${f.season} · R${f.round} · ${f.isHome ? 'Hjemme' : 'Ude'}</span><span>${esc(f.home)} <b>${score(f)}</b> ${esc(f.away)}</span></div>`).join('');
        $('view-fixtures').innerHTML = '<p class="text-zinc-500">Kampene spilles kl. 23 britisk tid.</p>' + list(d.upcoming, () => '–');
        $('view-u23').innerHTML = d.u23
            ? `<p class="text-zinc-500">Division ${d.u23.division}, række ${d.u23.pool}. Kun spillere på 23 år eller derunder må spille.</p>`
                + d.u23.table.map((r, i) => `<div class="${card}flex justify-between gap-3 ${r.mine ? 'border-emerald-500/40' : ''}"><span>${i + 1}. ${esc(r.name)}</span><span class="text-zinc-400">${r.played} k · ${r.gd >= 0 ? '+' : ''}${r.gd} · <b class="text-zinc-100">${r.points} p</b></span></div>`).join('')
            : `<div class="${card}space-y-2"><p>Dit U23-hold er ikke tilmeldt. Tilmeld det for at få en plads i U23-ligaen i dit land. Det sker i den laveste U23-division.</p><button type="button" data-enroll="1" class="${button}">Tilmeld U23-hold</button></div>`;
        $('view-results').innerHTML = list(d.results, f => `${f.home_score} – ${f.away_score}`) || '<p class="text-zinc-500">Ingen resultater endnu.</p>';
    }

    // Market: replace the old list with a search form
    const market = $('view-market');
    [...market.children].forEach(c => { c.style.display = 'none'; });
    const options = list => list.map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
    const number = (name, label, value = '') => `<label>${label} <input name="${name}" type="number" value="${value}" class="${input}w-24"></label>`;
    market.insertAdjacentHTML('beforeend', `<form id="search" class="${card}flex flex-wrap gap-3 items-end text-xs">
        ${number('minAge', 'Alder fra', 15)}${number('maxAge', 'til', 40)}${number('maxPrice', 'Maks. pris')}
        <select name="position" class="${input}">${options([['', 'Alle positioner'], ['GK', 'Målmand'], ['DEF', 'Forsvar'], ['MID', 'Midtbane'], ['ATT', 'Angreb']])}</select>
        <select name="attr" class="${input}">${options([['', 'Egenskab'], ['passing', 'Aflevering'], ['dribbling', 'Dribling'], ['tackling', 'Tackling'], ['shooting', 'Skud'], ['stamina', 'Udholdenhed'], ['acceleration', 'Acceleration'], ['speed', 'Fart']])}</select>
        ${number('minAttr', 'mindst')}
        <select name="sort" class="${input}">${options([['overall_rating', 'Bedste først'], ['price', 'Billigste først'], ['age', 'Yngste først']])}</select>
        <button class="${button}">Søg</button></form><div id="found" class="grid md:grid-cols-2 gap-3 text-xs"></div>`);

    async function search() {
        const params = new URLSearchParams(new window.FormData($('search')));
        params.set('type', current);
        const d = await api(`/api/market/search?${params}`);
        if (d.error) return;
        $('found').innerHTML = d.players.map(p => {
            const bid = p.auction_started ? p.price + 25000 : p.list_price;
            const left = p.auction_started ? ` · ${Math.max(0, Math.ceil((Date.parse(p.expires_at + 'Z') - Date.now()) / 60000))} min. tilbage` : '';
            return `<div class="${card}space-y-2"><b>${esc(p.first_name)} ${esc(p.last_name)}</b> · ${p.primary_position} · ${p.age} år · OVR ${p.overall_rating}
                <div class="text-zinc-400">AFL ${p.passing} · DRI ${p.dribbling} · TAC ${p.tackling} · SKU ${p.shooting} · UDH ${p.stamina} · ACC ${p.acceleration} · FART ${p.speed}</div>
                <div>${p.price.toLocaleString('da-DK')} C${left}</div>
                <button type="button" class="${button}" ${current === 'free' ? `data-sign="${p.id}">Hent spilleren` : `data-bid="${p.transfer_id}" data-amount="${bid}">Byd ${bid.toLocaleString('da-DK')} C`}</button></div>`;
        }).join('') || '<p class="text-zinc-500">Ingen spillere matcher.</p>';
    }
    $('search').addEventListener('submit', e => { e.preventDefault(); search(); });

    document.addEventListener('click', async e => {
        const t = e.target.closest('[data-view], [data-sign], [data-bid], [data-enroll]');
        if (!t) return;
        if (t.dataset.view) return show(t.dataset.view);
        const d = t.dataset.enroll
            ? await api('/api/u23/enroll', { method: 'POST' })
            : t.dataset.sign
            ? await api(`/api/market/sign/${t.dataset.sign}`, { method: 'POST' })
            : await api(`/api/transfers/${t.dataset.bid}/bid`, { method: 'POST', body: JSON.stringify({ bidAmount: Number(t.dataset.amount) }) });
        // reload so squad and credits are up to date
        if (!d.error) { sessionStorage.setItem('pm_view', current); location.reload(); }
    });

    const saved = sessionStorage.getItem('pm_view');
    sessionStorage.removeItem('pm_view');
    if (saved) show(saved); else draw();
})();
