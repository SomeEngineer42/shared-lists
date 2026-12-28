# Listfellow

A free list app for sharing shopping lists and to-dos. Everyone in a group sees changes as they
happen, and lists keep working offline.

What works today, on the web:

- Groups such as "Home", each with any number of lists, shared by invite link or QR code
- Live sync, offline changes that sync later, and undo for deletions
- Automatic categories, quantities ("2 lb pasta") and notes. A category someone picks is remembered
  for that item name.
- Stores with their aisles and walking order. A shopping list set to a store sorts itself the way
  people walk it, and an aisle someone sets for a category or an item is remembered for the group.
- Sign in with Google to see the same lists on every device, or start without an account and sign in
  later. Lists already on the device are kept.
- Download everything the app holds about you, or delete your account, with or without signing in
- Someone removed from a group keeps a private copy of its lists
- Home Assistant shows the lists as to-do lists, so they work with its dashboards, voice commands and
  automations. [How to connect it](docs/home-assistant.md)
- Owners and members: only owners invite unless they allow members to, and only owners remove people

Not built yet: Sign in with Apple, and the Android and iPhone apps.
Without an account, clearing the browser's data loses access to the lists on that device.

## Run it

Needs Node 26. With nvm, `nvm use` picks it.

```sh
npm install
npm start        # http://localhost:8787
npm run check    # types
npm run lint     # likely mistakes; warnings count as errors
npm test         # server, sync, categories and quantities
npm run e2e      # two people using the app in Chrome
```

The tests for Home Assistant need Python 3.14. They run it against a local copy of the service:

```sh
npm run build
pip install -r test/home_assistant/requirements.txt
pytest -n 3
ruff check . && ruff format --check .   # likely mistakes and layout
ty check                                # types
```

## Put it online

It runs on Cloudflare's free plan. This publishes it at `shared-lists.<your account>.workers.dev`
(the Worker keeps the name from before the app was called Listfellow, see `wrangler.jsonc`):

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

[docs/sharing-rules.md](docs/sharing-rules.md) lists what happens in every sharing, leaving and deleting
case. Keep it in step with the code.

- `src/web` is the app (Preact). It keeps a full copy of each group and a queue of unsent changes on
  the device, and shows one applied on top of the other.
- `src/server` is a Cloudflare Worker. Each group is a Durable Object with its own small database,
  which sleeps while nobody uses it.
- Each account is a Durable Object too. It holds the name, the email address, the browsers that are
  signed in, and the person's membership of each group, but no lists. Using a list never touches it.
- `src/shared` is used by both: the messages, the limits, how changes merge, and the category words.

### Stores and aisles

- The code calls a store a *shop*, because `store.ts` is where the app keeps its state.
- `src/shared/layout.ts` works out the walking order. A shop only stores what people arranged by hand;
  a new aisle goes next to the closest number, so nobody has to arrange every one.
- Each aisle is a record of its own (`places`), so two people filling in a store don't overwrite each
  other. The walking order is one field, and the last person to change it wins.
- Groups made before this existed get the new tables the first time they are used (the constructor of
  `Group`). A device whose copy has no shops fetches the whole group once.

### Export and deletion

- The export is a zip file built on the device (`src/web/export.ts`): a CSV file for each list, and
  `everything.json`. Other people's items are in it, because the person can see them, but not their
  names. Items deleted in the last 30 days and the times used for merging changes are left out.
- Deleting an account leaves each group, the same way as leaving it by hand. A group nobody else uses
  is deleted. A shared one keeps its items without the person's name, and gets a new owner if it lost
  its last one. The account goes last, so a deletion that fails halfway can be tried again.
- The person's other devices learn about it from `deleted` in the account answer and remove their
  copies.
- Cloudflare can restore a Durable Object's database to any point in the
  [past 30 days](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/), so a
  privacy policy should say that deleted data may stay in backups that long.

### Copies for removed people

- When an owner removes someone, `removeMember` first copies the lists into a new group with only that
  person in it. Its id is derived from the old group and member ids, and the same token opens it, so
  every device they have finds the same copy, even if the old group is gone by then.
- A copy costs a written row for each list, item, remembered category, store and aisle, hence the daily limit.

### Health of the live service

- The service counts requests, saved changes, daily visits, refusals and errors (`src/server/metrics.ts`),
  and the app reports when it crashes (`src/web/problems.ts`). None of it says who did something or what
  is on a list: no ids, names, texts or addresses. Cloudflare keeps it for three months.
- Cloudflare's own logs stay off, because they would keep IP addresses and people's tokens.
- [The health check](.claude/skills/health/SKILL.md) is a skill for Claude. It tries the live service,
  reads those counts and Cloudflare's numbers, and compares use with the limits of the free plan.

### Home Assistant

- `custom_components/listfellow` is the integration. It has to be there, next to `hacs.json`, for
  Home Assistant's Marketplace to find it. `api.py` talks to the service and knows nothing about Home
  Assistant, and `todo.py` shows each list.
- It joins with an invite link like a person does, but with `automatic: true`. Such a member can use
  the lists and nothing else, and never counts as a person in the group.
- It sends what someone typed or said as `typed`, and the server finds the amount and the category
  (`readItem` in `group.ts`), so those rules exist only once.
- It stays connected. Pings and sleeping groups cost nothing, so one costs a few requests a day.
- **To publish a new version**, raise `version` in `manifest.json` and make a GitHub release with that
  version as its tag. Home Assistant offers people the latest release, not every change to this
  repository. An installed version may be old, so the server has to keep understanding it.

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

## License

[MIT](LICENSE)
