# Cross-Device Sync — Setup

Sync is fully implemented but **inert until you complete these steps**. Until then the
game works exactly as before, saving locally only, and Settings shows
*"Not configured"*.

Do them in order — step 2 must happen before step 3.

---

## 1. Create the Firebase project

1. <https://console.firebase.google.com> → **Add project**
2. **Build → Authentication → Get started → Sign-in method → Google → Enable**
3. **Build → Firestore Database → Create database** (start in production mode)

## 2. Pin the extension ID ⚠️ do this before step 3

`chrome.identity` requires a **fixed** extension ID, but unpacked extensions get a
new one on every load. Pin it:

1. Package the extension once: `chrome://extensions` → **Pack extension** → select
   this folder. That produces a `.pem` private key file — **keep it, never commit it**.
2. Get the public key:
   ```sh
   openssl rsa -in your-key.pem -pubout -outform DER | openssl base64 -A
   ```
3. Paste it into `manifest.json` as a top-level `"key"` field:
   ```json
   "key": "MIIBIjANBgkqh...",
   ```
4. Reload the extension and copy its now-permanent ID from `chrome://extensions`.

> Alternative: publish to the Chrome Web Store first and use the ID it assigns.

## 3. Set up the OAuth client

Auth uses `chrome.identity.launchWebAuthFlow`, which needs a **Web application**
OAuth client — *not* a Chrome Extension one. (`getAuthToken` was replaced because
it can only offer accounts already signed into the Chrome profile, so a student
whose Chrome holds a personal Gmail could never reach their faculty account.)

Firebase already created a web client for this project, so the quickest path is
to reuse it:

1. <https://console.cloud.google.com/apis/credentials> → open the **Web client**
   (auto created by Google Service)
2. Under **Authorized redirect URIs** → **+ Add URI**. ⚠️ **Add both** — see
   below for why one is not enough:
   ```
   https://joaglgcgbblaoiioeebpjlbjlahiagcm.chromiumapp.org/   ← loaded unpacked
   https://oammomcicbchkaepkkbenadpflojjahh.chromiumapp.org/   ← Chrome Web Store
   ```
3. **Save**, then wait — Google warns changes take *5 minutes to a few hours*
   to take effect
4. Its client ID must match `WEB_OAUTH_CLIENT_ID` in
   `background/firebase-config.js`

### ⚠️ The published extension has a different redirect URI

`chrome.identity.getRedirectURL()` builds the redirect from the extension ID,
and the extension ID comes from the manifest's public key. `build.sh --zip`
strips the local `key` (it has to — the Web Store signs the item with its own),
so **the published extension has a different ID from the one you develop
against, and therefore a different redirect URI.**

This does not show up in testing. Sign-in works perfectly on the unpacked build
while every student on the store version gets:

> Access blocked: This app's request is invalid — **Error 400:
> `redirect_uri_mismatch`**

Both URIs are registered on the client now, so both builds work. If the item is
ever republished under a new ID, register that one too. To read the ID of the
build actually in front of you: `chrome://extensions` → the card's ID, or the
`.../detail/<id>` in the store URL — and the sign-in failure screen in the game
now prints the extension ID and redirect URI it is really using.

> Prefer a dedicated client? Create another **Web application** client with the
> same redirect URI and put its ID in `WEB_OAUTH_CLIENT_ID`. Leave the Firebase
> one alone either way — Firebase Auth uses it internally.

> The manifest no longer has an `oauth2` block, and the Chrome Extension–type
> client is now unused. You can delete it, or leave it; nothing reads it.

## 4. Fill in the Firebase config

In `background/firebase-config.js`:

```js
export const FIREBASE_CONFIG = {
    apiKey:    'AIza...',        // Project settings → General → Web API Key
    projectId: 'your-project-id' // Project settings → General → Project ID
};
```

These are **not secrets** — Firebase web API keys are public by design. Access is
controlled entirely by the security rules in the next step.

## 4b. Restrict who may sign in ⚠️ confirm the domain

`ALLOWED_EMAIL_DOMAINS` in `background/firebase-config.js` defaults to
`docchula.com`. **Confirm this is the domain your students' Google accounts
actually use** — if they sign in with a university address such as
`@student.chula.ac.th`, add it to the list, or nobody will be able to sign in.

The same domain appears in `firestore.rules`. Keep the two in sync: the
extension's copy only produces a friendly error message and can be edited out by
anyone running it unpacked, so **the rules file is the actual restriction**.

