# SSTIX module

Backend support for SSTIX 0.1.1 (three STIX 2.1 extensions for telecom CTI):

| Code | Extension | Carried by |
| --- | --- | --- |
| E01 | Evidence and assessments | `note` |
| E02 | Scoped resource identifiers | `infrastructure`, `identity` |
| E03 | Source-recorded observations | new SCO `sstix-observation` |

Everything is behind the feature flag `SSTIX` (`SSTIX_FEATURE_FLAG` in `src/config/conf.js`),
with two exceptions: the entity type `Sstix-Observation` (see E03 below) and the
relationship types (see Relationship types below) are registered whatever the flag
says. The flag is on by default in this fork. Switch it off with
`APP__DISABLED_DEV_FEATURES='["SSTIX"]'`. The flag is a development aid. Turning it off
on an instance that already holds SSTIX data is not supported, apart from not failing as
a whole.

Implemented so far: E02, E01, E03, the relationship types and the export (references
inside a payload, the exchange bundle).

## Files

| File | Content |
| --- | --- |
| `schemas/` | Byte-for-byte copies of the package's JSON Schemas, extension registry and Extension Definitions. `SOURCE.json` records the package revision and the SHA-256 of each copy. Do not edit them. |
| `sstix-constants.ts` | Definition IDs, carrier types, schema IDs and identity namespaces, read from the registry copy |
| `sstix-definitions.ts` | The Extension Definition objects and their producer Identity, as constants |
| `sstix-canonical.ts` | RFC 8785 canonical JSON |
| `sstix-validation.ts` | JSON Schema validation of E01, E02 and E03 payloads (draft 2020-12) |
| `sstix-names.ts` | Names of the internal attributes, of the errors and of the work messages |
| `sstix-e02.ts` | E02 rules as pure functions: resource IDs, derived attributes, merge of two descriptions |
| `sstix-e01.ts` | E01 rules as pure functions: kind, note ID, derived attributes |
| `sstix-e03.ts` | E03 rules as pure functions: observation ID, stored body, derived attributes, display value |
| `sstix-carrier.ts` | The three functions the platform's create and upsert code calls, and the write path of E02 carriers |
| `sstix-note.ts` | Write path of E01 notes: creation, check against a matching stored note, upsert |
| `sstix-observation.ts` | Write path of observations: creation, check against the stored observation, upsert |
| `sstix-observation-domain.ts` | The function behind the mutation `sstixObservationAdd` |
| `sstix-relationships.ts` | The four SSTIX relationship types, the pairs of types they join, the added `targets` pair, and the check that refuses their creation when the flag is off |
| `sstix-received.ts` | What the bundle splitter does for SSTIX: the copy of a note's `created_by_ref` and `object_refs` as received, and the rule that leaves the body of an observation alone |
| `sstix-work.ts` | Messages written into the importing work |
| `sstix-export.ts` | What the STIX converter emits for SSTIX: the entries for `extensions`, the exported form of an observation, `object_refs` of a note, the form of a marking definition, and the exchange bundle. No database access |
| `sstix-references.ts` | References inside a payload: how one is recognised, collected and replaced, and the data the loader attaches to a loaded object for the converter |
| `sstix-loader.ts` | The one function the platform's loader calls: looks up the targets of the references and, when asked, reads the bytes of an Artifact |
| `sstix-bundle-domain.ts` | The function behind the query `sstixExchangeBundle` |
| `sstix.ts` | Storage attributes (`x_sstix_*`), registered on Infrastructure, four Identity types and Note; the type `Sstix-Observation`, its identity, its attributes and its name in events |
| `sstix.graphql`, `sstix-graphql.ts` | GraphQL input fields and read-only fields, added with `extend`; the type `SstixObservation` and its mutation; the query `sstixExchangeBundle` |

## E02 on infrastructure and identity

