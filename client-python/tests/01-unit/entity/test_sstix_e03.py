"""Unit tests for the sstix-observation type (SSTIX E03) on the import path.

An sstix-observation must reach the platform as its producer sent it: the platform
checks it, computes its ID and stores it once. The bundle splitter must leave its
body alone (it would blank ``evidence_ref`` and prune nested references), the
import must send it through the mutation the platform has for it, and no
reference in its body may become a relationship. Markings are the exception:
they are handled like on any object.

The import only needs a mocked ``opencti`` client (no live server).
"""

import copy
from unittest.mock import MagicMock

import pytest

from pycti.utils.constants import StixCyberObservableTypes
from pycti.utils.opencti_stix2 import OpenCTIStix2
from pycti.utils.opencti_stix2_splitter import OpenCTIStix2Splitter
from pycti.utils.opencti_stix2_utils import STIX_CYBER_OBSERVABLE_MAPPING
from pycti.utils.sstix import (
    SSTIX_OBSERVATION_TYPE,
    STIX_EXT_SSTIX_E01,
    create_sstix_observation,
    get_sstix_observation_object,
    is_sstix_body_key,
    is_sstix_observation,
)

E03 = "extension-definition--fc5590d2-8f62-4913-885d-5fa6755ce499"
PRODUCER = "identity--b0a7ecff-e4d6-4675-9b2a-28217d82db92"
RESOURCE = "infrastructure--4e2cfc35-459d-4fd6-8277-4639829b9f91"
MISSING = "infrastructure--11111111-2222-4333-8444-555555555555"
RECORD = "note--6b89b91d-750e-4994-9b91-f0e57a8afdf7"
ASSESSMENT = "note--50e7cd72-2f38-4904-abf2-6e1f1d094615"
MARKING = "marking-definition--613f2e26-407d-48c7-9eca-b8e91df99dc9"
MISSING_MARKING = "marking-definition--11111111-2222-4333-8444-555555555555"
OBSERVATION = "sstix-observation--43592ea5-cd73-5499-b262-32a5a60b8ced"
PRIOR = "sstix-observation--5a52bafe-0000-5000-8000-000000000000"
CREATED = "2026-11-17T00:00:00.000Z"


def observation(**more):
    obj = {
        "type": "sstix-observation",
        "spec_version": "2.1",
        "id": OBSERVATION,
        "extensions": {E03: {"extension_type": "new-sco"}},
        "source_key": {
            "source_namespace": "urn:sstix:test:pycti",
            "source_revision": "r1",
            "locator_scheme": "json-pointer",
            "record_locator": "/records/a",
        },
        "projection_key": "urn:sstix:test:pycti:projection:a",
        "interpretation_version": "1",
        "evidence_ref": RECORD,
        "source_times": [{"role": "event", "utc_start": "2026-11-17T10:00:00Z"}],
        "participants": [
            {"role": "affected", "resource_ref": RESOURCE},
            {"role": "observer", "resource_ref": MISSING},
        ],
        "state": {
            "item_code": "quota",
            "current_value": {"value_kind": "scalar", "value": 6},
            "prior_record_ref": PRIOR,
        },
    }
    obj.update(more)
    return obj


def record_note():
    return {
        "type": "note",
        "spec_version": "2.1",
        "id": RECORD,
        "created_by_ref": PRODUCER,
        "created": CREATED,
        "modified": CREATED,
        "content": "Source record",
        "object_refs": [RESOURCE],
        "extensions": {STIX_EXT_SSTIX_E01: {"extension_type": "property-extension"}},
    }


def assessment_note():
    return {
        "type": "note",
        "spec_version": "2.1",
        "id": ASSESSMENT,
        "created_by_ref": PRODUCER,
        "created": CREATED,
        "modified": CREATED,
        "content": "Assessment",
        "object_refs": [OBSERVATION, RESOURCE],
        "extensions": {STIX_EXT_SSTIX_E01: {"extension_type": "property-extension"}},
    }


