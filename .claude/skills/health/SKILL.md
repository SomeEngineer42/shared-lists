---
name: health
description: Checks how the live Listfellow service is doing (is it up, is anything crashing, how close is it to Cloudflare's free limits, does anything look like misuse) and explains it in plain words. Use it when someone asks about health, status, errors, usage, limits or costs of the live app, after a release, or when someone reports that the app is broken.
---

# Health of the live service

## Check

From the root of the repository:

```sh
NODE_USE_ENV_PROXY=1 node .claude/skills/health/scripts/health.mjs
```

It tries the live service by making a group and deleting it again, then reads Cloudflare's own numbers
and what the app recorded about itself. The result has these headings:

- **Act on this**: broken now, or a limit that needs a decision.
- **Could not be checked**: unknown, which is not the same as fine. Always say so in the answer.
- **Keep an eye on**: look into each one before answering, as described below.
- **Fine**, and **For context**: numbers to interpret.

If it says that Cloudflare couldn't be read, see [Access](#access).

## Look into what it finds

- **The live service doesn't work**: check whether "Rows written", "Rows read" or the requests are at
  100%. Then everything returns at midnight UTC. Otherwise compare the time of the first errors with
  the latest merges to `main`, because every merge goes live.
- **Server error**: find the place in `src/server` from its name and message.
- **App crash in a browser**: `node .claude/skills/health/scripts/where.mjs <place>` gives the line in
  the source. The name of the file changes with every version of the app, so if it doesn't match, check
  out the merge that was live at that time and try again.
- **Failed runs that Cloudflare counted**, with no server error beside them: Cloudflare stopped the
  code, such as for using too much processor time (`exceededCpu`) or memory. The status says which.
- **Google refused a sign-in**: `invalid_client` means that the secret is wrong or has expired.
- **Close to a limit**: `PACE` in `wrangler.jsonc` makes every device send less, see `src/server/pace.ts`.
  The decision is to pay for Cloudflare's $5 plan once use regularly passes 60% of a limit, which the
  check takes as 3 of the last 7 days.
- **Misuse, such as bots storing data**: many more groups made than visits, or many refusals for full
  groups, used-up changes or too many requests. The numbers say that it happens, not who does it.

## Answer

Start with one sentence: healthy, needs attention, or broken. Then only what matters, in plain words and
with numbers, and what to do about it. Leave out what is fine, except the highest use of a limit. A few
visits a day make percentages meaningless, so give counts. Don't change or deploy anything unless asked.

## Access

The check needs a Cloudflare API token that can only read analytics, and has to reach
`api.cloudflare.com`.

1. In Cloudflare, under My Profile, API Tokens, create a custom token with the permission Account,
   Account Analytics, Read, for the account that runs the service.
2. In a Claude cloud environment, allow the host `api.cloudflare.com` and save the token as a network
   secret for it. Elsewhere, set it as `CLOUDFLARE_READ_TOKEN`.
3. If the check can't tell which account to use, set `CLOUDFLARE_ACCOUNT_ID`.

Never ask for the token in a chat, and never write it or the account's id into this public repository.

## Change what is measured

`src/server/metrics.ts` describes everything that is recorded. It must never hold anything about a person
or their lists: no ids, names, texts or addresses. Cloudflare keeps it for three months.
