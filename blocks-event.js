// ================================================================
// 🧩 BLOCKS EVENT (live + flashback): requests only, no clicking on the page
// ================================================================
//
// 1) every live blocks event in the header is played (whatever the sheet switch says)
// 2) every active blocks flashback in the header is played (whatever the sheet switch says)
// 3) if there is no blocks flashback and the flashback slot is empty:
//    the rows of your "Blocks Event" sheet tab (env BLOCKS_CONFIG) are checked in priority order:
//    the first one that is free to activate and not finished (owned < total) is activated, then played.
//    No rows (main switch B1 off or tab empty) = nothing new is activated.
//    (another flashback type in the slot -> nothing is activated)
//
// NEW: BLOCKS_CONFIG = {"bomb_cap":5,"bomb_table":[{"fromOwned":0,"bombs":0},...],"events":[{"id":532,"name":".."}]}
//      bomb table and cap come from the sheet (columns G, H and cell H1). Missing / unreadable = built-in table.
// NEW: if every reward of the event is owned (owned >= total) NOTHING is clicked, live or flashback.
//      The count is read twice if needed; if it still cannot be read, the event is skipped this run.
//
// Playing: needs 1 life to enter (lives are NEVER bought). Enters the first unlocked,
// unfinished zone, plays it, and leaves it (free) when clicks are used up and an item
// is still open. Then, if a life is left, enters the same zone again (new board, full clicks).
// The game closes a zone by itself when every item is done and deactivates a finished
// flashback by itself, so this script never does either.
//
// Clicks: a beam search over click sequences on the blocks that EXIST right now. A click removes a
// group and the known blocks above it drop exactly; new top cells are never guessed.
// Last clicks: with 5 or fewer clicks left and no guaranteed finish for any item, stay on the
// item closest to done and, if nothing is guaranteed, click the biggest group so new cells drop.
// Bombs: only when 100% CERTAIN. A chain of bombs (top to bottom, so no bomb disturbs the next)
// must cover every block the item still needs, using blocks already on the board.
// Allowed bombs per item come from the bomb table (sheet) and the cap.
// PACKS: bombs are bought only when needed for a certain chain and emeralds stay >= EMERALD_FLOOR.
//   More than NEAR_END_ITEMS (1) item left in the event: the pack that is cheapest per bomb (5-pack),
//   or the cheapest way to cover the missing bombs if that pack cannot be afforded.
//   Exactly 1 item left: always the cheapest way to cover the missing bombs.
// Colour bomb: only on the VERY LAST item of the event, only if the account already owns one,
//   only when the finish is 100% certain (alone, after clicks, or with normal bombs).
//   Never bought. It does not count toward the normal bomb limit.
// Never used: hammer, extra clicks, lives. Diamonds must never drop.
//
// Board size is read from every zone's map (any rows x columns), and colours are learned on the
// fly (the six known ones first, new names get the next free number, up to MAXCOL colours).
//
// Record keeping. At the end of the run (even after a crash) the script prints ONE line per
// event that something happened in: BLOCKS_JSON {...} with items, lives used, bombs fired, packs
// bought and emeralds paid BY THIS SCRIPT. A run in which nothing happened prints nothing.
//
// Server: the game address comes from process.env.LP_BASE (set by mspc.js after login),
// https://v3.g.ladypopular.com if it is not set.
// ================================================================

