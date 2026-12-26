// ================================================================
// 🧰 ONE TASK: run chosen steps once, then switch off again
// ================================================================
//
// STEPS (pick what to run):
//   1 = new profile picture (save outfit "delulu", take photo,
//       set as profile picture, delete all saved outfits except F1)
//   2 = unlock salon item type 7, number 18 (31 emeralds)
//   3 = unlock salon items 2/17 and 2/31, NO CHECKS (one costs 12 diamonds)
//   4 = upload avatar.jpg.jfif (next to mspc.js) as the avatar   // NEW
//
// ''      = off
// '1'     = only step 1
// '1-3'   = steps 1, 2, 3
// '1,3-5' = steps 1, 3, 4, 5
//
// The MAIN account is always skipped, for every step.
// ================================================================

const fs = require('fs');       // NEW
const path = require('path');   // NEW

module.exports = async function runOneTask(page) {

  const STEPS = '4';            // <-- change this

  const BASE = process.env.LP_BASE || 'https://v3.g.ladypopular.com';
  const MAIN_LADY_ID = process.env.MAIN_LADY_ID || '8884227';
  const MAIN_BASE = 'https://v3.g.ladypopular.com';             // main is on International
  const TEMP_OUTFIT = 'delulu';
  const KEEP_OUTFIT = 'F1';
  const AVATAR_FILE = 'avatar.jpg.jfif';   // NEW


  // ==============================================================
  // 📨 REQUEST HELPERS (one at a time, 60 s timeout, no retries)
  // ==============================================================

  async function send(url, body, headers) {
    return await page.evaluate(async ({ url, body, headers }) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 60000);
      try {
        const res = await fetch(url, { method: 'POST', headers, body, credentials: 'same-origin', signal: ctrl.signal });
        const text = await res.text();
        try { return JSON.parse(text); } catch (e) { return { status: null, http: res.status, text: text.slice(0, 200) }; }
      } finally {
        clearTimeout(timer);
      }
    }, { url, body, headers });
  }

  const form = (path, params) => send(BASE + path, params.toString(), {
    'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
    'X-Requested-With': 'XMLHttpRequest'
  });

  // GitHub hides square brackets in logs
  const clean = obj => String(JSON.stringify(obj)).replace(/\[/g, '(').replace(/\]/g, ')').slice(0, 300);

  async function graphql(operationName, query, variables) {
    const token = await page.evaluate(() => {
      for (const key of ['token', 'authToken', 'auth_token', 'jwt', 'access_token', 'accessToken']) {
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

    const headers = { 'Content-Type': 'application/json' };
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const res = await send(BASE + '/api/graphql/index.php', JSON.stringify({
      operationName, query, variables,
      extensions: { clientLibrary: { name: '@apollo/client', version: '4.0.5' } }
    }), headers);

    if (!res || res.errors || !res.data) throw new Error(`${operationName} failed: ${clean(res)}`);
    return res.data;
  }


  // ==============================================================
  // 👗 READ WHAT SHE IS WEARING
  // ==============================================================

  async function readLook() {
    const res = await form('/ajax/wardrobe.php', new URLSearchParams(
      'wardrobetype=lady&category_id%5B%5D=9&archive=0&pet=0&updatePartials%5B%5D=8'
    ));

    const html = res && res.partials && res.partials.partial8;
    if (!html) throw new Error(`Could not read the worn items: ${clean(res)}`);

    // cut out the worn list and the makeup object that follows it
    const cut = (from, open, close) => {
      const start = html.indexOf(open, from);
      if (start < 0) return null;
      let depth = 0, quote = null;
      for (let i = start; i < html.length; i++) {
        const ch = html[i];
        if (quote) {
          if (ch === '\\') i++;
          else if (ch === quote) quote = null;
        } else if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === open) {
          depth++;
        } else if (ch === close) {
          depth--;
          if (depth === 0) return { value: JSON.parse(html.slice(start, i + 1)), end: i + 1 };
        }
      }
      return null;
    };

    const call = html.indexOf('initModelImages(');
    if (call < 0) throw new Error('Could not find the worn items in the reply.');

    const worn = cut(call, '[', ']');
    const makeup = worn && cut(worn.end, '{', '}');
    if (!worn || !makeup) throw new Error('Could not read the worn items or makeup.');

    const items = worn.value
      .map(w => ({ row: w.additional.id, layer: Number(w.additional.offset) }))
      .sort((a, b) => b.layer - a.layer);

    const appearance = Object.values(makeup.value).map(m => m.data).filter(d => d && d.num !== undefined);

    if (!items.length || !appearance.length) throw new Error('Worn items or makeup came back empty. Nothing saved.');

    return { items, appearance };
  }


  // ==============================================================
  // 📋 SAVED OUTFITS
  // ==============================================================

  async function listOutfits() {
    const all = [];
    let offset = 0;

    for (let i = 0; i < 20; i++) {
      const res = await form('/ajax/wardrobe/lady.php', new URLSearchParams({ action: 'loadOutfits', offset: String(offset) }));
      if (!res || res.status !== 1 || !Array.isArray(res.outfits)) throw new Error(`Could not read the saved outfits: ${clean(res)}`);
      all.push(...res.outfits);
      if (!res.has_more) return all;
      offset = res.offset;
    }

    throw new Error('Too many outfit pages.');
  }


  // ==============================================================
  // 1️⃣ STEP 1: NEW PROFILE PICTURE
  // ==============================================================

  async function profilePicture() {

    // ---- M1: save what she is wearing
    const look = await readLook();

    const body = new URLSearchParams({ action: 'saveChanges', selectedPet: '' });

    look.items.forEach((it, i) => {
      body.append(`items[${i}][id]`, it.row);
      body.append(`items[${i}][offset]`, it.layer);
    });

    look.appearance.forEach((a, i) => {
      body.append(`appearance[${i}][type]`, a.type);
      body.append(`appearance[${i}][num]`, a.num);
      body.append(`appearance[${i}][color]`, a.color);
      if (a.size !== undefined && a.size !== null) body.append(`appearance[${i}][size]`, a.size);
    });

    body.append('saveOutfit', 'true');
    body.append('outfitName', TEMP_OUTFIT);

    const saved = await form('/ajax/wardrobe/lady.php', body);
    if (!saved || saved.status !== 1 || !saved.outfit_id) throw new Error(`Saving the outfit failed: ${clean(saved)}`);

    const outfitId = Number(saved.outfit_id);
    console.log(`✅ M1: saved "${TEMP_OUTFIT}" (${look.items.length} pieces, id ${outfitId})`);

    // ---- M2: take the photo
    const doll = (type, id, flipped, scale, x_pos, y_pos, z_index) =>
      ({ type, id, rotation: 0, flipped, scale, x_pos, y_pos, z_index });

    const photoData = await graphql(
      'PhotoboothTakePhoto',
      'mutation PhotoboothTakePhoto($items: [PhotoInputObjectType!]!, $name: String, $albumId: Int) { photobooth { TakeAPhoto(items: $items, name: $name, albumId: $albumId) { status message photo_id url } } }',
      {
        items: [
          doll('my_lady', 0,        0, 2, -775, -812, 0),
          doll('outfit',  outfitId, 1, 2,  171, -809, 1),
          doll('outfit',  outfitId, 0, 1,   35,   29, 2),
          doll('outfit',  outfitId, 0, 1, -383,   32, 3)
        ],
        albumId: null,
        name: ''
      }
    );

    const photo = photoData.photobooth && photoData.photobooth.TakeAPhoto;
    if (!photo || photo.status !== 1 || !photo.photo_id) throw new Error(`Taking the photo failed: ${clean(photo)}`);
    console.log(`✅ M2: photo taken (id ${photo.photo_id})`);

    // ---- M3: set as profile picture
    const setData = await graphql(
      'ProfileSetAppearance',
      'mutation ProfileSetAppearance($photoId: Int) { profile { setappearance(photoId: $photoId) { status message profile_photo_info { photo_url } } } }',
      { photoId: Number(photo.photo_id) }
    );

    const set = setData.profile && setData.profile.setappearance;
    const shown = set && set.profile_photo_info && set.profile_photo_info.photo_url;
    if (!set || set.status !== 1 || shown !== photo.url) throw new Error(`Setting the profile picture failed: ${clean(set)}`);
    console.log(`✅ M3: profile picture set: ${photo.url}`);

    // ---- M4: delete every saved outfit except F1
    const outfits = await listOutfits();

    if (!outfits.some(o => o.name === KEEP_OUTFIT)) {
      console.log(`⚠️ M4: no outfit named ${KEEP_OUTFIT} here. Nothing deleted.`);
      return;
    }

    for (const o of outfits.filter(o => o.name !== KEEP_OUTFIT)) {
      const res = await form('/ajax/wardrobe/lady.php', new URLSearchParams({ action: 'removeOutfit', outfitId: String(o.id) }));
      if (!res || res.status !== 1) throw new Error(`Deleting "${o.name}" failed: ${clean(res)}`);
      console.log(`🗑️ M4: deleted "${o.name}"`);
    }

    const left = await listOutfits();
    console.log(`✅ M4: outfits left: ${left.map(o => o.name).join(', ')}`);
  }


  // ==============================================================
  // 2️⃣ STEP 2: UNLOCK SALON ITEM 7/18 (unchanged: with its checks)
  // ==============================================================

  async function unlockSalonItem() {

    const ITEM_TYPE = 7;
    const ITEM_NUM = 18;
    const PRICE_EMERALDS = 31;

    const balance = async () => {
      const d = await graphql('getLadyGlobalData', 'query getLadyGlobalData { main { LadyStatsInfo { emeralds credits } } }', {});
      const s = d.main && d.main.LadyStatsInfo;
      const emeralds = Number(s && s.emeralds);
      const credits = Number(s && s.credits);
      if (!Number.isFinite(emeralds) || !Number.isFinite(credits)) throw new Error('Could not read emeralds / diamonds. Nothing bought.');
      return { emeralds, credits };
    };

    // ---- find the item first, so it is never bought twice
    let item = null;

    for (let p = 1; p <= 30 && !item; p++) {
      const res = await form('/ajax/beauty_salon_lady.php', new URLSearchParams(
        `type=getItemsByFilter&page=${p}&category_id%5B%5D=${ITEM_TYPE}&archive=0&default_category=0`
      ));
      if (!res || !Array.isArray(res.items)) throw new Error(`Could not read the salon list: ${clean(res)}`);
      item = res.items.find(i => Number(i.type) === ITEM_TYPE && Number(i.num) === ITEM_NUM) || null;
      if (!res.hasMore) break;
    }

    if (!item) throw new Error(`Item ${ITEM_TYPE}/${ITEM_NUM} is not in the salon list. Nothing bought.`);

    if ([true, 1, '1'].includes(item.unlocked)) {
      console.log('ℹ️ Already unlocked. Nothing bought.');
      return;
    }

    if (![false, 0, '0'].includes(item.unlocked)) {
      throw new Error(`Cannot tell if it is unlocked (value ${clean(item.unlocked)}). Nothing bought.`);
    }

    const before = await balance();

    if (before.emeralds < PRICE_EMERALDS) {
      console.log(`⚠️ Only ${before.emeralds} emeralds, needs ${PRICE_EMERALDS}. Nothing bought.`);
      return;
    }

    const bought = await form('/ajax/beauty_salon_lady.php', new URLSearchParams({
      type: 'unlockItem', itemType: String(ITEM_TYPE), itemNum: String(ITEM_NUM)
    }));
    if (!bought || bought.status !== 1) throw new Error(`Unlock failed: ${clean(bought)}`);

    const after = await balance();
    if (after.credits < before.credits) throw new Error(`DIAMONDS WENT DOWN (${before.credits} -> ${after.credits}).`);

    console.log(`✅ Unlocked. Emeralds ${before.emeralds} -> ${after.emeralds}, diamonds ${after.credits} (no change)`);
  }


  // ==============================================================
  // 3️⃣ STEP 3: SALON ITEMS 2/17 AND 2/31, NO CHECKS
  // ==============================================================
  // Just two unlock requests, one after the other. No balance check,
  // no diamond guard, no "already unlocked" check. Every reply is logged.
  // A refused item does not stop the next one.

  async function step3() {
    const wanted = [
      { type: 2, num: 17 },
      { type: 2, num: 31 }
    ];

    for (const w of wanted) {
      const res = await form('/ajax/beauty_salon_lady.php', new URLSearchParams({
        type: 'unlockItem', itemType: String(w.type), itemNum: String(w.num)
      }));
      const ls = res && res.lady_stats;
      if (res && res.status === 1) {
        console.log(`✅ Item ${w.type}/${w.num} unlocked. Emeralds ${ls ? ls.emeralds : '?'} | diamonds ${ls ? ls.credits : '?'}`);
      } else {
        console.log(`⚠️ Item ${w.type}/${w.num}: not unlocked. Reply: ${clean(res)}`);
      }
    }
  }


  // ==============================================================
  // 4️⃣ STEP 4: UPLOAD THE AVATAR                               // NEW
  // ==============================================================
  // The crop values come from your own capture of this same picture.

  async function uploadAvatar() {   // NEW
    const file = path.join(__dirname, AVATAR_FILE);
    if (!fs.existsSync(file)) throw new Error(`${AVATAR_FILE} is not next to mspc.js. Nothing uploaded.`);

    const image = fs.readFileSync(file).toString('base64');

    const res = await page.evaluate(async ({ url, image }) => {
      const bytes = Uint8Array.from(atob(image), c => c.charCodeAt(0));
      const data = new FormData();
      data.append('newAvatar', new Blob([bytes], { type: 'image/jpeg' }), 'avatar.jfif');
      data.append('type', 'saveAvatar');
      data.append('avatarModificationsDisabled', 'false');
      data.append('ratio', '0.19021739130434784');
      data.append('leftOffset', '0');
      data.append('topOffset', '10');
      data.append('previewAvatarWidth', '140');

      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 60000);
      try {
        const reply = await fetch(url, {
          method: 'POST',
          headers: { 'X-Requested-With': 'XMLHttpRequest' },
          body: data,
          credentials: 'same-origin',
          signal: ctrl.signal
        });
        const text = await reply.text();
        try { return JSON.parse(text); } catch (e) { return { status: null, http: reply.status, text: text.slice(0, 200) }; }
      } finally {
        clearTimeout(timer);
      }
    }, { url: BASE + '/ajax/settings.php', image });

    if (!res || res.status !== 1 || !res.avatar) throw new Error(`Avatar upload failed: ${clean(res)}`);
    console.log(`✅ Avatar set: ${res.avatar}`);
  }


  // ==============================================================
  // 🚀 MAIN
  // ==============================================================

  const TASKS = {
    1: { name: 'New profile picture', run: profilePicture },
    2: { name: 'Unlock salon item 7/18', run: unlockSalonItem },
    3: { name: 'Unlock salon items 2/17 and 2/31 (no checks)', run: step3 },
    4: { name: 'Upload the avatar', run: uploadAvatar }   // NEW
  };

  if (!STEPS.trim()) {
    console.log('🧰 One task is off. Nothing to do.');
    return;
  }

  const chosen = [];

  for (const part of STEPS.split(',')) {
    const m = part.trim().match(/^(\d+)(?:-(\d+))?$/);
    if (!m) throw new Error(`STEPS is written wrong: "${part}". Nothing run.`);
    for (let n = Number(m[1]); n <= Number(m[2] || m[1]); n++) {
      if (!TASKS[n]) throw new Error(`There is no step ${n}. Nothing run.`);
      if (!chosen.includes(n)) chosen.push(n);
    }
  }

  await page.goto(BASE + '/wardrobe.php', { waitUntil: 'domcontentloaded', timeout: 60000 });

  // never run on the main account. If the Lady ID cannot be read, nothing runs.
  const ladyId = ((await page.content()).match(/var\s+LADY_ID\s*=\s*['"]?(\d+)/) || [])[1];
  if (!ladyId) throw new Error('Could not read the Lady ID. Nothing run.');
  if (ladyId === MAIN_LADY_ID && BASE === MAIN_BASE) {
    console.log('🧰 Main account. One task skipped.');
    return;
  }

  for (const n of chosen) {
    console.log(`🧰 Step ${n}: ${TASKS[n].name}`);
    await TASKS[n].run();     // a failed step stops the steps after it
  }
};
