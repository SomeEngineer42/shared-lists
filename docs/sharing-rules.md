# Sharing rules: what happens when…

A quick reference for what the app does today. A **group** (such as "Home") holds one or more lists,
and people are members of the group. Things that aren't built yet are [at the end](#not-built-yet).

## Who can do what

| | Owner | Member |
|---|---|---|
| Add, edit, tick off and delete items and lists | Yes | Yes |
| Add, change and delete stores and their aisles, and pick a list's store | Yes | Yes |
| Invite people | Yes | Only if an owner turns on "Members can invite people" |
| Rename the group, change its settings, cancel an invite link | Yes | No |
| Remove a member | Yes | No |
| Make a member an owner | Yes | No |
| Ask to become an owner while every owner is away | No need | Yes |
| Remove another owner, or make them a member again | No | No |
| Leave | Yes | Yes |

A group can have **several owners**, and always has at least one. Whoever creates it is the first.

## Someone is removed

Only an owner can do this, and only to a member.

| Case | What happens |
|---|---|
| A member is removed | They lose access at once. They get a **private copy** of the lists as they were, named "Home (copy)", which only they can see and which they own. The items they added also stay in the group, without their name. The invite link stops working. |
| The group changes after that | The copy doesn't change, and changes to the copy don't reach the group. |
| The group has stores with aisles | The copy has them too, as they were. |
| They have several devices | Each device with the same account shows the same single copy. |
| They were offline when it happened | They see the old lists until they reconnect, and then the copy. Changes they made offline go into the copy, not the group. |
| The group has no lists | There is nothing to copy, so they get none. |
| More than 10 people are removed from one group in a day | From the 11th, people are removed without a copy. This limits what the service has to store. |
| The copy can't be made because of a fault | The person is still removed, without a copy. |
| The group is deleted later | They keep the copy. |

## Someone removed is added back

Useful after a removal by accident. An owner sends a new invite link, because the old one stopped
working.

| Case | What happens |
|---|---|
| They didn't change the copy | The copy is deleted when they join, and they just have the group again. |
| They changed the copy, or shared it | They have both. Nothing is merged, so they move what they need and delete the copy themselves. |
| The copy hadn't loaded yet on the device they join with | They have both. |
| What they were before | They come back as a new member: they count as the newest one, and the items they added earlier don't show their name. |
| They open the new link before their device has noticed the removal | They see their lists instead of the invite. Opening the link again works. |
| They are removed again | They get a new copy. |

## Someone leaves

| Case | What happens |
|---|---|
| A member, or one of several owners, leaves | The lists stay for the others and disappear from all of that person's devices. They get no copy, because they chose to go. They can download their data first. |
| The only owner leaves | One member becomes the owner: the one who has been in the group longest among those who used it in the last 60 days. If nobody did, the one who has been in it longest. The app says this first and suggests choosing someone. |
| The last person leaves | The group and its lists are deleted for good. |
| The leaver had changes that weren't sent yet | Those are lost. |
| They want to come back | They need a new invite link. |

## Someone deletes their account

| Case | What happens |
|---|---|
| Groups only they are in | Deleted for good. |
| Shared groups | The same as leaving. Items they added stay, without their name. |
| They were the only owner | The same as the only owner leaving: **one** member takes over, who can then make others owners. |
| They had a copy from being removed somewhere | Deleted too, even if they never opened it. |
| Their other devices | Signed out, and the lists are removed the next time each one connects. |
| It fails halfway | The account stays with the groups that are left. Trying again finishes it. |
| They sign in with the same Google account later | They start with a new, empty account. |
| They never had an account | "Delete my data" does the same for the groups on that device. |

## An owner isn't around

| Case | What happens |
|---|---|
| An owner stops using the app | They stay an owner, and nothing changes. Any other owner can do everything they could, except remove them. |
| Every owner has been away for 60 days | A member can ask to become an owner too. Until then everyone can keep using the lists, but nobody can remove people or change settings, and members can invite only if that was already turned on. |
| A member has asked | Everyone in the group sees it on the group's page. Owners see it on their first screen when they open the app; there are no emails or notifications yet. They have 14 days to decline. |
| Nobody declines | The member becomes an owner. The old owners stay owners too, so nothing is taken from them. |
| An owner declines | Nothing changes. That owner was in the app, so a member can ask again only after another 60 days without any owner. |
| An owner comes back but doesn't answer | The request still goes through after the 14 days. |
| Two members want to take over | One request at a time. The new owner can make the other one an owner. |
| The member who asked withdraws, leaves, is removed or is made an owner | The request ends. |

