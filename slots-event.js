// ================================================================
// 🎰 SLOTS EVENT (live + flashback) - requests only, no clicking on the page
// ================================================================
//
// Config comes from the env variable SLOTS_CONFIG (later sent by the trigger GAS
// from your Slots sheet). Format, events already in play order:
//   [{"id":523,"name":"Cloud dreams","boxes":[1,3]}]
// "boxes" are positions in the game's box list for that event
// (1 = first box the game lists = the cheapest one), in the order you want to finish them.
//
// Per event id, in order:
//   - header banner, live             -> play it
//   - header banner, active flashback -> play it
//   - no banner, another flashback active -> skip this id
//   - no banner, empty flashback slot -> activate (free only), then play
//
// Playing:
//   1. pending items of a box = total - 1 - owned (the final prize is never bought).
//      A box is done when owned = total.
//   2. X = coins still needed for all target boxes - coins we hold.
//   3. While X > 0: spin (needs tries, spin price exactly in emeralds, emerald floor).
//      Only when jokers = 0 a joker pack may be bought (one pack, emeralds only):
//      need = X / 10 jokers, biggest pack first, buy the first pack where need >= 80% of its size.
//      Below 80% of the smallest pack: spin without jokers.
//   4. Then spend coins on items, box by box in your order, one request at a time.
//   5. Flashback with every target box done -> deactivate (frees the slot).
//
// Diamond safety: diamonds must never drop (checked in every reply).
// Any unexpected reply stops the run.
// ================================================================

