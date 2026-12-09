"""Unit tests for the other STIX IDs of an observable and of a sighting on the import path.

A platform exports an object under its own ID and lists the IDs the object arrived
with in ``stix_ids`` of its extension entry. An importing platform has to store that
list, or a reference that names one of those IDs no longer finds the object. Every
other object type read the list already; an observable and an Artifact did not, and
a sighting read it only from a top-level property.

The import only needs a mocked ``opencti`` client (no live server).
"""

import copy
from unittest.mock import MagicMock

import pytest

from pycti.api.opencti_api_client import OpenCTIApiClient
from pycti.entities.opencti_stix_cyber_observable import StixCyberObservable
from pycti.utils.opencti_stix2 import OpenCTIStix2

OCTI = "extension-definition--ea279b3e-5c71-4632-ac08-831c66a786ba"
OCTI_SCO = "extension-definition--f93e2c80-4231-4f9a-af8b-95c9bd566a82"
ADDRESS = "ipv4-addr--93a009bc-d264-5e6f-9c0b-a66d7836386a"
ARRIVED_AS = "ipv4-addr--b35d3dbe-a283-4cc9-bac4-199b8c3e10d7"
ALSO_KNOWN_AS = "ipv4-addr--6d5b1a0e-7c31-4d0f-9a8e-2f4b6c8d0e1a"
SIGHTING = "sighting--0f5b7c2e-3d4a-4b6c-8e9f-1a2b3c4d5e6f"
SIGHTING_ARRIVED_AS = "sighting--7a8b9c0d-1e2f-4a3b-8c4d-5e6f7a8b9c0d"
NO_RELATIONSHIPS = {
    "created_by": None,
    "object_marking": [],
    "object_label": [],
    "open_vocabs": {},
    "granted_refs": [],
    "kill_chain_phases": [],
    "object_refs": [],
    "external_references": [],
    "reports": {},
    "sample_refs": [],
}


def address(**more):
    obj = {
        "type": "ipv4-addr",
        "spec_version": "2.1",
        "id": ADDRESS,
        "value": "198.51.100.7",
    }
    obj.update(more)
    return obj


@pytest.fixture
def opencti_mock():
    mock = MagicMock()
    # The real reader of the extension entries: it is what the import relies on
    mock.get_attribute_in_extension.side_effect = (
        OpenCTIApiClient.get_attribute_in_extension
    )
    mock.get_draft_id.return_value = ""
    mock.stix_cyber_observable.create.return_value = {
        "id": "internal-id",
        "entity_type": "IPv4-Addr",
    }
    return mock


def importer(opencti_mock):
    stix2 = OpenCTIStix2(opencti_mock)
    stix2.extract_embedded_relationships = MagicMock(return_value=NO_RELATIONSHIPS)
    return stix2


def ids_passed_on(opencti_mock):
    return opencti_mock.stix_cyber_observable.create.call_args.kwargs[
        "x_opencti_stix_ids"
    ]


class TestObservableImport:
    def test_the_ids_of_the_observable_entry_are_passed_on(self, opencti_mock):
        obj = address(extensions={OCTI_SCO: {"stix_ids": [ARRIVED_AS]}})
        importer(opencti_mock).import_observable(obj)
        assert ids_passed_on(opencti_mock) == [ARRIVED_AS]

    def test_the_ids_of_the_common_entry_are_passed_on(self, opencti_mock):
        obj = address(extensions={OCTI: {"stix_ids": [ARRIVED_AS, ALSO_KNOWN_AS]}})
        importer(opencti_mock).import_observable(obj)
        assert ids_passed_on(opencti_mock) == [ARRIVED_AS, ALSO_KNOWN_AS]

    def test_a_top_level_list_comes_first(self, opencti_mock):
        obj = address(
            x_opencti_stix_ids=[ALSO_KNOWN_AS],
            extensions={OCTI_SCO: {"stix_ids": [ARRIVED_AS]}},
        )
        importer(opencti_mock).import_observable(obj)
        assert ids_passed_on(opencti_mock) == [ALSO_KNOWN_AS]

    def test_without_other_ids_nothing_is_passed_on(self, opencti_mock):
        importer(opencti_mock).import_observable(address())
        assert ids_passed_on(opencti_mock) is None

    def test_the_imported_object_is_not_changed(self, opencti_mock):
        obj = address(extensions={OCTI_SCO: {"stix_ids": [ARRIVED_AS]}})
        before = copy.deepcopy(obj)
        importer(opencti_mock).import_observable(obj)
        assert obj == before

    def test_a_simple_observable_passes_its_list_on(self, opencti_mock):
        obj = {
            "type": "simple-observable",
            "id": ADDRESS,
            "key": "IPv4-Addr.value",
            "value": "198.51.100.7",
            "x_opencti_stix_ids": [ARRIVED_AS],
        }
        importer(opencti_mock).import_observable(obj)
        assert ids_passed_on(opencti_mock) == [ARRIVED_AS]


class TestObservableCreate:
    def create(self, **more):
        opencti = MagicMock()
        opencti.get_attribute_in_extension.side_effect = (
            OpenCTIApiClient.get_attribute_in_extension
        )
        opencti.query.return_value = {"data": {"stixCyberObservableAdd": {}}}
        StixCyberObservable(opencti).create(observableData=address(), **more)
        return opencti.query.call_args[0]

    def test_the_list_is_a_variable_of_the_mutation(self):
        query, variables = self.create(x_opencti_stix_ids=[ARRIVED_AS])
        assert variables["x_opencti_stix_ids"] == [ARRIVED_AS]
        assert variables["stix_id"] == ADDRESS
        assert "$x_opencti_stix_ids: [StixId]" in query
        assert "x_opencti_stix_ids: $x_opencti_stix_ids" in query

    def test_without_a_list_the_variable_is_empty(self):
        _, variables = self.create()
        assert variables["x_opencti_stix_ids"] is None


class TestSightingImport:
    def sighting(self, **more):
        obj = {
            "type": "sighting",
            "spec_version": "2.1",
            "id": SIGHTING,
            "created": "2026-11-17T00:00:00.000Z",
            "modified": "2026-11-17T00:00:00.000Z",
        }
        obj.update(more)
        return obj

    def ids_passed_on(self, opencti_mock, obj):
        opencti_mock.stix_sighting_relationship.create.return_value = None
        importer(opencti_mock).import_sighting(obj, "from-id", "to-id")
        created = opencti_mock.stix_sighting_relationship.create
        return created.call_args.kwargs["x_opencti_stix_ids"]

    def test_the_ids_of_the_entry_are_passed_on(self, opencti_mock):
        obj = self.sighting(extensions={OCTI: {"stix_ids": [SIGHTING_ARRIVED_AS]}})
        assert self.ids_passed_on(opencti_mock, obj) == [SIGHTING_ARRIVED_AS]

    def test_a_top_level_list_comes_first(self, opencti_mock):
        obj = self.sighting(
            x_opencti_stix_ids=[SIGHTING],
            extensions={OCTI: {"stix_ids": [SIGHTING_ARRIVED_AS]}},
        )
        assert self.ids_passed_on(opencti_mock, obj) == [SIGHTING]

    def test_without_other_ids_nothing_is_passed_on(self, opencti_mock):
        assert self.ids_passed_on(opencti_mock, self.sighting()) is None