def bundle(*objects):
    producer = {
        "type": "identity",
        "spec_version": "2.1",
        "id": PRODUCER,
        "created": CREATED,
        "modified": CREATED,
        "name": "Producer",
        "identity_class": "organization",
    }
    resource = {
        "type": "infrastructure",
        "spec_version": "2.1",
        "id": RESOURCE,
        "created": CREATED,
        "modified": CREATED,
        "name": "Synthetic resource",
    }
    marking = {
        "type": "marking-definition",
        "spec_version": "2.1",
        "id": MARKING,
        "created": CREATED,
        "name": "TLP:CLEAR",
    }
    return {
        "type": "bundle",
        "id": "bundle--5f3e3cca-be90-4562-9a1c-e924c63dca87",
        "objects": [producer, resource, marking, *objects],
    }


def split(stix_bundle, cleanup=True):
    _, _, bundles = OpenCTIStix2Splitter().split_bundle_with_expectations(
        stix_bundle, False, None, cleanup
    )
    return [b["objects"][0] for b in bundles]


def split_by_id(stix_bundle, cleanup=True):
    return {obj["id"]: obj for obj in split(stix_bundle, cleanup)}


@pytest.fixture
def opencti_mock():
    mock = MagicMock()
    mock.query.return_value = {
        "data": {
            "sstixObservationAdd": {
                "id": "internal-id",
                "standard_id": OBSERVATION,
                "entity_type": "Sstix-Observation",
                "parent_types": ["Stix-Cyber-Observable"],
            }
        }
    }
    mock.get_attribute_in_extension.return_value = None
    mock.get_draft_id.return_value = ""
    return mock


def sent_input(opencti_mock):
    return opencti_mock.query.call_args[0][1]["input"]


class TestSstixE03Types:
    def test_the_type_is_an_observable_type(self):
        assert SSTIX_OBSERVATION_TYPE == "sstix-observation"
        assert STIX_CYBER_OBSERVABLE_MAPPING["sstix-observation"] == "Sstix-Observation"
        assert StixCyberObservableTypes.has_value("sstix-observation")
        assert StixCyberObservableTypes.has_value("Sstix-Observation")

    def test_is_sstix_observation(self):
        assert is_sstix_observation(observation())
        assert not is_sstix_observation(record_note())
        assert not is_sstix_observation({})

    def test_body_keys(self):
        obj = observation(object_marking_refs=[MARKING])
        assert is_sstix_body_key(obj, "evidence_ref")
        assert is_sstix_body_key(obj, "participants")
        assert is_sstix_body_key(obj, "granular_markings")
        assert not is_sstix_body_key(obj, "object_marking_refs")
        # Nothing of another object is a body key
        assert not is_sstix_body_key(record_note(), "object_refs")
        assert not is_sstix_body_key(record_note(), "created_by_ref")


class TestSstixE03Object:
    def test_the_object_is_sent_as_received(self):
        obj = observation()
        assert get_sstix_observation_object(copy.deepcopy(obj)) == obj

    def test_what_the_import_path_added_is_left_out(self):
        travelled = observation(
            nb_deps=2,
            x_opencti_stix_ids=None,
            x_opencti_granted_refs=None,
            x_opencti_workflow_id=None,
            x_opencti_modified_at=None,
            opencti_upsert_operations=None,
            object_marking_refs=[],
        )
        assert get_sstix_observation_object(travelled) == observation()

    def test_an_unknown_property_is_not_hidden_from_the_platform(self):
        sent = get_sstix_observation_object(observation(severity="high"))
        assert sent["severity"] == "high"


