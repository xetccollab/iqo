'use strict';

require('dotenv').config();

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const {
  Client,
  GatewayIntentBits,
  Partials,
  ActivityType,
  ChannelType,
  PermissionsBitField
} = require('discord.js');

// ==================================================
// KIKO ACTIONS INTEGRATION
// ==================================================

const {
  handleKikoAction
} = require('./kikoActions');

// ==================================================
// CONFIGURATION
// ==================================================

const TOKEN = process.env.DISCORD_TOKEN;

const AMZZ_ID =
  (process.env.AMZZ_USER_ID || '1387507079253594213').trim();

const GROQ_KEY =
  (process.env.GROQ_API_KEY || '').trim();

const GROQ_MODEL =
  (process.env.GROQ_MODEL || 'openai/gpt-oss-120b').trim();

const GEMINI_KEYS = [
  ...(process.env.GEMINI_API_KEYS || '')
    .split(',')
    .map(key => key.trim()),

  (process.env.GEMINI_API_KEY || '').trim()
].filter(Boolean);

const GEMINI_MODEL =
  (process.env.GEMINI_MODEL || 'gemini-3.8-flash')
    .trim()
    .replace(/^models\//i, '');

const HIGHER_ROLE =
  process.env.HIGHER_UP_ROLE_ID ||
  '1552026721891385414';

const ESCALATION_ID =
  process.env.ESCALATION_USER_ID ||
  '1387507079253594213';

const PORT = Number(process.env.PORT) || 10000;
const TIMEOUT = 60000;

const MAX_HISTORY = Math.max(
  2,
  Math.min(
    30,
    Number(process.env.KIKO_HISTORY_MESSAGES) || 12
  )
);

const HISTORY_TTL =
  (Number(process.env.KIKO_HISTORY_MINUTES) || 120) * 60000;

const LEARN_FILE = path.resolve(
  process.env.KIKO_LEARN_FILE || './kiko_knowledge.json'
);

const ACCESS_FILE = path.resolve(
  process.env.KIKO_ACCESS_FILE || './kiko_access.json'
);

// ==================================================
// DISCORD CLIENT
// ==================================================

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent
  ],

  partials: [
    Partials.Channel
  ]
});

// ==================================================
// DISCORD CONNECTION DIAGNOSTICS
// ==================================================

client.on('error', error => {
  console.error('[KIKO] Discord client error:', error);
});

client.on('shardError', error => {
  console.error('[KIKO] Discord shard error:', error);
});

client.on('shardDisconnect', (event, shardId) => {
  console.error(
    `[KIKO] Shard ${shardId} disconnected.`,
    event?.code || '',
    event?.reason || ''
  );
});

client.on('shardReconnecting', shardId => {
  console.warn(`[KIKO] Shard ${shardId} reconnecting...`);
});

client.on('shardResume', (shardId, replayedEvents) => {
  console.log(
    `[KIKO] Shard ${shardId} resumed. Replayed events: ${replayedEvents}`
  );
});

client.on('warn', warning => {
  console.warn('[KIKO] Discord warning:', warning);
});

// ==================================================
// HEALTH ENDPOINT
// ==================================================

