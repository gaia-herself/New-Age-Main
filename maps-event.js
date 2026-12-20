// ================================================================
// 🗺️ MAPS EVENT (live + flashback) — requests only, no clicking on the page
// ================================================================
//
// Config comes from the env variable MAPS_CONFIG (sent by the trigger GAS,
// read from your Maps sheet). Format, events already in play order:
//   [{"id":182,"name":"Golden spotlight","zones":[5,1]}]
// "zones" are positions in the game's zone list for that event
// (1 = first zone the game lists), best first. Zones not listed are never played.
//
// Per event id, in order:
//   - header banner, live            -> play it
//   - header banner, active flashback -> play it
//   - no banner, another flashback active -> skip this id
//   - no banner, empty flashback slot -> activate (free only), then play
// Playing: stay inside an unfinished priority zone, enter the first open
// unfinished priority zone otherwise, click random cells until the tries run
// out or the zone is 100% (owned = total). When every priority zone is done:
// flashback -> deactivate (frees the slot), live -> just log.
// NEW: after a deactivation the whole list is gone through ONCE more from the top
// (second pass), so the best event on the list takes the freed slot right away.
// The second pass never deactivates anything, so it cannot loop.
//
// Diamond safety: no unlock request is ever sent. A click is only sent when
// tries >= 1, emeralds >= 2 and the game's next-click price is exactly
// 2 emeralds (no diamonds, no dollars). Any unexpected reply stops the run.
//
// Server: the game address comes from process.env.LP_BASE (set by mspc.js after login),
// https://v3.g.ladypopular.com if it is not set.
// ================================================================

