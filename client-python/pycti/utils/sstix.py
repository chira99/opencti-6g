"""SSTIX 0.1.1 support for the STIX 2.1 import path.

SSTIX content travels inside the ``extensions`` of a STIX object, under the ID of
the SSTIX Extension Definition. The platform takes the payload as it is, checks
it and computes the identifiers itself; nothing is interpreted here.
"""

from typing import Any, Optional

# E01: SSTIX source record or assessment on a note
STIX_EXT_SSTIX_E01: str = "extension-definition--d699e5c9-f7ce-4811-9ef4-9f710bd2a58c"
# E02: SSTIX resource description on an infrastructure or an identity
STIX_EXT_SSTIX_E02: str = "extension-definition--a82eb647-b230-4c5d-ab3c-c89392c5991e"

# Property that carries ``created_by_ref`` and ``object_refs`` of an SSTIX note as
# its producer sent them, from the bundle splitter to the note import. The name has
# no ``x_`` prefix and no ``_ref`` or ``_refs`` suffix on purpose: such properties are
# read as custom fields or rewritten as references.
SSTIX_RECEIVED_KEY: str = "sstix_received"


def _get_sstix_extension(stix_object: dict, extension_id: str) -> Optional[Any]:
    extensions = stix_object.get("extensions")
    if not isinstance(extensions, dict):
        return None
    return extensions.get(extension_id)


def get_sstix_e01(stix_object: dict) -> Optional[Any]:
    """Return the SSTIX E01 payload of a STIX object.

    :param stix_object: the STIX object
    :type stix_object: dict
    :return: the E01 extension object, or None when the object has none
    :rtype: dict or None
    """
    return _get_sstix_extension(stix_object, STIX_EXT_SSTIX_E01)


def get_sstix_e02(stix_object: dict) -> Optional[Any]:
    """Return the SSTIX E02 payload of a STIX object.

    :param stix_object: the STIX object
    :type stix_object: dict
    :return: the E02 extension object, or None when the object has none
    :rtype: dict or None
    """
    return _get_sstix_extension(stix_object, STIX_EXT_SSTIX_E02)


def _received_references(stix_object: dict) -> dict:
    received = {}
    if stix_object.get("created_by_ref") is not None:
        received["created_by_ref"] = stix_object["created_by_ref"]
    if isinstance(stix_object.get("object_refs"), list):
        received["object_refs"] = list(stix_object["object_refs"])
    return received


def capture_sstix_received(stix_object: dict) -> None:
    """Keep the references of an SSTIX note as its producer sent them.

    The platform computes the ID of an SSTIX note from its ``created_by_ref`` and
    its ``object_refs``. The bundle splitter removes the references it cannot order
    (unknown types, objects missing from the bundle, circular references), so it
    calls this function first. The first captured value is kept: a note that is
    split a second time keeps the references of the first pass.

    An object without the E01 extension is left untouched.

    :param stix_object: the STIX object, modified in place
    :type stix_object: dict
    """
    if stix_object.get("type") != "note" or get_sstix_e01(stix_object) is None:
        return
    if isinstance(stix_object.get(SSTIX_RECEIVED_KEY), dict):
        return
    stix_object[SSTIX_RECEIVED_KEY] = _received_references(stix_object)


def get_sstix_note_inputs(stix_object: dict) -> dict:
    """Return the SSTIX inputs of a note for the platform.

    :param stix_object: the STIX note
    :type stix_object: dict
    :return: an empty dict when the note has no E01 extension; otherwise the E01
        extension object with ``created_by_ref`` and ``object_refs`` as received
    :rtype: dict
    """
    payload = get_sstix_e01(stix_object)
    if payload is None:
        return {}
    received = stix_object.get(SSTIX_RECEIVED_KEY)
    if not isinstance(received, dict):
        # The note did not go through the splitter: its own values are the received ones
        received = _received_references(stix_object)
    return {
        "x_sstix_e01": payload,
        "x_sstix_created_by_ref": received.get("created_by_ref"),
        "x_sstix_object_refs": received.get("object_refs", []),
    }