- **Storage.** The whole E02 extension object is stored as canonical JSON in `x_sstix_e02`.
  Asset kind, identifier values and identifier kinds are derived from it. The `x_sstix_*`
  names are internal: they are never exported, and none can be edited through an update.
- **ID.** One ID per scoped identifier that is not temporary and has a known scope:
  `<stix type>--UUIDv5(carrier namespace, canonical JSON of the five identity fields)`,
  as rule V03 of the model defines. The ID whose identity JSON sorts first becomes the
  object's standard ID and `x_sstix_id`; it never changes afterwards. The other IDs and
  the ID the object arrived with are kept in `x_opencti_stix_ids`, so the object is found
  by any of them. Names and aliases do not identify an SSTIX resource.
- **Same resource again.** Scoped identifiers are unioned. A stored identifier is replaced
  only by a version that is not older, from a source the platform would let update the
  object. `asset_kind` keeps its stored value; a different incoming value is reported as
  `SSTIX_FIELD_CONFLICT` in the messages of the importing work.
- **Two stored resources match.** The incoming object is rejected with
  `SSTIX_RESOURCE_BINDING_CONFLICT`; nothing is merged.
- **Carriers.** Infrastructure, Individual, Organization, Sector, System. Not SecurityPlatform.

## E01 on note

A note with the E01 extension is a source record (`record`) or an assessment (`assertion`).

- **Input.** `x_sstix_e01` is the extension object. `x_sstix_created_by_ref` and
  `x_sstix_object_refs` are `created_by_ref` and `object_refs` as the producer sent them.
  The import resolves the native references and drops the ones it cannot link, so both
  bundle splitters copy them first into one transport property of the note,
  `sstix_received`: the platform's (`src/utils/stix2-splitter.ts`, used for a bundle that
  arrives through the API) and pycti's (used by connectors and by the worker). pycti
  reads the property when it imports the note, and sends the text of the note without
  rewriting it.
- **Storage.** The extension object as canonical JSON in `x_sstix_e01`; kind, assertion
  kind, evidence kind, source namespace and record locator derived from it; the two
  received values in `x_sstix_created_by_ref` and `x_sstix_object_refs`.
- **ID.** `note--UUIDv5(carrier namespace, canonical JSON of the recipe input)`, from the
  registry (`identity.carrier_identity`): `created_by_ref` and the record key for a source
  record; `created_by_ref`, `content`, `object_refs` and the whole extension object for an
  assessment. A note that arrives with a random ID gets this ID as its standard ID. A note
  that arrives with a name-based ID keeps it, and the computed ID becomes an alias: an
  export rewrites the references the recipe hashes, so the hash of an exported note cannot
  be recomputed. OpenCTI's own note identity (content, created, abstract) is not used for
  these notes, and a note without E01 keeps it unchanged.
- **Same note again.** The standard ID and the stored producer never change. Content,
  payload and received `object_refs` are one version: they are replaced together, and only
  by a version whose `modified` is not older, from a source the platform would let update
  the note. The hash of every version that arrives becomes an alias. A version that is
  not applied is reported as `SSTIX_VERSION_NOT_APPLIED` in the messages of the work.
- **A note without E01 arrives for a stored SSTIX note.** Its content, `object_refs` and
  `created_by_ref` are not applied. Labels, markings and external references follow the
  platform's rules. The work gets `SSTIX_PLAIN_UPDATE_NOT_APPLIED`, naming the note.
- **Rejected, with a named error in the work.** A note that matches two stored notes
  (`SSTIX_NOTE_ID_CONFLICT`); a known ID with another record key
  (`SSTIX_RECORD_KEY_CONFLICT`); a known ID of the other kind (`SSTIX_E01_KIND_CONFLICT`).
  A note or a resource without SSTIX content that would make the platform merge a stored
  SSTIX object with another object is rejected in the same way. This is an interim rule
  and the one place where an object without SSTIX content does not follow the platform's
  own behaviour. It applies only while the `SSTIX` flag is on.