## 4b-ii. Your own computer only

Flickémon is meant for a student's **own** computer. It is not built for
shared or library PCs: nothing ties a Flickémon sign-in to whoever is signed in
to Flick, so on a shared machine the next student could study into the previous
student's account.

Every sign-in opens Google's account chooser (`prompt=select_account`). A
student's own Chrome often holds more than one Google account — a personal one
beside a faculty one, or two faculty ones — and only the student knows which one
holds their save. The domain check in 4b and `firestore.rules` still refuse any
account outside `ALLOWED_EMAIL_DOMAINS`.

Earlier versions bound sign-in to the account Flick was signed in as, for
library PCs. On a computer with several accounts that refused the account that
held the student's save, even from **Use a different Google account**, and
signed them out again whenever Flick's account read differently. The binding
(`content/flickemon-flick-identity.js`) was removed in 1.2.1.

## 4c. Grant admin access

There is no admin passcode. A passcode shipped inside an extension is readable
by anyone who opens its source, so admin is a property of the signed-in account,
checked against Firestore.

To grant it, in the Firebase console → **Firestore → Data**:

1. Start a collection named `admins`
2. Add a document whose **Document ID is the person's Firebase uid**
   (Authentication → Users, copy the User UID)
3. Any fields are optional — presence of the document is what counts

Security rules let a user read only their own `admins/{uid}` document and deny
**all** client writes, so admin can only be granted from the console.

**Scope of this control:** it authoritatively protects anything the server does.
It cannot stop a determined student editing the extension on their own machine
to reveal the panel — but those tools only alter that person's own save, which
they could already do by editing `chrome.storage` directly.

## 4d. PVP

PVP needs no extra setup beyond the rules in step 5, which now include a
`battles` collection.

Each student's 6-digit code is derived from their Firebase uid, so it never
changes and needs no allocation or collision bookkeeping. A battle is one
document at `battles/{code}`, keyed by the **host's** code.

Neither client trusts the other's arithmetic: each submits only its chosen
action, and both replay the turn locally through the same seeded RNG, so
identical rolls occur on both sides without a server refereeing.

Rules allow any signed-in student to *read* a battle (you must read a lobby to
find it) but restrict *writes* to the two participants — once the guest slot is
claimed, a third student cannot interfere.

## 5. Deploy the security rules **and the index**

```sh
npm install -g firebase-tools     # once
firebase login                    # once, as the project's Google account
firebase deploy --only firestore:rules,firestore:indexes
```

`firebase.json` and `.firebaserc` in the repo root point the CLI at
`firestore.rules`, `firestore.indexes.json` and the project — without them the
deploy fails with *"Not in a Firebase project directory"*.

**Two things go up, not one.**

| File | Protects / enables | If it is missing |
|---|---|---|
| `firestore.rules` | every privacy guarantee: audience-gated feeds, owner-only leaderboard rows, friendship membership | sync, PVP, trading and friends fail with permission errors |
| `firestore.indexes.json` | the one ordered query in the game — today's leaderboard | the global board returns an **error**, not an empty list, while everything else looks healthy |

The index takes a few minutes to build after deploying. Until it reports
**Enabled**, the board falls back to reading today's rows unordered and ranking
them in the extension — it works, but costs a read per row instead of 25 per
view, so do deploy the index.

> ⚠️ **Redeploy the rules after updating to this version.** `firestore.rules` now
> lets the two members of a friendship learn that it does not exist yet (and
> delete one the other side already removed). The extension works around the old
> rules, but the new ones are the correct statement of who may see what, and
> `./tests/rules.sh` executes them.

**Do not skip this.** The default production ruleset denies everything (sync will
silently fail), and a permissive ruleset would expose every student's save to every
other student.

### Without the CLI

Both can be done by hand in the console:

- **Rules** — paste `firestore.rules` into **Firestore → Rules** → *Publish*.
- **Index** — **Firestore → Indexes → Composite → Add index**: collection
  `leaderboard`, field `dayKey` Ascending, field `todayExp` Descending, scope
  Collection.

---

## Verifying it works

You need **two Chrome profiles** (or two machines) — not two tabs.

1. Load the extension in both, sign in as the **same Google account** in both.
2. Profile A: play until you catch something. A catch flushes to the cloud immediately.
3. Profile B: open Settings → **Sync Now**, or just wait ~90s with the tab focused.
4. Profile B should show A's progress.

Useful checks in the extension's DevTools console:

