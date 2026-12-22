# Shared lists

A free list app for sharing shopping lists and to-dos. Everyone in a group sees changes as they
happen, and lists keep working offline. "Shared lists" is a working name.

What works today, on the web:

- Groups such as "Home", each with any number of lists, shared by invite link or QR code
- Live sync, offline changes that sync later, and undo for deletions
- Automatic categories, quantities ("2 lb pasta") and notes. A category someone picks is remembered
  for that item name.
- Owners and members: only owners invite unless they allow members to, and only owners remove people

Not built yet: accounts (Sign in with Apple and Google), data export and account deletion, Home
Assistant, the Android and iPhone apps, and taking over a group whose owner has disappeared. Until
accounts exist, clearing the browser's data loses access to the lists on that device.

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

## How it works

- `src/web` is the app (Preact). It keeps a full copy of each group and a queue of unsent changes on
  the device, and shows one applied on top of the other.
- `src/server` is a Cloudflare Worker. Each group is a Durable Object with its own small database,
  which sleeps while nobody uses it.
- `src/shared` is used by both: the messages, the limits, how changes merge, and the category words.

Things that are easy to break:

- **Cost.** Written rows are the scarcest part of the free plan. One change costs two, and a test
  checks that. Adding an index or another table to the write path raises it.
- **Merging.** Each field of an item remembers when it last changed and the latest change wins, so
  ticking an item never undoes a rename. The server corrects for devices with a wrong clock.
- **Limits.** `src/shared/limits.ts` has them all, and the server enforces them.
- **Slowing down.** `PACE` in `wrangler.jsonc` tells every device to send changes in batches
  (`batch`) or sync only when opened (`open`).
