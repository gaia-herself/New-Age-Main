// ================================================================
// 📰 FMAG EVENT (Fashion Magazine, live + flashback): requests only
// ================================================================
//
// Config: env FMAG_CONFIG (sent by the trigger GAS from the FMag tab):
//   [{"id":533,"name":"On top","zones":[4,1,3],"itemZones":[{"zone":3,"items":[29563]}]}]
// "zones" = positions 1..N in the game's zone list, in YOUR order (plain and item zones together).
// The FIRST zone is the priority-1 zone of that event (it gets the free boosters).
// "itemZones" = zones that are only worth playing while a target item is missing.
//
// Per listed event:
//   live banner / active flashback -> play it
//   no banner, another flashback in the slot -> skip
//   no banner, slot empty -> activate (free only), then play
//   NEW: a flashback is activated only from 1:00 up to 3:30 AM IST (summer and winter). Outside that
//   time the slot stays empty. Live and already active events are played at any time.
// Entering: only when next_free_game_time is 0 (never a paid entry).
//   Drawn zone not on your list -> exit at once.
//   Drawn ITEM zone whose target items are all owned -> exit at once, no extension.
//   Drawn zone on your list (plain, or item zone with a missing target) -> buy +4h (10 emeralds),
//   play with strategy A / B. An item target never changes HOW a zone is played.
//   🆕 ITEM zone: once every target item is owned, stop clicking and LEAVE the zone.
//   🆕 A PLAIN zone we are already inside is continued until it is full or time is over.
// Clicks: only when emerald tries are above 0. A diamond click is never sent.
// A plain zone is done when owned = total. An item zone is done when its target items are owned.
// Finished: all listed zones done -> flashback deactivated (live only logged).
// Nothing more to get: no zone active, next entry not free, flashback ends
// before that entry returns -> deactivated (so the slot is freed).
// Shapes: the page drawing wins, the table is only the backup.
// Strategy A (CHANGED), used while there are stray stars. Every click touches a star (up, down, left, right).
//   Stars that touch (diagonals too) form one pile. Only items not owned, rotated, never mirrored.
//   A position needs a closed square left, never touches a pile it does not cover, and each item is used once.
//   Order: 1) a pile with ONE position is finished  2) a sure star  3) test if two piles are one item
//   4) the square used by the biggest share of a pile's positions.
//   Strategy B starts only when no stray stars remain (or all piles are stuck).
//   In B, a single-star item is hunted on a RANDOM closed square (not top-left first).
// Every run that stays inside a zone logs the zone name and the time left.
// Server: process.env.LP_BASE (set by mspc.js after login).
// ================================================================

