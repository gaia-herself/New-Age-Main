// ================================================================
// 🚀 TELEPORT FLASHBACK EVENT — FULL INTEGRATED SINGLE FLOW
// Activation (or detection) → Zone Detection → Zone Activation → Playing
// NEW: a flashback that ends before the next free zone is deactivated,
//      and the next event is activated in the same run (one extra pass).
// NEW: only events with at least one uncompleted favourite zone are pushed
//      forward for activation (zones are read before activating).
// NEW: zone choice = favourite zones, then Lav (less favourite) zones,
//      then the final-reward ranking.
// Server: the game address comes from process.env.LP_BASE (set by mspc.js after login).   // NEW
// CHANGED: the free flashback slot is read from the "Active flashbacks" section
//          (the empty "1 Free flashback event" tile), not from every flashback
//          banner in the header. Auto-unlocked flashbacks on new accounts sit in
//          "New content" and do not use the slot.
// ================================================================

module.exports = async function runTeleport(page) {

  const BASE = process.env.LP_BASE || 'https://v3.g.ladypopular.com';   // NEW: this account's server

  // ==============================================================
  // ⭐ MY FAVOURITES (this is the only block you need to edit)
  // ==============================================================
  //
  // PRIORITY_EVENTS : event ids in the order they should be activated.
  //                   The first one the game says can be activated wins.
  //                   CHANGED: an event only counts as a priority event while
  //                   at least one of its favourite zones is uncompleted.
  //                   Events whose favourites are all done fall back to the
  //                   normal order.
  //
  // FAVOURITE_ZONES : for an event id, the zone ids to play first, best
  //                   first. Finished zones are skipped automatically.
  //
  // LAV_ZONES       : NEW. Less favourite zones, best first. Played only when
  //                   no favourite zone is left. After these, the normal
  //                   final-reward ranking (below) takes over.
  // ==============================================================

  // CHANGED: rebuilt from your sheet (event priority column, ascending)
  const PRIORITY_EVENTS = [
    402, 266, 553, 565, 534, 336, 423, 277, 486, 502,
    387, 95, 239, 290, 431, 434, 327, 522, 376, 456,
    230, 192, 173, 244, 314, 474, 361, 363, 497, 346,
    340, 301, 463, 284, 307, 511, 222, 543, 353, 208,
    397, 296, 155, 415, 164, 258, 319, 216, 201, 185,
    180
  ];

  // CHANGED: rebuilt from your sheet (natural numbers, in rank order)
  const FAVOURITE_ZONES = {
    402: [427, 424, 426, 423, 428],            // Music eras
    266: [521, 516, 519, 522],                 // Pearls
    553: [2329, 2328],                         // Joy Ride
    565: [2396, 2397, 2395],                   // House of Mystique
    534: [2218, 2215, 2216, 2214, 2217],       // Her Majesty Spring
    336: [146, 145, 144],                      // Xmas is here
    423: [413, 414, 415, 412],                 // Enchanted world
    277: [512, 513],                           // Wedding salon
    486: [1878, 1877, 1876],                   // Bachelorette party
    502: [2020, 2018, 2019, 2017],             // Nocturnal Vogue
    387: [434, 438],                           // Classic Christmas village
    95:  [1935, 1938, 1936, 1937],             // Summer teleport
    239: [531, 535, 534, 533],                 // Summer Queens
    290: [740, 739, 745, 741, 743, 742, 744],  // Monstresses
    431: [371, 373, 374, 370],                 // Ren faire
    434: [116, 115, 118, 119, 212, 117],       // Magical creatures
    327: [474, 476, 479, 480],                 // Extraterrestrial
    522: [2145, 2146, 2147, 2148],             // Cyber angels
    376: [441, 439, 444, 443],                 // Candle light
    456: [641, 640, 639, 642],                 // Deluxe
    230: [539, 537, 542],                      // Easter (2024)
    192: [1293],                               // Easter (2019)
    173: [1271],                               // Wild West
    244: [527, 523, 525, 524, 526],            // Cats and dogs
    314: [491, 489, 488],                      // Sweethearts
    474: [1358, 1360],                         // Fave characters
    361: [451, 449, 450],                      // Princess of the sea
    363: [447, 448],                           // Mermaid Kingdom
    497: [1996, 1998, 2000],                   // Grand spectacle
    346: [464, 463],                           // Bunny
    340: [471, 469],                           // Valentine's date
    301: [506, 507, 505],                      // Kissing booth
    463: [785, 787, 786],                      // Gentle like breeze
    284: [747, 749],                           // Smoothie
    307: [495, 501, 498],                      // Spring Celebration
    511: [2080, 2078, 2081],                   // Christmas elements
    222: [612, 613],                           // Valentine's Day
    543: [2271, 2269, 2270],                   // Cake Fight
    353: [452, 456],                           // Star magic
    208: [1304, 1301],                         // Barbie's World
    397: [433, 429, 431],                      // High School Crush
    296: [735, 736],                           // Christmas Special
    155: [1255],                               // St. Valentine's - The Wedding
    415: [421, 420, 418],                      // Moon gala
    164: [1266],                               // Boho Forest Adventure
    258: [755],                                // Winter views
    319: [484],                                // Getaway
    216: [1307],                               // Christmas Magic
    201: [1298],                               // Summer paradise
    185: [1285],                               // The New Romantics
    180: [1274]                                // Christmas Ice Skating
  };

  // NEW: Lav (less favourite) zones from your sheet (decimals, ascending)
  const LAV_ZONES = {
    402: [425],
    266: [518, 517, 520],
    553: [2327, 2326, 2330],
    565: [2393, 2394],
    336: [143, 148, 149, 147],
    423: [411, 416],
    277: [514, 510, 509, 511, 515],
    486: [1875, 1879],
    502: [2021],
    387: [436, 437, 435],
    95:  [1939],
    239: [532, 530],
    431: [372, 369],
    327: [478, 475, 477],
    376: [442, 440],
    456: [638, 643],
    230: [538, 536, 540, 541],
    192: [1290, 1292, 1291, 1288, 1289, 1294],
    173: [1269, 1268, 1272, 1270, 1273],
    244: [528, 529],
    314: [493, 492, 494, 490],
    474: [1359, 1356, 1357],
    363: [446, 445],
    497: [1997, 1999],
    346: [465, 466, 460, 462, 461],
    340: [467, 473, 470, 472, 468],
    301: [504, 502, 503, 508],
    463: [783, 784],
    284: [750, 746, 748, 751, 752],
    307: [500, 496, 499, 497],
    511: [2079, 2083, 2082],
    222: [611, 609, 610, 607, 608],
    543: [2273, 2272],
    353: [458, 455, 457, 453, 454, 459],
    208: [1303, 1305, 1302, 1306],
    397: [432, 430],
    296: [738, 737, 734, 732, 733],
    155: [1256, 1254, 1257, 1258, 1259, 1260],
    415: [419, 417, 422],
    164: [1265, 1264, 1263, 1262, 1261, 1267],
    258: [758, 754, 757, 756, 753],
    319: [486, 481, 482, 485, 487, 483],
    216: [1311, 1312, 1310, 1309, 1308],
    201: [1299, 1300, 1297, 1296, 1295],
    185: [1283, 1281, 1282, 1284, 1286, 1287],
    180: [1279, 1277, 1276, 1278, 1275, 1280]
  };

  // If activating a priority event is refused, try at most this many before the normal order.
  const MAX_PRIORITY_ATTEMPTS = 5;

  // NEW: safety margin for the "nothing more to get" check, in seconds (5 minutes).
  // A flashback is only deactivated when timeleft + margin <= seconds until the next free zone.
  const DEACTIVATE_MARGIN_SECONDS = 300;


  // ==============================================================
  // 🆓 "IS THIS ACTIVATION FREE?" CHECK
  // ==============================================================
  //
  // The game's is_free_activation flag does NOT mean "free to activate"
  // (it was false on every event while the free slot was open).
  // What the game really shows is activation_price:
  //   - empty ([])            → free right now (the flashback slot is open)
  //   - {"credits": 20}       → costs diamonds (the slot is taken)
  // Anything else (null, missing, a price above 0) is NOT treated as free.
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
  // 🔑 AUTH TOKEN HELPER (for GraphQL requests)
  // ==============================================================
  //
  // Your captured GraphQL request included an
  // "authorization: Bearer <token>" header.
  //
  // I don't know for certain where the site stores this token
  // client-side. This helper tries common localStorage key names.
  //
  // If the GraphQL calls below fail (401/403, or an "errors"
  // field in the JSON), open DevTools → Application → Local
  // Storage on the teleport page and tell me the real key name.
  // ==============================================================

  async function getAuthToken() {
    return await page.evaluate(() => {
      const candidateKeys = [
        'token',
        'authToken',
        'auth_token',
        'jwt',
        'access_token',
        'accessToken'
      ];

      for (const key of candidateKeys) {
        const val = localStorage.getItem(key);
        if (val && val.length > 10) {
          return val;
        }
      }

      return null;
    });
  }


  // ==============================================================
  // 🧬 GENERIC GRAPHQL REQUEST HELPER
  // ==============================================================

  async function runGraphQL({ operationName, query, variables }) {

    const token = await getAuthToken();

    return await page.evaluate(
      async ({ operationName, query, variables, token, url }) => {   // CHANGED: url passed in

        const headers = {
          'Content-Type': 'application/json',
        };

        if (token) {
          headers['Authorization'] = `Bearer ${token}`;
        }

        const res = await fetch(
          url,   // CHANGED
          {
            method: 'POST',
            headers,
            credentials: 'same-origin',
            body: JSON.stringify({
              operationName,
              query,
              variables,
              extensions: {
                clientLibrary: {
                  name: '@apollo/client',
                  version: '4.0.5'
                }
              }
            })
          }
        );

        return await res.json();

      },
      { operationName, query, variables, token, url: `${BASE}/api/graphql/index.php` }   // CHANGED
    );
  }


  // ==============================================================
  // 💎 DIAMOND READER (used by the diamond guard around activation)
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

  async function getDiamonds() {

    const res = await runGraphQL({
      operationName: 'getLadyGlobalData',
      query: STATS_QUERY,
      variables: {}
    });

    if (res?.errors) {
      throw new Error(`Diamond read returned errors: ${JSON.stringify(res.errors)}`);
    }

    const credits = Number(res?.data?.main?.LadyStatsInfo?.credits);

    if (!Number.isFinite(credits)) {
      throw new Error('Could not read the diamond count from the game.');
    }

    return credits;

  }


  // ==============================================================
  // 📜 GRAPHQL QUERY / MUTATION STRINGS (copied from your capture)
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


  // Opens one grid cell (copied from your click capture, trimmed to the fields we use).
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

  // NEW: deactivates the active flashback (same request the game's own button sends)
  const DEACTIVATE_EVENT_MUTATION = `mutation DeactivateEvent($eventId: Int!) {
  globalevent {
    DeactivateEventMutation(eventId: $eventId) {
      status
      message
    }
  }
}`;

  // NEW: seconds -> "15h 14m" for the log
  function fmtDuration(totalSeconds) {
    const s = Math.max(0, Math.floor(totalSeconds));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    return `${h}h ${m}m`;
  }

  // NEW: read-only read of one event's zones (works for events that are not active).
  // Tries once more if the first read fails. Returns the zones list, or null after 2 failed tries.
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
  // 🎮 STEP 5 PLAY LOGIC
  // Your solver, unchanged, now fed by the game's own grid data and
  // clicking through requests instead of real mouse clicks.
  // ==============================================================

  async function playTeleportGame(teleportUrl) {

    console.log("🌐 Navigating to teleport event page...");
    await page.goto(teleportUrl, { waitUntil: 'domcontentloaded' });

    const emeraldText = await page.textContent('#player-emeralds');
    const emeralds = parseInt(emeraldText.replace(/\D/g, ''), 10);
    console.log('💎 Emeralds:', emeralds);
    if (emeralds < 3) {
      console.log('➡️ Not enough emeralds. Exiting teleport script.');
      return;
    }

    // ---- read the current zone state from the game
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

    console.log('🎲 Initial tries:', tries);
    if (tries === 0) {
      console.log('➡️ No tries available. Exiting teleport script.');
      return;
    }

    // ---- translate the game's grid into your own cell types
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

    // ---- click one cell with a request ([row, col] counted from 1, like your code)
    const openCell = async ([r, c]) => {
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

      currentMap = m.zone_info.map;
      tries = Number(m.zone_info.open_square_info.emerald_tries_amount);
      if (!Number.isFinite(tries)) throw new Error('Could not read the number of tries after the click.');

      if (m.zone_info.is_completed) {
        console.log('🏆 Zone completed.');
        tries = 0;
      }
    };

    const getIndex = (r, c) => (r - 1) * 10 + c;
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

    while (tries > 0) {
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
      console.log('🧪 Grid validation:', totalCheck === 100, altCheck === 100);

      let clicked = false;

      // Phase 0: until a blocked cell is found, probe the four standard cells
      if (blockSet.size === 0) {
        const probeCells = [[2, 2], [2, 9], [9, 2], [9, 9]]
          .filter(p => untouchedSet.has(key(p)) || hintSet.has(key(p)));
        if (probeCells.length > 0) {
          const tk = randomPick(probeCells);
          console.log('🔎 Phase 0 probe click:', tk);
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
            let clickTarget;
            if (targetNeighbors.length === 1) {
              clickTarget = targetNeighbors[0];
            } else {
              if (!sacrificialHint.has(chosenH.cell)) {
                const others = targetNeighbors.filter(t => key(t) !== chosenH.cell);
                clickTarget = others.length ? randomPick(others) : randomPick(targetNeighbors);
              } else {
                clickTarget = randomPick(targetNeighbors);
              }
            }

            console.log('🎯 Phase I click:', clickTarget);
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
          console.log('🎯 Priority click:', tk);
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
          console.log('🎯 Overlap-bigblock click:', tk);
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
          console.log('🎯 Overlap-lagging click:', tk);
          await openCell(tk);
          clicked = true;
        }
      }

      if (!clicked && tries > 0) {
        const candidates = [...highProb];
        if (candidates.length === 0) {
          console.log('⚠️ No clickable cell left. Stopping.');
          break;
        }
        const tk = randomPick(candidates).split(',').map(Number);
        console.log('🎯 Fallback click:', tk);
        await openCell(tk);
      }

      console.log('➡️ Remaining tries:', tries);
    }

    console.log('🎉 All done — no tries left.');
  }


  // --------------------------------------------------------------
  // 🔴 THIS IS THE SHARED VARIABLE.
  //
  // Whichever branch runs below (CASE 1 or CASE 2), it will
  // populate this single variable with the event id. Steps 1–5
  // further down use THIS variable.
  // NEW: it is declared here (outside runFlow) because the flow below
  // can now run twice (second pass after a deactivation).
  // --------------------------------------------------------------

  let eventId;


  // ================================================================
  // NEW: THE WHOLE FLOW IS NOW INSIDE runFlow(allowDeactivate)
  //   - first pass:  allowDeactivate = true
  //   - second pass: allowDeactivate = false (runs only after a deactivation)
  // runFlow returns 'deactivated' when it deactivated a flashback,
  // otherwise it returns nothing (same as before).
  // The code inside is the same as before except the blocks marked NEW.
  // ================================================================

  async function runFlow(allowDeactivate) {


  // ==============================================================
  // OPEN GUILD PAGE
  // CHECK WHETHER A FLASHBACK EVENT IS ALREADY ACTIVE
  // ==============================================================

  try {

    await page.goto(
      `${BASE}/guild.php`,   // CHANGED
      {
        waitUntil: 'domcontentloaded',
        timeout: 60000
      }
    );

  } catch (error) {

    console.log(`❌ Guild page failed to load: ${error.message}`);

    throw error;

  }


  // ==============================================================
  // DETECT CURRENTLY ACTIVE FLASHBACK EVENT   (CHANGED)
  //   - a TELEPORT flashback banner anywhere in the header → play it
  //     (in your slot, or auto-unlocked on a new account)
  //   - no teleport flashback, and the empty "1 Free flashback event"
  //     tile is shown in "Active flashbacks" → the slot is free,
  //     activate one (free only)
  //   - no teleport flashback and no empty tile → something is in your
  //     slot (or the page looks different), do nothing
  // ==============================================================

  const activeFlashbackElement = page.locator(
    '#header-events-container .header-event-banner.event-type-teleport[data-is_flashback="1"]'
  ).first();

  const activeFlashbackEvents = await activeFlashbackElement.count();

  // CHANGED: the free slot is shown as an empty tile in the "Active flashbacks" section
  const freeEventSlotCount = await page.locator(
    '#header-events-container .flashbacks-slots .header-banner-empty-flashback-js.event_types'
  ).count();


  // --------------------------------------------------------------
  // CASE 1
  // A TELEPORT flashback event is already active.
  // --------------------------------------------------------------

  if (activeFlashbackEvents > 0) {

    const activeFlashbackId = await activeFlashbackElement.getAttribute(
      'data-id'
    );

    const activeFlashbackTitle = await activeFlashbackElement.locator(
      '.item-title'
    ).innerText();


    // Store the currently active flashback event.
    const activeFlashbackEvent = {
      id: activeFlashbackId,
      title: activeFlashbackTitle.trim()
    };


    console.log('🚀 Teleport flashback event already active.');

    console.log(
      `📌 Active flashback: ${activeFlashbackEvent.title} (ID ${activeFlashbackEvent.id})`
    );

    console.log('🚀 Skipping Teleport activation. Feeding event ID into Steps 1–5.');

    eventId = Number(activeFlashbackEvent.id);

  } else if (freeEventSlotCount === 0) {   // CHANGED


    // --------------------------------------------------------------
    // CASE 1b   (CHANGED)
    // No teleport flashback, and the flashback slot is NOT shown as
    // free. Another event is in the slot (or the page looks different).
    // Activating now could cost diamonds, so do nothing.
    // --------------------------------------------------------------

    console.log(
      '⏭️ The flashback slot is not free (no empty "Free flashback event" tile). Teleport does nothing, so no diamonds are spent.'   // CHANGED
    );

    return;

  } else {


    // --------------------------------------------------------------
    // CASE 2   (CHANGED: reached when the empty slot tile is shown)
    // No teleport flashback is active and the slot is free.
    // Continue to Teleport event request.
    // --------------------------------------------------------------

    console.log('🆓 The flashback slot is free (empty "Free flashback event" tile). Looking for a Teleport event to activate.');   // CHANGED


    // ==============================================================
    // GET TELEPORT FLASHBACK EVENTS
    // ==============================================================

    let eventsResponse;


    try {

      eventsResponse = await page.evaluate(async (base) => {   // CHANGED: the server address is passed in

        const response = await fetch(
          `${base}/ajax/events.php`,   // CHANGED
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
              offset: '0',
              name: ''
            }),

            credentials: 'same-origin'
          }
        );

        return await response.json();

      }, BASE);   // CHANGED


      console.log(
        `🚀 Teleport events loaded. Server status=${eventsResponse?.status}`
      );


    } catch (error) {

      console.log(`❌ Teleport events request failed: ${error.message}`);

      throw error;

    }


    // --------------------------------------------------------------
    // Make sure the response has the structure we expect.
    // --------------------------------------------------------------

    if (!eventsResponse) {

      console.log('❌ Teleport events response was empty.');

      throw new Error(
        'Empty response received from events.php.'
      );

    }


    if (eventsResponse.status !== 1) {

      console.log(
        `❌ Teleport events request returned status=${eventsResponse.status}`
      );

      throw new Error(
        `Teleport flashback event request failed with status ${eventsResponse.status}.`
      );

    }


    // --------------------------------------------------------------
    // Get event list.
    // --------------------------------------------------------------

    const events = eventsResponse.search_events?.list;


    if (!Array.isArray(events)) {

      console.log('❌ Teleport event list missing or invalid.');

      throw new Error(
        'Unexpected events response structure: search_events.list is missing.'
      );

    }


    // ==============================================================
    // FILTER TELEPORT FLASHBACK EVENTS (first page, normal order)
    // Only events that can be activated AND have no activation price
    // (an empty activation_price is how the game shows "free").
    // ==============================================================

    const unlockedEvents = [];
    const lockedEvents = [];


    for (const event of events) {

      if (event.is_flashback !== true) {

        continue;

      }


      if (event.can_be_activated === true && isFreeActivation(event)) {

        unlockedEvents.push({
          id: event.id,
          title: event.title
        });

      } else {

        lockedEvents.push({
          id: event.id,
          title: event.title,
          lockReason: event.lock_type_info
        });

      }

    }


    console.log(
      `🚀 Teleport flashbacks found: ${events.length} total | ${unlockedEvents.length} free to activate`
    );


    // ==============================================================
    // ⭐ PRIORITY EVENTS
    // The game lists only a few events per request, so read ALL pages
    // and find which of your priority events can be activated now.
    // If anything goes wrong here, the normal order is used.
    // ==============================================================

    const priorityCandidates = [];

    if (PRIORITY_EVENTS.length > 0) {

      try {

        const allEvents = await page.evaluate(async (base) => {   // CHANGED: the server address is passed in

          const out = [];
          let offset = 0;

          for (let i = 0; i < 30; i++) {

            const response = await fetch(
              `${base}/ajax/events.php`,   // CHANGED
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
              is_free_activation: e.is_free_activation,
              activation_price: e.activation_price,
              lock_type_info: e.lock_type_info
            }));

            if (!(j.search_events && j.search_events.has_more) || !list.length) {
              break;
            }

            offset = j.search_events.offset;

            await new Promise(r => setTimeout(r, 500));

          }

          return out;

        }, BASE);   // CHANGED


        const activatable = new Map();

        let flashbackCount = 0;
        let canActivateCount = 0;
        let emptyPriceCount = 0;

        for (const e of allEvents) {

          if (e.is_flashback === true) flashbackCount++;
          if (e.can_be_activated === true) canActivateCount++;
          if (isFreeActivation(e)) emptyPriceCount++;

          if (e.is_flashback === true && e.can_be_activated === true && isFreeActivation(e)) {

            activatable.set(Number(e.id), e.title);

          }

        }


        PRIORITY_EVENTS.forEach((id, index) => {

          if (activatable.has(id)) {

            priorityCandidates.push({
              id,
              title: activatable.get(id),
              order: index + 1
            });

          }

        });


        console.log(
          `🔎 Event flags: ${allEvents.length} read | ${flashbackCount} flashbacks | ` +
          `${canActivateCount} can_be_activated | ${emptyPriceCount} with no activation price`
        );

        console.log(
          `⭐ Full event list: ${allEvents.length} teleport events read | ` +
          `${activatable.size} can be activated for free | ` +
          `${priorityCandidates.length} of them are priority events`
        );

      } catch (error) {

        console.log(
          `⚠️ Could not read the full event list (${error.message}). Using the normal order.`
        );

      }

    }


    // ==============================================================
    // NEW: ONLY EVENTS WITH AN UNCOMPLETED FAVOURITE ZONE STAY PRIORITY
    // For each free priority event (best first) the zones are read
    // (read-only, works for events that are not active). An event whose
    // favourite zones are all done is dropped to the normal order.
    // Stops reading once MAX_PRIORITY_ATTEMPTS qualified events are found.
    // A zone read that fails twice -> nothing is activated this run.
    // An event with no favourite list stays priority (nothing to check).
    // ==============================================================

    if (priorityCandidates.length > 0) {

      const qualified = [];

      for (const c of priorityCandidates) {

        if (qualified.length >= MAX_PRIORITY_ATTEMPTS) {
          break;
        }

        const favList = (FAVOURITE_ZONES[c.id] || []).map(Number);

        if (favList.length === 0) {
          qualified.push(c);
          continue;
        }

        const zones = await readZonesWithRetry(c.id);

        if (!zones) {

          console.log(
            `⚠️ Could not read the zones of "${c.title}" (ID ${c.id}) after 2 tries. Activating nothing this run.`
          );

          return;

        }

        const zoneMap = new Map(zones.map(z => [Number(z.id), z]));
        const left = favList.filter(zid => zoneMap.has(zid) && zoneMap.get(zid).is_completed === false);

        if (left.length > 0) {

          console.log(
            `⭐ Priority event ${c.title} (ID ${c.id}): ${left.length} favourite zone(s) left (${left.join(', ')}).`
          );

          qualified.push(c);

        } else {

          console.log(
            `⏭️ ${c.title} (ID ${c.id}): all favourite zones done, so it is a normal event now.`
          );

        }

      }

      priorityCandidates.length = 0;
      qualified.forEach(c => priorityCandidates.push(c));

    }


    // --------------------------------------------------------------
    // If there is nothing to activate at all, stop.
    // --------------------------------------------------------------

    if (unlockedEvents.length === 0 && priorityCandidates.length === 0) {

      console.log('🚀 No free-to-activate Teleport flashback events. Skipping.');

      return;

    }


    // ==============================================================
    // BUILD THE LIST OF EVENTS TO TRY, IN ORDER
    //   1) priority events that can be activated (best first)
    //   2) the first unlocked event of the normal order (fallback)
    // ==============================================================

    const candidates = [];

    priorityCandidates.slice(0, MAX_PRIORITY_ATTEMPTS).forEach(c => {
      candidates.push({
        id: c.id,
        title: c.title,
        why: `priority event, number ${c.order} in your list`
      });
    });

    if (
      unlockedEvents.length > 0 &&
      !candidates.some(c => Number(c.id) === Number(unlockedEvents[0].id))
    ) {

      candidates.push({
        id: unlockedEvents[0].id,
        title: unlockedEvents[0].title,
        why: 'first unlocked event (normal order)'
      });

    }


    // NEW: nothing left to try (all priority events were dropped and no normal event is free)
    if (candidates.length === 0) {

      console.log('🚀 No Teleport event to activate after the favourite-zone check. Skipping.');

      return;

    }


    // ==============================================================
    // 💎 DIAMOND GUARD (before)
    // If the diamonds cannot be read, nothing is activated.
    // ==============================================================

    const diamondsBefore = await getDiamonds();

    console.log(`💎 Diamonds before activation: ${diamondsBefore}`);


    // ==============================================================
    // ACTIVATE EVENT (tries the candidates one by one)
    // ==============================================================

    let selectedEvent = null;
    let lastStatus;


    for (const cand of candidates) {

      console.log(
        `🎯 Activating Teleport event: ${cand.title} (ID ${cand.id}) | reason: ${cand.why}`
      );


      let activationResponse;


      try {

        activationResponse = await page.evaluate(async ({ id, base }) => {   // CHANGED: the server address is passed in

          const response = await fetch(
            `${base}/ajax/events.php`,   // CHANGED
            {
              method: 'POST',

              headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
                'X-Requested-With': 'XMLHttpRequest'
              },

              body: new URLSearchParams({
                type: 'activateEvent',
                event_id: String(id)
              }),

              credentials: 'same-origin'
            }
          );

          return await response.json();

        }, { id: cand.id, base: BASE });   // CHANGED


      } catch (error) {

        console.log(`❌ Teleport event activation request failed: ${error.message}`);

        throw error;

      }


      if (activationResponse?.status === 1) {

        console.log(
          `✅ Teleport flashback activated: ${cand.title}`
        );

        // 💎 DIAMOND GUARD (after)
        const diamondsAfter = await getDiamonds();

        if (diamondsAfter < diamondsBefore) {

          throw new Error(
            `Diamonds went down during activation (${diamondsBefore} -> ${diamondsAfter}). Stopping.`
          );

        }

        console.log(`💎 Diamonds after activation: ${diamondsAfter} (no change)`);

        selectedEvent = cand;

        break;

      }


      lastStatus = activationResponse?.status;

      console.log(
        `❌ Teleport event activation failed. Status=${lastStatus}. Trying the next one, if any.`
      );

    }


    if (!selectedEvent) {

      throw new Error(
        `Failed to activate any Teleport event. Last server status: ${lastStatus}`
      );

    }


    // Feed the newly activated event's ID into the shared variable.
    eventId = Number(selectedEvent.id);

  }


  // ================================================================
  // 🔁 STEPS 1–5 — SINGLE, SHARED
  // ================================================================
  //
  // At this point, `eventId` has been populated by whichever
  // branch ran above (CASE 1 or CASE 2).
  // ================================================================


  // ----------------------------------------------------------------
  // STEP 1 — Go to event URL
  // ----------------------------------------------------------------

  const teleportUrl = `${BASE}/events/teleport.php?event_id=${eventId}`;   // CHANGED

  console.log(`🌐 [Step 1] Navigating to event URL: ${teleportUrl}`);

  await page.goto(teleportUrl, {
    waitUntil: 'domcontentloaded',
    timeout: 60000
  });


  // ----------------------------------------------------------------
  // STEP 2 — Get zone list data via GraphQL
  // ----------------------------------------------------------------

  console.log('📡 [Step 2] Requesting Teleport EventInfo via GraphQL...');

  let infoResponse;

  try {

    infoResponse = await runGraphQL({
      operationName: 'Teleport',
      query: TELEPORT_EVENT_INFO_QUERY,
      variables: { eventId }
    });

  } catch (error) {

    console.log(`❌ [Step 2] GraphQL request failed: ${error.message}`);
    throw error;

  }


  if (infoResponse?.errors) {

    console.log(
      `❌ [Step 2] GraphQL returned errors: ${JSON.stringify(infoResponse.errors)}`
    );

    throw new Error('GraphQL EventInfo request returned errors.');

  }


  const eventInfo = infoResponse?.data?.teleport?.EventInfo;

  if (!eventInfo) {

    console.log('❌ [Step 2] EventInfo missing from GraphQL response.');
    throw new Error('EventInfo missing from GraphQL response.');

  }


  // ----------------------------------------------------------------
  // STEP 3 — Activity determination
  // ----------------------------------------------------------------

  // ---------- CASE 1 of Step 3: a zone is already active ----------

  if (eventInfo.active_zone_id !== null && eventInfo.active_zone_id !== undefined) {

    console.log(
      `✅ [Step 3] Zone already active (ID ${eventInfo.active_zone_id}). Skipping ahead to Step 5.`
    );

    await playTeleportGame(teleportUrl);

    console.log('🏁 Teleport flow finished.');

    return;

  }


  console.log('🔎 [Step 3] No zone currently active. Checking activation type...');


  // ---------- Subcase 2.1 of Step 3: paid activation ----------

  if (eventInfo.next_free_game_time && eventInfo.next_free_game_time !== 0) {

    console.log(
      `💰 [Step 3.1] Zone activation is currently PAID (next free at ${eventInfo.next_free_game_time}). Stopping here.`
    );


    // ============================================================
    // NEW: "NOTHING MORE TO GET" CHECK
    // Deactivate ONLY when ALL of these are true:
    //   - first pass (allowDeactivate)
    //   - the event is a flashback and the game allows deactivating it
    //   - no zone is active (we are past the active-zone check above)
    //   - the next zone entry is paid (we are in this branch)
    //   - timeleft + margin <= seconds until next_free_game_time
    //     (the event ends before the free zone could come back)
    // If any number is missing, nothing is deactivated.
    // ============================================================

    if (allowDeactivate) {

      const left = Number(eventInfo.timeleft);
      const nextFree = Number(eventInfo.next_free_game_time);
      const nowSec = Math.floor(Date.now() / 1000);
      const toReset = nextFree - nowSec;

      if (eventInfo.is_flashback !== true || eventInfo.can_be_deactivated !== true) {

        console.log(
          `🔒 [Deactivate check] Not deactivating: flashback=${eventInfo.is_flashback}, can_be_deactivated=${eventInfo.can_be_deactivated}.`
        );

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

        const diamondsBeforeDeact = await getDiamonds();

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

        const diamondsAfterDeact = await getDiamonds();

        if (diamondsAfterDeact < diamondsBeforeDeact) {

          throw new Error(
            `Diamonds went down during deactivation (${diamondsBeforeDeact} -> ${diamondsAfterDeact}). Stopping.`
          );

        }

        console.log(`✅ Flashback deactivated. Diamonds ${diamondsAfterDeact} (no change). Starting the second pass to activate the next event.`);

        await new Promise(r => setTimeout(r, 1500));

        return 'deactivated';

      }

      console.log(
        `⏳ [Deactivate check] Event ends in ${fmtDuration(left)} (${left}s), next free zone in ${fmtDuration(toReset)} (${toReset}s), ` +
        `margin ${DEACTIVATE_MARGIN_SECONDS}s. The event outlasts the reset, so it stays active.`
      );

    }

    return;

  }


  // ---------- Subcase 2.2 of Step 3: free activation ----------

  console.log('🆓 [Step 3.2] Zone activation is FREE. Gathering uncompleted zones...');

  const zonesInfo = eventInfo.zones_info;

  if (!Array.isArray(zonesInfo)) {

    console.log('❌ [Step 3.2] zones_info missing or invalid.');
    throw new Error('zones_info missing or invalid in EventInfo response.');

  }

  // Priority order of final reward types (best first). Anything not listed ranks last.
  const FINAL_PRIORITY = [
    'clothes',               // 1) any clothing item
    'appearance',            // 2) lady appearance
    'pet',                   // 3)
    'car',                   // 4)
    'background',            // 5)
    'boyfriend_clothes',     // 6)
    'boyfriend_appearance'   // 7)
  ];

  // Favourite zones of this event (if any), best first
  const favOrder = (FAVOURITE_ZONES[eventId] || []).map(Number);

  // NEW: Lav (less favourite) zones of this event (if any), best first
  const lavOrder = (LAV_ZONES[eventId] || []).map(Number);

  const uncompletedZones = zonesInfo
    .filter(z => z.is_completed === false)
    .map(z => {
      const f = z.rewards && z.rewards.final;
      const finals = Array.isArray(f) ? f : (f ? [f] : []);

      // best (lowest) rank among this zone's final rewards
      let rank = FINAL_PRIORITY.length;
      let finalType = 'none';
      for (const x of finals) {
        const r = FINAL_PRIORITY.indexOf(x && x.type);
        if (r !== -1 && r < rank) { rank = r; finalType = x.type; }
      }

      // position in your favourite list for this event (-1 = not a favourite zone)
      const favIndex = favOrder.indexOf(Number(z.id));

      // NEW: position in your Lav list for this event (-1 = not a Lav zone)
      const lavIndex = lavOrder.indexOf(Number(z.id));

      return { id: z.id, name: z.name, rank, finalType, favIndex, lavIndex };
    });

  console.log(
    `🗺️ [Step 3.2] Found ${uncompletedZones.length} uncompleted zone(s): ` +
    uncompletedZones.map(z => `${z.name} (${z.id})`).join(', ')
  );

  if (uncompletedZones.length === 0) {

    console.log('✅ [Step 3.2] No uncompleted zones left. Nothing to activate.');
    return;

  }


  // ----------------------------------------------------------------
  // STEP 4 — Activate the best uncompleted zone
  //   1) your favourite zones for this event, best first
  //   2) NEW: your Lav zones for this event, best first
  //   3) otherwise the best final-reward rank, ties by game order
  //   4) otherwise the first zone
  // ----------------------------------------------------------------

  const favZones = uncompletedZones.filter(z => z.favIndex !== -1);

  const lavZones = uncompletedZones.filter(z => z.lavIndex !== -1);   // NEW

  let chosenZone;

  if (favZones.length > 0) {

    chosenZone = favZones.reduce(
      (best, z) => (z.favIndex < best.favIndex ? z : best),
      favZones[0]
    );

    console.log(
      `⭐ [Step 4] Favourite zone picked (position ${chosenZone.favIndex + 1} in your list for this event, ` +
      `${favZones.length} favourite zone(s) left).`
    );

  } else if (lavZones.length > 0) {   // NEW

    chosenZone = lavZones.reduce(
      (best, z) => (z.lavIndex < best.lavIndex ? z : best),
      lavZones[0]
    );

    console.log(
      `🔸 [Step 4] Lav zone picked (position ${chosenZone.lavIndex + 1} in your Lav list for this event, ` +
      `${lavZones.length} Lav zone(s) left, no favourite zone left).`
    );

  } else {

    // lowest rank wins; ties keep the game's list order (so the first zone is the fallback)
    chosenZone = uncompletedZones.reduce(
      (best, z) => (z.rank < best.rank ? z : best),
      uncompletedZones[0]
    );

    console.log(`📊 [Step 4] Chosen zone's final reward type: ${chosenZone.finalType} (rank ${chosenZone.rank + 1})`);

  }

  console.log(
    `🎯 [Step 4] Activating zone: ${chosenZone.name} (ID ${chosenZone.id})`
  );

  let enterResponse;

  try {

    enterResponse = await runGraphQL({
      operationName: 'EventTeleportEnterZone',
      query: ENTER_ZONE_MUTATION,
      variables: { eventId, zoneId: chosenZone.id }
    });

  } catch (error) {

    console.log(`❌ [Step 4] Zone activation request failed: ${error.message}`);
    throw error;

  }


  if (enterResponse?.errors) {

    console.log(
      `❌ [Step 4] GraphQL returned errors: ${JSON.stringify(enterResponse.errors)}`
    );

    throw new Error('GraphQL EnterZoneMutation returned errors.');

  }


  const enterStatus = enterResponse?.data?.teleport?.EnterZoneMutation?.status;

  if (enterStatus !== 1) {

    console.log(
      `❌ [Step 4] Zone activation failed. Status=${enterStatus}, message=${enterResponse?.data?.teleport?.EnterZoneMutation?.message}`
    );

    throw new Error(
      `Failed to enter zone "${chosenZone.name}" (ID ${chosenZone.id}). Status: ${enterStatus}`
    );

  }

  console.log(`✅ [Step 4] Zone "${chosenZone.name}" activated successfully.`);


  // ----------------------------------------------------------------
  // STEP 5 — Play the game
  // ----------------------------------------------------------------

  await playTeleportGame(teleportUrl);

  console.log('🏁 Teleport flow finished.');

  } // NEW: end of runFlow


  // ================================================================
  // NEW: MAIN. First pass may deactivate; if it did, one second pass
  // (which never deactivates) activates the next event and plays it.
  // ================================================================

  const firstResult = await runFlow(true);

  if (firstResult === 'deactivated') {

    console.log('🔁 Second pass: the slot is empty now, activating the next Teleport event.');

    await runFlow(false);

  }

};
