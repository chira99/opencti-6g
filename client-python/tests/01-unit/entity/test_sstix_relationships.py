"""Unit tests for the SSTIX relationship types on the import path.

pycti has no list of relationship types: it sends any ``relationship_type`` to the
platform, which decides. What pycti must do is keep a relationship whose ends are an
sstix-observation or a note in the bundle splitter, send it after its ends, and send
a note that cites it after it.

The objects are reduced to what the splitter reads. The worker and the platform both
split with ``cleanup_inconsistent_bundle`` False.
"""

import copy

import pytest

from pycti.utils.opencti_stix2_splitter import OpenCTIStix2Splitter

E01 = "extension-definition--d699e5c9-f7ce-4811-9ef4-9f710bd2a58c"
E03 = "extension-definition--fc5590d2-8f62-4913-885d-5fa6755ce499"
PRODUCER = "identity--b0a7ecff-e4d6-4675-9b2a-28217d82db92"
INSTANCE = "infrastructure--c5574e92-3f65-45db-b047-66e2fc173099"
FUNCTION = "infrastructure--0a2637dc-1e2a-4ae8-8b9d-b2e4dd5e0b88"
HOST = "infrastructure--7aa68474-2b5f-4a28-bf66-b8772c2efee2"
LOCATION = "location--19a4e8ba-2d9e-4bba-8f27-62f029b49ce1"
TECHNIQUE = "attack-pattern--aad9d154-8881-44e1-891b-98333dd07539"
RECORD = "note--5452ce80-96b7-4686-b31f-9c0888761c6e"
RAISED = "sstix-observation--31e0a22d-e859-5d47-bf54-f13ea0311d8b"
CLEARED = "sstix-observation--cdccfa20-7489-5e35-af29-1a8e87faa381"
ALARM_NOTE = "note--3c7e1f52-9a4b-4d68-b0c3-5f8a2e7d6c03"
CREATED = "2026-11-17T00:00:00.000Z"


def base(stix_type, stix_id, **more):
    obj = {
        "type": stix_type,
        "spec_version": "2.1",
        "id": stix_id,
        "created": CREATED,
        "modified": CREATED,
    }
    obj.update(more)
    return obj


def infrastructure(stix_id, name):
    return base("infrastructure", stix_id, created_by_ref=PRODUCER, name=name)


def observation(stix_id):
    return {
        "type": "sstix-observation",
        "spec_version": "2.1",
        "id": stix_id,
        "extensions": {E03: {"extension_type": "new-sco"}},
        "evidence_ref": RECORD,
        "occurrence": {"event_kind": "alarm-event"},
    }


def relationship(stix_id, relationship_type, source, target, **more):
    return base(
        "relationship",
        stix_id,
        created_by_ref=PRODUCER,
        relationship_type=relationship_type,
        source_ref=source,
        target_ref=target,
        **more,
    )


def evidence_note(stix_id, relationship_id, *subjects):
    return base(
        "note",
        stix_id,
        created_by_ref=PRODUCER,
        content="relationship-evidence",
        object_refs=[*subjects, relationship_id, RECORD],
        extensions={
            E01: {
                "extension_type": "property-extension",
                "assertion": {
                    "assertion_kind": "relationship-evidence",
                    "body": {"relationship_ref": relationship_id},
                },
            }
        },
    )


REALIZES = relationship(
    "relationship--3edd2180-1201-48ce-8db2-4a6d0102affe",
    "sstix-realizes",
    INSTANCE,
    FUNCTION,
)
DEPLOYED_ON = relationship(
    "relationship--2a79e1f4-3a3b-4254-a180-e26c1975c4c0",
    "sstix-deployed-on",
    INSTANCE,
    HOST,
)
DEPENDS_ON = relationship(
    "relationship--cf1572e3-7982-4905-896c-31fc2a94134e",
    "sstix-depends-on",
    FUNCTION,
    HOST,
)
EPISODE = relationship(
    "relationship--58cbcffe-4988-4188-9b22-805c5edeb5e1",
    "sstix-same-alarm-episode",
    RAISED,
    CLEARED,
)
TARGETS = relationship(
    "relationship--f46ecc51-347b-4471-a6fd-f2580cd73feb",
    "targets",
    TECHNIQUE,
    FUNCTION,
)
TIMED = relationship(
    "relationship--5b2f6c0e-7d1a-4f0c-9a53-2e6f1c8d4b01",
    "sstix-realizes",
    INSTANCE,
    FUNCTION,
    start_time="2026-11-17T09:30:00.000Z",
    stop_time="2026-11-17T10:30:00.000Z",
)
NOTE_END = relationship(
    "relationship--8e4a2b19-6c3d-4e7f-a1b5-9d0c3f2e7a04",
    "sstix-same-alarm-episode",
    ALARM_NOTE,
    CLEARED,
)
WRONG_ENDS = relationship(
    "relationship--a6d3c9e0-2f1b-4b8a-8c7d-4e5f6a1b2c05",
    "sstix-realizes",
    FUNCTION,
    LOCATION,
)
RELATIONSHIPS = [
    REALIZES,
    DEPLOYED_ON,
    DEPENDS_ON,
    EPISODE,
    TARGETS,
    TIMED,
    NOTE_END,
    WRONG_ENDS,
]


