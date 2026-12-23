// event-progress.js
// Read-only. Once per game day (first hour after server midnight, CET).
// Prints one EVENT_PROGRESS_JSON line per account for the "Event Progress" tab.

module.exports = async function runEventProgress(page) {

  const BASE = process.env.LP_BASE || 'https://v3.g.ladypopular.com';
  const GRAPHQL_URL = `${BASE}/api/graphql/index.php`;
  const WINDOW_HOURS = 1;          // server hour 0 only
  const CONCURRENCY = 4;
  const TYPES = ['teleport', 'blocks', 'memory', 'map', 'slot', 'solitaire', 'fashion_magazine', 'dice'];
  const t0 = Date.now();

  // ---- window check: server hour from the page clock (var currentTime, CET)
  await page.goto(`${BASE}/guild.php`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  const serverHour = await page.evaluate(() => {
    const m = document.documentElement.innerHTML.match(/var currentTime = new Date\('([^']+)'\)/);
    if (!m) return null;
    const d = new Date(m[1]);
    return Number.isNaN(d.getTime()) ? null : d.getHours();
  });
  if (serverHour === null) { console.log('⏭️ Event progress: could not read the server clock. Skipping.'); return; }
  if (serverHour >= WINDOW_HOURS) { console.log(`⏭️ Event progress: outside the daily window (server hour ${serverHour}). Skipping.`); return; }

  // ---- in-page helpers (one place, run inside the browser)
  const result = await page.evaluate(async ({ TYPES, CONCURRENCY, GRAPHQL_URL }) => {

    const token = (() => {
      for (const k of ['token','authToken','auth_token','jwt','access_token','accessToken']) {
        const v = localStorage.getItem(k) || sessionStorage.getItem(k);
        if (v && v.length > 10) return v.replace(/^"|"$/g, '');
      }
      return null;
    })();

    const gql = async (operationName, query, variables) => {
      const headers = { 'content-type': 'application/json', accept: 'application/graphql-response+json,application/json;q=0.9' };
      if (token) headers.authorization = 'Bearer ' + token;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 60000);
      try {
        const r = await fetch(GRAPHQL_URL, { method: 'POST', headers, credentials: 'same-origin', signal: ctrl.signal, body: JSON.stringify({ operationName, variables, query }) });
        const j = await r.json();
        if (j.errors) throw new Error(JSON.stringify(j.errors).slice(0, 120));
        return j.data;
      } finally { clearTimeout(timer); }
    };

    const Q = {
      teleport:  ['Teleport', 'query Teleport($eventId: Int!){teleport{EventInfo(eventId:$eventId){id zones_info{id total_rewards_count{total owned}}}}}'],
      map:       ['MapsEventData', 'query MapsEventData($eventId: Int!){maps(eventId:$eventId){ZonesInfo{id total_rewards_count{total owned}}}}'],
      slot:      ['SlotEventData', 'query SlotEventData($eventId: Int!){slot(eventId:$eventId){EventInfo(eventId:$eventId){id zones_info{id total_rewards_count{total owned}}}}}'],
      solitaire: ['Solitaire', 'query Solitaire($eventId: Int!){solitaire{EventInfo(eventId:$eventId){id zones_info{id total_rewards_count{total owned}}}}}'],
      fashion_magazine: ['FashionMagazine', 'query FashionMagazine($eventId: Int!){fashionmagazine{EventInfo(eventId:$eventId){zones_info{id total_rewards_count{total owned}}}}}'],
      dice:      ['DiceEventData', 'query DiceEventData($eventId: Int!){dice{EventInfo(eventId:$eventId){id zones_info{id total_rewards_count{total owned}}}}}'],
      memory:    ['MemoryEventData', 'query MemoryEventData($eventId: Int!){memory(eventId:$eventId){EventInfo{id total_rewards_count{total owned} zone_info{id rewards{regular{id owned_amount} collectible{id owned_amount}}}}}}']
    };

    const pairs = z => (z || []).map(x => [Number(x.total_rewards_count && x.total_rewards_count.owned), Number(x.total_rewards_count && x.total_rewards_count.total)]);

    const detail = async (type, id) => {
      if (type === 'blocks') return null;                       // event level only
      const [op, q] = Q[type];
      const d = await gql(op, q, { eventId: Number(id) });
      if (type === 'teleport') return pairs(d.teleport.EventInfo.zones_info);
      if (type === 'map') return pairs(d.maps.ZonesInfo);
      if (type === 'slot') return pairs(d.slot.EventInfo.zones_info);
      if (type === 'solitaire') return pairs(d.solitaire.EventInfo.zones_info);
      if (type === 'fashion_magazine') return pairs(d.fashionmagazine.EventInfo.zones_info);
      if (type === 'dice') return pairs(d.dice.EventInfo.zones_info);
      // memory: games + ribbons added together
      const info = d.memory.EventInfo;
      const rw = (info.zone_info && info.zone_info.rewards) || {};
      const arr = x => Array.isArray(x) ? x : (x ? [x] : []);
      const items = [...arr(rw.regular), ...arr(rw.collectible)];
      const total = items.length;
      const owned = items.filter(i => Number(i.owned_amount) > 0).length;
      return [[owned, total]];
    };

    // ---- the lists
    const events = [];
    for (const t of TYPES) {
      let offset = 0;
      for (let i = 0; i < 60; i++) {
        const r = await fetch('/ajax/events.php', {
          method: 'POST', credentials: 'include',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
          body: `event_types%5B%5D=${t}&ignore_won_rewards=false&type=loadMoreEvents&offset=${offset}&name=`
        });
        let j; try { j = await r.json(); } catch (e) { break; }
        const s = j && j.search_events;
        if (!s || !Array.isArray(s.list)) break;
        s.list.forEach(e => events.push({ t, id: e.id, title: e.title, year: e.release_year, fc: e.frontController || t, o: Number(e.rewards_count && e.rewards_count.owned) || 0, n: Number(e.rewards_count && e.rewards_count.total) || 0 }));
        if (!s.has_more || !s.list.length) break;
        offset = s.offset;
      }
    }

    // ---- detail: only events with progress (0 owned = blank, no read needed)
    const todo = events.filter(e => e.o > 0);
    let next = 0, failed = 0;
    const worker = async () => {
      while (true) {
        const k = next++; if (k >= todo.length) return;
        const e = todo[k];
        try { e.z = await detail(e.t, e.id); } catch (err) { failed++; e.z = null; e.err = 1; }
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    return { events, failed };

  }, { TYPES, CONCURRENCY, GRAPHQL_URL });

  // ---- compact record: [type, id, title, year, frontController, owned, total, zones]
  const rows = result.events.map(e => {
    const z = e.z ? e.z.map(p => `${p[0]}/${p[1]}`).join(',') : '';
    return [e.t, e.id, String(e.title || '').replace(/[\[\]|]/g, ' '), e.year, e.fc, e.o, e.n, z, e.err ? 1 : 0].join('|');
  });

  const payload = { at: new Date().toISOString(), n: rows.length, failed: result.failed, rows: rows.join(';') };
  console.log(`EVENT_PROGRESS_JSON ${JSON.stringify(payload)}`);
  console.log(`📊 Event progress: ${rows.length} events, ${result.failed} detail read(s) failed, ${Math.round((Date.now() - t0) / 1000)}s.`);
};