module.exports = async function runFMagEvent(page) {

  const DIVIDER = '────────────────────────────────────────────────────────────────────────────────';
  const BASE = process.env.LP_BASE || 'https://v3.g.ladypopular.com';
  const GRAPHQL_URL = `${BASE}/api/graphql/index.php`;
  const MARGIN_SECONDS = 300;      // nothing-more-to-get margin (5 minutes)
  const MIN_EMERALDS_EXTEND = 10;
  const MAX_CLICKS_PER_RUN = 40;
  const ACTIVATE_FROM_IST = 1 * 60;        // NEW: 1:00 AM IST (in minutes after midnight)
  const ACTIVATE_UNTIL_IST = 3 * 60 + 30;  // NEW: 3:30 AM IST (not included)

  let deactivatedSomething = false;

  // ==============================================================
  // 🕐 NEW: ACTIVATION TIME WINDOW (IST = UTC + 5:30, all year)
  // ==============================================================

  function istNow() {
    const d = new Date(Date.now() + 330 * 60 * 1000);
    const minutes = d.getUTCHours() * 60 + d.getUTCMinutes();
    const text = `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
    return { minutes, text };
  }

  function inActivationWindow() {
    const { minutes } = istNow();
    return minutes >= ACTIVATE_FROM_IST && minutes < ACTIVATE_UNTIL_IST;
  }

  // ==============================================================
  // 🧾 CONFIG
  // ==============================================================

  function parseConfig(raw) {
    raw = String(raw || '').trim();
    if (!raw) return null;
    let parsed;
    try { parsed = JSON.parse(raw); } catch (e) { console.log(`❌ FMAG_CONFIG is not valid JSON: ${e.message}`); return null; }
    const arr = Array.isArray(parsed) ? parsed : (parsed && parsed.events);
    if (!Array.isArray(arr)) { console.log('❌ FMAG_CONFIG has no list of events.'); return null; }
    const out = [];
    for (const e of arr) {
      const id = Number(e && e.id);
      const zonesRaw = Array.isArray(e && e.zones) ? e.zones : String((e && e.zones) || '').split(',');
      const zones = [];
      zonesRaw.map(z => Number(String(z).trim())).forEach(z => { if (Number.isInteger(z) && z >= 1 && !zones.includes(z)) zones.push(z); });
      if (!Number.isInteger(id) || id <= 0 || zones.length === 0) { console.log(`⚠️ Skipping a config entry with no usable id or zones: id=${e && e.id}`); continue; }

      // item zones -> map zone position -> target item ids
      const itemMap = {};
      if (Array.isArray(e && e.itemZones)) {
        e.itemZones.forEach(iz => {
          const z = Number(iz && iz.zone);
          const items = [];
          (Array.isArray(iz && iz.items) ? iz.items : []).forEach(x => { const n = Number(x); if (Number.isInteger(n) && n > 0 && !items.includes(n)) items.push(n); });
          if (Number.isInteger(z) && z >= 1 && zones.includes(z) && items.length > 0) itemMap[z] = items;
        });
      }

      out.push({ id, name: (e && e.name) || '', zones, itemMap });
    }
    return out.length ? out : null;
  }

  function isFreeActivation(e) {
    const p = e.activation_price;
    if (Array.isArray(p)) return p.length === 0;
    if (p && typeof p === 'object') return ['credits', 'emeralds', 'dollars'].every(k => !(Number(p[k]) > 0));
    return false;
  }

  // ==============================================================
  // 🔑 GRAPHQL (one request at a time, 60 s timeout, no retries)
  // ==============================================================

  async function getAuthToken() {
    return await page.evaluate(() => {
      for (const key of ['token', 'authToken', 'auth_token', 'jwt', 'access_token', 'accessToken']) {
        const val = localStorage.getItem(key);
        if (val && val.length > 10) return val;
      }
      const re = /eyJ[\w-]+\.[\w-]+\.[\w-]+/;
      for (const store of [localStorage, sessionStorage]) {
        for (let i = 0; i < store.length; i++) {
          const m = (store.getItem(store.key(i)) || '').match(re);
          if (m) return m[0];
        }
      }
      return null;
    });
  }

  async function runGraphQL({ operationName, query, variables }) {
    const token = await getAuthToken();
    return await page.evaluate(async ({ operationName, query, variables, token, url }) => {
      const headers = { 'Content-Type': 'application/json', accept: 'application/graphql-response+json,application/json;q=0.9' };
      if (token) headers['Authorization'] = `Bearer ${token}`;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 60000);
      try {
        const res = await fetch(url, {
          method: 'POST', headers, credentials: 'same-origin', signal: ctrl.signal,
          body: JSON.stringify({ operationName, query, variables, extensions: { clientLibrary: { name: '@apollo/client', version: '4.0.5' } } })
        });
        const text = await res.text();
        try { return JSON.parse(text); } catch (e) { return { __notjson: true, http: res.status, text: text.slice(0, 200) }; }
      } finally { clearTimeout(timer); }
    }, { operationName, query, variables, token, url: GRAPHQL_URL });
  }

  function gqlCheck(res, label) {
    if (!res) throw new Error(`${label}: empty reply.`);
    if (res.__notjson) throw new Error(`${label}: not JSON (HTTP ${res.http}): ${res.text}`);
    if (res.errors) throw new Error(`${label}: GraphQL errors ${JSON.stringify(res.errors).slice(0, 300)}`);
    return res.data;
  }

  const safeText = obj => JSON.stringify(obj).replace(/\[/g, '(').replace(/\]/g, ')');

  // ==============================================================
  // 📜 QUERIES (event read = eight small proven parts; mutations = the game's own text)
  // ==============================================================

  const STATS_QUERY = `query getLadyGlobalData { main { LadyStatsInfo { emeralds credits dollars fashion_points } } }`;

  const PARTS = {
    basic:  'id title active_zone_id next_free_game_time is_flashback can_be_deactivated can_be_played timeleft',
    zones:  'zones_info{id name is_boyfriend_zone is_completed total_rewards_count{total owned}}',
    rewards:'zones_info{id rewards{regular{id name figures owned_amount}}}',
    map:    'zone_info{id name map{value is_opened}}',
    time:   'zone_info{id zone_active_until_time}',
    boost:  'zone_info{id boosters_info{id own_amount}}',
    tries:  'zone_info{id open_square_info{emerald_tries_amount max_emerald_tries_amount timeleft_until_next_try}}',
    extend: 'zone_info{id additional_time_info{can_buy_time price{credits emeralds}}}'
  };

  // light read used before activating (works on inactive events): counts and item ownership per zone
  const PRECHECK_QUERY = `query FashionMagazine($eventId: Int!){fashionmagazine{EventInfo(eventId:$eventId){zones_info{id total_rewards_count{total owned} rewards{regular{id owned_amount}}}}}}`;

  const ENTER_Q = `mutation EventFashionMagazineEnterRandomZone($eventId: Int!) {
  fashionmagazine {
    EnterRandomZoneMutation(eventId: $eventId) {
      status
      message
      show_credits
      lady_stats {
        emeralds
        credits
        dollars
        fashion_points
      }
      zone_info {
        id
        name
      }
    }
  }
}`;

  const EXIT_Q = `mutation EventFashionMagazineExitZone($eventId: Int!, $zoneId: Int!) {
  fashionmagazine {
    ExitZoneMutation(eventId: $eventId, zoneId: $zoneId) {
      status
      message
      event_info {
        next_free_game_time
        price_enter_zone {
          credits
          emeralds
        }
      }
    }
  }
}`;

  const EXTEND_Q = `mutation EventFashionMagazineExtendTimeInZone($eventId: Int!, $zoneId: Int!) {
  fashionmagazine {
    ExtendTimeInZoneMutation(eventId: $eventId, zoneId: $zoneId) {
      status
      message
      zone_active_until_time
      lady_stats {
        emeralds
        credits
        dollars
        fashion_points
      }
    }
  }
}`;

  const CLICK_Q = `mutation EventFashionMagazineOpenGridBox($eventId: Int!, $zoneId: Int!, $positionX: Int!, $positionY: Int!, $booster: Int!) {
  fashionmagazine {
    OpenGridBoxMutation(
      eventId: $eventId
      zoneId: $zoneId
      positionX: $positionX
      positionY: $positionY
      booster: $booster
    ) {
      status
      message
      show_credits
      rewards {
        regular {
          id
          name
          owned_amount
          figures
        }
        final {
          id
          name
          owned_amount
        }
        event_final {
          id
          name
          owned_amount
        }
      }
      lady_stats {
        emeralds
        credits
        dollars
        fashion_points
      }
      zone_info {
        id
        name
        is_completed
        map {
          value
          is_opened
        }
        zone_active_until_time
        boosters_info {
          id
          own_amount
        }
        open_square_info {
          emerald_tries_amount
          max_emerald_tries_amount
          timeleft_until_next_try
        }
      }
    }
  }
}`;

  const DEACTIVATE_Q = `mutation DeactivateEvent($eventId: Int!) {
  globalevent {
    DeactivateEventMutation(eventId: $eventId) {
      status
      message
    }
  }
}`;

  // ==============================================================
  // 🔧 HELPERS
  // ==============================================================

  async function getStats() {
    const res = await runGraphQL({ operationName: 'getLadyGlobalData', query: STATS_QUERY, variables: {} });
    const data = gqlCheck(res, 'Stats read');
    const s = data && data.main && data.main.LadyStatsInfo;
    const emeralds = Number(s && s.emeralds), credits = Number(s && s.credits);
    if (!Number.isFinite(emeralds) || !Number.isFinite(credits)) throw new Error('Could not read emeralds / diamonds.');
    return { emeralds, credits };
  }

  async function readHeader() {
    await page.goto(`${BASE}/guild.php`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    const header = await page.evaluate(() => {
      const root = document.querySelector('#header-events-container');
      if (!root) return null;
      const banners = [...root.querySelectorAll('.header-event-banner')].map(li => {
        const m = (li.className || '').match(/event-type-([a-z_]+)/);
        const title = li.querySelector('.item-title');
        return { id: Number(li.getAttribute('data-id')), isFb: li.getAttribute('data-is_flashback') === '1', type: m ? m[1] : '', title: title ? title.textContent.trim() : '' };
      });
      const emptyEventSlot = root.querySelectorAll('.header-banner-empty-flashback-js.event_types').length > 0;
      return { banners, emptyEventSlot };
    });
    if (!header) throw new Error('Could not read the events header.');
    return header;
  }

  async function readState(eventId) {
    const ev = {};
    for (const [k, f] of Object.entries(PARTS)) {
      const res = await runGraphQL({ operationName: 'FashionMagazine', query: `query FashionMagazine($eventId: Int!){fashionmagazine{EventInfo(eventId:$eventId){${f}}}}`, variables: { eventId } });
      const data = gqlCheck(res, `Event read (${k})`);
      const e = data && data.fashionmagazine && data.fashionmagazine.EventInfo;
      if (!e) throw new Error(`Event read (${k}): no EventInfo.`);
      for (const [kk, vv] of Object.entries(e)) {
        if (kk === 'zone_info' && vv) ev.zone_info = Object.assign(ev.zone_info || {}, vv);
        else if (kk === 'zones_info' && vv) {
          ev.zones_info = ev.zones_info || vv.map(z => ({ id: z.id }));
          vv.forEach(z => Object.assign(ev.zones_info.find(x => x.id === z.id), z));
        } else ev[kk] = vv;
      }
    }
    return ev;
  }

  async function exitZone(eventId, zoneId) {
    console.log(`⬅️ Leaving zone ${zoneId}...`);
    const res = await runGraphQL({ operationName: 'EventFashionMagazineExitZone', query: EXIT_Q, variables: { eventId, zoneId: Number(zoneId) } });
    const data = gqlCheck(res, 'Exit zone');
    const m = data && data.fashionmagazine && data.fashionmagazine.ExitZoneMutation;
    if (!m || m.status !== 1) console.log(`ℹ️ Exit zone reply: status=${m && m.status}, message=${m && m.message}.`);
  }

  // ==============================================================
  // 🎯 YOUR ZONES, ITEM TARGETS AND THE "DONE" RULE
  // ==============================================================
  // A listed zone is { pos, id, name, items } where items is null for a plain zone
  // or the list of target item ids for an item zone.
  // Plain zone: pending while owned < total.
  // Item zone: pending while owned < total AND at least one target item is not owned yet.

  function buildWanted(entry, zones, quiet) {
    const out = [];
    entry.zones.forEach(pos => {
      const zz = zones[pos - 1];
      if (!zz) { if (!quiet) console.log(`⚠️ Zone number ${pos} does not exist in this event. Ignored.`); return; }
      let items = entry.itemMap[pos] || null;
      if (items) {
        const regular = (zz.rewards && Array.isArray(zz.rewards.regular)) ? zz.rewards.regular : [];
        const have = regular.map(x => Number(x.id));
        const good = items.filter(id => have.includes(id));
        const bad = items.filter(id => !have.includes(id));
        if (bad.length > 0 && !quiet) console.log(`⚠️ Zone ${pos}: item id(s) ${bad.join(', ')} are not items of this zone. Ignored.`);
        if (good.length === 0) {
          if (!quiet) console.log(`⚠️ Zone ${pos}: no valid target item left, so it is played as a plain zone.`);
          items = null;
        } else items = good;
      }
      out.push({ pos, id: Number(zz.id), name: zz.name, items });
    });
    return out;
  }

  const zoneOfW = (zones, w) => zones.find(x => Number(x.id) === w.id);

  function zoneCounts(zones, w) {
    const zz = zoneOfW(zones, w);
    const t = zz && zz.total_rewards_count;
    return { owned: Number(t && t.owned), total: Number(t && t.total) };
  }

  function missingOf(zones, w) {   // target items not owned in any colour
    if (!w.items) return [];
    const zz = zoneOfW(zones, w);
    const regular = (zz && zz.rewards && Array.isArray(zz.rewards.regular)) ? zz.rewards.regular : [];
    return w.items.filter(id => {
      const it = regular.find(x => Number(x.id) === id);
      return !(it && Number(it.owned_amount) > 0);
    });
  }

  // the zone itself still has something to give (readable counts, owned < total)
  function zoneIsOpen(zones, w) {
    const c = zoneCounts(zones, w);
    return Number.isFinite(c.owned) && Number.isFinite(c.total) && c.total > 0 && c.owned < c.total;
  }

  // worth playing for the list: zone open, and (plain zone, or an item zone with a missing target)
  function isPendingW(zones, w) {
    if (!zoneIsOpen(zones, w)) return false;
    if (w.items && missingOf(zones, w).length === 0) return false;
    return true;
  }

  // ==============================================================
  // 🧩 SHAPES (rotation only, never mirrored)
  // ==============================================================

  const BASE_SHAPES = {
    1: [[0,0]], 2: [[0,0],[0,1]], 3: [[0,0],[0,1],[0,2]], 4: [[0,0],[0,1],[0,2],[0,3]], 5: [[0,0],[0,1],[0,2],[0,3],[0,4]],
    6: [[0,0],[0,1],[0,2],[1,0]], 7: [[0,0],[0,1],[0,2],[0,3],[1,0]], 8: [[0,0],[1,0],[1,1]],
    9: [[0,0],[0,1],[0,2],[1,0],[1,1],[1,2],[2,0],[2,1],[2,2]],   // 3x3 (seen in-game; backup only)
    10: [[0,0],[0,1],[1,0],[1,1]],
    11: [[0,0],[0,1],[1,0],[1,1],[2,0],[2,1]]                     // 2x3 (read from the page)
  };
  const norm = cs => { const mr = Math.min(...cs.map(c => c[0])), mc = Math.min(...cs.map(c => c[1])); return cs.map(c => [c[0]-mr, c[1]-mc]).sort((a,b) => a[0]-b[0] || a[1]-b[1]); };
  const key = cs => norm(cs).map(c => c.join(',')).join(';');
  const rotate = cs => norm(cs.map(([r,c]) => [c, -r]));
  const rotations = cs => { const res = []; let cur = norm(cs); for (let i = 0; i < 4; i++) { if (!res.some(x => key(x) === key(cur))) res.push(cur); cur = rotate(cur); } return res; };
  const arm = cs => { const n = norm(cs); return Math.max(Math.max(...n.map(c => c[0])) + 1, Math.max(...n.map(c => c[1])) + 1); };

  async function pageShapes() {   // the drawn patterns of the zone page
    return await page.evaluate(() => [...document.querySelectorAll('.combination-reward-group-outer')].map(g =>
      [...g.querySelectorAll('.combination-row')].map(r => r.querySelectorAll('.combination-star').length)));
  }

  // ==============================================================
  // 🎮 PLAY ONE ZONE (we are inside it)
  // ==============================================================

  async function playZone(eventId, entry, ev, isPriorityOne, targets) {   // 🆕 targets

    const z = ev.zone_info;
    const zoneId = Number(z.id);
    const zi = ev.zones_info.find(x => Number(x.id) === zoneId);
    if (!z || !Array.isArray(z.map) || !zi) throw new Error('No board data for the zone we are in.');

    const parse = m => m.map(row => row.map(c => ({ open: c.is_opened === true, v: c.value })));
    let grid = parse(z.map);
    let tries = Number(z.open_square_info && z.open_square_info.emerald_tries_amount);
    let deadline = Number(z.zone_active_until_time);
    const boosters = {};
    (z.boosters_info || []).forEach(b => boosters[b.id] = Number(b.own_amount));
    if (!Number.isFinite(tries)) throw new Error('Could not read the number of tries.');

    const R = () => grid.length, C = () => grid[0].length;
    const closed = (r, c) => !grid[r][c].open;
    const isP = (r, c) => grid[r][c].open && grid[r][c].v === 'P';
    const sym = (r, c) => !grid[r][c].open ? '.' : (grid[r][c].v === 'P' ? 'P' : (grid[r][c].v === 'S' ? 'S' : '+'));
    const boardText = () => grid.map((row, r) => row.map((_, c) => sym(r, c)).join(' ')).join('\n');
    const closedCount = () => { let n = 0; grid.forEach((row, r) => row.forEach((_, c) => { if (closed(r, c)) n++; })); return n; };
    const openCount = () => R() * C() - closedCount();
    const starCount = () => { let n = 0; grid.forEach((row, r) => row.forEach((_, c) => { const s = sym(r, c); if (s === 'P' || s === 'S') n++; })); return n; };

    // items and shapes
    const dom = await pageShapes();
    const items = zi.rewards.regular.map((it, i) => ({ id: it.id, fig: it.figures && it.figures[0], owned: Number(it.owned_amount) > 0, idx: i }));
    const shapes = {};
    const domOk = dom.length === items.length;   // the page drawing is only trusted when it lines up with the item list
    items.forEach(it => {
      if (shapes[it.fig]) return;
      let s = null;
      // the page drawing wins, the table is only the backup
      if (domOk && dom[it.idx] && dom[it.idx].some(n => n > 0)) {
        s = [];
        dom[it.idx].forEach((n, r) => { for (let c = 0; c < n; c++) s.push([r, c]); });
        const t = BASE_SHAPES[it.fig];
        if (t && t.length !== s.length) console.log(`⚠️ Figure ${it.fig}: the page drawing has ${s.length} stars, my table has ${t.length}. Using the page drawing.`);
      } else {
        s = BASE_SHAPES[it.fig];
      }
      if (s && s.length) shapes[it.fig] = s; else console.log(`⚠️ Unknown shape for figure ${it.fig}. It is ignored.`);
    });

    // true once every target item of this zone is owned (always false for a plain zone)   // 🆕
    const goalDone = () => !!targets && targets.every(id => items.some(i => Number(i.id) === id && i.owned));   // 🆕

    const startStats = await getStats();
    let emeralds = startStats.emeralds, credits = startStats.credits;
    console.log(`🧩 Zone ${zoneId} "${z.name}" | board ${R()}x${C()} | tries ${tries} | items left ${items.filter(i => !i.owned).length}/${items.length} | emeralds ${emeralds} | diamonds ${credits}${isPriorityOne ? ' | PRIORITY-1 zone' : ''}`);

    // ---- +4 hours (once per zone)
    if (z.additional_time_info && z.additional_time_info.can_buy_time) {
      if (emeralds >= MIN_EMERALDS_EXTEND) {
        const res = await runGraphQL({ operationName: 'EventFashionMagazineExtendTimeInZone', query: EXTEND_Q, variables: { eventId, zoneId } });
        const data = gqlCheck(res, 'Extend time');
        const m = data.fashionmagazine.ExtendTimeInZoneMutation;
        if (m.status === 1) {
          if (Number(m.lady_stats.credits) < credits) throw new Error(`Diamonds went down during the extension (${credits} -> ${m.lady_stats.credits}). Stopping.`);
          deadline = Number(m.zone_active_until_time); emeralds = Number(m.lady_stats.emeralds);
          console.log(`⏱️ Time extended. About ${Math.round((deadline - Date.now() / 1000) / 60)} min left | emeralds ${emeralds}`);
        } else console.log(`ℹ️ Extension refused: ${m.message}`);
      } else console.log(`ℹ️ Not enough emeralds for the extension (${emeralds}).`);
    }

    // ---- placements / strategies
    // ignoreStrays = true: every position where the shape fits on closed / stray cells, without the
    // old rule "must cover all strays". Strategy A works per pile and checks that itself.
    function placements(base, ignoreStrays) {
      const res = [], seen = new Set(), Rn = R(), Cn = C();
      const strays = []; grid.forEach((row, r) => row.forEach((_, c) => { if (isP(r, c)) strays.push(r * Cn + c); }));
      for (const sh of rotations(base)) {
        const mr = Math.max(...sh.map(x => x[0])), mc = Math.max(...sh.map(x => x[1]));
        for (let r0 = 0; r0 + mr < Rn; r0++) for (let c0 = 0; c0 + mc < Cn; c0++) {
          const abs = sh.map(([a, b]) => [r0 + a, c0 + b]);
          if (!abs.every(([r, c]) => closed(r, c) || isP(r, c))) continue;
          const idx = abs.map(([r, c]) => r * Cn + c);
          if (!ignoreStrays && !strays.every(s => idx.includes(s))) continue;
          const k = idx.slice().sort((x, y) => x - y).join(',');
          if (seen.has(k)) continue; seen.add(k); res.push(idx);
        }
      }
      return res;
    }
    const pendingFigs = () => [...new Set(items.filter(i => !i.owned && shapes[i.fig]).map(i => i.fig))];

    // stray stars that touch (8 directions) form one pile. Shapes never touch, so a pile is one shape.
    function strayClusters() {
      const Rn = R(), Cn = C(), seenC = new Set(), out = [];
      for (let r = 0; r < Rn; r++) for (let c = 0; c < Cn; c++) {
        const i0 = r * Cn + c;
        if (!isP(r, c) || seenC.has(i0)) continue;
        const stack = [[r, c]], cells = [];
        seenC.add(i0);
        while (stack.length) {
          const [a, b] = stack.pop(); cells.push(a * Cn + b);
          for (let da = -1; da <= 1; da++) for (let db = -1; db <= 1; db++) {
            if (!da && !db) continue;
            const aa = a + da, bb = b + db;
            if (aa < 0 || aa >= Rn || bb < 0 || bb >= Cn) continue;
            const ii = aa * Cn + bb;
            if (seenC.has(ii) || !isP(aa, bb)) continue;
            seenC.add(ii); stack.push([aa, bb]);
          }
        }
        out.push(cells);
      }
      return out;
    }

    // a placement is valid when every pile is either fully covered by it, or not covered at all
    // AND not touching it (two different shapes never touch).
    function placementValid(p, clusters) {
      const Cn = C(), Rn = R(), pset = new Set(p);
      for (const cl of clusters) {
        let any = false, all = true;
        for (const i of cl) { if (pset.has(i)) any = true; else all = false; }
        if (any && !all) return false;
        if (!any) {
          const cset = new Set(cl);
          for (const i of p) {
            const r = Math.floor(i / Cn), c = i % Cn;
            for (let da = -1; da <= 1; da++) for (let db = -1; db <= 1; db++) {
              if (!da && !db) continue;
              const rr = r + da, cc = c + db;
              if (rr < 0 || rr >= Rn || cc < 0 || cc >= Cn) continue;
              if (cset.has(rr * Cn + cc)) return false;
            }
          }
        }
      }
      return true;
    }

    function pickClick() {
      const Rn = R(), Cn = C(), figs = pendingFigs();
      const strays = []; grid.forEach((row, r) => row.forEach((_, c) => { if (isP(r, c)) strays.push([r, c]); }));
      if (strays.length) {   // strategy A: every click touches a star
        const clusters = strayClusters();
        const isClosedIdx = i => closed(Math.floor(i / Cn), i % Cn);
        const all = [];
        for (const f of figs) for (const p of placements(shapes[f], true)) if (p.some(isClosedIdx) && placementValid(p, clusters)) all.push({ f, p, set: new Set(p) });

        // every pile with the valid positions that cover it completely
        const piles = clusters.map(cl => ({ cl, opts: all.filter(x => cl.every(i => x.set.has(i))) }));

        // each item only once: if a pile can only be one item, no SEPARATE pile can be that item
        let changed = true;
        while (changed) {
          changed = false;
          for (const X of piles) {
            const fs = [...new Set(X.opts.map(x => x.f))];
            if (fs.length !== 1 || items.filter(i => !i.owned && i.fig === fs[0]).length !== 1) continue;
            for (const Y of piles) {
              if (Y === X) continue;
              const keep = Y.opts.filter(x => x.f !== fs[0] || X.cl.every(i => x.set.has(i)));
              if (keep.length !== Y.opts.length) { Y.opts = keep; changed = true; }
            }
          }
        }

        const live = piles.filter(x => x.opts.length > 0);
        const stuck = piles.length - live.length;
        const head = `piles ${piles.length} (stuck ${stuck})`;

        // closed squares directly up / down / left / right of a pile's stars
        const touching = pile => {
          const out = new Set();
          pile.cl.forEach(i => {
            const r = Math.floor(i / Cn), c = i % Cn;
            [[1,0],[-1,0],[0,1],[0,-1]].forEach(([dr, dc]) => {
              const rr = r + dr, cc = c + dc;
              if (rr >= 0 && rr < Rn && cc >= 0 && cc < Cn && closed(rr, cc)) out.add(rr * Cn + cc);
            });
          });
          return [...out].sort((a, b) => a - b);
        };

        if (live.length) {
          // 1) a pile with exactly one possible position is finished first (fewest squares missing first)
          let one = null;
          for (const pile of live) {
            if (pile.opts.length !== 1) continue;
            const missing = pile.opts[0].p.filter(isClosedIdx).length;
            const next = touching(pile).find(i => pile.opts[0].set.has(i));
            if (next !== undefined && (!one || missing < one.missing)) one = { pile, idx: next, missing };
          }
          if (one) return { strategy: 'A', idx: one.idx, note: `${head}, pile of ${one.pile.cl.length} star(s) has ONE possible position, ${one.missing} square(s) missing, finishing it` };

          // 2) sure star: a touching square that is in every position of its pile
          for (const pile of live) {
            const idx = touching(pile).find(i => pile.opts.every(x => x.set.has(i)));
            if (idx !== undefined) return { strategy: 'A', idx, note: `${head}, SURE star, in all ${pile.opts.length} positions of a pile of ${pile.cl.length} star(s)` };
          }

          // 3) could two piles be one item? test that first
          let join = null;
          for (const pile of live) {
            const joining = pile.opts.filter(x => piles.some(o => o !== pile && o.cl.every(i => x.set.has(i))));
            if (!joining.length) continue;
            for (const i of touching(pile)) {
              const n = joining.filter(x => x.set.has(i)).length;
              if (!n) continue;
              const share = pile.opts.filter(x => x.set.has(i)).length / pile.opts.length;
              if (!join || n > join.n || (n === join.n && share > join.share)) join = { idx: i, n, share, total: joining.length };
            }
          }
          if (join) return { strategy: 'A', idx: join.idx, note: `${head}, testing a connection between piles, square is in ${join.n} of ${join.total} joining positions` };

          // 4) the touching square used by the biggest share of a pile's positions
          let best = null;
          for (const pile of live) {
            for (const i of touching(pile)) {
              const a = pile.opts.filter(x => x.set.has(i)).length;
              if (!a) continue;
              const n = pile.opts.length, share = a / n;
              if (!best || share > best.share || (share === best.share && (n < best.n || (n === best.n && i < best.idx)))) {
                best = { idx: i, a, n, share, pile };
              }
            }
          }
          if (best) {
            const alive = [...new Set(best.pile.opts.map(x => x.f))].join(',');
            return { strategy: 'A', idx: best.idx, note: `${head}, pile of ${best.pile.cl.length} star(s), likeliest square, in ${best.a} of ${best.n} positions, shapes possible ${alive}` };
          }
        }

        // backup: click a closed cell next to a stray; if there is none, strategy B takes over
        const cand2 = [];
        strays.forEach(([r, c]) => [[1,0],[-1,0],[0,1],[0,-1]].forEach(([dr, dc]) => { const rr = r + dr, cc = c + dc; if (rr >= 0 && rr < Rn && cc >= 0 && cc < Cn && closed(rr, cc)) cand2.push(rr * Cn + cc); }));
        if (cand2.length) return { strategy: 'A', idx: cand2[0], note: `piles ${piles.length} (stuck ${stuck}), no consistent placement found, clicking next to a stray` };
      }
      const order = figs.slice().sort((a, b) => arm(shapes[b]) - arm(shapes[a]) || shapes[b].length - shapes[a].length);   // strategy B
      for (const f of order) {
        const pl = placements(shapes[f]); if (!pl.length) continue;
        if (shapes[f].length === 1) {
          const cands = pl.map(p => p[0]).filter(i => closed(Math.floor(i / Cn), i % Cn));
          if (cands.length) {
            const idx = cands[Math.floor(Math.random() * cands.length)];
            return { strategy: 'B', idx, note: `target figure ${f} arm 1, random single, ${cands.length} closed squares` };
          }
        }
        let unc = pl.slice(); const picks = []; let firstScore = 0;
        while (unc.length) {
          const cnt = new Map(); unc.forEach(p => p.forEach(i => cnt.set(i, (cnt.get(i) || 0) + 1)));
          let bi = -1, bc = -1; for (const [i, n] of cnt) if (n > bc) { bc = n; bi = i; }
          if (!picks.length) firstScore = bc; picks.push(bi); unc = unc.filter(p => !p.includes(bi));
        }
        return { strategy: 'B', idx: picks[0], note: `target figure ${f} arm ${arm(shapes[f])}, placements ${pl.length}, hitting set ${picks.length}, through cell ${firstScore}` };
      }
      return null;
    }

    function boosterSpot(kind) {
      const h = kind === 9 ? 3 : 5, w = kind === 9 ? 3 : 1, Rn = R(), Cn = C();
      const pls = pendingFigs().flatMap(f => placements(shapes[f]));
      let best = null;
      for (let r0 = 0; r0 + h <= Rn; r0++) for (let c0 = 0; c0 + w <= Cn; c0++) {
        const set = new Set(); let cl = 0;
        for (let a = 0; a < h; a++) for (let b = 0; b < w; b++) { set.add((r0 + a) * Cn + c0 + b); if (closed(r0 + a, c0 + b)) cl++; }
        const sc = pls.filter(p => p.some(i => set.has(i))).length * 1000 + cl;
        if (!best || sc > best.sc) best = { r: r0, c: c0, sc };
      }
      return best;
    }

    // ---- one click (booster 0 = plain click, 5 = strip, 9 = box)
    let zoneClosed = false;
    async function doClick(r, c, booster) {
      const before = starCount();
      const res = await runGraphQL({ operationName: 'EventFashionMagazineOpenGridBox', query: CLICK_Q, variables: { eventId, zoneId, positionX: r, positionY: c, booster } });
      const data = gqlCheck(res, 'Click');
      const m = data.fashionmagazine.OpenGridBoxMutation;
      if (m.status !== 1) { console.log(`⏹️ The game refused the click: ${m.message}`); return null; }
      if (Number(m.lady_stats.credits) < credits) throw new Error(`DIAMONDS WENT DOWN (${credits} -> ${m.lady_stats.credits}) after a click. Stopping everything.`);
      emeralds = Number(m.lady_stats.emeralds); credits = Number(m.lady_stats.credits);
      const drops = [];
      ((m.rewards && m.rewards.regular) || []).forEach(rw => { const it = items.find(i => i.id === rw.id); if (it) it.owned = true; drops.push(`figure ${rw.figures && rw.figures[0]} ${rw.name}`); });
      const fin = ((m.rewards && m.rewards.final) || []).concat((m.rewards && m.rewards.event_final) || []);
      if (!m.zone_info) { zoneClosed = true; return { drops, fin, newStars: 0 }; }
      grid = parse(m.zone_info.map);
      if (m.zone_info.open_square_info) tries = Number(m.zone_info.open_square_info.emerald_tries_amount);
      (m.zone_info.boosters_info || []).forEach(b => boosters[b.id] = Number(b.own_amount));
      if (m.zone_info.is_completed === true) zoneClosed = true;
      return { drops, fin, newStars: starCount() - before };
    }

    // ---- free boosters: only in the priority-1 zone, only on an untouched board
    if (isPriorityOne && openCount() === 0) {
      for (const kind of [9, 5]) {
        if (goalDone()) break;   // 🆕
        if (!(boosters[kind] > 0)) continue;
        const sp = boosterSpot(kind); if (!sp) continue;
        const res = await doClick(sp.r, sp.c, kind); if (!res) break;
        console.log(`🚀 Booster ${kind === 9 ? '3x3' : '1x5'} at row ${sp.r + 1}, col ${sp.c + 1} | new stars ${res.newStars}${res.drops.length ? ' | DROPS ' + res.drops.join(', ') : ''}`);
        if (zoneClosed) break;
      }
    }

    // ---- clicks: ONLY while emerald tries are above 0
    let clicks = 0, drops = 0;
    while (!zoneClosed && clicks < MAX_CLICKS_PER_RUN) {
      if (goalDone()) break;   // 🆕
      if (!items.some(i => !i.owned)) { console.log('✅ Every item is collected.'); break; }
      if (!(tries > 0)) { console.log(`⏹️ No emerald tries left. Staying in the zone, next run continues. Clicks this run: ${clicks}.`); break; }
      if (emeralds < 3) { console.log(`⏹️ Only ${emeralds} emeralds. Stopping.`); break; }
      if (deadline && deadline * 1000 < Date.now()) { console.log('⏹️ Zone time is over.'); break; }
      const pick = pickClick();
      if (!pick) { console.log('⚠️ No click candidate found. Stopping for this run.'); break; }
      const r = Math.floor(pick.idx / C()), c = pick.idx % C();
      const res = await doClick(r, c, 0); if (!res) break;
      clicks++; drops += res.drops.length;
      const result = res.drops.length ? `DROP ${res.drops.join(', ')}` : (res.newStars > 0 ? 'STAR' : 'miss');
      console.log(`🖱️ #${clicks} ${pick.strategy} (${pick.note}) | row ${r + 1}, col ${c + 1} -> ${result}${res.fin.length ? ' | FINAL REWARD' : ''} | tries ${tries} | emeralds ${emeralds}`);
    }

    if (!zoneClosed && grid) console.log(`Board now (. closed, + open empty, P stray, S found):\n${boardText()}`);
    console.log(`📊 Zone run: clicks ${clicks}, drops ${drops}, items owned ${items.filter(i => i.owned).length}/${items.length}${zoneClosed ? ' | zone finished' : ''}`);

    // ---- item goal reached: leave the zone                                                          // 🆕
    if (!zoneClosed && goalDone()) {                                                                    // 🆕
      console.log(`🎯 Item goal done (${targets.join(',')}). No more clicks, leaving the zone.`);       // 🆕
      await exitZone(eventId, zoneId);                                                                  // 🆕
      return;                                                                                           // 🆕
    }                                                                                                   // 🆕

    // ---- time left (only while we are still inside the zone)
    const minsLeft = Math.floor((deadline - Date.now() / 1000) / 60);
    if (!zoneClosed && items.some(i => !i.owned) && minsLeft > 0) {
      const hrs = Math.floor(minsLeft / 60);
      console.log(`⏳ In zone: ${z.name} | time left ${hrs ? hrs + 'h ' : ''}${minsLeft % 60}m`);
    }
  }

  // ==============================================================
  // 🏁 DONE / NOTHING MORE TO GET
  // ==============================================================

  async function deactivate(eventId) {
    const before = await getStats();
    const res = await runGraphQL({ operationName: 'DeactivateEvent', query: DEACTIVATE_Q, variables: { eventId } });
    const data = gqlCheck(res, 'Deactivate event');
    const m = data && data.globalevent && data.globalevent.DeactivateEventMutation;
    if (!m || m.status !== 1) throw new Error(`Deactivate failed. Status=${m && m.status}, message=${m && m.message}`);
    const after = await getStats();
    if (after.credits < before.credits) throw new Error(`Diamonds went down during deactivation (${before.credits} -> ${after.credits}). Stopping.`);
    deactivatedSomething = true;
    console.log(`✅ Flashback deactivated. Diamonds ${after.credits} (no change).`);
  }

  async function finishEvent(eventId, ev) {
    console.log('✅ All your listed zones of this event are done.');
    if (!ev.is_flashback) { console.log('ℹ️ Live event: it cannot be deactivated. Moving on.'); return; }
    if (ev.can_be_deactivated !== true) { console.log('ℹ️ The game says this flashback cannot be deactivated.'); return; }
    if (ev.active_zone_id !== null && ev.active_zone_id !== undefined) await exitZone(eventId, ev.active_zone_id);
    console.log('🔚 Deactivating the flashback to free the slot...');
    await deactivate(eventId);
  }

  async function maybeNothingMoreToGet(eventId, ev, allowDeact) {
    if (!allowDeact || !ev.is_flashback || ev.can_be_deactivated !== true) return;
    if (ev.active_zone_id !== null && ev.active_zone_id !== undefined) return;
    const next = Number(ev.next_free_game_time), left = Number(ev.timeleft), now = Math.floor(Date.now() / 1000);
    if (!Number.isFinite(next) || next === 0 || !Number.isFinite(left) || left <= 0) { console.log('ℹ️ Nothing-more-to-get check: times not usable, event kept.'); return; }
    const untilFree = next - now;
    if (untilFree <= 0) { console.log('ℹ️ Nothing-more-to-get check: the free entry is due now, event kept.'); return; }
    if (left + MARGIN_SECONDS <= untilFree) {
      console.log(`⏳ Nothing more to get: the event ends in ${left}s, the next free entry comes in ${untilFree}s (margin ${MARGIN_SECONDS}s). Deactivating.`);
      await deactivate(eventId);
    } else {
      console.log(`⏳ The event outlasts the next free entry (${left}s left vs ${untilFree}s). Kept.`);
    }
  }

  // ==============================================================
  // 🎯 PLAY ONE EVENT
  // ==============================================================

  async function playEvent(entry, allowDeact) {
    const eventId = entry.id;
    await page.goto(`${BASE}/events/fashion_magazine.php?event_id=${eventId}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    let ev = await readState(eventId);
    console.log(`📰 ${ev.title} (${eventId}) | flashback: ${ev.is_flashback} | can be played: ${ev.can_be_played} | next free entry: ${ev.next_free_game_time}`);
    if (ev.can_be_played !== true) { console.log('⏭️ The game says this event cannot be played right now. Skipping.'); return; }

    const wanted = buildWanted(entry, ev.zones_info, false);
    if (wanted.length === 0) { console.log('⏭️ None of your zone numbers match a zone of this event. Skipping.'); return; }
    const priorityOneId = wanted[0].id;
    const wantedOf = id => wanted.find(w => w.id === id) || null;

    const counts = e => wanted.map(w => { const c = zoneCounts(e.zones_info, w); return { w, owned: c.owned, total: c.total }; });
    const pendingOf = e => wanted.filter(w => isPendingW(e.zones_info, w));

    // tracking lines for item targets
    const itemLine = (e, now) => wanted.filter(w => w.items).map(w => {
      const c = zoneCounts(e.zones_info, w);
      const miss = missingOf(e.zones_info, w);
      const missTxt = miss.length ? miss.join(',') : 'none';
      return now
        ? `zone ${w.pos} ${c.owned}/${c.total}: missing ${missTxt}`
        : `zone ${w.pos}=${w.name} (${c.owned}/${c.total}): wanted ${w.items.join(',')} | still missing ${missTxt}`;
    }).join(now ? ' | ' : ' ; ');

    console.log('📌 Your zones, in order: ' + wanted.map(w => `${w.pos}=${w.name} (${w.id})`).join(' ; '));
    console.log('📊 Progress: ' + counts(ev).map(x => `${x.w.name} ${x.owned}/${x.total}`).join(' | '));
    if (wanted.some(w => w.items)) console.log('🎯 Item targets: ' + itemLine(ev, false));

    // are we already inside a listed zone that still has something to give?
    const insideId = (ev.active_zone_id !== null && ev.active_zone_id !== undefined) ? Number(ev.active_zone_id) : null;
    const insideW = insideId !== null ? wantedOf(insideId) : null;
    const insideOpen = !!insideW && zoneIsOpen(ev.zones_info, insideW);

    // inside an item zone whose goal is already done: leave without clicking        // 🆕
    if (insideOpen && insideW.items && missingOf(ev.zones_info, insideW).length === 0) {   // 🆕
      console.log(`🎯 Inside zone ${insideId}, but its item goal is already done. Leaving it.`);   // 🆕
      await exitZone(eventId, insideId);                                              // 🆕
      ev = await readState(eventId);                                                  // 🆕
      if (pendingOf(ev).length === 0) await finishEvent(eventId, ev);                 // 🆕
      else await maybeNothingMoreToGet(eventId, ev, allowDeact);                      // 🆕
      return;                                                                         // 🆕
    }                                                                                 // 🆕

    const pending = pendingOf(ev);
    // only finish when we are not inside an open listed zone
    if (pending.length === 0 && !insideOpen) { await finishEvent(eventId, ev); return; }

    // ---- already inside a zone?
    if (insideId !== null) {
      if (insideOpen) {
        console.log(`📍 Already inside a listed zone (${insideId}). Continuing there.`);
        await playZone(eventId, entry, ev, insideId === priorityOneId, insideW.items);   // 🆕
      } else {
        console.log(`ℹ️ Inside zone ${insideId}, which is finished or not on your list. Leaving it.`);
        await exitZone(eventId, insideId);
        ev = await readState(eventId);
        await maybeNothingMoreToGet(eventId, ev, allowDeact);
        return;
      }
    } else {
      // ---- not inside: only a FREE entry is ever used
      if (Number(ev.next_free_game_time) !== 0) {
        console.log(`⏭️ No free entry right now (next at ${ev.next_free_game_time}). Nothing entered.`);
        await maybeNothingMoreToGet(eventId, ev, allowDeact);
        return;
      }
      const before = await getStats();
      console.log('🎲 Free entry available. Entering a random zone...');
      const res = await runGraphQL({ operationName: 'EventFashionMagazineEnterRandomZone', query: ENTER_Q, variables: { eventId } });
      const data = gqlCheck(res, 'Enter zone');
      const m = data.fashionmagazine.EnterRandomZoneMutation;
      if (m.status !== 1) { console.log(`❌ Enter refused: ${m.message}. Skipping.`); return; }
      if (Number(m.lady_stats.credits) < before.credits) throw new Error(`DIAMONDS WENT DOWN on entry (${before.credits} -> ${m.lady_stats.credits}). Stopping everything.`);
      const drawn = Number(m.zone_info.id);
      console.log(`🎯 The game picked zone ${drawn} "${m.zone_info.name}".`);

      // three reasons to leave at once, each with its own log line
      const dw = wantedOf(drawn);
      let leaveWhy = null;
      if (!dw) leaveWhy = 'Not on your list. Leaving at once.';
      else if (!zoneIsOpen(ev.zones_info, dw)) leaveWhy = 'This zone is already complete. Leaving at once.';
      else if (dw.items && missingOf(ev.zones_info, dw).length === 0) leaveWhy = `Item zone: every target item (${dw.items.join(',')}) is already owned. Leaving at once, no extension bought.`;

      if (leaveWhy) {
        console.log(`↩️ ${leaveWhy}`);
        await exitZone(eventId, drawn);
        ev = await readState(eventId);
        await maybeNothingMoreToGet(eventId, ev, allowDeact);
        return;
      }

      if (dw.items) console.log(`🎯 Item zone: target item(s) still missing: ${missingOf(ev.zones_info, dw).join(',')}. Will leave once they are collected.`);   // 🆕
      ev = await readState(eventId);
      await playZone(eventId, entry, ev, drawn === priorityOneId, dw.items);   // 🆕
    }

    // ---- after playing: is everything on your list done?
    ev = await readState(eventId);
    console.log('📊 Progress now: ' + counts(ev).map(x => `${x.w.name} ${x.owned}/${x.total}`).join(' | '));
    if (wanted.some(w => w.items)) console.log('🎯 Item targets now: ' + itemLine(ev, true));
    if (pendingOf(ev).length === 0) await finishEvent(eventId, ev);
  }

  // ==============================================================
  // 🔓 ACTIVATE A FLASHBACK (free only, slot must be empty)
  // ==============================================================

  async function tryActivate(entry) {
    const eventId = entry.id;

    // NEW: activate only inside the time window
    if (!inActivationWindow()) {
      console.log(`⏸️ It is ${istNow().text} IST. FMag flashbacks are activated only from 01:00 to 03:30 IST. Waiting, the slot stays free.`);
      return false;
    }

    const allEvents = await page.evaluate(async (base) => {
      const out = []; let offset = 0;
      for (let i = 0; i < 30; i++) {
        const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), 60000);
        let j;
        try {
          const response = await fetch(`${base}/ajax/events.php`, {
            method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Requested-With': 'XMLHttpRequest' },
            body: new URLSearchParams({ 'event_types[]': 'fashion_magazine', ignore_won_rewards: 'false', type: 'loadMoreEvents', offset: String(offset), name: '' }),
            credentials: 'same-origin', signal: ctrl.signal
          });
          j = await response.json();
        } finally { clearTimeout(timer); }
        const list = (j.search_events && j.search_events.list) || [];
        list.forEach(e => out.push({ id: e.id, title: e.title, is_flashback: e.is_flashback, can_be_activated: e.can_be_activated, activation_price: e.activation_price, rewards_count: e.rewards_count }));
        if (!(j.search_events && j.search_events.has_more) || !list.length) break;
        offset = j.search_events.offset;
        await new Promise(r => setTimeout(r, 500));
      }
      return out;
    }, BASE);

    const ev = allEvents.find(e => Number(e.id) === eventId);
    if (!ev) { console.log('⏭️ This event is not in the game\'s FMag list. Not activating.'); return false; }
    const rc = ev.rewards_count || {};
    if (Number(rc.total) > 0 && Number(rc.owned) >= Number(rc.total)) { console.log('⏭️ All rewards of this event are already owned. Not activating.'); return false; }
    if (ev.is_flashback !== true || ev.can_be_activated !== true || !isFreeActivation(ev)) {
      console.log(`⏭️ Not free to activate right now (flashback=${ev.is_flashback}, can_be_activated=${ev.can_be_activated}, price=${safeText(ev.activation_price)}). Skipping.`);
      return false;
    }

    // is there anything left on YOUR list? (zones and item targets). If the read fails we carry on, the free check above still protects us.
    try {
      const pres = await runGraphQL({ operationName: 'FashionMagazine', query: PRECHECK_QUERY, variables: { eventId } });
      const pe = pres && pres.data && pres.data.fashionmagazine && pres.data.fashionmagazine.EventInfo;
      if (pres && !pres.errors && !pres.__notjson && pe && Array.isArray(pe.zones_info)) {
        const w = buildWanted(entry, pe.zones_info, true);
        if (w.length === 0) { console.log('⏭️ None of your zone numbers match this event. Not activating.'); return false; }
        if (!w.some(x => isPendingW(pe.zones_info, x))) { console.log('⏭️ All your zones and item targets of this event are already done. Not activating.'); return false; }
      } else {
        console.log('ℹ️ Could not read the zones before activating. Continuing with the free check.');
      }
    } catch (e) {
      console.log(`ℹ️ Pre-check failed (${e.message}). Continuing with the free check.`);
    }

    // NEW: check the time again just before the activation request
    if (!inActivationWindow()) {
      console.log(`⏸️ It is ${istNow().text} IST, the activation window has closed. Waiting for the next one.`);
      return false;
    }

    const before = await getStats();
    console.log(`🎯 Activating flashback "${ev.title}" (${eventId}). Diamonds before: ${before.credits}`);
    const act = await page.evaluate(async ({ id, base }) => {
      const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), 60000);
      try {
        const response = await fetch(`${base}/ajax/events.php`, {
          method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Requested-With': 'XMLHttpRequest' },
          body: new URLSearchParams({ type: 'activateEvent', event_id: String(id) }), credentials: 'same-origin', signal: ctrl.signal
        });
        return await response.json();
      } finally { clearTimeout(timer); }
    }, { id: eventId, base: BASE });
    if (!act || act.status !== 1) { console.log(`❌ Activation refused. Status=${act && act.status}. Skipping this event.`); return false; }
    const after = await getStats();
    if (after.credits < before.credits) throw new Error(`Diamonds went down during activation (${before.credits} -> ${after.credits}). Stopping.`);
    console.log(`✅ Flashback activated. Diamonds after: ${after.credits} (no change)`);
    return true;
  }

  // ==============================================================
  // 🚀 MAIN
  // ==============================================================

  const config = parseConfig(process.env.FMAG_CONFIG);
  if (!config) { console.log('📰 FMag: no events in FMAG_CONFIG (switched off or empty). Nothing to do.'); return; }
  console.log(`📰 FMag: ${config.length} event(s) in the list: ${config.map(e => e.id).join(', ')}`);

  async function pass(allowDeact) {
    for (const entry of config) {
      console.log(DIVIDER);
      const itemTxt = Object.keys(entry.itemMap).length ? ` | item zones: ${Object.keys(entry.itemMap).map(z => `${z}(${entry.itemMap[z].join(',')})`).join(' ; ')}` : '';
      console.log(`📰 Event ${entry.id}${entry.name ? ' (' + entry.name + ')' : ''} | zone numbers: ${entry.zones.join(',')}${itemTxt}`);
      const header = await readHeader();
      const banner = header.banners.find(b => b.id === entry.id);
      if (banner) {
        if (banner.type !== 'fashion_magazine') { console.log(`⏭️ Event ${entry.id} is a "${banner.type}" event, not a fashion magazine. Skipping.`); continue; }
        console.log(banner.isFb ? `📺 "${banner.title}" is an active flashback. Playing it.` : `📺 "${banner.title}" is a live event. Playing it.`);
        await playEvent(entry, allowDeact);
        continue;
      }
      if (header.banners.some(b => b.isFb)) { console.log('⏭️ Not live, not active, and another flashback is in the slot. Skipping (no activation).'); continue; }
      if (!header.emptyEventSlot) { console.log('⏭️ Not live and no empty flashback event slot is showing. Skipping (no activation).'); continue; }
      console.log('🔎 Not live, not active, slot empty. Checking if it can be activated...');
      if (!(await tryActivate(entry))) continue;
      await playEvent(entry, allowDeact);
    }
  }

  await pass(true);
  if (deactivatedSomething) {
    console.log(DIVIDER);
    console.log('🔁 A flashback was deactivated. Second pass, so the freed slot can be used (no more deactivations).');
    await pass(false);
  }

  console.log(DIVIDER);
  console.log('🏁 FMag finished.');
};
