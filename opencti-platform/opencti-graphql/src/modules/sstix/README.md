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

Implemented so far: E02, E01, E03, the relationship types, the export (references
inside a payload, the exchange bundle), re-import of an own export, the edit guard, the
unresolved binding record and the check on the ends of `sstix-same-alarm-episode`.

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
| `sstix-carrier.ts` | The three functions the platform's create and upsert code calls, and the write path of E02 carriers. One of them, `resolveSstixMatches`, decides what happens when an incoming object matches several stored objects |
| `sstix-same-version.ts` | The comparison "the same version after references are resolved", used when an object arrives again |
| `sstix-binding.ts` | The unresolved binding record: what it holds, its ID, how it is written |
| `sstix-binding-domain.ts` | The functions behind the query `sstixUnresolvedBindings` and the mutation `sstixUnresolvedBindingDelete` |
| `sstix-guard.ts` | What the platform's own operations may not do to a stored SSTIX object: an edit, the deletion of a link, a merge |
| `sstix-note.ts` | Write path of E01 notes: creation, check against a matching stored note, upsert |
| `sstix-observation.ts` | Write path of observations: creation, check against the stored observation, upsert |
| `sstix-observation-domain.ts` | The function behind the mutation `sstixObservationAdd` |
| `sstix-relationships.ts` | The four SSTIX relationship types, the pairs of types they join, the added `targets` pair, the check that refuses their creation when the flag is off, and the check on the ends of `sstix-same-alarm-episode` |
| `sstix-received.ts` | What the bundle splitter does for SSTIX: the copy of a note's `created_by_ref` and `object_refs` as received (without the links another platform marked as its own), and the rule that leaves the body of an observation alone |
| `sstix-work.ts` | Messages written into the importing work |
| `sstix-export.ts` | What the STIX converter emits for SSTIX: the entries for `extensions`, the exported form of an observation, `object_refs` of a note and the list of the links added on the platform, the producer's time, the form of a marking definition, and the exchange bundle. No database access |
| `sstix-references.ts` | References inside a payload: how one is recognised, collected and replaced, and the data the loader attaches to a loaded object for the converter |
| `sstix-loader.ts` | The one function the platform's loader calls: looks up the targets of the references and, when asked, reads the bytes of an Artifact |
| `sstix-event.ts` | The object of a create or update event: an object with SSTIX content gets the loader's reference map (or, by a setting, is read back after the write), so a live event has the form of an export |
| `sstix-bundle-domain.ts` | The function behind the query `sstixExchangeBundle` |
| `sstix.ts` | Storage attributes (`x_sstix_*`), registered on Infrastructure, four Identity types and Note; the type `Sstix-Observation`, its identity, its attributes and its name in events; the internal type `SstixUnresolvedBinding` and its attributes |
| `sstix.graphql`, `sstix-graphql.ts` | GraphQL input fields and read-only fields, added with `extend`; the type `SstixObservation` and its mutation; the query `sstixExchangeBundle`; the type `SstixUnresolvedBinding`, its list query and its delete mutation |

Calls from `src/database/middleware.ts`, each a single call into this module that does
nothing without SSTIX content or with the flag off:

| Where | Call | For |
| --- | --- | --- |
| `internalCreateEntityRaw` | `prepareSstixCreateInput` | the IDs and derived attributes of an incoming SSTIX object |
| `internalCreateEntityRaw` | `resolveSstixMatches` | several stored objects match the incoming one |
| `loadElementsWithDependencies` | `attachSstixExportData` | what an export needs |
| `updateAttributeMetaResolved` | `assertSstixEditAllowed` | the edit guard |
| `internalDeleteElementById` | `assertSstixLinkDeletionAllowed` | the edit guard, for a link deleted by its own ID |
| `mergeEntities` | `assertSstixMergeAllowed` | the merge refusal |

To re-check at an upgrade to a new upstream version: each of the six calls is still in
place and still runs before anything is written; and only the import path sets the
`upsert` option that the edit guard relies on (see Edits and merges).

Calls from `src/database/stream/stream-handler.ts`, each around the platform's own event
builder, and each a no-op without SSTIX content or with the flag off:

| Where | Call | For |
| --- | --- | --- |
| `storeCreateEntityEvent` | `buildSstixCreateEvent` | the object of a create event |
| `storeUpdateEvent` | `buildSstixUpdateEvent` | the object of an update event and the patch against the form before the change |

To re-check at an upgrade: both calls are still in place, and both functions are still
called after the write is finished and visible to a search.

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
- **The same description again.** A description whose parts equal the stored ones after
  references are resolved (see Re-import) changes nothing, the producer's time included.
