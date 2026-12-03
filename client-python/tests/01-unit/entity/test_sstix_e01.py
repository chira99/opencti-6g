"""Unit tests for the SSTIX E01 payload on the import path.

A note that carries the SSTIX E01 extension must reach the platform with its
extension object unchanged, its text unchanged, and its ``created_by_ref`` and
``object_refs`` as the producer sent them: the platform computes the ID of the
note from these values. The bundle splitter prunes references, so it keeps a
copy first. A note without the extension must be handled exactly as before.

The entity classes only need a mocked ``opencti`` client (no live server).
"""

import copy
from unittest.mock import MagicMock

import pytest

from pycti.entities.opencti_note import Note
from pycti.utils.opencti_stix2 import OpenCTIStix2
from pycti.utils.opencti_stix2_splitter import OpenCTIStix2Splitter
from pycti.utils.sstix import (
    SSTIX_PLATFORM_REFS_KEY,
    SSTIX_RECEIVED_KEY,
    STIX_EXT_OCTI,
    STIX_EXT_SSTIX_E01,
    capture_sstix_received,
    get_sstix_e01,
    get_sstix_note_inputs,
)

PRODUCER = "identity--b0a7ecff-e4d6-4675-9b2a-28217d82db92"
INFRASTRUCTURE = "infrastructure--4e2cfc35-459d-4fd6-8277-4639829b9f91"
OBSERVATION = "sstix-observation--0d0f4a52-5c0e-5d0b-9c59-1d2f3a4b5c6d"
MISSING = "infrastructure--11111111-2222-4333-8444-555555555555"
NOTE_ID = "note--6b89b91d-750e-4994-9b91-f0e57a8afdf7"
OBJECT_REFS = [INFRASTRUCTURE, OBSERVATION, MISSING, PRODUCER]
CONTENT = "Record with a tag <code>rrc.setup</code> kept as received."

E01_PAYLOAD = {
    "extension_type": "property-extension",
    "record": {
        "record_key": {
            "source_namespace": "urn:sstix:test:pycti",
            "source_revision": "r1",
            "locator_scheme": "json-pointer",
            "record_locator": "/records/a",
        },
        "evidence_kind": "direct-record",
    },
}


def note(with_e01=True, **more):
    obj = {
        "type": "note",
        "spec_version": "2.1",
        "id": NOTE_ID,
        "created_by_ref": PRODUCER,
        "created": "2026-11-17T00:00:00.000Z",
        "modified": "2026-11-17T00:00:00.000Z",
        "content": CONTENT,
        "object_refs": list(OBJECT_REFS),
    }
    obj.update(more)
    if with_e01:
        obj["extensions"] = {STIX_EXT_SSTIX_E01: copy.deepcopy(E01_PAYLOAD)}
    return obj


def bundle(*objects):
    producer = {
        "type": "identity",
        "spec_version": "2.1",
        "id": PRODUCER,
        "created": "2026-11-17T00:00:00.000Z",
        "modified": "2026-11-17T00:00:00.000Z",
        "name": "Producer",
        "identity_class": "organization",
    }
    infrastructure = {
        "type": "infrastructure",
        "spec_version": "2.1",
        "id": INFRASTRUCTURE,
        "created": "2026-11-17T00:00:00.000Z",
        "modified": "2026-11-17T00:00:00.000Z",
        "name": "Synthetic resource",
    }
    return {
        "type": "bundle",
        "id": "bundle--5f3e3cca-be90-4562-9a1c-e924c63dca87",
        "objects": [producer, infrastructure, *objects],
    }


def split(stix_bundle, cleanup=False):
    _, _, bundles = OpenCTIStix2Splitter().split_bundle_with_expectations(
        stix_bundle, False, None, cleanup
    )
    return {b["objects"][0]["id"]: b["objects"][0] for b in bundles}


@pytest.fixture
def opencti_mock():
    mock = MagicMock()
    mock.query.return_value = {"data": {"noteAdd": {"id": "internal-id"}}}
    mock.process_multiple_fields.side_effect = lambda x: x
    mock.get_attribute_in_extension.return_value = None
    mock.stix2.convert_markdown.side_effect = lambda text: text.replace(
        "<code>", "`"
    ).replace("</code>", "`")
    return mock


def sent_input(opencti_mock):
    return opencti_mock.query.call_args[0][1]["input"]


def import_note(opencti_mock, stix_note):
    extras = {"created_by_id": PRODUCER, "object_ids": [INFRASTRUCTURE, PRODUCER]}
    Note(opencti_mock).import_from_stix2(stixObject=stix_note, extras=extras)
    return sent_input(opencti_mock)


