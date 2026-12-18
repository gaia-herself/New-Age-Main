// ================================================================
// 🎄 CALENDAR EVENT (Christmas Tree Farm style): requests only
// ================================================================
//
// 1) reads the header and finds every calendar event banner (event-type-calendar)
// 2) reads the calendar (GetAwardCalendarData)
// 3) opens every day that is unlocked (can_be_open true, open false) and costs NOTHING
//    (days that need ads or a price are never touched)
// 4) re-reads after every claim, stops when nothing more can be opened
//
// One request at a time, 60 s timeout, no retries. Diamonds must never drop.
// Most hourly runs will log "nothing to open": the daily reward is taken in the first run after the day rolls over.
// ================================================================

module.exports = async function runCalendarEvent(page) {

  const DIVIDER = '────────────────────────────────────────────────────────────────────────────────';
  const BASE = process.env.LP_BASE || 'https://v3.g.ladypopular.com';   // NEW: this account's server
  const GRAPHQL_URL = `${BASE}/api/graphql/index.php`;                    // CHANGED
  const MAX_ROUNDS = 30;   // safety limit of claims per event per run

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  // GitHub hides square brackets in logs, so swap them for round ones
  const safeText = obj => JSON.stringify(obj).replace(/\[/g, '(').replace(/\]/g, ')');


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
    if (res.errors) throw new Error(`${label}: GraphQL errors ${safeText(res.errors).slice(0, 300)}`);
    return res.data;
  }


  // ==============================================================
  // 📜 QUERIES (trimmed from the game's own requests)
  // ==============================================================

  const STATS_QUERY = 'query getLadyGlobalData { main { LadyStatsInfo { emeralds credits dollars fashion_points } } }';

  const CALENDAR_QUERY =
    'query GetAwardCalendarData($eventId: Int!){awardcalendar{EventInfo(eventId:$eventId){id title zone_info{id name ' +
    'days{id open can_be_open time_to_free_open price{credits emeralds dollars}} current_day}}}}';

  const OPEN_QUERY =
    'mutation AwardCalendarOpenDay($eventId: Int!, $dayId: Int!){awardcalendar{OpenDayMutation(eventId:$eventId,dayId:$dayId){' +
    'status message lady_stats{emeralds credits dollars fashion_points} ' +
    'rewards{regular{id name amount owned_amount} final{id name amount owned_amount}} warning_messages}}}';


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
  // 🧭 HEADER READER
  // ==============================================================

  async function readHeader() {
    await page.goto(`${BASE}/guild.php`, { waitUntil: 'domcontentloaded', timeout: 60000 });   // CHANGED
    const header = await page.evaluate(() => {
      const root = document.querySelector('#header-events-container');
      if (!root) return null;
      return [...root.querySelectorAll('.header-event-banner')].map(li => {
        const m = (li.className || '').match(/event-type-([a-z_]+)/);
        const title = li.querySelector('.item-title');
        return {
          id: Number(li.getAttribute('data-id')),
          isFb: li.getAttribute('data-is_flashback') === '1',
          type: m ? m[1] : '',
          title: title ? title.textContent.trim() : ''
        };
      });
    });
    if (!header) throw new Error('Could not read the events header.');
    return header;
  }


  // ==============================================================
  // 📅 READ ONE CALENDAR
  // ==============================================================

  const isFreePrice = p => !p || ['credits', 'emeralds', 'dollars'].every(k => !(Number(p[k]) > 0));

  async function readCalendar(eventId) {
    const res = await runGraphQL({ operationName: 'GetAwardCalendarData', query: CALENDAR_QUERY, variables: { eventId } });
    const data = gqlCheck(res, 'Calendar read');
    const ev = data && data.awardcalendar && data.awardcalendar.EventInfo;
    if (!ev || !ev.zone_info || !Array.isArray(ev.zone_info.days)) throw new Error('Calendar data is missing from the reply.');
    return ev;
  }

  const rewardTxt = r => `${r.name || 'reward'} ${r.id}${r.amount ? ' x' + r.amount : ''}`;


  // ==============================================================
  // 🎮 PLAY ONE CALENDAR
  // ==============================================================

  async function playCalendar(eventId, title) {

    let ev = await readCalendar(eventId);
    const total = ev.zone_info.days.length;
    const openedAtStart = ev.zone_info.days.filter(d => d.open === true).length;
    console.log(`🎄 ${ev.title || title} (${eventId}) | day ${ev.zone_info.current_day} of ${total} | already opened ${openedAtStart}`);

    let stats = await getStats();
    let claimed = 0;

    for (let round = 0; round < MAX_ROUNDS; round++) {

      const ready = ev.zone_info.days.filter(d => d.open === false && d.can_be_open === true);
      if (ready.length === 0) break;

      const day = ready.slice().sort((a, b) => a.id - b.id)[0];

      if (!isFreePrice(day.price)) {
        console.log(`⏭️ Day ${day.id} is unlocked but has a price (${safeText(day.price)}). Never paid. Skipping.`);
        break;
      }

      console.log(`🎁 Opening day ${day.id}...`);
      const res = await runGraphQL({ operationName: 'AwardCalendarOpenDay', query: OPEN_QUERY, variables: { eventId, dayId: Number(day.id) } });
      const data = gqlCheck(res, `Open day ${day.id}`);
      const m = data && data.awardcalendar && data.awardcalendar.OpenDayMutation;
      if (!m || m.status !== 1) {
        throw new Error(`Open day ${day.id} failed. Reply: ${safeText(res).slice(0, 300)}`);
      }

      const cr = Number(m.lady_stats && m.lady_stats.credits);
      const em = Number(m.lady_stats && m.lady_stats.emeralds);
      if (Number.isFinite(cr) && cr < stats.credits) throw new Error(`DIAMONDS WENT DOWN (${stats.credits} -> ${cr}). Stopping.`);
      if (Number.isFinite(em) && em < stats.emeralds) throw new Error(`Emeralds went down unexpectedly (${stats.emeralds} -> ${em}). Stopping.`);
      if (Number.isFinite(cr)) stats.credits = cr;
      if (Number.isFinite(em)) stats.emeralds = em;

      const got = ((m.rewards && m.rewards.regular) || []).map(rewardTxt);
      const fin = ((m.rewards && m.rewards.final) || []).map(rewardTxt);
      console.log(`✅ Day ${day.id} collected: ${got.join(', ') || 'nothing listed'}` + (fin.length ? ` | FINAL REWARD: ${fin.join(', ')}` : '') + ` | diamonds ${stats.credits} | emeralds ${stats.emeralds}`);
      claimed++;

      await sleep(500);
      ev = await readCalendar(eventId);   // re-read the real state before deciding anything else
    }

    if (claimed === 0) {
      const next = ev.zone_info.days.find(d => d.open === false && d.can_be_open === false && Number(d.time_to_free_open) > 0);
      console.log(`ℹ️ Nothing to open right now.` + (next ? ` Next free day (${next.id}) in ${next.time_to_free_open}s.` : ''));
    } else {
      console.log(`🎄 Collected ${claimed} day(s) this run.`);
    }
  }


  // ==============================================================
  // 🚀 MAIN
  // ==============================================================

  const banners = await readHeader();
  const calendars = banners.filter(b => b.type === 'calendar');

  console.log(`🎄 Calendar: ${calendars.length} calendar event(s) in the header.`);

  for (const b of calendars) {
    console.log(DIVIDER);
    await playCalendar(b.id, b.title);
  }

  console.log(DIVIDER);
  console.log('🏁 Calendar finished.');

};
