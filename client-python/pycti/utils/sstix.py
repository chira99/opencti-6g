"""SSTIX 0.1.1 support for the STIX 2.1 import path.

SSTIX content travels inside the ``extensions`` of a STIX object, under the ID of
the SSTIX Extension Definition. The platform takes the payload as it is, checks
it and computes the identifiers itself; nothing is interpreted here.
"""

from typing import Any, Optional

# E02: SSTIX resource description on an infrastructure or an identity
STIX_EXT_SSTIX_E02: str = "extension-definition--a82eb647-b230-4c5d-ab3c-c89392c5991e"


def get_sstix_e02(stix_object: dict) -> Optional[Any]:
    """Return the SSTIX E02 payload of a STIX object.

    :param stix_object: the STIX object
    :type stix_object: dict
    :return: the E02 extension object, or None when the object has none
    :rtype: dict or None
    """
    extensions = stix_object.get("extensions")
    if not isinstance(extensions, dict):
        return None
    return extensions.get(STIX_EXT_SSTIX_E02)
