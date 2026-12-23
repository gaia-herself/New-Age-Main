// ================================================================
// 🃏 SOLITAIRE EVENT (live + flashback): requests only, no clicking on the page
// ================================================================
//
// 1) every live solitaire event in the header is played (whatever the sheet switch says)
// 2) every active solitaire flashback in the header is played (whatever the sheet switch says)
// 3) if there is no solitaire flashback and the flashback slot is empty:
//    the rows of your "Solitaire" sheet tab (env SOLITAIRE_CONFIG) are checked in priority order:
//    the first one that is free to activate and not finished (owned < total) is activated, then played.
//    No rows (main switch B1 off or tab empty) = nothing new is activated.
//    (another flashback type in the slot -> nothing)
//
// NEW: if every reward of the event is owned (owned >= total, or the game says the event is completed)
//      NOTHING is clicked, live or flashback. The count is read twice if needed; if it still cannot be
//      read, the event is skipped this run.
//
// Playing is COMPLETELY FREE. Never used: joker, card packs, paid open, paid new game, paid activation.
// Diamonds and emeralds are checked after every request, the run stops if they drop.
// Per run: play any chain that exists, open a free card (only when no price, timer 0, pile not empty,
// and the game is not finished), play the best chain, repeat up to MAX_OPENS_PER_RUN.
// Chain choice: tries every chain from the card we hold and keeps the best by:
//   1) most items finished  2) most reward-column cards removed  3) most table cards removed  (ties: longer chain)
// A finished deal is never played on (no takes), even if cards are left on the table.
// Free New Game: only when the timer is 0 AND (game finished OR pile empty). Confirmed working.
// One line per event at the end: SOLITAIRE_JSON {...}
// ================================================================

