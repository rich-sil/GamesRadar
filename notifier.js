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
    const icon = itemType.includes('game') ? '🎮' : '🎁';
    const titleSafe = escapeHtml(item.title);
    const urlSafe = escapeHtml(item.open_giveaway_url);

    // Detalles adicionales (Valor o Expiración)
    const meta = [];
    if (item.worth && item.worth !== 'N/A') {
      meta.push(`Valor: ${escapeHtml(item.worth)}`);
    }
    if (item.end_date && item.end_date !== 'N/A') {
      const shortDate = item.end_date.split(' ')[0];
      meta.push(`Expira: ${escapeHtml(shortDate)}`);
    }
    const metaText = meta.length > 0 ? ` <i>(${meta.join(' | ')})</i>` : '';

    // Clasificar por tienda
    if (platformsLower.includes('epic')) {
      groups.epic.push(`• ${icon} <a href="${urlSafe}">${titleSafe}</a>${metaText}`);
    } else if (platformsLower.includes('steam')) {
      groups.steam.push(`• ${icon} <a href="${urlSafe}">${titleSafe}</a>${metaText}`);
    } else if (platformsLower.includes('gog')) {
      groups.gog.push(`• ${icon} <a href="${urlSafe}">${titleSafe}</a>${metaText}`);
    } else {
      const cleanPlat = escapeHtml(item.platforms.replace(/PC,?\s*/i, '') || 'DRM-Free');
      groups.other.push(`• ${icon} <a href="${urlSafe}">${titleSafe}</a> <i>(${cleanPlat})</i>${metaText}`);
    }

    seenIds.push(item.id);
    newItemsCount++;
  }

  if (newItemsCount === 0) {
    console.log('Sin novedades.');
    return;
  }

  const fechaHoy = escapeHtml(
    new Date().toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' })
  );

  const sections = [
    `🎯 <b>RADAR DE JUEGOS Y ADD-ONS GRATIS</b>\n📅 <i>${fechaHoy}</i>`
  ];

  if (groups.epic.length > 0) {
    sections.push(`<b>🟣 EPIC GAMES STORE</b>\n${groups.epic.join('\n')}`);
  }
  if (groups.steam.length > 0) {
    sections.push(`<b>🔵 STEAM</b>\n${groups.steam.join('\n')}`);
  }
  if (groups.gog.length > 0) {
    sections.push(`<b>🟠 GOG</b>\n${groups.gog.join('\n')}`);
  }
  if (groups.other.length > 0) {
    sections.push(`<b>⚪ OTRAS PLATAFORMAS (DRM-Free / PC)</b>\n${groups.other.join('\n')}`);
  }

  await sendConsolidatedTelegram(sections);

  fs.writeFileSync(HISTORY_FILE, JSON.stringify(seenIds, null, 2));
  console.log(`Se consolidaron ${newItemsCount} novedades en Telegram.`);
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
