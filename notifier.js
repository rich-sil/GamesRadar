const fs = require('fs');
const path = require('path');
const dns = require('dns');
const net = require('net');

// Evita AggregateError [ETIMEDOUT] por IPv6 / Happy Eyeballs en GitHub Actions (Node 20+)
dns.setDefaultResultOrder('ipv4first');
if (typeof net.setDefaultAutoSelectFamily === 'function') {
  net.setDefaultAutoSelectFamily(false);
}

const TELEGRAM_TOKEN = process.env.TELEGRAM_TOKEN;
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID;
const HISTORY_FILE = path.join(__dirname, 'historyGames.json');

const MAX_HISTORY_SIZE = 2000;
const TELEGRAM_LIMIT = 4000;
const TIMEZONE = process.env.BOT_TIMEZONE || 'Europe/Madrid';
const SILENT_WHEN_NO_GAMES = true;

// En GamerPower, los DLCs y skins suelen llegar con type "DLC" o "Loot"
const ALLOWED_TYPES = ['game', 'dlc', 'loot'];

// Opcional: palabras clave en minúsculas para ignorar skins/DLCs que no te interesen
const IGNORED_KEYWORDS = []; // ej: ['world of tanks', 'roblox']

const PC_STORES = [
  { key: 'epic', label: '🟣 EPIC GAMES STORE', patterns: ['epic'] },
  { key: 'steam', label: '🔵 STEAM', patterns: ['steam'] },
  { key: 'gog', label: '🟠 GOG', patterns: ['gog'] },
  { key: 'itch', label: '🔴 ITCH.IO', patterns: ['itch'] },
  { key: 'ubisoft', label: '🔷 UBISOFT CONNECT', patterns: ['ubisoft', 'uplay'] },
  { key: 'ea', label: '🔶 EA APP', patterns: ['ea app', 'origin'] },
  { key: 'battlenet', label: '❄️ BATTLE.NET', patterns: ['battle.net', 'battlenet'] },
  { key: 'xbox', label: '🟢 MICROSOFT / XBOX PC', patterns: ['microsoft', 'xbox'] },
  { key: 'prime', label: '👑 PRIME GAMING', patterns: ['prime', 'amazon'] },
];

