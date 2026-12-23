// account-info.js
// Read-only: collects account info and logs it to the console.

const DEFAULT_BASE = 'https://v3.g.ladypopular.com';
let BASE = DEFAULT_BASE;                                // set per account at the start of the run
const GRAPHQL_CONTEST_URL = 'https://ladygram.v3.g.ladypopular.com/graphql';   // the same address on every server
const DIVIDER = '────────────────────────────────────────';

const num = (v) => {
  const n = Number(String(v ?? '').replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : null;
};

const decodeEntities = (s) => String(s ?? '')
  .replace(/&amp;/g, '&')
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"')
  .replace(/&#0?39;/g, "'");

// 2d 21h  |  5h 12m  |  40m
function formatTimeLeft(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return 'none';
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

// Pull the {...} argument out of LadyHeader.setLadyStats({...}) by matching braces
// (more reliable than a regex because the JSON is large and nested).
function extractLadyStats(html) {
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
      if (depth === 0) return JSON.parse(html.slice(start, i + 1));
    }
  }
  return null;
}

// DOM fallbacks (regex on the raw HTML) in case the JSON is missing a value
const domById = (html, id) => {
  const m = html.match(new RegExp(`id="${id}"[^>]*>\\s*([\\d,]+)`));
  return m ? num(m[1]) : null;
};
const domFashionPoints = (html) => {
  const m = html.match(/data-fashion-points="([\d,]+)"/);
  return m ? num(m[1]) : null;
};
const domAchievements = (html) => {
  const m = html.match(
    /achievements-icon-wrapper[\s\S]*?claim-rewards-indicator">\s*(\d+)/
  );
  return m ? num(m[1]) : null;
};
const domLadyId = (html) => {
  const m = html.match(/var LADY_ID = '(\d+)'/);
  return m ? m[1] : null;
};
const domPlayerId = (html) => {
  const m = html.match(/var PLAYER_ID = '(\d+)'/);
  return m ? m[1] : null;
};

// Active FLASHBACK event and collection from the header banners (old fields, kept as they were).
async function readFlashbacks(page, html) {
  const raw = await page.evaluate((html) => {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const container = doc.querySelector('#header-events-container');
    if (!container) return { found: false };

    const read = (el) => {
      if (!el) return null;
      const title = (el.querySelector('.item-title')?.textContent || '').replace(/\s+/g, ' ').trim();
      const seconds = Number(el.querySelector('.item-timeleft')?.getAttribute('data-time-left'));
      const typeClass = [...el.classList].find(c => c.startsWith('event-type-'));
      return {
        title,
        type: typeClass ? typeClass.replace('event-type-', '') : null,
        seconds: Number.isFinite(seconds) ? seconds : null
      };
    };

    return {
      found: true,
      event: read(container.querySelector('.header-event-banner[data-is_flashback="1"]')),
      collection: read(container.querySelector('.header-collection-banner[data-is_flashback="1"]'))
    };
  }, html);

  if (!raw.found) {
    console.log('⚠️ Flashback banners: the header event list was not found on the page. Showing none.');
  }

  const ev = raw.event;
  const col = raw.collection;

  return {
    event: {
      name: ev ? `${decodeEntities(ev.title)}${ev.type ? ` (${ev.type})` : ''}` : 'none',
      timeLeft: ev ? formatTimeLeft(ev.seconds) : 'none'
    },
    collection: {
      name: col ? decodeEntities(col.title) : 'none',
      timeLeft: col ? formatTimeLeft(col.seconds) : 'none'
    }
  };
}

// Reads the zones (or boxes) of ONE event with one read-only request (60 s limit, no retry).
// kind = 'teleport' | 'maps' | 'slots' | 'solitaire' | 'fmag' | 'dice'. Returns a list of { owned, total, done } in the game's order.
async function readZoneProgress(page, kind, eventId) {
  if (!page.url().startsWith(BASE)) {
    await page.goto(`${BASE}/guild.php`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  }

  const QUERIES = {   // one trimmed query per event type
    teleport: {
      op: 'Teleport',
      q: 'query Teleport($eventId: Int!){teleport{EventInfo(eventId:$eventId){id zones_info{id name is_completed total_rewards_count{total owned}}}}}'
    },
    maps: {
      op: 'MapsEventData',
      q: 'query MapsEventData($eventId: Int!){maps(eventId:$eventId){ZonesInfo{id name is_completed total_rewards_count{total owned}}}}'
    },
    slots: {
      op: 'SlotEventData',
      q: 'query SlotEventData($eventId: Int!){slot(eventId:$eventId){EventInfo(eventId:$eventId){id zones_info{id name total_rewards_count{total owned}}}}}'
    },
    solitaire: {
      op: 'Solitaire',
      q: 'query Solitaire($eventId: Int!){solitaire{EventInfo(eventId:$eventId){id zones_info{id name is_completed total_rewards_count{total owned}}}}}'
    },
    fmag: {   // Fashion Magazine (only the zones part, the same small read that worked in the console)
      op: 'FashionMagazine',
      q: 'query FashionMagazine($eventId: Int!){fashionmagazine{EventInfo(eventId:$eventId){zones_info{id name is_completed total_rewards_count{total owned}}}}}'
    },
    dice: {
      op: 'DiceEventData',
      q: 'query DiceEventData($eventId: Int!){dice{EventInfo(eventId:$eventId){id zones_info{id name is_completed total_rewards_count{total owned}}}}}'
    }
  };
  const def = QUERIES[kind];
  if (!def) throw new Error(`unknown event kind ${kind}`);

  const out = await page.evaluate(async ({ query, op, eventId, url }) => {
    let token = null;
    for (const k of ['token', 'authToken', 'auth_token', 'jwt', 'access_token', 'accessToken']) {
      const v = localStorage.getItem(k);
      if (v && v.length > 10) { token = v; break; }
    }
    const headers = { 'content-type': 'application/json', accept: 'application/graphql-response+json,application/json;q=0.9' };
    if (token) headers.authorization = 'Bearer ' + token;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60000);
    try {
      const res = await fetch(url, {
        method: 'POST', headers, credentials: 'same-origin', signal: controller.signal,
        body: JSON.stringify({ operationName: op, variables: { eventId: Number(eventId) }, query })
      });
      const text = await res.text();
      try { return { json: JSON.parse(text), http: res.status }; }
      catch (e) { return { error: `non-JSON reply (HTTP ${res.status})` }; }
    } catch (e) {
      return { error: `request failed: ${e.message}` };
    } finally {
      clearTimeout(timer);
    }
  }, { query: def.q, op: def.op, eventId, url: `${BASE}/api/graphql/index.php` });

  if (out.error) throw new Error(out.error);
  if (out.json?.errors) throw new Error(JSON.stringify(out.json.errors).slice(0, 150));

  const d = out.json?.data;
  const zones = kind === 'teleport'  ? d?.teleport?.EventInfo?.zones_info
              : kind === 'maps'      ? d?.maps?.ZonesInfo
              : kind === 'solitaire' ? d?.solitaire?.EventInfo?.zones_info
              : kind === 'fmag'      ? d?.fashionmagazine?.EventInfo?.zones_info
              : kind === 'dice'      ? d?.dice?.EventInfo?.zones_info
              :                        d?.slot?.EventInfo?.zones_info;
  if (!Array.isArray(zones) || zones.length === 0) throw new Error('no zones in the reply');

  return zones.map(z => {
    const owned = Number(z.total_rewards_count?.owned);
    const total = Number(z.total_rewards_count?.total);
    if (!Number.isFinite(owned) || !Number.isFinite(total)) throw new Error('a zone has no readable progress');
    return { owned, total, done: z.is_completed === true || (total > 0 && owned >= total) };
  });
}

// Shared by memory, calendar and blocks: time left | owned/total, ⭐ when finished, ❌ when unreadable.
function simpleProgressCell(label, b) {
  const m = String(b.progress).match(/^(\d+)\/(\d+)$/);
  if (!m) {
    console.log(`⚠️ ${label} event ${b.id}: progress not readable (got "${b.progress}")`);
    return `${b.time} | ❌`;
  }
  return Number(m[1]) >= Number(m[2]) && Number(m[2]) > 0
    ? `${b.time} | ⭐`
    : `${b.time} | ${b.progress}`;
}

// Shared by teleport, maps, slots, solitaire, FMag and dice: time left | zone-owned/total for zones with progress, ⭐ for finished zones.
// Zone/box number = position in the game's list. Zones with zero progress are left out.
// All done: one ⭐ per zone. No progress anywhere: "no progress yet". Read failed: ❌ + log warning.
async function zoneProgressCell(label, kind, b) {
  let zones;
  try {
    zones = await readZoneProgress(b.page, kind, b.id);
  } catch (err) {
    console.log(`⚠️ ${label} event ${b.id}: zones not readable (${err.message})`);
    return `${b.time} | ❌`;
  }
  if (zones.every(z => z.done)) return `${b.time} | ${'⭐'.repeat(zones.length)}`;
  const parts = [];
  zones.forEach((z, i) => {
    if (z.done) parts.push(`${i + 1}⭐`);
    else if (z.owned > 0) parts.push(`${i + 1}-${z.owned}/${z.total}`);
  });
  return parts.length ? `${b.time} | ${parts.join(' | ')}` : `${b.time} | no progress yet`;
}

// Custom cell formats per EVENT TYPE. A type that is not listed here uses the default: just the time left.
// Each entry is an async function that gets { time, progress, name, fb, id, page } and returns the cell text.
const EVENT_FORMATS = {
  memory:    async (b) => simpleProgressCell('Memory', b),
  calendar:  async (b) => simpleProgressCell('Calendar', b),
  blocks:    async (b) => simpleProgressCell('Blocks', b),
  teleport:  async (b) => zoneProgressCell('Teleport', 'teleport', b),
  map:       async (b) => zoneProgressCell('Maps', 'maps', b),               // the banner class is event-type-map
  slot:      async (b) => zoneProgressCell('Slots', 'slots', b),             // the banner class is event-type-slot
  solitaire: async (b) => zoneProgressCell('Solitaire', 'solitaire', b),     // the banner class is event-type-solitaire
  fashion_magazine: async (b) => zoneProgressCell('FMag', 'fmag', b),        // the banner class is event-type-fashion_magazine
  dice:      async (b) => zoneProgressCell('Dice', 'dice', b)                // the banner class is event-type-dice
};

// EVERY banner of the header (live and flashback, events and collections).
// Returned as an OBJECT (not a list) so the log line has no [ ] that GitHub would mask.
// Key: ev_L_577 = event, live, id 577 | co_F_434 = collection, flashback, id 434.
// cell: events = their type's format, or just the time left (default); collections = "time left | owned/total".
// A failed read is only logged: it does not count as an error step.
async function readBanners(page, html) {
  let raw = null;
  try {
    raw = await page.evaluate((html) => {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const container = doc.querySelector('#header-events-container');
      if (!container) return null;
      return [...container.querySelectorAll('.header-event-banner, .header-collection-banner')].map(el => {
        const typeClass = [...el.classList].find(c => c.startsWith('event-type-'));
        const secs = Number(el.querySelector('.item-timeleft')?.getAttribute('data-time-left'));
        const isCollection = el.classList.contains('header-collection-banner') ||
                             el.getAttribute('data-entity_type') === 'collection';
        return {
          kind: isCollection ? 'co' : 'ev',
          id: el.getAttribute('data-id'),
          fb: el.getAttribute('data-is_flashback') === '1',
          type: typeClass ? typeClass.replace('event-type-', '') : '',
          name: (el.querySelector('.item-title')?.textContent || '').replace(/\s+/g, ' ').trim(),
          progress: (el.querySelector('.all-rewards-button-label')?.textContent || '').replace(/\s+/g, ''),
          seconds: Number.isFinite(secs) ? secs : null
        };
      });
    }, html);
  } catch (err) {
    console.log(`⚠️ Banners: could not read them (${err.message}). None recorded.`);
    return {};
  }

  if (!raw) {
    console.log('⚠️ Banners: the header event list was not found on the page. None recorded.');
    return {};
  }

  const out = {};
  for (const b of raw) {
    if (!b.id) continue;
    const name = decodeEntities(b.name).replace(/\[/g, '(').replace(/\]/g, ')');   // GitHub masks [ ] in logs
    const time = formatTimeLeft(b.seconds);
    let cell;
    if (b.kind === 'co') {
      cell = `${time} | ${b.progress || '-'}`;                       // collections: time left | owned/total
    } else {
      const custom = EVENT_FORMATS[b.type];                          // events use their type's format if there is one
      cell = custom
        ? await custom({ time, progress: b.progress, name, fb: b.fb, id: b.id, page })
        : time;                                                      // default for every other event type = just the time left
    }
    out[`${b.kind}_${b.fb ? 'F' : 'L'}_${b.id}`] = {
      kind: b.kind, fb: b.fb ? 1 : 0, id: b.id, type: b.type, name, cell
    };
  }
  return out;
}

async function getVipShopInfo(page) {
  const res = await page.request.get(`${BASE}/vip_shop.php?tab=dollars`, {
    headers: {
      accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'accept-language': 'en-US,en;q=0.9',
      'upgrade-insecure-requests': '1',
      referer: `${BASE}/ranking/players.php`
    }
  });
  if (!res.ok()) throw new Error(`vip_shop.php returned HTTP ${res.status()}`);

  const html = await res.text();
  const j = extractLadyStats(html);
  if (!j) throw new Error('Could not find LadyHeader.setLadyStats({...}) in page (session expired?)');

  const season = j.fashion_season_data ?? {};
  const chests = season.season_chests_data ?? {};

  const flashback = await readFlashbacks(page, html);
  const banners = await readBanners(page, html);

  return {
    currencies: {
      dollars: num(j.dollars) ?? domById(html, 'player-dollars'),
      emeralds: num(j.emeralds) ?? domById(html, 'player-emeralds'),
      diamonds: num(j.credits) ?? domById(html, 'player-credits'),
      fashionPoints: num(j.fashion_points) ?? domFashionPoints(html),
      beautyPageantPasses: num(j.beauty_pageant_pass),
      level: num(j.level),
      totalExp: num(j.exp)
    },
    season: {
      achievementsWaiting: domAchievements(html),
      unclaimedChests: chests.seasons_total_unclaimed_count ?? null
    },
    identity: {
      ladyId: j.id ?? domLadyId(html),
      playerId: domPlayerId(html),
      name: j.name ?? null
    },
    flashback,
    banners
  };
}

async function getStats(page) {
  const res = await page.request.post(`${BASE}/ajax/main.php`, {
    headers: {
      accept: '*/*',
      'accept-language': 'en-US,en;q=0.9',
      'x-requested-with': 'XMLHttpRequest',
      referer: `${BASE}/vip_shop.php?tab=dollars`
    },
    form: { type: 'getStatistics' }
  });
  if (!res.ok()) throw new Error(`getStatistics returned HTTP ${res.status()}`);

  const json = await res.json();
  if (json?.status !== 1 || !json.statsHtml) {
    throw new Error(`getStatistics failed: status=${json?.status}`);
  }

  // Parse statsHtml inside the browser with DOMParser
  return await page.evaluate((statsHtml) => {
    const doc = new DOMParser().parseFromString(statsHtml, 'text/html');
    const n = (t) => {
      const v = Number(String(t ?? '').replace(/,/g, '').trim());
      return Number.isFinite(v) ? v : 0;
    };

    // internal key -> display name
    const names = {
      style: 'Elegance',
      creativity: 'Creativity',
      devotion: 'Confidence',
      beauty: 'Grace',
      generosity: 'Kindness',
      loyalty: 'Loyalty'
    };

    const stats = {};
    for (const [key, label] of Object.entries(names)) {
      const card = doc.querySelector(`.player-stat-${key}`);
      const bonus = (href) => {
        const li = [...(card?.querySelectorAll('.stat-bottom li') ?? [])].find(
          (el) => el.querySelector(`a[href="${href}"]`)
        );
        return n(li?.querySelector('.stat-vallue')?.textContent);
      };

      stats[label] = {
        total: n(doc.querySelector(`#stat_${key}_all`)?.textContent),
        fromFP: n(card?.querySelector('.income-fpoints')?.parentElement
          ?.querySelector('.stat-vallue')?.textContent),
        fromBoyfriend: bonus('/myboy.php'),
        fromClub: bonus('/guild.php'),
        fromBoosters: n(card?.querySelector(`.stat-${key}-booster-value-js.stat-vallue`)
          ?.textContent),
        nextCostFP: n(doc.querySelector(`#practice-fp-${key}`)?.dataset?.fp) || null
      };
    }

    return {
      fpAvailable: n(doc.querySelector('.total-fp-amount-js')?.textContent),
      stats
    };
  }, json.statsHtml);
}

// Club page: club name + trophies.
// The page has no trophy names, only an ID and an effect text per trophy,
// so the effect text (without the shared "-10% popularity" line) is used as the name.
async function getGuildInfo(page) {
  const res = await page.request.get(`${BASE}/guild.php`, {
    headers: {
      accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'accept-language': 'en-US,en;q=0.9',
      'upgrade-insecure-requests': '1',
      referer: `${BASE}/welcome.php`
    }
  });
  if (!res.ok()) throw new Error(`guild.php returned HTTP ${res.status()}`);

  const html = await res.text();

  // Not in a club: no club name on the page. Not an error.
  const nameMatch = html.match(/<h2 id="guildName">([^<]*)<\/h2>/);
  if (!nameMatch) {
    return { id: null, name: null, trophyCount: 0, trophies: '', trophyIds: '' };
  }

  const idMatch = html.match(/showInfoPopup\((\d+)\)/);

  const trophies = [];
  const ids = [];
  const re = /<li class="trophy trophy-(\d+)[^"]*"\s+title="([^"]*)"/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const effect = decodeEntities(m[2])
      .split(/<br\s*\/?>/i)[0]        // drop the shared "-10% popularity" line
      .replace(/[\[\]]/g, '')          // GitHub masks [ ] in logs
      .trim();
    ids.push(m[1]);
    trophies.push(effect);
  }

  return {
    id: idMatch ? idMatch[1] : null,
    name: decodeEntities(nameMatch[1]).replace(/[\[\]]/g, '').trim(),
    trophyCount: trophies.length,
    trophies: trophies.join(' | '),   // string, not array: [ ] would be masked in logs
    trophyIds: ids.join(',')
  };
}

// Contest info (Fashion Arena and Beauty Pageant): points are the wins.
// The request needs the user id that is inside the login token, so the token is
// found in the browser storage and decoded there.
const CONTEST_QUERY =
  'query GetContest($id: Int!) { ' +
  'arenaContestInfo: userContestInfo(contest_type: "ARENA", user_id: $id) { points position league } ' +
  'pageantContestInfo: userContestInfo(contest_type: "BEAUTY_PAGEANT", user_id: $id) { points position league } ' +
  '}';

async function getContestInfo(page) {
  if (!page.url().startsWith(BASE)) {
    await page.goto(`${BASE}/guild.php`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  }

  const out = await page.evaluate(async ({ query, url }) => {
    const decode = (jwt) => {
      try {
        let p = jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
        while (p.length % 4) p += '=';
        return JSON.parse(atob(p));
      } catch (e) { return null; }
    };

    let token = null, userId = null;
    for (const store of [window.localStorage, window.sessionStorage]) {
      for (let i = 0; i < store.length && !token; i++) {
        let v = store.getItem(store.key(i)) || '';
        v = v.replace(/^"|"$/g, '').replace(/^Bearer\s+/i, '');
        if (!v.startsWith('eyJ')) continue;
        const payload = decode(v);
        if (payload && payload.user_id && (!payload.exp || payload.exp * 1000 > Date.now())) {
          token = v; userId = payload.user_id;
        }
      }
    }
    if (!token) return { error: 'no login token with a user id was found in the browser storage' };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60000);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          accept: 'application/graphql-response+json,application/json;q=0.9',
          authorization: `Bearer ${token}`,
          'content-type': 'application/json'
        },
        credentials: 'include',
        signal: controller.signal,
        body: JSON.stringify({ operationName: 'GetContest', variables: { id: userId }, query })
      });
      const text = await res.text();
      try { return { json: JSON.parse(text), http: res.status }; }
      catch (e) { return { error: `non-JSON reply (HTTP ${res.status})` }; }
    } catch (e) {
      return { error: `request failed: ${e.message}` };
    } finally {
      clearTimeout(timer);
    }
  }, { query: CONTEST_QUERY, url: GRAPHQL_CONTEST_URL });

  if (out.error) throw new Error(out.error);

  const d = out.json?.data;
  // Only fail when the reply has errors or BOTH contests are missing.
  // A missing one (null, e.g. a new account with no pageant entry yet) is left blank.
  if (out.json?.errors || !d || (!d.arenaContestInfo && !d.pageantContestInfo)) {
    throw new Error(`contest reply had no data: ${JSON.stringify(out.json).slice(0, 200)}`);
  }

  const map = (c) => c
    ? { wins: c.points, rank: c.position, league: c.league }
    : { wins: '', rank: '', league: '' };   // blank instead of an error
  return { arena: map(d.arenaContestInfo), pageant: map(d.pageantContestInfo) };
}

