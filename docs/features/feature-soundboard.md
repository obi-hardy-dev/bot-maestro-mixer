# Feature: Soundboard Buttons

## Description
`/soundboard` posts a message with a button for every sound effect plus music controls, so effects can be fired with a click instead of typing commands. The buttons stay in sync with what's playing.

## User Story
As a storyteller mid-scene, I want to click "door" or toggle "rain" from one message, so that I can react to the table without typing.

## Acceptance Criteria
- [x] `/soundboard` posts one button per effect (up to 20 per page) and a control row
- [x] Looping effects (🔁) toggle on/off; one-shot effects restart from the beginning on every press
- [x] Playing effects show green; idle effects grey
- [x] Control row: ▶/⏸ Music (start or pause/resume), ⏭ Next, ⏹ Stop effects, plus ◀ ▶ page buttons when there are more than 20 effects
- [x] Pressing a button joins the presser's voice channel if the bot isn't in one; pressing without being in voice gets a private error
- [x] The board updates live (at most once a second) when anything changes elsewhere: slash commands, the API, effects ending
- [x] One live board per server; posting a new one retires the old one's buttons
- [x] Buttons keep working after a bot restart (ids carry everything needed); live updates resume after the first press

## Technical Details

### Affected Components
- `src/Soundboard.ts` (new): `renderSoundboard(state, page)`, `handleSoundboardButton(...)`, `SoundboardTracker` (one board per guild, throttled edits, skips edits that change nothing)
- `src/commands/soundboard.ts` (new): `/soundboard`
- `src/index.ts`: routes `sb:` button ids to the soundboard; the old control-button handler now ignores ids it doesn't own (it used to also catch Spotify confirm buttons)

### Button ids
`sb:fx:<name>`; `sb:fi:<index>` when the name would make the id longer than 100 characters; `sb:music:toggle|next`; `sb:fx-stop`; `sb:page:<n>`.

## Edge Cases
- An effect removed after the board was drawn: pressing it replies "That effect no longer exists"; the board redraws on the next change
- Discord rate limits: edits are throttled to one per second per board, and an edit that wouldn't change anything is skipped
- Board message deleted: the failed edit drops it from tracking
- Volume isn't shown on the board (use `/volume show`)
