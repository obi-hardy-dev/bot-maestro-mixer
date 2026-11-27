import { statSync } from 'fs';
import ConnectionManager from './ConnectionManager';
import SoundLibrary, { isUploadUrl, UPLOAD_QUOTA_MB } from './SoundLibrary';

export const OWNER_PREFIX = '!maestro ';

/** Servers listed in BLOCKED_GUILDS (comma-separated IDs); Maestro leaves them. */
export const blockedGuilds = (value = process.env.BLOCKED_GUILDS): Set<string> =>
    new Set((value ?? '').split(',').map(id => id.trim()).filter(Boolean));

export interface OwnerContext {
    guilds: Map<string, { name: string, memberCount: number }>;
    manager: ConnectionManager;
    library: SoundLibrary;
    /** The server the command was typed in, if any. */
    currentGuildId?: string;
}

const MB = 1024 * 1024;
const mb = (bytes: number) => `${(bytes / MB).toFixed(1)} MB`;

export const OWNER_HELP = [
    '**Maestro owner commands**',
    '`!maestro servers`: servers Maestro is in, with upload use',
    '`!maestro uploads <serverId>`: one server\'s uploads',
    '`!maestro remove-upload <upload:…>`: delete one uploaded file (takedowns)',
    '`!maestro purge-uploads <serverId>`: delete all of a server\'s uploads',
].join('\n');

/** A file's size for display, or "missing". */
function fileSize(file: string | undefined): string {
    try {
        return file ? mb(statSync(file).size) : 'missing';
    } catch {
        return 'missing';
    }
}

/** Removes effects that use `matches` from a server's current effect list; returns how many. */
function dropEffects(context: OwnerContext, guildId: string, matches: (url: string) => boolean): number {
    const effects = context.manager.voiceConnections.get(guildId)?.effectPlayer;
    if (!effects)
        return 0;
    const doomed = effects.effects.filter(e => matches(e.url)).map(e => e.name);
    for (const name of doomed) {
        if (effects.player)
            effects.stop(name);
        effects.remove(name);
    }
    return doomed.length;
}

/**
 * Commands only the bot's owner can run (checked by the caller), for running Maestro
 * for other communities: seeing usage and handling takedown requests.
 * Returns the reply, or undefined if `content` isn't an owner command.
 */
export function handleOwnerCommand(content: string, context: OwnerContext): string | undefined {
    if (!content.startsWith(OWNER_PREFIX))
        return undefined;
    const [command, arg] = content.slice(OWNER_PREFIX.length).trim().split(/\s+/);

    switch (command) {
        case 'servers': {
            const lines = [...context.guilds].map(([id, g]) =>
                `• **${g.name}** (\`${id}\`): ${g.memberCount} members, uploads ${mb(context.library.usage(id))}`);
            return lines.length ? `Maestro is in ${lines.length} server(s):\n${lines.join('\n')}` : 'Maestro isn\'t in any servers.';
        }
        case 'uploads': {
            const guildId = arg ?? context.currentGuildId;
            if (!guildId)
                return 'Usage: `!maestro uploads <serverId>`';
            const used = context.library.usage(guildId);
            const effects = context.manager.voiceConnections.get(guildId)?.effectPlayer.effects.filter(e => isUploadUrl(e.url)) ?? [];
            const list = effects.map(e => `• ${e.name}: ${fileSize(context.library.resolve(e.url))} \`${e.url}\``).join('\n');
            return `Uploads for \`${guildId}\`: ${mb(used)} of ${UPLOAD_QUOTA_MB} MB.${list ? `\nEffects using them:\n${list}` : ''}`;
        }
        case 'remove-upload': {
            if (!arg || !isUploadUrl(arg))
                return 'Usage: `!maestro remove-upload <upload:serverId/id>`';
            const guildId = arg.slice('upload:'.length).split('/')[0];
            const removedEffects = dropEffects(context, guildId, url => url === arg);
            const removed = context.library.remove(arg);
            return removed || removedEffects
                ? `Removed ${removed ? 'the file' : 'no file (already gone)'} and ${removedEffects} effect(s) using it. Saved scenes that use it will skip it.`
                : 'No such upload.';
        }
        case 'purge-uploads': {
            if (!arg)
                return 'Usage: `!maestro purge-uploads <serverId>`';
            const removedEffects = dropEffects(context, arg, isUploadUrl);
            const files = context.library.removeAll(arg);
            return `Removed ${files} file(s) and ${removedEffects} effect(s) from \`${arg}\`.`;
        }
        default:
            return OWNER_HELP;
    }
}