```js
// Local save
chrome.storage.local.get('flickemon_ext_save_v2', console.log)
// Auth session
chrome.storage.local.get('flickemon_auth_v1', console.log)
// A push parked while offline
chrome.storage.local.get('flickemon_pending_push_v1', console.log)
```

For service-worker errors, use the **"service worker"** link on the extension's card
in `chrome://extensions` — those logs do **not** appear in the page console.

---

## How it behaves

| | |
|---|---|
| **Local writes** | Coalesced to ~1/sec |
| **Cloud writes** | Coalesced to ~5 min, plus immediate on catch / evolve / starter / reset, and on tab hide/close. When the lecture is paused or ends, within ~15 s (at most once a minute), so another computer learns what was watched before it reads Flick |
| **Cloud reads** | On startup, on tab focus, every ~90s while visible, and on **Sync Now** |
| **Offline** | The pending push is parked in `chrome.storage.local` and retried on the next successful cloud contact |
| **Merge rule** | Monotonic — study time takes the max, Pokédex unions, party keeps the higher EXP per species. A stale device can never erase a newer one. |
| **Battle state** | Deliberately **not** synced. Resuming another device's half-finished battle would be confusing; each device fights its own. |
| **Starting a game** | "Start Game" requires sign-in first, so a returning student resumes their existing partner instead of being offered a second starter that would merge into their account. If sync is unconfigured, it falls back to local-only play rather than locking the game. |
| **When sign-in fails** | Signing in is the only option offered up front. If an attempt actually fails (misconfigured OAuth, offline, background worker asleep), a "Continue without signing in" bypass appears so a broken dependency never makes the game unplayable. A save made that way is unowned, and is discarded on a later sign-in if the account already has one — so the bypass can never create a second starter. |
| **Two accounts, one computer** | Each save records the Firebase uid that owns it. Signing in as a different account on the same machine gets a clean slate, so one account's party can never merge into another's. A save predating sign-in has no owner and is adopted into the first account that signs in. |
| **Library / public PCs** | Not supported — see 4b-ii. |
| **Which player** | Flick has run video.js 10 since 2026-11-15. A file plays in a plain `<video>`, but DASH (what Chrome is given first) and HLS play in `<dash-video>` / `<hlsjs-video>`, which keep the real `<video>` in an open shadow root. The extension looks inside those (`FlickProgress.videosIn`); looking only at the document, it saw none of those lectures play, earned nothing for them, and paid all of their progress back as studying on another device. A YouTube lecture (`<youtube-video>`, an iframe) cannot be followed, so its course is held rather than paid. |
| **Studying elsewhere** | Progress Flick shows that this computer did not play is credited (at 30%) once that lecture has stood still on the page for ~90 s and the cloud has been asked: a lecture still moving is being played somewhere right now, and another computer running Flickémon pushes what it watched when its player stops. So a phone session is credited a minute or two after it ends, and nothing a second Flickémon computer plays is paid again. The one case left: a computer shut or crashed mid-lecture, without pausing, never pushes its last stretch, and up to five minutes of it can be credited on another computer open on the same course. |
| **Which course** | Read from the course page itself. Ionic keeps the home and year pages in the DOM behind it, and reading the first title in the document made a lecture's key depend on the route taken to it — every change of route paid the student's own studying back as another device's. Keys made that way were dropped when this changed; each lecture is re-recorded, not paid, the next time it is seen. |
| **Two copies installed** | The first copy of Flickémon on a page runs it; any other stays out of the way and says so in the console. Two copies used to share one page and pay each other's watching. |
| **Extension reloaded or updated** | Every Flick tab open at the time is cut off from the extension until it is reloaded. Sign-in, Settings and the PVP, Trade and Friends screens say so and offer **Reload page**, instead of failing without a reason. |
| **Menus that need an account** | PVP, Trade and Friends (with the leaderboard) offer **Sign in with Google** to anyone who chose "Continue without signing in", and open as normal once they have. |
| **Who can sign in** | Only addresses on `ALLOWED_EMAIL_DOMAINS`. Enforced twice: in the extension for a clear error message, and in `firestore.rules` (server-side) as the real boundary. A rejected account is also dropped from Chrome's token cache so the student can immediately try a different one. |
| **Switch account** | Settings → **Switch account** re-opens Google's chooser with `prompt=select_account`, so any account is reachable — not just ones signed into Chrome. Local progress is discarded on switch, so the next account never inherits the previous one's party. It also appears after a *failed* sign-in, which is when reaching a different account matters most and was previously impossible without succeeding first. |
| **Wrong account on the sign-in gate** | Once an attempt fails, the gate offers **Use a different Google account** alongside the retry; it passes `prompt=select_account consent`, which asks Google for consent again as well as an account. |

