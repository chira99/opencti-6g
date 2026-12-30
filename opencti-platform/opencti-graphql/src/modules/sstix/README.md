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
| `sstix-guard.ts` | What the platform's own operations may not do to a stored SSTIX object: an edit, the deletion of a link, a merge. By a setting, the refusal of an input whose marking definition cannot be resolved |
| `sstix-note.ts` | Write path of E01 notes: creation, check against a matching stored note, upsert |
| `sstix-observation.ts` | Write path of observations: creation, check against the stored observation, upsert |
| `sstix-observation-domain.ts` | The function behind the mutation `sstixObservationAdd` |
| `sstix-relationships.ts` | The four SSTIX relationship types, the pairs of types they join, the added `targets` pair, the check that refuses their creation when the flag is off, and the check on the ends of `sstix-same-alarm-episode` |
| `sstix-received.ts` | What the bundle splitter does for SSTIX: the copy of a note's `created_by_ref` and `object_refs` as received (without the links another platform marked as its own), and the rule that leaves the body of an observation alone |
| `sstix-work.ts` | Messages written into the importing work, and the line in the platform's log for everything the module refuses or does not apply (`[SSTIX-REFUSAL]`) |
| `sstix-export.ts` | What the STIX converter emits for SSTIX: the entries for `extensions`, the exported form of an observation, `object_refs` of a note and the list of the links added on the platform, the producer's time, the form of a marking definition, and the exchange bundle. No database access |
| `sstix-references.ts` | References inside a payload: how one is recognised, collected and replaced, and the data the loader attaches to a loaded object for the converter |
| `sstix-loader.ts` | The one function the platform's loader calls: looks up the targets of the references and, when asked, reads the bytes of an Artifact |
| `sstix-event.ts` | The object of a create or update event: a created object with SSTIX content gets the loader's reference map and a changed one is read back after the write (a setting names one way for both), so a live event has the form of an export and an update event carries the stored time |
| `sstix-links.ts` | The links of a Note whose objects are stored after it: the cache of waiting entries in Redis, the search of the Notes that list an object, the link by the platform's own function, the batches, and the query `sstixWaitingLinks`. Also the removal of the link of an entry that a newer version of a Note drops |
| `sstix-bundle-domain.ts` | The function behind the query `sstixExchangeBundle` |
| `sstix-taxii-page.ts` | One page of a TAXII collection: the bytes of an Artifact, the marking definitions, creators and relationship ends its objects need, the Extension Definitions once per read, the limit of the request, the budget of file bytes, and what a public collection gets |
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
| `inputResolveRefs` | `assertSstixMarkingsResolved` | by a setting, the refusal of an input whose marking definition cannot be resolved (does nothing unless the setting is `refuse`) |

To re-check at an upgrade to a new upstream version: each of the seven calls is still in
place and still runs before anything is written; and only the import path sets the
`upsert` option that the edit guard relies on (see Edits and merges).

Calls from `src/database/stream/stream-handler.ts`, each around the platform's own event
builder, and each a no-op without SSTIX content or with the flag off:

| Where | Call | For |
| --- | --- | --- |
| `storeCreateEntityEvent` | `buildSstixCreateEvent` | the object of a create event |
| `storeUpdateEvent` | `buildSstixUpdateEvent` | the object of an update event and the patch against the form before the change |
| `storeCreateEntityEvent`, `storeCreateRelationEvent` | `warnSstixMarkingsNotStored` | the warning for an object stored without a marking definition it named (see A marking definition the receiver cannot resolve) |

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
  not applied is reported as `SSTIX_VERSION_NOT_APPLIED` in the messages of the work and
  in the platform's log (see Receiving from another platform). A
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

## Reading: filters, search and ordering

What a list query can do with SSTIX content. None of this changes what is stored or
exported; it uses fields that the index already holds.