- **Two stored resources match.** The incoming object is rejected with
  `SSTIX_RESOURCE_BINDING_CONFLICT`; nothing is merged, and an unresolved binding record
  is stored (see below).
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
  not applied is reported as `SSTIX_VERSION_NOT_APPLIED` in the messages of the work. A
  note whose content, payload and list equal the stored ones after references are resolved
  is the same version, and nothing of it is applied (see Re-import).
- **A note without E01 arrives for a stored SSTIX note.** Its content, `object_refs` and
  `created_by_ref` are not applied. Labels, markings and external references follow the
  platform's rules. The work gets `SSTIX_PLAIN_UPDATE_NOT_APPLIED`, naming the note.
- **Rejected, with a named error in the work.** A note that matches two stored notes
  (`SSTIX_NOTE_ID_CONFLICT`); a known ID with another record key
  (`SSTIX_RECORD_KEY_CONFLICT`); a known ID of the other kind (`SSTIX_E01_KIND_CONFLICT`).
  Each of these two-match refusals stores an unresolved binding record.
- **An object without SSTIX content matches a stored SSTIX object and another object.**
  The platform would merge the stored objects. It does not: see Unresolved binding record.
  This is the one place where an object without SSTIX content does not follow the
  platform's own behaviour, and it applies only while the `SSTIX` flag is on.
- **Edits on the platform.** Refused where they would take the note apart: see Edits and
  merges.
- **Not covered.** The platform adds `object_refs` on an upsert and never removes one; the
  received list is exact. A note without `created_by_ref` gets the importing user as its
  creator, as any note does.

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
  properties that differ; the stored one is kept. "Other content" is judged after
  references are resolved (see Re-import), so an observation that comes back from an
  export is accepted. Markings, labels and external references follow the platform's
  rules: an arrival can add one and removes none.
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
- **Ends.** The platform checks the types of the ends. For `sstix-same-alarm-episode` it
  also checks, when the relationship is created with the flag on, that each end is an
  alarm occurrence by its stored content: an observation whose `occurrence.event_kind` is
  `alarm-event`, or a Note whose E01 assessment is a `reported-occurrence` with
  `body.event_kind` `alarm-event` (rule V25 of the model). Another end is refused with
  `SSTIX_ALARM_EPISODE_END_NOT_ALLOWED`; the rest of the bundle is stored. An end that
  cannot be loaded, or that is of another type than Note or Sstix-Observation, is left to
  the platform's own error. The other rules of the model on
  these relationships are not enforced: that a relationship lies within the validity of
  its ends, that a note cites it as evidence. See Validation boundary for what the alarm
  check does not cover.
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
  itself keeps that entry, which the platform cannot hold as a link. A link of the
  producer's list cannot be removed on the platform (see Edits and merges), so the
  platform's view and the export agree; a later version from the producer replaces the
  list. Without the loader's data, with the flag off, and for any other note, the
  platform's own list is exported.
- **Events.** A create or update event is built at write time from an object held in
  memory, which the loader has not prepared. `sstix-event.ts` gives the object of such an
  event the loader's reference map before the event is built, so a live event carries the
  same references, the same list and the same split as an export, a TAXII page and an
  event that is read again later. The form before a change gets the map as well, so the
  patch of the event compares two objects of one form. This costs one lookup for each
  create or update of an object with SSTIX content, and nothing for any other event.
  When the lookup fails, or the two forms show no difference for an update, the event is
  sent in the form held in memory and a warning is logged: the write is never failed by
  this. The setting `sstix:live_event_form` with the value `loaded` reads the object back
  after the write instead (one load more for each such event); any other value, and no
  value, is the default. **Named exception of the default:** when a label or a link is
  added or removed, the write holds the object with the `updated_at` it had before, so
  the event carries that time and its patch does not name `updated_at`; the stored time
  is set by the search engine and is not returned to the write. Stock OpenCTI sends the
  same, and the content a receiver ends with is equal either way (measured). With
  `loaded` the event carries the stored time.
  Limits: the map is resolved with the rights of the user who wrote, and an event that is
  read again later is built with the rights of its reader; a reference inside the payload whose
  target is not stored yet is sent as it is stored, with the ID its producer gave, and a
  receiver resolves it when it exports, provided it knows that ID as another ID of the
  target; an entry of the producer's list whose target is not stored yet is left out of
  the event, and no later event adds it when the target arrives, so a receiver that
  follows live events keeps the shorter list until the note is written again, while a
  receiver that connects afterwards gets the full list; delete and merge events were
  already built from loaded objects and are not changed.
