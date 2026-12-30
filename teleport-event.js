// ================================================================
// 🚀 TELEPORT EVENT (live + flashback) in ONE file
// Order: live first, then flashback. Each part is isolated: if one fails,
// the other still runs, and the error is thrown at the very end.
//
// Settings come from your sheet (Teleport tab) through env TELEPORT_CONFIG:
//   {"live_without_row":false,"events":[{"id":575,"name":"..","zones":[3,1,5]}]}
//   events = rows in priority order (empty when the main switch B1 is OFF)
//   live_without_row = sheet B2
//   Empty / unreadable config = B1 off and B2 off.
//
// LIVE event
//   with a row      -> your zones in your order (zones not listed are never entered)
//   no row, B2 ON   -> final-reward ranking
//   no row, B2 OFF  -> not played
// FLASHBACK
//   already active, with a row -> your zones in your order; all listed zones done -> deactivated
//   already active, no row (or B1 off) -> final-reward ranking
//   slot empty -> only when rows exist: activate the first free event of your rows (priority order)
//                 that still has an unfinished listed zone. Events with no row are never activated.
//   NEW: a flashback is activated only from 1:00 up to 3:30 AM IST (summer and winter). Outside that
//   time the slot stays empty. This gives the most free zone entries.
//   "nothing more to get" check and the second pass (after a deactivation) are kept.
//   A zone that is already active is always continued.
// Zone numbers = positions in the game's zone list (1 = first).
//
// NEW safety: before EVERY click at least 3 emeralds must be left. After every click the emeralds
// and diamonds come from the game's reply; diamonds must never drop (checked on clicks and zone entry).
// NEW (Phase I): among the cells around the chosen hint, click the one that touches the most hints.
// Random only on a tie.
// Server: process.env.LP_BASE (set by mspc.js after login).
// ================================================================