- **Not covered.** An edit through the update API or the user interface is not checked:
  it can change the content of an SSTIX note without its payload. The platform adds
  `object_refs` on an upsert and never removes one; the received list is exact. A note
  without `created_by_ref` gets the importing user as its creator, as any note does.

## E03, the `sstix-observation` type

An observation says what one source recorded: a metric, an occurrence or a state. It is an
observable type of its own (`Sstix-Observation`), not an extension on an existing type.

- **The type and the flag.** The type, its identity definition and its GraphQL type are
  registered whatever the flag says, so that an instance that stored observations with
  the flag on can still read its data when it is started with the flag off. The flag gates
  the attributes (so the index mapping has no SSTIX field when it is off) and the write
  path (no observation can be stored when it is off). With the flag off a stored
  observation is listed and exported without its content.
- **Input.** The mutation `sstixObservationAdd(input: { x_sstix_e03, objectMarking, ... })`,
  defined in this module. `x_sstix_e03` is the whole `sstix-observation` object as its
  producer sent it. The stock mutation `stixCyberObservableAdd` is not changed and does not
  accept the type. pycti calls the module's mutation from its observable import.
- **Storage.** The object without `type`, `id`, `spec_version`, `extensions` and
  `object_marking_refs`, as canonical JSON in `x_sstix_e03`. Markings are the platform's
  own references. Derived from the object: the four parts of the source key, projection
  key, interpretation version, payload kind (`metric`, `occurrence`, `state`), code, the
  metric value when it is a number, start and end of the first source time, and a display
  value such as `rrc-request-count = 20000 count`. Nothing is rebuilt from derived values.
- **ID.** `sstix-observation--UUIDv5(STIX SCO namespace, canonical JSON of source_key,
  projection_key and interpretation_version)`, rule V06 of the model. The platform
  computes it and accepts no other: an observation that arrives under another ID is
  rejected with `SSTIX_OBSERVATION_ID_MISMATCH`.
- **Same observation again.** Nothing of its content is written. An observation with the
  same ID and other content is rejected with `SSTIX_OBSERVATION_CONFLICT`, which names the
  properties that differ; the stored one is kept. Markings, labels and external
  references follow the platform's rules: an arrival can add one and removes none.
- **References in the body.** `evidence_ref`, `resource_ref`, `definition_ref`,
  `prior_record_ref` and the like are stored as received and are not turned into
  relationships. An export writes each one as the current ID of its target (see Export). Both bundle splitters leave every property of an observation alone,
  except `object_marking_refs`. `granular_markings` stay in the body and are not enforced.
- **Export.** The object the platform builds for any observable (ID, type, markings, its
  own extension entries), with the stored body laid over it and the E03 entry in
  `extensions`. There is no STIX 2.0 form: `toStix(version: stix_2_0)` on an observation
  fails for that object. Every bulk output of the platform uses STIX 2.1.
- **Not covered.** pycti's own export (`prepare_export`, used by export connectors) reads
  objects through GraphQL fragments per type and does not know the body. An edit of the
  SSTIX attributes through the update API is refused by the attribute definitions
  (`update: false`); score, description, labels and markings can be edited as on any
  observable.

## Relationship types

The model has four relationship types of its own, and uses the stock type `targets`
between a pair of types that STIX does not list for it.

| Type | From | To |
| --- | --- | --- |
| `sstix-realizes` | Infrastructure | Infrastructure |
| `sstix-deployed-on` | Infrastructure | Infrastructure |
| `sstix-depends-on` | Infrastructure | Infrastructure |
| `sstix-same-alarm-episode` | Sstix-Observation or Note | Sstix-Observation or Note |
| `targets` (stock type, added pair) | Attack-Pattern | Infrastructure |