async function fetchWithRetry(url, options = {}, retries = 2) {
  const { timeoutMs = 15000, ...fetchOpts } = options;

  for (let attempt = 1; attempt <= retries + 1; attempt++) {
    try {
      return await fetch(url, {
        ...fetchOpts,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      const host = new URL(url).hostname;
      const details =
        err.cause?.errors?.map(e => e.code || e.message).join(', ') ||
        err.cause?.code ||
        err.message;
      console.warn(`[Intento ${attempt}/${retries + 1}] Error conectando con ${host}: ${details}`);
      if (attempt > retries) throw err;
      await new Promise(r => setTimeout(r, 1500 * attempt));
    }
  }
}

function loadHistory() {
  if (!fs.existsSync(HISTORY_FILE)) return new Set();
  try {
    const raw = fs.readFileSync(HISTORY_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return new Set(Array.isArray(parsed) ? parsed : []);
  } catch (err) {
    console.warn('historyGames.json ilegible, iniciando historial limpio:', err.message);
    return new Set();
  }
}

function saveHistory(seenSet) {
  const list = Array.from(seenSet).slice(-MAX_HISTORY_SIZE);
  const tmpFile = `${HISTORY_FILE}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(list, null, 2) + '\n');
  fs.renameSync(tmpFile, HISTORY_FILE);
}

function detectStoreAndExtras(platformsRaw) {
  const parts = String(platformsRaw || '')
    .split(',')
    .map(p => p.trim())
    .filter(p => p && p.toLowerCase() !== 'pc');

  const lower = String(platformsRaw || '').toLowerCase();
  const matchedStore = PC_STORES.find(s => s.patterns.some(pat => lower.includes(pat)));

  if (!matchedStore) {
    return {
      storeKey: 'other',
      extraPlatforms: parts.length > 0 ? parts.join(', ') : 'DRM-Free / PC',
    };
  }

  const extras = parts.filter(
    p => !matchedStore.patterns.some(pat => p.toLowerCase().includes(pat))
  );

  return {
    storeKey: matchedStore.key,
    extraPlatforms: extras.join(', '),
  };
}

function formatItemLine(item, isFullGame, extraPlatforms) {
  const icon = isFullGame ? '🎮' : '🎁';
  const titleSafe = escapeHtml(item.title);
  const urlSafe = escapeHtml(item.open_giveaway_url);

  const meta = [];
  if (!isFullGame) meta.push('DLC/Skin');
  if (extraPlatforms) meta.push(`También en: ${escapeHtml(extraPlatforms)}`);
  if (item.worth && item.worth !== 'N/A') {
    meta.push(`Valor: ${escapeHtml(item.worth)}`);
  }
  if (item.end_date && item.end_date !== 'N/A') {
    meta.push(`Expira: ${escapeHtml(item.end_date.split(' ')[0])}`);
  }

  const metaText = meta.length > 0 ? ` <i>(${meta.join(' | ')})</i>` : '';
  return `• ${icon} <a href="${urlSafe}">${titleSafe}</a>${metaText}`;
}

function buildChunks(blocks) {
  const chunks = [];
  let current = { text: '', ids: [] };

  const flushCurrent = () => {
    if (current.text.trim()) {
      chunks.push({ text: current.text.trim(), ids: current.ids });
    }
    current = { text: '', ids: [] };
  };

  for (const block of blocks) {
    if (block.items.length === 0) {
      const candidate = current.text ? `${current.text}\n\n${block.header}` : block.header;
      if (candidate.length > TELEGRAM_LIMIT) {
        flushCurrent();
        current = { text: block.header, ids: [] };
      } else {
        current.text = candidate;
      }
      continue;
    }

    const lines = block.items.map(i => i.text);
    const ids = block.items.map(i => i.id);
    const fullSection = `${block.header}\n${lines.join('\n')}`;

    if (fullSection.length <= TELEGRAM_LIMIT) {
      const candidate = current.text ? `${current.text}\n\n${fullSection}` : fullSection;
      if (candidate.length <= TELEGRAM_LIMIT) {
        current.text = candidate;
        current.ids.push(...ids);
        continue;
      }
      if (current.ids.length > 0) {
        flushCurrent();
        current = { text: fullSection, ids: [...ids] };
        continue;
      }
    }

    let partHeader = block.header;
    if (current.text && current.ids.length === 0) {
      partHeader = `${current.text}\n\n${block.header}`;
      current = { text: '', ids: [] };
    } else if (current.text) {
      flushCurrent();
    }

    let partText = partHeader;
    let partIds = [];

    for (const item of block.items) {
      const candidate = `${partText}\n${item.text}`;
      if (candidate.length > TELEGRAM_LIMIT && partIds.length > 0) {
        chunks.push({ text: partText.trim(), ids: partIds });
        partText = `${block.header} <i>(cont.)</i>\n${item.text}`;
        partIds = [item.id];
      } else {
        partText = candidate;
        partIds.push(item.id);
      }
    }

    current = { text: partText, ids: partIds };
  }

  flushCurrent();
  return chunks;
}

async function sendTelegramChunk(text, disableNotification) {
  const endpoint = `https://api.telegram.org/bot${TELEGRAM_TOKEN}/sendMessage`;

  for (let attempt = 1; attempt <= 2; attempt++) {
    const res = await fetchWithRetry(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: TELEGRAM_CHAT_ID,
        text,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        disable_notification: disableNotification,
      }),
    });

    if (res.ok) return;

    if (res.status === 429 && attempt === 1) {
      const body = await res.json().catch(() => ({}));
      const waitSec = Math.min(body?.parameters?.retry_after || 5, 30);
      console.warn(`Rate limit de Telegram (429). Reintentando en ${waitSec}s...`);
      await new Promise(r => setTimeout(r, waitSec * 1000));
      continue;
    }

    throw new Error(`Error enviando a Telegram (${res.status}): ${await res.text()}`);
  }
}