- **Filters.** The attributes derived from a payload are filterable (`isFilterable` in
  `sstix.ts`), so `filterKeysSchema` offers them: 5 on a Note, 3 on a resource, 12 on an
  observation (`SSTIX_E01_DERIVED_ATTRIBUTES`, `SSTIX_E02_DERIVED_ATTRIBUTES` and
  `SSTIX_E03_DERIVED_ATTRIBUTES` in `sstix-names.ts`). A text attribute has an exact form
  that ignores upper and lower case, so `eq`, `not_eq`, `contains`, `starts_with` and
  `ends_with` work on it; a date or a number takes the range operators and `within`.
  Example: observations between two times are `x_sstix_time_start` with `gte` and `lt`.
  The API's check of a filter key accepts the name of any registered attribute, so a filter
  on `x_sstix_id`, `x_sstix_object_refs` or `x_sstix_created_by_ref` is accepted too; these
  three are not offered.
- **A payload is text without an exact form.** On `x_sstix_e01`, `x_sstix_e02` and
  `x_sstix_e03`, `eq` and `contains` return nothing and give no error. The `wildcard`
  operator matches its value as a phrase anywhere in the stored JSON, whose keys are in
  alphabetical order. The `search` operator matches any part of a hyphenated value, so an
  ID given to it matches every payload that holds an ID of the same type.
- **Search.** The `search` argument looks in the derived attributes that hold text
  (`SSTIX_SEARCH_ATTRIBUTES`, added to `BASE_SEARCH_ATTRIBUTES` in `database/engine.ts`):
  the 20 derived attributes without the two times and the metric value. A payload is not
  searched, so a word that occurs only inside one is not found.
- **Ordering.** `stixCyberObservables` can be ordered by `x_sstix_time_start`
  (`extend enum StixCyberObservablesOrdering` in `sstix.graphql`). An observation without a
  UTC start time, and any other observable, is ordered as the year 1970: first in ascending
  order. With the SSTIX flag off the value stays in the schema, as the type does, but the
  index then has no such field: a query that asks for this ordering fails with a database
  error (measured on 30 December 2026).
- **Not there.** Participants, observed identifiers and evidence links have no attribute of
  their own, and a reference inside a payload is not a relationship. A list query that
  takes relationship ends (`fromOrToId`, `fromId`, `toId`) needs the platform's ID of an
  object; a read by ID accepts the producer's ID as well.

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
  this.
  **An update event is read back.** For an update the object is read after the write
  instead of taking the one held in memory: one load more, measured as about 19 ms on a
  label update of 115 ms (15 December 2026), and nothing on an import of new objects,
  which writes create events. The reason: when a label or a link is added or removed,
  the write holds the object with the `updated_at` it had before; the stored time is set
  by the search engine and is not returned to the write. An event built from the object
  in memory carries the old time, and a platform that follows drops an update that looks
  older than its own last change of the field (see Receiving from another platform).
  Read back, every update event of an object with SSTIX content carries the stored time.
  The setting `sstix:live_event_form` names one way for both kinds of event: `attached`
  (the map only, also for an update: the form before 15 December 2026, with the old time
  on a label or link change, as stock OpenCTI sends it) or `loaded` (read back, also for
  a create). Any other value, and no value, is the default.
  Limits: the map is resolved with the rights of the user who wrote, and an event that is
  read again later is built with the rights of its reader; a reference inside the payload whose
  target is not stored yet is sent as it is stored, with the ID its producer gave, and a
  receiver resolves it when it exports, provided it knows that ID as another ID of the
  target; an entry of the producer's list whose target is not stored yet is left out of
  the event, and the update event of the link adds it when the target arrives (see
  "Links second" below); delete and merge events were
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
  `payload_bin` and without `url`, which a STIX validator rejects. A TAXII page carries
  the bytes as well (see A TAXII page). No other output (`stix`, `toStix`, events,
  streams) carries them.