- **Registration.** `registerSstixRelationships` in `sstix-relationships.ts`, called when
  the module loads. Each name is added to the platform's list of core relationship types
  and to its type registry, with the attributes and the references of any core
  relationship; each pair is added to the platform's map of allowed pairs. A relationship
  has no SSTIX attribute. No file of the platform's schema is edited.
- **The flag.** Names and pairs are registered whatever the flag says. The platform
  fails when it converts a stored relationship whose pair is not registered, and a live
  stream stops on that error, so an instance that stored such relationships with the
  flag on must still know them with the flag off. The price: with the flag off the index
  mapping has four more fields (`rel_sstix-realizes` and so on, one per type, as every
  core relationship type has) and nothing else. Creation is refused with the flag off by
  `assertSstixRelationshipCreation`, which `addStixCoreRelationship` in
  `src/domain/stixCoreRelationship.js` calls before it writes anything: the four types
  with `Feature is disabled`, and `targets` from an attack pattern to an infrastructure
  with the message the stock platform gives for a pair that is not allowed. That call is
  the one line this module adds to that file. Code that creates a relationship without
  that function (the rule engine, restoring from the trash) is not covered.
- **ID.** OpenCTI's own for a relationship: type, both ends, `start_time` and
  `stop_time`. The ID a relationship arrives with becomes an alias. Two relationships of
  one type between the same ends with different times are two relationships.
- **Ends.** The platform checks the types of the ends and nothing else. The rules of the
  model on these relationships are not enforced: that the ends of
  `sstix-same-alarm-episode` report alarm occurrences (any Note is accepted as an end),
  that a relationship lies within the validity of its ends, that a note cites it as
  evidence.
- **Export.** A STIX `relationship` whose ends are the platform IDs of the stored ends.
  In OpenCTI's own extension entry the four types and the added `targets` pair carry
  `extension_type: new-sro`, as every type or pair that STIX does not define does. STIX
  2.1 does not forbid either: a relationship type may be any string, and the
  relationships it lists for an object type are not the only ones allowed (sections 5.1
  and 4.1.2 of the specification).
- **Not covered.** The user interface reads the allowed pairs from the platform
  (`schemaRelationsTypesMapping`) and has no translation for the four names; how it
  shows these relationships has not been checked. pycti has no list of relationship
  types and is not changed.

## Export

What follows applies to every STIX 2.1 output the platform builds from stored objects,
unless a line says otherwise. An export never changes what is stored.

- **Where.** `loadElementsWithDependencies` in `src/database/middleware.ts` calls
  `attachSstixExportData` (`sstix-loader.ts`) on the objects it has loaded. That call is
  the one line this module adds to that file. It looks up what the converter needs and
  attaches it to each loaded object under a JavaScript symbol, which no index, queue or
  serialised event can carry. The converter (`src/database/stix-2-1-converter.ts`) has no
  database access and reads what was attached through `sstix-export.ts`. With the flag off
  the call returns at once. A failure of the lookup is logged and the load goes on: the
  export then carries the references as stored.
- **References inside a payload.** A payload names other objects by the ID its producer
  gave them, and the platform gives most objects another ID. On export every reference in
  an E01 or E02 entry and in the body of an observation is written as the current
  standard ID of its target. A reference is any string of the form `<type>--<UUID>`, at
  any depth. Nothing under an identity property is touched (`source_key`,
  `projection_key`, `interpretation_version`, the five fields of a scoped identifier,
  `record_key`): IDs are computed from these, and they hold URIs and codes, not
  references. The target is looked up among internal IDs, standard IDs and the IDs an
  object arrived with, with the rights of the requesting user. A reference stays as it was
  stored when its target is not in the platform, when the user may not see it, or when two
  stored objects answer to it (logged as a warning).
