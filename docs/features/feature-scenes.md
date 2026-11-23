# Feature: Projects & Scenes

## Description
Save the current mix (playlist, effects, volumes, and whether music is playing) as a named scene, and switch scenes with one command. Scenes are grouped into projects (e.g. one per campaign), so a server running several campaigns keeps their scenes apart. Replaces `/save` and `/load`.

## User Story
As a game master running two campaigns in one server, I want to save "tavern" and "storm at sea" scenes under each campaign and switch between them mid-session, so that changing the mood takes one command instead of rebuilding the mix.

## Acceptance Criteria
- [ ] `/scene save <name>` saves the current setup into the active project; saving over an existing name updates it and says so
- [ ] `/scene load <name>` stops the current audio, applies the scene, and resumes the music if it was playing when saved. Effects are loaded but never auto-play, even looping ones; the user always triggers them
- [ ] If the bot isn't in voice, `/scene load` joins the caller's channel. If the caller isn't in voice either, it loads the setup without playing and says so.
- [ ] `/scene list` shows the active project's scenes; `/scene delete <name>` removes one
- [ ] `/project create <name>`, `/project switch <name>`, `/project list`, `/project delete <name>`
- [ ] Every server starts with project "default"; the active project is remembered across restarts
- [ ] Scene and project names autocomplete in Discord
- [ ] The existing `/save` data for a server is imported once as scene "default" in project "default"; old files are left in place
- [ ] `/save` and `/load` are removed
- [ ] API: list, save, load and delete scenes; create, switch and delete projects

## Technical Details

### Affected Components
- `src/SceneStore.ts` (new): per-server JSON store at `data/scenes/<guildId>.json`, written atomically (temp file + rename); project and scene CRUD; one-time import of legacy save files
- `src/ConnectionManager.ts`: `captureScene(guildId)` and `applyScene(guildId, scene)`
- `src/MusicPlayer.ts`, `src/SoundEffectManager.ts`: state includes volume and whether it's playing; `stopAll()` for effects
- `src/commands/scene.ts`, `src/commands/project.ts` (new), with autocomplete
- `src/commands/management.ts`: remove `save` and `load`
- `src/index.ts`: route autocomplete interactions to the command's `autocomplete` handler
- `src/api/server.ts`, `src/types/api.ts`: scene and project endpoints and types

### Data Model Changes
```ts
interface Scene {
  name: string;
  savedAt: string;            // ISO timestamp
  masterVolume: number;
  music: { tracks: Track[]; currentTrack: number; loop: boolean; volume: number; wasPlaying: boolean };
  effects: { name: string; url: string; loop: boolean; volume: number }[]; // play state not saved: effects are user-triggered
}
interface GuildSceneFile {
  version: 1;
  activeProject: string;
  projects: Record<string, { createdAt: string; scenes: Record<string, Scene> }>;
}
```

### API Changes
- `GET /scenes/:guildId` returns `{ activeProject, projects: string[], scenes: { name, savedAt }[] }`
- `POST /scenes/:guildId/:action` with action `save | load | delete` and body `{ name }`
- `POST /projects/:guildId/:action` with action `create | switch | delete` and body `{ name }`

## Edge Cases
- Names: 1–50 characters, trimmed, matched case-insensitively; the original spelling is kept for display
- Deleting the active project is refused (switch first); deleting the last project is refused
- `/scene load` for a scene whose track or effect URLs no longer work: loads the rest, and the failed streams log errors like normal playback
- A corrupt store file is renamed to `.corrupt-<timestamp>` and a fresh store is started; this is logged
- Switching project doesn't change what's playing; it only changes which scenes are listed

## Dependencies
- Depends on: Layer Volume
- Blocks: web scene list (maestro-web)

## Out of Scope
- Fades when switching scenes (Fades feature)
- Sharing scenes between servers
- Web UI (the API is ready for it)
