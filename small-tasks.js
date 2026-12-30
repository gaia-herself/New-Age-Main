// ================================================================
// 🧺 SMALL TASKS (one game page, many small jobs)
// ================================================================
//
// 1) Guild attack      (loads guild.php, same logic as before)
// 2) Claim duel rewards (1 blind request)
// 3) Boyfriend kiss     (1 blind request)
// 4) Daily tasks        (claim ready tasks, then only ready chests)
// 5) Guild show         (1 read, join the first open spot if cooldown is over)
// 6) Apartment income   (1 blind request)
// 7) Daily wheel        (free spins only)
// 8) Buy windows        (furniture item 726, up to 2 carts of 100, only if 50,000 $ stays)   // CHANGED
//    (Buy FP is commented out below, kept in case we go back to it)                          // NEW
// 9) Stats & achievements
//
// Everything after task 1 runs from the same guild page. One request at a time,
// no retries of any action (window adds are sent 10 at a time).                              // CHANGED
// Each task has its own error catch: the others still run,
// and the group reports "failed" at the end with the names.
// This file loads no other files.
// Server: the game address comes from process.env.LP_BASE (set by mspc.js after login).
// ================================================================

module.exports = async function runSmallTasks(page) {

  // ---------------- ON / OFF SWITCHES ----------------
  const RUN = {
    guildAttack: true,
    claimRewards: true,
    boyfriendKiss: true,
    dailyTasks: true,
    guildShow: true,
    apartment: true,
    dailyWheel: true,
    // buyFP: true,          // CHANGED: commented out
    buyWindows: true,        // NEW
    statsAndAchievements: true
  };

  // ---------------- SETTINGS ----------------
  const BASE = process.env.LP_BASE || 'https://v3.g.ladypopular.com';
  const GUILD_URL = `${BASE}/guild.php`;
  const SHOW_COOLDOWN_MIN = 120;
  const RESERVE_DOLLARS = 50000;   // dollars never go below this
  // const FP_AMOUNT = 505;        // FP bought per run          // CHANGED: commented out
  // const FP_PRICE = 45450;       // its price in dollars       // CHANGED: commented out
  const WINDOW_ID = 726;           // NEW: furniture window, 260 $ for 3 FP
  const WINDOW_PRICE = 260;        // NEW
  const CARTS_PER_RUN = 2;         // NEW
  const WAVE_SIZE = 10;            // NEW: adds sent at the same time
  const WAVES = 10;                // NEW: 10 waves = 100 windows
  const CART_COST = WINDOW_PRICE * WAVE_SIZE * WAVES;   // NEW: 26,000 $
  const LINE = '· · · · · · · · · · · · · · · · · · · ·';

  let pageReady = false;           // true once a game page is open


  // ==============================================================
  // 🔧 HELPERS
  // ==============================================================

  async function ensureGamePage() {
    if (pageReady) return;
    await page.goto(GUILD_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    pageReady = true;
  }

  // one request from inside the page, 60 s timeout, returns { http, text }
  async function requestText(method, path, body, accept) {
    return await page.evaluate(async ({ method, path, body, accept }) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 60000);
      try {
        const headers = { 'X-Requested-With': 'XMLHttpRequest' };
        if (accept) headers['Accept'] = accept;
        if (body) headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
        const res = await fetch(path, {
          method,
          headers,
          credentials: 'same-origin',
          signal: ctrl.signal,
          body: body ? new URLSearchParams(body).toString() : undefined
        });
        return { http: res.status, text: await res.text() };
      } finally {
        clearTimeout(timer);
      }
    }, { method, path, body: body || null, accept: accept || null });
  }

  async function requestJson(method, path, body, accept) {
    const r = await requestText(method, path, body, accept);
    try {
      return JSON.parse(r.text);
    } catch (e) {
      throw new Error(`${path.split('?')[0]} did not return data (HTTP ${r.http})`);
    }
  }


  // ==============================================================
  // 1️⃣ GUILD ATTACK (logic unchanged)
  // ==============================================================

  async function guildAttack() {

    console.log('🏰 Checking for active guild attack...');

    try {

      await page.goto(GUILD_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
      pageReady = true;

      await page.waitForTimeout(3000);

      const attackInfo = await page.evaluate(() => {

        const attackDiv = document.querySelector('#guildsAttack');
        if (!attackDiv) return { case: 'A' };

        const acceptBtn = attackDiv.querySelector('#duelAcceptAttackButton');
        const guildNameEl = attackDiv.querySelector('#guild-name');
        const guildName = guildNameEl ? guildNameEl.textContent.trim() : 'Unknown Guild';

        if (!acceptBtn) return { case: 'A' };

        if (acceptBtn.classList.contains('display-none')) return { case: 'B', guildName };

        const onclickAttr = acceptBtn.getAttribute('onclick') || '';
        const duelMatch = onclickAttr.match(/guildJoinDuel\((\d+)\)/);

        return { case: 'C', guildName, duelId: duelMatch ? duelMatch[1] : null };
      });

      if (attackInfo.case === 'A') {
        console.log('Case A - No active attack.');
        return;
      }

      if (attackInfo.case === 'B') {
        console.log(`Case B - Already joined. Club: ${attackInfo.guildName}`);
        return;
      }

      if (!attackInfo.duelId) {
        console.log(`Case C - Club: ${attackInfo.guildName} | ⚠️ Could not extract duel ID, aborting join.`);
        return;
      }

      const response = await requestJson('POST', '/ajax/guilds.php', { type: 'joinDuel', duel: attackInfo.duelId });
      const success = !!(response && response.status === 1);

      console.log(
        `Case C - Club: ${attackInfo.guildName} | Success: ${success}` +
        (success ? '' : ` | ${response && response.message ? response.message : 'no message'}`)
      );

    } catch (err) {
      console.log(`⚠️ Guild Attack script failed: ${err.message}`);
      throw err;
    }

  }


  // ==============================================================
  // 2️⃣ CLAIM BEAUTY PAGEANT DUEL REWARDS (blind)
  // ==============================================================

  async function claimRewards() {

    const res = await requestJson('POST', '/ajax/beauty_pageant.php', { action: 'claimAllDuelRewards' });

    console.log(
      `💰 Claim rewards status=${res.status}` +
      (res.status !== 1 && res.message ? ` | ${res.message}` : '')
    );

  }


  // ==============================================================
  // 3️⃣ BOYFRIEND KISS (blind)
  // ==============================================================

  async function boyfriendKiss() {

    const result = await requestJson('POST', '/ajax/boyfriend.php', { type: 'performAction', actionName: 'kiss' });

    if (!result || typeof result !== 'object') throw new Error('Invalid response from boyfriend API');

    if (result.status === 1) {
      console.log('💋 BF Kiss: success');
    } else {
      console.log(`💋 BF Kiss: cooldown / skipped (status ${result.status}${result.message ? ', ' + result.message : ''})`);
    }

  }


  // ==============================================================
  // 4️⃣ DAILY TASKS + CHESTS
  // ==============================================================

  async function dailyTasks() {

    const CHESTS = [
      { quest_id: '500001', chest_id: 1 },
      { quest_id: '500002', chest_id: 2 },
      { quest_id: '500003', chest_id: 3 }
    ];

    const problems = [];

    async function readPopup() {
      const j = await requestJson(
        'GET',
        '/ajax/battlepass/quests.php?type=getDailyQuestsPopup&page=players_ranking',
        null,
        'application/json, text/javascript, */*; q=0.01'
      );
      if (!j || !Array.isArray(j.quests)) throw new Error('daily quests popup has no task list');
      return j;
    }

    async function claim(quest_id, chest_id) {
      return await requestJson('POST', '/ajax/battlepass/quests.php', { type: 'giveDailyQuestReward', quest_id, chest_id });
    }

    // ---- read once
    let popup = null;
    try {
      popup = await readPopup();
    } catch (err) {
      problems.push(`popup read failed (${err.message})`);
      console.log(`❌ Failed to read the Daily Tasks popup: ${err.message}`);
    }

    // ---- claim every finished task
    if (popup) {

      const ready = popup.quests.filter(q => q.status === '4');

      console.log(`📋 Daily tasks ready to claim: ${ready.length}${ready.length ? ' (' + ready.map(q => q.id).join(', ') + ')' : ''}`);

      let claimed = 0;

      for (const q of ready) {
        try {
          const r = await claim(q.id, -1);
          console.log(`✅ Claimed task ${q.id} "${q.title}" | keys ${(q.reward && q.reward.battlepass_keys) || 0} | status ${r.status}`);
          if (r.status === 1) claimed++;
        } catch (err) {
          problems.push(`task ${q.id}`);
          console.log(`❌ Failed claiming task ${q.id}: ${err.message}`);
        }
      }

      // new keys can unlock a chest, so read once more
      if (claimed > 0) {
        try {
          popup = await readPopup();
        } catch (err) {
          popup = null;
          problems.push(`second popup read failed (${err.message})`);
          console.log(`❌ Failed to re-read the popup: ${err.message}`);
        }
      }

    }

    // ---- chests
    let chests = [];

    if (popup && typeof popup.popup === 'string') {
      chests = await page.evaluate((html) => {
        const doc = new DOMParser().parseFromString(html, 'text/html');
        return [...doc.querySelectorAll('.daily-chest[data-quest]')].map(c => ({
          quest_id: c.getAttribute('data-quest'),
          classes: c.className,
          ready: c.classList.contains('semi-opened'),
          known: c.classList.contains('semi-opened') || c.classList.contains('closed') || c.classList.contains('full-opened')
        }));
      }, popup.popup);
    }

    let toClaim;

    if (chests.length === 0) {
      console.log('⚠️ Could not see the chests in the popup. Trying all 3.');
      toClaim = CHESTS;
    } else {
      chests.filter(c => !c.known).forEach(c => console.log(`⚠️ Chest ${c.quest_id} has an unknown state: ${c.classes}`));
      toClaim = CHESTS.filter(ch => chests.some(c => c.quest_id === ch.quest_id && c.ready));
      console.log(`🎁 Chests ready to claim: ${toClaim.length}`);
    }

    for (const ch of toClaim) {
      try {
        const r = await claim(ch.quest_id, ch.chest_id);
        console.log(`🎉 Chest ${ch.chest_id} (${ch.quest_id}) | status ${r.status}`);
      } catch (err) {
        problems.push(`chest ${ch.chest_id}`);
        console.log(`❌ Failed claiming chest ${ch.chest_id}: ${err.message}`);
      }
    }

    if (problems.length) throw new Error(problems.join(', '));

  }


  // ==============================================================
  // 5️⃣ GUILD SHOW
  // ==============================================================

  async function guildShow() {

    const r = await requestText('GET', '/guild_show.php');
    if (r.http !== 200) throw new Error(`guild_show.php returned HTTP ${r.http}`);

    const info = await page.evaluate((html) => {

      const doc = new DOMParser().parseFromString(html, 'text/html');
      const all = [...new Set([...doc.querySelectorAll('map#Map area[rel]')].map(a => a.getAttribute('rel')))];
      const me = (html.match(/var LADY_ID = '(\d+)'/) || [])[1] || null;

      const marker = html.indexOf('const initShowInfo');
      if (marker === -1) return { noShow: true };

      const start = html.indexOf('{', marker);
      if (start === -1) return { noShow: true };

      let depth = 0, inStr = false, esc = false, show = null;

      for (let i = start; i < html.length; i++) {
        const c = html[i];
        if (inStr) {
          if (esc) esc = false;
          else if (c === '\\') esc = true;
          else if (c === '"') inStr = false;
          continue;
        }
        if (c === '"') inStr = true;
        else if (c === '{') depth++;
        else if (c === '}') {
          depth--;
          if (depth === 0) {
            try { show = JSON.parse(html.slice(start, i + 1)); } catch (e) { show = null; }
            break;
          }
        }
      }

      if (!show) return { unreadable: true };

      return {
        me,
        all,
        startedToday: show.started_today === true,
        finished: show.finished === true,
        taken: (show.data && show.data.positions) || {}
      };

    }, r.text);

    if (info.noShow) { console.log('🎭 Guild show: no show data on the page (no club or no show). Nothing done.'); return; }
    if (info.unreadable) throw new Error('could not read the guild show data');
    if (!info.startedToday) { console.log('🎭 Guild show: not started today. Nothing done.'); return; }
    if (info.finished) { console.log('🎭 Guild show: already finished. Nothing done.'); return; }
    if (!info.me) throw new Error('could not read the Lady ID on the guild show page');
    if (!info.all.length) throw new Error('no positions found on the guild show map');

    const now = Math.floor(Date.now() / 1000);
    const myTimes = Object.values(info.taken)
      .filter(v => v && String(v.lady_id) === String(info.me))
      .map(v => Number(v.time))
      .filter(Number.isFinite);

    if (myTimes.length) {
      const minutes = (now - Math.max(...myTimes)) / 60;
      if (minutes < SHOW_COOLDOWN_MIN) {
        console.log(`🎭 Guild show: cooling down, about ${Math.ceil(SHOW_COOLDOWN_MIN - minutes)} min left. Nothing done.`);
        return;
      }
    }

    const open = info.all.filter(p => !Object.prototype.hasOwnProperty.call(info.taken, p));

    if (!open.length) { console.log('🎭 Guild show: no open position left. Nothing done.'); return; }

    const position = open[0];
    console.log(`🧩 Guild show: ${open.length} open position(s). Joining ${position}.`);

    const res = await requestJson('POST', '/ajax/guilds.php', { type: 'joinShow', position });

    if (res && res.status === 1) {
      console.log(`✅ Successfully joined position ${position}`);
      console.log(`⏳ Cooldown left: ${res.details && res.details.lady_cooldown_time_left}s`);
    } else {
      console.log(`⚠️ Join failed: ${(res && res.message) || 'Unknown reason'}`);
    }

  }


  // ==============================================================
  // 6️⃣ APARTMENT INCOME (blind)
  // ==============================================================

  async function apartment() {

    const res = await requestJson('GET', '/ajax/apartment.php?type=collectApartmentRent');

    if (res && res.status === 1) {
      console.log('💰 Apartment income collected.');
    } else {
      console.log(`⚠️ Apartment collection returned status=${res && res.status}`);
    }

  }


  // ==============================================================
  // 7️⃣ DAILY WHEEL (free spins only, logic unchanged)
  // ==============================================================

  async function dailyWheel() {

    const MAX_SPINS = 20;

    const post = type => requestJson('POST', '/ajax/daily_rewards.php', { type });

    const pop = await post('dailyRewards');

    if (!pop || pop.status !== 1 || typeof pop.popup !== 'string') {
      console.log(`🎡 Daily wheel: could not read the popup (status ${pop && pop.status}). Nothing done.`);
      return;
    }

    const state = await page.evaluate((html) => {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const ad = doc.querySelector('.watch-ad');
      const spin = doc.querySelector('#claimReward');
      const badge = doc.querySelector('#spins-left');
      return {
        spinShowing: !!spin && !spin.classList.contains('hidden'),
        adShowing: !!ad && !ad.classList.contains('hidden'),
        badge: badge ? badge.textContent.trim() : '?'
      };
    }, pop.popup);

    if (!state.spinShowing || state.adShowing) {
      console.log('🎡 Daily wheel: no free spins left today (only the ad spin). Nothing done.');
      return;
    }

    console.log(`🎡 Daily wheel: free spin available (extra spins badge: ${state.badge}).`);

    let n = 0;
    let diamondsStart = null;

    while (n < MAX_SPINS) {

      const res = await post('dailyRewardsClaim');
      n++;

      if (!res || res.status !== 1) {
        console.log(`⏹️ Spin ${n} refused (status ${res && res.status}). Stopping.`);
        return;
      }

      const rw = res.reward || {};
      const pr = res.progress || {};
      const credits = Number(res.lady_stats && res.lady_stats.credits);

      if (Number.isFinite(credits)) {
        if (diamondsStart === null) diamondsStart = credits;
        if (credits < diamondsStart) {
          throw new Error(`DIAMONDS WENT DOWN (${diamondsStart} -> ${credits}) after a wheel spin. Stopping.`);
        }
      }

      console.log(`🎡 Spin ${n}: won ${rw.amount} ${rw.type} | free spins left: ${pr.free_spins}`);

      if (pr.has_free_spin !== true) {
        console.log('✅ Daily wheel: all free spins used (the ad spin is never used).');
        return;
      }

    }

    console.log(`⚠️ Daily wheel: hit the safety limit of ${MAX_SPINS} spins. Stopping.`);

  }


  // ==============================================================
  // 💵 BALANCES (used by the window buying)
  // ==============================================================

  async function readBalances() {

    const out = await page.evaluate(async (base) => {

      let token = null;
      for (const key of ['token', 'authToken', 'auth_token', 'jwt', 'access_token', 'accessToken']) {
        const v = localStorage.getItem(key);
        if (v && v.length > 10) { token = v; break; }
      }
      if (!token) {
        const re = /eyJ[\w-]+\.[\w-]+\.[\w-]+/;
        for (const store of [localStorage, sessionStorage]) {
          for (let i = 0; i < store.length && !token; i++) {
            const m = (store.getItem(store.key(i)) || '').match(re);
            if (m) token = m[0];
          }
        }
      }

      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 60000);

      try {
        const headers = { 'Content-Type': 'application/json' };
        if (token) headers['Authorization'] = `Bearer ${token}`;
        const res = await fetch(`${base}/api/graphql/index.php`, {
          method: 'POST',
          headers,
          credentials: 'same-origin',
          signal: ctrl.signal,
          body: JSON.stringify({
            operationName: 'getLadyGlobalData',
            query: 'query getLadyGlobalData { main { LadyStatsInfo { emeralds credits dollars fashion_points } } }',
            variables: {}
          })
        });
        return await res.json();
      } finally {
        clearTimeout(timer);
      }

    }, BASE);

    return toBalances(out && out.data && out.data.main && out.data.main.LadyStatsInfo);

  }

  function toBalances(s) {
    const b = {
      dollars: Number(s && s.dollars),
      diamonds: Number(s && s.credits),
      emeralds: Number(s && s.emeralds),
      fp: Number(s && s.fashion_points)
    };
    if (!Object.values(b).every(Number.isFinite)) throw new Error('could not read the balances');
    return b;
  }


  // ==============================================================
  // 8️⃣ BUY FASHION POINTS  (COMMENTED OUT, kept in case we go back)   // CHANGED
  // ==============================================================

  /*
  async function buyFP() {

    const before = await readBalances();

    if (before.dollars - FP_PRICE < RESERVE_DOLLARS) {
      console.log(`🛡️ Buy FP: dollars ${before.dollars}, need ${RESERVE_DOLLARS + FP_PRICE}. Nothing bought.`);
      return;
    }

    console.log(`🛒 Buy FP: dollars ${before.dollars}. Buying ${FP_AMOUNT} FP for ${FP_PRICE}.`);

    const res = await requestJson('POST', '/ajax/train.php', { type: 'buyFashionPoints', fpToBuy: FP_AMOUNT });

    if (!res || res.status !== 1) {
      throw new Error(`FP purchase refused (status ${res && res.status}${res && res.message ? ', ' + res.message : ''})`);
    }

    const after = res.lady_stats ? toBalances(res.lady_stats) : await readBalances();

    if (after.diamonds < before.diamonds) throw new Error(`DIAMONDS WENT DOWN (${before.diamonds} -> ${after.diamonds})`);
    if (after.emeralds < before.emeralds) throw new Error(`Emeralds went down (${before.emeralds} -> ${after.emeralds})`);
    if (after.dollars !== before.dollars - FP_PRICE || after.fp !== before.fp + FP_AMOUNT) {
      throw new Error(`FP purchase did not match (dollars ${before.dollars} -> ${after.dollars}, FP ${before.fp} -> ${after.fp})`);
    }

    console.log(`✅ Bought ${FP_AMOUNT} FP | dollars ${after.dollars} | FP ${after.fp}`);

  }
  */


  // ==============================================================
  // 8️⃣ BUY WINDOWS (furniture 726), up to 2 carts                     // NEW
  // ==============================================================

  async function readCart() {

    const j = await requestJson('POST', '/ajax/mall/mall.php', {
      action: 'loadMallContent', mallType: '3', nextLevelItems: 'false', categoryId: '19'
    });

    if (!j || typeof j.cartData !== 'string') throw new Error('could not read the cart');

    const cart = await page.evaluate((html) => {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const get = q => {
        const el = doc.querySelector(q);
        if (!el) return null;
        return Number(el.textContent.replace(/\D/g, ''));
      };
      return {
        count: get('.itemsCount'),
        dollars: get('#cartTotalDollars'),
        emeralds: get('#cartTotalEmeralds'),
        diamonds: get('#cartTotalCredits')
      };
    }, j.cartData);

    if (Object.values(cart).some(v => v === null)) throw new Error('could not read the cart totals');

    return cart;

  }

  async function addOneWindow() {
    try {
      const r = await requestJson('POST', '/ajax/mall/cart.php', {
        action: 'addToCart', mallType: '3', itemId: String(WINDOW_ID), itemCategoryId: '19',
        itemCollectionId: '19', itemColor: '1', pageNum: '1', collectionsPage: 'false',
        orderBy: 'id', orderType: 'desc'
      });
      return !!(r && r.status === 1);
    } catch (e) {
      return false;   // a rejected add (503) costs nothing and is not retried
    }
  }

  async function buyWindows() {

    for (let n = 1; n <= CARTS_PER_RUN; n++) {

      const before = await readBalances();
      const needed = RESERVE_DOLLARS + CART_COST;

      if (before.dollars < needed) {
        console.log(`🛡️ Windows cart ${n}: dollars ${before.dollars}, need ${needed}. Nothing bought.`);
        return;
      }

      const start = await readCart();

      if (start.count || start.dollars || start.emeralds || start.diamonds) {
        throw new Error(`the cart is not empty (${start.count} items, ${start.dollars} $). Nothing bought, empty it by hand`);
      }

      console.log(`🛒 Windows cart ${n}: dollars ${before.dollars} | FP ${before.fp}. Adding ${WAVE_SIZE * WAVES}, ${WAVE_SIZE} at a time.`);

      let ok = 0;

      for (let w = 0; w < WAVES; w++) {
        const replies = await Promise.all(Array.from({ length: WAVE_SIZE }, () => addOneWindow()));
        const good = replies.filter(Boolean).length;
        ok += good;
        if (!good) {
          console.log('⚠️ A whole wave was rejected. Not sending more.');
          break;
        }
      }

      const cart = await readCart();

      console.log(`📦 Cart ${n}: ${ok} ok replies | in cart ${cart.count} | total ${cart.dollars} $`);

      if (!cart.dollars) {
        console.log('⚠️ Nothing landed in the cart. Stopping.');
        return;
      }

      if (cart.emeralds || cart.diamonds || cart.dollars % WINDOW_PRICE || cart.dollars > CART_COST) {
        throw new Error(`the cart total looks wrong (${cart.dollars} $, ${cart.emeralds} emeralds, ${cart.diamonds} diamonds). Not buying`);
      }

      const res = await requestJson('POST', '/ajax/mall/cart.php', { action: 'checkoutCart', collectionsPage: 'false' });

      if (!res || res.status !== 1) {
        throw new Error(`checkout failed (status ${res && res.status}${res && res.message ? ', ' + res.message : ''})`);
      }

      const after = await readBalances();

      if (after.diamonds < before.diamonds) throw new Error(`DIAMONDS WENT DOWN (${before.diamonds} -> ${after.diamonds})`);
      if (after.emeralds < before.emeralds) throw new Error(`Emeralds went down (${before.emeralds} -> ${after.emeralds})`);
      if (before.dollars - after.dollars !== cart.dollars) {
        throw new Error(`the purchase did not match (spent ${before.dollars - after.dollars}, cart was ${cart.dollars})`);
      }

      console.log(`✅ Cart ${n} bought: ${cart.dollars / WINDOW_PRICE} windows | FP +${after.fp - before.fp} | dollars ${after.dollars}`);

    }

  }


  // ==============================================================
  // 9️⃣ STATS & ACHIEVEMENTS (logic unchanged, no page load)
  // ==============================================================

  async function statsAndAchievements() {

    const STAT_KEYS = ['style', 'creativity', 'devotion', 'beauty'];

    // FP cost of each step (after the list ends, every step costs 2000)
    const AMOUNTS = [
      1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
      2, 2, 2, 2, 3, 3, 4, 4, 5, 5, 6, 7, 8, 9, 10, 11, 12, 13,
      14, 15, 16, 18, 20, 22, 24, 26, 28, 30, 32, 34, 36, 38, 40, 42, 44, 46,
      49, 52, 55, 58, 61, 64, 67, 70, 73, 77, 81, 85, 89, 93, 97, 101, 105,
      109, 113, 117, 121, 125, 129, 134, 139, 144, 149, 155, 161, 167, 173, 179,
      187, 193, 199, 205, 211, 217, 223, 229, 236, 243, 250, 257, 264, 272, 280,
      288, 296, 304, 312, 321, 330, 339, 348, 357, 366, 375, 385, 395, 405, 415,
      425, 435, 445, 455, 465, 476, 487, 498, 509, 520, 532, 544, 556, 568, 581,
      594, 607, 620, 633, 646, 659, 672, 685, 698, 711, 724, 738, 752, 767, 782,
      797, 812, 827, 842, 858, 874, 890, 906, 922, 939, 956, 973, 990, 1007, 1024,
      1042, 1060, 1078, 1096, 1114, 1132, 1150, 1168, 1187, 1206, 1225, 1244, 1264,
      1284, 1304, 1324, 1346, 1368, 1390, 1412, 1434, 1456, 1478, 1500, 1522, 1544,
      1566, 1588, 1610, 1632, 1656, 1680, 1704, 1728, 1752, 1776, 1800, 1824, 1848,
      1874, 1900, 1926, 1952, 1978, 2000
    ];

    console.log('🏅 Stats & achievements starting...');

    // ---- achievements
    try {

      const popup = await page.evaluate(async () => {
        const res = await fetch('/ajax/quests.php', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
            'X-Requested-With': 'XMLHttpRequest'
          },
          body: 'type=getAchievementsPopup&tab=main',
          credentials: 'include'
        });
        try { return await res.json(); } catch (e) { return null; }
      });

      if (!popup || popup.status !== 1 || !popup.html) {

        console.log('⚠️ Could not read the achievements list. Skipping achievements.');

      } else {

        const ready = await page.evaluate((html) => {
          const doc = new DOMParser().parseFromString(html, 'text/html');
          const out = [];
          doc.querySelectorAll('article.single-achievement').forEach(a => {
            if (a.classList.contains('dummy-achievement-tile') || !a.classList.contains('ready')) return;
            const btn = a.querySelector('.achievement-action-button');
            const m = btn && (btn.getAttribute('onclick') || '').match(/this,\s*(\d+)/);
            const h = a.querySelector('.headline');
            if (m) out.push({ id: m[1], headline: h ? h.textContent.trim() : '' });
          });
          return out;
        }, popup.html);

        console.log(`📋 Ready achievements: ${ready.length}`);

        for (const a of ready) {

          const json = await page.evaluate(async (id) => {
            const res = await fetch('/ajax/quests.php', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
                'X-Requested-With': 'XMLHttpRequest'
              },
              body: `type=getReward&quest_id=${id}`,
              credentials: 'include'
            });
            try { return await res.json(); } catch (e) { return null; }
          }, a.id);

          if (json && json.won_reward && json.won_reward.status === 1) {
            console.log(`🎁 Achievement ${a.id} claimed | ${a.headline}`);
          } else {
            console.log(`⚠️ Achievement ${a.id} not claimed (skipping) | ${a.headline}`);
          }

        }

      }

    } catch (err) {
      console.log(`⚠️ Achievements part failed: ${err.message}. Going on to the stats.`);
    }

    // ---- stats (equalizer)
    const result = await page.evaluate(async ({ amounts, keys }) => {

      const num = (t) => Number(String(t ?? '').replace(/,/g, '').trim());

      const res = await fetch('/ajax/main.php', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'X-Requested-With': 'XMLHttpRequest'
        },
        body: new URLSearchParams({ type: 'getStatistics' }),
        credentials: 'include'
      });

      let data = null;
      try { data = await res.json(); } catch (e) { /* handled below */ }

      if (!data || data.status !== 1 || !data.statsHtml) return { error: 'getStatistics failed' };

      const doc = new DOMParser().parseFromString(data.statsHtml, 'text/html');

      let fp = num(doc.querySelector('.total-fp-amount-js')?.textContent);
      if (!Number.isFinite(fp)) fp = null;

      const idx = {};
      const notes = [];

      for (const key of keys) {

        const practiced = num(
          doc.querySelector(`.player-stat-${key} .income-fpoints`)
            ?.parentElement?.querySelector('.stat-vallue')?.textContent
        );
        const nextCost = num(doc.querySelector(`#practice-fp-${key}`)?.dataset?.fp);

        if (!Number.isFinite(practiced)) return { error: `could not read the finished steps of ${key}` };

        let i = practiced;

        if (i < amounts.length && Number.isFinite(nextCost) && amounts[i] !== nextCost) {
          const byCost = amounts.indexOf(nextCost);
          if (byCost !== -1) {
            notes.push(`${key}: finished steps ${practiced} do not match the cost ${nextCost}; using step ${byCost}`);
            i = byCost;
          }
        }

        idx[key] = i;
      }

      const start = { ...idx };
      let requests = 0;
      let stopReason = 'finished';

      while (true) {

        let key = keys[0];
        for (const k of keys) if (idx[k] < idx[key]) key = k;

        const cost = amounts[idx[key]] ?? 2000;

        if (fp !== null && fp < cost) { stopReason = `not enough FP (have ${fp}, next step costs ${cost})`; break; }

        let out = null;
        try {
          const r = await fetch('/ajax/train.php', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
              'X-Requested-With': 'XMLHttpRequest'
            },
            body: new URLSearchParams({ type: 'trainStats', popularityType: key, practiceType: 'fp', amount: cost }),
            credentials: 'include'
          });
          out = await r.json();
        } catch (e) {
          stopReason = `request failed (${key}, amount ${cost})`;
          break;
        }

        if (!out || out.status !== 1) {
          stopReason = `game refused ${key} at amount ${cost}`;
          break;
        }

        idx[key]++;
        requests++;
        if (fp !== null) fp -= cost;
      }

      return { start, end: idx, requests, fpLeft: fp, stopReason, notes };

    }, { amounts: AMOUNTS, keys: STAT_KEYS });

    if (result.error) {
      console.log(`❌ Stats part stopped: ${result.error}`);
      throw new Error(result.error);
    }

    result.notes.forEach(n => console.log(`⚠️ ${n}`));
    console.log('📊 Steps before: ' + STAT_KEYS.map(k => `${k} ${result.start[k]}`).join(' | '));
    console.log('📊 Steps after:  ' + STAT_KEYS.map(k => `${k} ${result.end[k]}`).join(' | '));
    console.log(`💪 ${result.requests} training request(s) sent | FP left: ${result.fpLeft === null ? 'unknown' : result.fpLeft} | stopped: ${result.stopReason}`);
    console.log('🏅 Stats & achievements finished.');

  }


  // ==============================================================
  // 🚀 RUN THEM IN ORDER
  // ==============================================================

  const TASKS = [
    { key: 'guildAttack', name: 'Guild Attack', fn: guildAttack },
    { key: 'claimRewards', name: 'Claim Duel Rewards', fn: claimRewards },
    { key: 'boyfriendKiss', name: 'Boyfriend Kiss', fn: boyfriendKiss },
    { key: 'dailyTasks', name: 'Daily Tasks', fn: dailyTasks },
    { key: 'guildShow', name: 'Guild Show', fn: guildShow },
    { key: 'apartment', name: 'Apartment Income', fn: apartment },
    { key: 'dailyWheel', name: 'Daily Wheel', fn: dailyWheel },
    // { key: 'buyFP', name: 'Buy FP', fn: buyFP },                  // CHANGED: commented out
    { key: 'buyWindows', name: 'Buy Windows', fn: buyWindows },      // NEW
    { key: 'statsAndAchievements', name: 'Stats and Achievements', fn: statsAndAchievements }
  ];

  const failed = [];

  for (const task of TASKS) {

    if (!RUN[task.key]) {
      console.log(`⏭️ ${task.name}: switched off.`);
      continue;
    }

    console.log(LINE);
    console.log(`▶️ ${task.name}`);
    const t0 = Date.now();

    try {
      // guild attack loads the page itself; everything else needs a game page open
      if (task.key !== 'guildAttack') await ensureGamePage();
      await task.fn();
    } catch (err) {
      failed.push(task.name);
      console.log(`❌ ${task.name} failed: ${err.message}`);
    }

    console.log(`⏱️ ${task.name}: ${((Date.now() - t0) / 1000).toFixed(1)}s`);

  }

  console.log(LINE);

  if (failed.length) throw new Error(`failed task(s): ${failed.join(', ')}`);

};
