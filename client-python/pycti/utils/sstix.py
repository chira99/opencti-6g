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

# E03: the sstix-observation type, an observable of its own
SSTIX_OBSERVATION_TYPE: str = "sstix-observation"

# Property that carries ``created_by_ref`` and ``object_refs`` of an SSTIX note as
# its producer sent them, from the bundle splitter to the note import. The name has
# no ``x_`` prefix and no ``_ref`` or ``_refs`` suffix on purpose: such properties are
# read as custom fields or rewritten as references.
SSTIX_RECEIVED_KEY: str = "sstix_received"

# OpenCTI's own extension entry. A platform that exports an SSTIX note lists there, as
# ``platform_object_refs``, the ``object_refs`` entries that were added on that platform.
# They are links, and not part of what the producer sent.
STIX_EXT_OCTI: str = "extension-definition--ea279b3e-5c71-4632-ac08-831c66a786ba"
SSTIX_PLATFORM_REFS_KEY: str = "platform_object_refs"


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
        # Entries added on the exporting platform are not the producer's
        # (the same rule is in the platform: captureSstixReceived)
        entry = _get_sstix_extension(stix_object, STIX_EXT_OCTI)
        added = entry.get(SSTIX_PLATFORM_REFS_KEY) if isinstance(entry, dict) else None
        platform_refs = set(added) if isinstance(added, list) else set()
        received["object_refs"] = [
            ref for ref in stix_object["object_refs"] if ref not in platform_refs
        ]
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


# Properties of an sstix-observation that the bundle splitter and the import handle
# like on any other object. Everything else is its body.
_SSTIX_OBSERVATION_PLATFORM_KEYS = ("object_marking_refs",)
# Properties that the import path adds to an object while it travels
_TRANSPORT_KEYS = ("nb_deps", "opencti_upsert_operations", SSTIX_RECEIVED_KEY)
_TRANSPORT_PREFIX = "x_opencti_"


def is_sstix_observation(stix_object: dict) -> bool:
    """Tell whether a STIX object is an sstix-observation.

    :param stix_object: the STIX object
    :type stix_object: dict
    :return: True for an object of type ``sstix-observation``
    :rtype: bool
    """
    return stix_object.get("type") == SSTIX_OBSERVATION_TYPE


def is_sstix_body_key(stix_object: dict, key: str) -> bool:
    """Tell whether a property belongs to the body of an sstix-observation.

    The platform stores and returns an sstix-observation as its producer sent it.
    The bundle splitter must not follow the references in it, nor blank or prune
    them (it would blank ``evidence_ref`` whenever the note it names sorts after the
    observation). The markings are the one exception: they belong to the platform,
    like on any object.

    The same rule is in the splitter of the platform (isSstixBodyKey).

    :param stix_object: the STIX object
    :type stix_object: dict
    :param key: name of one of its properties
    :type key: str
    :return: True when the object is an sstix-observation and the property is not
        one that the platform handles itself
    :rtype: bool
    """
    return (
        is_sstix_observation(stix_object)
        and key not in _SSTIX_OBSERVATION_PLATFORM_KEYS
    )


def get_sstix_observation_object(stix_object: dict) -> dict:
    """Return an sstix-observation as its producer sent it.

    The properties that the import path added while the object travelled are left
    out, and so are the markings: they are sent to the platform as resolved markings,
    and the splitter may have pruned the list.

    :param stix_object: the STIX object as the import holds it
    :type stix_object: dict
    :return: the object to send to the platform, which checks it and computes its ID
    :rtype: dict
    """
    return {
        key: value
        for key, value in stix_object.items()
        if key not in _TRANSPORT_KEYS
        and key not in _SSTIX_OBSERVATION_PLATFORM_KEYS
        and not key.startswith(_TRANSPORT_PREFIX)
    }


def create_sstix_observation(opencti: Any, stix_object: dict, **kwargs) -> dict:
    """Store an sstix-observation through the mutation the platform has for it.

    The platform refuses an observation whose ID is not the one its identity
    properties give, and one that has the ID of a stored observation and other
    content. The same observation again changes nothing of its content.

    :param opencti: the API client
    :type opencti: OpenCTIApiClient
    :param stix_object: the sstix-observation object
    :type stix_object: dict
    :param objectMarking: (optional) IDs of the marking definitions
    :type objectMarking: list
    :param objectLabel: (optional) IDs of the labels
    :type objectLabel: list
    :param externalReferences: (optional) IDs of the external references
    :type externalReferences: list
    :param objectOrganization: (optional) IDs of the organizations it is shared with
    :type objectOrganization: list
    :param update: (optional) the update flag of the import
    :type update: bool
    :return: ``id``, ``standard_id`` and ``entity_type`` of the stored observation
    :rtype: dict
    """
    query = """
        mutation SstixObservationAdd($input: SstixObservationAddInput!) {
            sstixObservationAdd(input: $input) {
                id
                standard_id
                entity_type
                parent_types
            }
        }
    """
    variables = {
        "input": {
            "x_sstix_e03": get_sstix_observation_object(stix_object),
            "objectMarking": kwargs.get("objectMarking", None),
            "objectLabel": kwargs.get("objectLabel", None),
            "externalReferences": kwargs.get("externalReferences", None),
            "objectOrganization": kwargs.get("objectOrganization", None),
            "update": kwargs.get("update", False),
        }
    }
    result = opencti.query(query, variables)
    return result["data"]["sstixObservationAdd"]