- **`object_refs` of a note with an E01 entry.** The list the producer sent
  (`x_sstix_object_refs`) is the record. It is exported in the producer's order, each
  entry as the current ID of its target. An entry whose target is absent, or not visible
  to the requesting user, is left out, as the platform leaves out any such link. The
  lookup is the platform's own, by ID and markings: a relationship the user may read stays
  in the list even when the platform does not export it to that user because one of its
  ends is hidden, as it stays in the platform's own list. Objects
  linked to the note on the platform after import follow at the end. A note that lists
  itself keeps that entry, which the platform cannot hold as a link. A consequence: a link
  of the producer's list that is removed on the platform is still exported while its
  target is stored; a later version from the producer replaces the list. Without the
  loader's data (an event built at write time), with the flag off, and for any other
  note, the platform's own list is exported.
- **Marking definition.** Exported without `modified`, which STIX 2.1 does not define
  for this type. A statement also carries its text as `definition.statement`; `name`
  stays. With the flag off the platform's own form is exported.
- **Artifact.** The platform stores the bytes of an Artifact as a file and exports the
  Artifact without `payload_bin`. The exchange bundle puts the bytes back. Its load asks
  for them with the option `sstixArtifactPayload`, and the loader reads the file when the
  Artifact has a SHA-256 and a stored file whose size is at most the cap, whose markings
  the user may see, and whose bytes have that SHA-256. At most three files of an Artifact
  are tried. The cap is `sstix:artifact_payload_max_bytes` (environment
  `SSTIX__ARTIFACT_PAYLOAD_MAX_BYTES`), 5 MiB by default. An Artifact above the cap, or
  one that fails a condition, is exported as the platform exports it: without
  `payload_bin` and without `url`, which a STIX validator rejects. No other output
  (`stix`, `toStix`, events, streams) carries the bytes.
- **Exchange bundle.** `sstixExchangeBundle(ids: [String!]!): String`, with the capability
  `KNOWLEDGE` and the flag `SSTIX`, in `sstix-bundle-domain.ts`. It returns a STIX 2.1
  bundle as JSON text: the objects the user may see, in the order asked for. An ID may be
  an internal ID, a standard ID or an ID the object arrived with. An ID that names
  nothing, or an object the user may not see, is left out without an error; an object
  named twice is exported once. At most 5,000 IDs. When an object carries SSTIX content,
  the three Extension Definitions and the Identity of their producer are appended as the
  package ships them, unless an object with the same ID is already there. Only the objects
  asked for are exported: nothing they refer to is added. The query is not wired to
  streams, TAXII, the export connectors or the user interface.
- **Not covered.** OpenCTI adds its own extension entries to every exported object. The
  SSTIX profile is closed, so the package validator rejects them, and the platform does
  not remove them; `opencti-integration/tools/strip_opencti_additions.py` in the SSTIX
  model workspace removes them for a test. pycti's own export (`prepare_export`) does not
  use this path. An exchange bundle reads the file of every Artifact it holds, so it gets
  slower as their number and size grow. A reference to an object the user may not see is
  exported as the producer's ID, which that user can already read in the stored payload.

## Validation boundary

The module validates payloads against the JSON Schemas only. The semantic rules of the
SSTIX validator (`validator/validate.py` in the package, rules V01 to V27) are not
enforced by the platform, so the platform can accept a payload that the SSTIX
validator rejects. Run the package validator on exported bundles.

Known limit, relationships: rule V25 requires both ends of `sstix-same-alarm-episode` to
be alarm occurrences (an observation whose `occurrence.event_kind` is `alarm-event`, or
a Note whose E01 assessment is a `reported-occurrence` with `event_kind` `alarm-event`).
The platform checks the entity type of an end only. It stores this relationship with any
Note or any observation at an end, also one that is not an alarm occurrence, and the
package validator then rejects the exported bundle.

## Updating the copies

The copies and the test fixtures in `tests/data/sstix/` are written by
`opencti-integration/tools/sync_package_copies.py` in the SSTIX model workspace, which
checks every file against the package's own manifests first. Run it again after a
package revision; with `--check` it only reports whether the copies still match.
