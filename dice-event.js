// ================================================================
// 🎲 DICE EVENT (live + flashback): requests only, no clicking on the page
// ================================================================
// DICE_CONFIG = [{"id":535,"name":"Time","priority":1,"goal":"3(29650),4(29652)+"}]
//   sent by the trigger GAS only when the main switch is ON. Empty = nothing is played.
//   priority = activation order (0 comes first). Blank priority rows are not sent.
// GOAL: "4" finish zones 1-4 | "4(id,id)" finish 1-3, get these, stop | "4(id)+" these first, then finish zone 4.
//   Brackets in lower zones = those first. Favourites one at a time in your order, the rest random.
// Live: played only with a goal. Active flashback: played only with a goal, deactivated when the goal is done.
// One new free game per event per run. Never uses diamonds.
// A new game is started only with enough emeralds for all its spins above the floor (GAME_COST).
// A roll is made only if ALL remaining spins of the game (price read from the game) fit above the floor.
// One line per event at the end: DICE_JSON {...}
// ================================================================

module.exports = async function runDiceEvent(page) {

  const EMERALD_FLOOR = 100;
  const GAME_COST = 6;   // emeralds for one full game (3 spins x 2). The game shows the price only after starting.
  const BASE = process.env.LP_BASE || 'https://v3.g.ladypopular.com';
  const GRAPHQL_URL = `${BASE}/api/graphql/index.php`;
  const DIVIDER = '────────────────────────────────────────────────────────────────────────────────';

  const safeText = o => JSON.stringify(o).replace(/\[/g, '(').replace(/\]/g, ')');
  const arr = x => Array.isArray(x) ? x : (x ? [x] : []);


  // ==============================================================
  // 🧾 CONFIG + GOAL
  // ==============================================================
  function parseGoal(text) {
    const s = String(text || '').replace(/\s+/g, '');
    if (!s) return null;
    const finish = s.endsWith('+');
    const body = finish ? s.slice(0, -1) : s;
    const re = /(\d+)(\(([\d,]*)\))?(,|$)/y;
    const favs = {};
    let favMax = 0, bareMax = 0, pos = 0;
    while (pos < body.length) {
      re.lastIndex = pos;
      const m = re.exec(body);
      if (!m || Number(m[1]) < 1) return null;
      const zone = Number(m[1]);
      const ids = (m[3] || '').split(',').filter(Boolean).map(Number);
      if (ids.length) { favs[zone] = ids; favMax = Math.max(favMax, zone); }
      else bareMax = Math.max(bareMax, zone);
      pos = re.lastIndex;
    }
    const max = Math.max(favMax, bareMax);
    return max ? { favs, max, full: finish || bareMax === max } : null;
  }

  function parseConfig(raw) {
    raw = String(raw || '').trim();
    if (!raw) return [];
    let parsed;
    try { parsed = JSON.parse(raw); }
    catch (e) { console.log(`❌ DICE_CONFIG is not valid JSON: ${e.message}. Dice is off.`); return []; }
    const out = [];
    arr(Array.isArray(parsed) ? parsed : parsed && parsed.events).forEach(e => {
      const id = Number(e && e.id);
      if (!Number.isInteger(id) || id <= 0 || out.some(x => x.id === id)) return;
      const goal = parseGoal(e.goal);
      if (!goal) { console.log(`⚠️ Event ${id}: goal "${e.goal || ''}" is empty or not readable. Not played.`); return; }
      out.push({ id, name: e.name || '', priority: Number(e.priority) || 0, goal });
    });
    return out;
  }

  const rows = parseConfig(process.env.DICE_CONFIG);
  if (!rows.length) {
    console.log('🎲 Dice: no events with a goal (switched off or empty). Nothing to do.');
    return;
  }
  const rowOf = id => rows.find(r => r.id === Number(id)) || null;


  // ==============================================================
  // 🔑 REQUESTS
  // ==============================================================
  async function getAuthToken() {
    return await page.evaluate(() => {
      for (const key of ['token', 'authToken', 'auth_token', 'jwt', 'access_token', 'accessToken']) {
        const v = localStorage.getItem(key);
        if (v && v.length > 10) return v;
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

  async function gql(operationName, query, variables) {
    const token = await getAuthToken();
    const res = await page.evaluate(async ({ operationName, query, variables, token, url }) => {
      const headers = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 60000);
      try {
        const r = await fetch(url, {
          method: 'POST', headers, credentials: 'same-origin', signal: ctrl.signal,
          body: JSON.stringify({ operationName, query, variables, extensions: { clientLibrary: { name: '@apollo/client', version: '4.0.5' } } })
        });
        return await r.json();
      } finally { clearTimeout(timer); }
    }, { operationName, query, variables, token, url: GRAPHQL_URL });
    if (!res) throw new Error(`${operationName}: empty reply.`);
    if (res.errors) throw new Error(`${operationName}: ${safeText(res.errors).slice(0, 300)}`);
    return res.data;
  }

  async function eventsAjax(params) {
    return await page.evaluate(async ({ params, base }) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 60000);
      try {
        const r = await fetch(`${base}/ajax/events.php`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Requested-With': 'XMLHttpRequest' },
          body: new URLSearchParams(params), credentials: 'same-origin', signal: ctrl.signal
        });
        return await r.json();
      } finally { clearTimeout(timer); }
    }, { params, base: BASE });
  }

  const PRICE = 'credits emeralds dollars';
  const COMBOS = 'combinations{index dice{value} claimable claimed}';
  const ITEM = `id owned_amount item_pack_reward_type ${COMBOS}`;
  const ROLL_INFO = `roll_dice_info{free_tries price{${PRICE}}}`;
  const START_INFO = `start_game_info{free_game_timeleft price_start_game{${PRICE}}}`;
  const DICE_INFO = 'dice_info{index value freezed}';

  const EVENT_QUERY = `query DiceEventData($eventId: Int!){dice{EventInfo(eventId:$eventId){id title is_flashback can_be_played can_be_deactivated total_rewards_count{total owned} ${DICE_INFO} ${ROLL_INFO} ${START_INFO} zones_info{id name is_locked is_completed total_rewards_count{total owned} rewards{regular{${ITEM}} final{${ITEM}}}} zone_info{id active_item_info{id type} rewards{regular{${ITEM}} final{${ITEM}}}}}}}`;

  const START = `mutation EventDiceStartGame($eventId: Int, $zoneId: Int, $rewardId: Int, $rewardItemPackType: Int){dice{StartGameMutation(eventId:$eventId,zoneId:$zoneId,rewardId:$rewardId,rewardItemPackType:$rewardItemPackType){status message ${ROLL_INFO} ${START_INFO} zone_info{rewards{regular{${ITEM}} final{${ITEM}}}} lady_stats{emeralds credits}}}}`;

  const ROLL = `mutation EventDiceRoll($eventId: Int){dice{RollDiceMutation(eventId:$eventId){status message lady_stats{emeralds credits} current_combinations{index dice{value} claimable claimed} ${DICE_INFO} ${ROLL_INFO}}}}`;

  const FREEZE = `mutation EventDiceFreeze($eventId: Int, $diceId: Int, $freezeDice: Boolean){dice{FreezeDiceMutation(eventId:$eventId,diceId:$diceId,freezeDice:$freezeDice){status message ${DICE_INFO}}}}`;

  const CLAIM = `mutation EventDiceClaimCombination($eventId: Int, $combinationId: Int){dice{ClaimDiceMutation(eventId:$eventId,combinationId:$combinationId){status message is_zone_completed lady_stats{emeralds credits} rewards{regular{id owned_amount} event_final{id}}}}}`;

  const DEACTIVATE = 'mutation DeactivateEvent($eventId: Int!){globalevent{DeactivateEventMutation(eventId:$eventId){status message}}}';

  async function mutate(operationName, query, variables, field) {
    const data = await gql(operationName, query, variables);
    const m = data && data.dice && data.dice[field];
    if (!m || m.status !== 1) throw new Error(`STOP: ${field} failed. Status=${m && m.status}, message=${m && m.message}`);
    return m;
  }

  async function getStats() {
    const data = await gql('getLadyGlobalData', 'query getLadyGlobalData { main { LadyStatsInfo { emeralds credits } } }', {});
    const s = data && data.main && data.main.LadyStatsInfo;
    const emeralds = Number(s && s.emeralds), credits = Number(s && s.credits);
    if (!Number.isFinite(emeralds) || !Number.isFinite(credits)) throw new Error('Could not read emeralds / diamonds.');
    return { emeralds, credits };
  }

  async function readInfo(eventId) {
    const data = await gql('DiceEventData', EVENT_QUERY, { eventId });
    const info = data && data.dice && data.dice.EventInfo;
    if (!info || !Array.isArray(info.zones_info)) throw new Error(`Dice event ${eventId}: data missing.`);
    return info;
  }


  // ==============================================================
  // 🎯 GOAL LOGIC
  // ==============================================================
  const itemsOf = z => arr(z && z.rewards && z.rewards.regular).concat(arr(z && z.rewards && z.rewards.final));
  const owned = x => Number(x.owned_amount) > 0;

  const allOwned = info => {
    const t = info.total_rewards_count || {};
    return Number(t.total) > 0 && Number(t.owned) >= Number(t.total);
  };

  // candidates = what may be played next (null = goal done). inGoal = every item id still wanted.
  function makePlan(info, goal) {
    let candidates = null, zone = null;
    const inGoal = new Set();
    for (let i = 0; i < Math.min(goal.max, info.zones_info.length); i++) {
      const open = itemsOf(info.zones_info[i]).filter(x => !owned(x));
      const favOpen = (goal.favs[i + 1] || []).map(id => open.find(x => Number(x.id) === id)).filter(Boolean);
      const wanted = (i + 1 < goal.max || goal.full) ? open : favOpen;
      wanted.forEach(x => inGoal.add(Number(x.id)));
      if (!candidates && wanted.length) {
        candidates = favOpen.length ? [favOpen[0]] : wanted;
        zone = info.zones_info[i];
      }
    }
    return { candidates, zone, inGoal };
  }


  // ==============================================================
  // 🧮 ODDS: which dice to keep
  // ==============================================================
  const outcomeMemo = new Map();
  function outcomes(n) {
    if (outcomeMemo.has(n)) return outcomeMemo.get(n);
    const out = [];
    const fact = k => k <= 1 ? 1 : k * fact(k - 1);
    (function build(cur, from) {
      if (cur.length === n) {
        const c = {};
        cur.forEach(v => c[v] = (c[v] || 0) + 1);
        const ways = Object.values(c).reduce((w, k) => w / fact(k), fact(n));
        out.push([cur.slice(), ways / Math.pow(6, n)]);
        return;
      }
      for (let v = from; v <= 6; v++) { cur.push(v); build(cur, v); cur.pop(); }
    })([], 1);
    outcomeMemo.set(n, out);
    return out;
  }

  function contains(dice, combo) {
    const left = dice.slice();
    return combo.every(v => {
      const i = left.indexOf(v);
      if (i < 0) return false;
      left.splice(i, 1);
      return true;
    });
  }

  function subsets(dice) {
    const seen = new Map();
    for (let mask = 0; mask < (1 << dice.length); mask++) {
      const s = dice.filter((_, i) => mask & (1 << i)).sort();
      if (s.length < dice.length) seen.set(s.join(''), s);
    }
    return [...seen.values()];
  }

  // returns the dice indexes to freeze
  function bestFreeze(dice, targets, rolls) {
    const fMemo = new Map(), eMemo = new Map();
    const expect = (keep, r) => {
      const key = keep.join('') + '|' + r;
      if (!eMemo.has(key)) {
        eMemo.set(key, outcomes(5 - keep.length).reduce((s, [o, w]) => s + w * value(keep.concat(o).sort(), r - 1), 0));
      }
      return eMemo.get(key);
    };
    function value(d, r) {
      if (targets.some(t => contains(d, t))) return 1;
      if (r < 1) return 0;
      const key = d.join('') + '|' + r;
      if (!fMemo.has(key)) fMemo.set(key, Math.max(...subsets(d).map(k => expect(k, r))));
      return fMemo.get(key);
    }

    let best = null;
    for (const keep of subsets(dice.map(d => d.value))) {
      const chance = expect(keep, rolls);
      const left = keep.slice();
      const picked = [];
      // already frozen dice are used first, to send fewer requests
      dice.slice().sort((a, b) => Number(b.freezed) - Number(a.freezed)).forEach(d => {
        const i = left.indexOf(d.value);
        if (i >= 0) { left.splice(i, 1); picked.push(d.index); }
      });
      const changes = dice.filter(d => d.freezed !== picked.includes(d.index)).length;
      if (!best || chance > best.chance + 1e-9 || (Math.abs(chance - best.chance) <= 1e-9 && changes < best.changes)) {
        best = { chance, picked, changes };
      }
    }
    return best;
  }

  const comboValues = c => c.dice.map(d => Number(d.value));
  const scratchChance = c => outcomes(5).reduce((s, [o, w]) => s + (contains(o, comboValues(c)) ? w : 0), 0);


  // ==============================================================
  // 🎮 ONE GAME (rolls, freezes, claim)
  // ==============================================================
  // "free" must be stated by the game: a missing price is NOT treated as free
  const isFree = p => !!p && (Array.isArray(p) ? p.length === 0 : ['credits', 'emeralds', 'dollars'].every(k => !(Number(p[k]) > 0)));
  const emeraldPrice = p => !!p && Number(p.emeralds) > 0 && !(Number(p.credits) > 0) && !(Number(p.dollars) > 0);

  function checkStats(bal, ls, maxSpend, what) {
    const emeralds = Number(ls && ls.emeralds), credits = Number(ls && ls.credits);
    if (!Number.isFinite(emeralds) || !Number.isFinite(credits)) throw new Error(`STOP: no balance after ${what}.`);
    if (credits < bal.credits) throw new Error(`DIAMONDS WENT DOWN (${bal.credits} -> ${credits}) after ${what}. Stopping.`);
    if (emeralds < bal.emeralds - maxSpend) throw new Error(`STOP: more emeralds spent than expected after ${what}.`);
    bal.emeralds = emeralds;
    bal.credits = credits;
  }

  async function playGame(eventId, game, bal, rec) {
    for (let guard = 0; guard < 6; guard++) {

      const ready = game.combos.filter(c => c.claimable && !c.claimed)
        .sort((a, b) => scratchChance(a) - scratchChance(b));   // harder combo first

      if (ready.length) {
        const m = await mutate('EventDiceClaimCombination', CLAIM, { eventId, combinationId: ready[0].index }, 'ClaimDiceMutation');
        checkStats(bal, m.lady_stats, 0, 'claim');
        rec.claims++;
        console.log(`✅ Claimed combo ${comboValues(ready[0]).join('-')}.`);
        if (arr(m.rewards && m.rewards.regular).some(x => Number(x.owned_amount) > 0)) { rec.items++; console.log('🏆 Item completed.'); }
        if (m.is_zone_completed) console.log('🎉 Zone completed.');
        return;
      }

      if (game.tries < 1) { console.log('➡️ No spins left in this game.'); return; }
      if (!emeraldPrice(game.price)) { console.log('⏹️ The next roll is not priced in emeralds. Stopping.'); return; }
      const cost = Number(game.price.emeralds);
      const need = cost * game.tries;
      if (bal.emeralds - need < EMERALD_FLOOR) {
        console.log(`⏹️ Not rolling: ${game.tries} spin(s) need ${need} emeralds, have ${bal.emeralds}, floor ${EMERALD_FLOOR}.`);
        return;
      }

      if (game.dice.length === 5 && game.dice.every(d => d.value >= 1 && d.value <= 6)) {
        const targets = game.combos.filter(c => !c.claimed).map(comboValues);
        const best = bestFreeze(game.dice, targets, game.tries);
        for (const d of game.dice) {
          const want = best.picked.includes(d.index);
          if (d.freezed === want) continue;
          await mutate('EventDiceFreeze', FREEZE, { eventId, diceId: d.index, freezeDice: want }, 'FreezeDiceMutation');
          d.freezed = want;
        }
        console.log(`🧊 Keeping ${game.dice.filter(d => d.freezed).map(d => d.value).join(' ') || 'nothing'} | chance ${Math.round(best.chance * 100)} in 100`);
      }

      const m = await mutate('EventDiceRoll', ROLL, { eventId }, 'RollDiceMutation');
      const before = bal.emeralds;
      checkStats(bal, m.lady_stats, cost, 'a roll');
      rec.rolls++;
      rec.ems += Math.max(0, before - bal.emeralds);
      game.dice = arr(m.dice_info).map(d => ({ index: d.index, value: Number(d.value), freezed: d.freezed === true }));
      game.combos = arr(m.current_combinations);
      game.tries = Number(m.roll_dice_info && m.roll_dice_info.free_tries) || 0;
      game.price = m.roll_dice_info && m.roll_dice_info.price;
      console.log(`🎲 Rolled ${game.dice.map(d => d.value).join(' ')} | spins left ${game.tries} | emeralds ${bal.emeralds}`);
    }
  }


  // ==============================================================
  // ▶️ ONE EVENT: returns 'done' when the goal (or the whole event) is finished
  // ==============================================================
  const records = [];

  function summary(info, goal) {
    return info.zones_info.map((z, i) => {
      if (z.is_locked) return '';
      const items = itemsOf(z);
      const got = items.filter(owned).length;
      if (items.length && got === items.length) return '⭐';
      const ticks = (goal.favs[i + 1] || []).map(id => items.some(x => Number(x.id) === id && owned(x)) ? '✅' : '❌').join('');
      return `${got}/${items.length}${ticks ? ' ' + ticks : ''}`;
    });
  }

  async function playEvent(row) {
    const eventId = row.id;
    await page.goto(`${BASE}/events/dice.php?event_id=${eventId}`, { waitUntil: 'domcontentloaded', timeout: 60000 });

    let info = await readInfo(eventId);
    const rec = { at: new Date().toISOString(), event: eventId, name: info.title, live: !info.is_flashback, games: 0, rolls: 0, ems: 0, claims: 0, items: 0, zones: [], note: '' };
    records.push(rec);
    console.log(`🎲 ${info.title} (${eventId}) | flashback: ${info.is_flashback} | owned ${info.total_rewards_count.owned}/${info.total_rewards_count.total}`);

    try {
      const bal = await getStats();

      for (let turn = 0; turn < 2; turn++) {
        if (allOwned(info)) { console.log('⭐ Every item is owned. Nothing is clicked.'); return 'done'; }

        const plan = makePlan(info, row.goal);
        if (!plan.candidates) { console.log('✅ Your goal for this event is complete.'); return 'done'; }
        if (info.can_be_played !== true) { console.log('⏭️ The game says it cannot be played now.'); return; }

        const active = Number(info.zone_info && info.zone_info.active_item_info && info.zone_info.active_item_info.id) || 0;
        const activeItem = active ? itemsOf(info.zone_info).find(x => Number(x.id) === active) : null;
        const tries = Number(info.roll_dice_info && info.roll_dice_info.free_tries) || 0;
        const price = info.roll_dice_info && info.roll_dice_info.price;
        const claimable = !!activeItem && arr(activeItem.combinations).some(c => c.claimable && !c.claimed);
        const half = !!activeItem && tries > 0 && emeraldPrice(price);

        const current = () => ({
          combos: arr(activeItem.combinations),
          dice: arr(info.dice_info).map(d => ({ index: d.index, value: Number(d.value), freezed: d.freezed === true })),
          tries, price
        });

        const si = info.start_game_info || {};
        const freeReady = Number(si.free_game_timeleft) === 0 && isFree(si.price_start_game);
        const wantsActive = plan.candidates.some(x => Number(x.id) === active);

        if (claimable || (half && (wantsActive || (!freeReady && plan.inGoal.has(active))))) {
          console.log(`↩️ Continuing the open game on item ${active}.`);
          await playGame(eventId, current(), bal, rec);
          info = await readInfo(eventId);
          continue;
        }

        if (!freeReady) { console.log(`⏳ Free game in ${Math.ceil(Number(si.free_game_timeleft) / 60)} min.`); break; }
        if (rec.games >= 1) break;
        if (plan.zone.is_locked) { console.log('⏳ The next zone is still locked.'); break; }
        if (bal.emeralds - GAME_COST < EMERALD_FLOOR) {
          console.log(`⏹️ Not starting a game: need ${EMERALD_FLOOR + GAME_COST} emeralds, have ${bal.emeralds}.`);
          break;
        }

        // random pick, not the item just played if there is another one
        let pool = plan.candidates.filter(x => Number(x.id) !== active);
        if (!pool.length) pool = plan.candidates;
        const item = pool[Math.floor(Math.random() * pool.length)];

        console.log(`▶️ Starting a free game: zone "${plan.zone.name}", item ${item.id}.`);
        const m = await mutate('EventDiceStartGame', START, {
          eventId, zoneId: plan.zone.id, rewardId: item.id, rewardItemPackType: item.item_pack_reward_type
        }, 'StartGameMutation');
        checkStats(bal, m.lady_stats, 0, 'start game');
        rec.games++;

        const fresh = itemsOf(m.zone_info).find(x => Number(x.id) === Number(item.id));
        if (!fresh) throw new Error('STOP: the started item is missing from the reply.');
        await playGame(eventId, {
          combos: arr(fresh.combinations), dice: [],
          tries: Number(m.roll_dice_info && m.roll_dice_info.free_tries) || 0,
          price: m.roll_dice_info && m.roll_dice_info.price
        }, bal, rec);
        info = await readInfo(eventId);
      }

      if (allOwned(info) || !makePlan(info, row.goal).candidates) return 'done';

    } catch (e) {
      rec.note = String(e.message || e).slice(0, 200);
      throw e;
    } finally {
      rec.zones = summary(info, row.goal);
    }
  }


  // ==============================================================
  // 🧭 HEADER, DEACTIVATE, ACTIVATE
  // ==============================================================
  async function readHeader() {
    await page.goto(`${BASE}/guild.php`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    const header = await page.evaluate(() => {
      const root = document.querySelector('#header-events-container');
      if (!root) return null;
      return {
        banners: [...root.querySelectorAll('.header-event-banner')].map(li => ({
          id: Number(li.getAttribute('data-id')),
          isFb: li.getAttribute('data-is_flashback') === '1',
          type: ((li.className || '').match(/event-type-([a-z_]+)/) || [])[1] || ''
        })),
        emptyEventSlot: root.querySelectorAll('.header-banner-empty-flashback-js.event_types').length > 0
      };
    });
    if (!header) throw new Error('Could not read the events header.');
    return header;
  }

  async function deactivate(eventId) {
    const info = await readInfo(eventId);
    if (info.is_flashback !== true || info.can_be_deactivated !== true) {
      console.log('🔒 The game does not allow deactivating it (or it is already gone).');
      return false;
    }
    const before = await getStats();
    const data = await gql('DeactivateEvent', DEACTIVATE, { eventId });
    const m = data && data.globalevent && data.globalevent.DeactivateEventMutation;
    if (!m || m.status !== 1) { console.log(`⚠️ Deactivation refused. Status=${m && m.status}.`); return false; }
    const after = await getStats();
    if (after.credits < before.credits) throw new Error('DIAMONDS WENT DOWN during deactivation. Stopping.');
    console.log('🔚 Flashback deactivated.');
    return true;
  }

  async function activate() {
    const list = [];
    let offset = 0;
    for (let i = 0; i < 30; i++) {
      const j = await eventsAjax({ 'event_types[]': 'dice', ignore_won_rewards: 'false', type: 'loadMoreEvents', offset: String(offset), name: '' });
      const s = j && j.search_events;
      if (!s || !s.list) break;
      list.push(...s.list);
      if (!s.has_more || !s.list.length) break;
      offset = s.offset;
    }

    for (const row of rows.slice().sort((a, b) => a.priority - b.priority)) {
      const e = list.find(x => Number(x.id) === row.id);
      if (!e || e.is_flashback !== true || e.can_be_activated !== true || !isFree(e.activation_price)) continue;

      const info = await readInfo(row.id);
      if (allOwned(info) || !makePlan(info, row.goal).candidates) { console.log(`⏭️ "${e.title}": goal already complete.`); continue; }

      const before = await getStats();
      console.log(`🎯 Activating "${e.title}" (${row.id}).`);
      const act = await eventsAjax({ type: 'activateEvent', event_id: String(row.id) });
      if (!act || act.status !== 1) { console.log(`❌ Activation refused. Status=${act && act.status}.`); continue; }
      const after = await getStats();
      if (after.credits < before.credits) throw new Error('DIAMONDS WENT DOWN during activation. Stopping.');
      return row;
    }

    console.log('⏭️ No flashback of your rows can be activated.');
    return null;
  }


  // ==============================================================
  // 🚀 MAIN: live first, then flashback
  // ==============================================================
  const errors = [];

  async function livePart() {
    const header = await readHeader();
    for (const b of header.banners.filter(x => x.type === 'dice' && !x.isFb)) {
      console.log(DIVIDER);
      const row = rowOf(b.id);
      if (!row) { console.log(`⏭️ Live dice event ${b.id} has no goal. Not played.`); continue; }
      await playEvent(row);
    }
  }

  // returns true when it deactivated a flashback
  async function flashbackPart(allowDeactivate) {
    const header = await readHeader();
    const active = header.banners.find(x => x.type === 'dice' && x.isFb);
    let row;

    console.log(DIVIDER);
    if (active) {
      row = rowOf(active.id);
      if (!row) { console.log(`⏭️ Active dice flashback ${active.id} has no goal. Left as it is.`); return false; }
    } else {
      if (header.banners.some(x => x.isFb) || !header.emptyEventSlot) { console.log('⏭️ The flashback event slot is not free.'); return false; }
      row = await activate();
      if (!row) return false;
    }

    const result = await playEvent(row);
    return result === 'done' && allowDeactivate ? await deactivate(row.id) : false;
  }

  try {
    try { await livePart(); }
    catch (e) { console.log(`❌ Dice live part failed: ${e.message}`); errors.push(e); }

    try { if (await flashbackPart(true)) await flashbackPart(false); }
    catch (e) { console.log(`❌ Dice flashback part failed: ${e.message}`); errors.push(e); }
  } finally {
    records.forEach(r => console.log('DICE_JSON ' + JSON.stringify(r)));
  }

  console.log('🏁 Dice finished.');
  if (errors.length) throw errors[0];

};
