# Feature: Live Events

## Description
Push every change in a server's mix (playlist, playback, effects, volumes, voice connection) to subscribed WebSocket clients as it happens, so the web dashboard always shows what's actually playing.

## User Story
As a storyteller with the dashboard open, I want it to update the moment anyone changes the mix from Discord, so that I never act on a stale screen.

## Acceptance Criteria
- [x] Clients must authenticate with the API secret (`io(url, { auth: { token } })`); others are rejected
- [x] `subscribe <guildId>` immediately sends a `state-update` with the full guild state
- [x] Any change sends a `state-update` with the full `GuildState`; bursts are combined (50 ms) into one event
- [x] `track-change`, `effect-started` and `effect-stopped` are also sent on their own, for UI cues
- [x] A one-shot effect that finishes on its own is marked stopped
- [x] Disconnecting (empty channel, silence timeout, kicked) marks music and effects stopped
- [x] Loop toggles, `/clear` and track titles that finish loading all send updates

## Technical Details

### Affected Components
- `src/ConnectionManager.ts`: now an `EventEmitter`. Watches each guild's players and emits `state-change (guildId)` (debounced) and `player-event (guildId, type, data)`. Marks effects ended on the mixer's `stream-ended`; clears playing flags on disconnect.
- `src/AudioMixer.ts`: `DynamicAudioMixer` emits `stream-ended (id)` when a non-looping, non-track stream ends by itself
- `src/MusicPlayer.ts`: `toggleLoop()`; `clear()`, title lookups and end-of-queue emit events
- `src/SoundEffectManager.ts`: `markEnded(name)`; `toggleLoop` emits
- `src/api/server.ts`: Socket.IO auth middleware, snapshot on subscribe, forwards manager events. Removed the never-called `setupEventForwarding`.

### Event shape
`socket.on('event', (e: WSEvent) => ...)` where `e = { type, guildId, data }`. For `state-update`, `data` is a `GuildState`.

## Edge Cases
- Subscribing to a guild the bot has never seen: no snapshot (nothing to send); updates start once the guild is used
- Restarting a playing effect sends `effect-stopped` then `effect-started`
- `/playurl` one-off effects (`effect<url>`) aren't in the effect list, so their end is ignored

## Open Questions
- [ ] Browser clients can't hold the shared secret. When maestro-web resumes, its server should issue short-lived per-user tokens and the socket middleware should accept those (suggested order #3).
