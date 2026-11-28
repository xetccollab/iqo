'use strict';

const {
    ChannelType,
    PermissionFlagsBits
} = require('discord.js');

// ==================================================
// CONFIGURATION
// ==================================================

const AMZZ_USER_ID = (
    process.env.AMZZ_USER_ID || '1387507079253594213'
).trim();

const KIKO_ADMIN_ROLE_ID = (
    process.env.KIKO_ADMIN_ROLE_ID || ''
).trim();

const ACTION_TIMEOUT = 2 * 60 * 1000;

const pendingActions = new Map();

// ==================================================
// ADMIN PERMISSIONS
// ==================================================

function isAuthorisedAdmin(message) {
    if (!message.guild || !message.member) {
        return false;
    }

    const isOwner =
        message.author.id === message.guild.ownerId;

    const isAmzz =
        message.author.id === AMZZ_USER_ID;

    const hasAdminRole =
        KIKO_ADMIN_ROLE_ID &&
        message.member.roles.cache.has(KIKO_ADMIN_ROLE_ID);

    const hasAdministratorPermission =
        message.member.permissions.has(
            PermissionFlagsBits.Administrator
        );

    return Boolean(
        isOwner ||
        isAmzz ||
        hasAdminRole ||
        hasAdministratorPermission
    );
}

// ==================================================
// PERMISSION HELPERS
// ==================================================

function botHasPermission(guild, permission) {
    const me = guild.members.me;

    return Boolean(
        me && me.permissions.has(permission)
    );
}

function channelHasPermission(channel, permission) {
    const me = channel.guild.members.me;

    return Boolean(
        me && channel.permissionsFor(me)?.has(permission)
    );
}

// ==================================================
// CHANNEL HELPERS
// ==================================================