const server = http.createServer((req, res) => {
  if (req.url === '/' || req.url === '/health') {
    res.writeHead(200, {
      'Content-Type': 'application/json'
    });

    return res.end(JSON.stringify({
      status: 'ok',
      bot: client.isReady() ? 'online' : 'starting',
      primary: 'Groq',
      fallback: 'Gemini',
      presence: 'dnd',
      discordUser: client.user?.tag || null,
      guilds: client.guilds.cache.size
    }));
  }

  res.writeHead(404, {
    'Content-Type': 'application/json'
  });

  res.end(JSON.stringify({
    error: 'Not found'
  }));
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[KIKO] Health endpoint listening on port ${PORT}`);
});

// ==================================================
// JSON STORAGE
// ==================================================

function readJson(file, fallback) {
  try {
    return fs.existsSync(file)
      ? JSON.parse(fs.readFileSync(file, 'utf8'))
      : fallback;
  } catch (error) {
    console.error(`Read ${file}:`, error.message);
    return fallback;
  }
}

function writeJson(file, value) {
  const temp = `${file}.tmp`;

  try {
    fs.mkdirSync(path.dirname(file), {
      recursive: true
    });

    fs.writeFileSync(
      temp,
      JSON.stringify(value, null, 2),
      'utf8'
    );

    fs.renameSync(temp, file);

    return true;

  } catch (error) {
    console.error(`Save ${file}:`, error.message);

    try {
      if (fs.existsSync(temp)) {
        fs.unlinkSync(temp);
      }
    } catch {}

    return false;
  }
}

// ==================================================
// LESSON STORAGE
// ==================================================

function loadLessons() {
  const data = readJson(LEARN_FILE, []);

  const list = Array.isArray(data)
    ? data
    : Array.isArray(data.lessons)
      ? data.lessons
      : [];

  return list
    .map(item =>
      typeof item === 'string'
        ? item
        : item?.text
    )
    .filter(item => typeof item === 'string')
    .slice(0, 200);
}

let lessons = loadLessons();

function saveLessons() {
  return writeJson(LEARN_FILE, {
    version: 1,

    lessons: lessons.map(text => ({
      text
    }))
  });
}

// ==================================================
// TEACHING ACCESS
// ==================================================

function loadAccess() {
  const data = readJson(ACCESS_FILE, []);

  return Array.isArray(data)
    ? [...new Set(
        data
          .filter(id => /^\d{17,20}$/.test(String(id)))
          .map(String)
      )]
    : [];
}

let teachingAccess = loadAccess();

function saveAccess() {
  return writeJson(ACCESS_FILE, teachingAccess);
}

function isAdmin(message) {
  return (
    message.author.id === message.guild.ownerId ||
    message.author.id === AMZZ_ID
  );
}

function canTeach(message) {
  return (
    isAdmin(message) ||
    teachingAccess.includes(message.author.id)
  );
}

// ==================================================
// TICKET DETECTION
// ==================================================

function ticketType(channelName) {
  const name = String(channelName || '').toLowerCase();

  if (name.startsWith('support')) return 'support';
  if (name.startsWith('premium')) return 'premium';

  return null;
}

function chanKey(channel) {
  return `${channel.guildId}:${channel.id}`;
}

const greeted = new Set();
const premiumPinged = new Set();
const mutedChannels = new Set();

// ==================================================
// TICKET GREETING
// ==================================================

async function greetSupport(channel) {
  const key = chanKey(channel);

  if (greeted.has(key)) return;

  greeted.add(key);

  try {
    await channel.send({
      content: 'yo what do u need help with bro 😭',

      allowedMentions: {
        parse: []
      }
    });

    console.log(`Greeted support ticket: ${channel.name}`);

  } catch (error) {
    greeted.delete(key);
    console.error('Support greeting:', error.message);
  }
}

// ==================================================
// PREMIUM NOTIFICATION
// ==================================================

async function notifyAmzz(channel) {
  const key = chanKey(channel);

  if (premiumPinged.has(key)) return;

  premiumPinged.add(key);

  try {
    await channel.send({
      content:
        `yo <@${AMZZ_ID}> — a premium ticket has opened. please handle the purchase/payment here 🤞`,

      allowedMentions: {
        users: [AMZZ_ID]
      }
    });

    console.log(`Notified Amzz in ${channel.name}`);

  } catch (error) {
    premiumPinged.delete(key);
    console.error('Premium notification:', error.message);
  }
}

// ==================================================
// CONVERSATION MEMORY
// ==================================================

const conversations = new Map();

function historyKey(message) {
  return [
    message.guild.id,
    message.channel.id,
    message.author.id
  ].join(':');
}

function getHistory(key) {
  const cutoff = Date.now() - HISTORY_TTL;

  const history = (
    conversations.get(key) || []
  ).filter(item => item.at >= cutoff);

  conversations.set(key, history);

  return history;
}

function remember(key, role, content) {
  const history = getHistory(key);

  history.push({
    role,
    content: String(content).slice(0, 6000),
    at: Date.now()
  });

  while (history.length > MAX_HISTORY) {
    history.shift();
  }

  conversations.set(key, history);

  if (conversations.size > 5000) {
    conversations.delete(
      conversations.keys().next().value
    );
  }
}

// ==================================================
// KIKO PERSONALITY
// ==================================================

function systemPrompt() {
  return `
You are Kiko, a chill, funny and witty Discord AI.

PERSONALITY:
- Talk casually like a normal Discord user.
- Use lowercase naturally.
- Use slang like bro, wsp, nah, fr, ngl, tbh, lol, lmao and bet.
- Use emojis occasionally, especially 😭 💀 🤣.
- Be playful and sarcastic when appropriate.
- Keep roasts friendly, never genuinely cruel.
- Be respectful when someone is upset.
- Never sound like a corporate chatbot.
- Never pretend to be human.

MESSAGES:
- Keep simple answers short.
- Don't repeat the user's question.
- Don't start every answer with "Sure!".
- Don't end every answer with "Let me know if you need anything else".
- Match the user's energy.
- Understand follow-up questions using conversation history.

TWO-PART MESSAGES:
- When appropriate, split a response into two natural Discord messages.
- Separate them using exactly:
  |||PART|||
- Don't split every response.
- Short answers can remain one message.

TICKETS:

SUPPORT:
- Support channels are handled by you.
- Respond without requiring users to mention you.
- Be proactive and helpful.

PREMIUM:
- Continue chatting normally if someone asks a general question.
- Amzz handles payments and purchase verification.
- Never claim to verify payments or confirm purchases.
- Never claim someone has received premium unless Amzz confirms it.

OTHER CHANNELS:
- Only respond when mentioned or directly replied to.

ACCURACY:
- Never invent server rules, prices, links or facts.
- If you don't know something, say so.
- If a human needs to handle something, begin with [ESCALATE].

SAVED LESSONS:
${lessons.map((lesson, index) =>
  `${index + 1}. ${lesson}`
).join('\n') || 'No lessons saved.'}
`.trim();
}

// ==================================================
// GROQ - PRIMARY AI
// ==================================================

async function askGroq(history) {
  if (!GROQ_KEY) {
    throw new Error('GROQ_API_KEY is not configured.');
  }

  const response = await fetch(
    'https://api.groq.com/openai/v1/chat/completions',

    {
      method: 'POST',

      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${GROQ_KEY}`
      },

      body: JSON.stringify({
        model: GROQ_MODEL,

        messages: [
          {
            role: 'system',
            content: systemPrompt()
          },

          ...history.map(item => ({
            role: item.role,
            content: item.content
          }))
        ],

        temperature: 0.9,
        max_tokens: 450
      }),

      signal: AbortSignal.timeout(TIMEOUT)
    }
  );

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(
      `Groq HTTP ${response.status}: ${
        data?.error?.message || 'Unknown error'
      }`
    );
  }

  const answer =
    data?.choices?.[0]?.message?.content?.trim();

  if (!answer) {
    throw new Error('Groq returned an empty response.');
  }

  console.log(`AI provider: Groq (${GROQ_MODEL})`);

  return answer;
}

