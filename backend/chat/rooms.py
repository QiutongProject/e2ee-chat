"""Channel-layer group naming helpers.

Redis group names only accept ASCII letters, digits, ``-``, ``_`` and ``.``;
room ids contain ``:`` so they are normalised here.
"""


def room_group_name(room_type: str, room_id: str) -> str:
    safe = room_id.replace(":", "_").replace("/", "_")
    return f"room.{room_type}.{safe}"[:100]


def user_group_name(user_id: int) -> str:
    return f"user.{int(user_id)}"