module.exports = async function runSlotsEvent(page) {

  const DIVIDER = '────────────────────────────────────────────────────────────────────────────────';
  const GRAPHQL_URL = 'https://v3.g.ladypopular.com/api/graphql/index.php';

  const EMERALD_FLOOR = 100;      // never go below this many emeralds because of a spin or a pack
  const COINS_PER_JOKER = 10;     // your average: one joker spin is worth about 10 coins
  const PACK_PERCENT = 0.8;       // 80% rule
  const SAFETY_MAX_SPINS = 300;   // only a safety stop against a runaway loop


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
      console.log(`❌ SLOTS_CONFIG is not valid JSON: ${e.message}`);
      return null;
    }

    const arr = Array.isArray(parsed) ? parsed : (parsed && parsed.events);

    if (!Array.isArray(arr)) {
      console.log('❌ SLOTS_CONFIG has no list of events.');
      return null;
    }

    const out = [];

    for (const e of arr) {

      const id = Number(e && e.id);

      const boxesRaw = Array.isArray(e && e.boxes)
        ? e.boxes
        : String((e && e.boxes) || '').split(',');

      const boxes = [];

      boxesRaw.map(z => Number(String(z).trim())).forEach(z => {
        if (Number.isInteger(z) && z >= 1 && !boxes.includes(z)) boxes.push(z);
      });

      if (!Number.isInteger(id) || id <= 0 || boxes.length === 0) {
        console.log(`⚠️ Skipping a config entry with no usable id or boxes: id=${e && e.id}`);
        continue;
      }

      out.push({ id, name: (e && e.name) || '', boxes });

    }

    return out.length ? out : null;

  }


  // ==============================================================
  // 🆓 "IS THIS ACTIVATION FREE?" CHECK (same rule as maps/teleport/memory)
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

  const EVENT_QUERY = `query SlotEventData($eventId: Int!) {
  slot(eventId: $eventId) {
    EventInfo(eventId: $eventId) {
      id
      title
      is_flashback
      can_be_deactivated
      can_be_activated
      can_be_played
      total_rewards_count {
        total
        owned
      }
      tries_info {
        emerald_tries_amount
        max_emerald_tries_amount
        time_until_regenerate_emerald_try
        jokers_owned
        coins
        spin_price {
          credits
          emeralds
          dollars
        }
      }
      game_info {
        jokers_packs {
          amount
          price {
            credits
            emeralds
            dollars
          }
        }
      }
      zones_info {
        id
        name
        reward_coins_price
        total_rewards_count {
          total
          owned
        }
      }
    }
  }
}`;

  const SPIN_MUTATION = `mutation EventSlotSpinRolls($eventId: Int!) {
  slot {
    SpinRollsMutation(eventId: $eventId) {
      status
      message
      show_credits
      tries_info {
        emerald_tries_amount
        max_emerald_tries_amount
        time_until_regenerate_emerald_try
        jokers_owned
        coins
        spin_price {
          credits
          emeralds
          dollars
        }
      }
      lady_stats {
        emeralds
        credits
        dollars
        fashion_points
      }
    }
  }
}`;

  const BUY_JOKERS_MUTATION = `mutation EventSlotBuyJokers($eventId: Int!, $packId: Int!) {
  slot {
    BuyJokersMutation(eventId: $eventId, packId: $packId) {
      status
      message
      show_credits
      jokers_owned
      lady_stats {
        emeralds
        credits
        dollars
        fashion_points
      }
    }
  }
}`;

  const BUY_REWARD_MUTATION = `mutation EventSlotBuyReward($eventId: Int!, $zoneId: Int!, $rewardsCount: Int) {
  slot {
    BuyRewardMutation(eventId: $eventId, zoneId: $zoneId, rewardsCount: $rewardsCount) {
      status
      message
      total_rewards_count {
        id
        total
        owned
      }
      lady_stats {
        emeralds
        credits
        dollars
        fashion_points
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

  // GitHub hides square brackets in logs, so swap them for round ones
  function safeText(obj) {
    return JSON.stringify(obj).replace(/\[/g, '(').replace(/\]/g, ')');
  }

  // A price is "emeralds only" when emeralds > 0 and there is no diamond / dollar part
  function emeraldsOnly(price) {

    return !!price &&
      Number(price.emeralds) > 0 &&
      !(Number(price.credits) > 0) &&
      !(Number(price.dollars) > 0);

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

  // Reads emeralds and diamonds from a reply's lady_stats block
  function readLadyStats(block, label) {

    const emeralds = Number(block && block.emeralds);
    const credits = Number(block && block.credits);

    if (!Number.isFinite(emeralds) || !Number.isFinite(credits)) {
      throw new Error(`${label}: reply has no emeralds / diamonds. Stopping.`);
    }

    return { emeralds, credits };

  }

  // Reads one box (zone) of the event into a simple object
  function readBox(z, pos) {

    const owned = Number(z.total_rewards_count && z.total_rewards_count.owned);
    const total = Number(z.total_rewards_count && z.total_rewards_count.total);
    const price = Number(z.reward_coins_price);

    if (!Number.isFinite(owned) || !Number.isFinite(total) || total <= 0 || !Number.isFinite(price) || price <= 0) {
      throw new Error(`Could not read count or price of box "${z.name}" (${z.id}).`);
    }

    return { pos, id: Number(z.id), name: z.name, price, owned, total };

  }

  // done = owned equals total. pending = items we still have to buy (final prize is not bought)
  function isDone(b) {
    return b.owned >= b.total;
  }

  function pendingOf(b) {
    return isDone(b) ? 0 : Math.max(0, b.total - 1 - b.owned);
  }

  function coinsNeeded(boxes) {
    return boxes.reduce((sum, b) => sum + pendingOf(b) * b.price, 0);
  }

  // Which joker pack to buy. Biggest emerald pack first; first one where
  // need >= 80% of the pack size wins. Returns null when no pack qualifies.
  function pickPack(needJokers, packs) {

    const list = packs
      .map((p, index) => ({
        index,
        amount: Number(p.amount),
        cost: Number(p.price && p.price.emeralds),
        ok: emeraldsOnly(p.price) && Number(p.amount) > 0
      }))
      .filter(p => p.ok)
      .sort((a, b) => b.amount - a.amount);

    for (const p of list) {
      if (needJokers >= PACK_PERCENT * p.amount) return p;
    }

    return null;

  }


  // ==============================================================
  // 🧭 HEADER READER (live / active flashback / empty slot)
  // ==============================================================

  async function readHeader() {

    await page.goto('https://v3.g.ladypopular.com/guild.php', {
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
      operationName: 'SlotEventData',
      query: EVENT_QUERY,
      variables: { eventId }
    });

    const data = gqlCheck(res, 'Slots event read');
    const ev = data && data.slot && data.slot.EventInfo;

    if (!ev || !Array.isArray(ev.zones_info) || !ev.tries_info || !ev.game_info) {
      throw new Error('Slots event data is missing from the reply.');
    }

    const t = ev.tries_info;

    const tries = Number(t.emerald_tries_amount);
    const jokers = Number(t.jokers_owned);
    const coins = Number(t.coins);

    if (![tries, jokers, coins].every(Number.isFinite)) {
      throw new Error('Could not read tries, jokers or coins.');
    }

    return {
      ev,
      zones: ev.zones_info,
      packs: Array.isArray(ev.game_info.jokers_packs) ? ev.game_info.jokers_packs : [],
      tries,
      jokers,
      coins,
      spinPrice: t.spin_price,
      regenSeconds: Number(t.time_until_regenerate_emerald_try)
    };

  }


  // ==============================================================
  // 🏁 ALL TARGET BOXES DONE
  // ==============================================================

  async function finishEvent(eventId, state) {

    console.log('✅ All target boxes of this event are done.');

    if (!state.ev.is_flashback) {
      console.log('ℹ️ This is a live event, it cannot be deactivated. Moving on.');
      return;
    }

    if (state.ev.can_be_deactivated !== true) {
      console.log('ℹ️ The game says this flashback cannot be deactivated. Moving on.');
      return;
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

    const header = await readHeader();
    const stillThere = header.banners.some(b => b.id === eventId);

    console.log(
      `✅ Flashback deactivated. Banner gone: ${!stillThere} | empty slot showing: ${header.emptyEventSlot}`
    );

  }


  // ==============================================================
  // 🎮 PLAY ONE EVENT
  // ==============================================================

  async function playEvent(entry) {

    const eventId = entry.id;

    await page.goto(`https://v3.g.ladypopular.com/events/slot.php?event_id=${eventId}`, {
      waitUntil: 'domcontentloaded',
      timeout: 60000
    });

    let state = await readState(eventId);

    console.log(`🎰 ${state.ev.title} (${eventId}) | flashback: ${state.ev.is_flashback} | can be played: ${state.ev.can_be_played}`);

    if (state.ev.can_be_played !== true) {
      console.log('⏭️ The game says this event cannot be played right now. Skipping.');
      return;
    }

    // ---- turn your box numbers into the game's boxes
    const boxes = [];

    entry.boxes.forEach(pos => {

      const z = state.zones[pos - 1];

      if (!z) {
        console.log(`⚠️ Box number ${pos} does not exist in this event. Ignored.`);
        return;
      }

      boxes.push(readBox(z, pos));

    });

    if (boxes.length === 0) {
      console.log('⏭️ None of your box numbers match a box of this event. Skipping.');
      return;
    }

    console.log('📌 Your boxes, in order: ' + boxes.map(b => `${b.pos}=${b.name} (${b.id}, ${b.price} coins per item)`).join(' ; '));
    console.log('📊 Progress: ' + boxes.map(b => `${b.name} ${b.owned}/${b.total}`).join(' | '));

    // ---- everything already done?
    if (boxes.every(b => pendingOf(b) === 0)) {
      await finishEvent(eventId, state);
      return;
    }

    // ---- starting numbers
    const stats = await getStats();
    const diamondsStart = stats.credits;

    let emeralds = stats.emeralds;
    let tries = state.tries;
    let jokers = state.jokers;
    let coins = state.coins;
    let spinPrice = state.spinPrice;
    const packs = state.packs;

    console.log(`💎 Emeralds: ${emeralds} | diamonds: ${diamondsStart} | tries: ${tries} | jokers: ${jokers} | coins: ${coins}`);
    console.log('🧺 Joker packs: ' + packs.map(p => `${p.amount} for ${safeText(p.price)}`).join(' ; '));

    const checkDiamonds = (credits, what) => {
      if (credits < diamondsStart) {
        throw new Error(`DIAMONDS WENT DOWN (${diamondsStart} -> ${credits}) after ${what}. Stopping everything.`);
      }
    };

    // ==============================================================
    // 🎰 SPIN LOOP
    // ==============================================================

    let spins = 0;

    while (true) {

      const x = coinsNeeded(boxes) - coins;

      if (x <= 0) {
        console.log(`🎯 Target coins reached (coins ${coins}). Done spinning.`);
        break;
      }

      if (tries < 1) {
        console.log(`⏹️ No tries left (next one in ${state.regenSeconds}s at the start of the run). Stopping spins. Still need ${x} coins.`);
        break;
      }

      if (!emeraldsOnly(spinPrice)) {
        console.log(`⏹️ The next spin is not priced in emeralds only (${safeText(spinPrice)}). Stopping, nothing sent.`);
        break;
      }

      const spinCost = Number(spinPrice.emeralds);

      // ---- joker pack, only at 0 jokers, only one pack
      if (jokers === 0) {

        const needJokers = Math.ceil(x / COINS_PER_JOKER);
        const pick = pickPack(needJokers, packs);

        if (!pick) {
          console.log(`ℹ️ Need about ${needJokers} jokers, below ${PACK_PERCENT * 100}% of the smallest pack. Spinning without jokers.`);
        } else if (emeralds - pick.cost - spinCost < EMERALD_FLOOR) {
          console.log(`ℹ️ The ${pick.amount}-pack (${pick.cost} emeralds) would take us under ${EMERALD_FLOOR} emeralds. Spinning without jokers.`);
        } else {

          console.log(`🃏 Need about ${needJokers} jokers. Buying the ${pick.amount}-pack for ${pick.cost} emeralds.`);

          const res = await runGraphQL({
            operationName: 'EventSlotBuyJokers',
            query: BUY_JOKERS_MUTATION,
            variables: { eventId, packId: pick.index }
          });

          const data = gqlCheck(res, 'Buy jokers');
          const m = data && data.slot && data.slot.BuyJokersMutation;

          if (!m || m.status !== 1) {
            throw new Error(`Buy jokers failed. Status=${m && m.status}, message=${m && m.message}`);
          }

          const ls = readLadyStats(m.lady_stats, 'Buy jokers');

          checkDiamonds(ls.credits, 'buying jokers');

          const newJokers = Number(m.jokers_owned);

          // the game must confirm exactly what we expected
          if (newJokers !== jokers + pick.amount || ls.emeralds !== emeralds - pick.cost) {
            throw new Error(
              `Joker purchase did not match: jokers ${jokers} -> ${newJokers} (expected +${pick.amount}), ` +
              `emeralds ${emeralds} -> ${ls.emeralds} (expected -${pick.cost}). Stopping.`
            );
          }

          jokers = newJokers;
          emeralds = ls.emeralds;

          console.log(`✅ Jokers: ${jokers} | emeralds: ${emeralds}`);

        }

      }

      // ---- emerald floor for the spin
      if (emeralds - spinCost < EMERALD_FLOOR) {
        console.log(`⏹️ A spin would take us under ${EMERALD_FLOOR} emeralds (have ${emeralds}). Stopping spins.`);
        break;
      }

      spins++;

      if (spins > SAFETY_MAX_SPINS) {
        throw new Error(`More than ${SAFETY_MAX_SPINS} spins in one run. Stopping.`);
      }

      const jokersBefore = jokers;
      const coinsBefore = coins;

      const res = await runGraphQL({
        operationName: 'EventSlotSpinRolls',
        query: SPIN_MUTATION,
        variables: { eventId }
      });

      const data = gqlCheck(res, 'Spin');
      const m = data && data.slot && data.slot.SpinRollsMutation;

      if (!m || m.status !== 1) {
        throw new Error(`Spin failed. Status=${m && m.status}, message=${m && m.message}`);
      }

      const ti = m.tries_info;
      const ls = readLadyStats(m.lady_stats, 'Spin');

      const newTries = Number(ti && ti.emerald_tries_amount);
      const newJokers = Number(ti && ti.jokers_owned);
      const newCoins = Number(ti && ti.coins);

      if (![newTries, newJokers, newCoins].every(Number.isFinite) || !ti.spin_price) {
        throw new Error('The spin reply is missing tries, jokers, coins or the next price. Stopping.');
      }

      checkDiamonds(ls.credits, 'a spin');

      tries = newTries;
      jokers = newJokers;
      coins = newCoins;
      emeralds = ls.emeralds;
      spinPrice = ti.spin_price;

      console.log(
        `🎰 Spin ${spins}: jokers ${jokersBefore} -> ${jokers} | coins ${coinsBefore} -> ${coins} (+${coins - coinsBefore}) | ` +
        `tries ${tries} | emeralds ${emeralds}`
      );

    }

    // ==============================================================
    // 🛒 SPEND THE COINS (box by box, in your order, one item per request)
    // ==============================================================

    let bought = 0;

    for (const b of boxes) {

      while (pendingOf(b) > 0 && coins >= b.price) {

        const res = await runGraphQL({
          operationName: 'EventSlotBuyReward',
          query: BUY_REWARD_MUTATION,
          variables: { eventId, zoneId: b.id, rewardsCount: 1 }
        });

        const data = gqlCheck(res, 'Buy item');
        const m = data && data.slot && data.slot.BuyRewardMutation;

        if (!m || m.status !== 1) {
          throw new Error(`Buy item failed. Status=${m && m.status}, message=${m && m.message}`);
        }

        const owned = Number(m.total_rewards_count && m.total_rewards_count.owned);
        const total = Number(m.total_rewards_count && m.total_rewards_count.total);

        if (!Number.isFinite(owned) || !Number.isFinite(total)) {
          throw new Error('The buy reply has no box count. Stopping.');
        }

        const ls = readLadyStats(m.lady_stats, 'Buy item');

        checkDiamonds(ls.credits, 'buying an item');

        b.owned = owned;
        b.total = total;
        coins -= b.price;
        bought++;

        console.log(`🛒 Box "${b.name}": item bought | ${b.owned}/${b.total} | coins left (calculated): ${coins}`);

      }

      if (isDone(b)) {
        console.log(`🏆 Box "${b.name}" is complete (${b.owned}/${b.total}).`);
      }

    }

    console.log(`🧾 Run summary: ${spins} spin(s), ${bought} item(s) bought.`);

    // ---- read the real numbers again and decide about deactivating
    state = await readState(eventId);

    console.log(`🔎 After the run: coins ${state.coins} (calculated ${coins}) | tries ${state.tries} | jokers ${state.jokers}`);

    const finalBoxes = entry.boxes
      .map(pos => state.zones[pos - 1] ? readBox(state.zones[pos - 1], pos) : null)
      .filter(Boolean);

    console.log('📊 Progress: ' + finalBoxes.map(b => `${b.name} ${b.owned}/${b.total}`).join(' | '));

    if (finalBoxes.length > 0 && finalBoxes.every(b => pendingOf(b) === 0)) {
      await finishEvent(eventId, state);
    }

  }


  // ==============================================================
  // 🔓 ACTIVATE A FLASHBACK (free only, slot must be empty)
  // ==============================================================

  async function tryActivate(entry) {

    const eventId = entry.id;

    // ---- is there anything left to buy there? (do not burn the slot for nothing)
    // If this read does not work we carry on, the free check below still protects us.
    try {

      const res = await runGraphQL({
        operationName: 'SlotEventData',
        query: EVENT_QUERY,
        variables: { eventId }
      });

      const ev = res && res.data && res.data.slot && res.data.slot.EventInfo;

      if (res && !res.errors && ev && Array.isArray(ev.zones_info)) {

        let anyValid = false;
        let anyPending = false;

        for (const pos of entry.boxes) {

          const z = ev.zones_info[pos - 1];

          if (!z) continue;

          const b = readBox(z, pos);

          anyValid = true;

          if (pendingOf(b) > 0) anyPending = true;

        }

        if (!anyValid) {
          console.log('⏭️ None of your box numbers match this event. Not activating.');
          return false;
        }

        if (!anyPending) {
          console.log('⏭️ All your boxes of this event are already done. Not activating.');
          return false;
        }

      } else {
        console.log('ℹ️ Could not read the event before activating. Continuing with the free check.');
      }

    } catch (e) {
      console.log(`ℹ️ Pre-check failed (${e.message}). Continuing with the free check.`);
    }

    // ---- read the whole slot events list (all pages) and find this event
    const allEvents = await page.evaluate(async () => {

      const out = [];
      let offset = 0;

      for (let i = 0; i < 30; i++) {

        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 60000);

        let j;

        try {

          const response = await fetch('https://v3.g.ladypopular.com/ajax/events.php', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
              'X-Requested-With': 'XMLHttpRequest'
            },
            body: new URLSearchParams({
              'event_types[]': 'slot',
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

    });

    const ev = allEvents.find(e => Number(e.id) === eventId);

    if (!ev) {
      console.log('⏭️ This event is not in the game\'s slot events list. Not activating.');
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

    const act = await page.evaluate(async (id) => {

      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 60000);

      try {

        const response = await fetch('https://v3.g.ladypopular.com/ajax/events.php', {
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

    }, eventId);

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

  const config = parseConfig(process.env.SLOTS_CONFIG);

  if (!config) {
    console.log('🎰 Slots: no events in SLOTS_CONFIG (switched off or empty). Nothing to do.');
    return;
  }

  console.log(`🎰 Slots: ${config.length} event(s) in the list: ${config.map(e => e.id).join(', ')}`);

  for (const entry of config) {

    console.log(DIVIDER);
    console.log(`🎰 Event ${entry.id}${entry.name ? ' (' + entry.name + ')' : ''} | box numbers: ${entry.boxes.join(',')}`);

    const header = await readHeader();
    const banner = header.banners.find(b => b.id === entry.id);

    if (banner) {

      if (banner.type !== 'slot') {
        console.log(`⏭️ Event ${entry.id} is a "${banner.type}" event, not a slots event. Skipping.`);
        continue;
      }

      console.log(
        banner.isFb
          ? `📺 "${banner.title}" is an active flashback. Playing it.`
          : `📺 "${banner.title}" is a live event. Playing it.`
      );

      await playEvent(entry);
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

    await playEvent(entry);

  }

  console.log(DIVIDER);
  console.log('🏁 Slots finished.');

};