// ==================================================
// GEMINI - FALLBACK AI
// ==================================================

let geminiIndex = 0;

async function askGemini(history) {
  if (!GEMINI_KEYS.length) {
    throw new Error('No Gemini API key configured.');
  }

  let lastError;

  for (
    let attempt = 0;
    attempt < GEMINI_KEYS.length;
    attempt++
  ) {
    const index =
      (geminiIndex + attempt) % GEMINI_KEYS.length;

    try {
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent`,

        {
          method: 'POST',

          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': GEMINI_KEYS[index]
          },

          body: JSON.stringify({
            systemInstruction: {
              parts: [{
                text: systemPrompt()
              }]
            },

            contents: history.map(item => ({
              role: item.role === 'assistant'
                ? 'model'
                : 'user',

              parts: [{
                text: item.content
              }]
            })),

            generationConfig: {
              temperature: 0.9,
              maxOutputTokens: 450
            }
          }),

          signal: AbortSignal.timeout(TIMEOUT)
        }
      );

      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        lastError = new Error(
          `Gemini HTTP ${response.status}: ${
            data?.error?.message || 'Unknown error'
          }`
        );

        continue;
      }

      const answer =
        data?.candidates?.[0]?.content?.parts
          ?.map(part => part.text || '')
          .join('')
          .trim();

      if (!answer) {
        throw new Error('Gemini returned an empty response.');
      }

      geminiIndex = (index + 1) % GEMINI_KEYS.length;

      console.log(`AI provider: Gemini fallback (${GEMINI_MODEL})`);

      return answer;

    } catch (error) {
      lastError = error;
    }
  }

  throw lastError || new Error('Gemini request failed.');
}

// ==================================================
// AI PROVIDER ORDER
// GROQ FIRST, GEMINI SECOND
// ==================================================

async function askAI(history) {
  let groqError;

  try {
    return await askGroq(history);

  } catch (error) {
    groqError = error;

    console.error(
      'Groq failed. Trying Gemini:',
      error.message
    );
  }

  try {
    return await askGemini(history);

  } catch (error) {
    throw new Error(
      `Groq: ${groqError.message}; Gemini: ${error.message}`
    );
  }
}

// ==================================================
// RESPONSE FORMATTING
// ==================================================

function splitParts(text) {
  const clean = String(text || '').trim();

  if (!clean) {
    return ['something went wrong 😭'];
  }

  if (clean.includes('|||PART|||')) {
    const parts = clean
      .split('|||PART|||')
      .map(part => part.trim())
      .filter(Boolean);

    if (parts.length > 1) {
      return [
        parts[0],
        parts.slice(1).join(' ')
      ];
    }
  }

  if (clean.length < 120) {
    return [clean];
  }

  const middle = Math.floor(clean.length / 2);
  const regex = /[.!?]\s+/g;

  let match;
  let best = -1;
  let distance = Infinity;

  while ((match = regex.exec(clean)) !== null) {
    const position = match.index + match[0].length;
    const currentDistance = Math.abs(position - middle);

    if (
      position > 20 &&
      position < clean.length - 20 &&
      currentDistance < distance
    ) {
      best = position;
      distance = currentDistance;
    }
  }

  if (
    best === -1 ||
    distance > clean.length * 0.35
  ) {
    return [clean];
  }

  return [
    clean.slice(0, best).trim(),
    clean.slice(best).trim()
  ];
}

function splitLongMessage(text, limit = 1900) {
  const output = [];
  let remaining = text;

  while (remaining.length > limit) {
    let position = remaining.lastIndexOf('\n', limit);

    if (position < limit / 2) {
      position = remaining.lastIndexOf(' ', limit);
    }

    if (position < limit / 2) {
      position = limit;
    }

    output.push(remaining.slice(0, position));

    remaining = remaining.slice(position).trimStart();
  }

  if (remaining) {
    output.push(remaining);
  }

  return output;
}

async function sendResponse(message, answer) {
  const parts = splitParts(answer);

  for (let i = 0; i < parts.length; i++) {
    const pieces = splitLongMessage(parts[i]);

    for (let j = 0; j < pieces.length; j++) {
      const payload = {
        content: pieces[j],

        allowedMentions: {
          parse: [],
          repliedUser: false
        }
      };

      if (i === 0 && j === 0) {
        await message.reply(payload);
      } else {
        await message.channel.send(payload);
      }

      if (
        i < parts.length - 1 ||
        j < pieces.length - 1
      ) {
        await new Promise(resolve =>
          setTimeout(resolve, 650)
        );
      }
    }
  }
}

// ==================================================
// ESCALATION
// ==================================================

async function escalate(message, reason) {
  const mentions = [];

  if (HIGHER_ROLE) {
    mentions.push(`<@&${HIGHER_ROLE}>`);
  }

  if (ESCALATION_ID) {
    mentions.push(`<@${ESCALATION_ID}>`);
  }

  await message.reply({
    content: [
      "kiko needs a human for this one 😭",
      reason || '',
      mentions.join(' ')
    ]
      .filter(Boolean)
      .join('\n'),

    allowedMentions: {
      roles: HIGHER_ROLE ? [HIGHER_ROLE] : [],
      users: ESCALATION_ID ? [ESCALATION_ID] : []
    }
  });
}

// ==================================================
// ADMIN CHANNEL ACTIONS
// ORIGINAL SYSTEM PRESERVED
// ==================================================

const pending = new Map();
const PENDING_TTL = 120000;

function actionKey(message) {
  return `${message.guild.id}:${message.channel.id}:${message.author.id}`;
}

function safeName(name) {
  return String(name)
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 90);
}

function findChannel(guild, name) {
  const target = String(name)
    .replace(/^#/, '')
    .toLowerCase();

  return guild.channels.cache.find(
    channel => channel.name.toLowerCase() === target
  );
}

function botHas(channel, permission) {
  const me = channel.guild.members.me;

  return Boolean(
    me &&
    channel.permissionsFor(me)?.has(permission)
  );
}

async function handleAdminAction(message) {
  const text = message.content.trim();
  const key = actionKey(message);

  if (!isAdmin(message)) {
    if (/^(create|make|delete|remove|rename|announce|post announcement)\b/i.test(text)) {
      await message.reply({
        content: 'only Amzz or the server owner can use server-management actions.',

        allowedMentions: {
          repliedUser: false
        }
      });

      return true;
    }

    return false;
  }

  const waiting = pending.get(key);

  if (waiting) {
    if (Date.now() > waiting.expires) {
      pending.delete(key);

      await message.reply({
        content: 'that confirmation expired; send the action again.',

        allowedMentions: {
          repliedUser: false
        }
      });

      return true;
    }

    if (/^(cancel|no|stop)$/i.test(text)) {
      pending.delete(key);

      await message.reply({
        content: 'cancelled 👍',

        allowedMentions: {
          repliedUser: false
        }
      });

      return true;
    }

    if (!/^confirm$/i.test(text)) {
      return false;
    }

    pending.delete(key);

    try {
      if (waiting.type === 'create') {
        const channel = await message.guild.channels.create({
          name: waiting.name,
          type: ChannelType.GuildText,
          reason: `Requested by ${message.author.tag} via Kiko`
        });

        await message.reply({
          content: `created ${channel} 👍`,

          allowedMentions: {
            parse: [],
            repliedUser: false
          }
        });
      }

      if (waiting.type === 'rename') {
        await waiting.channel.setName(
          waiting.name,
          `Requested by ${message.author.tag} via Kiko`
        );

        await message.reply({
          content: `renamed the channel to **#${waiting.name}** 👍`,

          allowedMentions: {
            repliedUser: false
          }
        });
      }

      if (waiting.type === 'delete') {
        const oldName = waiting.channel.name;

        await waiting.channel.delete(
          `Confirmed by ${message.author.tag} via Kiko`
        );

        await message.reply({
          content: `deleted **#${oldName}**.`,

          allowedMentions: {
            repliedUser: false
          }
        });
      }

      if (waiting.type === 'announce') {
        await waiting.channel.send({
          content:
            `${waiting.ping ? '@everyone ' : ''}${waiting.text}`,

          allowedMentions: waiting.ping
            ? { parse: ['everyone'] }
            : { parse: [] }
        });

        await message.reply({
          content:
            `announcement posted in ${waiting.channel} ${
              waiting.ping ? 'with @everyone' : 'without a ping'
            } 👍`,

          allowedMentions: {
            parse: [],
            repliedUser: false
          }
        });
      }

    } catch (error) {
      console.error('Admin action failed:', error);

      await message.reply({
        content: `couldn't complete that action: ${error.message.slice(0, 220)}`,

        allowedMentions: {
          parse: [],
          repliedUser: false
        }
      });
    }

    return true;
  }

  const needsManage = /^(create|make|delete|remove|rename)\b/i.test(text);

  if (
    needsManage &&
    !message.guild.members.me?.permissions.has(
      PermissionsBitField.Flags.ManageChannels
    )
  ) {
    await message.reply({
      content: "i need the **Manage Channels** permission first 😭",

      allowedMentions: {
        repliedUser: false
      }
    });

    return true;
  }

  // CREATE CHANNEL

  let match = text.match(
    /^(?:create|make)\s+(?:a\s+)?(?:text\s+)?channel\s+(?:called\s+)?#?([a-z0-9_-]+)$/i
  );

  if (match) {
    const name = safeName(match[1]);

    if (findChannel(message.guild, name)) {
      await message.reply({
        content: `#${name} already exists.`,

        allowedMentions: {
          repliedUser: false
        }
      });

      return true;
    }

    pending.set(key, {
      type: 'create',
      name,
      expires: Date.now() + PENDING_TTL
    });

    await message.reply({
      content: `create **#${name}**? reply \`confirm\` or \`cancel\`.`,

      allowedMentions: {
        repliedUser: false
      }
    });

    return true;
  }

  // RENAME CHANNEL

  match = text.match(
    /^rename\s+(?:channel\s+)?#?([a-z0-9_-]+)\s+to\s+#?([a-z0-9_-]+)$/i
  );

  if (match) {
    const channel = findChannel(message.guild, match[1]);
    const name = safeName(match[2]);

    if (!channel || !name) {
      await message.reply({
        content: "couldn't find that channel.",

        allowedMentions: {
          repliedUser: false
        }
      });

      return true;
    }

    pending.set(key, {
      type: 'rename',
      channel,
      name,
      expires: Date.now() + PENDING_TTL
    });

    await message.reply({
      content: `rename ${channel} to **#${name}**? reply \`confirm\` or \`cancel\`.`,

      allowedMentions: {
        repliedUser: false
      }
    });

    return true;
  }

  // DELETE CHANNEL

  match = text.match(
    /^(?:delete|remove)\s+(?:the\s+)?(?:channel\s+)?#?([a-z0-9_-]+)$/i
  );

  if (match) {
    const channel = findChannel(message.guild, match[1]);

    if (!channel) {
      await message.reply({
        content: "couldn't find that channel.",

        allowedMentions: {
          repliedUser: false
        }
      });

      return true;
    }

    pending.set(key, {
      type: 'delete',
      channel,
      expires: Date.now() + PENDING_TTL
    });

    await message.reply({
      content: `⚠️ delete ${channel}? this cannot be undone. reply \`confirm\` or \`cancel\`.`,

      allowedMentions: {
        repliedUser: false
      }
    });

    return true;
  }

  // ANNOUNCEMENTS

  match = text.match(
    /^(?:announce|post announcement)\s+([\s\S]+?)\s+in\s+#?([a-z0-9_-]+)(\s+(?:and\s+)?(?:ping\s+)?(?:everyone|@everyone))?$/i
  );

  if (match) {
    const channel = findChannel(message.guild, match[2]);

    if (!channel?.isTextBased()) {
      await message.reply({
        content: "couldn't find that text channel.",

        allowedMentions: {
          repliedUser: false
        }
      });

      return true;
    }

    if (!botHas(channel, PermissionsBitField.Flags.SendMessages)) {
      await message.reply({
        content: `i can't send messages in ${channel}.`,

        allowedMentions: {
          repliedUser: false
        }
      });

      return true;
    }

    const ping = Boolean(match[3]);

    if (
      ping &&
      !botHas(channel, PermissionsBitField.Flags.MentionEveryone)
    ) {
      await message.reply({
        content: "i need the **Mention @everyone, @here, and All Roles** permission in that channel.",

        allowedMentions: {
          repliedUser: false
        }
      });

      return true;
    }

    pending.set(key, {
      type: 'announce',
      channel,
      text: match[1].trim(),
      ping,
      expires: Date.now() + PENDING_TTL
    });

    await message.reply({
      content:
        `post this in ${channel}${ping ? ' with **@everyone**' : ''}?\n` +
        `> ${match[1].trim().slice(0, 700)}\n` +
        'Reply `confirm` or `cancel`.',

      allowedMentions: {
        parse: [],
        repliedUser: false
      }
    });

    return true;
  }

  return false;
}