## Save slots

Each student has up to **six** save slots. Slot 1 is `saves/{uid}`, where every save
already lived, so no existing save moves; slots 2–6 are `saves/{uid}/slots/{n}`.
Each slot has its own party, Pokédex, money and wallet ceiling. The active slot is a
per-device choice (`flickemon_active_slot_v1`), and each slot's local copy is
`flickemon_ext_save_v2` (slot 1) or `flickemon_ext_save_v2:slot<n>`.

> ⚠️ **Redeploy the rules** (`firebase deploy --only firestore:rules`) before shipping
> a build with slots. Until you do, the default-deny rule refuses every write to
> slots 2–6.

| | |
|---|---|
| **Quota** | Only the slot being played is polled and pushed, so six slots cost what one did. The save screen is the only new traffic: one field-masked batch get of the six slots, six billed reads, and only when a student opens it. (It used to list `saves/{uid}/slots`, which the rules refuse — they check the slot number, which a listing has none of — so the screen silently showed only this device's copies.) |
| **Switching** | Flushes the slot being left, then loads the other one from this device and the cloud. The Flick lecture marks move with the student, so progress already credited to one slot is never paid again to another. |
| **Who deletes** | Only administrators (a document in `admins/`), which includes deleting their **own** save. Students can start a game in an empty slot, but the rules refuse to let them delete a slot or write a new game over one. Each game carries a `generation`, and no student can change it. |
| **How a delete spreads** | An admin's delete replaces the slot with an empty save under a new `generation`, instead of removing the document. Another device that finds a generation it doesn't know drops its copy (keeping a snapshot) rather than merging it back. A removed document would just be re-created by that device's next push. Other Flick tabs on the same computer drop it at once, and none of them can write it back to the computer's storage. A copy from before save slots, which has no generation, joins the cloud's run only if it shares a Pokémon with it — otherwise it is the deleted game, and is dropped too. |
| **If a delete is refused** | An admin whose delete is refused is told whether the server thinks they are not an administrator, or whether it does and refused anyway — which means the deployed rules are older than the extension: run `firebase deploy --only firestore:rules`. `./tests/rules.sh` runs the extension's own delete requests against `firestore.rules` in the emulator. |
| **Refused writes** | A push the rules refuse (wallet over its ceiling, or a slot deleted since) is not parked for retry. Retrying the same document would only be refused again. |

## Cost / free-tier headroom

Firestore's free (Spark) tier allows **20k writes + 50k reads per day**. Writes are
the binding constraint, not reads.

At the shipped cadence (`CLOUD_PUSH_DEBOUNCE_MS = 120s`, i.e. 30 writes/hr of active
watching) with **100 students**:

| Day type | Active watching / student | Writes/day | % of free tier |
|---|---|---|---|
| Typical | 1.5h | 4,500 | 23% |
| Heavy | 3h | 9,000 | 45% |
| Exam cram | 5h | 15,000 | 75% |
| Extreme | 8h | 24,000 | **120% — over** |

**Break-even is ~6.7h of active watching per student per day at 100 users.** Normal
and exam-period usage fit comfortably; only a sustained all-day-every-student
scenario exceeds it.

Scaling levers, in order of preference:

1. Raise `CLOUD_PUSH_DEBOUNCE_MS` in `content/flickemon-engine.js` — it scales
   linearly. 180s → 10h/student/day break-even at 100 users. The only cost is how
   much progress a crash could lose (immediate flushes on catch/evolve/starter/reset
   and on tab-close are unaffected).
2. Raise `CLOUD_POLL_INTERVAL_MS` if reads ever become the constraint (they aren't
   at these ratios).
3. Blaze pay-as-you-go: beyond the free quota, writes are ~$0.18 per 100k. Even
   3× over budget is single-digit dollars/month at this scale.

Rough scaling rule: **users × active-hours ≤ 670/day** stays free at 120s debounce.
So 200 students at 3.3h/day, or 300 at 2.2h/day, also fit.

## Privacy note

Each save stores the student's **email address**, total study time, and game progress.
For a faculty-distributed tool, confirm that's acceptable to Chulalongkorn before
rolling it out — especially given the admin monitoring portal reads
`email` / `totalMinutesWatched` / `caughtCount`.
