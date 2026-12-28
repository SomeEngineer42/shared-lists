// Runs the built app on a local copy of the service and uses it as two people would.
// Set CHROME to the path of a Chrome or Chromium if it isn't in the usual place.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

const PORT = 8799;
const URL = `http://localhost:${PORT}`;
const SHOTS = "e2e/shots";
mkdirSync(SHOTS, { recursive: true });

// Stands in for Google. Everyone who signs in is the person named in `googlePerson`.
const GOOGLE_PORT = 8798;
let googlePerson;
const nonces = new Map();
const google = createServer(async (request, response) => {
  const url = new globalThis.URL(request.url, `http://localhost:${GOOGLE_PORT}`);
  if (url.pathname === "/o/oauth2/v2/auth") {
    const code = `code-${nonces.size}`;
    nonces.set(code, url.searchParams.get("nonce"));
    const back = new globalThis.URL(url.searchParams.get("redirect_uri"));
    back.search = new URLSearchParams({ code, state: url.searchParams.get("state") });
    return response.writeHead(302, { Location: back.href }).end();
  }
  let body = "";
  for await (const chunk of request) body += chunk;
  const claims = {
    iss: "https://accounts.google.com",
    aud: "e2e-client",
    exp: Date.now() / 1000 + 60,
    nonce: nonces.get(new URLSearchParams(body).get("code")),
    ...googlePerson,
  };
  const token = `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.x`;
  response.setHeader("Content-Type", "application/json");
  response.end(JSON.stringify({ id_token: token }));
}).listen(GOOGLE_PORT);

// Everyone in this test has the same address, so the limit per address would get in the way.
const CONFIG = "wrangler.e2e.jsonc";
const config = readFileSync("wrangler.jsonc", "utf8");
assert.match(config, /"limit": 120,/);
writeFileSync(CONFIG, config.replace('"limit": 120,', '"limit": 10000,'));

const data = mkdtempSync(join(tmpdir(), "listfellow-"));
const server = spawn(
  "npx",
  [
    "wrangler",
    "dev",
    "--config",
    CONFIG,
    "--port",
    PORT,
    "--persist-to",
    data,
    "--show-interactive-dev-session=false",
    "--var",
    "GOOGLE_CLIENT_ID:e2e-client",
    "GOOGLE_CLIENT_SECRET:e2e-secret",
    `GOOGLE_TEST_SERVER:http://localhost:${GOOGLE_PORT}`,
  ],
  { stdio: ["ignore", "pipe", "pipe"], detached: true },
);
let log = "";
for (const stream of [server.stdout, server.stderr]) stream.on("data", (d) => (log += d));

const step = async (name, action) => {
  await action();
  console.log(`✓ ${name}`);
};