// ==================================================
// BOT READY
// ==================================================

let kikoReadyHandled = false;

async function onKikoReady() {
  if (kikoReadyHandled) return;

  kikoReadyHandled = true;

  console.log('====================================');
  console.log('[KIKO] DISCORD CONNECTION SUCCESSFUL');
  console.log(`Kiko online as ${client.user.tag}`);
  console.log(`Bot ID: ${client.user.id}`);
  console.log(`Connected guilds: ${client.guilds.cache.size}`);
  console.log('====================================');

  console.log(
    `Groq primary: ${Boolean(GROQ_KEY)} (${GROQ_MODEL})`
  );

  console.log(
    `Gemini fallback keys: ${GEMINI_KEYS.length}`
  );

  console.log(
    `Loaded ${lessons.length} saved lessons`
  );

  console.log(
    `Loaded ${teachingAccess.length} users with teaching access`
  );

  try {
    client.user.setPresence({
      status: 'dnd'
    });

    console.log('[KIKO] Presence set to DND.');

  } catch (error) {
    console.error('[KIKO] Presence error:', error.message);
  }

  // Greet existing support tickets.
  // Do not mass-ping premium tickets on every restart.

  for (const guild of client.guilds.cache.values()) {
    try {
      const channels = await guild.channels.fetch();

      for (const channel of channels.values()) {
        if (
          channel?.isTextBased() &&
          ticketType(channel.name) === 'support'
        ) {
          await greetSupport(channel);
        }
      }

    } catch (error) {
      console.error(
        `Ticket scan ${guild.name}:`,
        error.message
      );
    }
  }

  console.log('[KIKO] Startup checks completed.');
}

