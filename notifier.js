const fs = require('fs');
const path = require('path');

const TELEGRAM_TOKEN = process.env.TELEGRAM_TOKEN;
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID;
const HISTORY_FILE = path.join(__dirname, 'historyGames.json');

const ALLOWED_TYPES = ['game', 'loot'];

async function checkGiveaways() {
  if (!TELEGRAM_TOKEN || !TELEGRAM_CHAT_ID) {
    throw new Error('Faltan TELEGRAM_TOKEN o TELEGRAM_CHAT_ID en los Secrets.');
  }

  let seenIds = [];
  if (fs.existsSync(HISTORY_FILE)) {
    seenIds = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8'));
  }

  const response = await fetch('https://www.gamerpower.com/api/giveaways?platform=pc');
  if (!response.ok) throw new Error(`Error API GamerPower: ${response.status}`);
  const giveaways = await response.json();

  const groups = {
    epic: [],
    steam: [],
    gog: [],
    other: []
  };

  let newItemsCount = 0;

  for (const item of giveaways) {
    if (seenIds.includes(item.id)) continue;

    const itemType = item.type.toLowerCase();
    if (!ALLOWED_TYPES.some(t => itemType.includes(t))) continue;

    const platformsLower = item.platforms.toLowerCase();
    const isLoot = !itemType.includes('game');
    const titleSafe = escapeHtml(item.title);
    const urlSafe = escapeHtml(item.open_giveaway_url);
    const dlcTag = isLoot ? ' <code>[DLC]</code>' : '';

    // Metadatos limpios (Precio y fecha corta)
    const meta = [];
    if (item.worth && item.worth !== 'N/A') {
      meta.push(escapeHtml(item.worth));
    }
    if (item.end_date && item.end_date !== 'N/A') {
      const shortDate = formatShortDate(item.end_date);
      if (shortDate) meta.push(`hasta ${escapeHtml(shortDate)}`);
    }
    const metaText = meta.length > 0 ? ` (${meta.join(' · ')})` : '';

    // Clasificar por plataforma
    if (platformsLower.includes('epic')) {
      groups.epic.push(`• <a href="${urlSafe}">${titleSafe}</a>${dlcTag}${metaText}`);
    } else if (platformsLower.includes('steam')) {
      groups.steam.push(`• <a href="${urlSafe}">${titleSafe}</a>${dlcTag}${metaText}`);
    } else if (platformsLower.includes('gog')) {
      groups.gog.push(`• <a href="${urlSafe}">${titleSafe}</a>${dlcTag}${metaText}`);
    } else {
      const cleanPlat = escapeHtml(item.platforms.replace(/PC,?\s*/i, '') || 'DRM-Free');
      const otherMeta = [cleanPlat, ...meta].join(' · ');
      groups.other.push(`• <a href="${urlSafe}">${titleSafe}</a>${dlcTag} (${otherMeta})`);
    }

    seenIds.push(item.id);
    newItemsCount++;
  }

  if (newItemsCount === 0) {
    console.log('Sin novedades.');
    return;
  }

  // Encabezado minimalista solo con fecha (ej: "13 dic 2026")
  const fechaHoy = escapeHtml(
    new Date().toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' })
  );

  const sections = [`<b>${fechaHoy}</b>`];

  if (groups.epic.length > 0) {
    sections.push(`<b>Epic Games</b>\n${groups.epic.join('\n')}`);
  }
  if (groups.steam.length > 0) {
    sections.push(`<b>Steam</b>\n${groups.steam.join('\n')}`);
  }
  if (groups.gog.length > 0) {
    sections.push(`<b>GOG</b>\n${groups.gog.join('\n')}`);
  }
  if (groups.other.length > 0) {
    sections.push(`<b>Otras</b>\n${groups.other.join('\n')}`);
  }

  await sendConsolidatedTelegram(sections);

  fs.writeFileSync(HISTORY_FILE, JSON.stringify(seenIds, null, 2));
  console.log(`Se enviaron ${newItemsCount} novedades en formato minimalista.`);
}

function formatShortDate(dateStr) {
  const parsed = new Date(dateStr);
  if (isNaN(parsed.getTime())) return dateStr.split(' ')[0];
  return parsed.toLocaleDateString('es-ES', { day: 'numeric', month: 'short' });
}

async function sendConsolidatedTelegram(sections) {
  const endpoint = `https://api.telegram.org/bot${TELEGRAM_TOKEN}/sendMessage`;
  const chunks = [];
  let currentChunk = '';

  for (const section of sections) {
    if ((currentChunk + '\n\n' + section).length > 4000) {
      chunks.push(currentChunk);
      currentChunk = section;
    } else {
      currentChunk = currentChunk ? `${currentChunk}\n\n${section}` : section;
    }
  }
  if (currentChunk) chunks.push(currentChunk);

  for (const text of chunks) {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: TELEGRAM_CHAT_ID,
        text: text,
        parse_mode: 'HTML',
        disable_web_page_preview: true
      })
    });

    if (!res.ok) {
      throw new Error(`Error enviando a Telegram: ${await res.text()}`);
    }
  }
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

checkGiveaways().catch(err => {
  console.error(err);
  process.exit(1);
});