// The doll in her CURRENT outfit: one finished picture, linked from duels.php
// (lady.<ladyId>.<hash>.webp). In the page source the slashes are written as \/ .
// Most servers use photos.static-ladypopular.com, Russia uses photos.ladypopular.com.
// A failed read is only logged: it does not count as an error step.
async function getDollUrl(page, ladyId) {
  const res = await page.request.get(`${BASE}/duels.php`, {
    headers: {
      accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'accept-language': 'en-US,en;q=0.9',
      'upgrade-insecure-requests': '1',
      referer: `${BASE}/welcome.php`
    }
  });
  if (!res.ok()) throw new Error(`duels.php returned HTTP ${res.status()}`);

  const html = await res.text();
  const re = /https:\\?\/\\?\/photos\.(?:static-)?ladypopular\.com\\?\/ldp3\\?\/photos\\?\/[A-Za-z0-9_-]+\\?\/lady\.(\d+)\.[A-Za-z0-9]+\.webp/g;

  let first = null;
  let m;
  while ((m = re.exec(html)) !== null) {
    const url = m[0].replace(/\\/g, '');
    if (ladyId && m[1] === String(ladyId)) return url;   // the one for this account
    if (!first) first = url;
  }
  return first;
}

module.exports = async function runAccountInfo(page) {
  console.log('📊 Collecting account info...');

  // use this account's server (set by mspc.js after login), .com if not set
  BASE = process.env.LP_BASE || DEFAULT_BASE;

  const payload = { collectedAt: new Date().toISOString() };
  const errors = [];

  // Step 1: VIP shop page (also reads the flashback banners and ALL banners)
  try {
    Object.assign(payload, await getVipShopInfo(page));
  } catch (err) {
    errors.push(`Step 1: ${err.message}`);
    console.log(`❌ Step 1 (VIP shop) failed: ${err.message}`);
  }

  // Step 2: stats popup
  try {
    payload.popularity = await getStats(page);
  } catch (err) {
    errors.push(`Step 2: ${err.message}`);
    console.log(`❌ Step 2 (stats) failed: ${err.message}`);
  }

  // Step 3: club page
  try {
    payload.guild = await getGuildInfo(page);
  } catch (err) {
    errors.push(`Step 3: ${err.message}`);
    console.log(`❌ Step 3 (club) failed: ${err.message}`);
  }

  // Step 4: contest info (wins, rank, league)
  try {
    payload.contest = await getContestInfo(page);
  } catch (err) {
    errors.push(`Step 4: ${err.message}`);
    console.log(`❌ Step 4 (contest) failed: ${err.message}`);
  }

  // Doll picture (NOT counted as an error step)
  try {
    const url = await getDollUrl(page, payload.identity?.ladyId);
    payload.dollUrl = url || '';
    if (!url) console.log('⚠️ Doll: no doll picture link was found on duels.php.');
  } catch (err) {
    payload.dollUrl = '';
    console.log(`⚠️ Doll: could not read it (${err.message}). The cell stays empty.`);
  }

  // ---------- Human-readable log ----------
  const { currencies: c, season: s, identity: id, popularity: p, guild: g, flashback: f, contest: k, banners: bn } = payload;

  console.log(DIVIDER);
  console.log('📋 ACCOUNT INFO');
  console.log(DIVIDER);

  if (id) {
    console.log(`🪪 Name: ${id.name} | Lady ID: ${id.ladyId} | Player ID: ${id.playerId}`);
  }
  if (c) {
    console.log(
      `💰 Dollars: ${c.dollars} | 💎 Diamonds: ${c.diamonds} | 🟢 Emeralds: ${c.emeralds}`
    );
    console.log(
      `⭐ Level: ${c.level} | Exp: ${c.totalExp} | 👗 FP: ${c.fashionPoints} | 👑 BP passes: ${c.beautyPageantPasses}`
    );
  }
  if (s) {
    console.log(`🏆 Achievements waiting: ${s.achievementsWaiting}`);
    console.log(`🎁 Unclaimed season chests: ${s.unclaimedChests}`);
  }
  if (p) {
    console.log(`📈 Stats (FP to spend: ${p.fpAvailable})`);
    for (const [label, v] of Object.entries(p.stats)) {
      console.log(
        `   ${label.padEnd(11)} ${String(v.total).padStart(4)}` +
        `  (FP ${v.fromFP}, BF ${v.fromBoyfriend}, Club ${v.fromClub}, Boost ${v.fromBoosters})`
      );
    }
  }
  if (g) {
    console.log(`🏰 Club: ${g.name ?? '(no club)'} (ID ${g.id ?? '-'}) | Trophies: ${g.trophyCount}`);
    if (g.trophies) console.log(`🏅 ${g.trophies}`);
  }
  if (f) {
    console.log(
      `🕰️ Flashback event: ${f.event.name} (${f.event.timeLeft}) | collection: ${f.collection.name} (${f.collection.timeLeft})`
    );
  }
  // one line per banner, in the same format the sheet cell has
  if (bn) {
    const keys = Object.keys(bn);
    console.log(`🗂️ Banners in the header: ${keys.length}`);
    for (const key of keys) {
      const b = bn[key];
      console.log(`   ${b.fb ? 'FB  ' : 'Live'} ${b.kind === 'co' ? 'collection' : 'event     '} ${b.id}${b.type ? ` (${b.type})` : ''}: ${b.cell}`);
    }
  }
  if (k) {
    console.log(
      `⚔️ Arena: ${k.arena.league || '-'}, rank ${k.arena.rank || '-'}, wins ${k.arena.wins === '' ? '-' : k.arena.wins} | ` +
      `👑 Pageant: ${k.pageant.league || '-'}, rank ${k.pageant.rank || '-'}, wins ${k.pageant.wins === '' ? '-' : k.pageant.wins}`
    );
  }
  console.log(`🧍 Doll: ${payload.dollUrl || 'none'}`);

  // ---------- Machine-readable line (for the Google Sheet parser) ----------
  // errorCount is a plain number and banners is an object, so the line has no [ ] for GitHub to mask as ***
  payload.errorCount = errors.length;
  console.log(`LP_INFO_JSON ${JSON.stringify(payload)}`);
  console.log(DIVIDER);

  // Let the main script know this step failed if all parts broke
  if (errors.length === 4) {
    throw new Error(errors.join(' | '));
  }
};