- **Links added on the platform.** The entries that follow the producer's list are also
  named in OpenCTI's own extension entry of the note, as `platform_object_refs`. Nothing
  is written into the SSTIX entry, and the name has no `x_sstix_` prefix. A platform that
  imports the note takes `object_refs` without those IDs as the producer's list and
  stores those IDs as links of its own, so the split survives a round trip and a second
  instance. Both captures apply it: the platform's (`sstix-received.ts`) and pycti's
  (`pycti/utils/sstix.py`). A note without the field is handled as before: its whole
  `object_refs` is the producer's list. The field is not written without the loader's
  data, for a note without E01, or with the flag off. A consumer that does not know the
  field reads the added entries as the producer's.
- **`modified` of an SSTIX object.** A Note with an E01 entry and a resource with an E02
  entry are exported with the `modified` their producer sent (`x_sstix_producer_modified`).
  The platform's own time of the object is `updated_at` in OpenCTI's extension entry, as
  for every object. An object without SSTIX content keeps the platform's `modified`.
  So does every relationship, of an SSTIX type or not: no producer's time is stored for
  a relationship, so its exported `modified` is the time this instance stored it, and two
  instances export different values for the same relationship.
  Limits: an object that was changed on the platform (a label, a link, a description on
  a resource) leaves with its producer's `modified` and other content, so a consumer
  cannot tell from `modified` that something changed; and no consumer other than OpenCTI
  was tested. The model has no field for the producer's time of its own; that is a
  question for SSTIX 0.1.2.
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

## Re-import

An export writes a reference inside a payload as the platform's ID of its target, so an
object that comes back differs from the stored one in how its references are spelled.

- **The rule.** An incoming Note, resource or observation is the same version as the
  stored one when its payload (and, for a Note, its `content` and its producer's
  `object_refs`) equal the stored ones after every reference on both sides is replaced by
  the stored object it names (`sstix-same-version.ts`). For the same version nothing is
  applied: not the payload, not the list, not the producer's time, and no alias for the
  rewritten copy. Links that came with it are added by the platform's own rule. Anything
  else follows the rules above (newer version, older version, conflict).
- **Limits.** The comparison depends on what is stored when the object arrives: a
  reference to an object that arrives later in the same bundle does not resolve yet, and
  the object then counts as another version. A reference that names no stored object, or
  two, is compared as text. The same content with a newer `modified` from the producer
  is the same version, so the stored producer's time does not move. A Note whose
  producer's list names a target that is absent, or hidden from the exporting user, is
  exported without that entry, and that export counts as another version when it comes
  back.
- **Measured.** The exchange bundle of each of the five packaged bundles, imported into
  the instance it came from, creates nothing and changes no stored field, `updated_at`
  included. One stock object is an exception that the stock platform shows as well: the
  Observed Data gets a new `modified`.
- **Known limit: an assessment under a fresh ID with re-identified references.** An
  assessment that is sent again with a fresh ID and with its references written as other
  IDs is stored a second time. Its ID is computed from the references as written, so the
  platform has nothing that says it is the same assessment. The same bundle under fresh
  IDs with the references as the producer wrote them creates nothing. Whether the ID
  recipes should use values that survive such rewriting is a question for SSTIX 0.1.2.
  An observation under another ID than the computed one is refused; that is the rule of
  the model and not a limit.
- **Other IDs of an observable.** A platform exports an observable under the ID it
  computes and lists the IDs the observable arrived with as `stix_ids` in OpenCTI's own
  extension entry. The mutation `stixCyberObservableAdd` takes that list as
  `x_opencti_stix_ids`, as the mutations of the other object types do, and pycti's import
  passes it on, for an observable, an Artifact and a sighting. Without it a receiving
  platform cannot resolve a reference inside SSTIX content that names an observable by
  the ID its producer gave. Measured between two instances of this fork on the five
  packaged bundles: every other ID that the sender holds is held by the receiver, over
  the synchronizer and over TAXII (before: 19 observables and Artifacts lost one).
  Known limits: an ID that is a version 1 UUID is not exported at all (`isTrustedStixId`
  in `stix-2-1-converter.ts`), so it does not reach a receiver; and this pycti always
  sends the argument, so it needs a platform that has it.

## Edits and merges

A Note with an E01 entry is a record of what its producer said: its text, the objects it
lists and its producer go into its SSTIX ID, and an export gives the producer's list
back. `sstix-guard.ts` refuses, while the flag is on and before anything is written:

