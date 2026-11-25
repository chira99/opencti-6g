"""Unit tests for the SSTIX E02 payload on the import path.

An infrastructure or an identity that carries the SSTIX E02 extension must hand
the extension object to the platform unchanged. An object without it must send
exactly what it sent before: a platform without SSTIX does not know the field.

The entity classes only need a mocked ``opencti`` client (no live server).
"""

from unittest.mock import MagicMock

import pytest

from pycti.entities.opencti_identity import Identity
from pycti.entities.opencti_infrastructure import Infrastructure
from pycti.utils.sstix import STIX_EXT_SSTIX_E02, get_sstix_e02

E02_PAYLOAD = {
    "extension_type": "property-extension",
    "asset_kind": "ran-node",
    "scoped_identifiers": [
        {
            "identifier_kind": "resource-local",
            "identifier_value": "gnb-1",
            "namespace": "urn:sstix:test:pycti",
            "scope_type": "source-local",
            "temporary": "no",
            "instance_specific": "yes",
            "validity_status": "unknown",
            "evidence_ref": "note--6b89b91d-750e-4994-9b91-f0e57a8afdf7",
        }
    ],
}


def stix_object(stix_type, with_e02, **more):
    obj = {
        "type": stix_type,
        "spec_version": "2.1",
        "id": stix_type + "--4e2cfc35-459d-4fd6-8277-4639829b9f91",
        "created": "2026-11-17T00:00:00.000Z",
        "modified": "2026-11-17T00:00:00.000Z",
        "name": "Synthetic resource",
    }
    obj.update(more)
    if with_e02:
        obj["extensions"] = {STIX_EXT_SSTIX_E02: E02_PAYLOAD}
    return obj


@pytest.fixture
def opencti_mock():
    mock = MagicMock()
    mock.query.return_value = {
        "data": {
            name: {"id": "internal-id"}
            for name in (
                "infrastructureAdd",
                "organizationAdd",
                "systemAdd",
                "individualAdd",
                "identityAdd",
                "securityPlatformAdd",
            )
        }
    }
    mock.process_multiple_fields.side_effect = lambda x: x
    mock.get_attribute_in_extension.return_value = None
    return mock


def sent_input(opencti_mock):
    return opencti_mock.query.call_args[0][1]["input"]


class TestGetSstixE02:
    def test_returns_the_extension_object(self):
        assert get_sstix_e02(stix_object("infrastructure", True)) is E02_PAYLOAD

    def test_returns_none_without_the_extension(self):
        assert get_sstix_e02(stix_object("infrastructure", False)) is None
        assert (
            get_sstix_e02({"extensions": {"extension-definition--other": {}}}) is None
        )
        assert get_sstix_e02({"extensions": None}) is None


class TestInfrastructure:
    def test_e02_is_sent_unchanged_with_the_incoming_id(self, opencti_mock):
        obj = stix_object("infrastructure", True)
        Infrastructure(opencti_mock).import_from_stix2(stixObject=obj, extras={})
        sent = sent_input(opencti_mock)
        assert sent["x_sstix_e02"] == E02_PAYLOAD
        assert sent["stix_id"] == obj["id"]
        assert sent["modified"] == obj["modified"]

    def test_nothing_is_added_without_e02(self, opencti_mock):
        obj = stix_object("infrastructure", False)
        Infrastructure(opencti_mock).import_from_stix2(stixObject=obj, extras={})
        assert "x_sstix_e02" not in sent_input(opencti_mock)

    def test_create_without_the_argument_sends_no_sstix_field(self, opencti_mock):
        Infrastructure(opencti_mock).create(name="Synthetic resource")
        assert not [k for k in sent_input(opencti_mock) if k.startswith("x_sstix")]


class TestIdentity:
    @pytest.mark.parametrize(
        "identity_class", ["organization", "system", "individual", "class"]
    )
    def test_e02_is_sent_unchanged(self, opencti_mock, identity_class):
        obj = stix_object("identity", True, identity_class=identity_class)
        Identity(opencti_mock).import_from_stix2(stixObject=obj, extras={})
        sent = sent_input(opencti_mock)
        assert sent["x_sstix_e02"] == E02_PAYLOAD
        assert sent["stix_id"] == obj["id"]

    def test_nothing_is_added_without_e02(self, opencti_mock):
        obj = stix_object("identity", False, identity_class="organization")
        Identity(opencti_mock).import_from_stix2(stixObject=obj, extras={})
        assert "x_sstix_e02" not in sent_input(opencti_mock)

    def test_e02_on_a_security_platform_is_an_error_not_a_silent_drop(
        self, opencti_mock
    ):
        with pytest.raises(ValueError, match="SSTIX E02 payload is not supported"):
            Identity(opencti_mock).create(
                type="SecurityPlatform",
                name="Synthetic platform",
                x_sstix_e02=E02_PAYLOAD,
            )
        opencti_mock.query.assert_not_called()