module.exports = async function runMapsEvent(page) {

  const DIVIDER = '────────────────────────────────────────────────────────────────────────────────';
  const BASE = process.env.LP_BASE || 'https://v3.g.ladypopular.com';
  const GRAPHQL_URL = `${BASE}/api/graphql/index.php`;

  let deactivatedSomething = false;   // NEW: set when a flashback was deactivated in this run


  // ==============================================================
  // 🧾 READ THE CONFIG
  // ==============================================================

  function parseConfig(raw) {

    raw = String(raw || '').trim();

    if (!raw) return null;

    let parsed;

    try {
      parsed = JSON.parse(raw);
    } catch (e) {
      console.log(`❌ MAPS_CONFIG is not valid JSON: ${e.message}`);
      return null;
    }

    const arr = Array.isArray(parsed) ? parsed : (parsed && parsed.events);

    if (!Array.isArray(arr)) {
      console.log('❌ MAPS_CONFIG has no list of events.');
      return null;
    }

    const out = [];

    for (const e of arr) {

      const id = Number(e && e.id);

      const zonesRaw = Array.isArray(e && e.zones)
        ? e.zones
        : String((e && e.zones) || '').split(',');

      const zones = [];

      zonesRaw.map(z => Number(String(z).trim())).forEach(z => {
        if (Number.isInteger(z) && z >= 1 && !zones.includes(z)) zones.push(z);
      });

      if (!Number.isInteger(id) || id <= 0 || zones.length === 0) {
        console.log(`⚠️ Skipping a config entry with no usable id or zones: id=${e && e.id}`);
        continue;
      }

      out.push({ id, name: (e && e.name) || '', zones });

    }

    return out.length ? out : null;

  }


  // ==============================================================
  // 🆓 "IS THIS ACTIVATION FREE?" CHECK (same rule as teleport/memory)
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
  // 🔑 AUTH TOKEN + GRAPHQL HELPERS (one request at a time, 60 s timeout, no retries)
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
            method: 'POST',
            headers,
            credentials: 'same-origin',
            signal: ctrl.signal,
            body: JSON.stringify({
              operationName,
              query,
              variables,
              extensions: { clientLibrary: { name: '@apollo/client', version: '4.0.5' } }
            })
          });

          return await res.json();

        } finally {
          clearTimeout(timer);
        }

      },
      { operationName, query, variables, token, url: GRAPHQL_URL }
    );

  }


  // ==============================================================
  // 📜 QUERIES / MUTATIONS (trimmed from your captures)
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

  const EVENT_QUERY = `query MapsEventData($eventId: Int!) {
  maps(eventId: $eventId) {
    LadyTriesInfo {
      id
      emerald_tries_amount
      max_emerald_tries_amount
      time_until_regenerate_emerald_try
    }
    EventInfo {
      id
      title
      is_flashback
      active_zone_id
      can_be_deactivated
      can_be_activated
      can_be_played
    }
    ZonesInfo {
      id
      name
      is_locked
      is_completed
      time_left_until_unlocked
      map {
        is_opened
      }
      open_square_price_info {
        price {
          credits
          emeralds
          dollars
        }
      }
      total_rewards_count {
        total
        owned
      }
    }
  }
}`;

  // Lighter read, used before activating (zones only)
  const ZONES_ONLY_QUERY = `query MapsEventData($eventId: Int!) {
  maps(eventId: $eventId) {
    ZonesInfo {
      id
      name
      total_rewards_count {
        total
        owned
      }
    }
  }
}`;

  const ENTER_ZONE_MUTATION = `mutation EventMapsOpenZone($eventId: Int, $zoneId: Int) {
  maps {
    EnterZoneMutation(eventId: $eventId, zoneId: $zoneId) {
      open_square_price_info {
        price {
          credits
          emeralds
          dollars
        }
      }
      id
      message
      status
      map {
        is_opened
      }
    }
  }
}`;

  const EXIT_ZONE_MUTATION = `mutation EventMapsExitZone($eventId: Int, $zoneId: Int) {
  maps {
    ExitZoneMutation(eventId: $eventId, zoneId: $zoneId) {
      id
      message
      status
    }
  }
}`;

  const OPEN_GRID_MUTATION = `mutation EventMapsOpenGrid($eventId: Int, $zoneId: Int, $positionX: Int, $positionY: Int) {
  maps {
    OpenGridBoxMutation(
      eventId: $eventId
      zoneId: $zoneId
      positionX: $positionX
      positionY: $positionY
    ) {
      status
      message
      code
      lady_stats {
        emeralds
        credits
      }
      lady_tries_info {
        emerald_tries_amount
        time_until_regenerate_emerald_try
      }
      updated_map {
        is_opened
      }
      open_square_price_info {
        price {
          credits
          emeralds
          dollars
        }
      }
      rewards {
        type_name
        amount
      }
      final_rewards {
        type_name
        amount
      }
      is_zone_completed
      total_zone_rewards_count {
        total
        owned
      }
    }
  }
}`;

  const DEACTIVATE_MUTATION = `mutation DeactivateEvent($eventId: Int!) {
  globalevent {
    DeactivateEventMutation(eventId: $eventId) {
      status
      message
    }
  }
}`;


  // ==============================================================
  // 🔧 SMALL HELPERS
  // ==============================================================

  function gqlCheck(res, label) {

    if (!res) throw new Error(`${label}: empty reply.`);

    if (res.errors) {
      throw new Error(`${label}: GraphQL errors ${JSON.stringify(res.errors).slice(0, 300)}`);
    }

    return res.data;

  }

  // A usable grid is a list of rows, each a list of cells with a true/false is_opened
  function validGrid(map) {

    if (!Array.isArray(map) || map.length === 0) return null;

    const ok = map.every(row =>
      Array.isArray(row) && row.length > 0 &&
      row.every(c => c && typeof c.is_opened === 'boolean')
    );

    return ok ? map : null;

  }

  // The game's next-click price must be exactly 2 emeralds, nothing else
  function priceIsTwoEmeralds(price) {

    return !!price &&
      Number(price.emeralds) === 2 &&
      !(Number(price.credits) > 0) &&
      !(Number(price.dollars) > 0);

  }

  // A zone is open only when the game says unlocked AND no waiting time
  function isOpen(zone) {

    return zone.is_locked === false && Number(zone.time_left_until_unlocked) === 0;

  }

  function counts(zone) {

    const t = zone.total_rewards_count;
    const owned = Number(t && t.owned);
    const total = Number(t && t.total);

    if (!Number.isFinite(owned) || !Number.isFinite(total) || total <= 0) {
      throw new Error(`Could not read the reward count of zone "${zone.name}" (${zone.id}).`);
    }

    return { owned, total };

  }

  // GitHub hides square brackets in logs, so swap them for round ones
  function safeText(obj) {
    return JSON.stringify(obj).replace(/\[/g, '(').replace(/\]/g, ')');
  }

  async function getStats() {

    const res = await runGraphQL({ operationName: 'getLadyGlobalData', query: STATS_QUERY, variables: {} });
    const data = gqlCheck(res, 'Stats read');
    const s = data && data.main && data.main.LadyStatsInfo;

    const emeralds = Number(s && s.emeralds);
    const credits = Number(s && s.credits);

    if (!Number.isFinite(emeralds) || !Number.isFinite(credits)) {
      throw new Error('Could not read emeralds / diamonds from the game.');
    }

    return { emeralds, credits };

  }


  // ==============================================================
  // 🧭 HEADER READER (live / active flashback / empty slot)
  // ==============================================================

  async function readHeader() {

    await page.goto(`${BASE}/guild.php`, {
      waitUntil: 'domcontentloaded',
      timeout: 60000
    });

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

      const emptyEventSlot =
        root.querySelectorAll('.header-banner-empty-flashback-js.event_types').length > 0;

      return { banners, emptyEventSlot };

    });

    if (!header) throw new Error('Could not read the events header.');

    return header;

  }


  // ==============================================================
  // 📡 READ THE FULL EVENT STATE
  // ==============================================================

  async function readState(eventId) {

    const res = await runGraphQL({
      operationName: 'MapsEventData',
      query: EVENT_QUERY,
      variables: { eventId }
    });

    const data = gqlCheck(res, 'Maps event read');
    const maps = data && data.maps;

    if (!maps || !maps.EventInfo || !Array.isArray(maps.ZonesInfo)) {
      throw new Error('Maps event data is missing from the reply.');
    }

    const tries = Number(maps.LadyTriesInfo && maps.LadyTriesInfo.emerald_tries_amount);

    if (!Number.isFinite(tries)) {
      throw new Error('Could not read the number of tries.');
    }

    return {
      ev: maps.EventInfo,
      zones: maps.ZonesInfo,
      tries,
      regenSeconds: Number(maps.LadyTriesInfo.time_until_regenerate_emerald_try)
    };

  }


  // ==============================================================
  // 🚪 ENTER / EXIT A ZONE
  // ==============================================================

  async function enterZone(eventId, zone) {

    console.log(`➡️ Entering zone "${zone.name}" (${zone.id})...`);

    const res = await runGraphQL({
      operationName: 'EventMapsOpenZone',
      query: ENTER_ZONE_MUTATION,
      variables: { eventId, zoneId: Number(zone.id) }
    });

    const data = gqlCheck(res, 'Enter zone');
    const m = data && data.maps && data.maps.EnterZoneMutation;

    if (!m || m.status !== 1) {
      throw new Error(`Enter zone failed. Status=${m && m.status}, message=${m && m.message}`);
    }

    const grid = validGrid(m.map);

    if (!grid) throw new Error('The game did not return a usable grid after entering the zone.');

    return { grid, price: m.open_square_price_info && m.open_square_price_info.price };

  }

  // Exiting is free. A reply other than status 1 is only logged (the game may have
  // left the zone by itself), the caller re-reads the state afterwards.
  async function exitZone(eventId, zoneId) {

    console.log(`⬅️ Leaving zone ${zoneId}...`);

    const res = await runGraphQL({
      operationName: 'EventMapsExitZone',
      query: EXIT_ZONE_MUTATION,
      variables: { eventId, zoneId: Number(zoneId) }
    });

    if (res && res.errors) {
      console.log(`⚠️ Exit zone returned errors: ${safeText(res.errors).slice(0, 200)}`);
      return;
    }

    const m = res && res.data && res.data.maps && res.data.maps.ExitZoneMutation;

    if (!m || m.status !== 1) {
      console.log(`ℹ️ Exit zone reply: status=${m && m.status}, message=${m && m.message}. Re-reading the state.`);
    }

  }


  // ==============================================================
  // 🖱️ CLICK LOOP (inside one zone)
  // ==============================================================
  // Returns 'done' (zone is 100%) or 'stopped' (stay inside, try next run).

  async function clickLoop(eventId, zone, startGrid, startPrice, startTries) {

    let grid = startGrid;
    let price = startPrice;
    let tries = startTries;

    const stats = await getStats();
    let emeralds = stats.emeralds;
    const diamondsStart = stats.credits;

    let clicks = 0;

    console.log(`💎 Emeralds: ${emeralds} | diamonds: ${diamondsStart} | tries: ${tries}`);

    while (true) {

      if (tries < 1) {
        console.log(`⏹️ No tries left. Staying in the zone. Clicks this run: ${clicks}.`);
        return 'stopped';
      }

      if (emeralds < 2) {
        console.log(`⏹️ Only ${emeralds} emeralds left. Stopping. Clicks this run: ${clicks}.`);
        return 'stopped';
      }

      if (!priceIsTwoEmeralds(price)) {
        console.log(`⏹️ The next click is not priced at exactly 2 emeralds (${safeText(price)}). Stopping, nothing sent.`);
        return 'stopped';
      }

      const cells = [];

      grid.forEach((row, r) => row.forEach((c, k) => {
        if (c.is_opened === false) cells.push([r, k]);
      }));

      if (cells.length === 0) {
        console.log('⚠️ No unopened cell left but the zone is not finished. Stopping.');
        return 'stopped';
      }

      const [r, k] = cells[Math.floor(Math.random() * cells.length)];

      const res = await runGraphQL({
        operationName: 'EventMapsOpenGrid',
        query: OPEN_GRID_MUTATION,
        variables: { eventId, zoneId: Number(zone.id), positionX: r, positionY: k }
      });

      const data = gqlCheck(res, 'Open cell');
      const m = data && data.maps && data.maps.OpenGridBoxMutation;

      if (!m || m.status !== 1) {
        throw new Error(`Open cell failed. Status=${m && m.status}, message=${m && m.message}, code=${m && m.code}`);
      }

      const newTries = Number(m.lady_tries_info && m.lady_tries_info.emerald_tries_amount);
      const newEmeralds = Number(m.lady_stats && m.lady_stats.emeralds);
      const newCredits = Number(m.lady_stats && m.lady_stats.credits);
      const owned = Number(m.total_zone_rewards_count && m.total_zone_rewards_count.owned);
      const total = Number(m.total_zone_rewards_count && m.total_zone_rewards_count.total);
      const newGrid = validGrid(m.updated_map);

      if (![newTries, newEmeralds, newCredits, owned, total].every(Number.isFinite) || !newGrid) {
        throw new Error('The click reply is missing tries, emeralds, diamonds, counts or the grid. Stopping.');
      }

      // Diamonds must never drop
      if (newCredits < diamondsStart) {
        throw new Error(`DIAMONDS WENT DOWN (${diamondsStart} -> ${newCredits}) after a click. Stopping everything.`);
      }

      tries = newTries;
      emeralds = newEmeralds;
      grid = newGrid;
      price = m.open_square_price_info && m.open_square_price_info.price;
      clicks++;

      const got = (m.rewards || []).map(x => x.type_name).filter(Boolean).join('+') || 'nothing';

      console.log(
        `🖱️ Click row ${r + 1}, col ${k + 1}: ${got} | zone ${owned}/${total} | tries ${tries} | emeralds ${emeralds}`
      );

      if (owned >= total) {

        console.log(`🏆 Zone "${zone.name}" is ${owned}/${total}. is_zone_completed=${m.is_zone_completed}`);

        // First time we see a finish: log the whole reply (without the grid)
        const copy = Object.assign({}, m);
        delete copy.updated_map;
        console.log(`🧾 Finishing reply: ${safeText(copy).slice(0, 3000)}`);

        return 'done';

      }

    }

  }


  // ==============================================================
  // 🏁 ALL PRIORITY ZONES DONE
  // ==============================================================

  async function finishEvent(eventId, state, allowDeact) {   // CHANGED: allowDeact added

    console.log('✅ All priority zones of this event are done.');

    if (!state.ev.is_flashback) {
      console.log('ℹ️ This is a live event, it cannot be deactivated. Moving on.');
      return;
    }

    if (state.ev.can_be_deactivated !== true) {
      console.log('ℹ️ The game says this flashback cannot be deactivated. Moving on.');
      return;
    }

    // NEW: the second pass never deactivates (so it can never loop). The next run takes care of it.
    if (!allowDeact) {
      console.log('ℹ️ Second pass: not deactivating now. The next run will do it.');
      return;
    }

    // Make sure we are not left inside a zone
    const activeId = state.ev.active_zone_id;

    if (activeId !== null && activeId !== undefined) {
      await exitZone(eventId, activeId);
    }

    console.log('🔚 Deactivating the flashback to free the slot...');

    const res = await runGraphQL({
      operationName: 'DeactivateEvent',
      query: DEACTIVATE_MUTATION,
      variables: { eventId }
    });

    const data = gqlCheck(res, 'Deactivate event');
    const m = data && data.globalevent && data.globalevent.DeactivateEventMutation;

    if (!m || m.status !== 1) {
      throw new Error(`Deactivate failed. Status=${m && m.status}, message=${m && m.message}`);
    }

    deactivatedSomething = true;   // NEW

    const header = await readHeader();
    const stillThere = header.banners.some(b => b.id === eventId);

    console.log(
      `✅ Flashback deactivated. Banner gone: ${!stillThere} | empty slot showing: ${header.emptyEventSlot}`
    );

  }


  // ==============================================================
  // 🎮 PLAY ONE EVENT
  // ==============================================================

  async function playEvent(entry, allowDeact) {   // CHANGED: allowDeact added

    const eventId = entry.id;

    await page.goto(`${BASE}/events/map.php?event_id=${eventId}`, {
      waitUntil: 'domcontentloaded',
      timeout: 60000
    });

    let state = await readState(eventId);

    console.log(`🗺️ ${state.ev.title} (${eventId}) | flashback: ${state.ev.is_flashback} | can be played: ${state.ev.can_be_played}`);

    if (state.ev.can_be_played !== true) {
      console.log('⏭️ The game says this event cannot be played right now. Skipping.');
      return;
    }

    // ---- turn your zone numbers into the game's zones
    const wanted = [];

    entry.zones.forEach(pos => {

      const z = state.zones[pos - 1];

      if (!z) {
        console.log(`⚠️ Zone number ${pos} does not exist in this event. Ignored.`);
        return;
      }

      wanted.push({ pos, id: Number(z.id), name: z.name });

    });

    if (wanted.length === 0) {
      console.log('⏭️ None of your zone numbers match a zone of this event. Skipping.');
      return;
    }

    console.log(
      '📌 Your zones, in order: ' +
      wanted.map(w => `${w.pos}=${w.name} (${w.id})`).join(' ; ')
    );

    let reEnterUsed = false;
    let exits = 0;

    for (let round = 0; round < 30; round++) {

      if (round > 0) state = await readState(eventId);

      const info = wanted.map(w => {

        const z = state.zones.find(x => Number(x.id) === w.id);

        if (!z) throw new Error(`Zone ${w.id} disappeared from the event data.`);

        return { w, z, c: counts(z) };

      });

      if (round === 0) {
        console.log('📊 Progress: ' + info.map(x => `${x.w.name} ${x.c.owned}/${x.c.total}`).join(' | '));
      }

      const pending = info.filter(x => x.c.owned < x.c.total);

      if (pending.length === 0) {
        await finishEvent(eventId, state, allowDeact);   // CHANGED
        return;
      }

      const activeId = state.ev.active_zone_id;
      const inside = (activeId !== null && activeId !== undefined) ? Number(activeId) : null;

      // ---- inside a zone we do not want (finished or not on the list): leave it
      let insidePending = null;

      if (inside !== null) {

        insidePending = pending.find(x => Number(x.z.id) === inside) || null;

        if (!insidePending) {

          console.log(`ℹ️ Inside zone ${inside}, which is finished or not on your list. Leaving it.`);

          exits++;

          if (exits > 10) throw new Error('Too many zone exits in one run. Stopping.');

          await exitZone(eventId, inside);
          continue;

        }

      }

      // ---- tries first: nothing to do without them
      if (state.tries < 1) {
        console.log(`⏹️ No tries right now (next one in ${state.regenSeconds}s). Nothing to do.`);
        return;
      }

      // ---- get into a zone and get its grid
      let target;
      let grid = null;
      let price = null;

      if (insidePending) {

        target = insidePending;

        console.log(`📍 Already inside "${target.w.name}" (${target.c.owned}/${target.c.total}). Continuing there.`);

        grid = validGrid(target.z.map);
        price = target.z.open_square_price_info && target.z.open_square_price_info.price;

        if (!grid) {

          // The game gave no grid for the zone we are in: leave and re-enter it once.
          if (reEnterUsed) throw new Error('No grid even after re-entering the zone. Stopping.');

          if (!isOpen(target.z)) throw new Error('The zone we are in is not reported as open. Stopping.');

          reEnterUsed = true;

          console.log('ℹ️ No grid for the current zone. Leaving and re-entering it once.');

          await exitZone(eventId, target.z.id);

          const r = await enterZone(eventId, target.z);
          grid = r.grid;
          price = r.price;

        }

      } else {

        target = pending.find(x => isOpen(x.z));

        if (!target) {
          console.log(
            '⏳ No open zone on your list right now: ' +
            pending.map(x => `${x.w.name} (locked=${x.z.is_locked}, wait=${x.z.time_left_until_unlocked}s)`).join(' ; ')
          );
          return;
        }

        console.log(`🎯 Picked zone "${target.w.name}" (${target.c.owned}/${target.c.total}).`);

        const r = await enterZone(eventId, target.z);
        grid = r.grid;
        price = r.price;

      }

      // ---- play it
      const result = await clickLoop(eventId, target.z, grid, price, state.tries);

      if (result === 'stopped') return;

      // zone finished: leave it, then the next round re-reads everything
      await exitZone(eventId, target.z.id);

    }

    throw new Error('Too many rounds in one run. Stopping.');

  }


  // ==============================================================
  // 🔓 ACTIVATE A FLASHBACK (free only, slot must be empty)
  // ==============================================================

  async function tryActivate(entry) {

    const eventId = entry.id;

    // ---- is there anything left to play there? (do not burn the slot for nothing)
    const zres = await runGraphQL({
      operationName: 'MapsEventData',
      query: ZONES_ONLY_QUERY,
      variables: { eventId }
    });

    if (zres && zres.errors) {
      console.log('⏭️ Could not read the zones of this event before activating. Not activating.');
      return false;
    }

    const zones = zres && zres.data && zres.data.maps && zres.data.maps.ZonesInfo;

    if (!Array.isArray(zones)) {
      console.log('⏭️ No zone data for this event. Not activating.');
      return false;
    }

    let anyPending = false;
    let anyValid = false;

    for (const pos of entry.zones) {

      const z = zones[pos - 1];

      if (!z) continue;

      const owned = Number(z.total_rewards_count && z.total_rewards_count.owned);
      const total = Number(z.total_rewards_count && z.total_rewards_count.total);

      if (!Number.isFinite(owned) || !Number.isFinite(total) || total <= 0) {
        console.log('⏭️ Cannot tell how much of your zones is done. Not activating.');
        return false;
      }

      anyValid = true;

      if (owned < total) anyPending = true;

    }

    if (!anyValid) {
      console.log('⏭️ None of your zone numbers match this event. Not activating.');
      return false;
    }

    if (!anyPending) {
      console.log('⏭️ All your zones of this event are already done. Not activating.');
      return false;
    }

    // ---- read the whole map events list (all pages) and find this event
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
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
              'X-Requested-With': 'XMLHttpRequest'
            },
            body: new URLSearchParams({
              'event_types[]': 'map',
              'ignore_won_rewards': 'false',
              type: 'loadMoreEvents',
              offset: String(offset),
              name: ''
            }),
            credentials: 'same-origin',
            signal: ctrl.signal
          });

          j = await response.json();

        } finally {
          clearTimeout(timer);
        }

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

    const ev = allEvents.find(e => Number(e.id) === eventId);

    if (!ev) {
      console.log('⏭️ This event is not in the game\'s map events list. Not activating.');
      return false;
    }

    if (ev.is_flashback !== true || ev.can_be_activated !== true || !isFreeActivation(ev)) {
      console.log(
        `⏭️ Not free to activate right now (flashback=${ev.is_flashback}, can_be_activated=${ev.can_be_activated}, ` +
        `price=${safeText(ev.activation_price)}). Skipping.`
      );
      return false;
    }

    // ---- activate with a diamond check around it
    const before = await getStats();

    console.log(`🎯 Activating flashback "${ev.title}" (${eventId}). Diamonds before: ${before.credits}`);

    const act = await page.evaluate(async ({ id, base }) => {

      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 60000);

      try {

        const response = await fetch(`${base}/ajax/events.php`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'X-Requested-With': 'XMLHttpRequest'
          },
          body: new URLSearchParams({ type: 'activateEvent', event_id: String(id) }),
          credentials: 'same-origin',
          signal: ctrl.signal
        });

        return await response.json();

      } finally {
        clearTimeout(timer);
      }

    }, { id: eventId, base: BASE });

    if (!act || act.status !== 1) {
      console.log(`❌ Activation refused. Status=${act && act.status}. Skipping this event.`);
      return false;
    }

    const after = await getStats();

    if (after.credits < before.credits) {
      throw new Error(`Diamonds went down during activation (${before.credits} -> ${after.credits}). Stopping.`);
    }

    console.log(`✅ Flashback activated. Diamonds after: ${after.credits} (no change)`);

    return true;

  }


  // ==============================================================
  // 🚀 MAIN
  // ==============================================================

  const config = parseConfig(process.env.MAPS_CONFIG);

  if (!config) {
    console.log('🗺️ Maps: no events in MAPS_CONFIG (switched off or empty). Nothing to do.');
    return;
  }

  console.log(`🗺️ Maps: ${config.length} event(s) in the list: ${config.map(e => e.id).join(', ')}`);

  // NEW: the loop over the list is now a function, so it can run a second time
  async function pass(allowDeact) {

    for (const entry of config) {

      console.log(DIVIDER);
      console.log(`🗺️ Event ${entry.id}${entry.name ? ' (' + entry.name + ')' : ''} | zone numbers: ${entry.zones.join(',')}`);

      const header = await readHeader();
      const banner = header.banners.find(b => b.id === entry.id);

      if (banner) {

        if (banner.type !== 'map') {
          console.log(`⏭️ Event ${entry.id} is a "${banner.type}" event, not a maps event. Skipping.`);
          continue;
        }

        console.log(
          banner.isFb
            ? `📺 "${banner.title}" is an active flashback. Playing it.`
            : `📺 "${banner.title}" is a live event. Playing it.`
        );

        await playEvent(entry, allowDeact);   // CHANGED
        continue;

      }

      // not in the header: neither live nor an active flashback
      const anyFb = header.banners.some(b => b.isFb);

      if (anyFb) {
        console.log('⏭️ Not live, not active, and another flashback is already in the slot. Skipping (no activation).');
        continue;
      }

      if (!header.emptyEventSlot) {
        console.log('⏭️ Not live and no empty flashback event slot is showing. Skipping (no activation).');
        continue;
      }

      console.log('🔎 Not live and not active, and the event slot is empty. Checking if it can be activated...');

      const activated = await tryActivate(entry);

      if (!activated) continue;

      await playEvent(entry, allowDeact);   // CHANGED

    }

  }

  await pass(true);   // NEW

  // NEW: a flashback was deactivated, so go through the list once more from the top (no more deactivations)
  if (deactivatedSomething) {
    console.log(DIVIDER);
    console.log('🔁 A flashback was deactivated. Second pass, so the freed slot can be used (no more deactivations).');
    await pass(false);
  }

  console.log(DIVIDER);
  console.log('🏁 Maps finished.');

};