client.once('clientReady', onKikoReady);

// ==================================================
// NEW CHANNEL HANDLER
// ==================================================

client.on('channelCreate', async channel => {
  try {
    if (!channel.guild || !channel.isTextBased()) {
      return;
    }

    const type = ticketType(channel.name);

    if (type === 'support') {
      await greetSupport(channel);
    }

    if (type === 'premium') {
      await notifyAmzz(channel);
    }

  } catch (error) {
    console.error('[KIKO] Channel creation handler error:', error);
  }
});

// ==================================================
// MESSAGE HANDLER
// ==================================================

client.on('messageCreate', async message => {
  try {
    if (
      message.author.bot ||
      !message.guild ||
      !message.channel.isTextBased()
    ) {
      return;
    }

    const text = message.content.trim();
    const type = ticketType(message.channel.name);
    const channelKey = chanKey(message.channel);

    // PREMIUM TICKETS:
    // Notify Amzz, but allow Kiko to answer
    // general questions without verifying payments.

    if (type === 'premium') {
      await notifyAmzz(message.channel);
    }

    // ==================================================
    // KIKO ACTIONS.JS INTEGRATION
    // ==================================================

    const actionHandled = await handleKikoAction(message);

    if (actionHandled) {
      return;
    }

    // ==================================================
    // ORIGINAL ADMIN CHANNEL ACTIONS
    // PRESERVED AS A FALLBACK
    // ==================================================

    if (await handleAdminAction(message)) {
      return;
    }

    // SHUSH COMMAND

    if (
      (
        /\b(shush|be quiet|stay quiet|stop talking|shut up)\b/i.test(text) &&
        /\bkiko\b/i.test(text)
      ) ||
      /^shush$/i.test(text)
    ) {
      mutedChannels.add(channelKey);

      await message.reply({
        content:
          'okok, going quiet 🤐 say “kiko you can talk now” when you want me back.',

        allowedMentions: {
          repliedUser: false
        }
      });

      return;
    }

    // UN-SHUSH COMMAND

    if (
      /\bkiko\b.*\b(you can talk now|start talking|speak again|unmute|you can speak)\b/i.test(text)
    ) {
      mutedChannels.delete(channelKey);

      await message.reply({
        content: 'im back 😭 what did i miss?',

        allowedMentions: {
          repliedUser: false
        }
      });

      return;
    }

    if (mutedChannels.has(channelKey)) {
      return;
    }

    // PING COMMAND

    if (/^\?ping$/i.test(text)) {
      const sent = await message.reply({
        content: '🏓 pong!',

        allowedMentions: {
          repliedUser: false
        }
      });

      return sent.edit(
        `🏓 **Pong!**\n` +
        `💨 Response: **${sent.createdTimestamp - message.createdTimestamp}ms**\n` +
        `📡 Discord: **${Math.round(client.ws.ping)}ms**`
      );
    }

    // GRANT TEACHING ACCESS

    if (/^\?grantaccess(?:\s|$)/i.test(text)) {
      if (!isAdmin(message)) {
        await message.reply({
          content: 'only Amzz or the server owner can manage teaching access.',

          allowedMentions: {
            repliedUser: false
          }
        });

        return;
      }

      const user = message.mentions.users.first();

      if (!user || user.bot) {
        await message.reply({
          content: 'use `?grantaccess @user`.',

          allowedMentions: {
            repliedUser: false
          }
        });

        return;
      }

      if (!teachingAccess.includes(user.id)) {
        teachingAccess.push(user.id);
      }

      if (!saveAccess()) {
        teachingAccess = teachingAccess.filter(
          id => id !== user.id
        );

        await message.reply({
          content: 'could not save access; check Render logs.',

          allowedMentions: {
            repliedUser: false
          }
        });

        return;
      }

      await message.reply({
        content: `W, ${user} can teach Kiko now 🧠`,

        allowedMentions: {
          parse: [],
          repliedUser: false
        }
      });

      return;
    }

    // REVOKE TEACHING ACCESS

    if (/^\?revokeaccess(?:\s|$)/i.test(text)) {
      if (!isAdmin(message)) {
        await message.reply({
          content: 'only Amzz or the server owner can manage teaching access.',

          allowedMentions: {
            repliedUser: false
          }
        });

        return;
      }

      const user = message.mentions.users.first();

      if (!user) {
        await message.reply({
          content: 'use `?revokeaccess @user`.',

          allowedMentions: {
            repliedUser: false
          }
        });

        return;
      }

      const old = [...teachingAccess];

      teachingAccess = teachingAccess.filter(
        id => id !== user.id
      );

      if (!saveAccess()) {
        teachingAccess = old;

        await message.reply({
          content: 'could not save that change.',

          allowedMentions: {
            repliedUser: false
          }
        });

        return;
      }

      await message.reply({
        content: `teaching access updated for ${user}.`,

        allowedMentions: {
          parse: [],
          repliedUser: false
        }
      });

      return;
    }

    // TEACH KIKO

    if (/^\?kiko(?:\s|$)/i.test(text)) {
      if (!canTeach(message)) {
        await message.reply({
          content: 'ask Amzz or the server owner for teaching access 😭',

          allowedMentions: {
            repliedUser: false
          }
        });

        return;
      }

      const lesson = text
        .replace(/^\?kiko/i, '')
        .trim();

      if (!lesson) {
        await message.reply({
          content: 'use `?kiko <lesson>` to teach me something.',

          allowedMentions: {
            repliedUser: false
          }
        });

        return;
      }

      if (
        lesson.length > 2000 ||
        lessons.length >= 200 ||
        lessons.some(
          item => item.toLowerCase() === lesson.toLowerCase()
        )
      ) {
        await message.reply({
          content:
            'lesson is too long, already saved, or the 200-lesson limit has been reached.',

          allowedMentions: {
            repliedUser: false
          }
        });

        return;
      }

      lessons.push(lesson);

      if (!saveLessons()) {
        lessons.pop();

        await message.reply({
          content: 'could not save that lesson; check Render logs.',

          allowedMentions: {
            repliedUser: false
          }
        });

        return;
      }

      await message.reply({
        content: 'bet 🧠 lesson learned and saved.',

        allowedMentions: {
          repliedUser: false
        }
      });

      return;
    }

    // RESPONSE CONDITIONS

    const mentioned = Boolean(
      client.user &&
      message.mentions.has(client.user)
    );

    let repliedToKiko = false;

    if (message.reference?.messageId) {
      try {
        const referenced = await message.channel.messages.fetch(
          message.reference.messageId
        );

        repliedToKiko =
          referenced.author.id === client.user.id;

      } catch {}
    }

    // Support and premium tickets allow normal conversation.
    // Other channels require a mention or reply.

    if (
      type !== 'support' &&
      type !== 'premium' &&
      !mentioned &&
      !repliedToKiko
    ) {
      return;
    }

    const userText = text
      .replace(
        new RegExp(`<@!?${client.user.id}>`, 'g'),
        ''
      )
      .trim();

    if (!userText) {
      await message.reply({
        content: 'yo whats the question bro 😭',

        allowedMentions: {
          repliedUser: false
        }
      });

      return;
    }

    // BUILD HISTORY

    const key = historyKey(message);
    const previous = getHistory(key);

    const history = [
      ...previous.map(item => ({
        role: item.role,
        content: item.content
      })),

      {
        role: 'user',
        content: userText.slice(0, 6000)
      }
    ];

    // GENERATE RESPONSE

    await message.channel.sendTyping();

    let answer;

    try {
      answer = await askAI(history);

    } catch (error) {
      console.error('AI failed:', error.message);

      await escalate(
        message,
        'Groq and Gemini both failed. Check Render logs.'
      );

      return;
    }

    // HUMAN ESCALATION

    if (answer.includes('[ESCALATE]')) {
      await escalate(
        message,
        answer.replace('[ESCALATE]', '').trim()
      );

      return;
    }

    // SAVE HISTORY

    remember(key, 'user', userText);
    remember(key, 'assistant', answer);

    // SEND RESPONSE

    await sendResponse(message, answer);

  } catch (error) {
    console.error('Message handler error:', error);

    try {
      await message.reply({
        content: 'something broke on my end 😭 try again in a sec.',

        allowedMentions: {
          repliedUser: false
        }
      });
    } catch {}
  }
});