async function ready() {
  for (let i = 0; i < 100; i++) {
    if (await fetch(URL).then((r) => r.ok, () => false)) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error("The server didn't start");
}

let browser;
try {
  await ready();
  browser = await chromium.launch(
    process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chrome" },
  );
  const person = async (options = {}) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 760 }, ...options });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on("pageerror", (e) => problems.push(e.message));
    page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
    return { context, page };
  };
  const problems = [];
  const ana = await person();
  const ben = await person({ colorScheme: "dark" });
  const item = (page, text) => page.locator(".items li", { hasText: text });
  const add = async (page, text) => {
    await page.getByLabel("Add an item").fill(text);
    await page.keyboard.press("Enter");
  };
  let link;

  await step("Ana starts and gets two lists", async () => {
    await ana.page.goto(URL);
    await ana.page.screenshot({ path: `${SHOTS}/1-welcome.png` });
    await ana.page.getByRole("button", { name: "Start without an account" }).click();
    await ana.page.getByLabel("Your name").fill("Ana");
    await ana.page.getByRole("button", { name: "Start my lists" }).click();
    await ana.page.getByRole("link", { name: "Shopping" }).waitFor();
    await ana.page.getByRole("link", { name: "To-do" }).waitFor();
  });

  await step("A crash is reported without its message", async () => {
    const report = ana.page.waitForRequest((r) => r.url().endsWith("/api/problem"));
    // Fails inside the app's own code, which is where the report has to point.
    await ana.page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get() {
          delete document.visibilityState;
          throw new TypeError("Secret present");
        },
      });
      dispatchEvent(new Event("online"));
    });
    const { name, place, ...rest } = JSON.parse((await report).postData());
    assert.equal(name, "TypeError");
    assert.match(place, /^index-[\w-]+\.js:\d+:\d+$/);
    assert.deepEqual(rest, {});
    assert.equal((await (await report).response()).status(), 200);
    assert.deepEqual(problems.splice(0), ["Secret present"]);
  });

  await step("Ana invites Ben with a link", async () => {
    await ana.page.getByRole("link", { name: "Share" }).click();
    await ana.page.getByRole("button", { name: "Get an invite link" }).click();
    link = await ana.page.getByLabel("Invite link").inputValue();
    await ben.page.goto(link);
    await ben.page.getByRole("heading", { name: "Join Home" }).waitFor();
    await ben.page.getByLabel("Your name").fill("Ben");
    await ben.page.screenshot({ path: `${SHOTS}/2-join.png` });
    await ben.page.getByRole("button", { name: "Join" }).click();
    await ana.page.locator(".members").getByText("Ben").waitFor();
    await ana.page.screenshot({ path: `${SHOTS}/3-group.png`, fullPage: true });
  });

  await step("Items are sorted and appear for the other person live", async () => {
    await ana.page.getByRole("link", { name: "My lists" }).click();
    await ana.page.getByRole("link", { name: "Shopping" }).click();
    await ben.page.getByRole("link", { name: "Shopping" }).click();
    for (const text of ["2 lb pasta", "Milk", "6 bananas", "Birthday present"]) {
      await add(ana.page, text);
    }
    await item(ben.page, "pasta").getByText("2 lb").waitFor();
    // The last one added. Until it arrives, its heading is missing.
    await item(ben.page, "Birthday present").waitFor();
    const headings = await ben.page.locator(".category h2").allTextContents();
    assert.deepEqual(headings, [
      "Fruit and vegetables",
      "Dairy and eggs",
      "Pasta, rice and grains",
      "Other",
    ]);
  });

  await step("A chosen category is remembered for everyone", async () => {
    await item(ben.page, "Birthday present").getByRole("button").click();
    await ben.page.getByLabel("Category").selectOption("household");
    await ben.page.getByLabel("Note").fill("Something for the garden");
    await ben.page.screenshot({ path: `${SHOTS}/4-edit.png` });
    await ben.page.getByRole("button", { name: "Save" }).click();
    await item(ana.page, "Something for the garden").waitFor();
    await add(ana.page, "birthday presents");
    await ana.page.locator('[aria-label="Household"] li').nth(1).waitFor();
  });

  await step("Ticking an item shows for the other person", async () => {
    await item(ben.page, "Milk").getByRole("checkbox").click();
    await ana.page.getByText("Completed (1)").waitFor();
    await ana.page.screenshot({ path: `${SHOTS}/5-list.png` });
    await ben.page.getByText("Completed (1)").click();
    await ben.page.screenshot({ path: `${SHOTS}/6-list-dark.png` });
  });

  await step("Adding something that is checked off brings it back", async () => {
    const count = await ben.page.locator(".items li").count();
    await add(ana.page, "milk");
    await ben.page.locator(".category", { has: item(ben.page, "Milk") }).waitFor();
    assert.equal(await ben.page.locator(".items li").count(), count);
    await item(ben.page, "Milk").getByRole("checkbox").click();
    await ana.page.getByText("Completed (1)").waitFor();
    // The section opens closed again, as it was gone in between.
    await ben.page.getByText("Completed (1)").click();
  });

  await step("Changes made offline survive a restart and sync later", async () => {
    await ben.page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await ben.page.waitForFunction(() =>
      caches.keys().then((keys) => Promise.all(keys.map((k) => caches.open(k).then((c) => c.keys()))))
        .then((files) => files.flat().length >= 7),
    );
    await ben.context.setOffline(true);
    await add(ben.page, "Coffee");
    await item(ben.page, "bananas").getByRole("checkbox").click();
    await ben.page.reload();
    await item(ben.page, "Coffee").waitFor();
    await ben.page.getByText("Your changes are saved here").waitFor();
    await ben.page.screenshot({ path: `${SHOTS}/7-offline.png` });
    await add(ana.page, "Bread");
    assert.equal(await item(ana.page, "Coffee").count(), 0);
    await ben.context.setOffline(false);
    await item(ana.page, "Coffee").waitFor();
    await ana.page.getByText("Completed (2)").waitFor();
    await item(ben.page, "Bread").waitFor();
  });

  await step("Deleting can be undone", async () => {
    await item(ana.page, "Bread").getByRole("button").click();
    await ana.page.getByRole("button", { name: "Delete" }).click();
    await item(ben.page, "Bread").waitFor({ state: "detached" });
    await ana.page.getByRole("button", { name: "Undo" }).click();
    await item(ben.page, "Bread").waitFor();

    await ana.page.getByLabel("List options").click();
    await ana.page.getByRole("dialog").waitFor();
    await ana.page.screenshot({ path: `${SHOTS}/8-options.png` });
    await ana.page.getByRole("button", { name: "Delete this list" }).click();
    await ben.page.getByText("That list isn’t on this device").waitFor();
    await ana.page.getByRole("button", { name: "Undo" }).click();
    await item(ben.page, "Bread").waitFor();
    await ana.page.screenshot({ path: `${SHOTS}/9-home.png` });
  });

  await step("A list follows the aisles of a store", async () => {
    const { page } = ana;
    const headings = (p) => p.locator(".category h2").allTextContents();
    await page.getByRole("link", { name: "Shopping" }).click();
    await page.getByRole("button", { name: "Sort by the aisles in your store" }).click();
    await page.getByLabel("Store name").fill("Corner Market");
    await page.getByRole("dialog").getByRole("button", { name: "Add" }).click();
    await page.getByRole("heading", { name: "Corner Market" }).waitFor();
    await page.getByRole("textbox", { name: "Pasta, rice and grains" }).fill("aisle 7");
    // Enter goes to the next category.
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    await page.getByRole("textbox", { name: "Drinks" }).fill("3");
    await page.getByRole("textbox", { name: "Household" }).fill("12");
    await page.getByRole("textbox", { name: "Household" }).blur();
    await page.screenshot({ path: `${SHOTS}/19-aisles.png` });

    const stopNames = () =>
      page.locator(".walk .name").evaluateAll((names) => names.map((n) => n.firstChild.textContent));
    const names = await stopNames();
    assert.deepEqual(names.filter((n) => n.startsWith("Aisle")), ["Aisle 3", "Aisle 7", "Aisle 12"]);
    const handle = (name) => page.getByRole("button", { name: `Move ${name}`, exact: true });

    // Drags dairy to the end, which is below the edge of the screen, so the page has to scroll.
    await handle("Dairy and eggs").evaluate((el) => el.scrollIntoView({ block: "center" }));
    const box = await handle("Dairy and eggs").boundingBox();
    const x = box.x + box.width / 2;
    await page.mouse.move(x, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(x, box.y + 150, { steps: 5 });
    await page.waitForTimeout(200);
    await page.screenshot({ path: `${SHOTS}/20-dragging.png` });
    await page.mouse.move(x, 755, { steps: 5 });
    await page.waitForFunction(() => {
      const [dragged, last] = [document.querySelector(".dragged"), document.querySelector(".walk > :last-child")];
      return dragged.getBoundingClientRect().bottom > last.getBoundingClientRect().bottom;
    });
    await page.mouse.up();
    assert.equal((await stopNames()).at(-1), "Dairy and eggs");

    await handle("Aisle 12").focus();
    for (const key of ["ArrowUp", "ArrowUp", "ArrowDown"]) {
      await page.keyboard.press(key);
      await page.waitForTimeout(50);
    }
    const at = async (name) => (await stopNames()).indexOf(name);
    assert.ok((await at("Aisle 12")) < (await at("Aisle 7")));
    assert.ok(await handle("Aisle 12").evaluate((el) => el === document.activeElement));

    await page.getByLabel("Back to the list").click();
    await item(page, "Coffee").waitFor();
    // Coffee is a drink, and milk and bananas are ticked off.
    assert.deepEqual(await headings(page), ["Bakery", "Aisle 3", "Aisle 12", "Aisle 7"]);

    // While shopping, someone finds that one thing is somewhere else.
    await ben.page.getByRole("link", { name: "Edit aisles" }).waitFor();
    await item(ben.page, "pasta").getByRole("button").click();
    assert.equal(await ben.page.getByLabel("Aisle at Corner Market").inputValue(), "7");
    await ben.page.getByLabel("Aisle at Corner Market").fill("9");
    assert.ok(await ben.page.getByLabel("Only Pasta").isChecked());
    await ben.page.getByLabel("Aisle at Corner Market").scrollIntoViewIfNeeded();
    await ben.page.screenshot({ path: `${SHOTS}/21-item-aisle.png` });
    await ben.page.getByRole("button", { name: "Save" }).click();
    await page.locator('[aria-label="Aisle 9"]', { hasText: "Pasta" }).waitFor();
    await add(page, "Rice");
    await page.locator('[aria-label="Aisle 7"]', { hasText: "Rice" }).waitFor();
    // An aisle for something without one counts for its whole category.
    await item(ben.page, "Bread").getByRole("button").click();
    await ben.page.getByLabel("Aisle at Corner Market").fill("Back wall");
    assert.ok(await ben.page.getByLabel("Everything in Bakery").isChecked());
    await ben.page.getByRole("button", { name: "Save" }).click();
    await page.locator('[aria-label="Back wall"]', { hasText: "Bread" }).waitFor();
    await page.screenshot({ path: `${SHOTS}/22-list-by-aisle.png` });
    await ben.page.screenshot({ path: `${SHOTS}/23-list-by-aisle-dark.png` });
    await page.getByRole("link", { name: "Edit aisles" }).click();
    await page.screenshot({ path: `${SHOTS}/24-store.png`, fullPage: true });

    // Going back in the browser must not lose what was just typed.
    await page.getByRole("textbox", { name: "Frozen" }).fill("15");
    await page.goBack();
    await page.goForward();
    assert.equal(await page.getByRole("textbox", { name: "Frozen" }).inputValue(), "15");

    await page.getByRole("button", { name: "Delete this store" }).click();
    await page.locator('[aria-label="Bakery"]').waitFor();
    await page.getByRole("button", { name: "Undo" }).click();
    await page.locator('[aria-label="Back wall"]').waitFor();
    await ben.page.getByLabel("Store").selectOption("No store");
    await page.locator('[aria-label="Bakery"]').waitFor();
    await ben.page.getByLabel("Store").selectOption("Corner Market");
    await page.locator('[aria-label="Back wall"]').waitFor();
    await page.getByRole("link", { name: "My lists" }).click();
  });

  await step("Two open tabs stay the same", async () => {
    const second = await ana.context.newPage();
    await second.goto(URL);
    await second.getByRole("link", { name: "To-do" }).click();
    await ana.page.getByRole("link", { name: "To-do" }).click();
    await add(second, "2 week checkup for the cat");
    await item(ana.page, "2 week checkup for the cat").waitFor();
    assert.equal(await ana.page.locator(".category h2").count(), 0);
    await second.close();
  });

  const removeBen = async () => {
    await ana.page.goto(URL);
    await ana.page.getByRole("link", { name: "2 people" }).click();
    await ana.page.getByRole("button", { name: "Ben" }).click();
    await ana.page.screenshot({ path: `${SHOTS}/17-remove.png` });
    await ana.page.getByRole("button", { name: "Remove from group" }).click();
    await ana.page.locator(".members").getByText("Ben").waitFor({ state: "detached" });
  };
  const comeBack = async () => {
    await ana.page.getByRole("button", { name: "Get an invite link" }).click();
    await ben.page.goto(await ana.page.getByLabel("Invite link").inputValue());
    await ben.page.getByRole("button", { name: "Join" }).click();
    await ben.page.getByRole("link", { name: "2 people" }).waitFor();
  };
  const groupsOf = (page) => page.locator(".group h2").allTextContents();

  await step("A removed person loses access at once and keeps a private copy", async () => {
    await ben.page.goto(URL);
    await ben.page.getByRole("link", { name: "Shopping" }).click();
    await item(ben.page, "Coffee").waitFor();
    await removeBen();
    await ben.page.getByText("You were removed from Home").waitFor();
    // The list that was open stays open, now from the copy.
    await item(ben.page, "Coffee").waitFor();
    await ben.page.getByRole("link", { name: "My lists" }).click();
    await ben.page.getByRole("heading", { name: "Home (copy)" }).waitFor();
    await ben.page.screenshot({ path: `${SHOTS}/18-copy.png` });
    assert.deepEqual(await groupsOf(ben.page), ["Home (copy)"]);
    const late = await person();
    await late.page.goto(link);
    await late.page.getByText("expired or was cancelled").waitFor();
  });

  await step("Coming back replaces a copy that wasn't used", async () => {
    await comeBack();
    await ben.page.getByRole("heading", { name: "Home (copy)" }).waitFor({ state: "detached" });
    assert.deepEqual(await groupsOf(ben.page), ["Home"]);
  });

  await step("Changes made offline before the removal end up in the copy, which then stays", async () => {
    await ben.page.getByRole("link", { name: "Shopping" }).click();
    await item(ben.page, "Coffee").waitFor();
    await ben.context.setOffline(true);
    await add(ben.page, "Honey");
    await removeBen();
    await ben.context.setOffline(false);
    await ben.page.getByText("You were removed from Home").waitFor();
    await item(ben.page, "Honey").waitFor();
    await ana.page.getByRole("link", { name: "My lists" }).click();
    await ana.page.getByRole("link", { name: "Shopping" }).click();
    await item(ana.page, "Coffee").waitFor();
    assert.equal(await item(ana.page, "Honey").count(), 0);
    await ana.page.goto(URL);
    await ana.page.getByRole("link", { name: "Share" }).click();
    await comeBack();
    await ben.page.waitForTimeout(500);
    assert.deepEqual((await groupsOf(ben.page)).sort(), ["Home", "Home (copy)"]);
    await ben.page.reload();
    await ben.page.locator(".group", { hasText: "Home (copy)" }).getByRole("link", { name: "Shopping" }).click();
    await item(ben.page, "Honey").waitFor();
    // The rest of the test expects Ana to be alone.
    await removeBen();
  });

  const signIn = (page) => page.getByRole("link", { name: "Continue with Google" }).click();
  const cy = { sub: "cy-1", given_name: "Cy", email: "cy@example.com" };
  const phone = await person();
  const laptop = await person({ viewport: { width: 1000, height: 760 }, colorScheme: "dark" });

  await step("A new person signs in with Google and has lists at once", async () => {
    googlePerson = cy;
    await phone.page.goto(URL);
    await phone.page.getByRole("link", { name: "Continue with Google" }).waitFor();
    await phone.page.screenshot({ path: `${SHOTS}/10-google.png` });
    await signIn(phone.page);
    await phone.page.getByRole("link", { name: "Shopping" }).click();
    await add(phone.page, "Eggs");
  });

  await step("The same lists open on another device", async () => {
    await laptop.page.goto(URL);
    await signIn(laptop.page);
    await laptop.page.getByRole("link", { name: "Shopping" }).click();
    await item(laptop.page, "Eggs").waitFor();
    assert.equal(await laptop.page.evaluate(() => JSON.parse(localStorage.groups).length), 1);
  });

  await step("Lists made without an account are kept when signing in", async () => {
    googlePerson = { sub: "ana-1", given_name: "Ana", email: "ana@example.com" };
    await ana.page.goto(URL);
    await ana.page.getByRole("link", { name: "Sign in" }).click();
    await ana.page.screenshot({ path: `${SHOTS}/11-sign-in.png` });
    await signIn(ana.page);
    await ana.page.getByRole("link", { name: "Account" }).waitFor();
    await ana.page.getByRole("link", { name: "Shopping" }).waitFor();
    await ana.page.screenshot({ path: `${SHOTS}/12-home-signed-in.png` });
    const again = await person();
    await again.page.goto(URL);
    await signIn(again.page);
    await again.page.getByRole("link", { name: "Shopping" }).click();
    await item(again.page, "Coffee").waitFor();
    await again.context.close();
  });

  await step("Signing in on an invite leads back to it, and a double membership becomes one", async () => {
    await ana.page.getByRole("link", { name: "Share" }).click();
    await ana.page.getByRole("button", { name: "Get an invite link" }).click();
    link = await ana.page.getByLabel("Invite link").inputValue();
    const tablet = await person();
    await tablet.page.goto(link);
    await tablet.page.getByLabel("Your name").fill("Cy tablet");
    await tablet.page.getByRole("button", { name: "Join" }).click();
    await tablet.page.getByRole("link", { name: "2 people" }).waitFor();

    googlePerson = cy;
    await phone.page.goto(link);
    await phone.page.getByRole("button", { name: "Join" }).click();
    await phone.page.getByRole("link", { name: "3 people" }).waitFor();

    const guest = await person();
    googlePerson = { sub: "di-1", given_name: "Di", email: "di@example.com" };
    await guest.page.goto(link);
    await guest.page.getByRole("link", { name: "Continue with Google" }).waitFor();
    await guest.page.screenshot({ path: `${SHOTS}/13-join.png` });
    await signIn(guest.page);
    await guest.page.getByRole("heading", { name: "Join Home" }).waitFor();
    assert.equal(await guest.page.getByLabel("Your name").inputValue(), "Di");

    googlePerson = cy;
    await tablet.page.getByRole("link", { name: "Sign in" }).click();
    await signIn(tablet.page);
    await tablet.page.getByRole("link", { name: "2 people" }).waitFor();
    await ana.page.locator(".members").getByText("Cy tablet").waitFor({ state: "detached" });
    assert.equal(await tablet.page.locator(".group").count(), 2);
  });

  await step("Home Assistant shows as connected, not as a person, and can be disconnected", async () => {
    const guide = ana.page.getByRole("link", { name: "See how to connect it" });
    await guide.waitFor();
    const [groupId, invite] = link.split("#")[1].split(".");
    const joined = await fetch(`${URL}/api/groups/${groupId}/join`, {
      method: "POST",
      body: JSON.stringify({ invite, memberName: "Home Assistant", automatic: true }),
    });
    assert.equal(joined.status, 201);
    await ana.page.getByRole("button", { name: "Home Assistant Connected" }).click();
    await guide.waitFor({ state: "detached" });
    await phone.page.getByRole("link", { name: "2 people" }).waitFor();
    await ana.page.screenshot({ path: `${SHOTS}/20-home-assistant.png` });
    await ana.page.getByRole("dialog").getByRole("button", { name: "Disconnect" }).click();
    await guide.waitFor();
  });

  await step("Leaving a group on one device removes it on the others", async () => {
    await phone.page.getByRole("link", { name: "2 people" }).click();
    await phone.page.getByRole("button", { name: "Leave this group" }).click();
    await phone.page.getByRole("dialog").getByRole("button", { name: "Leave" }).click();
    await phone.page.getByRole("heading", { name: "My lists" }).waitFor();
    await laptop.page.goto(URL);
    await laptop.page.getByRole("link", { name: "Shopping" }).waitFor();
    await laptop.page.waitForTimeout(500);
    assert.equal(await laptop.page.locator(".group").count(), 1);
  });

  await step("Someone removed while using two devices has one copy on both", async () => {
    await ana.page.goto(URL);
    await ana.page.getByRole("link", { name: "Share" }).click();
    await ana.page.getByRole("button", { name: "Get an invite link" }).click();
    await phone.page.goto(await ana.page.getByLabel("Invite link").inputValue());
    await phone.page.getByRole("button", { name: "Join" }).click();
    await phone.page.getByRole("link", { name: "2 people" }).waitFor();
    await laptop.page.goto(URL);
    await laptop.page.locator(".group", { hasText: "2 people" }).getByRole("link", { name: "Shopping" }).click();
    await item(laptop.page, "Coffee").waitFor();
    await laptop.context.setOffline(true);
    await add(laptop.page, "Tea");
    await ana.page.getByRole("button", { name: "Cy" }).click();
    await ana.page.getByRole("button", { name: "Remove from group" }).click();
    const copy = phone.page.locator(".group", { hasText: "Home (copy)" });
    await copy.waitFor();
    await laptop.context.setOffline(false);
    await copy.getByRole("link", { name: "Shopping" }).click();
    await item(phone.page, "Tea").waitFor();
    await item(laptop.page, "Tea").waitFor();
    for (const { page } of [phone, laptop]) {
      await page.goto(URL);
      await page.getByRole("heading", { name: "Home (copy)" }).waitFor();
      assert.deepEqual((await groupsOf(page)).sort(), ["Home", "Home (copy)"]);
    }
    await copy.getByRole("link", { name: "Share" }).click();
    await phone.page.getByRole("button", { name: "Delete this group" }).click();
    await phone.page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
    await laptop.page.getByRole("heading", { name: "Home (copy)" }).waitFor({ state: "detached" });
  });

  await step("A group deleted while another device was offline goes away there too", async () => {
    await phone.page.goto(URL);
    await phone.page.getByRole("button", { name: "New group" }).click();
    await phone.page.getByLabel("Group name").fill("Picnic");
    await phone.page.getByRole("button", { name: "Create group" }).click();
    const picnic = phone.page.locator(".group", { hasText: "Picnic" });
    await picnic.waitFor();
    // The device that is offline has just checked the account, so it won't do that again by itself.
    await laptop.page.waitForTimeout(500);
    await laptop.page.goto(URL);
    await laptop.page.getByRole("heading", { name: "Picnic" }).waitFor();
    await laptop.page.waitForTimeout(500);
    await laptop.context.setOffline(true);
    await picnic.getByRole("link", { name: "Share" }).click();
    await phone.page.getByRole("button", { name: "Delete this group" }).click();
    await phone.page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
    await phone.page.getByRole("heading", { name: "My lists" }).waitFor();
    await laptop.page.getByText("You’re offline").waitFor();
    await laptop.context.setOffline(false);
    await laptop.page.getByRole("heading", { name: "Picnic" }).waitFor({ state: "detached" });
  });

  await step("Signing out clears the device, and signing in brings the lists back", async () => {
    await laptop.page.getByRole("link", { name: "Account" }).click();
    await laptop.page.getByText("cy@example.com").waitFor();
    await laptop.page.screenshot({ path: `${SHOTS}/14-account.png` });
    await laptop.page.getByRole("button", { name: "Sign out" }).click();
    await laptop.page.getByRole("dialog").getByRole("button", { name: "Sign out" }).click();
    await laptop.page.getByRole("link", { name: "Continue with Google" }).waitFor();
    const keys = await laptop.page.evaluate(() => Object.keys(localStorage).sort());
    assert.deepEqual(keys, ["groups", "my-name"]);
    await signIn(laptop.page);
    await laptop.page.getByRole("link", { name: "Shopping" }).click();
    await item(laptop.page, "Eggs").waitFor();
  });

  const download = async (page) => {
    const waiting = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download my data" }).first().click();
    const file = await waiting;
    assert.match(file.suggestedFilename(), /^listfellow-\d{4}-\d\d-\d\d\.zip$/);
    const text = readFileSync(await file.path(), "utf8");
    // The archive isn't compressed, so the JSON file can be read straight from it. The bytes before it
    // can contain a "{" too, as part of a checksum.
    const start = text.indexOf('{\n  "');
    return { text, data: JSON.parse(text.slice(start, text.indexOf("\n}", start) + 2)) };
  };

  await step("Everything can be downloaded, also offline", async () => {
    await laptop.page.goto(URL);
    await laptop.page.getByRole("link", { name: "Account" }).click();
    const { text, data } = await download(laptop.page);
    assert.equal(data.complete, true);
    assert.equal(data.account.email, "cy@example.com");
    assert.ok(data.account.created && data.groups[0].joined);
    assert.equal(data.groups[0].lists[0].items[0].text, "Eggs");
    assert.ok(text.includes("Eggs,,,Dairy and eggs,,no,you"));
    await laptop.context.setOffline(true);
    await laptop.page.waitForTimeout(300);
    const offline = await download(laptop.page);
    assert.equal(offline.data.complete, false);
    assert.equal(offline.data.groups[0].lists[0].items[0].text, "Eggs");
    await laptop.page.getByText("Downloaded what’s on this device").waitFor();
    await laptop.context.setOffline(false);
  });

  await step("Deleting an account leaves shared lists to the others and clears every device", async () => {
    // Cy shares a second group with Di, who has no account, and is its only owner.
    const di = await person();
    await phone.page.goto(URL);
    await phone.page.getByRole("button", { name: "New group" }).click();
    await phone.page.getByLabel("Group name").fill("Cabin trip");
    await phone.page.getByRole("button", { name: "Create group" }).click();
    await phone.page.locator(".group", { hasText: "Cabin trip" }).getByRole("button", { name: "New list" }).click();
    await phone.page.getByLabel("List name").fill("Packing");
    await phone.page.getByRole("button", { name: "Add", exact: true }).click();
    await add(phone.page, "Torch");
    await phone.page.getByRole("link", { name: "My lists" }).click();
    await phone.page.locator(".group", { hasText: "Cabin trip" }).getByRole("link", { name: "Share" }).click();
    await phone.page.getByRole("button", { name: "Get an invite link" }).click();
    await di.page.goto(await phone.page.getByLabel("Invite link").inputValue());
    await di.page.getByLabel("Your name").fill("Di");
    await di.page.getByRole("button", { name: "Join" }).click();
    await di.page.getByRole("link", { name: "2 people" }).waitFor();
    await laptop.page.goto(URL);
    await laptop.page.getByRole("link", { name: "Packing" }).waitFor();

    await phone.page.goto(`${URL}/account`);
    await phone.page.screenshot({ path: `${SHOTS}/15-your-data.png` });
    await phone.page.getByRole("button", { name: "Delete my account" }).click();
    const dialog = phone.page.getByRole("dialog");
    await dialog.getByText("Only you use Home").waitFor();
    await dialog.getByText("You share Cabin trip").waitFor();
    await dialog.getByText("You’re the only owner of Cabin trip").waitFor();
    await phone.page.screenshot({ path: `${SHOTS}/16-delete.png` });
    await dialog.getByRole("button", { name: "Delete my account" }).click();
    await phone.page.getByText("Your account was deleted").waitFor();
    await phone.page.getByRole("link", { name: "Continue with Google" }).waitFor();
    assert.deepEqual(await phone.page.evaluate(() => Object.keys(localStorage)), []);

    await di.page.getByRole("link", { name: "Share" }).click();
    await di.page.locator(".members", { hasText: "Di (you)" }).getByText("Owner").waitFor();
    assert.equal(await di.page.locator(".members li").count(), 1);
    await di.page.getByRole("link", { name: "My lists" }).click();
    await di.page.getByRole("link", { name: "Packing" }).click();
    await item(di.page, "Torch").waitFor();
    await laptop.page.goto(URL);
    await laptop.page.getByRole("link", { name: "Continue with Google" }).waitFor();
    assert.equal(await laptop.page.evaluate(() => JSON.parse(localStorage.groups).length), 0);

    // Di has no account, and can do the same.
    await di.page.goto(URL);
    await di.page.getByRole("link", { name: "Download or delete your data" }).click();
    const { data } = await download(di.page);
    assert.equal(data.account, null);
    assert.equal(data.groups[0].lists[0].items[0].addedBy, "unknown");
    await di.page.getByRole("button", { name: "Delete my data" }).click();
    await di.page.getByRole("dialog").getByText("Only you use Cabin trip").waitFor();
    await di.page.getByRole("dialog").getByRole("button", { name: "Delete my data" }).click();
    await di.page.getByText("Your data was deleted").waitFor();
    assert.deepEqual(await di.page.evaluate(() => Object.keys(localStorage)), []);
  });

  // Being offline and opening a dead invite are part of the test, and Chrome logs both.
  const unexpected = problems.filter((p) => !/ERR_INTERNET_DISCONNECTED|status of 410/.test(p));
  assert.deepEqual(unexpected, []);
  console.log("All steps passed");
} catch (error) {
  console.error(error);
  console.error(log.slice(-2000));
  process.exitCode = 1;
} finally {
  await browser?.close();
  google.close();
  process.kill(-server.pid);
  rmSync(CONFIG);
  rmSync(data, { recursive: true, force: true });
}