class TestSstixE01Helpers:
    def test_get_sstix_e01(self):
        assert get_sstix_e01(note()) == E01_PAYLOAD
        assert get_sstix_e01(note(with_e01=False)) is None
        assert get_sstix_e01({"type": "note", "extensions": "not a dict"}) is None

    def test_capture_keeps_the_references_as_sent(self):
        obj = note()
        capture_sstix_received(obj)
        assert obj[SSTIX_RECEIVED_KEY] == {
            "created_by_ref": PRODUCER,
            "object_refs": OBJECT_REFS,
        }
        # A copy: pruning the note does not change what was captured
        obj["object_refs"] = [INFRASTRUCTURE]
        obj["created_by_ref"] = None
        assert obj[SSTIX_RECEIVED_KEY]["object_refs"] == OBJECT_REFS

    def test_capture_keeps_the_first_value(self):
        obj = note()
        capture_sstix_received(obj)
        obj["object_refs"] = [INFRASTRUCTURE]
        capture_sstix_received(obj)
        assert obj[SSTIX_RECEIVED_KEY]["object_refs"] == OBJECT_REFS

    def test_capture_leaves_other_objects_untouched(self):
        plain = note(with_e01=False)
        capture_sstix_received(plain)
        assert SSTIX_RECEIVED_KEY not in plain
        report = note(type="report")
        capture_sstix_received(report)
        assert SSTIX_RECEIVED_KEY not in report

    def test_capture_without_creator(self):
        obj = note()
        del obj["created_by_ref"]
        capture_sstix_received(obj)
        assert obj[SSTIX_RECEIVED_KEY] == {"object_refs": OBJECT_REFS}

    def test_note_inputs(self):
        assert get_sstix_note_inputs(note(with_e01=False)) == {}
        # Without a captured value the note's own references are the received ones
        assert get_sstix_note_inputs(note()) == {
            "x_sstix_e01": E01_PAYLOAD,
            "x_sstix_created_by_ref": PRODUCER,
            "x_sstix_object_refs": OBJECT_REFS,
        }
        pruned = note()
        capture_sstix_received(pruned)
        pruned["object_refs"] = [INFRASTRUCTURE]
        pruned["created_by_ref"] = None
        inputs = get_sstix_note_inputs(pruned)
        assert inputs["x_sstix_created_by_ref"] == PRODUCER
        assert inputs["x_sstix_object_refs"] == OBJECT_REFS

    def test_transport_property_is_not_a_custom_field(self):
        obj = note()
        capture_sstix_received(obj)
        assert OpenCTIStix2.extract_custom_properties(obj) is None

    def test_links_added_on_the_exporting_platform_are_not_the_producers(self):
        # The exporting platform names, in OpenCTI's own extension entry, the
        # object_refs entries that were added there
        obj = note()
        obj["extensions"][STIX_EXT_OCTI] = {
            "extension_type": "property-extension",
            SSTIX_PLATFORM_REFS_KEY: [MISSING, PRODUCER],
        }
        capture_sstix_received(obj)
        assert obj[SSTIX_RECEIVED_KEY]["object_refs"] == [INFRASTRUCTURE, OBSERVATION]
        # The note itself still links all of them
        assert obj["object_refs"] == OBJECT_REFS
        assert get_sstix_note_inputs(obj)["x_sstix_object_refs"] == [
            INFRASTRUCTURE,
            OBSERVATION,
        ]

    def test_links_marker_without_the_splitter(self):
        obj = note()
        obj["extensions"][STIX_EXT_OCTI] = {SSTIX_PLATFORM_REFS_KEY: [MISSING]}
        assert get_sstix_note_inputs(obj)["x_sstix_object_refs"] == [
            INFRASTRUCTURE,
            OBSERVATION,
            PRODUCER,
        ]

    def test_note_without_the_marker_is_handled_as_before(self):
        obj = note()
        obj["extensions"][STIX_EXT_OCTI] = {"extension_type": "property-extension"}
        capture_sstix_received(obj)
        assert obj[SSTIX_RECEIVED_KEY]["object_refs"] == OBJECT_REFS
        wrong = note()
        wrong["extensions"][STIX_EXT_OCTI] = {SSTIX_PLATFORM_REFS_KEY: "not a list"}
        capture_sstix_received(wrong)
        assert wrong[SSTIX_RECEIVED_KEY]["object_refs"] == OBJECT_REFS
        broken = note()
        broken["extensions"][STIX_EXT_OCTI] = "not a dict"
        capture_sstix_received(broken)
        assert broken[SSTIX_RECEIVED_KEY]["object_refs"] == OBJECT_REFS


