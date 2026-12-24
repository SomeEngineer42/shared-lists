"""Constants for Shared lists."""

import logging

DOMAIN = "shared_lists"
LOGGER = logging.getLogger(__package__)

# What Home Assistant calls its own voice assistants when it comes to which entities they can use.
ASSISTANT = "conversation"

CONF_GROUP_ID = "group_id"
CONF_LINK = "link"
CONF_MEMBER_ID = "member_id"

# How it shows up in the group's list of people.
MEMBER_NAME = "Home Assistant"


def signal_changed(entry_id: str) -> str:
    """Name the signal that is sent when anything in a group changed."""
    return f"{DOMAIN}_changed_{entry_id}"