class TestSstixE03Splitter:
    def test_the_body_is_left_as_received(self):
        obj = observation()
        result = split_by_id(bundle(obj, record_note()))[OBSERVATION]
        nb_deps = result.pop("nb_deps")
        assert result == obj
        # The observation depends on nothing: its references are not followed
        assert nb_deps == 1

    def test_evidence_ref_is_kept_when_the_note_is_missing(self):
        result = split_by_id(bundle(observation()))[OBSERVATION]
        assert result["evidence_ref"] == RECORD
        assert result["participants"][1]["resource_ref"] == MISSING
        assert result["state"]["prior_record_ref"] == PRIOR

    def test_reference_lists_in_the_body_are_kept(self):
        obj = observation(other_refs=[MISSING, "x-unknown--1"], some_ref=OBSERVATION)
        result = split_by_id(bundle(obj))[OBSERVATION]
        assert result["other_refs"] == [MISSING, "x-unknown--1"]
        assert result["some_ref"] == OBSERVATION

    def test_markings_are_handled_like_on_any_object(self):
        obj = observation(object_marking_refs=[MARKING, MISSING_MARKING])
        result = split_by_id(bundle(obj))
        assert result[OBSERVATION]["object_marking_refs"] == [MARKING]
        assert result[OBSERVATION]["nb_deps"] > result[MARKING]["nb_deps"]

    def test_a_note_keeps_its_reference_to_an_observation(self):
        ordered = split(bundle(assessment_note(), observation(), record_note()))
        by_id = {obj["id"]: obj for obj in ordered}
        assert by_id[ASSESSMENT]["object_refs"] == [OBSERVATION, RESOURCE]
        ids = [obj["id"] for obj in ordered]
        # The observation is imported before the note that refers to it
        assert ids.index(OBSERVATION) < ids.index(ASSESSMENT)

    def test_no_circle_between_an_observation_and_its_source_record(self):
        source = record_note()
        source["object_refs"] = [OBSERVATION, RESOURCE]
        by_id = split_by_id(bundle(source, observation()))
        assert by_id[RECORD]["object_refs"] == [OBSERVATION, RESOURCE]
        assert by_id[OBSERVATION]["evidence_ref"] == RECORD

    def test_another_observable_is_split_as_before(self):
        traffic = {
            "type": "network-traffic",
            "spec_version": "2.1",
            "id": "network-traffic--2568d22a-8998-58eb-99ec-3c8ca74f527d",
            "src_ref": "ipv4-addr--11111111-2222-4333-8444-555555555555",
            "protocols": ["tcp"],
        }
        result = split_by_id(bundle(traffic))[traffic["id"]]
        assert result["src_ref"] is None


class TestSstixE03Import:
    def test_create_sends_the_object_through_the_mutation_of_the_platform(
        self, opencti_mock
    ):
        result = create_sstix_observation(
            opencti_mock,
            observation(nb_deps=1, object_marking_refs=[MARKING]),
            objectMarking=["marking-internal"],
            update=True,
        )
        query = opencti_mock.query.call_args[0][0]
        assert "sstixObservationAdd(input: $input)" in query
        assert sent_input(opencti_mock) == {
            "x_sstix_e03": observation(),
            "objectMarking": ["marking-internal"],
            "objectLabel": None,
            "externalReferences": None,
            "objectOrganization": None,
            "update": True,
        }
        assert result["id"] == "internal-id"

    def test_import_uses_the_mutation_and_creates_no_relationship(self, opencti_mock):
        stix2 = OpenCTIStix2(opencti_mock)
        stix2.extract_embedded_relationships = MagicMock(
            return_value={
                "created_by": None,
                "object_marking": ["marking-internal"],
                "object_label": [],
                "open_vocabs": {},
                "granted_refs": [],
                "kill_chain_phases": [],
                "object_refs": [],
                "external_references": [],
                "reports": {},
                "sample_refs": [],
            }
        )
        obj = observation(object_marking_refs=[MARKING], nb_deps=2)
        stix2.import_observable(obj)
        assert opencti_mock.query.call_count == 1
        sent = sent_input(opencti_mock)
        assert sent["x_sstix_e03"] == observation()
        assert sent["objectMarking"] == ["marking-internal"]
        opencti_mock.stix_cyber_observable.create.assert_not_called()
        opencti_mock.stix_nested_ref_relationship.create.assert_not_called()
        # A later object of the bundle finds the stored observation by its STIX ID
        cached = {"id": "internal-id", "type": "Sstix-Observation"}
        assert stix2.get_in_cache(OBSERVATION) == cached
        assert stix2.get_in_cache("internal-id") == cached

    def test_an_error_of_the_platform_is_not_swallowed(self, opencti_mock):
        opencti_mock.query.side_effect = ValueError(
            {"name": "SSTIX_OBSERVATION_CONFLICT", "error_message": "conflict"}
        )
        with pytest.raises(ValueError):
            create_sstix_observation(opencti_mock, observation())
