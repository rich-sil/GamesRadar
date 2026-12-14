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
const TELEGRAM_VISIBLE_LIMIT = 4000;
const TIMEZONE = process.env.BOT_TIMEZONE || 'Europe/Madrid';
const SILENT_WHEN_NO_GAMES = true;

// Solo juegos completos y DLCs (dejamos fuera "loot", "beta" y "early access")
const ALLOWED_TYPES = ['game', 'dlc'];

// true = solo DLCs con precio comercial listado (filtra la mayoría de promos/skins F2P con worth "N/A")
// Cámbialo a false si quieres incluir también DLCs sin precio en GamerPower
const ONLY_DLCS_WITH_WORTH = true;

// Patrones para descartar skins, cosméticos y monedas virtuales cuando el ítem es un DLC
const SKIN_REGEX =
  /\b(skins?|outfits?|cosmetics?|costumes?|camos?|emotes?|avatars?|sprays?|charms?|gliders?|pickaxes?|mounts?|currency|coins?|gems?|tokens?|xp boost|starter pack|twitch drops?|discord quest|in-game (?:items?|loot|pack|bundle|rewards?))\b/i;

// Opcional: títulos completos o franquicias a ignorar siempre (en minúsculas)
const IGNORED_KEYWORDS = []; // ej: ['world of tanks', 'roblox']

const PC_STORES = [
  { key: 'epic', short: 'Epic', label: '🟣 EPIC GAMES STORE', patterns: ['epic'] },
  { key: 'steam', short: 'Steam', label: '🔵 STEAM', patterns: ['steam'] },
  { key: 'gog', short: 'GOG', label: '🟠 GOG', patterns: ['gog'] },
  { key: 'itch', short: 'itch.io', label: '🔴 ITCH.IO', patterns: ['itch'] },
  { key: 'ubisoft', short: 'Ubisoft', label: '🔷 UBISOFT CONNECT', patterns: ['ubisoft', 'uplay'] },
  { key: 'ea', short: 'EA App', label: '🔶 EA APP', patterns: ['ea app', 'origin'] },
  { key: 'battlenet', short: 'Battle.net', label: '❄️ BATTLE.NET', patterns: ['battle.net', 'battlenet'] },
  { key: 'xbox', short: 'Xbox PC', label: '🟢 MICROSOFT / XBOX PC', patterns: ['microsoft', 'xbox'] },
  { key: 'prime', short: 'Prime', label: '👑 PRIME GAMING', patterns: ['prime', 'amazon'] },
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

function isSkinOrCosmeticDlc(item) {
  if (ONLY_DLCS_WITH_WORTH && (!item.worth || item.worth === 'N/A')) {
    return true;
  }
  const title = String(item.title || '');
  return SKIN_REGEX.test(title);
}

function detectStore(platformsRaw) {
  const parts = String(platformsRaw || '')
    .split(',')
    .map(p => p.trim())
    .filter(p => p && p.toLowerCase() !== 'pc');

  const lower = String(platformsRaw || '').toLowerCase();
  const matchedStore = PC_STORES.find(s => s.patterns.some(pat => lower.includes(pat)));

  if (!matchedStore) {
    return {
      storeKey: 'other',
      shortLabel: parts.length > 0 ? parts.join(', ') : 'DRM-Free',
      extraPlatforms: parts.length > 0 ? parts.join(', ') : 'DRM-Free',
    };
  }

  const extras = parts.filter(
    p => !matchedStore.patterns.some(pat => p.toLowerCase().includes(pat))
  );

  return {
    storeKey: matchedStore.key,
    shortLabel: extras.length > 0 ? `${matchedStore.short}, ${extras.join(', ')}` : matchedStore.short,
    extraPlatforms: extras.join(', '),
  };
}

function formatGameLine(item, storeKey, extraPlatforms) {
  const titleSafe = escapeHtml(item.title);
  const urlSafe = escapeHtml(item.open_giveaway_url);

  const meta = [];
  if (storeKey === 'other' && extraPlatforms) {
    meta.push(escapeHtml(extraPlatforms));
  } else if (extraPlatforms) {
    meta.push(`También en: ${escapeHtml(extraPlatforms)}`);
  }
  if (item.worth && item.worth !== 'N/A') {
    meta.push(`Valor: ${escapeHtml(item.worth)}`);
  }
  if (item.end_date && item.end_date !== 'N/A') {
    meta.push(`Expira: ${escapeHtml(item.end_date.split(' ')[0])}`);
  }

  const metaText = meta.length > 0 ? ` <i>(${meta.join(' | ')})</i>` : '';
  return `• 🎮 <a href="${urlSafe}">${titleSafe}</a>${metaText}`;
}

function formatDlcLine(item, shortLabel) {
  const titleSafe = escapeHtml(item.title);
  const urlSafe = escapeHtml(item.open_giveaway_url);

  const meta = [escapeHtml(shortLabel)];
  if (item.worth && item.worth !== 'N/A') {
    meta.push(escapeHtml(item.worth));
  }
  if (item.end_date && item.end_date !== 'N/A') {
    meta.push(`Exp: ${escapeHtml(item.end_date.split(' ')[0])}`);
  }

  return `• <a href="${urlSafe}">${titleSafe}</a> <i>(${meta.join(' · ')})</i>`;
}

// Telegram cuenta el límite de 4096 caracteres sobre el texto visible (sin etiquetas HTML)
function visibleLength(html) {
  return html
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;|&lt;|&gt;|&quot;/g, 'x')
    .length;
}

