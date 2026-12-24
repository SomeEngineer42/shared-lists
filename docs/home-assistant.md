# Use your lists in Home Assistant

Every list in a group becomes a to-do list in Home Assistant. You can see it on a dashboard, add to
it by voice and use it in automations. Changes show up on both sides within a moment.

You need Home Assistant 2026.11 or later for these steps, because that is when it got the
Marketplace. You can do everything on your phone, in the Home Assistant app.

## 1. Install it

1. Open [Listfellow in your Marketplace](https://my.home-assistant.io/redirect/hacs_repository/?owner=SomeEngineer42&repository=shared-lists&category=integration).
   If that link doesn't open Home Assistant, go to **Settings**, **Marketplace**, **Add from link** and
   enter `https://github.com/SomeEngineer42/shared-lists`.
2. The first time, accept the notice about community projects and connect a GitHub account when it
   asks. It shows a code to enter on GitHub. Home Assistant only needs this for projects added by link.
3. Install it. If Home Assistant asks for a restart, restart it.

With an older Home Assistant (2026.3 or later) and [HACS](https://hacs.xyz), the same link works. Always
restart afterwards.

## 2. Connect a group

1. In Listfellow, open the group with **Share** (or **2 people**, for example) next to its name.
   Tap **Get an invite link**, then **Copy link**.
2. [Add Listfellow in Home Assistant](https://my.home-assistant.io/redirect/config_flow_start/?domain=listfellow),
   or go to **Settings**, **Devices & services**, **Add integration** and look for Listfellow.
3. Paste the link and tap **Submit**.

The group now shows Home Assistant in its list of people, and the lists are under **To-do lists** in
Home Assistant's menu. For another group, do this again with its link.

## Coming from version 1

Version 2 has the app's new name, and Home Assistant sees it as a different integration. So it can't update
by itself, and has to be installed again. Your lists and everything on them stay as they are.

1. In Home Assistant, go to **Settings**, **Marketplace** and open **Shared lists**.
2. Open the three-dot menu, tap **Uninstall**, then **Delete and uninstall**. Home Assistant leaves the group.
3. Install and connect it again with [the steps above](#1-install-it). Restart Home Assistant if it asks.

The lists get the same names in Home Assistant as before, so dashboards and automations keep working. If you
changed a list's entity ID, its aliases or whether voice assistants can use it, do that again.

## Use it

- **Voice:** "Add milk to groceries" or "Check off milk on my groceries list". Use the list's name. If the
  voice assistant doesn't know the list, turn it on under **Settings**, **Voice assistants**, **Expose**.
- **Amounts:** "2 lb pasta" gets its amount and category, the same as in the app. Home Assistant
  shows the amount as part of the name, so an automation or a voice command that ticks it off has to
  say "2 lb pasta" too.
- **Dashboard:** add a **To-do list** card.
- **Automations:** use the actions **Add to-do list item**, **Update to-do list item** and so on.
  For example, this adds dishwasher tablets when a counter gets low:

  ```yaml
  triggers:
    - trigger: numeric_state
      entity_id: counter.dishwasher_tablets
      below: 5
  actions:
    - action: todo.add_item
      target:
        entity_id: todo.groceries
      data:
        item: Dishwasher tablets
  ```

### Start a list by voice

If you name a list that doesn't exist, such as "Add tent pegs to the camping list", an AI assistant is told to
ask whether to start a new list called Camping. If you probably meant a list you already have, it is told to
name that one too. Say yes, and it starts the list and adds your item. Everyone in the group sees it. If you
connected several groups, it asks which one to use.

It never starts a list whose name is the same as or almost the same as one that Home Assistant already has.
This needs an AI assistant that can control Home Assistant. The built-in assistant without AI only says that it
doesn't know the list.

### When voice uses the wrong list

Home Assistant has a **Shopping list** of its own, and you may have to-do lists from other apps. If one of
them has the same or a similar name or alias as your list, such as "groceries" and "Grocery", a voice
assistant can put things on the wrong list and still say that it added them. An AI assistant does this
when the first name fails and it tries another one.

Listfellow checks for this, and offers to fix it in two places:

- **By voice, with an AI assistant:** when you use one of those names, the assistant is told to ask whether it
  should change the other list's names. Say yes, and it makes the change and then adds your item. This needs an
  AI assistant that can control Home Assistant. The built-in assistant without AI can't ask this.
- **On screen:** open the notice under **Settings**, **System**, **Repairs** and select **Submit**.

Either way, the other list loses the names that clash. If its own name clashes, it is renamed, for example to
"Home Assistant Groceries". Your list answers to those names from then on. The items on both lists stay where they
are.

To keep the names as they are, turn off Assist for one of the lists under **Settings**, **Voice assistants**,
**Expose**. You can add or remove aliases in the same place.

"Add milk to my shopping list" goes to Home Assistant's own list unless one of your lists is called that.

Good to know:

- Everyone who uses your Home Assistant can see and change every list in the group.
- Home Assistant shows items in the order they were added, not by category or aisle.
- It can make 200 changes a day in each group. An automation that adds something every few minutes
  runs into that.
- Lists are renamed and deleted in the app. You can start one there or by voice.

## Disconnect it

Delete the group under **Settings**, **Devices & services**, **Listfellow**. Home Assistant then leaves the group.
An owner can also disconnect it in the app, by tapping Home Assistant in the group's list of people.
[What happens in each case](sharing-rules.md#home-assistant)