module.exports = async function runTeleportEvent(page) {

  const BASE = process.env.LP_BASE || 'https://v3.g.ladypopular.com';

  const MAX_PRIORITY_ATTEMPTS = 5;
  const DEACTIVATE_MARGIN_SECONDS = 300;   // nothing-more-to-get margin (5 minutes)
  const MIN_EMERALDS_PER_CLICK = 3;        // NEW: a click needs at least this many emeralds left
  const ACTIVATE_FROM_IST = 1 * 60;        // NEW: 1:00 AM IST (in minutes after midnight)
  const ACTIVATE_UNTIL_IST = 3 * 60 + 30;  // NEW: 3:30 AM IST (not included)

  // Priority order of final reward types (best first). Anything not listed ranks last.
  const FINAL_PRIORITY = [
    'clothes',
    'appearance',
    'pet',
    'car',
    'background',
    'boyfriend_clothes',
    'boyfriend_appearance'
  ];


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
  // 🧾 TELEPORT CONFIG (from your sheet)
  // ==============================================================

  function parseTeleportConfig(raw) {

    const empty = { liveWithoutRow: false, events: [] };

    raw = String(raw || '').trim();

    if (!raw) return empty;

    let parsed;

    try {
      parsed = JSON.parse(raw);
    } catch (e) {
      console.log(`❌ TELEPORT_CONFIG is not valid JSON: ${e.message}. Treated as switched off.`);
      return empty;
    }

    const arr = Array.isArray(parsed) ? parsed : (parsed && parsed.events);
    const liveWithoutRow = !!(parsed && !Array.isArray(parsed) && parsed.live_without_row === true);
    const events = [];

    (Array.isArray(arr) ? arr : []).forEach(e => {

      const id = Number(e && e.id);

      const zonesRaw = Array.isArray(e && e.zones)
        ? e.zones
        : String((e && e.zones) || '').split(',');

      const zones = [];

      zonesRaw.map(z => Number(String(z).trim())).forEach(z => {
        if (Number.isInteger(z) && z >= 1 && !zones.includes(z)) zones.push(z);
      });

      if (!Number.isInteger(id) || id <= 0 || zones.length === 0) return;

      events.push({ id, name: (e && e.name) || '', zones });

    });

    return { liveWithoutRow, events };

  }

  const cfg = parseTeleportConfig(process.env.TELEPORT_CONFIG);

  console.log(
    `🧾 Teleport sheet: ${cfg.events.length} row(s) sent | live without a row (B2): ${cfg.liveWithoutRow ? 'ON' : 'OFF'}` +
    (cfg.events.length === 0 ? ' | main switch looks OFF (no rows)' : '')
  );

  const rowOf = id => cfg.events.find(e => e.id === Number(id)) || null;


  // ==============================================================
  // 🆓 "IS THIS ACTIVATION FREE?" CHECK
  // ==============================================================

  function isFreeActivation(e) {

    const p = e.activation_price;

    if (Array.isArray(p)) {
      return p.length === 0;
    }

    if (p && typeof p === 'object') {
      return ['credits', 'emeralds', 'dollars'].every(k => !(Number(p[k]) > 0));
    }

    return false;

  }


  // ==============================================================
  // 🔑 AUTH TOKEN + GRAPHQL HELPERS
  // ==============================================================

  async function getAuthToken() {
    return await page.evaluate(() => {
      const candidateKeys = ['token', 'authToken', 'auth_token', 'jwt', 'access_token', 'accessToken'];
      for (const key of candidateKeys) {
        const val = localStorage.getItem(key);
        if (val && val.length > 10) return val;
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

        const res = await fetch(
          url,
          {
            method: 'POST',
            headers,
            credentials: 'same-origin',
            body: JSON.stringify({
              operationName,
              query,
              variables,
              extensions: { clientLibrary: { name: '@apollo/client', version: '4.0.5' } }
            })
          }
        );

        return await res.json();

      },
      { operationName, query, variables, token, url: `${BASE}/api/graphql/index.php` }
    );

  }


  // ==============================================================
  // 💎 EMERALD / DIAMOND READERS
  // ==============================================================

  const STATS_QUERY = `query getLadyGlobalData {
  main {
    LadyStatsInfo {
      emeralds
      credits
      dollars
      fashion_points
    }
  }
}`;

  // NEW: emeralds and diamonds together
  async function getStats() {

    const res = await runGraphQL({
      operationName: 'getLadyGlobalData',
      query: STATS_QUERY,
      variables: {}
    });

    if (res?.errors) {
      throw new Error(`Stats read returned errors: ${JSON.stringify(res.errors)}`);
    }

    const s = res?.data?.main?.LadyStatsInfo;
    const emeralds = Number(s?.emeralds);
    const credits = Number(s?.credits);

    if (!Number.isFinite(emeralds) || !Number.isFinite(credits)) {
      throw new Error('Could not read emeralds / diamonds from the game.');
    }

    return { emeralds, credits };

  }

  async function getDiamonds() {

    const st = await getStats();   // CHANGED: uses getStats

    return st.credits;

  }


  // ==============================================================
  // 📜 GRAPHQL QUERY / MUTATION STRINGS
  // ==============================================================

  const TELEPORT_EVENT_INFO_QUERY = `query Teleport($eventId: Int!) {
  teleport {
    EventInfo(eventId: $eventId) {
      id
      title
      icon
      type
      total_rewards_count {
        ...EventsTotalRewardsCount
        __typename
      }
      timeleft
      next_free_game_time
      is_event_completed
      active_zone_id
      final_rewards {
        event_final {
          ...EventsRewards
          __typename
        }
        __typename
      }
      zone_info {
        id
        name
        map {
          flag
          pending
          is_opened
          __typename
        }
        unlock_after_completed_zones_count
        zone_active_until_time
        zone_active_time_cooldown
        open_square_info {
          emerald_tries_amount
          max_emerald_tries_amount
          timeleft_until_next_try
          open_square_price_emeralds
          open_square_price_credits
          __typename
        }
        background_id
        __typename
      }
      zones_info {
        id
        name
        is_boyfriend_zone
        is_locked
        is_completed
        is_active
        unlock_after_completed_zones_count
        rewards {
          final {
            ...EventsRewards
            __typename
          }
          regular {
            ...EventsRewards
            __typename
          }
          event_final {
            ...EventsRewards
            __typename
          }
          __typename
        }
        total_rewards_count {
          ...EventsTotalRewardsCount
          __typename
        }
        background_id
        __typename
      }
      price_enter_zone {
        emeralds
        credits
        dollars
        __typename
      }
      is_tutorial_flashback
      is_flashback
      is_favourite
      can_be_deactivated
      can_be_activated
      can_be_played
      activation_duration
      activation_price {
        credits
        emeralds
        dollars
        __typename
      }
      __typename
    }
    __typename
  }
}

fragment EventsRewards on EventRewards {
  color
  colors
  default_color
  fashion_points
  html_image
  html_indexes
  num
  modelref
  remove_body_parts_flag
  flags
  id
  name
  amount
  item_type
  owned_amount
  thumb
  tooltip
  energy_type
  type
  price
  currency
  status
  total_amount
  zone_id
  reward_type
  type_name
  item_pack_reward_type
  __typename
}

fragment EventsTotalRewardsCount on EventRewardsTotalCount {
  id
  total
  owned
  __typename
}`;

  const ENTER_ZONE_MUTATION = `mutation EventTeleportEnterZone($eventId: Int, $zoneId: Int) {
  teleport {
    EnterZoneMutation(eventId: $eventId, zoneId: $zoneId) {
      status
      message
      show_credits
      next_free_game_time
      lady_stats {
        emeralds
        credits
        dollars
        fashion_points
        __typename
      }
      zone_info {
        id
        name
        map {
          flag
          pending
          is_opened
          __typename
        }
        unlock_after_completed_zones_count
        zone_active_until_time
        zone_active_time_cooldown
        open_square_info {
          emerald_tries_amount
          max_emerald_tries_amount
          timeleft_until_next_try
          open_square_price_emeralds
          open_square_price_credits
          __typename
        }
        background_id
        __typename
      }
      notifications {
        vip_gift_to_claim
        __typename
      }
      __typename
    }
    __typename
  }
}`;

  const OPEN_GRID_BOX_MUTATION = `mutation EventTeleportOpenGridBox($eventId: Int, $zoneId: Int, $positionX: Int, $positionY: Int) {
  teleport {
    OpenGridBoxMutation(
      eventId: $eventId
      zoneId: $zoneId
      positionX: $positionX
      positionY: $positionY
    ) {
      status
      message
      lady_stats {
        emeralds
        credits
      }
      zone_info {
        id
        map {
          flag
          pending
          is_opened
        }
        open_square_info {
          emerald_tries_amount
        }
        is_completed
      }
    }
  }
}`;

  const DEACTIVATE_EVENT_MUTATION = `mutation DeactivateEvent($eventId: Int!) {
  globalevent {
    DeactivateEventMutation(eventId: $eventId) {
      status
      message
    }
  }
}`;

  const ZONES_ONLY_QUERY = `query Teleport($eventId: Int!) {
  teleport {
    EventInfo(eventId: $eventId) {
      id
      zones_info {
        id
        is_completed
      }
    }
  }
}`;

  function fmtDuration(totalSeconds) {
    const s = Math.max(0, Math.floor(totalSeconds));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    return `${h}h ${m}m`;
  }

  // Read-only read of one event's zones (works for events that are not active).
  // Tries once more if the first read fails. Returns the zones list, or null after 2 failed tries.
  async function readZonesWithRetry(id) {

    for (let attempt = 1; attempt <= 2; attempt++) {

      try {

        const res = await runGraphQL({
          operationName: 'Teleport',
          query: ZONES_ONLY_QUERY,
          variables: { eventId: Number(id) }
        });

        const zones = res?.data?.teleport?.EventInfo?.zones_info;

        if (!res?.errors && Array.isArray(zones)) {
          return zones;
        }

        console.log(`⚠️ Zone read for event ${id} failed (try ${attempt} of 2): ${res?.errors ? JSON.stringify(res.errors).slice(0, 200) : 'zones missing in the reply'}`);

      } catch (error) {

        console.log(`⚠️ Zone read for event ${id} failed (try ${attempt} of 2): ${error.message}`);

      }

    }

    return null;

  }


  // ==============================================================
  // 🎯 ZONE CHOICE (shared by live and flashback)
  // ==============================================================

  // Your list -> { listed: [{pos,id,name,done,locked}], pick, status }
  //   status 'pick' (pick is set) | 'done' (all listed zones finished) | 'waiting' (unfinished ones are locked) | 'none' (no listed zone exists)
  function selectFromRow(zonesInfo, row, tag) {

    const listed = [];

    row.zones.forEach(pos => {

      const z = zonesInfo[pos - 1];

      if (!z) {
        console.log(`⚠️ [${tag}] Zone number ${pos} does not exist in this event. Ignored.`);
        return;
      }

      listed.push({ pos, id: z.id, name: z.name, done: z.is_completed === true, locked: z.is_locked === true });

    });

    if (listed.length === 0) return { listed, pick: null, status: 'none' };

    const pick = listed.find(m => !m.done && !m.locked) || null;

    if (pick) return { listed, pick, status: 'pick' };

    if (listed.every(m => m.done)) return { listed, pick: null, status: 'done' };

    return { listed, pick: null, status: 'waiting' };

  }

  // Final-reward ranking over the uncompleted zones (ties keep the game's order)
  function pickByRanking(zonesInfo) {

    const uncompleted = zonesInfo
      .filter(z => z.is_completed === false)
      .map(z => {
        const f = z.rewards && z.rewards.final;
        const finals = Array.isArray(f) ? f : (f ? [f] : []);

        let rank = FINAL_PRIORITY.length;
        let finalType = 'none';
        for (const x of finals) {
          const r = FINAL_PRIORITY.indexOf(x && x.type);
          if (r !== -1 && r < rank) { rank = r; finalType = x.type; }
        }

        return { id: z.id, name: z.name, rank, finalType };
      });

    if (uncompleted.length === 0) return { uncompleted, chosen: null };

    const chosen = uncompleted.reduce(
      (best, z) => (z.rank < best.rank ? z : best),
      uncompleted[0]
    );

    return { uncompleted, chosen };

  }

  async function enterZone(eventId, zone, tag, stepName) {

    console.log(`🎯 [${tag}] ${stepName}: activating zone: ${zone.name} (ID ${zone.id})`);

    const diamondsBefore = await getDiamonds();   // NEW: diamond guard around the zone entry

    let enterResponse;

    try {

      enterResponse = await runGraphQL({
        operationName: 'EventTeleportEnterZone',
        query: ENTER_ZONE_MUTATION,
        variables: { eventId, zoneId: zone.id }
      });

    } catch (error) {

      console.log(`❌ [${tag}] Zone activation request failed: ${error.message}`);
      throw error;

    }

    if (enterResponse?.errors) {

      console.log(`❌ [${tag}] GraphQL returned errors: ${JSON.stringify(enterResponse.errors)}`);

      throw new Error('GraphQL EnterZoneMutation returned errors.');

    }

    const enterStatus = enterResponse?.data?.teleport?.EnterZoneMutation?.status;

    if (enterStatus !== 1) {

      console.log(
        `❌ [${tag}] Zone activation failed. Status=${enterStatus}, message=${enterResponse?.data?.teleport?.EnterZoneMutation?.message}`
      );

      throw new Error(`Failed to enter zone "${zone.name}" (ID ${zone.id}). Status: ${enterStatus}`);

    }

    // NEW: diamonds must not have gone down
    const diamondsAfter = await getDiamonds();

    if (diamondsAfter < diamondsBefore) {
      throw new Error(`DIAMONDS WENT DOWN on zone entry (${diamondsBefore} -> ${diamondsAfter}). Stopping everything.`);
    }

    console.log(`✅ [${tag}] Zone "${zone.name}" activated successfully. Diamonds ${diamondsAfter} (no change).`);

  }


  // ==============================================================
  // 🎮 PLAY LOGIC (your solver, shared by live and flashback)
  // ==============================================================

  async function playTeleportGame(teleportUrl, eventId, tag) {

    const P = `[${tag}]`;

    console.log(`🌐 ${P} Navigating to teleport event page...`);
    await page.goto(teleportUrl, { waitUntil: 'domcontentloaded' });

    // A click costs emeralds, so with fewer than 3 emeralds nothing is played.
    const emeraldText = await page.textContent('#player-emeralds');
    const emeraldsOnPage = parseInt(emeraldText.replace(/\D/g, ''), 10);
    console.log(`💎 ${P} Emeralds:`, emeraldsOnPage);
    if (emeraldsOnPage < MIN_EMERALDS_PER_CLICK) {   // CHANGED: uses the constant
      console.log(`➡️ ${P} Not enough emeralds. Exiting.`);
      return;
    }

    const stateResponse = await runGraphQL({
      operationName: 'Teleport',
      query: TELEPORT_EVENT_INFO_QUERY,
      variables: { eventId }
    });
    const zoneInfo = stateResponse?.data?.teleport?.EventInfo?.zone_info;
    if (stateResponse?.errors || !zoneInfo || !Array.isArray(zoneInfo.map)) {
      throw new Error('Could not read the zone state from the game.');
    }

    const zoneId = zoneInfo.id;
    let currentMap = zoneInfo.map;
    let tries = Number(zoneInfo.open_square_info?.emerald_tries_amount);
    if (!Number.isFinite(tries)) throw new Error('Could not read the number of tries.');

    console.log(`🎲 ${P} Initial tries:`, tries);
    if (tries === 0) {
      console.log(`➡️ ${P} No tries available. Exiting.`);
      return;
    }

    // NEW: running emerald count and the starting diamond count (from the game, not the page text)
    const startStats = await getStats();
    let emeralds = startStats.emeralds;
    const diamondsStart = startStats.credits;
    let stopForEmeralds = false;

    console.log(`💎 ${P} Emeralds ${emeralds} | diamonds ${diamondsStart}`);

    // game flag: 4 untouched | 2 hint | 1 reward | 0 empty | 3 block (miss)
    const FLAG_TYPE = { 4: 'untouched', 2: 'hint', 1: 'reward', 0: 'empty', 3: 'block' };

    const mapToGrid = (map) => {
      if (map.length !== 10 || map.some(row => row.length !== 10)) {
        throw new Error('Unexpected grid size (expected 10 x 10).');
      }
      const cells = [];
      map.forEach((row, i) => row.forEach((cell, j) => {
        const t = FLAG_TYPE[cell.flag];
        if (!t) throw new Error(`Unknown cell flag ${cell.flag} at row ${i + 1}, column ${j + 1}.`);
        cells.push({ idx: i * 10 + j + 1, type: t });
      }));
      return cells;
    };

    const openCell = async ([r, c]) => {

      // NEW: at least 3 emeralds must be left before every click
      if (emeralds < MIN_EMERALDS_PER_CLICK) {
        console.log(`⏹️ ${P} Only ${emeralds} emeralds. Stopping. The zone stays active, the next run continues.`);
        stopForEmeralds = true;
        return;
      }

      const res = await runGraphQL({
        operationName: 'EventTeleportOpenGridBox',
        query: OPEN_GRID_BOX_MUTATION,
        variables: { eventId, zoneId, positionX: r - 1, positionY: c - 1 }
      });

      if (res?.errors) {
        throw new Error(`Open cell returned errors: ${JSON.stringify(res.errors)}`);
      }

      const m = res?.data?.teleport?.OpenGridBoxMutation;
      if (!m || m.status !== 1) {
        throw new Error(`Open cell failed. Status=${m?.status}, message=${m?.message}`);
      }

      // NEW: emeralds and diamonds come from the game's reply; no numbers = stop
      const newEmeralds = Number(m.lady_stats?.emeralds);
      const newCredits = Number(m.lady_stats?.credits);

      if (!Number.isFinite(newEmeralds) || !Number.isFinite(newCredits)) {
        throw new Error('The click reply has no emeralds / diamonds. Stopping.');
      }

      if (newCredits < diamondsStart) {
        throw new Error(`DIAMONDS WENT DOWN (${diamondsStart} -> ${newCredits}) after a click. Stopping everything.`);
      }

      emeralds = newEmeralds;

      currentMap = m.zone_info.map;
      tries = Number(m.zone_info.open_square_info.emerald_tries_amount);
      if (!Number.isFinite(tries)) throw new Error('Could not read the number of tries after the click.');

      if (m.zone_info.is_completed) {
        console.log(`🏆 ${P} Zone completed.`);
        tries = 0;
      }
    };

    const getCoords = idx => [Math.floor((idx - 1) / 10) + 1, ((idx - 1) % 10) + 1];
    const getNeighbors = (r, c) => {
      const n = [];
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const rr = r + dr, cc = c + dc;
          if (rr >= 1 && rr <= 10 && cc >= 1 && cc <= 10) n.push([rr, cc]);
        }
      }
      return n;
    };
    const key = ([r, c]) => `${r},${c}`;
    const randomPick = arr => arr[Math.floor(Math.random() * arr.length)];

    while (tries > 0 && !stopForEmeralds) {   // CHANGED: stops when emeralds run low
      const grid = mapToGrid(currentMap);

      const sets = { block: [], reward: [], empty: [], hint: [], untouched: [] };
      grid.forEach(c => {
        const [r, c0] = getCoords(c.idx);
        sets[c.type].push([r, c0]);
      });

      const toMap = arr => new Set(arr.map(key));
      const blockSet = toMap(sets.block);
      const rewardSet = toMap(sets.reward);
      const emptySet = toMap(sets.empty);
      const hintSet = toMap(sets.hint);
      const untouchedSet = toMap(sets.untouched);

      const bigBlock = new Set();
      blockSet.forEach(k => {
        const [r, c0] = k.split(',').map(Number);
        getNeighbors(r, c0).forEach(nn => bigBlock.add(key(nn)));
      });
      blockSet.forEach(b => bigBlock.add(b));
      rewardSet.forEach(r0 => bigBlock.delete(r0));
      emptySet.forEach(e0 => bigBlock.delete(e0));

      const sacrificialHint = new Set([...hintSet].filter(h => bigBlock.has(h)));
      const laggingHint = new Set([...hintSet].filter(h => !bigBlock.has(h)));
      const qualifiedUntouch = new Set([...untouchedSet].filter(u => !bigBlock.has(u)));
      const highProb = new Set([...laggingHint, ...qualifiedUntouch]);

      const totalCheck = bigBlock.size + rewardSet.size + emptySet.size + laggingHint.size + qualifiedUntouch.size;
      const altCheck = bigBlock.size + rewardSet.size + emptySet.size + highProb.size;
      console.log(`🧪 ${P} Grid validation:`, totalCheck === 100, altCheck === 100);

      let clicked = false;

      // Phase 0: until a blocked cell is found, probe the four standard cells
      if (blockSet.size === 0) {
        const probeCells = [[2, 2], [2, 9], [9, 2], [9, 9]]
          .filter(p => untouchedSet.has(key(p)) || hintSet.has(key(p)));
        if (probeCells.length > 0) {
          const tk = randomPick(probeCells);
          console.log(`🔎 ${P} Phase 0 probe click:`, tk);
          await openCell(tk);
          clicked = true;
        }
      }

      // Phase I: Hint-driven click
      const hintArr = [...hintSet];
      if (!clicked && hintArr.length > 0) {
        let minMark = Infinity, hingeList = [];
        hintArr.forEach(hk => {
          const [hr, hc] = hk.split(',').map(Number);
          const marks = getNeighbors(hr, hc).filter(nk => highProb.has(key(nk))).length;
          if (marks <= minMark) {
            if (marks < minMark) hingeList = [];
            minMark = marks;
            hingeList.push({ cell: hk, marks });
          }
        });

        if (minMark <= 3 && hingeList.length) {
          const sac = hingeList.filter(h => sacrificialHint.has(h.cell));
          const chosenH = randomPick(sac.length ? sac : hingeList);
          const [hr, hc] = chosenH.cell.split(',').map(Number);
          const targetNeighbors = getNeighbors(hr, hc).filter(nk => highProb.has(key(nk)));

          if (targetNeighbors.length) {
            // CHANGED: same candidates as before (the chosen hint itself is left out when there are others)
            let pool = targetNeighbors;
            if (targetNeighbors.length > 1 && !sacrificialHint.has(chosenH.cell)) {
              const others = targetNeighbors.filter(t => key(t) !== chosenH.cell);
              if (others.length) pool = others;
            }

            // NEW: click the candidate whose 3x3 (itself included) holds the most hints; random only on a tie
            const hintsTouched = ([r, c]) => getNeighbors(r, c).filter(nk => hintSet.has(key(nk))).length;
            const mostHints = Math.max(...pool.map(hintsTouched));
            const clickTarget = randomPick(pool.filter(t => hintsTouched(t) === mostHints));

            console.log(`🎯 ${P} Phase I click:`, clickTarget, `| touches ${mostHints} hint(s)`);   // CHANGED: count shown
            await openCell(clickTarget);
            clicked = true;
          }
        }
      }

      // Phase II: Strategy fallbacks
      if (!clicked && tries > 0) {
        const priority = [[2, 2], [2, 9], [9, 2], [9, 9]];
        const candidates = priority.filter(p => highProb.has(key(p)));
        if (candidates.length >= 1) {
          const tk = randomPick(candidates);
          console.log(`🎯 ${P} Priority click:`, tk);
          await openCell(tk);
          clicked = true;
        }
      }

      if (!clicked && tries > 0) {
        const candidateHP = [...highProb];
        let best = [], bestCount = -1;
        candidateHP.forEach(hk => {
          const [hr, hc] = hk.split(',').map(Number);
          const overlap = getNeighbors(hr, hc).filter(nk => bigBlock.has(key(nk))).length;
          if (overlap > bestCount) { bestCount = overlap; best = [hk]; }
          else if (overlap === bestCount) best.push(hk);
        });
        if (bestCount > 0) {
          const tk = randomPick(best).split(',').map(Number);
          console.log(`🎯 ${P} Overlap-bigblock click:`, tk);
          await openCell(tk);
          clicked = true;
        }
      }

      if (!clicked && tries > 0) {
        const candidateHP = [...highProb];
        let best = [], bestCount = -1;
        candidateHP.forEach(hk => {
          const [hr, hc] = hk.split(',').map(Number);
          const overlap = getNeighbors(hr, hc).filter(nk => laggingHint.has(key(nk))).length;
          if (overlap > bestCount) { bestCount = overlap; best = [hk]; }
          else if (overlap === bestCount) best.push(hk);
        });
        if (bestCount > 0) {
          const tk = randomPick(best).split(',').map(Number);
          console.log(`🎯 ${P} Overlap-lagging click:`, tk);
          await openCell(tk);
          clicked = true;
        }
      }

      if (!clicked && tries > 0) {
        const candidates = [...highProb];
        if (candidates.length === 0) {
          console.log(`⚠️ ${P} No clickable cell left. Stopping.`);
          break;
        }
        const tk = randomPick(candidates).split(',').map(Number);
        console.log(`🎯 ${P} Fallback click:`, tk);
        await openCell(tk);
      }

      console.log(`➡️ ${P} Remaining tries:`, tries, `| emeralds:`, emeralds);   // CHANGED: emeralds shown
    }

    console.log(stopForEmeralds ? `🛑 ${P} Stopped: not enough emeralds.` : `🎉 ${P} All done — no tries left.`);   // CHANGED
  }


  // ==============================================================
  // 🔴 PART 1: LIVE EVENT
  // ==============================================================

  async function runLive() {

    const tag = 'Live';

    try {
      await page.goto(`${BASE}/guild.php`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    } catch (error) {
      console.log(`❌ [Live] Guild page failed to load: ${error.message}`);
      throw error;
    }

    const liveBanner = page.locator(
      '#header-events-container .header-event-banner.event-type-teleport[data-is_flashback=""]'
    ).first();

    if ((await liveBanner.count()) === 0) {
      console.log('ℹ️ [Live] No live teleport event right now. Nothing to do.');
      return;
    }

    const eventId = Number(await liveBanner.getAttribute('data-id'));
    const liveTitle = (await liveBanner.locator('.item-title').innerText()).trim();

    if (!Number.isFinite(eventId)) {
      throw new Error('Live teleport banner found, but its event id could not be read.');
    }

    console.log(`📌 [Live] Live teleport event: ${liveTitle} (ID ${eventId})`);

    const row = rowOf(eventId);

    console.log(
      `🧾 [Live] ` + (row ? `this event HAS a row, zone order: ${row.zones.join(',')}` : `this event has NO row (B2 ${cfg.liveWithoutRow ? 'ON' : 'OFF'})`)
    );

    if (!row && !cfg.liveWithoutRow) {
      console.log('⏭️ [Live] No row for this live event and "live without a row" is OFF. Not played.');
      return;
    }

    const teleportUrl = `${BASE}/events/teleport.php?event_id=${eventId}`;

    console.log(`🌐 [Live Step 1] Navigating to event URL: ${teleportUrl}`);

    await page.goto(teleportUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });

    console.log('📡 [Live Step 2] Requesting Teleport EventInfo via GraphQL...');

    const infoResponse = await runGraphQL({
      operationName: 'Teleport',
      query: TELEPORT_EVENT_INFO_QUERY,
      variables: { eventId }
    });

    if (infoResponse?.errors) {
      console.log(`❌ [Live Step 2] GraphQL returned errors: ${JSON.stringify(infoResponse.errors)}`);
      throw new Error('GraphQL EventInfo request returned errors.');
    }

    const eventInfo = infoResponse?.data?.teleport?.EventInfo;

    if (!eventInfo) {
      throw new Error('EventInfo missing from GraphQL response.');
    }

    // a zone that is already active is always continued
    if (eventInfo.active_zone_id !== null && eventInfo.active_zone_id !== undefined) {
      console.log(`✅ [Live Step 3] Zone already active (ID ${eventInfo.active_zone_id}). Skipping ahead to playing.`);
      await playTeleportGame(teleportUrl, eventId, tag);
      console.log('🏁 [Live] Teleport flow finished.');
      return;
    }

    console.log('🔎 [Live Step 3] No zone currently active. Checking activation type...');

    if (eventInfo.next_free_game_time && eventInfo.next_free_game_time !== 0) {
      console.log(`💰 [Live Step 3.1] Zone activation is currently PAID (next free at ${eventInfo.next_free_game_time}). Stopping here.`);
      return;
    }

    console.log('🆓 [Live Step 3.2] Zone activation is FREE. Choosing a zone...');

    const zonesInfo = eventInfo.zones_info;

    if (!Array.isArray(zonesInfo)) {
      throw new Error('zones_info missing or invalid in EventInfo response.');
    }

    let chosenZone;

    if (row) {

      const sel = selectFromRow(zonesInfo, row, tag);

      console.log(
        '📌 [Live Step 4] Your zones, in order: ' +
        sel.listed.map(m => `${m.pos}=${m.name} (${m.id})${m.done ? ' done' : ''}${m.locked && !m.done ? ' locked' : ''}`).join(' ; ')
      );

      if (sel.status === 'none') {
        console.log('⏭️ [Live Step 4] None of your zone numbers match a zone of this event. Nothing entered.');
        return;
      }

      if (sel.status === 'done') {
        console.log('✅ [Live Step 4] All your listed zones are done. Nothing more to enter (other zones are never played).');
        return;
      }

      if (sel.status === 'waiting') {
        console.log('⏳ [Live Step 4] Your unfinished zones are still locked. Nothing entered.');
        return;
      }

      chosenZone = { id: sel.pick.id, name: sel.pick.name };

      console.log(`⭐ [Live Step 4] Your list: zone number ${sel.pick.pos} picked.`);

    } else {

      const r = pickByRanking(zonesInfo);

      console.log(
        `🗺️ [Live Step 3.2] Found ${r.uncompleted.length} uncompleted zone(s): ` +
        r.uncompleted.map(z => `${z.name} (${z.id})`).join(', ')
      );

      if (!r.chosen) {
        console.log('✅ [Live Step 3.2] No uncompleted zones left. Nothing to activate.');
        return;
      }

      chosenZone = r.chosen;

      console.log(`📊 [Live Step 4] No row, B2 ON: ranking. Final reward type: ${r.chosen.finalType} (rank ${r.chosen.rank + 1})`);

    }

    await enterZone(eventId, chosenZone, tag, 'Live Step 4');

    await playTeleportGame(teleportUrl, eventId, tag);

    console.log('🏁 [Live] Teleport flow finished.');

  }


  // ==============================================================
  // 🟣 PART 2: FLASHBACK
  // ==============================================================

  // Deactivates the active flashback. Returns 'deactivated' on success, otherwise nothing.
  async function deactivateFlashback(eventId) {

    const diamondsBefore = await getDiamonds();

    const deactRes = await runGraphQL({
      operationName: 'DeactivateEvent',
      query: DEACTIVATE_EVENT_MUTATION,
      variables: { eventId }
    });

    if (deactRes?.errors) {
      console.log(`⚠️ Deactivation returned errors: ${JSON.stringify(deactRes.errors).slice(0, 300)}. Leaving the event as it is.`);
      return;
    }

    const deactStatus = deactRes?.data?.globalevent?.DeactivateEventMutation?.status;

    if (deactStatus !== 1) {
      console.log(`⚠️ Deactivation refused. Status=${deactStatus}. Leaving the event as it is.`);
      return;
    }

    const diamondsAfter = await getDiamonds();

    if (diamondsAfter < diamondsBefore) {
      throw new Error(`Diamonds went down during deactivation (${diamondsBefore} -> ${diamondsAfter}). Stopping.`);
    }

    console.log(`✅ Flashback deactivated. Diamonds ${diamondsAfter} (no change). Starting the second pass from the top of your list.`);

    await new Promise(r => setTimeout(r, 1500));

    return 'deactivated';

  }

  // Slot is empty: activate the first free event of YOUR rows that still has an unfinished listed zone.
  // Returns the activated event id, or null when nothing was activated.
  async function activateFromRows() {

    if (cfg.events.length === 0) {
      console.log('⏸️ No rows from the sheet (main switch B1 is OFF or the tab is empty). No new flashback is activated. The slot stays free.');
      return null;
    }

    // NEW: activate only inside the time window
    if (!inActivationWindow()) {
      console.log(`⏸️ It is ${istNow().text} IST. Teleport flashbacks are activated only from 01:00 to 03:30 IST. Waiting, the slot stays free.`);
      return null;
    }

    let allEvents;

    try {

      allEvents = await page.evaluate(async (base) => {

        const out = [];
        let offset = 0;

        for (let i = 0; i < 30; i++) {

          const response = await fetch(
            `${base}/ajax/events.php`,
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
                'X-Requested-With': 'XMLHttpRequest'
              },
              body: new URLSearchParams({
                'event_types[]': 'teleport',
                'ignore_won_rewards': 'false',
                type: 'loadMoreEvents',
                offset: String(offset),
                name: ''
              }),
              credentials: 'same-origin'
            }
          );

          const j = await response.json();
          const list = (j.search_events && j.search_events.list) || [];

          list.forEach(e => out.push({
            id: e.id,
            title: e.title,
            is_flashback: e.is_flashback,
            can_be_activated: e.can_be_activated,
            activation_price: e.activation_price
          }));

          if (!(j.search_events && j.search_events.has_more) || !list.length) break;

          offset = j.search_events.offset;

          await new Promise(r => setTimeout(r, 500));

        }

        return out;

      }, BASE);

    } catch (error) {

      console.log(`⚠️ Could not read the full event list (${error.message}). Activating nothing this run.`);
      return null;

    }

    const activatable = new Map();

    for (const e of allEvents) {
      if (e.is_flashback === true && e.can_be_activated === true && isFreeActivation(e)) {
        activatable.set(Number(e.id), e.title);
      }
    }

    console.log(`⭐ Full event list: ${allEvents.length} teleport events read | ${activatable.size} can be activated for free`);

    const candidates = [];

    for (const row of cfg.events) {

      if (candidates.length >= MAX_PRIORITY_ATTEMPTS) break;

      if (!activatable.has(row.id)) continue;

      const title = activatable.get(row.id);

      const zones = await readZonesWithRetry(row.id);

      if (!zones) {
        console.log(`⚠️ Could not read the zones of "${title}" (ID ${row.id}) after 2 tries. Activating nothing this run.`);
        return null;
      }

      const listed = row.zones.map(pos => zones[pos - 1]).filter(Boolean);
      const left = listed.filter(z => z.is_completed === false);

      if (left.length > 0) {
        console.log(`⭐ Row event ${title} (ID ${row.id}): ${left.length} of your listed zone(s) left.`);
        candidates.push({ id: row.id, title, why: `row in your sheet, order ${cfg.events.indexOf(row) + 1}` });
      } else {
        console.log(`⏭️ ${title} (ID ${row.id}): all your listed zones are done (or none exist). Not activating.`);
      }

    }

    if (candidates.length === 0) {
      console.log('🚀 No Teleport flashback of your rows can be activated right now. Skipping.');
      return null;
    }

    const diamondsBefore = await getDiamonds();

    console.log(`💎 Diamonds before activation: ${diamondsBefore}`);

    let lastStatus;

    for (const cand of candidates) {

      // NEW: check the time again just before the activation request
      if (!inActivationWindow()) {
        console.log(`⏸️ It is ${istNow().text} IST, the activation window has closed. Waiting for the next one.`);
        return null;
      }

      console.log(`🎯 Activating Teleport event: ${cand.title} (ID ${cand.id}) | reason: ${cand.why}`);

      let activationResponse;

      try {

        activationResponse = await page.evaluate(async ({ id, base }) => {

          const response = await fetch(
            `${base}/ajax/events.php`,
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
                'X-Requested-With': 'XMLHttpRequest'
              },
              body: new URLSearchParams({ type: 'activateEvent', event_id: String(id) }),
              credentials: 'same-origin'
            }
          );

          return await response.json();

        }, { id: cand.id, base: BASE });

      } catch (error) {

        console.log(`❌ Teleport event activation request failed: ${error.message}`);
        throw error;

      }

      if (activationResponse?.status === 1) {

        console.log(`✅ Teleport flashback activated: ${cand.title}`);

        const diamondsAfter = await getDiamonds();

        if (diamondsAfter < diamondsBefore) {
          throw new Error(`Diamonds went down during activation (${diamondsBefore} -> ${diamondsAfter}). Stopping.`);
        }

        console.log(`💎 Diamonds after activation: ${diamondsAfter} (no change)`);

        return Number(cand.id);

      }

      lastStatus = activationResponse?.status;

      console.log(`❌ Teleport event activation failed. Status=${lastStatus}. Trying the next one, if any.`);

    }

    throw new Error(`Failed to activate any Teleport event. Last server status: ${lastStatus}`);

  }

  // One flashback flow. allowDeactivate = true on the first pass, false on the second.
  // Returns 'deactivated' when it deactivated a flashback.
  async function runFlashback(allowDeactivate) {

    const tag = 'FB';

    await page.goto(`${BASE}/guild.php`, { waitUntil: 'domcontentloaded', timeout: 60000 });

    const activeEl = page.locator(
      '#header-events-container .header-event-banner.event-type-teleport[data-is_flashback="1"]'
    ).first();

    const activeCount = await activeEl.count();

    const freeSlotCount = await page.locator(
      '#header-events-container .flashbacks-slots .header-banner-empty-flashback-js.event_types'
    ).count();

    let eventId;

    if (activeCount > 0) {

      const id = await activeEl.getAttribute('data-id');
      const title = (await activeEl.locator('.item-title').innerText()).trim();

      console.log('🚀 Teleport flashback event already active.');
      console.log(`📌 Active flashback: ${title} (ID ${id})`);

      eventId = Number(id);

    } else if (freeSlotCount === 0) {

      console.log('⏭️ The flashback slot is not free (no empty "Free flashback event" tile). Teleport does nothing, so no diamonds are spent.');
      return;

    } else {

      console.log('🆓 The flashback slot is free (empty "Free flashback event" tile). Looking for a Teleport event of your rows.');

      const activated = await activateFromRows();

      if (activated === null) return;

      eventId = activated;

    }

    const row = rowOf(eventId);

    console.log(
      `🧾 [FB] ` + (row ? `this event HAS a row, zone order: ${row.zones.join(',')}` : 'this event has NO row (or the main switch is OFF): final-reward ranking')
    );

    const teleportUrl = `${BASE}/events/teleport.php?event_id=${eventId}`;

    console.log(`🌐 [Step 1] Navigating to event URL: ${teleportUrl}`);

    await page.goto(teleportUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });

    console.log('📡 [Step 2] Requesting Teleport EventInfo via GraphQL...');

    const infoResponse = await runGraphQL({
      operationName: 'Teleport',
      query: TELEPORT_EVENT_INFO_QUERY,
      variables: { eventId }
    });

    if (infoResponse?.errors) {
      console.log(`❌ [Step 2] GraphQL returned errors: ${JSON.stringify(infoResponse.errors)}`);
      throw new Error('GraphQL EventInfo request returned errors.');
    }

    const eventInfo = infoResponse?.data?.teleport?.EventInfo;

    if (!eventInfo) {
      throw new Error('EventInfo missing from GraphQL response.');
    }

    // ---- a zone is already active: always continue it
    if (eventInfo.active_zone_id !== null && eventInfo.active_zone_id !== undefined) {

      console.log(`✅ [Step 3] Zone already active (ID ${eventInfo.active_zone_id}). Skipping ahead to playing.`);

      await playTeleportGame(teleportUrl, eventId, tag);

      console.log('🏁 Teleport flow finished.');

      return;

    }

    console.log('🔎 [Step 3] No zone currently active.');

    const zonesInfo = eventInfo.zones_info;

    if (!Array.isArray(zonesInfo)) {
      throw new Error('zones_info missing or invalid in EventInfo response.');
    }

    // ---- with a row: are all your listed zones done? then the flashback is finished
    let sel = null;

    if (row) {

      sel = selectFromRow(zonesInfo, row, tag);

      console.log(
        '📌 [Step 3] Your zones, in order: ' +
        sel.listed.map(m => `${m.pos}=${m.name} (${m.id})${m.done ? ' done' : ''}${m.locked && !m.done ? ' locked' : ''}`).join(' ; ')
      );

      if (sel.status === 'none') {
        console.log('⏭️ [Step 3] None of your zone numbers match a zone of this event. Nothing entered.');
        return;
      }

      if (sel.status === 'done') {

        console.log('✅ [Step 3] All your listed zones of this event are done.');

        if (!allowDeactivate) {
          console.log('ℹ️ Second pass: not deactivating now. The next run will do it.');
          return;
        }

        if (eventInfo.is_flashback !== true || eventInfo.can_be_deactivated !== true) {
          console.log(`🔒 Not deactivating: flashback=${eventInfo.is_flashback}, can_be_deactivated=${eventInfo.can_be_deactivated}.`);
          return;
        }

        console.log('🔚 Deactivating the flashback to free the slot...');

        return await deactivateFlashback(eventId);

      }

    }

    // ---- paid zone entry
    if (eventInfo.next_free_game_time && eventInfo.next_free_game_time !== 0) {

      console.log(`💰 [Step 3.1] Zone activation is currently PAID (next free at ${eventInfo.next_free_game_time}). Stopping here.`);

      // "nothing more to get" check (first pass only)
      if (allowDeactivate) {

        const left = Number(eventInfo.timeleft);
        const nextFree = Number(eventInfo.next_free_game_time);
        const nowSec = Math.floor(Date.now() / 1000);
        const toReset = nextFree - nowSec;

        if (eventInfo.is_flashback !== true || eventInfo.can_be_deactivated !== true) {
          console.log(`🔒 [Deactivate check] Not deactivating: flashback=${eventInfo.is_flashback}, can_be_deactivated=${eventInfo.can_be_deactivated}.`);
          return;
        }

        if (!Number.isFinite(left) || !Number.isFinite(nextFree) || !(toReset > 0)) {
          console.log(
            `🔒 [Deactivate check] Not deactivating: could not read the times safely ` +
            `(timeleft=${eventInfo.timeleft}, next_free_game_time=${eventInfo.next_free_game_time}, seconds to reset=${toReset}).`
          );
          return;
        }

        if (left + DEACTIVATE_MARGIN_SECONDS <= toReset) {

          console.log(
            `⏳ [Deactivate check] Event ends in ${fmtDuration(left)} (${left}s). Next free zone in ${fmtDuration(toReset)} (${toReset}s). ` +
            `Margin ${DEACTIVATE_MARGIN_SECONDS}s. The event ends before the free zone returns, nothing more to get. Deactivating.`
          );

          return await deactivateFlashback(eventId);

        }

        console.log(
          `⏳ [Deactivate check] Event ends in ${fmtDuration(left)} (${left}s), next free zone in ${fmtDuration(toReset)} (${toReset}s), ` +
          `margin ${DEACTIVATE_MARGIN_SECONDS}s. The event outlasts the reset, so it stays active.`
        );

      }

      return;

    }

    // ---- free zone entry
    console.log('🆓 [Step 3.2] Zone activation is FREE. Choosing a zone...');

    let chosenZone;

    if (row) {

      if (sel.status === 'waiting') {
        console.log('⏳ [Step 4] Your unfinished zones are still locked. Nothing entered.');
        return;
      }

      chosenZone = { id: sel.pick.id, name: sel.pick.name };

      console.log(`⭐ [Step 4] Your list: zone number ${sel.pick.pos} picked.`);

    } else {

      const r = pickByRanking(zonesInfo);

      console.log(
        `🗺️ [Step 3.2] Found ${r.uncompleted.length} uncompleted zone(s): ` +
        r.uncompleted.map(z => `${z.name} (${z.id})`).join(', ')
      );

      if (!r.chosen) {
        console.log('✅ [Step 3.2] No uncompleted zones left. Nothing to activate.');
        return;
      }

      chosenZone = r.chosen;

      console.log(`📊 [Step 4] No row: ranking. Final reward type: ${r.chosen.finalType} (rank ${r.chosen.rank + 1})`);

    }

    await enterZone(eventId, chosenZone, tag, 'Step 4');

    await playTeleportGame(teleportUrl, eventId, tag);

    console.log('🏁 Teleport flow finished.');

  }


  // ==============================================================
  // 🚀 MAIN: live first, then flashback. One failing never stops the other.
  // ==============================================================

  const errors = [];

  console.log('🔴 ===== Teleport: live part =====');

  try {
    await runLive();
  } catch (err) {
    console.log(`❌ Teleport live part failed: ${err.message}`);
    errors.push(err);
  }

  console.log('🟣 ===== Teleport: flashback part =====');

  try {

    const first = await runFlashback(true);

    if (first === 'deactivated') {
      console.log('🔁 Second pass: the slot is empty now, going through your rows again from the top.');
      await runFlashback(false);
    }

  } catch (err) {
    console.log(`❌ Teleport flashback part failed: ${err.message}`);
    errors.push(err);
  }

  if (errors.length > 0) {
    throw errors[0];
  }

};