module.exports = async function runSolitaireEvent(page) {

  const MAX_OPENS_PER_RUN = 3;      // safety: free opens per event per run
  const MAX_TAKES_PER_RUN = 80;     // safety: takes per event per run
  const MAX_PRIORITY_ATTEMPTS = 5;  // NEW: if activations are refused, try at most this many rows

  const DIVIDER = '────────────────────────────────────────────────────────────────────────────────';
  const BASE = process.env.LP_BASE || 'https://v3.g.ladypopular.com';
  const GRAPHQL_URL = `${BASE}/api/graphql/index.php`;

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const safeText = obj => JSON.stringify(obj).replace(/\[/g, '(').replace(/\]/g, ')');


  // ==============================================================
  // 🧾 NEW: SOLITAIRE CONFIG (from your "Solitaire" sheet tab)
  // ==============================================================
  // SOLITAIRE_CONFIG = [{"id":542,"name":".."}, ...]  rows in priority order (an object {"events":[...]} also works).
  // Empty / unreadable = no rows (nothing new is activated).

  function parseSolitaireConfig(raw) {   // NEW

    raw = String(raw || '').trim();

    if (!raw) return [];

    let parsed;

    try {
      parsed = JSON.parse(raw);
    } catch (e) {
      console.log(`❌ SOLITAIRE_CONFIG is not valid JSON: ${e.message}. No activation rows.`);
      return [];
    }

    const arr = Array.isArray(parsed) ? parsed : (parsed && parsed.events);
    const out = [];

    (Array.isArray(arr) ? arr : []).forEach(e => {
      const id = Number(e && e.id);
      if (Number.isInteger(id) && id > 0 && !out.some(x => x.id === id)) out.push({ id, name: (e && e.name) || '' });
    });

    return out;

  }

  const rows = parseSolitaireConfig(process.env.SOLITAIRE_CONFIG);   // NEW

  console.log(`🧾 Solitaire sheet: ${rows.length} activation row(s)${rows.length === 0 ? ' | main switch looks OFF (no new activations)' : ''}`);


  // ==============================================================
  // 🧾 RECORD (one entry per event)
  // ==============================================================
  const records = new Map();
  function getRecord(eventId, title, isFb) {
    if (!records.has(eventId)) {
      records.set(eventId, { id: Number(eventId), title: String(title || ''), isFb: isFb === true, items: 0, takes: 0, opens: 0, resets: 0, zone: 0, note: '' });
    }
    return records.get(eventId);
  }
  function printRecords() {
    try {
      for (const r of records.values()) {
        if (!(r.items > 0 || r.takes > 0 || r.opens > 0 || r.resets > 0 || r.note)) continue;
        console.log('SOLITAIRE_JSON ' + safeText({
          at: new Date().toISOString(), event: r.id, name: r.title, live: !r.isFb,
          zone: r.zone, items: r.items, takes: r.takes, opens: r.opens, resets: r.resets, note: r.note
        }));
      }
    } catch (e) { /* the record must never break the run */ }
  }


  // ==============================================================
  // 🆓 "IS THIS ACTIVATION FREE?" (copied from blocks)
  // ==============================================================
  function isFreeActivation(e) {
    const p = e.activation_price;
    if (Array.isArray(p)) return p.length === 0;
    if (p && typeof p === 'object') return ['credits', 'emeralds', 'dollars'].every(k => !(Number(p[k]) > 0));
    return false;
  }


  // ==============================================================
  // 🔑 AUTH TOKEN + GRAPHQL HELPERS (copied from blocks)
  // ==============================================================
  async function getAuthToken() {
    return await page.evaluate(() => {
      const candidateKeys = ['token', 'authToken', 'auth_token', 'jwt', 'access_token', 'accessToken'];
      for (const key of candidateKeys) {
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
    return await page.evaluate(
      async ({ operationName, query, variables, token, url }) => {
        const headers = { 'Content-Type': 'application/json' };
        if (token) headers['Authorization'] = `Bearer ${token}`;
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 60000);
        try {
          const res = await fetch(url, {
            method: 'POST', headers, credentials: 'same-origin', signal: ctrl.signal,
            body: JSON.stringify({ operationName, query, variables, extensions: { clientLibrary: { name: '@apollo/client', version: '4.0.5' } } })
          });
          return await res.json();
        } finally { clearTimeout(timer); }
      },
      { operationName, query, variables, token, url: GRAPHQL_URL }
    );
  }

  function gqlCheck(res, label) {
    if (!res) throw new Error(`${label}: empty reply.`);
    if (res.errors) throw new Error(`${label}: GraphQL errors ${JSON.stringify(res.errors).slice(0, 300)}`);
    return res.data;
  }


  // ==============================================================
  // 📜 QUERIES (field names from your real captures)
  // ==============================================================
  const GAME = 'columns{cards has_reward hint id} last_card_down closed_cards_left ' +
    'open_card_info{price_open_card{credits emeralds dollars} time_left_until_free_open_card next_free_open_card_time} ' +
    'is_game_finished max_cards_in_columns';
  const RESET_INFO = 'reset_deck_info{free_game_timeleft next_free_game_time price_start_game{credits emeralds dollars}}';
  const STATS = 'lady_stats{emeralds credits dollars fashion_points}';

  const STATS_QUERY = 'query getLadyGlobalData { main { LadyStatsInfo { emeralds credits dollars fashion_points } } }';

  // trimmed version of the real "Solitaire" query (same operation name, same fields, fewer of them)
  const READ_QUERY =
    'query Solitaire($eventId: Int!){solitaire{EventInfo(eventId:$eventId){id title is_event_completed is_flashback can_be_played active_zone_id ' +
    'total_rewards_count{id total owned} ' + RESET_INFO + ' zone_info{id game{' + GAME + '}}}}}';

  const OPEN_QUERY =
    'mutation EventSolitaireOpenCard($eventId: Int!, $isJoker: Boolean!){solitaire{OpenCardMutation(eventId:$eventId,isJoker:$isJoker){' +
    'status message game{' + GAME + '} ' + STATS + '}}}';

  const TAKE_QUERY =
    'mutation EventSolitaireTakeCardDown($eventId: Int!, $column: Int!){solitaire{TakeCardDownMutation(eventId:$eventId,column:$column){' +
    'status message is_zone_completed is_event_completed rewards{regular{id} final{id}} ' +
    'zone_info{id game{' + GAME + '}} next_zone_info{id game{' + GAME + '}} ' + RESET_INFO + ' ' +
    'total_rewards_count{id total owned} ' + STATS + '}}}';

  const RESET_QUERY =
    'mutation EventSolitaireResetZone($eventId: Int!, $zoneId: Int!){solitaire{ResetZoneMutation(eventId:$eventId,zoneId:$zoneId){' +
    'status message zone_info{game{' + GAME + '}} ' + RESET_INFO + ' ' + STATS + '}}}';

  async function getStats() {
    const res = await runGraphQL({ operationName: 'getLadyGlobalData', query: STATS_QUERY, variables: {} });
    const data = gqlCheck(res, 'Stats read');
    const s = data && data.main && data.main.LadyStatsInfo;
    const emeralds = Number(s && s.emeralds);
    const credits = Number(s && s.credits);
    if (!Number.isFinite(emeralds) || !Number.isFinite(credits)) throw new Error('Could not read emeralds / diamonds from the game.');
    return { emeralds, credits };
  }


  // ==============================================================
  // 🧭 HEADER READER (copied from blocks)
  // ==============================================================
  async function readHeader() {
    await page.goto(`${BASE}/guild.php`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    const header = await page.evaluate(() => {
      const root = document.querySelector('#header-events-container');
      if (!root) return null;
      const banners = [...root.querySelectorAll('.header-event-banner')].map(li => {
        const m = (li.className || '').match(/event-type-([a-z_]+)/);
        const title = li.querySelector('.item-title');
        return {
          id: Number(li.getAttribute('data-id')),
          isFb: li.getAttribute('data-is_flashback') === '1',
          type: m ? m[1] : '',
          title: title ? title.textContent.trim() : ''
        };
      });
      const emptyEventSlot = root.querySelectorAll('.header-banner-empty-flashback-js.event_types').length > 0;
      return { banners, emptyEventSlot };
    });
    if (!header) throw new Error('Could not read the events header.');
    return header;
  }


  // ==============================================================
  // 🃏 CARDS + PLANNER
  // ==============================================================
  const RANKS = { A: 1, J: 11, Q: 12, K: 13 };
  const rankOf = c => (c && c[0] != null) ? (RANKS[c[0]] || parseInt(c[0], 10)) : null;
  // one up or down, K and A connect
  const adjacent = (a, b) => { const d = (a - b + 13) % 13; return d === 1 || d === 12; };

  // Tries every chain from the card we hold. Score = [items finished, reward-column cards removed, table cards removed].
  function planChain(game, holdCard) {
    const cols = game.columns.map(c => ({ id: c.id, reward: c.has_reward === true, cards: c.cards.map(rankOf) }));
    const start = rankOf(holdCard);
    if (start == null) return { path: [], score: [0, 0, 0] };
    const len = cols.map(c => c.cards.length);
    const memo = new Map();
    const better = (a, b) => { for (let i = 0; i < 3; i++) { if (a[i] !== b[i]) return a[i] > b[i]; } return false; };

    function best(hold) {
      const key = hold + '|' + len.join(',');
      if (memo.has(key)) return memo.get(key);
      let res = { score: [0, 0, 0], next: -1 };
      for (let i = 0; i < cols.length; i++) {
        if (len[i] === 0) continue;
        const top = cols[i].cards[len[i] - 1];
        if (!adjacent(top, hold)) continue;
        len[i]--;
        const finished = cols[i].reward && len[i] === 0 ? 1 : 0;
        const sub = best(top);
        len[i]++;
        const sc = [sub.score[0] + finished, sub.score[1] + (cols[i].reward ? 1 : 0), sub.score[2] + 1];
        if (res.next === -1 || better(sc, res.score)) res = { score: sc, next: i };
      }
      memo.set(key, res);
      return res;
    }

    const top = best(start);
    const path = [];
    let hold = start;
    for (;;) {
      const m = memo.get(hold + '|' + len.join(','));
      if (!m || m.next === -1) break;
      const i = m.next;
      path.push(cols[i].id);
      hold = cols[i].cards[len[i] - 1];
      len[i]--;
    }
    return { path, score: top.score };
  }

  const freeOpen = g => {
    const p = (g.open_card_info && g.open_card_info.price_open_card) || {};
    return !p.credits && !p.emeralds && !p.dollars &&
      g.open_card_info.time_left_until_free_open_card === 0 && g.closed_cards_left > 0;
  };


  // ==============================================================
  // 🔢 NEW: REWARD COUNT of ANY solitaire event (also one that is not active). Two tries, then null.
  // ==============================================================
  const OWNED_QUERY =
    'query Solitaire($eventId: Int!){solitaire{EventInfo(eventId:$eventId){id is_event_completed total_rewards_count{id total owned}}}}';

  async function readOwnedTotalWithRetry(eventId) {   // NEW
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const res = await runGraphQL({ operationName: 'Solitaire', query: OWNED_QUERY, variables: { eventId: Number(eventId) } });
        const ei = res && res.data && res.data.solitaire && res.data.solitaire.EventInfo;
        const trc = ei && ei.total_rewards_count;
        const owned = Number(trc && trc.owned);
        const total = Number(trc && trc.total);
        if (!res.errors && Number.isFinite(owned) && Number.isFinite(total)) return { owned, total, completed: ei.is_event_completed === true };
        console.log(`⚠️ Reward count read for event ${eventId} failed (try ${attempt} of 2): ${res && res.errors ? safeText(res.errors).slice(0, 200) : 'count missing in the reply'}`);
      } catch (e) {
        console.log(`⚠️ Reward count read for event ${eventId} failed (try ${attempt} of 2): ${e.message}`);
      }
      if (attempt < 2) await sleep(1500);
    }
    return null;
  }


  // ==============================================================
  // 🎮 PLAY ONE EVENT
  // ==============================================================
  async function playEvent(eventId, title) {

    await page.goto(`${BASE}/events/solitaire.php?event_id=${eventId}`, { waitUntil: 'domcontentloaded', timeout: 60000 });

    // NEW: the reward count must be readable. Everything owned = nothing is clicked. Unreadable after 2 tries = skip.
    const rc = await readOwnedTotalWithRetry(eventId);

    if (!rc) {
      console.log('🚫 Reward count could not be read after 2 tries. Skipping this event this run (nothing is clicked).');
      return;
    }

    if (rc.completed || (rc.total > 0 && rc.owned >= rc.total)) {
      console.log(`⭐ Event complete (${rc.owned}/${rc.total} rewards owned). Nothing is clicked.`);
      return;
    }

    const res = await runGraphQL({ operationName: 'Solitaire', query: READ_QUERY, variables: { eventId } });
    const data = gqlCheck(res, 'Solitaire event read');
    const info = data && data.solitaire && data.solitaire.EventInfo;
    if (!info || !info.zone_info || !info.zone_info.game) throw new Error('Solitaire event data is missing from the reply.');

    const rec = getRecord(eventId, info.title || title, info.is_flashback === true);
    const trc = info.total_rewards_count || {};
    console.log(`🃏 ${info.title || title} (${eventId}) | flashback: ${info.is_flashback} | can be played: ${info.can_be_played} | rewards owned ${trc.owned}/${trc.total}`);
    if (info.can_be_played !== true) { console.log('⏭️ The game says this event cannot be played right now. Skipping.'); return; }
    if (info.is_event_completed === true) { console.log('✅ Every reward of this event is collected. Nothing to do.'); return; }

    let zoneId = info.zone_info.id;
    let game = info.zone_info.game;
    let resetLeft = info.reset_deck_info ? info.reset_deck_info.free_game_timeleft : null;
    rec.zone = zoneId;

    const s0 = await getStats();
    let emeralds = s0.emeralds, credits = s0.credits;
    console.log(`🃏 Zone ${zoneId} | hold ${game.last_card_down && game.last_card_down.length ? game.last_card_down.join(' ') : 'nothing'} | pile ${game.closed_cards_left} | free new game in ${resetLeft}s | emeralds ${emeralds} | diamonds ${credits}`);

    const checkStats = ls => {
      if (!ls) throw new Error('STOP: a reply came without lady_stats, cannot check the balance.');
      if (Number(ls.credits) < credits) throw new Error(`DIAMONDS WENT DOWN (${credits} -> ${ls.credits}). Stopping.`);
      if (Number(ls.emeralds) < emeralds) throw new Error(`EMERALDS WENT DOWN (${emeralds} -> ${ls.emeralds}). Stopping.`);
      credits = Number(ls.credits); emeralds = Number(ls.emeralds);
    };

    async function playChain() {
      if (game.is_game_finished === true) return;   // finished deal: never take, go on to New Game
      const hold = game.last_card_down;
      if (!hold || !hold.length) return;
      const p = planChain(game, hold);
      if (!p.path.length) { console.log(`   No take from ${hold.join(' ')}.`); return; }
      console.log(`🎯 Plan: hold ${hold.join(' ')} -> columns ${p.path.join(', ')} | items ${p.score[0]}, reward-column cards ${p.score[1]}, table cards ${p.score[2]}`);

      for (const colId of p.path) {
        if (rec.takes >= MAX_TAKES_PER_RUN) { console.log('⏹️ Take limit reached for this run.'); return; }
        const col = game.columns.find(c => c.id === colId);
        const expect = col.cards[col.cards.length - 1];
        const r = await runGraphQL({ operationName: 'EventSolitaireTakeCardDown', query: TAKE_QUERY, variables: { eventId, column: colId } });
        const m = r && r.data && r.data.solitaire && r.data.solitaire.TakeCardDownMutation;
        if (r && r.errors) throw new Error('STOP: take errors ' + safeText(r.errors).slice(0, 200));
        if (!m || m.status !== 1) throw new Error('STOP: take failed ' + safeText(m).slice(0, 200));
        checkStats(m.lady_stats);
        rec.takes++;
        if (m.rewards) {
          const n = (m.rewards.regular ? m.rewards.regular.length : 0) + (m.rewards.final ? m.rewards.final.length : 0);
          if (n > 0) { rec.items += n; console.log(`   🏆 ${n} item(s) collected (column ${colId}).`); }
        }
        if (m.reset_deck_info) resetLeft = m.reset_deck_info.free_game_timeleft;
        if (m.is_event_completed === true) {   // NEW: the last reward is in, stop at once
          console.log('🎉 Every reward of the event is collected. Stopping.');
          return 'complete';
        }
        if (m.is_zone_completed && m.next_zone_info) {
          zoneId = m.next_zone_info.id; game = m.next_zone_info.game; rec.zone = zoneId;
          console.log(`🎉 Zone completed. Now in zone ${zoneId}.`);
          return;
        }
        game = m.zone_info.game;
        const lc = game.last_card_down;
        if (!lc || lc[0] !== expect[0] || lc[1] !== expect[1]) throw new Error('STOP: the card I hold is not the card I took.');
        if (game.is_game_finished === true) return;   // this take finished the deal: stop the chain
      }
    }

    // 1) any chain that already exists
    if (await playChain() === 'complete') return;   // CHANGED: stops when the event is complete

    // 2) free open, then chain
    for (let n = 0; n < MAX_OPENS_PER_RUN; n++) {
      // all items of this deal are collected, nothing more to win. Do not open.
      if (game.is_game_finished === true) {
        console.log('   Game finished (all items of this deal collected). Not opening. Waiting for New Game.');
        break;
      }
      if (!freeOpen(game)) {
        console.log(`   No free open now (pile ${game.closed_cards_left}, next free in ${game.open_card_info.time_left_until_free_open_card}s).`);
        break;
      }
      const r = await runGraphQL({ operationName: 'EventSolitaireOpenCard', query: OPEN_QUERY, variables: { eventId, isJoker: false } });
      const m = r && r.data && r.data.solitaire && r.data.solitaire.OpenCardMutation;
      if (r && r.errors) throw new Error('STOP: open errors ' + safeText(r.errors).slice(0, 200));
      if (!m || m.status !== 1) throw new Error('STOP: open failed ' + safeText(m).slice(0, 200));
      checkStats(m.lady_stats);
      game = m.game; rec.opens++;
      console.log(`🃏 Opened a free card: ${game.last_card_down.join(' ')} | pile ${game.closed_cards_left}`);
      if (await playChain() === 'complete') return;   // CHANGED
    }

    // 3) free New Game: timer 0 AND (game finished OR pile empty)   // CHANGED: always allowed (confirmed working)
    const ruleB = game.is_game_finished === true || game.closed_cards_left === 0;
    if (ruleB && resetLeft === 0) {
      const r = await runGraphQL({ operationName: 'EventSolitaireResetZone', query: RESET_QUERY, variables: { eventId, zoneId } });
      const m = r && r.data && r.data.solitaire && r.data.solitaire.ResetZoneMutation;
      if (r && r.errors) throw new Error('STOP: reset errors ' + safeText(r.errors).slice(0, 200));
      if (!m || m.status !== 1) throw new Error('STOP: reset failed ' + safeText(m).slice(0, 200));
      checkStats(m.lady_stats);   // stops the run if the "free" reset cost anything
      game = m.zone_info.game;
      resetLeft = m.reset_deck_info ? m.reset_deck_info.free_game_timeleft : resetLeft;
      rec.resets++;
      console.log('🔄 Free New Game used.');
      if (freeOpen(game)) {
        const r2 = await runGraphQL({ operationName: 'EventSolitaireOpenCard', query: OPEN_QUERY, variables: { eventId, isJoker: false } });
        const m2 = r2 && r2.data && r2.data.solitaire && r2.data.solitaire.OpenCardMutation;
        if (m2 && m2.status === 1) {
          checkStats(m2.lady_stats);
          game = m2.game; rec.opens++;
          console.log(`🃏 Opened a free card: ${game.last_card_down.join(' ')} | pile ${game.closed_cards_left}`);
          await playChain();
        }
      }
    } else if (ruleB) {
      console.log(`⏳ The game is finished or the pile is empty, the free New Game is ready in ${resetLeft}s.`);
    }
  }


  // ==============================================================
  // 🔓 ACTIVATE A SOLITAIRE FLASHBACK (slot must be empty)   // CHANGED (rows from the sheet)
  //   The rows of your "Solitaire" tab, in priority order: free to activate AND owned < total -> activate it.
  //   No rows = nothing is activated.
  // ==============================================================
  async function tryActivate() {

    if (rows.length === 0) {
      console.log('⏸️ No rows from the sheet (main switch B1 is OFF or the tab is empty). No new solitaire flashback is activated. The slot stays free.');
      return null;
    }

    const allEvents = await page.evaluate(async (base) => {
      const out = [];
      let offset = 0;
      for (let i = 0; i < 30; i++) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 60000);
        let j;
        try {
          const response = await fetch(`${base}/ajax/events.php`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Requested-With': 'XMLHttpRequest' },
            body: new URLSearchParams({ 'event_types[]': 'solitaire', 'ignore_won_rewards': 'false', type: 'loadMoreEvents', offset: String(offset), name: '' }),
            credentials: 'same-origin',
            signal: ctrl.signal
          });
          j = await response.json();
        } finally { clearTimeout(timer); }
        const list = (j.search_events && j.search_events.list) || [];
        list.forEach(e => out.push({
          id: e.id, title: e.title, is_flashback: e.is_flashback, can_be_activated: e.can_be_activated,
          activation_price: e.activation_price, is_completed: e.is_completed, rewards_count: e.rewards_count
        }));
        if (!(j.search_events && j.search_events.has_more) || !list.length) break;
        offset = j.search_events.offset;
        await new Promise(r => setTimeout(r, 500));
      }
      return out;
    }, BASE);

    console.log(`🔎 Solitaire events read: ${allEvents.length}`);

    const freeToActivate = e => e.is_flashback === true && e.can_be_activated === true && isFreeActivation(e);
    const finished = e => e.is_completed === true ||
      (e.rewards_count && Number(e.rewards_count.total) > 0 && Number(e.rewards_count.owned) >= Number(e.rewards_count.total));

    let ev = null;
    let tried = 0;

    for (const row of rows) {

      if (tried >= MAX_PRIORITY_ATTEMPTS) break;

      const e = allEvents.find(x => Number(x.id) === Number(row.id));

      if (!e) { console.log(`⏭️ Row event ${row.id}: not in the game's solitaire list. Skipping.`); continue; }
      if (!freeToActivate(e)) { console.log(`⏭️ Row event "${e.title}" (${row.id}): not free to activate right now. Skipping.`); continue; }
      if (finished(e)) { console.log(`⏭️ Row event "${e.title}" (${row.id}): all rewards owned. Skipping.`); continue; }

      // NEW: a second, direct read of the count before activating (unreadable = activate nothing)
      const rc = await readOwnedTotalWithRetry(row.id);

      if (!rc) {
        console.log(`⚠️ Could not read the reward count of "${e.title}" (${row.id}) after 2 tries. Activating nothing this run.`);
        return null;
      }

      if (rc.completed || (rc.total > 0 && rc.owned >= rc.total)) {
        console.log(`⏭️ Row event "${e.title}" (${row.id}): all rewards owned (${rc.owned}/${rc.total}). Skipping.`);
        continue;
      }

      tried++;
      console.log(`⭐ Row event "${e.title}" (${row.id}): ${rc.owned}/${rc.total} rewards owned. Activating it.`);
      ev = e;
      break;
    }

    if (!ev) {
      console.log('⏭️ None of your rows can be activated right now.');
      return null;
    }

    const before = await getStats();
    console.log(`🎯 Activating flashback "${ev.title}" (${ev.id}). Diamonds before: ${before.credits}`);

    const act = await page.evaluate(async ({ id, base }) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 60000);
      try {
        const response = await fetch(`${base}/ajax/events.php`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Requested-With': 'XMLHttpRequest' },
          body: new URLSearchParams({ type: 'activateEvent', event_id: String(id) }),
          credentials: 'same-origin',
          signal: ctrl.signal
        });
        return await response.json();
      } finally { clearTimeout(timer); }
    }, { id: Number(ev.id), base: BASE });

    if (!act || act.status !== 1) { console.log(`❌ Activation refused. Status=${act && act.status}.`); return null; }

    const after = await getStats();
    if (after.credits < before.credits) throw new Error(`Diamonds went down during activation (${before.credits} -> ${after.credits}). Stopping.`);

    console.log(`✅ Flashback activated. Diamonds after: ${after.credits} (no change)`);
    return { id: Number(ev.id), title: ev.title };
  }


  // ==============================================================
  // 🚀 MAIN
  // ==============================================================
  let curId = null;
  try {

    const header = await readHeader();
    const banners = header.banners.filter(b => b.type === 'solitaire');
    const liveEvents = banners.filter(b => !b.isFb);
    const fbEvents = banners.filter(b => b.isFb);

    console.log(`🃏 Solitaire: ${liveEvents.length} live event(s), ${fbEvents.length} active flashback(s) in the header.`);

    for (const b of liveEvents) {
      console.log(DIVIDER);
      console.log(`📺 Live solitaire event "${b.title}" (${b.id}). Playing it.`);
      curId = b.id;
      await playEvent(b.id, b.title);
    }

    for (const b of fbEvents) {
      console.log(DIVIDER);
      console.log(`📺 Active solitaire flashback "${b.title}" (${b.id}). Playing it.`);
      curId = b.id;
      await playEvent(b.id, b.title);
    }

    if (fbEvents.length === 0 && rows.length === 0) {   // CHANGED: nothing could ever be activated

      console.log(DIVIDER);
      console.log('⏸️ Solitaire flashback activation is switched OFF (no rows from the sheet). Nothing is activated.');

    } else if (fbEvents.length === 0) {

      console.log(DIVIDER);
      const h = await readHeader();

      if (h.banners.some(b => b.isFb)) {
        console.log('⏭️ Another flashback (not solitaire) is in the slot. Nothing is activated.');
      } else if (!h.emptyEventSlot) {
        console.log('⏭️ No empty flashback event slot is showing. Nothing is activated.');
      } else {
        console.log('🔎 The flashback slot is empty. Looking for a solitaire flashback of your rows to activate...');
        const act = await tryActivate();
        if (act) {
          console.log(DIVIDER);
          curId = act.id;
          await playEvent(act.id, act.title);
        }
      }
    }

    console.log(DIVIDER);
    console.log('🏁 Solitaire finished.');

  } catch (e) {
    if (curId !== null && records.has(curId)) records.get(curId).note = String(e && e.message || e).slice(0, 200);
    throw e;
  } finally {
    printRecords();
  }

};
