const fs = require('fs');
const path = require('path');

const TELEGRAM_TOKEN = process.env.TELEGRAM_TOKEN;
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID;
const HISTORY_FILE = path.join(__dirname, 'historial_juegos.json');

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

  let newItemsCount = 0;

  for (const item of giveaways) {
    if (seenIds.includes(item.id)) continue;

    const itemType = item.type.toLowerCase();
    if (!ALLOWED_TYPES.some(t => itemType.includes(t))) continue;

    const tipoEtiqueta = itemType.includes('game') ? '🎮 JUEGO GRATIS' : '🎁 ADD-ON / DLC';
    const message = [
      `*${tipoEtiqueta}*`,
      `*Título:* ${escapeMarkdown(item.title)}`,
      `*Plataformas:* ${escapeMarkdown(item.platforms)}`,
      `*Valor original:* ${escapeMarkdown(item.worth)}`,
      `*Expira:* ${escapeMarkdown(item.end_date || 'Sin fecha límite')}`
    ].join('\n');

    await sendTelegramAlert(message, item.open_giveaway_url);

    seenIds.push(item.id);
    newItemsCount++;
  }

  if (newItemsCount > 0) {
    fs.writeFileSync(HISTORY_FILE, JSON.stringify(seenIds, null, 2));
    console.log(`Se enviaron ${newItemsCount} notificaciones nuevas.`);
  } else {
    console.log('Sin novedades.');
  }
}

async function sendTelegramAlert(text, url) {
  const endpoint = `https://api.telegram.org/bot${TELEGRAM_TOKEN}/sendMessage`;
  const payload = {
    chat_id: TELEGRAM_CHAT_ID,
    text: text,
    parse_mode: 'MarkdownV2',
    reply_markup: {
      inline_keyboard: [[{ text: '🔗 Abrir en tienda para reclamar', url: url }]]
    }
  };

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });

  if (!res.ok) {
    console.error('Error enviando a Telegram:', await res.text());
  }
}

function escapeMarkdown(text) {
  return String(text).replace(/[_*[\]()~`>#+\-=|{}.!]/g, '\\$&');
}

checkGiveaways().catch(err => {
  console.error(err);
  process.exit(1);
});