- **Exchange bundle.** `sstixExchangeBundle(ids: [String!]!): String`, with the capability
  `KNOWLEDGE` and the flag `SSTIX`, in `sstix-bundle-domain.ts`. It returns a STIX 2.1
  bundle as JSON text: the objects the user may see, in the order asked for. An ID may be
  an internal ID, a standard ID or an ID the object arrived with. An ID that names
  nothing, or an object the user may not see, is left out without an error; an object
  named twice is exported once. At most 5,000 IDs. When an object carries SSTIX content,
  the three Extension Definitions and the Identity of their producer are appended as the
  package ships them, unless an object with the same ID is already there. Only the objects
  asked for are exported: nothing they refer to is added. **No internal object is
  exported.** An ID that names an internal object of the platform (a user, a group, a
  role, the settings, a connector, a stream or TAXII collection, a synchronizer, the
  unresolved binding record) or an internal relationship (a membership, a role of a
  group) is left out without an error, as an ID that names nothing is. The stock
  converter turns such an object into its ID, type and name, which is not a STIX object;
  the type is read from OpenCTI's own extension entry (`isInternal` in `sstix-export.ts`). The query is not wired to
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

## Links second: a Note stored before the objects it lists

The platform links a Note only to the objects that are stored when the Note is written.
For a Note with an E01 entry the list of its producer is kept (`x_sstix_object_refs`), so
an export still gave the full list once the objects had arrived, while the graph of the
platform lacked the links and a platform that followed the live stream kept the shorter
list. `sstix-links.ts` closes that:

- **The rule.** A stored Note with a received list is linked to every stored object or
  relationship that its list names, when exactly one stored object knows the entry (as
  an export resolves an entry). The link is written when the later of the two is stored.
- **How.** The link is made by the platform's own function for a link (`createRelation`),
  as the system user. That function sends the update event of the Note, with the whole
  list. The link is the producer's: the export lists it in the producer's part and never
  in `platform_object_refs`, and the producer's time of the Note (`modified`) is not
  touched. The edit guard is not in the way: it refuses the removal of such a link, not
  its creation.
- **When.** After the event of a created object or relationship, and after the event of
  a change that gave an object a new ID (its standard ID or another ID). Three calls in
  `stream-handler.ts`; with the flag off, inside a draft, and for the writes of this
  file itself they do nothing.
- **The cheap check.** Redis holds two sets, and the stored Notes are the truth. `waiting`
  holds the entries that had no target when their Note was written: they are known from
  the reference map of the Note's event, with no query. `pending` holds the stored
  objects that still have Notes to link. A write asks with its own IDs, two commands; when
  none of its IDs is in the set, nothing else happens. Each set holds a marker member. A
  set without it (Redis emptied or restarted, or first start with this code) is not
  trusted: the write searches the stored Notes itself, and the two sets are built again
  from the stored Notes, beside the write.
- **Two writes at the same moment.** A Note looks its entries up three times: when the
  platform resolves its links, before the Note is stored; when its event is built (the
  reference map); and once more after it has put the entries without a target into the
  set. An object is stored, searchable at once, and then asks the set. An object stored
  before the first lookup is linked by the platform as it writes the Note. One stored
  between the first and the second is named by the map while the Note in memory is not
  linked to it: the Note sees it. One stored between the second and the third is found
  by the third. One stored after the third finds the entry in the set. So one of the two
  always sees the other. The object links inside its own write. The Note does not: it
  puts the object into `pending` and the batches link it, at once and beside the write,
  holding no lock. Otherwise the writer of the Note, holding the Note, would ask for the
  object while the writer of the object, holding the object, asks for the Note. When
  both see each other, the platform's function finds the existing link and writes
  nothing.
- **A later event of the Note.** The same comparison is made at every event of such a
  Note (a label, a marking, a new version): an entry whose target is stored and not
  linked is handed to the batches. No query is made for it when nothing is open. So a
  link the set did not bring is made at the next change of the Note as well.
- **The cap.** One write links at most `sstix:links_cap` Notes (default 100). The rest
  stays pending and is completed in batches of the same size, beside the write, by the
  process that took the write; one process of a cluster at a time. A link that failed is
  tried again three times and then left pending for that process. The query
  `sstixWaitingLinks` gives what waits: whether the cache is built, the number of IDs no
  stored object has, the number of pending objects and the number of links still to
  write for them, counted in the stored Notes. Reading it also starts what is due, so
  batches that a restart interrupted go on from the next read or the next write.
- **The event.** With the object stored, the form before and the form after the link
  list the same objects, because both resolve the producer's list. `sstix-event.ts`
  leaves the newly linked object out of the producer's part of the form before, so the
  patch of the event says what happened: `object_refs` gained the entry.

