// Names shared by the SSTIX write path: internal attributes, named errors and the
// prefixes of the messages written into an importing work.
//
// The x_sstix_* names are internal storage names. They are never exported.

// On every carrier
export const SSTIX_ID_ATTRIBUTE = 'x_sstix_id';
export const SSTIX_PRODUCER_MODIFIED_ATTRIBUTE = 'x_sstix_producer_modified';

// E02, on Infrastructure and Identity
export const SSTIX_E02_ATTRIBUTE = 'x_sstix_e02';
// Derived from the E02 payload
export const SSTIX_E02_DERIVED_ATTRIBUTES = [
  'x_sstix_asset_kind',
  'x_sstix_identifier_values',
  'x_sstix_identifier_kinds',
];

// E01, on Note
export const SSTIX_E01_ATTRIBUTE = 'x_sstix_e01';
// created_by_ref and object_refs of the note as the producer sent them
export const SSTIX_CREATED_BY_REF_ATTRIBUTE = 'x_sstix_created_by_ref';
export const SSTIX_OBJECT_REFS_ATTRIBUTE = 'x_sstix_object_refs';
// Derived from the E01 payload
export const SSTIX_E01_DERIVED_ATTRIBUTES = [
  'x_sstix_e01_kind',
  'x_sstix_assertion_kind',
  'x_sstix_evidence_kind',
  'x_sstix_source_namespace',
  'x_sstix_record_locator',
];

// E03, the sstix-observation type. The entity type exists whatever the SSTIX flag says.
export const ENTITY_TYPE_SSTIX_OBSERVATION = 'Sstix-Observation';
// The observation without type, id, spec_version, extensions and object_marking_refs
export const SSTIX_E03_ATTRIBUTE = 'x_sstix_e03';
// Derived from the observation
export const SSTIX_DISPLAY_ATTRIBUTE = 'x_sstix_display';
export const SSTIX_E03_DERIVED_ATTRIBUTES = [
  'x_sstix_source_namespace',
  'x_sstix_source_revision',
  'x_sstix_locator_scheme',
  'x_sstix_record_locator',
  'x_sstix_projection_key',
  'x_sstix_interpretation_version',
  'x_sstix_payload_kind',
  'x_sstix_code',
  'x_sstix_metric_value',
  'x_sstix_time_start',
  'x_sstix_time_end',
  SSTIX_DISPLAY_ATTRIBUTE,
];

// Reading. The attributes derived from a payload are offered as filters (sstix.ts), and those
// of them that hold text are fields of the platform's free-text search (BASE_SEARCH_ATTRIBUTES
// in database/engine.ts). A date or a number cannot be searched as text. The payloads, the
// ID and the received references are in neither list.
const SSTIX_DERIVED_ATTRIBUTES_NOT_TEXT = ['x_sstix_metric_value', 'x_sstix_time_start', 'x_sstix_time_end'];
export const SSTIX_DERIVED_ATTRIBUTES = [...new Set([
  ...SSTIX_E01_DERIVED_ATTRIBUTES,
  ...SSTIX_E02_DERIVED_ATTRIBUTES,
  ...SSTIX_E03_DERIVED_ATTRIBUTES,
])];
export const SSTIX_SEARCH_ATTRIBUTES = SSTIX_DERIVED_ATTRIBUTES.filter((name) => !SSTIX_DERIVED_ATTRIBUTES_NOT_TEXT.includes(name));
// The time an observation is placed at: an ordering of the list of observables (sstix.graphql)
export const SSTIX_TIME_START_ATTRIBUTE = 'x_sstix_time_start';

// Errors: the incoming object is rejected and nothing is stored or changed
export const SSTIX_RESOURCE_BINDING_CONFLICT = 'SSTIX_RESOURCE_BINDING_CONFLICT';
export const SSTIX_NOTE_ID_CONFLICT = 'SSTIX_NOTE_ID_CONFLICT';
export const SSTIX_RECORD_KEY_CONFLICT = 'SSTIX_RECORD_KEY_CONFLICT';
export const SSTIX_E01_KIND_CONFLICT = 'SSTIX_E01_KIND_CONFLICT';
export const SSTIX_OBSERVATION_ID_MISMATCH = 'SSTIX_OBSERVATION_ID_MISMATCH';
export const SSTIX_OBSERVATION_CONFLICT = 'SSTIX_OBSERVATION_CONFLICT';
// Errors of the platform's own operations on a stored SSTIX object: the operation is refused
export const SSTIX_EDIT_NOT_ALLOWED = 'SSTIX_EDIT_NOT_ALLOWED';
export const SSTIX_MERGE_NOT_ALLOWED = 'SSTIX_MERGE_NOT_ALLOWED';
export const SSTIX_ALARM_EPISODE_END_NOT_ALLOWED = 'SSTIX_ALARM_EPISODE_END_NOT_ALLOWED';

// Messages: the incoming object is accepted, and a part of it was not applied
export const SSTIX_FIELD_CONFLICT = 'SSTIX_FIELD_CONFLICT';
export const SSTIX_VERSION_NOT_APPLIED = 'SSTIX_VERSION_NOT_APPLIED';
export const SSTIX_PLAIN_UPDATE_NOT_APPLIED = 'SSTIX_PLAIN_UPDATE_NOT_APPLIED';
export const SSTIX_UNRESOLVED_BINDING = 'SSTIX_UNRESOLVED_BINDING';

// The record of an incoming object that matched several stored objects (sstix-binding.ts).
// An internal object: never exported, never on a stream.
export const ENTITY_TYPE_SSTIX_UNRESOLVED_BINDING = 'SstixUnresolvedBinding';

export const hasValue = (value: unknown): boolean => value !== undefined && value !== null && value !== '';

export const toTime = (value: unknown): number | undefined => {
  if (!hasValue(value)) {
    return undefined;
  }
  const time = new Date(value as string | Date).getTime();
  return Number.isNaN(time) ? undefined : time;
};
