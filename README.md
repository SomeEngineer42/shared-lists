# Shared lists

A free list app for sharing shopping lists and to-dos. Everyone in a group sees changes as they
happen, and lists keep working offline. "Shared lists" is a working name.

What works today, on the web:

- Groups such as "Home", each with any number of lists, shared by invite link or QR code
- Live sync, offline changes that sync later, and undo for deletions
- Automatic categories, quantities ("2 lb pasta") and notes. A category someone picks is remembered
  for that item name.
- Sign in with Google to see the same lists on every device, or start without an account and sign in
  later. Lists already on the device are kept.
- Owners and members: only owners invite unless they allow members to, and only owners remove people

Not built yet: Sign in with Apple, data export and account deletion, the Android and iPhone apps,
taking over a group whose owner has disappeared, and Home Assistant. Without an account, clearing the
browser's data loses access to the lists on that device.

## Run it

Needs Node 22 or later.

```sh
npm install
npm start        # http://localhost:8787
npm run check    # types
npm test         # server, sync, categories and quantities
npm run e2e      # two people using the app in Chrome
```

## Put it online

It runs on Cloudflare's free plan. This publishes it at `shared-lists.<your account>.workers.dev`:

```sh
npx wrangler login
npm run deploy
```

### Google sign-in

The app offers it only once these two secrets are set on the Worker (Settings, Variables and Secrets):
`GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. They come from a "Web application" client in the
[Google Auth Platform](https://console.cloud.google.com/auth/clients), with this redirect URI:

```
https://<your site>/api/auth/google/callback
```

To try it locally, add `http://localhost:8787/api/auth/google/callback` to the client and put both
secrets in `.dev.vars`.

## How it works

- `src/web` is the app (Preact). It keeps a full copy of each group and a queue of unsent changes on
  the device, and shows one applied on top of the other.
- `src/server` is a Cloudflare Worker. Each group is a Durable Object with its own small database,
  which sleeps while nobody uses it.
- Each account is a Durable Object too. It holds the name, the email address, the browsers that are
  signed in, and the person's membership of each group, but no lists. Using a list never touches it.
- `src/shared` is used by both: the messages, the limits, how changes merge, and the category words.

Things that are easy to break:

- **Cost.** Written rows are the scarcest part of the free plan. One change costs two, and a test
  checks that. Adding an index or another table to the write path raises it.
- **Merging.** Each field of an item remembers when it last changed and the latest change wins, so
  ticking an item never undoes a rename. The server corrects for devices with a wrong clock.
- **Two memberships.** Someone who joined a group on two devices and then signs in on both becomes one
  member. The group merges them, so ownership isn't lost.
- **Limits.** `src/shared/limits.ts` has them all, and the server enforces them.
- **Slowing down.** `PACE` in `wrangler.jsonc` tells every device to send changes in batches
  (`batch`) or sync only when opened (`open`).
