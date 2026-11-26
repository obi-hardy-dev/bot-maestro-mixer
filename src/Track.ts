import { CommandInteraction } from 'discord.js';
import { getOptionValue } from './utils/Interaction';

export type Track = {
    name?: string,
    url: string ,
    trackName?: string,
    volume?: number,
    /** Search terms for a track not yet matched on YouTube (e.g. imported from Spotify); url is its Spotify link until then */
    search?: string,
    /** The YouTube search found nothing; skipped when the playlist moves on */
    unavailable?: boolean,
};


export function CreateTrack(interaction: CommandInteraction) : Track {

    const name: string | undefined = getOptionValue<string>(interaction, 'name');
    const volume: number | undefined = getOptionValue<number>(interaction, 'volume');
    const songUrl: string | undefined = getOptionValue<string>(interaction, 'url');


    const newTrack = { url: songUrl, name: name, volume: volume } as Track;

    return newTrack;
}