- **Edits of such a Note**, with `SSTIX_EDIT_NOT_ALLOWED`: a change of `content` that
  does not come with the payload (only an import carries one); the removal of a link to
  an object the producer's list names, or a replacement of the links by a list that lacks
  one; any change or removal of `created_by_ref`. Adding a link stays allowed, and so
  does every other property. An import is not judged here: the write path decides what
  an incoming version may change.
- **The deletion of such a link by its own ID**, with the same error.
- **A merge whose source carries SSTIX content** (an E01 Note, an E02 resource or an
  observation), with `SSTIX_MERGE_NOT_ALLOWED`: a merge moves the IDs and links of its
  source to its target and deletes the source, which would take the payload, the SSTIX ID
  and the producer's list apart. Merging an object without SSTIX content into an SSTIX
  object is allowed and leaves the SSTIX content as it is.
- **Not covered.** Deleting the Note or a linked object; a restore from the trash; a
  write that does not pass `updateAttributeMetaResolved`, `internalDeleteElementById` or
  `mergeEntities`. Kept for later: a merge that knows SSTIX (identifiers combined, an
  analyst's choice for plain fields), and the removal of a link that the payload does not
  name.
- **Known limit: the guard does not judge a change made by an import.** It skips a change
  that carries the platform's `upsert` option, which marks a change made by an import;
  what an incoming version may change is decided on the write path (`sstix-note.ts`). One
  place in the platform sets the option today, the upsert of an incoming object in
  `middleware.ts`. That was confirmed by reading the code and nothing enforces it: any
  other caller that set the option would pass the guard. It is on the list to re-check at
  an upgrade (see Files).

## Unresolved binding record

An incoming object can match two or more stored objects: by the ID it arrives with, by an
ID computed for it, or by a key the platform uses for its type. When SSTIX content is
involved the platform does not merge them (`resolveSstixMatches`), and writes down what
it met.

- **An object without SSTIX content, one match by its ID that carries SSTIX content.** It
  is applied to that match as a plain copy: only additive properties (labels, markings,
  external references and the like) are applied, and no ID or alias of the other match is
  taken over. The other match is not touched. The import goes on, and the work gets
  `SSTIX_UNRESOLVED_BINDING`.
- **Every other case with SSTIX content.** Refused with the named error of its type
  (`SSTIX_NOTE_ID_CONFLICT`, `SSTIX_RESOURCE_BINDING_CONFLICT`,
  `SSTIX_OBSERVATION_CONFLICT`); no stored object changes.
- **The record.** An internal object of type `SstixUnresolvedBinding`: the incoming ID and
  type, every match with its IDs, how it matched (`incoming-id`, `computed-id`,
  `platform-key`) and whether it carries SSTIX content, the outcome
  (`applied-as-plain-copy` or the error name), first seen, last seen and a count. Its ID
  is computed from the incoming ID, the type and the matches, so the same case seen again
  moves last seen and the count. The message of the work names the record.
- **Reading.** `sstixUnresolvedBindings(first: Int)` with the capability `KNOWLEDGE`, the
  one seen last first; `sstixUnresolvedBindingDelete(id)` with the capability to delete
  knowledge. Both need the flag.
- **Limits.** The record is left out of an exchange bundle and is never on a stream. The
  stock query `stix(id)` answers for it as for any internal object of the platform: its ID
  and type, and none of its content. It holds IDs as text:
  it can outlive an object it names, and nothing removes it when the matched objects are
  merged or deleted. A record that cannot be written is logged and does not change what
  happens to the incoming object. There is no user interface for it.

## Validation boundary

The module validates payloads against the JSON Schemas only. The semantic rules of the
SSTIX validator (`validator/validate.py` in the package, rules V01 to V27) are not
enforced by the platform, with one exception, so the platform can accept a payload that
the SSTIX validator rejects. Run the package validator on exported bundles.

The exception, relationships: rule V25 requires both ends of `sstix-same-alarm-episode`
to be alarm occurrences. The platform checks it when the relationship is created (see
Relationship types). Not checked: the clause of the rule on inferred episodes; an end
that is edited or replaced by a later version afterwards; a relationship written by the
rule engine or restored from the trash; a relationship stored while the flag was off or
before this check existed. The package validator rejects an exported bundle in those
cases.

## Updating the copies

The copies and the test fixtures in `tests/data/sstix/` are written by
`opencti-integration/tools/sync_package_copies.py` in the SSTIX model workspace, which
checks every file against the package's own manifests first. Run it again after a
package revision; with `--check` it only reports whether the copies still match.