function cleanChannelName(name) {
    return String(name || '')
        .toLowerCase()
        .trim()
        .replace(/^#/, '')
        .replace(/[^a-z0-9-_]/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 90);
}

function normaliseCategoryName(name) {
    return String(name || '')
        .trim()
        .replace(/^["']|["']$/g, '')
        .toLowerCase()
        .replace(/\s+/g, ' ');
}

async function findCategory(guild, name) {
    const target = normaliseCategoryName(name);

    if (!target) return null;

    await guild.channels.fetch();

    return guild.channels.cache.find(channel =>
        channel.type === ChannelType.GuildCategory &&
        normaliseCategoryName(channel.name) === target
    ) || null;
}

async function findTextChannel(guild, name) {
    const target = String(name || '')
        .trim()
        .replace(/^#/, '')
        .toLowerCase();

    if (!target) return null;

    await guild.channels.fetch();

    return guild.channels.cache.find(channel =>
        channel.type === ChannelType.GuildText &&
        channel.name.toLowerCase() === target
    ) || null;
}

async function getAnnouncementChannel(guild) {
    return findTextChannel(guild, 'announcements');
}

// ==================================================
// ROLE HELPERS
// ==================================================

async function findRole(guild, input) {
    const value = String(input || '').trim();

    const idMatch = value.match(/^<@&(\d+)>$/);

    if (idMatch) {
        return guild.roles.fetch(idMatch[1]).catch(() => null);
    }

    const target = value
        .replace(/^@/, '')
        .toLowerCase();

    if (!target) return null;

    await guild.roles.fetch();

    return guild.roles.cache.find(role =>
        role.name.toLowerCase() === target
    ) || null;
}

async function extractRole(guild, text) {
    const mention = String(text || '').match(/<@&(\d+)>/);

    if (mention) {
        return findRole(guild, mention[0]);
    }

    const namedRole = String(text || '').match(
        /@([a-zA-Z0-9_-]+)/
    );

    if (namedRole) {
        return findRole(guild, namedRole[1]);
    }

    return null;
}

// ==================================================
// PENDING ACTIONS
// ==================================================

function getActionKey(message) {
    return `${message.guild.id}:${message.author.id}`;
}

function savePendingAction(message, action) {
    pendingActions.set(
        getActionKey(message),
        {
            ...action,
            createdAt: Date.now()
        }
    );
}

function getPendingAction(message) {
    const key = getActionKey(message);
    const action = pendingActions.get(key);

    if (!action) return null;

    if (Date.now() - action.createdAt > ACTION_TIMEOUT) {
        pendingActions.delete(key);
        return null;
    }

    return action;
}

function clearPendingAction(message) {
    pendingActions.delete(getActionKey(message));
}

// ==================================================
// MESSAGE HELPERS
// ==================================================

async function reply(message, content) {
    return message.reply({
        content: String(content),
        allowedMentions: {
            parse: [],
            repliedUser: false
        }
    });
}

function cleanNaturalCommand(text) {
    return String(text || '')
        .trim()
        .replace(/^<@!?\d+>\s*/, '')
        .replace(/^(?:hey\s+)?kiko[\s,:-]*/i, '')
        .replace(/^(?:can\s+you|can\s+u|could\s+you|could\s+u)\s+/i, '')
        .replace(/^(?:please|pls)\s+/i, '')
        .replace(/[?!]+$/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

// ==================================================
// CREATE CHANNEL
// ==================================================

async function createChannel(
    message,
    channelName,
    categoryName = null
) {
    const name = cleanChannelName(channelName);

    if (!name || name.length < 2) {
        await reply(message, 'give me a valid channel name 😭');
        return false;
    }

    if (!botHasPermission(
        message.guild,
        PermissionFlagsBits.ManageChannels
    )) {
        await reply(message, 'i need the **Manage Channels** permission first 😭');
        return false;
    }

    await message.guild.channels.fetch();

    const existing = message.guild.channels.cache.find(
        channel => channel.name.toLowerCase() === name
    );

    if (existing) {
        await reply(message, `a channel called **#${name}** already exists.`);
        return false;
    }

    let parent = null;

    if (categoryName) {
        parent = await findCategory(message.guild, categoryName);

        if (!parent) {
            await reply(
                message,
                `i couldn't find the category **${categoryName}**. check its exact name 😭`
            );
            return false;
        }
    }

    try {
        const channel = await message.guild.channels.create({
            name,
            type: ChannelType.GuildText,
            ...(parent ? { parent: parent.id } : {}),
            reason: `Created by Kiko for ${message.author.tag}`
        });

        await reply(
            message,
            parent
                ? `created ${channel} inside **${parent.name}** 🔥`
                : `created ${channel} 🔥`
        );

        console.log(
            `[KIKO ACTION] Created #${name} in ${parent?.name || 'no category'}`
        );

        return true;

    } catch (error) {
        console.error('[KIKO ACTION] Channel creation failed:', error);

        await reply(
            message,
            "i couldn't create that channel. check my permissions and the category settings 😭"
        );

        return false;
    }
}

// ==================================================
// RENAME CHANNEL
// ==================================================

async function renameChannel(message, channel, newName) {
    if (!botHasPermission(
        message.guild,
        PermissionFlagsBits.ManageChannels
    )) {
        await reply(message, 'i need the **Manage Channels** permission 😭');
        return false;
    }

    const name = cleanChannelName(newName);

    if (!name || name.length < 2) {
        await reply(message, 'that channel name is invalid 😭');
        return false;
    }

    try {
        await channel.setName(
            name,
            `Renamed by Kiko for ${message.author.tag}`
        );

        await reply(message, `renamed the channel to **#${name}** 🔥`);
        return true;

    } catch (error) {
        console.error('[KIKO ACTION] Rename failed:', error);
        await reply(message, "i couldn't rename that channel. check my permissions.");
        return false;
    }
}

// ==================================================
// DELETE CHANNEL
// ==================================================

async function requestDeleteChannel(message, channel) {
    if (!channel) {
        await reply(message, "i couldn't find that channel.");
        return;
    }

    if (channel.id === message.channel.id) {
        await reply(message, "i won't delete the channel you're currently using.");
        return;
    }

    savePendingAction(message, {
        type: 'delete-channel',
        channelId: channel.id
    });

    await reply(
        message,
        `⚠️ are you sure you want to delete **#${channel.name}**?\n\n` +
        `type **confirm delete** within 2 minutes.\n` +
        `type **cancel** to stop.`
    );
}

async function executeDeleteChannel(message, action) {
    clearPendingAction(message);

    if (!botHasPermission(
        message.guild,
        PermissionFlagsBits.ManageChannels
    )) {
        await reply(message, 'i need the **Manage Channels** permission 😭');
        return;
    }

    const channel = await message.guild.channels.fetch(
        action.channelId
    ).catch(() => null);

    if (!channel) {
        await reply(message, 'that channel no longer exists.');
        return;
    }

    if (channel.id === message.channel.id) {
        await reply(message, "i won't delete the channel you're currently using.");
        return;
    }

    try {
        const oldName = channel.name;

        await channel.delete(
            `Deletion confirmed by ${message.author.tag}`
        );

        await reply(message, `deleted **#${oldName}** successfully.`);

    } catch (error) {
        console.error('[KIKO ACTION] Delete failed:', error);
        await reply(message, "i couldn't delete that channel. check my permissions.");
    }
}

// ==================================================
// ANNOUNCEMENTS
// ==================================================

async function requestAnnouncement(message, content, roleId = null) {
    const channel = await getAnnouncementChannel(message.guild);

    if (!channel) {
        await reply(message, "i couldn't find a text channel called **#announcements**.");
        return;
    }

    if (!channelHasPermission(
        channel,
        PermissionFlagsBits.SendMessages
    )) {
        await reply(message, `i can't send messages in ${channel}.`);
        return;
    }

    const announcement = String(content || '').trim();

    if (!announcement || announcement.length > 1800) {
        await reply(message, 'the announcement needs text and must be under 1800 characters.');
        return;
    }

    let role = null;

    if (roleId) {
        role = await message.guild.roles.fetch(roleId).catch(() => null);

        if (!role) {
            await reply(message, "i couldn't find that role.");
            return;
        }

        const canMention =
            role.mentionable ||
            channelHasPermission(
                channel,
                PermissionFlagsBits.MentionEveryone
            );

        if (!canMention) {
            await reply(
                message,
                `i can't mention ${role} because it isn't mentionable and I don't have permission to mention roles.`
            );
            return;
        }
    }

    savePendingAction(message, {
        type: 'announcement',
        channelId: channel.id,
        content: announcement,
        roleId: role?.id || null
    });

    await reply(
        message,
        `📢 **announcement preview for ${channel}**\n\n` +
        `${role ? `${role} ` : ''}${announcement}\n\n` +
        `type **confirm announcement** within 2 minutes to publish it.\n` +
        `type **cancel** to stop.`
    );
}

async function executeAnnouncement(message, action) {
    clearPendingAction(message);

    const channel = await message.guild.channels.fetch(
        action.channelId
    ).catch(() => null);

    if (!channel || channel.type !== ChannelType.GuildText) {
        await reply(message, "i couldn't find the announcements channel.");
        return;
    }

    if (!channelHasPermission(
        channel,
        PermissionFlagsBits.SendMessages
    )) {
        await reply(message, `i can't send messages in ${channel}.`);
        return;
    }

    let role = null;

    if (action.roleId) {
        role = await message.guild.roles.fetch(
            action.roleId
        ).catch(() => null);

        if (!role) {
            await reply(message, 'the role for that announcement no longer exists.');
            return;
        }
    }

    try {
        await channel.send({
            content: `${role ? `${role} ` : ''}${action.content}`,
            allowedMentions: {
                parse: [],
                roles: role ? [role.id] : []
            }
        });

        await reply(message, `announcement successfully published in ${channel} 🔥`);

        console.log(
            `[KIKO ACTION] Announcement published by ${message.author.tag}`
        );

    } catch (error) {
        console.error('[KIKO ACTION] Announcement failed:', error);
        await reply(message, "i couldn't publish that announcement. check my permissions 😭");
    }
}

// ==================================================
// CONFIRMATIONS
// ==================================================

async function handleConfirmation(message) {
    const content = message.content.trim().toLowerCase();
    const action = getPendingAction(message);

    if (content === 'cancel') {
        if (!action) return false;

        clearPendingAction(message);
        await reply(message, 'cancelled 👍');
        return true;
    }

    if (content === 'confirm delete') {
        if (!action || action.type !== 'delete-channel') {
            await reply(message, "there isn't a pending channel deletion.");
            return true;
        }

        await executeDeleteChannel(message, action);
        return true;
    }

    if (content === 'confirm announcement') {
        if (!action || action.type !== 'announcement') {
            await reply(message, "there isn't a pending announcement.");
            return true;
        }

        await executeAnnouncement(message, action);
        return true;
    }

    return false;
}

// ==================================================
// NATURAL LANGUAGE: CREATE CHANNEL
// ==================================================

async function handleCreateCommand(message, content) {
    const intent =
        /\b(create|make|add)\b/i.test(content) &&
        /\b(channel|text channel)\b/i.test(content);

    if (!intent) return false;

    let details = content
        .replace(/^.*?\b(?:create|make|add)\b/i, '')
        .replace(/^\s*(?:me\s+)?(?:a\s+)?(?:new\s+)?(?:text\s+)?channel\b/i, '')
        .trim();

    let categoryName = null;

    const categoryMatch = details.match(
        /\s+in\s+(?:the\s+)?category\s+(.+)$/i
    );

    if (categoryMatch) {
        categoryName = categoryMatch[1]
            .trim()
            .replace(/^["']|["']$/g, '');

        details = details.slice(0, categoryMatch.index).trim();
    }

    details = details
        .replace(/^(?:called|named)\s+/i, '')
        .replace(/^["']|["']$/g, '')
        .replace(/[?!]+$/g, '')
        .trim();

    if (!details) {
        await reply(message, 'what should i call the channel? 😭');
        return true;
    }

    await createChannel(message, details, categoryName);
    return true;
}

// ==================================================
// NATURAL LANGUAGE: RENAME CHANNEL
// ==================================================

async function handleRenameCommand(message, content) {
    const match = content.match(
        /\b(?:rename|change)\s+(?:the\s+)?(?:channel\s+)?(?:#?([a-zA-Z0-9_-]+)\s+)?to\s+#?([a-zA-Z0-9_-]+)/i
    );

    if (!match) return false;

    const channel = match[1]
        ? await findTextChannel(message.guild, match[1])
        : message.channel;

    if (!channel) {
        await reply(message, "i couldn't find that channel.");
        return true;
    }

    await renameChannel(message, channel, match[2]);
    return true;
}

// ==================================================
// NATURAL LANGUAGE: DELETE CHANNEL
// ==================================================

async function handleDeleteCommand(message, content) {
    const match = content.match(
        /\b(?:delete|remove)\s+(?:the\s+)?(?:channel\s+)?#?([a-zA-Z0-9_-]+)/i
    );

    if (!match) return false;

    const channel = await findTextChannel(message.guild, match[1]);

    if (!channel) {
        await reply(message, "i couldn't find that channel.");
        return true;
    }

    await requestDeleteChannel(message, channel);
    return true;
}

// ==================================================
// NATURAL LANGUAGE: ANNOUNCEMENTS
// ==================================================

async function handleAnnouncementCommand(message, content) {
    const isAnnouncement =
        /\b(?:announcement|announcements|announce)\b/i.test(content);

    const isPingInAnnouncements =
        /\bping\b/i.test(content) &&
        /\bannouncements?\b/i.test(content);

    if (!isAnnouncement && !isPingInAnnouncements) {
        return false;
    }

    let role = await extractRole(message.guild, content);

    // Find the announcement text after "say".

    const sayMatch = content.match(
        /\bsay(?:\s+that)?\s+([\s\S]+)$/i
    );

    let announcement = sayMatch
        ? sayMatch[1].trim()
        : '';

    // Also support "announce in announcements: message".

    if (!announcement) {
        const separatorMatch = content.match(
            /\bannouncements?\b\s*[:,-]\s*([\s\S]+)$/i
        );

        if (separatorMatch) {
            announcement = separatorMatch[1].trim();
        }
    }

    // Support "announce [message]" without the word "say".

    if (!announcement) {
        announcement = content
            .replace(/^.*?\b(?:create|make|post|send|write)?\s*(?:an?\s+)?announcement\b/i, '')
            .replace(/\bping\s+@[a-zA-Z0-9_-]+/ig, '')
            .replace(/<@&\d+>/g, '')
            .replace(/\bin\s+(?:the\s+)?announcements?\b/ig, '')
            .replace(/\band\s+say\b/ig, '')
            .replace(/^[\s:,-]+/, '')
            .trim();
    }

    if (!role && /@owner\b/i.test(content)) {
        role = await findRole(message.guild, 'owner');

        if (!role) {
            await reply(
                message,
                "i couldn't find a role called **owner**. check the exact role name."
            );
            return true;
        }
    }

    // Remove ping instructions from the announcement body.

    announcement = announcement
        .replace(/\b(?:and\s+)?ping\s+@[a-zA-Z0-9_-]+/ig, '')
        .replace(/\b(?:and\s+)?mention\s+@[a-zA-Z0-9_-]+/ig, '')
        .replace(/<@&\d+>/g, '')
        .replace(/^that\s+/i, '')
        .replace(/\s+/g, ' ')
        .trim();

    if (!announcement) {
        await reply(
            message,
            'what should the announcement say? try: `make an announcement and say applications are open`'
        );
        return true;
    }

    await requestAnnouncement(
        message,
        announcement,
        role?.id || null
    );

    return true;
}

// ==================================================
// MAIN ACTION HANDLER
// ==================================================

async function handleKikoAction(message) {
    if (
        !message.guild ||
        message.author.bot ||
        !message.channel
    ) {
        return false;
    }

    const original = message.content.trim();

    if (!original) return false;

    // Confirmations are handled first.

    if (/^(confirm delete|confirm announcement|cancel)$/i.test(original)) {
        if (!isAuthorisedAdmin(message)) {
            await reply(message, "you aren't authorised to confirm server actions.");
            return true;
        }

        return handleConfirmation(message);
    }

    const content = cleanNaturalCommand(original);

    if (!content) return false;

    // Identify likely server-management requests.

    const looksLikeAction =
        /\b(create|make|add|rename|change|delete|remove|announce|announcement|announcements|ping)\b/i.test(content) &&
        /\b(channel|channels|announcement|announcements|announce|ping|category)\b/i.test(content);

    if (!looksLikeAction) return false;

    // Never let the AI pretend an unauthorised action was completed.

    if (!isAuthorisedAdmin(message)) {
        await reply(
            message,
            'only authorised admins can ask me to change server settings 😭'
        );
        return true;
    }

    // Try each action parser.

    if (await handleAnnouncementCommand(message, content)) {
        return true;
    }

    if (await handleCreateCommand(message, content)) {
        return true;
    }

    if (await handleRenameCommand(message, content)) {
        return true;
    }

    if (await handleDeleteCommand(message, content)) {
        return true;
    }

    await reply(
        message,
        "i think you want me to do a server action, but i'm not completely sure what you mean. can you give me a little more detail? 😭"
    );

    return true;
}

// ==================================================
// EXPORTS
// ==================================================

module.exports = {
    handleKikoAction,
    isAuthorisedAdmin
};