class TestSstixE01Splitter:
    def test_splitter_keeps_the_received_references_of_an_sstix_note(self):
        result = split(bundle(note()), cleanup=True)[NOTE_ID]
        # The splitter drops what it cannot order: here two objects missing from the bundle
        assert result["object_refs"] == [INFRASTRUCTURE, PRODUCER]
        assert result[SSTIX_RECEIVED_KEY] == {
            "created_by_ref": PRODUCER,
            "object_refs": OBJECT_REFS,
        }
        assert result["extensions"][STIX_EXT_SSTIX_E01] == E01_PAYLOAD

    def test_splitter_keeps_a_creator_that_is_missing_from_the_bundle(self):
        stix_bundle = bundle(note())
        stix_bundle["objects"] = stix_bundle["objects"][1:]
        result = split(stix_bundle, cleanup=True)[NOTE_ID]
        assert result["created_by_ref"] is None
        assert result[SSTIX_RECEIVED_KEY]["created_by_ref"] == PRODUCER

    def test_second_split_keeps_the_first_capture(self):
        first = split(bundle(note()), cleanup=True)[NOTE_ID]
        single = {"type": "bundle", "id": "bundle--x", "objects": [first]}
        second = split(single)[NOTE_ID]
        assert second[SSTIX_RECEIVED_KEY]["object_refs"] == OBJECT_REFS

    def test_splitter_handles_a_plain_note_as_before(self):
        result = split(bundle(note(with_e01=False)), cleanup=True)
        assert result[NOTE_ID]["object_refs"] == [INFRASTRUCTURE, PRODUCER]
        for obj in result.values():
            assert SSTIX_RECEIVED_KEY not in obj


class TestSstixE01NoteImport:
    def test_sstix_note_is_sent_with_payload_text_and_references_as_received(
        self, opencti_mock
    ):
        split_note = split(bundle(note()), cleanup=True)[NOTE_ID]
        sent = import_note(opencti_mock, split_note)
        assert sent["x_sstix_e01"] == E01_PAYLOAD
        assert sent["x_sstix_created_by_ref"] == PRODUCER
        assert sent["x_sstix_object_refs"] == OBJECT_REFS
        assert sent["content"] == CONTENT
        opencti_mock.stix2.convert_markdown.assert_not_called()
        # The native references are the resolved ones, as before
        assert sent["objects"] == [INFRASTRUCTURE, PRODUCER]
        assert sent["createdBy"] == PRODUCER
        assert sent["stix_id"] == NOTE_ID

    def test_sstix_note_that_was_not_split(self, opencti_mock):
        sent = import_note(opencti_mock, note())
        assert sent["x_sstix_object_refs"] == OBJECT_REFS
        assert sent["x_sstix_created_by_ref"] == PRODUCER

    def test_sstix_note_abstract_is_not_rewritten(self, opencti_mock):
        sent = import_note(opencti_mock, note(abstract="<code>a</code>"))
        assert sent["attribute_abstract"] == "<code>a</code>"

    def test_plain_note_is_sent_as_before(self, opencti_mock):
        sent = import_note(opencti_mock, note(with_e01=False))
        assert not [key for key in sent if key.startswith("x_sstix")]
        assert sent["content"] == CONTENT.replace("<code>", "`").replace("</code>", "`")
        opencti_mock.stix2.convert_markdown.assert_called_once_with(CONTENT)

    def test_create_without_sstix_sends_no_sstix_field(self, opencti_mock):
        Note(opencti_mock).create(content="A note")
        assert not [key for key in sent_input(opencti_mock) if "sstix" in key]

    def test_create_with_sstix_sends_the_three_fields(self, opencti_mock):
        Note(opencti_mock).create(
            content="A note",
            x_sstix_e01=E01_PAYLOAD,
            x_sstix_created_by_ref=PRODUCER,
            x_sstix_object_refs=OBJECT_REFS,
        )
        sent = sent_input(opencti_mock)
        assert sent["x_sstix_e01"] == E01_PAYLOAD
        assert sent["x_sstix_created_by_ref"] == PRODUCER
        assert sent["x_sstix_object_refs"] == OBJECT_REFS

    def test_received_references_are_ignored_without_a_payload(self, opencti_mock):
        Note(opencti_mock).create(content="A note", x_sstix_object_refs=OBJECT_REFS)
        assert not [key for key in sent_input(opencti_mock) if "sstix" in key]
