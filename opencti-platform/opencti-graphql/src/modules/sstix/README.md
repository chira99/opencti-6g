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

Implemented so far: E02. E01, E03, the SSTIX relationship types, payload references and
whole-bundle export are not implemented yet.

## Files

| File | Content |
| --- | --- |
| `schemas/` | Byte-for-byte copies of the package's JSON Schemas, extension registry and Extension Definitions. `SOURCE.json` records the package revision and the SHA-256 of each copy. Do not edit them. |
| `sstix-constants.ts` | Definition IDs, carrier types, schema IDs and identity namespaces, read from the registry copy |
| `sstix-definitions.ts` | The Extension Definition objects and their producer Identity, as constants |
| `sstix-canonical.ts` | RFC 8785 canonical JSON |
| `sstix-validation.ts` | JSON Schema validation of E01, E02 and E03 payloads (draft 2020-12) |
| `sstix-e02.ts` | E02 rules as pure functions: resource IDs, derived attributes, merge of two descriptions |
| `sstix-carrier.ts` | Write path of E02 carriers: the three functions the platform's create and upsert code calls |
| `sstix-export.ts` | SSTIX entries for the `extensions` of an exported STIX object |
| `sstix.ts` | Storage attributes (`x_sstix_*`), registered on Infrastructure and four Identity types |
| `sstix.graphql`, `sstix-graphql.ts` | GraphQL input field and read-only fields, added with `extend` |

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
