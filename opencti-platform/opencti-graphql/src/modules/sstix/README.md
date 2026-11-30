# SSTIX module

Backend support for SSTIX 0.1.1 (three STIX 2.1 extensions for telecom CTI):

| Code | Extension | Carried by |
| --- | --- | --- |
| E01 | Evidence and assessments | `note` |
| E02 | Scoped resource identifiers | `infrastructure`, `identity` |
| E03 | Source-recorded observations | new SCO `sstix-observation` |

Everything is behind the feature flag `SSTIX` (`SSTIX_FEATURE_FLAG` in `src/config/conf.js`).
The flag is on by default in this fork. Switch it off with
`APP__DISABLED_DEV_FEATURES='["SSTIX"]'`.

Implemented so far: E02 and E01. E03, the SSTIX relationship types, payload references and
whole-bundle export are not implemented yet.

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
| `sstix-carrier.ts` | The three functions the platform's create and upsert code calls, and the write path of E02 carriers |
| `sstix-note.ts` | Write path of E01 notes: creation, check against a matching stored note, upsert |
| `sstix-received.ts` | Copy of a note's `created_by_ref` and `object_refs` as received, made by the bundle splitter |
| `sstix-work.ts` | Messages written into the importing work |
| `sstix-export.ts` | SSTIX entries for the `extensions` of an exported STIX object |
| `sstix.ts` | Storage attributes (`x_sstix_*`), registered on Infrastructure, four Identity types and Note |
| `sstix.graphql`, `sstix-graphql.ts` | GraphQL input fields and read-only fields, added with `extend` |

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

## Validation boundary

The module validates payloads against the JSON Schemas only. The semantic rules of the
SSTIX validator (`validator/validate.py` in the package, rules V01 to V27) are not
enforced by the platform, so the platform can accept a payload that the SSTIX
validator rejects. Run the package validator on exported bundles.

## Updating the copies

The copies and the test fixtures in `tests/data/sstix/` are written by
`opencti-integration/tools/sync_package_copies.py` in the SSTIX model workspace, which
checks every file against the package's own manifests first. Run it again after a
package revision; with `--check` it only reports whether the copies still match.