Known limits:

- **Entries of the set of waiting IDs never expire.** An ID that no object ever gets stays
  in the set, one member each. An expiry rule is needed before real probe data is imported.
- **A merge that gives its target the IDs of its sources does not trigger the link.** The
  Notes that list one of those IDs are linked at their next event, or when the cache is
  built again.
- **The batches have no registered manager.** A manager needs a label in every language
  file of the front end. To be looked at again when front-end changes are allowed (stage 2).

Not covered:

- an object that is deleted for good and stored again: its entry is not put back into the
  set (a deletion asks nothing), so the Notes are linked at their next event, or when the
  cache is built again;
- a Note whose event could not be prepared (the fallback of "Events" above): its entries
  are not put into the set;
- an ID that two stored objects know: no link, as an export leaves such an entry alone;
- a relationship made by a rule, and anything written inside a draft before the draft is applied;
- a platform with no write and no read of the query: batches that a restart interrupted wait.

Rights: the search and the link are made as the system user, so the result does not
depend on who imported the Note or the object. What a user sees of the link follows the
platform's rules. The update event of the Note is built with the rights of the system user:
next to an event built with the rights of its writer and one built with the rights of its
reader, this is a third case that the withholding of content has to hold for.

## A TAXII page

Stage 1b, step 3. With the flag on, a page of a TAXII collection is composed in
`sstix-taxii-page.ts`, called from `restCollectionStixPage` in
`modules/dataSharing/taxiiCollection-domain.ts`. With the flag off the page is the
platform's own.

The platform puts on a page the objects the collection selects and nothing else. Measured
between two instances before this step: every Artifact arrived without its bytes, a
marking definition named only inside SSTIX content did not arrive, and after a reversed
arrival a relationship whose ends came a page later was refused for good and a Note lost
its creator. A page now also carries what its objects need:

| Added | When |
| --- | --- |
| `payload_bin` of an Artifact | The conditions of the exchange bundle hold (see Export); the bytes are inside the object, so this is no extra object |
| A marking definition | An object on the page names it, in `object_marking_refs` or, for an object with SSTIX content, anywhere inside it. Only a marking definition the requesting user may see |
| The creator of an object; the two ends of a relationship; `sighting_of_ref` and `where_sighted_refs` of a sighting | On a collection that needs a login, unless `sstix:taxii_page_references` is `false`. On a public collection only when `sstix:taxii_page_public_references` is `true` as well |
| The Identity of the SSTIX definitions and the three Extension Definitions | Once per read, on the first page of the read that carries SSTIX content. As the package ships them, unless an object with the same ID is on the page |

The second and third rows apply to an added object as well (at most four rounds). The
objects a Note lists are not added: a receiver with this module links them when they
arrive (Links second).

**Whose rights.** Every stored object that is added is loaded with the rights of the
requesting user, and a marking definition is added only when it is among that user's
allowed markings. Which user that is depends on the collection (`sstixTaxiiPagePlan`):

| Collection | Requesting user | What is added |
| --- | --- | --- |
| Needs a login | The user of the request | Everything in the table above |
| Public, with a user configured | That user, for every request | The bytes, marking definitions and the SSTIX definitions. Creators and relationship ends only with `sstix:taxii_page_public_references` (environment `SSTIX__TAXII_PAGE_PUBLIC_REFERENCES`), off by default |
| Public, without a user | The platform's system user, who may see everything | Nothing. The page is the platform's own: no added object and no bytes. The platform logs `[SSTIX] A TAXII collection without a user is read as an internal user` |

**Order.** The selected objects come first, in the order of the collection. The added
objects follow: the definitions, then marking definitions, then the others with what they
need ahead of them. A receiver that takes a page strictly in order meets an object before
the marking definition or creator it names; this module's own receiver does not depend
on the order of a page.

