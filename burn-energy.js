// ================================================================
// 🔥 BURN ENERGY (Fashion Arena + Beauty Pageant), requests first
// ================================================================
//
// ARENA
//   Opens duels.php once. Up to 3 rounds of: check energy, then single duels.
//   (Extra rounds catch free energy from a level up.) "Spend all" is never used.
//
// PAGEANT
//   Opens beauty_pageant.php once. Reads blue energy and tickets by fetch.
//   Spends tickets above TICKET_RESERVE (even with under 2 blue energy),
//   then judges one duel and repeats while blue energy is 2+.
//   NEW (preferred): if exactly one of the two ladies is in PREFERRED_LADIES,
//   she wins. If both or neither are, the winner is random.
//   CHANGED: judging now works like a real player. The script clicks the real
//   Judge button and lets the PAGE do the asking (it retries by itself and
//   switches to its own fallback duel after about 10 s). The script only
//   listens to the page's replies and judges the moment a duel shows up.
//   It waits up to 20 s per judging. No judgeDuel requests are sent by us.
//   Tickets earned by the LAST judging are left for a later call.
//
// SAFETY
//   One request at a time, 60 s limit each. Duels, tickets and winner choices
//   are never retried. The script stops if diamonds ever go down.
// ================================================================

module.exports = async function runBurnEnergy(page) {

  const BASE = process.env.LP_BASE || 'https://v3.g.ladypopular.com';
  const ARENA_PATH = '/duels.php';
  const PAGEANT_PATH = '/beauty_pageant.php';
  const ARENA_AJAX = '/ajax/arena.php';
  const PAGEANT_AJAX = '/ajax/beauty_pageant.php';

  const ARENA_ROUNDS = 3;             // check-and-spend rounds
  const JUDGE_WINDOW_MS = 20000;      // CHANGED: wait this long for the page to bring a duel
  const CHOOSE_WAIT_MS = 3000;        // CHANGED: wait for the page's own chooseWinner after clicking a lady
  const BUTTON_WAIT_MS = 5000;        // CHANGED: wait this long for the Judge button to be clickable
  const MAX_SKIPS_IN_ROW = 3;         // skipped judgings before the pageant stops
  const MAX_JUDGINGS = 100;           // safety net only

  // NEW (preferred): 'ladyId|server tag', one account per server
  const PREFERRED_LADIES = new Set([
    '8884227|int',    // International
    '1804972|bg',     // Bulgaria
    '580494|hu',      // Hungary
    '303650|gr',      // Greece
    '1190171|ro',     // Romania
    '854834|cz',      // Czech
    '508607|sk',      // Slovakia
    '449302|hr',      // Croatia
    '446753|de',      // Germany
    '440582|it',      // Italy
    '1275273|es',     // Spain
    '2215846|ru',     // Russia
    '2465429|br',     // Portuguese
    '594259|tr',      // Turkey
    '1036349|lfr',    // France
    '1132842|pl',     // Polish
    '773275|il',      // Hebrew
    '3199808|ar'      // Arabic
  ]);

  const reserveRaw = Number(process.env.TICKET_RESERVE ?? 90);
  const TICKET_RESERVE = Number.isFinite(reserveRaw) ? reserveRaw : 90;

  let diamonds = null;                // last known diamond count


  // ==============================================================
  // 🔧 HELPERS
  // ==============================================================

  const num = v => {
    if (v === undefined || v === null || v === '') return null;
    const n = Number(String(v).replace(/,/g, ''));
    return Number.isFinite(n) ? n : null;
  };

  function checkDiamonds(value) {
    const now = num(value);
    if (now === null) return;
    if (diamonds !== null && now < diamonds) {
      const err = new Error(`DIAMONDS WENT DOWN (${diamonds} -> ${now}). Stopping.`);
      err.fatal = true;
      throw err;
    }
    diamonds = now;
  }

  // one request from inside the page, with a 60 s limit
  async function request(method, path, body) {
    return await page.evaluate(async ({ method, path, body }) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 60000);
      try {
        const headers = {};
        if (body) {
          headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
          headers['X-Requested-With'] = 'XMLHttpRequest';
        }
        const res = await fetch(path, {
          method,
          headers,
          credentials: 'same-origin',
          cache: 'no-store',
          signal: ctrl.signal,
          body: body ? new URLSearchParams(body).toString() : undefined
        });
        return { http: res.status, text: await res.text() };
      } finally {
        clearTimeout(timer);
      }
    }, { method, path, body: body || null });
  }

  async function post(path, body) {
    const r = await request('POST', path, body);
    try {
      return JSON.parse(r.text);
    } catch (e) {
      throw new Error(`${path} (${body.action}) did not return data (HTTP ${r.http})`);
    }
  }

  // the player data object inside a page's HTML: setLadyStats({...})
  function ladyStatsFrom(html) {
    const marker = html.indexOf('setLadyStats(');
    if (marker === -1) return null;
    const start = html.indexOf('{', marker);
    if (start === -1) return null;
    let depth = 0, inStr = false, esc = false;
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
          try { return JSON.parse(html.slice(start, i + 1)); } catch (e) { return null; }
        }
      }
    }
    return null;
  }

  // fresh values by fetching the page's HTML (no reload)
  async function readState(path) {
    const r = await request('GET', path);
    if (r.http !== 200) throw new Error(`${path} returned HTTP ${r.http}`);
    const html = r.text;
    const j = ladyStatsFrom(html);
    const find = re => (html.match(re) || [])[1];

    const state = {
      arena: num(j?.energy_arena?.lady_energy ?? find(/"energy_arena":\s*\{[^}]*?"lady_energy":\s*"?(\d+)/)),
      blue: num(j?.energy_pageant?.lady_energy ?? find(/"energy_pageant":\s*\{[^}]*?"lady_energy":\s*"?(\d+)/)),
      tickets: num(j?.beauty_pageant_pass ?? find(/"beauty_pageant_pass":\s*"?(\d+)/)),
      level: num(j?.level),
      diamonds: num(j?.credits)
    };

    checkDiamonds(state.diamonds);
    return state;
  }

  async function openPage(path) {
    await page.goto(`${BASE}${path}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  }


  // ==============================================================
  // 🟧 FASHION ARENA
  // ==============================================================

  async function runFashionArena() {

    console.log('🟧 Opening Fashion Arena...');
    await openPage(ARENA_PATH);

    let duels = 0, wins = 0, level = null;

    try {

      for (let round = 1; round <= ARENA_ROUNDS; round++) {

        const state = await readState(ARENA_PATH);

        if (state.arena === null) throw new Error('could not read the arena energy');
        if (level === null) level = state.level;

        console.log(`🔋 Arena check ${round}: ${state.arena} energy`);

        if (state.arena < 1) break;

        for (let i = 1; i <= state.arena; i++) {

          const res = await post(ARENA_AJAX, { action: 'challenge' });

          if (!res || res.status !== 1) {
            throw new Error(`duel refused (status ${res?.status}${res?.message ? ', ' + res.message : ''})`);
          }

          duels++;
          const won = Number(res.original?.won_duels_cnt) > 0;
          if (won) wins++;

          checkDiamonds(res.lady_stats?.credits);

          const left = num(res.lady_stats?.energy_arena?.lady_energy);
          console.log(`⚔️ Duel ${duels}: ${won ? 'won' : 'lost'} | energy left: ${left === null ? '?' : left}`);

          const newLevel = num(res.lady_stats?.level);
          if (newLevel !== null) {
            if (level !== null && newLevel > level) console.log(`🆙 Level up: ${level} -> ${newLevel}`);
            level = newLevel;
          }

          if (left === 0) break;
        }
      }

    } finally {
      console.log(`🟧 Arena done: ${duels} duel(s), ${wins} won.`);
    }

  }


  // ==============================================================
  // 🔷 BEAUTY PAGEANT
  // ==============================================================

  // spends tickets above the reserve, one at a time; false = stop spending in this call
  async function spendTickets(state) {

    const excess = state.tickets - TICKET_RESERVE;

    console.log(`🎟️ You have ${state.tickets} tickets (reserve ${TICKET_RESERVE}).`);

    if (excess <= 0) {
      console.log('🚫 No excess tickets to spend.');
      return true;
    }

    console.log(`🎯 Sending ${excess} competeInDuel requests...`);

    let spent = 0;
    let ok = true;

    try {

      while (state.tickets > TICKET_RESERVE) {

        const res = await post(PAGEANT_AJAX, { action: 'competeInDuel' });
        const left = num(res?.beauty_pageant_pass);

        if (!res || res.status !== 1 || left !== state.tickets - 1) {
          console.log(
            `⚠️ Ticket request not confirmed (status ${res?.status}, tickets ${state.tickets} -> ${left}` +
            `${res?.message ? ', ' + res.message : ''}). Stopping ticket spending.`
          );
          if (left !== null) state.tickets = left;
          ok = false;
          break;
        }

        state.tickets = left;
        spent++;
      }

    } catch (err) {
      console.log(`⚠️ Ticket request failed: ${err.message}. Stopping ticket spending.`);
      ok = false;
    }

    console.log(`✅ Spent ${spent} ticket(s). Tickets left: ${state.tickets}`);
    return ok;

  }

  // CHANGED: listens to the page's own pageant replies (judgeDuel, getFakeJudgeDuel, chooseWinner)
  function startWatch() {
    const w = { found: null, cw: null };

    const handler = async resp => {
      try {
        const req = resp.request();
        if (req.method() !== 'POST' || !resp.url().includes(PAGEANT_AJAX)) return;
        const body = req.postData() || '';
        const text = await resp.text();
        let j = null;
        try { j = JSON.parse(text); } catch (e) { return; }
        if (!j) return;

        if (body.includes('chooseWinner')) { w.cw = j; return; }
        if (!/judgeDuel|getFakeJudgeDuel/.test(body)) return;

        const ladies = [...String(j.html || '').matchAll(/ladyIdContainer-(\d+)-([^"]+)"/g)];
        if (!w.found && j.status === 1 && j.duel_id && ladies.length === 2) {
          w.found = {
            duelId: j.duel_id,
            via: body.includes('getFakeJudgeDuel') ? 'fallback duel' : 'duel',
            ladies: ladies.map(m => ({ id: m[1], gameId: m[2] }))
          };
        }
      } catch (e) { /* a reply we cannot read is simply ignored */ }
    };

    page.on('response', handler);
    w.stop = () => page.off('response', handler);
    return w;
  }

  // CHANGED: clicks the real Judge (or Judge again) button; false if it never became clickable
  async function clickJudgeButton() {
    const t0 = Date.now();
    while (Date.now() - t0 < BUTTON_WAIT_MS) {
      const clicked = await page.evaluate(() => {
        const vis = e => e && e.offsetParent !== null;
        let b = document.querySelector('#judgeButton');
        if (!vis(b)) {
          b = [...document.querySelectorAll('a,button,div,span')]
            .find(e => vis(e) && e.children.length === 0 && /^\s*Judge( again)?\s*$/i.test(e.textContent));
        }
        if (!b) return false;
        b.click();
        return true;
      });
      if (clicked) return true;
      await page.waitForTimeout(250);
    }
    return false;
  }

  // CHANGED: one judging, driven by the page; returns true only when the game confirms our winner
  async function judgeOnce(state, watch) {

    watch.found = null;
    watch.cw = null;

    if (!(await clickJudgeButton())) {
      console.log('⚠️ The Judge button was not clickable. Reloading the page.');
      await openPage(PAGEANT_PATH);
      return false;
    }

    const t0 = Date.now();
    while (!watch.found && Date.now() - t0 < JUDGE_WINDOW_MS) {
      await page.waitForTimeout(150);
    }

    if (!watch.found) {
      console.log(`⚠️ No duel after ${((Date.now() - t0) / 1000).toFixed(1)}s. Skipping this judging and reloading the page.`);
      await openPage(PAGEANT_PATH);
      return false;
    }

    const duel = watch.found;
    console.log(`⌛ ${duel.via} arrived after ${((Date.now() - t0) / 1000).toFixed(1)}s.`);

    // NEW (preferred): exactly one preferred lady wins, otherwise random
    const preferred = duel.ladies.filter(l => PREFERRED_LADIES.has(`${l.id}|${l.gameId}`));
    let winner;
    if (preferred.length === 1) {
      winner = preferred[0];
      console.log(`💖 Preferred lady found: ${winner.id} (${winner.gameId}).`);
    } else {
      winner = duel.ladies[Math.random() < 0.5 ? 0 : 1];
      console.log(`🎲 Randomly selected ${winner.id} (${winner.gameId}).`);
    }

    // click the lady on the page, so the page sends the winner choice itself
    await page.evaluate(({ id, gameId }) => {
      const el = document.getElementById(`ladyIdContainer-${id}-${gameId}`);
      if (el) el.click();
    }, winner);

    const w0 = Date.now();
    while (!watch.cw && Date.now() - w0 < CHOOSE_WAIT_MS) {
      await page.waitForTimeout(100);
    }

    let res = watch.cw;

    if (!res) {
      console.log('ℹ️ The page did not send the winner choice. Sending it myself.');
      res = await post(PAGEANT_AJAX, {
        action: 'chooseWinner',
        duel_id: duel.duelId,
        winner_id: winner.id,
        winner_game_id: winner.gameId
      });
    }

    checkDiamonds(res?.lady_stats?.credits);

    const confirmed =
      String(res?.duel?.duel_id) === String(duel.duelId) &&
      String(res?.duel?.winner_lady_id) === String(winner.id);

    const blue = num(res?.lady_stats?.energy_pageant?.lady_energy);
    const tickets = num(res?.lady_stats?.beauty_pageant_pass);

    if (!confirmed || blue === null || tickets === null) {
      console.log(`⚠️ Winner not confirmed (status ${res?.status}${res?.message ? ', ' + res.message : ''}).`);
      return false;
    }

    state.blue = blue;
    state.tickets = tickets;

    console.log(`👑 Judged duel ${duel.duelId} ✔️ | blue energy ${blue} | tickets ${tickets}`);

    await page.waitForTimeout(1000);   // let the page show its "Judge again" button
    return true;

  }

  async function runBeautyPageant() {

    console.log('🔷 Starting Beauty Pageant energy burn...');
    await openPage(PAGEANT_PATH);

    async function freshState() {
      const s = await readState(PAGEANT_PATH);
      if (s.blue === null || s.tickets === null) throw new Error('could not read blue energy / tickets');
      return s;
    }

    let state = await freshState();
    let ticketsOk = true;
    let judged = 0, skipsInRow = 0, attempts = 0;
    let uncheckedSpend = false;     // tickets spent since the last diamond check

    console.log(`🔷 You have ${state.blue} blue energy. Judge cycles: ${Math.floor(state.blue / 2)}`);

    const watch = startWatch();     // CHANGED

    try {

      while (attempts < MAX_JUDGINGS) {

        // 1) tickets first, to make room
        if (ticketsOk) {
          const before = state.tickets;
          ticketsOk = await spendTickets(state);
          if (state.tickets < before) uncheckedSpend = true;
        }

        // 2) enough blue energy?
        if (state.blue < 2) break;

        // 3) judge once
        attempts++;
        let ok = false;

        try {
          ok = await judgeOnce(state, watch);
        } catch (err) {
          if (err.fatal) throw err;
          console.log(`⚠️ Judging failed: ${err.message}`);
        }

        if (ok) {
          judged++;
          skipsInRow = 0;
          uncheckedSpend = false;
          if (state.blue < 2) break;      // the tickets from this judging are left
          continue;
        }

        skipsInRow++;

        if (skipsInRow >= MAX_SKIPS_IN_ROW) {
          console.log(`⛔ ${MAX_SKIPS_IN_ROW} judgings skipped in a row. Stopping the pageant.`);
          break;
        }

        state = await freshState();       // see what really happened
        if (state.blue < 2) break;
      }

    } finally {
      watch.stop();                       // CHANGED
    }

    // ticket replies carry no diamond count, so check once if needed
    if (uncheckedSpend) await readState(PAGEANT_PATH);

    console.log(`🔷 Pageant done: ${judged} judging(s) | blue energy ${state.blue} | tickets ${state.tickets}`);

  }


  // ==============================================================
  // 🔄 RUN: arena first, then pageant
  // ==============================================================

  const failed = [];

  for (const [name, fn] of [['Arena', runFashionArena], ['Pageant', runBeautyPageant]]) {

    const t0 = Date.now();

    try {
      await fn();
    } catch (err) {
      if (err.fatal) throw err;
      failed.push(name);
      console.log(`❌ ${name} failed: ${err.message}`);
    }

    console.log(`⏱️ ${name}: ${((Date.now() - t0) / 1000).toFixed(1)}s`);

  }

  console.log('🏁 Burn Energy finished.');

  if (failed.length) throw new Error(`failed part(s): ${failed.join(', ')}`);

};
