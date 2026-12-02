# Live write room (Lane C prototype)

A web page per write — `/room/<token>` — that the native app shows in an in-app WebView and non-users open
from a share link. No login for guests (typed name only).

## What's in a room
- **Lyrics & notes** — Tiptap + Yjs (bold, italic, H1–H3, bullet/numbered lists, per-user undo, live carets).
- **Splits grid** — fixed grid (writer, %, PRO, IPI), also real-time (Yjs array `splits`), 100% check. Seeded server-side from the write's parsed co-writers/attendees.
- **Presence** — who's here (Yjs awareness).
- **Work tapes & demos** — record in the browser (MediaRecorder) or upload a file; stored in private bucket `room-tapes` via one-time signed upload URLs; everyone in the room sees them (playback via 1-hour signed URLs).

## Files
| Path | Role |
|---|---|
| `supabase/functions/room/index.ts` | The only door to the room tables (service role). Does its own auth. |
| `supabase/migrations/20261202_live_rooms.sql` | `room_sessions`, `room_members`, `room_tapes` (RLS on, no client policies) + private bucket `room-tapes`. Rollback: `song-vault-db-rollback/03C_ROLLBACK_live_rooms.sql` |
| `src/lib/room/api.ts` | Client API. **`createRoomForWrite(writeId)`** for the Writes screen. |
| `src/lib/room/sync/` | Sync adapter: `supabaseBroadcast.ts` (dev fallback), `liveblocks.ts` (hosted), picked by the server (`provider` in the session payload). |
| `src/lib/room/persist.ts` | Saves each client's own edits to `room_sessions.doc_state` (merged server-side) — independent of the sync vendor. |
| `src/components/room/OpenRoomButton.tsx` | Drop-in button for Lane A: `<OpenRoomButton writeId={write.id} compact />` |
| `src/components/room/RoomScreen.web.tsx` / `RoomScreen.tsx` | Web room / native WebView wrapper |
| `app/room/[token].tsx` | Public route |

## Security model
- Guest link = `i.<roomId>.<HMAC>` (derived, not stored). Scoped to one room, expires (30 days default), revocable ("Get a new link" bumps `invite_version`; people already in stay in), and the room can be closed (everyone gets 410) and reopened by a signed-in member.
- Joining swaps the invite for a per-person member token `m.<memberId>.<HMAC>`; every room call needs one. Guests can edit the doc, upload and see tapes — they cannot create/close rooms, rotate links, or see the invite token.
- HMAC key: secret `ROOM_TOKEN_SECRET` if set, else the service role key. (Rotating it invalidates all room links.)
- Join is rate-limited per room (40 joins / 10 min, 100 members max). Uploads: audio MIME allow-list, 50 MB, 60 tapes/room, path pinned to `<roomId>/`.
- Tables are not readable by anon/authenticated at all (verified).

## Sync backends
1. **Dev fallback (active now, no key):** Yjs over Supabase Realtime broadcast on channel `sv-room-<sync_key>` (unguessable key only handed to valid members). Best-effort delivery, healed by a 15 s state-vector resync; the saved doc is the source of truth.
2. **Liveblocks (hosted, preferred):** create a Liveblocks account → project → copy the *secret key* (`sk_…`) → set it as the Supabase edge-function secret `LIVEBLOCKS_SECRET_KEY` (Dashboard → Edge Functions → Secrets). Nothing else; the app switches automatically for new sessions. Free plan: 500 monthly active rooms, 3,000 collaboration minutes, **10 simultaneous connections per room**, "Powered by Liveblocks" badge, non-commercial use. Pro is $30/mo (removes badge/commercial). Untested against a live account.

## Native
The WebView needs `react-native-webview` (new native module ⇒ **requires a new EAS build**; OTA/web alone is not enough for iOS). Mic permission string already exists. In-room recording uses the page's own recorder inside the WebView (iOS 14.3+). The app's existing expo-audio work tape recorder is not wired into the room (see PR notes).