function buildChunks(blocks) {
  const chunks = [];
  let currentText = '';
  let currentIds = [];

  const flush = () => {
    if (currentText.trim()) {
      chunks.push({ text: currentText.trim(), ids: currentIds });
    }
    currentText = '';
    currentIds = [];
  };

  for (const block of blocks) {
    if (block.items.length === 0) {
      const candidate = currentText ? `${currentText}\n\n${block.header}` : block.header;
      if (visibleLength(candidate) > TELEGRAM_VISIBLE_LIMIT && currentIds.length > 0) {
        flush();
        currentText = block.header;
      } else {
        currentText = candidate;
      }
      continue;
    }

    let headerAdded = false;

    for (const item of block.items) {
      const prefix = !headerAdded
        ? currentText
          ? `${currentText}\n\n${block.header}\n`
          : `${block.header}\n`
        : `${currentText}\n`;

      const candidate = `${prefix}${item.text}`;

      if (visibleLength(candidate) <= TELEGRAM_VISIBLE_LIMIT) {
        currentText = candidate;
        currentIds.push(item.id);
        headerAdded = true;
      } else if (currentIds.length > 0) {
        flush();
        const nextHeader = headerAdded ? `${block.header} <i>(cont.)</i>` : block.header;
        currentText = `${nextHeader}\n${item.text}`;
        currentIds = [item.id];
        headerAdded = true;
      } else {
        currentText = candidate;
        currentIds.push(item.id);
        headerAdded = true;
      }
    }
  }

  flush();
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

  const gameGroups = {};
  for (const s of [...PC_STORES, { key: 'other' }]) {
    gameGroups[s.key] = [];
  }
  const dlcItems = [];

  let newGamesCount = 0;
  let newDlcsCount = 0;

  for (const item of giveaways) {
    if (!item?.id || seenIds.has(item.id)) continue;
    if (item.status && item.status.toLowerCase() !== 'active') continue;

    const itemType = (item.type || '').toLowerCase();
    if (!ALLOWED_TYPES.some(t => itemType.includes(t))) continue;

    const titleLower = (item.title || '').toLowerCase();
    if (IGNORED_KEYWORDS.some(kw => titleLower.includes(kw))) continue;

    const isFullGame = itemType.includes('game');
    if (!isFullGame && isSkinOrCosmeticDlc(item)) continue;

    const { storeKey, shortLabel, extraPlatforms } = detectStore(item.platforms);

    if (isFullGame) {
      gameGroups[storeKey].push({
        id: item.id,
        text: formatGameLine(item, storeKey, extraPlatforms),
      });
      newGamesCount++;
    } else {
      dlcItems.push({
        id: item.id,
        text: formatDlcLine(item, shortLabel),
      });
      newDlcsCount++;
    }
  }

  const totalNew = newGamesCount + newDlcsCount;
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
      header: `🎯 <b>RADAR DE JUEGOS Y DLCs GRATIS (PC)</b>\n📅 <i>${fechaHoy}</i> — 🎮 ${newGamesCount} juegos | 🧩 ${newDlcsCount} DLCs`,
      items: [],
    },
  ];

  // 1. Arriba: juegos completos agrupados por tienda
  const allStores = [...PC_STORES, { key: 'other', label: '⚪ OTRAS TIENDAS (DRM-Free / PC)' }];
  for (const store of allStores) {
    if (gameGroups[store.key].length === 0) continue;
    blocks.push({
      header: `<b>${store.label}</b>`,
      items: gameGroups[store.key],
    });
  }

  // 2. Abajo: bloque compacto con los DLCs y expansiones
  if (dlcItems.length > 0) {
    blocks.push({
      header: '<b>🧩 DLCs Y EXPANSIONES</b>',
      items: dlcItems,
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

  console.log(`Enviadas ${totalNew} novedades (${newGamesCount} juegos, ${newDlcsCount} DLCs) en ${chunks.length} mensaje(s).`);
  writeStepSummary(
    `### Radar de Juegos Gratis\n- **Juegos:** ${newGamesCount}\n- **DLCs:** ${newDlcsCount}\n- **Mensajes enviados:** ${chunks.length}`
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
