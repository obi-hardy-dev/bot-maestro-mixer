# Feature: Layer Volume

## Description
Set the volume of the music, each sound effect, and the overall mix, so ambient layers can sit under music instead of everything playing at full level.

## User Story
As a storyteller running a session, I want to turn the rain down to 30% under the music, so that the ambience supports the scene without drowning it out.

## Acceptance Criteria
- [ ] `/volume music <0-100>` sets the music volume; it applies to the playing track immediately and to every later track
- [ ] `/volume effect <name> <0-100>` sets one effect's volume, immediately if it's playing
- [ ] `/volume master <0-100>` scales the whole mix
- [ ] `/volume show` lists master, music and every effect's volume
- [ ] `/addeffect` takes an optional `volume` (default 100)
- [ ] Volume changes ramp over ~50 ms, with no audible click
- [ ] Looping effects keep their volume each time they restart
- [ ] Volumes appear in the API guild state; `POST /volume/:guildId` sets them
- [ ] Values outside 0–100 are rejected with a clear message

## Technical Details

### Affected Components
- `src/AudioMixer.ts`: per-stream gain on `AudioBuffer` (target + current, ramped per chunk); master gain; `mixChunk` applies gain per stream before summing; `DynamicAudioMixer.addStream(..., volume)`, `setVolume(id, v)`, `setMasterVolume(v)`; volume kept in the stream map so loop restarts and still-loading streams pick it up
- `src/MusicPlayer.ts`: `volume` (0–100, default 100), `setVolume()`, passed when a track starts
- `src/SoundEffectManager.ts`: per-effect `volume` (default 100), `setVolume(name, v)`
- `src/ConnectionManager.ts`: per-connection `masterVolume`, applied when the mixer is created
- `src/commands/volume.ts` (new): `/volume` with `master`, `music`, `effect`, `show` subcommands
- `src/commands/soundeffects.ts`: `volume` option on `/addeffect`
- `src/api/server.ts`, `src/types/api.ts`: volume endpoint and state fields

### Data Model Changes
- `MusicPlayerState.volume: number`
- `SoundEffectState.volume: number`
- `GuildState.masterVolume: number`

Stored as 0–100 integers and converted to a 0.0–1.0 gain inside the mixer.

### API Changes
- `POST /volume/:guildId` with body `{ target: 'master' | 'music' | 'effect', name?: string, volume: number }`, returning the updated `GuildState`

## Edge Cases
- Volume set on an effect that's still downloading: stored and applied as soon as its stream starts
- `/volume effect` for an unknown effect name: error naming the effect
- Volume 0: the stream keeps playing silently (it isn't paused), so raising it resumes in place
- Bot not in a voice channel: the value is stored and used when playback starts

## Dependencies
- Blocks: Scenes (scenes save volumes), Fades (built on the gain ramp)

## Out of Scope
- Boost above 100%
- Per-track music volume (music has one volume)
- Fade-in/out and crossfades (separate feature)
- Web UI sliders (the API is ready for them)