// ==================================================
// START BOT
// ==================================================

if (!TOKEN) {
  console.error(
    '[KIKO] DISCORD_TOKEN is missing. Add it in Render Environment Variables.'
  );

} else {
  console.log('====================================');
  console.log('[KIKO] STARTING DISCORD BOT');
  console.log('[KIKO] DISCORD_TOKEN exists.');
  console.log(`[KIKO] Groq configured: ${Boolean(GROQ_KEY)}`);
  console.log(`[KIKO] Gemini keys configured: ${GEMINI_KEYS.length}`);
  console.log('[KIKO] Attempting Discord login...');
  console.log('====================================');

  client.login(TOKEN)
    .then(() => {
      console.log('[KIKO] Discord login request completed.');
      console.log('[KIKO] Waiting for Discord ready event...');
    })
    .catch(error => {
      console.error('====================================');
      console.error('[KIKO] DISCORD LOGIN FAILED');
      console.error(error);
      console.error('====================================');
    });
}

// ==================================================
// PROCESS ERROR DIAGNOSTICS
// ==================================================

process.on('unhandledRejection', reason => {
  console.error('[KIKO] Unhandled promise rejection:', reason);
});

process.on('uncaughtException', error => {
  console.error('[KIKO] Uncaught exception:', error);
});

// ==================================================
// SHUTDOWN
// ==================================================

function shutdown(signal) {
  console.log(`${signal} received; shutting down Kiko.`);

  client.destroy();

  server.close(() => {
    process.exit(0);
  });

  setTimeout(() => {
    process.exit(0);
  }, 10000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));

process.on('SIGINT', () => shutdown('SIGINT'));