module.exports = async function runBlocksEvent(page) {

  // ==============================================================
  // 💣 BOMB SETTINGS (built-in defaults; the sheet overrides them through BLOCKS_CONFIG)   // CHANGED
  //    Each row: "once the event has at least fromOwned rewards owned,
  //    allow this many certain bombs per item".
  //    Rows must rise in fromOwned. The cap is the hard limit: no row can go above it.
  // ==============================================================
  const DEFAULT_BOMB_TABLE = [
    { fromOwned: 0,  bombs: 0 },   // 0 to 9 owned
    { fromOwned: 10, bombs: 1 },   // 10 to 19 owned
    { fromOwned: 20, bombs: 2 },   // 20 to 29 owned
    { fromOwned: 30, bombs: 3 },   // 30 to 39 owned
    { fromOwned: 40, bombs: 4 },   // 40 to 49 owned
    { fromOwned: 50, bombs: 5 }    // 50 and more   (NEW: limit raised to 5)
  ];
  const DEFAULT_BOMB_CAP = 5;      // NEW: raised from 4 to 5
  const CAP_MAX_ALLOWED = 10;      // the sheet cap is clamped to 0 .. this

  let BOMB_TABLE = DEFAULT_BOMB_TABLE.slice();   // CHANGED: was const, now filled from the sheet when valid
  let MAX_BOMB_CAP = DEFAULT_BOMB_CAP;           // CHANGED: was const

  const T0 = Date.now();

  const DIVIDER = '────────────────────────────────────────────────────────────────────────────────';
  const BASE = process.env.LP_BASE || 'https://v3.g.ladypopular.com';
  const GRAPHQL_URL = `${BASE}/api/graphql/index.php`;

  const EMERALD_FLOOR = 100;        // bombs are only bought if emeralds after paying stay at or above this
  const NEAR_END_ITEMS = 1;         // only when exactly 1 item is left in the event = buy only what is missing
  const BEAM_W = 150;               // sequences kept at every depth of the search
  const CAND_K = 14;                // best candidate clicks expanded from every sequence (plus 3 low-disturbance ones)
  const SEARCH_BUDGET_MS = 25000;   // safety cap of thinking time per search
  const SOFT_DEADLINE_MS = 60 * 60 * 1000;     // after this, a narrower search
  const NEW_ZONE_DEADLINE_MS = 85 * 60 * 1000; // after this, no new zone is entered
  const SWITCH_MARGIN = 400;        // another item must be this much better to take over the aim
  const LAST_CLICKS = 5;            // the "last clicks" rule applies when this many clicks or fewer are left
  const MAX_MOVES = 80;
  const MAX_ROUNDS = 40;
  const MAX_PRIORITY_ATTEMPTS = 5;  // NEW: if activations are refused, try at most this many rows

  // board size and colours are not fixed
  let R = 10, C = 10, N = 100;       // current board rows, columns, cells (set from every zone's map)
  const MAX_CELLS = 400;             // largest board accepted (e.g. 20 x 20)
  const MAXCOL = 10;                 // most colours accepted
  const E = 255;
  const NAMES = ['red', 'purple', 'yellow', 'green', 'blue', 'orange'];   // grows when a new colour shows up
  const CI = Object.create(null);
  NAMES.forEach((nm, i) => { CI[nm] = i; });

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const sum = n => { let s = 0; for (let i = 0; i < MAXCOL; i++) s += n[i]; return s; };
  const needTxt = n => NAMES.map((nm, i) => n[i] > 0 ? n[i] + ' ' + nm : '').filter(Boolean).join(' + ') || 'nothing';
  // GitHub hides square brackets in logs, so swap them for round ones
  const safeText = obj => JSON.stringify(obj).replace(/\[/g, '(').replace(/\]/g, ')');

  // normal bombs allowed per item for this many rewards owned
  function bombCapFor(owned) {
    let allowed = 0;
    for (const row of BOMB_TABLE) if (owned >= row.fromOwned) allowed = row.bombs;
    return Math.max(0, Math.min(MAX_BOMB_CAP, allowed));
  }

  // colour number for a colour name, learned on the fly
  function colourIndex(name) {
    if (typeof name !== 'string' || !name) throw new Error('Unknown colour ' + name);
    if (CI[name] === undefined) {
      if (NAMES.length >= MAXCOL) throw new Error(`More than ${MAXCOL} colours seen (new one: ${name}). Stopping.`);
      CI[name] = NAMES.length;
      NAMES.push(name);
      console.log(`🎨 New colour seen: ${name} (now ${NAMES.length} colours known)`);
    }
    return CI[name];
  }


  // ==============================================================
  // 🧾 NEW: BLOCKS CONFIG (from your "Blocks Event" sheet tab)
  // ==============================================================
  // BLOCKS_CONFIG = {"bomb_cap":5,"bomb_table":[{"fromOwned":0,"bombs":0},...],"events":[{"id":532,"name":".."}]}
  // Empty / unreadable = built-in bomb table, no rows (nothing new is activated).

  function parseBlocksConfig(raw) {   // NEW

    const out = { rows: [], tableFromSheet: false };

    raw = String(raw || '').trim();

    if (!raw) return out;

    let parsed;

    try {
      parsed = JSON.parse(raw);
    } catch (e) {
      console.log(`❌ BLOCKS_CONFIG is not valid JSON: ${e.message}. Using the built-in bomb table and no activation rows.`);
      return out;
    }

    if (!parsed || Array.isArray(parsed)) return out;

    // ---- rows (activation list, priority order)
    (Array.isArray(parsed.events) ? parsed.events : []).forEach(e => {
      const id = Number(e && e.id);
      if (Number.isInteger(id) && id > 0 && !out.rows.some(x => x.id === id)) out.rows.push({ id, name: (e && e.name) || '' });
    });

    // ---- cap
    let cap = DEFAULT_BOMB_CAP;
    const capRaw = Number(parsed.bomb_cap);
    if (parsed.bomb_cap !== undefined && parsed.bomb_cap !== null && parsed.bomb_cap !== '' && Number.isInteger(capRaw) && capRaw >= 0) {
      cap = Math.min(CAP_MAX_ALLOWED, capRaw);
    } else if (parsed.bomb_cap !== undefined && parsed.bomb_cap !== null && parsed.bomb_cap !== '') {
      console.log(`⚠️ Bomb cap "${parsed.bomb_cap}" from the sheet is not usable. Using ${DEFAULT_BOMB_CAP}.`);
    }

    // ---- table
    const table = [];
    let lastFrom = -1;

    (Array.isArray(parsed.bomb_table) ? parsed.bomb_table : []).forEach(r => {
      const from = Number(r && r.fromOwned), bombs = Number(r && r.bombs);
      if (!Number.isInteger(from) || from < 0 || !Number.isInteger(bombs) || bombs < 0) return;
      if (from <= lastFrom) { console.log(`⚠️ Bomb table row "owned from ${from}" is not above the row before it. Ignored.`); return; }
      lastFrom = from;
      table.push({ fromOwned: from, bombs: Math.min(bombs, cap) });
    });

    if (table.length > 0) {
      BOMB_TABLE = table;
      MAX_BOMB_CAP = cap;
      out.tableFromSheet = true;
    } else {
      console.log('ℹ️ No usable bomb table from the sheet. Using the built-in table.');
      MAX_BOMB_CAP = DEFAULT_BOMB_CAP;
    }

    return out;

  }

  const cfg = parseBlocksConfig(process.env.BLOCKS_CONFIG);   // NEW

  console.log(
    `🧾 Blocks sheet: ${cfg.rows.length} activation row(s) | bomb table from ${cfg.tableFromSheet ? 'the SHEET' : 'the built-in default'} | cap ${MAX_BOMB_CAP} | ` +
    'table: ' + BOMB_TABLE.map(r => `${r.fromOwned}+:${r.bombs}`).join(' ')
  );


  // ==============================================================
  // 🧾 RECORD OF WHAT THIS RUN DID (one entry per event)
  // ==============================================================
  // Counts only what THIS SCRIPT did: items collected, lives it spent entering zones, bombs it fired,
  // purchases it made and the emeralds they cost. Hand purchases and conversions are never counted.

  const records = new Map();   // eventId -> record

  function getRecord(eventId, title, isFb, total, ownedNow) {
    if (!records.has(eventId)) {
      records.set(eventId, {
        id: Number(eventId), title: String(title || ''), isFb: isFb === true,
        total: Number(total) || 0, ownedStart: Number(ownedNow) || 0,
        items: 0, lives: 0, bombs: 0, packs: 0, emeralds: 0
      });
    }
    return records.get(eventId);
  }

  function printRecords() {   // never throws, prints nothing for an event where nothing happened
    try {
      for (const r of records.values()) {
        if (!(r.lives > 0 || r.items > 0 || r.bombs > 0 || r.packs > 0 || r.emeralds > 0)) continue;
        console.log('BLOCKS_JSON ' + safeText({
          at: new Date().toISOString(),
          event: r.id, name: r.title, live: !r.isFb,
          items: r.items, owned: r.ownedStart + r.items, total: r.total,
          lives: r.lives, bombs: r.bombs, packs: r.packs, emeralds: r.emeralds
        }));
      }
    } catch (e) { /* the record must never break the run */ }
  }


  // ==============================================================
  // 🆓 "IS THIS ACTIVATION FREE?" CHECK (same rule as teleport/maps)
  // ==============================================================

  function isFreeActivation(e) {
    const p = e.activation_price;
    if (Array.isArray(p)) return p.length === 0;
    if (p && typeof p === 'object') return ['credits', 'emeralds', 'dollars'].every(k => !(Number(p[k]) > 0));
    return false;
  }


  // ==============================================================
  // 🔑 AUTH TOKEN + GRAPHQL HELPERS (one request at a time, 60 s timeout)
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

  function gqlCheck(res, label) {
    if (!res) throw new Error(`${label}: empty reply.`);
    if (res.errors) throw new Error(`${label}: GraphQL errors ${JSON.stringify(res.errors).slice(0, 300)}`);
    return res.data;
  }


  // ==============================================================
  // 📜 QUERIES / MUTATIONS (trimmed, all used before in the console tests)
  // ==============================================================

  const ZF = 'id is_completed is_active map available_clicks rewards{regular{id owned_amount color_blocks_info{color needed owned}}} lady_boosters{bomb color_bomb hammer}';
  const PACKS = 'boosters_packs{bomb{id amount price{credits emeralds dollars}}}';

  const STATS_QUERY = 'query getLadyGlobalData { main { LadyStatsInfo { emeralds credits dollars fashion_points } } }';

  const EVENT_QUERY =
    'query BlocksEventData($eventId: Int!){blocks{EventInfo(eventId:$eventId){id title is_flashback can_be_played active_zone_id ' +
    'total_rewards_count{total owned} enter_zone_info{lives_amount max_lives_amount timeleft_until_next_free_life} ' +
    'zones_info{id name is_locked is_completed is_active} zone_info{' + ZF + ' ' + PACKS + '}}}}';

  // light read of owned / total rewards (works for events that are not active)
  const OWNED_QUERY =
    'query BlocksEventData($eventId: Int!){blocks{EventInfo(eventId:$eventId){id total_rewards_count{total owned}}}}';

  const ENTER_QUERY =
    'mutation EnterZone($eventId: Int!, $zoneId: Int!){blocks{EnterZoneMutation(eventId:$eventId,zoneId:$zoneId){status message ' +
    'zone_info{' + ZF + ' ' + PACKS + '} enter_zone_info{lives_amount max_lives_amount}}}}';

  const EXIT_QUERY =
    'mutation ExitZone($eventId: Int!, $zoneId: Int!){blocks{ExitZoneMutation(eventId:$eventId,zoneId:$zoneId){status message}}}';

  const CLICK_QUERY =
    'mutation ClickBlock($eventId: Int!, $zoneId: Int!, $positionX: Int!, $positionY: Int!, $booster: String!){blocks{ClickBlockMutation(' +
    'eventId:$eventId,zoneId:$zoneId,positionX:$positionX,positionY:$positionY,booster:$booster){status message lady_stats{emeralds credits} zone_info{' + ZF + '}}}}';

  const BUY_QUERY =
    'mutation BuyBoosterPack($eventId: Int!, $booster: String!, $packId: Int!){blocks{BuyBoosterPackMutation(eventId:$eventId,booster:$booster,packId:$packId){' +
    'status message lady_stats{emeralds credits} lady_boosters{bomb color_bomb hammer}}}}';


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
  // 🧭 HEADER READER (live / active flashback / empty slot)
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
  // 🧱 BOARD LOGIC (rules proven against real boards, about 270 moves)
  // ==============================================================

  const seen = new Uint8Array(MAX_CELLS), stk = new Int16Array(MAX_CELLS), mask = new Uint8Array(MAX_CELLS);

  function findGroups(board) {
    seen.fill(0, 0, N);
    const groups = [];
    for (let i = 0; i < N; i++) {
      const col = board[i];
      if (seen[i] || col === E) continue;
      let sp = 0, rs = 0;
      const cells = [];
      stk[sp++] = i; seen[i] = 1;
      while (sp > 0) {
        const j = stk[--sp]; cells.push(j);
        const r = (j / C) | 0, c = j - r * C; rs += r; let k;
        if (r > 0)     { k = j - C; if (!seen[k] && board[k] === col) { seen[k] = 1; stk[sp++] = k; } }
        if (r < R - 1) { k = j + C; if (!seen[k] && board[k] === col) { seen[k] = 1; stk[sp++] = k; } }
        if (c > 0)     { k = j - 1; if (!seen[k] && board[k] === col) { seen[k] = 1; stk[sp++] = k; } }
        if (c < C - 1) { k = j + 1; if (!seen[k] && board[k] === col) { seen[k] = 1; stk[sp++] = k; } }
      }
      if (cells.length >= 2) groups.push({ color: col, cells, avgR: rs / cells.length });
    }
    return groups;
  }

  // remove cells, the known blocks above fall straight down; the new top cells stay UNKNOWN (E) and are never guessed
  function applyClick(board, cells) {
    const nb = new Uint8Array(N);
    mask.fill(0, 0, N);
    for (const j of cells) mask[j] = 1;
    for (let c = 0; c < C; c++) {
      let w = R - 1;
      for (let r = R - 1; r >= 0; r--) { const j = r * C + c; if (!mask[j]) { nb[w * C + c] = board[j]; w--; } }
      for (; w >= 0; w--) nb[w * C + c] = E;
    }
    return nb;
  }

  const bombCells = (r, c) => {
    const out = [];
    for (let a = Math.max(0, r - 1); a <= Math.min(R - 1, r + 1); a++)
      for (let b = Math.max(0, c - 1); b <= Math.min(C - 1, c + 1); b++) out.push(a * C + b);
    return out;
  };

  // every cell of one colour (what the colour bomb removes)
  const colourCells = (board, k) => {
    const out = [];
    for (let i = 0; i < N; i++) if (board[i] === k) out.push(i);
    return out;
  };

  // the click that removes the most blocks (so the most new cells drop from above); ties go to the group nearest the top
  function biggestGroupClick(board) {
    const gs = findGroups(board);
    if (!gs.length) return null;
    gs.sort((a, b) => (b.cells.length - a.cells.length) || (a.avgR - b.avgR));
    const g = gs[0];
    return { r: (g.cells[0] / C) | 0, c: g.cells[0] % C, cells: g.cells, color: g.color, size: g.cells.length };
  }

  // ---- CERTAIN BOMB CHAIN ----
  // Spots are full 3x3 squares (centre not on the edge: edge behaviour is not verified).
  // Two spots are compatible when they do not overlap and, if they share columns, one lies entirely
  // below the other. Fired from top to bottom, a bomb only disturbs blocks above and beside its own
  // squares, so every later spot is still exactly what we see now. Unknown cells are never counted.
  function findChain(board, need, maxLen, budget) {
    const cand = [];
    for (let r = 1; r <= R - 2; r++) {
      for (let c = 1; c <= C - 2; c++) {
        const cnt = new Array(MAXCOL).fill(0);
        for (let a = r - 1; a <= r + 1; a++) for (let b = c - 1; b <= c + 1; b++) { const v = board[a * C + b]; if (v !== E) cnt[v]++; }
        let g = 0;
        for (let k = 0; k < MAXCOL; k++) g += Math.min(cnt[k], need[k] > 0 ? need[k] : 0);
        if (g > 0) cand.push({ r, c, cnt, g });
      }
    }
    cand.sort((a, b) => (b.g - a.g) || (a.r - b.r));
    const top = cand.slice(0, 22);
    const compat = (a, b) => Math.abs(a.c - b.c) > 2 || Math.abs(a.r - b.r) >= 3;
    let steps = 0;
    const lim = budget || 20000;

    const rec = (start, chosen, rem, len) => {
      if (++steps > lim) return null;
      const s = sum(rem);
      if (s === 0) return chosen;
      if (len === 0 || s > len * 9) return null;
      for (let i = start; i < top.length; i++) {
        const sp = top[i];
        if (!chosen.every(x => compat(x, sp))) continue;
        const nr = Int16Array.from(rem);
        let eff = 0;
        for (let k = 0; k < MAXCOL; k++) { const t = Math.min(sp.cnt[k], nr[k]); nr[k] -= t; eff += t; }
        if (eff === 0) continue;
        const got = rec(i + 1, chosen.concat([sp]), nr, len - 1);
        if (got) return got;
        if (steps > lim) return null;
      }
      return null;
    };

    for (let L = 1; L <= maxLen; L++) {
      const got = rec(0, [], Int16Array.from(need), L);
      if (got) return got.slice().sort((a, b) => a.r - b.r);
      if (steps > lim) return null;
    }
    return null;
  }

  // ---- CERTAIN FINISH WITH THE COLOUR BOMB ----
  // Looks for the fewest normal bombs (0 to maxLen) that, together with ONE colour bomb, cover everything
  // the item still needs, using only blocks already on the board. Two orders are checked:
  //   bombs first, colour bomb last   (the colour bomb takes that colour wherever it has fallen)
  //   colour bomb first, bombs after  (the fall after the colour bomb is exactly known)
  function findColourPlan(board, need, maxLen, budget) {
    const have = new Array(MAXCOL).fill(0);
    for (let i = 0; i < N; i++) if (board[i] !== E) have[board[i]]++;
    const colours = [];
    for (let k = 0; k < MAXCOL; k++) if (need[k] > 0 && have[k] >= need[k]) colours.push(k);
    if (!colours.length) return null;

    for (let L = 0; L <= maxLen; L++) {
      for (const k of colours) {
        const rest = Int16Array.from(need);
        rest[k] = 0;
        if (sum(rest) === 0) return { colour: k, spots: [], colourFirst: false };
        if (L === 0 || sum(rest) > 9 * L) continue;

        // bombs first, colour bomb last
        const a = findChain(board, rest, L, budget);
        if (a) {
          let b = board;
          const rem = Int16Array.from(need);
          for (const sp of a) {
            const cells = bombCells(sp.r, sp.c);
            for (const j of cells) { const v = b[j]; if (v !== E && rem[v] > 0) rem[v]--; }
            b = applyClick(b, cells);
          }
          if (colourCells(b, k).length >= rem[k]) return { colour: k, spots: a, colourFirst: false };
        }

        // colour bomb first, bombs after
        const after = applyClick(board, colourCells(board, k));
        const c = findChain(after, rest, L, budget);
        if (c) return { colour: k, spots: c, colourFirst: true };
      }
    }
    return null;
  }


  // ==============================================================
  // 🔎 THE SEARCH (known blocks only, no randomness)
  // ==============================================================
  // items: open items {id, idx, need, total}. aimIdx: the item we try to finish.
  // Returns the best sequence found: finish by plain clicks, else a certain booster finish, else most guaranteed progress.

  async function planSearch(board, items, aimIdx, left, maxL, W, K, colourOn) {

    const totals = items.map(it => Math.max(1, it.total));

    function evalNode(node, groups) {
      const aimNeed = node.needs[aimIdx];
      const aimRem = sum(aimNeed);
      let pOthers = 0, doneOthers = 0;
      for (let i = 0; i < items.length; i++) {
        if (i === aimIdx) continue;
        const rem = sum(node.needs[i]);
        if (rem === 0) doneOthers++; else pOthers += 1 - rem / totals[i];
      }
      const pAim = 1 - aimRem / totals[aimIdx];
      let val, chain = null, colour = null;
      if (aimRem === 0) {
        val = 10000 + 40 * (left - node.depth) + 1500 * doneOthers + 300 * pOthers;
      } else {
        val = 1500 * pAim + 300 * (pOthers + doneOthers);
        if (maxL >= 1 && aimRem <= 9 * maxL) {
          chain = findChain(node.board, aimNeed, maxL, node.depth === 0 ? 300000 : 4000);
          if (chain) val = 8000 - 700 * chain.length - 10 * node.depth + 30 * pAim + 10 * (pOthers + doneOthers);
        }
        // the colour bomb wins only if it needs fewer normal bombs than a normal-bomb chain
        if (colourOn) {
          const limit = chain ? chain.length - 1 : maxL;
          const cp = findColourPlan(node.board, aimNeed, limit, node.depth === 0 ? 100000 : 2000);
          if (cp) { colour = cp; chain = null; val = 8000 - 700 * cp.spots.length - 10 * node.depth; }
        }
      }
      // collectable blocks: a small bonus so that useful set-ups survive the pruning (never used for the final choice)
      const coll = new Array(MAXCOL).fill(0);
      for (const g of groups) coll[g.color] += g.cells.length;
      let pot = 0;
      for (let c = 0; c < MAXCOL; c++) {
        pot += 14 * Math.min(aimNeed[c], coll[c]);
        for (let i = 0; i < items.length; i++) if (i !== aimIdx) pot += 4 * Math.min(node.needs[i][c], coll[c]);
      }
      return { val, chain, colour, pot, pAim, aimRem };
    }

    const root = { board, needs: items.map(it => Int16Array.from(it.need)), depth: 0, first: null };
    root.groups = findGroups(board);
    const e0 = evalNode(root, root.groups);
    root.val = e0.val; root.chain = e0.chain; root.colour = e0.colour; root.rank = e0.val + e0.pot; root.pAim = e0.pAim; root.aimRem = e0.aimRem;

    let best = root, fallback = null, explored = 1;
    let beam = [root];
    const t0 = Date.now();

    for (let d = 1; d <= left; d++) {
      if (Date.now() - t0 > SEARCH_BUDGET_MS) break;
      const children = new Map();

      for (const node of beam) {
        if (node.needs.every(n => sum(n) === 0)) continue;
        const sc = node.groups.map(g => {
          let ga = 0, go = 0;
          for (let i = 0; i < node.needs.length; i++) {
            const m = Math.min(g.cells.length, node.needs[i][g.color]);
            if (i === aimIdx) ga = m; else go += m;
          }
          return { g, h: ga * 10 + go * 3 + g.cells.length * 0.3 - g.avgR * 0.5 };
        }).sort((a, b) => b.h - a.h);
        const picked = sc.slice(0, K).map(x => x.g)
          .concat(sc.slice(K).sort((a, b) => a.g.avgR - b.g.avgR).slice(0, 3).map(x => x.g));

        for (const g of picked) {
          const nb = applyClick(node.board, g.cells);
          const needs2 = node.needs.map(a => { const c = Int16Array.from(a); c[g.color] = Math.max(0, c[g.color] - g.cells.length); return c; });
          let key = '';
          for (let i = 0; i < N; i++) key += String.fromCharCode(48 + (nb[i] & 63));
          key += '|' + needs2.map(a => a.join(',')).join(';');
          if (children.has(key)) continue;
          const child = {
            board: nb, needs: needs2, depth: d,
            first: node.first || { r: (g.cells[0] / C) | 0, c: g.cells[0] % C, cells: g.cells, color: g.color, size: g.cells.length }
          };
          child.groups = findGroups(nb);
          const ev = evalNode(child, child.groups);
          child.val = ev.val; child.chain = ev.chain; child.colour = ev.colour; child.rank = ev.val + ev.pot; child.pAim = ev.pAim; child.aimRem = ev.aimRem;
          children.set(key, child);
        }
      }

      if (children.size === 0) break;
      const arr = [...children.values()].sort((a, b) => b.rank - a.rank);
      explored += arr.length;
      if (d === 1) fallback = arr[0].first;
      for (const c of arr) if (c.val > best.val + 1e-9) best = c;
      beam = arr.slice(0, W);
      await sleep(0);
    }

    return { best, fallback, explored };
  }


  // ==============================================================
  // 🎲 GAME STATE
  // ==============================================================

  // the board size comes from the map itself, colours are learned as they appear
  function parseZone(z) {
    const map = z.map;
    if (!Array.isArray(map) || map.length === 0 || !Array.isArray(map[0]) || map[0].length === 0) throw new Error('The zone map is empty or has an unexpected shape.');
    const rows = map.length, cols = map[0].length;
    for (let r = 0; r < rows; r++) {
      if (!Array.isArray(map[r]) || map[r].length !== cols) throw new Error(`The zone map is not rectangular (row ${r + 1}).`);
    }
    if (rows * cols > MAX_CELLS) throw new Error(`The board is too big (${rows} x ${cols}). Stopping.`);
    if (rows !== R || cols !== C) console.log(`📐 Board size: ${rows} rows x ${cols} columns`);
    R = rows; C = cols; N = rows * cols;

    const board = new Uint8Array(N);
    for (let r = 0; r < R; r++) {
      for (let c = 0; c < C; c++) {
        board[r * C + c] = colourIndex(map[r][c]);
      }
    }
    const rewards = z.rewards.regular.map((x, i) => {
      const need = new Int16Array(MAXCOL);
      for (const cb of x.color_blocks_info) {
        const ci = colourIndex(cb.color);
        need[ci] = Math.max(0, cb.needed - cb.owned);
      }
      return { idx: i, id: x.id, done: x.owned_amount >= 1, need };
    });
    return {
      id: z.id, board, left: Number(z.available_clicks), completed: z.is_completed === true,
      bombs: z.lady_boosters ? Number(z.lady_boosters.bomb) : 0,
      colorBombs: z.lady_boosters ? Number(z.lady_boosters.color_bomb) || 0 : 0,
      rewards
    };
  }

  // PACKS: every bomb pack that is paid with emeralds only
  function packsFrom(z) {
    const packs = [];
    try {
      for (const p of z.boosters_packs.bomb) {
        const pr = p.price;
        if (pr && pr.emeralds && !pr.credits && !pr.dollars && Number(p.amount) > 0) {
          packs.push({ id: p.id, amount: Number(p.amount), price: Number(pr.emeralds) });
        }
      }
    } catch (e) { return []; }
    return packs;
  }

  // PACKS: the cheapest list of purchases giving at least `missing` bombs (tie: more bombs, then fewer purchases)
  function cheapestCover(packs, missing) {
    const best = [{ cost: 0, bombs: 0, list: [] }];
    for (let n = 1; n <= missing; n++) {
      let pick = null;
      for (const p of packs) {
        const prev = best[Math.max(0, n - p.amount)];
        if (!prev) continue;
        const cand = { cost: prev.cost + p.price, bombs: prev.bombs + p.amount, list: prev.list.concat([p]) };
        if (!pick || cand.cost < pick.cost ||
            (cand.cost === pick.cost && (cand.bombs > pick.bombs || (cand.bombs === pick.bombs && cand.list.length < pick.list.length)))) {
          pick = cand;
        }
      }
      best[n] = pick;
    }
    return best[missing] || null;
  }

  // PACKS: what to buy for `missing` bombs, or null if it cannot be done while keeping the emerald floor
  function purchaseFor(packs, missing, itemsLeft, emeralds) {
    if (missing <= 0) return { cost: 0, bombs: 0, list: [] };
    if (!packs.length) return null;
    const affordable = cost => emeralds - cost >= EMERALD_FLOOR;
    if (itemsLeft > NEAR_END_ITEMS) {
      const main = packs.slice().sort((a, b) => (a.price / a.amount) - (b.price / b.amount))[0];
      if (main.amount >= missing && affordable(main.price)) return { cost: main.price, bombs: main.amount, list: [main] };
    }
    const cover = cheapestCover(packs, missing);
    return cover && affordable(cover.cost) ? cover : null;
  }

  async function readEvent(eventId) {
    const res = await runGraphQL({ operationName: 'BlocksEventData', query: EVENT_QUERY, variables: { eventId } });
    const data = gqlCheck(res, 'Blocks event read');
    const ev = data && data.blocks && data.blocks.EventInfo;
    if (!ev) throw new Error('Blocks event data is missing from the reply.');
    const lives = Number(ev.enter_zone_info && ev.enter_zone_info.lives_amount);
    if (!Number.isFinite(lives)) throw new Error('Could not read the number of lives.');
    let zone = null, packs = [];
    if (ev.zone_info && Array.isArray(ev.zone_info.map)) { zone = parseZone(ev.zone_info); packs = packsFrom(ev.zone_info); }
    const owned = Number(ev.total_rewards_count && ev.total_rewards_count.owned);
    const total = Number(ev.total_rewards_count && ev.total_rewards_count.total);
    const countOk = Number.isFinite(owned) && Number.isFinite(total);   // NEW: was the reward count really readable?
    return {
      ev, lives, zone, packs, countOk,
      zones: Array.isArray(ev.zones_info) ? ev.zones_info : [],
      owned: Number.isFinite(owned) ? owned : 0,
      total: Number.isFinite(total) ? total : 0,
      regen: Number(ev.enter_zone_info && ev.enter_zone_info.timeleft_until_next_free_life)
    };
  }

  // owned / total rewards of ANY blocks event (also one that is not active). Two tries, then null.
  async function readOwnedTotalWithRetry(eventId) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const res = await runGraphQL({ operationName: 'BlocksEventData', query: OWNED_QUERY, variables: { eventId: Number(eventId) } });
        const trc = res && res.data && res.data.blocks && res.data.blocks.EventInfo && res.data.blocks.EventInfo.total_rewards_count;
        const owned = Number(trc && trc.owned);
        const total = Number(trc && trc.total);
        if (!res.errors && Number.isFinite(owned) && Number.isFinite(total)) return { owned, total };
        console.log(`⚠️ Reward count read for event ${eventId} failed (try ${attempt} of 2): ${res && res.errors ? safeText(res.errors).slice(0, 200) : 'count missing in the reply'}`);
      } catch (e) {
        console.log(`⚠️ Reward count read for event ${eventId} failed (try ${attempt} of 2): ${e.message}`);
      }
    }
    return null;
  }

  const sameBoard = (a, b) => { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; };

  async function enterZone(eventId, zoneRef, livesBefore) {
    console.log(`➡️ Entering zone ${zoneRef.id} (${zoneRef.name || ''}). Lives before: ${livesBefore}`);
    const res = await runGraphQL({ operationName: 'EnterZone', query: ENTER_QUERY, variables: { eventId, zoneId: Number(zoneRef.id) } });
    const data = gqlCheck(res, 'Enter zone');
    const m = data && data.blocks && data.blocks.EnterZoneMutation;
    if (!m) throw new Error('Enter zone: no mutation reply.');
    if (m.status !== null && m.status !== undefined && m.status !== 1) {
      throw new Error(`Enter zone failed. Status=${m.status}, message=${m.message}`);
    }
    if (!m.zone_info || !Array.isArray(m.zone_info.map)) throw new Error('The game did not return a board after entering the zone.');
    const livesAfter = Number(m.enter_zone_info && m.enter_zone_info.lives_amount);
    if (livesAfter !== livesBefore - 1) {
      throw new Error(`Lives did not drop by exactly 1 after entering (${livesBefore} -> ${livesAfter}). Stopping.`);
    }
    const recE = records.get(eventId);   // one life spent by this script
    if (recE) recE.lives++;
    console.log(`✅ Entered. Lives now: ${livesAfter}`);
    return { zone: parseZone(m.zone_info), packs: packsFrom(m.zone_info) };
  }

  // Leaving is free. A reply other than status 1 is only logged, the caller re-reads the state.
  async function exitZone(eventId, zoneId) {
    console.log(`⬅️ Leaving zone ${zoneId}...`);
    const res = await runGraphQL({ operationName: 'ExitZone', query: EXIT_QUERY, variables: { eventId, zoneId: Number(zoneId) } });
    if (res && res.errors) { console.log(`⚠️ Exit zone returned errors: ${safeText(res.errors).slice(0, 200)}`); return; }
    const m = res && res.data && res.data.blocks && res.data.blocks.ExitZoneMutation;
    if (!m || m.status !== 1) console.log(`ℹ️ Exit zone reply: status=${m && m.status}, message=${m && m.message}. Re-reading the state.`);
  }


  // ==============================================================
  // 📨 SEND ONE MOVE (click, bomb or colour bomb) with recovery after an unusable reply
  // ==============================================================

  async function sendMove(eventId, st, opt, curEm, curCr) {
    const booster = opt.type === 'bomb' ? 'bomb' : opt.type === 'color' ? 'color_bomb' : '';
    const vars = { eventId, zoneId: Number(st.id), positionX: opt.r, positionY: opt.c, booster };
    const url = `${BASE}/events/blocks.php?event_id=${eventId}`;
    const maxAttempts = opt.type === 'click' ? 2 : 1;
    let nst = null, em = curEm, cr = curCr, closed = false, recovered = false;

    for (let attempt = 1; attempt <= maxAttempts && !nst && !closed; attempt++) {
      let j = null, failed = null;
      try { j = await runGraphQL({ operationName: 'ClickBlock', query: CLICK_QUERY, variables: vars }); } catch (e) { failed = e; }
      const m = j && j.data && j.data.blocks && j.data.blocks.ClickBlockMutation;

      if (!failed && m && !j.errors && m.status === 1 && m.zone_info && Array.isArray(m.zone_info.map)) {
        nst = parseZone(m.zone_info);
        em = Number(m.lady_stats.emeralds);
        cr = Number(m.lady_stats.credits);
        break;
      }

      const reason = failed ? String(failed) : 'unexpected reply: ' + safeText(j).slice(0, 200);
      console.log(`   ⚠️ The reply was not usable (${reason}). Checking what really happened (read only)...`);

      let chk = null;
      for (let t = 0; t < 3 && !chk; t++) { await sleep(3000); try { chk = await readEvent(eventId); } catch (e) { chk = null; } }
      if (!chk) {
        try { await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 }); chk = await readEvent(eventId); } catch (e) { chk = null; }
      }
      if (!chk) throw new Error(`Reply unusable and the zone could not be read to check (${reason}). Nothing was resent.`);

      if (!chk.zone) { closed = true; break; }   // the zone is gone: the game closed it

      const unchanged = chk.zone.left === st.left && chk.zone.bombs === st.bombs &&
                        chk.zone.colorBombs === st.colorBombs && sameBoard(chk.zone.board, st.board);
      const applied = opt.type === 'bomb' ? chk.zone.bombs === st.bombs - 1
                    : opt.type === 'color' ? chk.zone.colorBombs === st.colorBombs - 1
                    : chk.zone.left === st.left - 1;

      if (applied) {
        nst = chk.zone;
        try { const s = await getStats(); em = s.emeralds; cr = s.credits; } catch (e) { /* keep the old numbers */ }
        recovered = true;
        console.log('   ✅ The move had been applied. Continuing from the real state.');
        break;
      }
      if (unchanged && opt.type === 'click' && attempt < maxAttempts) {
        console.log('   ↩️ The click did not go through (nothing changed). A click is free, so it is sent once more.');
        continue;
      }
      throw new Error((unchanged ? 'The move did not go through and a booster is never resent. ' : 'The state changed in a way I did not expect after an unusable reply. ') + reason);
    }
    return { nst, em, cr, closed, recovered };
  }


  // ==============================================================
  // 🎯 PLAY ONE ZONE (from the board we are in)
  // ==============================================================
  // Returns 'done' (every item collected or the zone closed) or 'exhausted' (clicks over, an item is open).

  async function playZone(eventId, z0, packs, ownedRewards, totalRewards) {

    let st = z0;
    const cap = bombCapFor(ownedRewards);
    const recZ = records.get(eventId);   // the record of this event (may be undefined, always checked)

    const stats = await getStats();
    let emeralds = stats.emeralds;
    let credits = stats.credits;
    let emSpent = 0;
    let collectedHere = 0;

    // items still missing in the whole event (unknown total counts as "not near the end")
    const itemsLeft = () => totalRewards > 0 ? totalRewards - ownedRewards - collectedHere : Infinity;

    console.log(
      `🧩 Zone ${st.id} | board ${R}x${C} | clicks ${st.left} | bombs ${st.bombs} | colour bombs ${st.colorBombs} | emeralds ${emeralds} | diamonds ${credits} | ` +
      `rewards owned ${ownedRewards} -> up to ${cap} certain bomb(s) per item | items left in event ${totalRewards > 0 ? itemsLeft() : '?'}`
    );
    st.rewards.forEach(rw => console.log(`   Item ${rw.idx + 1}: ${rw.done ? 'already done' : 'needs ' + needTxt(rw.need)}`));

    const used = {};
    let aimId = null, locked = null, move = 0, bombsFired = 0, wasted = 0;
    let colourFired = 0;
    let queue = [];   // remaining steps of a started colour bomb finish

    const finishLog = why => console.log(`🏁 Zone ${st.id}: ${why} | bombs fired ${bombsFired} | colour bombs used ${colourFired} | clicks that counted for nothing ${wasted} | emeralds spent ${emSpent}`);

    // make sure we hold `wanted` normal bombs
    async function ensureBombs(wanted) {
      if (st.bombs >= wanted) return;
      const missing = wanted - st.bombs;
      const buy = purchaseFor(packs, missing, itemsLeft(), emeralds);
      if (!buy) throw new Error('Internal check: bombs are needed but buying them is not allowed.');
      console.log(
        `🛒 Certain chain of ${wanted}, holding ${st.bombs}, missing ${missing} | items left in event ${totalRewards > 0 ? itemsLeft() : '?'} | ` +
        `buying ${buy.list.map(p => p.amount).join(' + ')} bomb(s) for ${buy.cost} emeralds (have ${emeralds}, floor ${EMERALD_FLOOR}).`
      );
      for (const p of buy.list) {   // one purchase at a time, never retried
        const bres = await runGraphQL({ operationName: 'BuyBoosterPack', query: BUY_QUERY, variables: { eventId, booster: 'bomb', packId: p.id } });
        const bd = gqlCheck(bres, 'Buy bombs');
        const bm = bd && bd.blocks && bd.blocks.BuyBoosterPackMutation;
        if (!bm || bm.status !== 1) throw new Error('Unexpected reply to the bomb purchase: ' + safeText(bres).slice(0, 300));
        const okBuy = Number(bm.lady_boosters.bomb) === st.bombs + p.amount &&
                      Number(bm.lady_stats.emeralds) === emeralds - p.price &&
                      Number(bm.lady_stats.credits) === credits;
        if (!okBuy) throw new Error(`The purchase did not match (bombs ${bm.lady_boosters.bomb}, emeralds ${bm.lady_stats.emeralds}, diamonds ${bm.lady_stats.credits}). Stopping.`);
        emeralds = Number(bm.lady_stats.emeralds);
        st.bombs = Number(bm.lady_boosters.bomb);
        emSpent += p.price;
        if (recZ) { recZ.packs++; recZ.emeralds += p.price; }   // the purchase matched, so it is recorded
        console.log(`✅ Bought ${p.amount} for ${p.price}. Emeralds ${emeralds}, bombs ${st.bombs}.`);
      }
    }

    // turn one step of a colour bomb finish into a move on the current real board
    function boosterStep(step, item) {
      if (step.type === 'bomb') return { type: 'bomb', cells: bombCells(step.r, step.c), r: step.r, c: step.c };
      const cells = colourCells(st.board, step.colour);
      if (!cells.length || (step.last && cells.length < item.need[step.colour])) {
        throw new Error('Internal check: the colour bomb step is no longer certain. Stopping before using it.');
      }
      return { type: 'color', cells, r: (cells[0] / C) | 0, c: cells[0] % C };
    }

    for (;;) {

      if (move >= MAX_MOVES) { finishLog('move limit reached'); return 'exhausted'; }

      const open = st.rewards.filter(r => !r.done);
      if (open.length === 0) { finishLog('every item collected'); return 'done'; }

      if (locked !== null && !open.some(r => r.id === locked)) locked = null;

      let t = null, opt = null, why = '';

      if (queue.length) {

        // a colour bomb finish was already started: carry out its next step exactly as planned
        t = open.find(r => r.id === aimId) || open[0];
        opt = boosterStep(queue.shift(), t);
        why = `CERTAIN: next step of the finish already started for item ${t.idx + 1} (${needTxt(t.need)} left).`;

      } else {

        const slow = Date.now() - T0 > SOFT_DEADLINE_MS;
        const W = slow ? 40 : BEAM_W;
        // PACKS: longest chain allowed = what we hold, plus what we can afford to buy
        const lenFor = id => {
          for (let L = Math.max(0, cap - (used[id] || 0)); L > 0; L--) {
            if (purchaseFor(packs, L - st.bombs, itemsLeft(), emeralds)) return L;
          }
          return 0;
        };
        // the colour bomb is only considered for the very last item of the whole event
        const colourOn = st.colorBombs >= 1 && itemsLeft() === 1 && open.length === 1;

        const items = open.map(r => ({ id: r.id, idx: r.idx, need: Int16Array.from(r.need), total: Math.max(1, sum(r.need)) }));

        // ---- search once per candidate aim (only the locked item when a bomb was already spent on it)
        const results = [];
        for (let i = 0; i < items.length; i++) {
          if (locked !== null && items[i].id !== locked) continue;
          const res = await planSearch(st.board, items, i, st.left, lenFor(items[i].id), W, CAND_K, colourOn);
          results.push({ i, res });
        }
        if (results.length === 0) { finishLog('no item left to aim at'); return 'exhausted'; }

        // the "last clicks" situation: few clicks left and NO open item has a known finish
        // (neither by plain clicks nor by a certain booster finish). Only then does the rule apply.
        const lastStretch = st.left >= 1 && st.left <= LAST_CLICKS &&
          results.every(x => x.res.best.aimRem > 0 && !x.res.best.chain && !x.res.best.colour);

        let chosen = results.slice().sort((a, b) => b.res.best.val - a.res.best.val)[0];
        const cur = aimId !== null ? results.find(x => items[x.i].id === aimId) : null;
        if (cur && locked === null && chosen !== cur && chosen.res.best.val <= cur.res.best.val + SWITCH_MARGIN) chosen = cur;
        // in the last clicks stay on the item closest to done (fewest blocks still needed), never a bigger one
        if (lastStretch) {
          chosen = results.slice().sort((a, b) => (sum(items[a.i].need) - sum(items[b.i].need)) || (b.res.best.val - a.res.best.val))[0];
        }
        if (aimId !== items[chosen.i].id) {
          console.log(`🎯 Aim: item ${items[chosen.i].idx + 1} (${needTxt(items[chosen.i].need)}). Searched values: ` +
            results.map(x => `item ${items[x.i].idx + 1}: ${Math.round(x.res.best.val)}`).join(', '));
        }
        aimId = items[chosen.i].id;

        t = open.find(r => r.id === aimId);
        const best = chosen.res.best;

        if (best.depth === 0 && best.colour) {

          // ---- a certain finish with the colour bomb is available right now
          const plan = best.colour;
          const bombSteps = plan.spots.map(s => ({ type: 'bomb', r: s.r, c: s.c }));
          const colourStep = { type: 'color', colour: plan.colour, last: !plan.colourFirst };
          queue = plan.colourFirst ? [colourStep, ...bombSteps] : [...bombSteps, colourStep];
          console.log(
            `🌈 Last item of the event: certain finish with the colour bomb on ${NAMES[plan.colour]}` +
            (plan.spots.length ? ` plus ${plan.spots.length} normal bomb(s), colour bomb ${plan.colourFirst ? 'first' : 'last'}.` : ' alone.')
          );
          await ensureBombs(plan.spots.length);   // buy everything needed BEFORE the first booster is fired
          opt = boosterStep(queue.shift(), t);
          why = `CERTAIN: covers everything item ${t.idx + 1} still needs (${needTxt(t.need)}); no click-only finish exists on the known blocks.`;

        } else if (best.depth === 0 && best.chain) {

          // ---- a certain bomb chain, and nothing found by clicks is better: fire the first bomb now
          const plan = best.chain;
          const sp = plan[0];
          opt = { type: 'bomb', cells: bombCells(sp.r, sp.c), r: sp.r, c: sp.c };
          why = `CERTAIN: ${plan.length} bomb(s), top to bottom, cover everything item ${t.idx + 1} still needs (${needTxt(t.need)}); ` +
                `no click-only finish exists on the known blocks, and waiting would not shorten the chain.`;
          await ensureBombs(plan.length);

        } else {

          let first = best.depth > 0 ? best.first : null;
          let note = '';

          if (lastStretch) {
            // last clicks, nothing guaranteed for any item. Stay on the item closest to done.
            const blocksLeft = sum(t.need);
            if (best.depth > 0 && best.pAim > 0) {
              // the known blocks give some guaranteed progress on this item: keep the search's own first click
              note = `Last clicks: nothing is guaranteed on the known blocks, so staying on item ${t.idx + 1}, the one closest to done (${blocksLeft} blocks left); this click makes the most guaranteed progress on it.`;
            } else {
              // no guaranteed progress at all: click the biggest group so the most new cells drop, then re-plan
              first = biggestGroupClick(st.board);
              note = `Last clicks: nothing is guaranteed on the known blocks, so staying on item ${t.idx + 1}, the one closest to done (${blocksLeft} blocks left); clicking the biggest group so the most new cells drop, then re-planning.`;
            }
          } else if (best.depth > 0 && best.aimRem === 0) {
            note = `The known blocks alone finish item ${t.idx + 1} in ${best.depth} click(s).`;
          } else if (best.depth > 0 && best.colour) {
            note = `No click-only finish on the known blocks; after ${best.depth} click(s) a certain colour bomb finish is available (${best.colour.spots.length} normal bomb(s) with it).`;
          } else if (best.depth > 0 && best.chain) {
            note = `No click-only finish on the known blocks; after ${best.depth} click(s) a certain ${best.chain.length}-bomb finish is available.`;
          } else if (best.depth > 0) {
            note = `No finish on the known blocks; best guaranteed progress reaches ${Math.round(best.pAim * 100)}% of item ${t.idx + 1}.`;
          } else {
            first = chosen.res.fallback;
            note = 'Nothing is guaranteed on the known blocks; playing the best-placed click and re-planning once the new blocks land.';
          }

          if (!first) {
            finishLog(st.left <= 0 ? 'no clicks left and no certain finish' : 'no groups left to click');
            return 'exhausted';
          }
          if (st.left <= 0) { finishLog('no clicks left and no certain finish'); return 'exhausted'; }

          opt = { type: 'click', cells: first.cells, r: first.r, c: first.c };
          const needed = open.some(r => r.need[first.color] > 0);
          if (!needed) wasted++;
          why = (needed
            ? `clears ${first.size} ${NAMES[first.color]}`
            : `setup click on ${first.size} ${NAMES[first.color]}, none count`) +
            `. ${note} (${chosen.res.explored} sequences searched)`;
        }
      }

      const usedT = used[t.id] || 0;

      move++;
      const icon = opt.type === 'bomb' ? '💣' : opt.type === 'color' ? '🌈' : '🖱️';
      const label = opt.type === 'bomb' ? 'BOMB 3x3 around' : opt.type === 'color' ? 'COLOUR BOMB on' : 'click';
      console.log(
        `${icon} Move ${move} | clicks ${st.left} | bombs ${st.bombs} | item ${t.idx + 1} needs ${needTxt(t.need)}\n` +
        `   ${label} row ${opt.r + 1}, col ${opt.c + 1}: ${why}`
      );

      const out = await sendMove(eventId, st, opt, emeralds, credits);

      if (out.closed) { console.log('   ℹ️ The zone is closed now.'); finishLog('the game closed the zone'); return 'done'; }

      const nst = out.nst;

      // the real board must match what we predicted for every known cell
      if (nst.board.length !== st.board.length) throw new Error('The board size changed during the zone. Stopping.');
      const pb = applyClick(st.board, opt.cells);
      let bad = 0;
      for (let i = 0; i < N; i++) if (pb[i] !== E && pb[i] !== nst.board[i]) bad++;
      if (bad > 0) throw new Error(`The real board differs from my prediction on ${bad} cells. Stopping so nothing is wasted.`);

      // diamonds must never drop, emeralds must not drop unexpectedly
      if (out.cr < credits) throw new Error(`DIAMONDS WENT DOWN (${credits} -> ${out.cr}). Stopping.`);
      if (out.em < emeralds) throw new Error(`Emeralds went down unexpectedly (${emeralds} -> ${out.em}). Stopping.`);

      const dropped = nst.rewards.filter((r, i) => r.done && st.rewards[i] && !st.rewards[i].done).map(r => r.idx + 1);

      if (opt.type === 'bomb') { used[t.id] = usedT + 1; locked = t.id; bombsFired++; if (recZ) recZ.bombs++; }   // record the bomb
      if (opt.type === 'color') { locked = t.id; colourFired++; }
      if (recZ && dropped.length) recZ.items += dropped.length;   // record the items collected
      collectedHere += dropped.length;

      emeralds = out.em;
      credits = out.cr;
      st = nst;

      console.log(`   → clicks left ${st.left}, bombs ${st.bombs}, colour bombs ${st.colorBombs}, emeralds ${emeralds}` + (dropped.length ? ` | 🏆 ITEM ${dropped.join(', ')} COLLECTED` : ''));

      if (st.completed || st.rewards.every(r => r.done)) { finishLog('every item collected'); return 'done'; }
    }
  }


  // ==============================================================
  // 🎮 PLAY ONE EVENT
  // ==============================================================

  async function playEvent(eventId, title) {

    await page.goto(`${BASE}/events/blocks.php?event_id=${eventId}`, { waitUntil: 'domcontentloaded', timeout: 60000 });

    let exits = 0;

    for (let round = 0; round < MAX_ROUNDS; round++) {

      let s = await readEvent(eventId);

      // NEW: the reward count must be readable. Two tries, then the event is skipped this run.
      if (!s.countOk) {
        console.log('⚠️ The reward count could not be read. Trying once more...');
        await sleep(1500);
        s = await readEvent(eventId);
        if (!s.countOk) {
          console.log(`🚫 Reward count could not be read after 2 tries. Skipping this event this run (nothing is clicked).`);
          return;
        }
      }

      if (round === 0) {
        console.log(`🧩 ${s.ev.title || title} (${eventId}) | flashback: ${s.ev.is_flashback} | can be played: ${s.ev.can_be_played} | lives ${s.lives} | rewards owned ${s.owned}/${s.ev.total_rewards_count ? s.ev.total_rewards_count.total : '?'}`);
        if (s.ev.can_be_played !== true) { console.log('⏭️ The game says this event cannot be played right now. Skipping.'); return; }
        // start the record of this event (what it looked like before this run did anything)
        getRecord(eventId, s.ev.title || title, s.ev.is_flashback === true, s.ev.total_rewards_count ? s.ev.total_rewards_count.total : 0, s.owned);
      }

      // NEW: everything in this event is owned: nothing is clicked, live or flashback
      if (s.total > 0 && s.owned >= s.total) {
        console.log(`⭐ Event complete (${s.owned}/${s.total} rewards owned). Nothing is clicked.`);
        return;
      }

      // ---- we are inside a zone
      if (s.zone) {

        const openItems = s.zone.rewards.filter(r => !r.done);

        if (openItems.length === 0) {
          exits++;
          if (exits > 8) throw new Error('Too many zone exits in one run. Stopping.');
          console.log('ℹ️ Inside a finished zone. Leaving it.');
          await exitZone(eventId, s.zone.id);
          continue;
        }

        console.log(`📍 Already inside zone ${s.zone.id} (${s.zone.left} clicks left). Continuing there.`);
        const result = await playZone(eventId, s.zone, s.packs, s.owned, s.total);

        if (result === 'exhausted') {
          exits++;
          if (exits > 8) throw new Error('Too many zone exits in one run. Stopping.');
          await exitZone(eventId, s.zone.id);   // only after leaving do we get fresh clicks on the next entry
        }
        continue;
      }

      // ---- not inside a zone: need a life
      if (!(s.lives >= 1)) {
        console.log(`⏹️ No life right now (next one in ${s.regen}s). Nothing more to do.`);
        return;
      }

      if (Date.now() - T0 > NEW_ZONE_DEADLINE_MS) {
        console.log('⏹️ This run has taken long enough. Not entering another zone now.');
        return;
      }

      const next = s.zones.find(z => z.is_locked === false && z.is_completed === false);

      if (!next) {
        console.log('✅ No unlocked, unfinished zone left in this event.');
        return;
      }

      const entered = await enterZone(eventId, next, s.lives);
      const result = await playZone(eventId, entered.zone, entered.packs, s.owned, s.total);

      if (result === 'exhausted') {
        exits++;
        if (exits > 8) throw new Error('Too many zone exits in one run. Stopping.');
        await exitZone(eventId, entered.zone.id);
      }
    }

    throw new Error('Too many rounds in one run. Stopping.');
  }


  // ==============================================================
  // 🔓 ACTIVATE A BLOCKS FLASHBACK (slot must be empty)               // CHANGED (rows from the sheet)
  //   The rows of your "Blocks Event" tab, in priority order: free to activate AND owned < total -> activate it.
  //   No rows = nothing is activated.
  // ==============================================================

  async function tryActivate() {

    if (cfg.rows.length === 0) {
      console.log('⏸️ No rows from the sheet (main switch B1 is OFF or the tab is empty). No new blocks flashback is activated. The slot stays free.');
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
            body: new URLSearchParams({ 'event_types[]': 'blocks', 'ignore_won_rewards': 'false', type: 'loadMoreEvents', offset: String(offset), name: '' }),
            credentials: 'same-origin',
            signal: ctrl.signal
          });
          j = await response.json();
        } finally {
          clearTimeout(timer);
        }
        const list = (j.search_events && j.search_events.list) || [];
        list.forEach(e => out.push({ id: e.id, title: e.title, is_flashback: e.is_flashback, can_be_activated: e.can_be_activated, activation_price: e.activation_price }));
        if (!(j.search_events && j.search_events.has_more) || !list.length) break;
        offset = j.search_events.offset;
        await new Promise(r => setTimeout(r, 500));
      }
      return out;
    }, BASE);

    console.log(`🔎 Blocks events read: ${allEvents.length}`);

    const freeToActivate = e => e.is_flashback === true && e.can_be_activated === true && isFreeActivation(e);

    let ev = null;
    let tried = 0;

    for (const row of cfg.rows) {

      if (tried >= MAX_PRIORITY_ATTEMPTS) break;

      const e = allEvents.find(x => Number(x.id) === Number(row.id));

      if (!e) { console.log(`⏭️ Row event ${row.id}: not in the game's blocks list. Skipping.`); continue; }

      if (!freeToActivate(e)) { console.log(`⏭️ Row event "${e.title}" (${row.id}): not free to activate right now. Skipping.`); continue; }

      const rc = await readOwnedTotalWithRetry(row.id);

      if (!rc) {
        console.log(`⚠️ Could not read the reward count of "${e.title}" (${row.id}) after 2 tries. Activating nothing this run.`);
        return null;
      }

      if (rc.total > 0 && rc.owned >= rc.total) {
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
      } finally {
        clearTimeout(timer);
      }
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

  try {   // whatever happens below, the record lines are printed at the end (see finally)

    const header = await readHeader();
    const blocksBanners = header.banners.filter(b => b.type === 'blocks');
    const liveEvents = blocksBanners.filter(b => !b.isFb);
    const fbEvents = blocksBanners.filter(b => b.isFb);

    console.log(`🧩 Blocks: ${liveEvents.length} live event(s), ${fbEvents.length} active flashback(s) in the header.`);

    for (const b of liveEvents) {
      console.log(DIVIDER);
      console.log(`📺 Live blocks event "${b.title}" (${b.id}). Playing it.`);
      await playEvent(b.id, b.title);
    }

    for (const b of fbEvents) {
      console.log(DIVIDER);
      console.log(`📺 Active blocks flashback "${b.title}" (${b.id}). Playing it.`);
      await playEvent(b.id, b.title);
    }

    if (fbEvents.length === 0 && cfg.rows.length === 0) {   // CHANGED: nothing could ever be activated

      console.log(DIVIDER);
      console.log('⏸️ Blocks flashback activation is switched OFF (no rows from the sheet). Nothing is activated.');

    } else if (fbEvents.length === 0) {

      console.log(DIVIDER);
      const h = await readHeader();

      if (h.banners.some(b => b.isFb)) {
        console.log('⏭️ Another flashback (not blocks) is in the slot. Nothing is activated.');
      } else if (!h.emptyEventSlot) {
        console.log('⏭️ No empty flashback event slot is showing. Nothing is activated.');
      } else {
        console.log('🔎 The flashback slot is empty. Looking for a blocks flashback of your rows to activate...');
        const act = await tryActivate();
        if (act) {
          console.log(DIVIDER);
          await playEvent(act.id, act.title);
        }
      }
    }

    console.log(DIVIDER);
    console.log('🏁 Blocks finished.');

  } finally {
    printRecords();
  }

};