**The limit.** A response never holds more objects than the request allows (`limit`, and
the platform's own maximum of 500). As many selected objects are served as fit together
with what they need; `more` is then true and `next` names the last selected object that
was served, so the next request goes on after it. An object can therefore be sent on more
than one page: as an added object, and later as a selected one.

**The definitions, once per read.** A read is a chain of requests, each made with the
`next` of the answer before it; a request without `next` starts a new read. When the
definitions have been sent, the `next` of that page and of every later page of the read
carries a mark behind the platform's cursor (`~sstix-definitions`), and
`collectionQuery` takes it off before the cursor is used. `next` is an opaque value to a
TAXII client, which returns it unchanged. A page that carries SSTIX content ends before
the object that would bring the definitions past the limit, so the next page starts with
that object. When the definitions do not fit together with the first object of a page,
the limit of the request wins: the page is filled without them, the platform logs
`[SSTIX] A TAXII page cannot hold the SSTIX definitions; they wait for a later page of
the read`, and the next page tries again. With a limit below 5 they are never sent.

**The budget of file bytes.** `sstix:taxii_page_file_bytes` (environment
`SSTIX__TAXII_PAGE_FILE_BYTES`), 16 MiB by default, counts the files that become
`payload_bin` on one page. The size is asked from the file store before any byte is read,
and the page is cut before the object that would pass the budget. A file above
`sstix:artifact_payload_max_bytes` is not read and counts nothing; its Artifact is served
without bytes, as in an exchange bundle. The receiver then holds the Artifact with its hash
and no file. The sender logs one warning for each such Artifact on a page, with the ID of
the Artifact, the size of the file and the cap (`[SSTIX] An Artifact is served on a TAXII
page without its file, which is above the cap`); the receiver is told nothing.

**The first selected object is always served**, so paging advances. When it does not fit
together with what it needs (a limit below what one object needs, or one file above the
budget), it is served with what fits: marking definitions first, then the other added
objects. The platform logs `[SSTIX] A TAXII page cannot hold an object with all it
needs` with the ID and the number left out.

**The two date headers.** `X-TAXII-Date-Added-First` and `X-TAXII-Date-Added-Last` are
those of the first and the last selected object (`http/httpTaxii.js`). A receiver
continues from the second one, so an added object, which can be much older, must not
set it.

**A request that names what it wants** (`match[id]`, `match[type]`, and the two routes
for one object) gets the selected objects and nothing added. An Artifact still gets its
bytes. The manifest is unchanged: it lists the selected objects.

**Known changes to the platform's behaviour.**

- With the flag on, a TAXII page of any collection, with or without SSTIX data, can hold
  objects the collection does not select. On a collection that needs a login these are
  marking definitions, creators and relationship ends, within the rights of the user and
  outside the collection's filter. On a public collection they are marking definitions
  and the SSTIX definitions only.
- `next` can carry the mark described above.
- Not changed, and stock behaviour: a public collection without a user is read with the
  system's rights, so its selected objects include relationships and sightings that name
  objects by ID which a restricted user could not see. An administrator can remove the
  user of a public collection through the API. This is worth reporting upstream.

**Known limits.**

- A page is larger and an object can be sent more than once. A page of relationships
  whose ends are elsewhere serves about a third of the relationships the limit names.
- With a limit below what one object needs, the object is served without part of it.
- A receiver of a public collection gets no creators and no relationship ends with the
  objects that name them. When those arrive on a later page, or never, it loses the
  relationship or the creator as on the stock platform.
- A page carries the marking definitions; whether the receiver stores them is the
  receiver's matter. A receiver whose importing user may not create marking definitions
  still stores the object without the marking after the worker's retries, unless it sets
  `sstix:unresolved_marking` (see A marking definition the receiver cannot resolve).
- A marking definition the requesting user may not see is not sent, and nothing on the
  page says so. Withholding the object that names it is the work of the restricted-reader
  step.
- **Named exception: the order of `object_marking_refs`.** A receiver can hold the same
  marking definitions of an object in another order than the sender, over TAXII and over
  the synchronizer; this is the stock platform's behaviour. The order carries no meaning:
  STIX 2.1 defines no significance for the position of an entry in this list, every
  listed marking applies, and the list is in no computed ID (not in an SSTIX ID, not in
  the platform's standard ID, not in the ID contributing properties of a STIX observable).
  A comparison of two exports has to treat the list as a set.

## A marking definition the receiver cannot resolve

An incoming object can name a marking definition that the platform cannot resolve for the
writing user: the marking definition is not stored, or the user may not see it. The stock
platform refuses a worker's first attempts and then stores the object **without the
marking**; a write that is not a worker's is accepted at once (`inputResolveRefs` in
`middleware.ts`). The object is then less restricted here than at its source.

**For no object to be less restricted on a receiver, the receiver's importing user needs
the right to create marking definitions** (the capability `SETTINGS_SETMARKINGS`), and
it has to be allowed the marking definitions that are already stored. The marking
definitions arrive with the data (a TAXII page of this module carries them, see A TAXII
page) and such a user stores them before the objects that name them. Measured on
`rrc-storm` with three objects that carry a statement marking and TLP:GREEN, over TAXII
and over the synchronizer: with an administrator as the importing user 0 objects are
less restricted on the receiver; with a user that has every other capability but not
this one, the three objects are stored with one of their two markings.

**The setting `sstix:unresolved_marking`** (environment `SSTIX__UNRESOLVED_MARKING`) is
for a receiver that cannot give its importing user that right. It is not set by default,
and then nothing changes. With the value `refuse` and the SSTIX flag on, an input that
names a marking definition which cannot be resolved is refused on every attempt, with the
platform's missing-reference error that names the marking definitions
(`assertSstixMarkingsResolved` in `sstix-guard.ts`, one call in `inputResolveRefs`). A
worker gives up after its retries and writes the error into the importing work; the
synchronizer has no work, so there the refusal is in the logs only. Measured on the same
data: 0 objects less restricted, and the three objects are not stored.

**With the setting not set, the loss is written to the log.** When an object or
relationship is stored without a marking definition its input named, the platform writes
one warning, `[SSTIX] An object is stored without a marking definition it named`, with
the ID and type of the object and the marking definitions it lost
(`warnSstixMarkingsNotStored` in `sstix-guard.ts`). The look-up of the references
remembers what it could not resolve, by the STIX ID of the input, and the warning is
written when the object is stored, because the look-up cannot tell whether its attempt
will be the one that stores the object. Limits: a write without a STIX ID gives no
warning (an API call that is not an import); an incoming version of an object that is
already stored gives none either, because an upsert sends no create event; what is
remembered is held in the memory of one platform process, at most 5,000 inputs for a
quarter of an hour.

**What `refuse` costs.**

- **The refused objects are absent** on the receiver (74 of 77 objects in the measured
  case).
- **Notes that list them point at nothing.** Refusing an object does not refuse what
  refers to it: a Note keeps the entries of `object_refs` that name the absent objects
  (5 Notes in the measured case), and so does any other reference by ID. A relationship
  with a refused end is refused in turn by the platform's own rule.
- **The receiver's export is invalid until the data is ingested again**, by a user who
  may create the marking definitions or after the marking definitions are stored (23
  validator errors in the measured case, all references to the three absent objects).
- **`refuse` acts on every object type and every caller.** It is not limited to objects
  with SSTIX content or to imports: an API call that names an unknown marking is refused
  too, where the stock platform stores the object without the marking. One integration
  test of the platform relies on that stock behaviour and fails in its set-up with
  `refuse` (`taxii-filtering-test.js` creates a City with a marking that does not exist).
- By reading, not measured: a default marking of an entity setting that cannot be
  resolved is refused as well. The stock rule leaves default values out of its own
  refusal; this setting does not.

## Receiving from another platform

What a platform that follows another one (B follows A) takes over, keeps and refuses.
Measured on 15 December 2026 on two instances of this fork with the bundle `rrc-storm`;
what was only read in the code is marked.

### Sharing is shown in one direction

Stage 1b shows sharing one way: A sends and B receives, over a synchronizer or over a
TAXII collection with an ingestion. **Two platforms must not follow each other.** The
platform keeps no record of where an object or an event started, so each of the two
applies what comes back from the other as if it were new. Sharing in both directions is
designed in a later stage and is not built.

Measured on 15 and 16 December 2026 on two instances of this fork that followed each
other, with the bundle `rrc-storm`, one run of each case:

- **The counter of an Observed-Data grows without end.** After one-way sharing
  `number_seen` of the bundle's one Observed-Data is 1 on A and on B. With two
  synchronizers it reached 1,134,903,170 on A and 1,836,311,903 on B after 22 updates
  each way in 8 seconds, until the search index refused the next value. Over TAXII it
  reached the same values, one update per polling round.
- **Notes imported before the objects they list stay incomplete.** One way, A keeps 147
  of 147 list entries and completes 105 links. With the two following each other, both
  end with 42 of 147 entries, 4 Notes have an empty list, and the export fails the
  validator with 8 errors. Example: a Note sent with 4 entries of which B could resolve
  1. A's own event came back from B with that 1 entry and replaced A's 4.
- **An entry that a newer version of a Note drops comes back** on both sides, as a link
  added on the platform, over two synchronizers. Over TAXII it stays removed.
- **One single-value field edited on both sides** ends with one of the two texts on
  both, and the other text is kept nowhere.
- A label or a link added on B does reach A, and nothing bounces.

The stock origin filter of a live stream (`origin_filters`, one user per peer) is not an
answer. Measured on 16 December 2026: it ends the failures above over a synchronizer,
but recovery from history is off on such a stream. A peer that connected after the
import received 0 of 70 objects, and a label added while the other side's synchronizer
was stopped never arrived. A reader with the usual rights receives nothing at all from
such a stream.

### A reader that may not see every object

Not built in stage 1b. A Note or an observation whose content names an object the
reading user may not see is shared as the stock platform shares it. The decided rule,
to withhold such a Note or observation whole, is built in a later stage.

Measured on 7 December 2026 with `rrc-storm` and a reader who lacks the marking of one
Infrastructure: B stored 24 Notes with a list one entry shorter, under the same IDs as
A's full Notes; 35 objects differed between A and B; B's export failed the validator
with 60 errors; and the producer's ID of the hidden Infrastructure was readable at 27
places in what the reader was sent.

Until that stage, give the sharing user every marking the shared data carries.
`sstix:unresolved_marking` stays unset by default (see A marking definition the receiver
cannot resolve).

### The two modes of a synchronizer

A synchronizer on B has the platform's own option `synchronized`. The module adds no
rule of its own here; it documents what each mode does to SSTIX data.

| | Default (`synchronized` off) | `synchronized` on |
| --- | --- | --- |
| What B is | B takes what A adds and keeps its own additions | B is a copy of A for every object A shares |
| A label, a link, a description added on A | arrive | arrive |
| A link added on A and removed again on A | **stays on B** | removed on B |
| A newer version of a Note, its list unchanged, longer or shorter | arrives; B equals A | arrives; B equals A |
| A Note or a resource deleted on A, a merge on A | arrive | arrive |
| A label or a link that an analyst added **on B** to a shared Note | kept | **removed** when the next update of that Note from A is applied |
| A description that an analyst set on B | replaced by the next description that arrives from A | the same |

- **Choosing.** Use the default when analysts on B add to shared objects. Use
  `synchronized` when B is to mirror A; the user of the synchronizer then needs the
  platform's right to bypass, as for any synchronized synchronizer.
- **Known limit of the default.** A link that was added on A and removed there again
  stays on B. The module builds no removal for it: B does not record which of its links
  came from A, so a removal could not tell them from links added on B.
- **By reading, not measured.** With `synchronized` the platform replaces lists of links
  and attributes by the incoming ones where it otherwise only adds (`upsert-utils.js`),
  and the update is not marked as an import, so the edit guard judges it. The guard does
  not judge the links of an update that carries the producer's list, and it refused
  nothing in the runs. A TAXII ingestion has no such option and behaves as the default.
- **Not measured with `synchronized`.** A second read, a restart, a B connected after
  the import, a reader with restricted rights.

### A newer version of a Note that drops an entry

When a newer version of a Note is applied and the list of its producer no longer names
an entry, the link to the object of that entry is removed (`sstix-links.ts`).

- **When.** After the Note is stored with the new list, in the same write, on every path
  an import takes: a connector, a synchronizer in either mode, a TAXII ingestion. So it
  holds on the platform that imports the version and on every platform that follows it.
- **How.** By the platform's own function for deleting a link, as the system user. The
  edit guard judges this deletion like any other and lets it pass, because the stored
  list no longer names the object.
- **What stays.** A link to an object the new list still names under any of its IDs, and
  every link that was added on the platform: its object is in neither list. The same
  version arriving again, an older version and a refused version change no list, so
  nothing is removed.
- **Afterwards** the dropped entry is in neither `object_refs` nor
  `platform_object_refs` of an export. Before this rule it stayed linked and an export
  showed it in `platform_object_refs`: a link that nobody had added on the platform.
- **Events.** The removal sends its own update event of the Note, after the event of the
  new version. The event of the new version still shows the entry in
  `platform_object_refs`; a platform that follows applies the same rule to itself when it
  stores the new list, so it ends without the link whichever event it reads.
- **Limits.** A removal that fails leaves the link in place and is logged as `[SSTIX] The
  link of an entry that a newer version of a Note no longer lists could not be removed`;
  the import itself does not fail. Nothing is removed inside a draft. Not covered: a Note
  whose list was shortened before this rule existed (its link stays, as a link added on
  the platform).

### Where a refusal is read

Everything the rules of this module refuse, or accept without applying a part, is one
warning in the platform's log:

    [SSTIX-REFUSAL] <ID of the object>: <reason>

The reason starts with the name of the rule (`SSTIX_VERSION_NOT_APPLIED`,
`SSTIX_FIELD_CONFLICT`, `SSTIX_PLAIN_UPDATE_NOT_APPLIED`, `SSTIX_UNRESOLVED_BINDING`,
the conflicts of IDs, `SSTIX_EDIT_NOT_ALLOWED`, `SSTIX_MERGE_NOT_ALLOWED`,
`SSTIX_ALARM_EPISODE_END_NOT_ALLOWED`) or says that a marking definition cannot be
resolved (the setting `refuse`). The ID is the one of the incoming object for something
that arrives, and the one of the stored object for an edit, a deletion or a merge made
on the platform. The line carries `object_id`, and `work_id` or `code` where there is one.

| Path | Where to read |
| --- | --- |
| A synchronizer | The platform's log of the receiver, by the prefix `[SSTIX-REFUSAL]`. A synchronizer has no work, so this is the only place |
| A connector, a TAXII ingestion | The messages and errors of the importing work, and the same line in the log |
| An edit on the platform | The error the caller gets, and the same line in the log |

- A refusal that fails the write is also in the log as the platform's own line for a
  failed call, with the same text. A worker tries a failed import several times, and each
  try writes its line.
- **Not covered.** An input that is not valid SSTIX (a payload that fails its schema, an
  attribute on a type that does not take it) is an error of the platform's ordinary kind
  and has no prefix. Between two platforms of the same version it does not occur, because
  the sender's export is valid.

### An edit on the receiver and the next change from the sender

Measured on 15 December 2026 on two instances, the synchronizer in its default mode.

- **A label or a link added on B survives.** After an analyst on B added a label and a
  link to a shared Note, later labels from A arrive and B's own label and link stay.
- **The first change after an edit on the receiver arrives.** The platform drops an
  incoming update of a field when the receiver's own last change of that field is later
  than the time of the event (`isOutdatedUpdate` in `upsert-utils.js`). An update event
  of an object with SSTIX content carries the stored time (see "Events" in Export), so
  A's change is not older than B's edit. With `sstix:live_event_form` set to `attached`
  on A the event of a label or link change carries the time before the change: the first
  label from A after B's edit is then dropped on B (`Discarding outdated attribute update
  mutation` in B's log) and arrives with the change after it. By reading, the same holds
  for an object without SSTIX content, whose events are the stock ones.
- **Known limit: a field with one value.** For a field that holds one value, such as a
  description, A's value replaces B's own at A's next event of that object, also when
  A did not change that field: every event carries the whole object, and the platform
  takes the value of the newer event. B's own text is not kept anywhere.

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