"Away" means not opening the app and not changing anything. Home Assistant is always connected, so
neither its connection nor the changes it makes count as someone being there.

## Home Assistant

It joins a group with an invite link and shows up in the group as "Home Assistant", marked as
connected. [How to connect it](home-assistant.md).

| Case | What happens |
|---|---|
| What it can do | Start lists, and see, add, change, tick off and delete items in every list of the group, for anyone who can use that Home Assistant. It can't invite, remove anyone or change settings. |
| Who can connect it | Anyone who can get an invite link. |
| Can it become an owner? | No. It never takes over, and nobody can make it one. |
| An owner disconnects it in the app | It loses access at once and gets no copy. The items it added stay. Home Assistant asks for a new invite link. |
| Someone removes it in Home Assistant | It leaves the group. If Home Assistant is offline just then, it stays in the group's list of people until an owner disconnects it. |
| The last person leaves the group | The group is deleted, even though Home Assistant was still connected. |
| Two Home Assistant systems, or several groups | Each system is connected separately, once for each group. |
| It makes more than 200 changes in a day | It is refused until midnight UTC. People have their own limit, so they aren't affected. |
| Home Assistant can't reach the service | Its lists show as unavailable, and adding something there fails with a message instead of being saved for later. |

## Invite links

| Case | What happens |
|---|---|
| How long a link works | 7 days, for anyone who has it, any number of times. A group has one link at a time. |
| What ends it early | An owner cancels it, anyone leaves or is removed (Home Assistant too), or "Members can invite people" is turned off. |
| The group is full | 50 people is the limit. The link says the group is full. |
| Someone already in the group opens it | They go to their lists. |

## Accounts and devices

| Case | What happens |
|---|---|
| Someone without an account loses their device or clears the browser | They lose access. They still show as a member until an owner removes them, and can join again by link. |
| They were the only person in the group | Nobody can open those lists again. |
| Someone joined on two devices without an account | They show up twice. Signing in on both makes them one person, an owner if either was. |
| Someone signs in on a device that already has lists | Those lists are added to the account. |
| Someone signs out | The lists disappear from that device only. Changes that weren't sent yet are lost. |
| A device isn't used for a year | It has to sign in again. The lists on it stay. |

## Two people change things at once

| Case | What happens |
|---|---|
| Two people change different things about an item, such as its name and its quantity | Both changes are kept. |
| Two people change the same thing | The later change wins, by when it was made, not when it arrived. |
| Two people fill in aisles for the same store | Both are kept, unless they set the same one. Then the later change wins. |
| Two people rearrange the walking order of a store | The later order wins as a whole. |
| Someone adds an item that is already checked off, in the app or in Home Assistant | It comes back on the list with the new amount and its old note. Nothing is added twice. |
| Someone picks another store for a list | The list is sorted for that store for everyone. |
| One deletes an item and another edits it | It stays deleted. |
| Someone deletes an item, list or store by mistake | Undo is offered for 7 seconds. After that it can't be brought back in the app. |
| A device is offline for a long time | Its changes are sent when it returns, except changes to items that were deleted more than 30 days before. |

## Limits

| Limit | What happens there |
|---|---|
| 1,000 items, lists, remembered categories, stores and aisles in a group | New ones are refused. Deleting some makes room, but only 30 days later. |
| 200 changes per person per group per day | More changes stay on the device and are sent within half an hour after midnight UTC. |
| 50 groups in an account | More groups stay on the device they were joined on. |

## Not built yet

- **Notifications.** An owner who never opens the app doesn't find out about a request to take over.
- **Merging a changed copy** back into the group after someone is added back.
- **Bringing back deleted items** after the 7 seconds.
- **Cleaning up groups nobody can open** any more.