def supporting():
    return [
        base("identity", PRODUCER, name="producer", identity_class="organization"),
        infrastructure(INSTANCE, "instance"),
        infrastructure(FUNCTION, "function"),
        infrastructure(HOST, "host"),
        base("location", LOCATION, name="lab", country="IE"),
        base("attack-pattern", TECHNIQUE, name="storm", created_by_ref=PRODUCER),
        base("note", RECORD, created_by_ref=PRODUCER, content="record"),
        observation(RAISED),
        observation(CLEARED),
        base(
            "note",
            ALARM_NOTE,
            created_by_ref=PRODUCER,
            content="reported alarm",
            object_refs=[FUNCTION, RECORD],
        ),
    ]


def split(objects, cleanup=False):
    bundle = {
        "type": "bundle",
        "id": "bundle--5f3e3cca-be90-4562-9a1c-e924c63dca87",
        "objects": copy.deepcopy(objects),
    }
    _, _, bundles = OpenCTIStix2Splitter().split_bundle_with_expectations(
        bundle, False, None, cleanup
    )
    return [b["objects"][0] for b in bundles]


def positions(out):
    return {obj["id"]: index for index, obj in enumerate(out)}


@pytest.mark.parametrize(
    "received", RELATIONSHIPS, ids=[r["id"][-4:] for r in RELATIONSHIPS]
)
def test_relationship_is_kept_with_its_type_and_ends(received):
    # The relationship comes first in the bundle, before its ends
    out = split([received] + supporting())
    position = positions(out)
    assert received["id"] in position
    sent = out[position[received["id"]]]
    assert sent["relationship_type"] == received["relationship_type"]
    assert sent["source_ref"] == received["source_ref"]
    assert sent["target_ref"] == received["target_ref"]
    assert position[received["source_ref"]] < position[received["id"]]
    assert position[received["target_ref"]] < position[received["id"]]


def test_start_and_stop_time_are_kept():
    out = {obj["id"]: obj for obj in split(supporting() + [TIMED])}
    assert out[TIMED["id"]]["start_time"] == "2026-11-17T09:30:00.000Z"
    assert out[TIMED["id"]]["stop_time"] == "2026-11-17T10:30:00.000Z"


def test_two_relationships_of_one_type_between_the_same_ends_are_both_sent():
    out = {obj["id"]: obj for obj in split(supporting() + [REALIZES, TIMED])}
    assert REALIZES["id"] in out and TIMED["id"] in out


def test_relationship_with_a_note_at_an_end_is_sent_after_the_note():
    out = split([NOTE_END] + supporting())
    position = positions(out)
    assert position[ALARM_NOTE] < position[NOTE_END["id"]]
    assert position[CLEARED] < position[NOTE_END["id"]]
    assert out[position[NOTE_END["id"]]]["source_ref"] == ALARM_NOTE


@pytest.mark.parametrize("cited", [EPISODE, NOTE_END, TIMED, TARGETS])
def test_note_that_cites_a_relationship_is_sent_after_it_and_keeps_the_reference(
    cited,
):
    note = evidence_note(
        "note--b1c4e8a2-5d7f-4930-8a6c-2e9f0d1b3c07",
        cited["id"],
        cited["source_ref"],
        cited["target_ref"],
    )
    out = split([note, cited] + supporting())
    position = positions(out)
    assert position[cited["id"]] < position[note["id"]]
    assert out[position[note["id"]]]["object_refs"] == note["object_refs"]


def test_relationship_to_an_end_that_is_not_in_the_bundle_still_reaches_the_platform():
    # With cleanup off the end may already be stored; the platform decides
    objects = [o for o in supporting() if o["id"] != CLEARED] + [EPISODE]
    out = {obj["id"]: obj for obj in split(objects)}
    assert EPISODE["id"] in out
    assert out[EPISODE["id"]]["target_ref"] == CLEARED