function writeStepSummary(markdown) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (summaryPath) {
    fs.appendFileSync(summaryPath, markdown + '\n');
  }
}

async function checkGiveaways() {
  if (!TELEGRAM_TOKEN || !TELEGRAM_CHAT_ID) {
    throw new Error('Faltan TELEGRAM_TOKEN o TELEGRAM_CHAT_ID en los Secrets.');
  }

  const seenIds = loadHistory();

  const response = await fetchWithRetry('https://www.gamerpower.com/api/giveaways?platform=pc');
  if (!response.ok) throw new Error(`Error API GamerPower: ${response.status}`);
  const giveaways = await response.json();

  if (!Array.isArray(giveaways)) {
    throw new Error('Respuesta inesperada de GamerPower API.');
  }

  const buckets = {};
  for (const s of [...PC_STORES, { key: 'other' }]) {
    buckets[s.key] = { games: [], addons: [] };
  }

  let newGamesCount = 0;
  let newAddonsCount = 0;
  let ignoredChanged = false;

  for (const item of giveaways) {
    if (!item?.id || seenIds.has(item.id)) continue;
    if (item.status && item.status.toLowerCase() !== 'active') continue;

    const itemType = (item.type || '').toLowerCase();
    if (!ALLOWED_TYPES.some(t => itemType.includes(t))) continue;

    const titleLower = (item.title || '').toLowerCase();
    if (IGNORED_KEYWORDS.some(kw => titleLower.includes(kw))) {
      seenIds.add(item.id);
      ignoredChanged = true;
      continue;
    }

    const isFullGame = itemType.includes('game');
    const { storeKey, extraPlatforms } = detectStoreAndExtras(item.platforms);
    const lineObj = {
      id: item.id,
      text: formatItemLine(item, isFullGame, extraPlatforms),
    };

    if (isFullGame) {
      buckets[storeKey].games.push(lineObj);
      newGamesCount++;
    } else {
      buckets[storeKey].addons.push(lineObj);
      newAddonsCount++;
    }
  }

  if (ignoredChanged) {
    saveHistory(seenIds);
  }

  const totalNew = newGamesCount + newAddonsCount;
  if (totalNew === 0) {
    console.log('Sin novedades.');
    writeStepSummary('### Radar de Juegos Gratis\nSin novedades en esta ejecución.');
    return;
  }

  const fechaHoy = escapeHtml(
    new Date().toLocaleDateString('es-ES', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: TIMEZONE,
    })
  );

  const blocks = [
    {
      header: `🎯 <b>RADAR DE JUEGOS Y ADD-ONS GRATIS (PC)</b>\n📅 <i>${fechaHoy}</i> — 🎮 ${newGamesCount} juegos | 🎁 ${newAddonsCount} DLCs/Skins`,
      items: [],
    },
  ];

  const allStores = [...PC_STORES, { key: 'other', label: '⚪ OTRAS TIENDAS / DRM-FREE' }];
  for (const store of allStores) {
    const { games, addons } = buckets[store.key];
    if (games.length === 0 && addons.length === 0) continue;
    blocks.push({
      header: `<b>${store.label}</b>`,
      items: [...games, ...addons],
    });
  }

  const chunks = buildChunks(blocks);
  const silent = SILENT_WHEN_NO_GAMES && newGamesCount === 0;

  for (let i = 0; i < chunks.length; i++) {
    await sendTelegramChunk(chunks[i].text, silent);
    for (const id of chunks[i].ids) seenIds.add(id);
    saveHistory(seenIds);

    if (i < chunks.length - 1) {
      await new Promise(r => setTimeout(r, 400));
    }
  }

  console.log(`Enviadas ${totalNew} novedades (${newGamesCount} juegos, ${newAddonsCount} DLCs/skins).`);
  writeStepSummary(
    `### Radar de Juegos Gratis\n- **Juegos:** ${newGamesCount}\n- **DLCs / Skins:** ${newAddonsCount}\n- **Mensajes enviados:** ${chunks.length}`
  );
}

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

checkGiveaways().catch(err => {
  console.error(err);
  process.exit(1);
});
