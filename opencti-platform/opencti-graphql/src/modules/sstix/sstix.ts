import { SSTIX_FEATURE_FLAG } from '../../config/conf';
import { registerStixRepresentativeConverter } from '../../database/stix-2-1-converter';
import { type AttributeDefinition, standardId } from '../../schema/attribute-definition';
import { ABSTRACT_INTERNAL_OBJECT, ABSTRACT_STIX_CYBER_OBSERVABLE } from '../../schema/general';
import { registerModelIdentifier } from '../../schema/identifier';
import { schemaAttributesDefinition } from '../../schema/schema-attributes';
import { schemaTypesDefinition } from '../../schema/schema-types';
import { ENTITY_TYPE_CONTAINER_NOTE } from '../../schema/stixDomainObject';
import {
  SSTIX_BINDING_FIRST_SEEN_ATTRIBUTE,
  SSTIX_BINDING_INCOMING_ID_ATTRIBUTE,
  SSTIX_BINDING_INCOMING_TYPE_ATTRIBUTE,
  SSTIX_BINDING_KEY_ATTRIBUTE,
  SSTIX_BINDING_LAST_SEEN_ATTRIBUTE,
  SSTIX_BINDING_MATCHES_ATTRIBUTE,
  SSTIX_BINDING_OUTCOME_ATTRIBUTE,
  SSTIX_BINDING_SEEN_COUNT_ATTRIBUTE,
} from './sstix-binding';
import { SSTIX_E02_ENTITY_TYPES } from './sstix-carrier';
import { observationBodyOf, observationDisplay } from './sstix-e03';
import {
  ENTITY_TYPE_SSTIX_OBSERVATION,
  ENTITY_TYPE_SSTIX_UNRESOLVED_BINDING,
  SSTIX_CREATED_BY_REF_ATTRIBUTE,
  SSTIX_DISPLAY_ATTRIBUTE,
  SSTIX_E01_ATTRIBUTE,
  SSTIX_E02_ATTRIBUTE,
  SSTIX_E03_ATTRIBUTE,
  SSTIX_ID_ATTRIBUTE,
  SSTIX_OBJECT_REFS_ATTRIBUTE,
  SSTIX_PRODUCER_MODIFIED_ATTRIBUTE,
} from './sstix-names';
import { registerSstixRelationships } from './sstix-relationships';

// Storage attributes of SSTIX carriers. They are added to entity types that other files
// define, so this file must be imported after those definitions and before any use of
// the schema. Every attribute carries the feature flag: without it the field would
// reach the index mapping even when SSTIX is switched off.
//
// The x_sstix_* names are internal storage names. They are never exported.
// None of them can be edited through an update; the write path alone sets them.
//
// Filters: the attributes derived from a payload are filterable, so the platform offers them
// (domain/filterKeysSchema.ts). The payloads are stored as text without an exact form, and
// the ID and the received references are not derived from a payload: these stay unoffered.

// Identity of a carrier: set when the object is created (or when a plain object first
// gains SSTIX content) and never changed afterwards.
const sstixId: AttributeDefinition = {
  name: SSTIX_ID_ATTRIBUTE,
  label: 'SSTIX ID',
  type: 'string',
  format: 'short',
  mandatoryType: 'no',
  editDefault: false,
  multiple: false,
  update: false,
  upsert: false,
  isFilterable: false,
  featureFlag: SSTIX_FEATURE_FLAG,
};

// The values below are computed by the SSTIX module on every upsert (merged payload and
// what is derived from it), so an upsert replaces them as a whole.
const sstixE02Attributes: AttributeDefinition[] = [
  sstixId,
  {
    name: SSTIX_E02_ATTRIBUTE,
    label: 'SSTIX E02 payload',
    type: 'string',
    format: 'json',
    mandatoryType: 'no',
    editDefault: false,
    multiple: false,
    update: false,
    upsert: true,
    upsert_force_replace: true,
    isFilterable: false,
    featureFlag: SSTIX_FEATURE_FLAG,
  },
  {
    name: 'x_sstix_asset_kind',
    label: 'SSTIX asset kind',
    type: 'string',
    format: 'short',
    mandatoryType: 'no',
    editDefault: false,
    multiple: false,
    update: false,
    upsert: true,
    upsert_force_replace: true,
    isFilterable: true,
    featureFlag: SSTIX_FEATURE_FLAG,
  },
  {
    name: 'x_sstix_identifier_values',
    label: 'SSTIX identifier values',
    type: 'string',
    format: 'short',
    mandatoryType: 'no',
    editDefault: false,
    multiple: true,
    update: false,
    upsert: true,
    upsert_force_replace: true,
    isFilterable: true,
    featureFlag: SSTIX_FEATURE_FLAG,
  },
  {
    name: 'x_sstix_identifier_kinds',
    label: 'SSTIX identifier kinds',
    type: 'string',
    format: 'short',
    mandatoryType: 'no',
    editDefault: false,
    multiple: true,
    update: false,
    upsert: true,
    upsert_force_replace: true,
    isFilterable: true,
    featureFlag: SSTIX_FEATURE_FLAG,
  },
  {
    name: SSTIX_PRODUCER_MODIFIED_ATTRIBUTE,
    label: 'SSTIX producer modified',
    type: 'date',
    mandatoryType: 'no',
    editDefault: false,
    multiple: false,
    update: false,
    upsert: true,
    upsert_force_replace: true,
    isFilterable: false,
    featureFlag: SSTIX_FEATURE_FLAG,
  },
];

Object.keys(SSTIX_E02_ENTITY_TYPES).forEach((entityType) => {
  schemaAttributesDefinition.registerAttributes(entityType, sstixE02Attributes);
});

// Storage of an E01 note. The payload, what is derived from it and the received
// object_refs are one version of the note: the SSTIX module replaces them together.
// The received created_by_ref is set once, like the ID.
const sstixProducerModified = sstixE02Attributes.find((attribute) => attribute.name === SSTIX_PRODUCER_MODIFIED_ATTRIBUTE) as AttributeDefinition;
const sstixE01Attributes: AttributeDefinition[] = [
  sstixId,
  {
    name: SSTIX_E01_ATTRIBUTE,
    label: 'SSTIX E01 payload',
    type: 'string',
    format: 'json',
    mandatoryType: 'no',
    editDefault: false,
    multiple: false,
    update: false,
    upsert: true,
    upsert_force_replace: true,
    isFilterable: false,
    featureFlag: SSTIX_FEATURE_FLAG,
  },
  {
    name: 'x_sstix_e01_kind',
    label: 'SSTIX E01 kind',
    type: 'string',
    format: 'short',
    mandatoryType: 'no',
    editDefault: false,
    multiple: false,
    update: false,
    upsert: true,
    upsert_force_replace: true,
    isFilterable: true,
    featureFlag: SSTIX_FEATURE_FLAG,
  },
  {
    name: 'x_sstix_assertion_kind',
    label: 'SSTIX assertion kind',
    type: 'string',
    format: 'short',
    mandatoryType: 'no',
    editDefault: false,
    multiple: false,
    update: false,
    upsert: true,
    upsert_force_replace: true,
    isFilterable: true,
    featureFlag: SSTIX_FEATURE_FLAG,
  },
  {
    name: 'x_sstix_evidence_kind',
    label: 'SSTIX evidence kind',
    type: 'string',
    format: 'short',
    mandatoryType: 'no',
    editDefault: false,
    multiple: false,
    update: false,
    upsert: true,
    upsert_force_replace: true,
    isFilterable: true,
    featureFlag: SSTIX_FEATURE_FLAG,
  },
  {
    name: 'x_sstix_source_namespace',
    label: 'SSTIX source namespace',
    type: 'string',
    format: 'short',
    mandatoryType: 'no',
    editDefault: false,
    multiple: false,
    update: false,
    upsert: true,
    upsert_force_replace: true,
    isFilterable: true,
    featureFlag: SSTIX_FEATURE_FLAG,
  },
  {
    name: 'x_sstix_record_locator',
    label: 'SSTIX record locator',
    type: 'string',
    format: 'short',
    mandatoryType: 'no',
    editDefault: false,
    multiple: false,
    update: false,
    upsert: true,
    upsert_force_replace: true,
    isFilterable: true,
    featureFlag: SSTIX_FEATURE_FLAG,
  },
  {
    name: SSTIX_CREATED_BY_REF_ATTRIBUTE,
    label: 'SSTIX received created_by_ref',
    type: 'string',
    format: 'short',
    mandatoryType: 'no',
    editDefault: false,
    multiple: false,
    update: false,
    upsert: false,
    isFilterable: false,
    featureFlag: SSTIX_FEATURE_FLAG,
  },
  {
    name: SSTIX_OBJECT_REFS_ATTRIBUTE,
    label: 'SSTIX received object_refs',
    type: 'string',
    format: 'short',
    mandatoryType: 'no',
    editDefault: false,
    multiple: true,
    update: false,
    upsert: true,
    upsert_force_replace: true,
    isFilterable: false,
    featureFlag: SSTIX_FEATURE_FLAG,
  },
  sstixProducerModified,
];

schemaAttributesDefinition.registerAttributes(ENTITY_TYPE_CONTAINER_NOTE, sstixE01Attributes);

// The sstix-observation type (E03), an observable.
//
// The type is registered whatever the SSTIX flag says: an instance that stored
// observations with the flag on must still know their type when it is started with the
// flag off, or reading them would fail. The flag gates the attributes below and the write
// path (sstix-carrier.ts), so with the flag off no observation can be stored and the
// index mapping has no SSTIX field.
schemaTypesDefinition.add(ABSTRACT_STIX_CYBER_OBSERVABLE, ENTITY_TYPE_SSTIX_OBSERVATION);

// The ID of an observation is computed by the write path and held in x_sstix_id; the
// platform's ID generation returns that value (generateStandardId).
registerModelIdentifier({
  definition: { [ENTITY_TYPE_SSTIX_OBSERVATION]: [{ src: SSTIX_ID_ATTRIBUTE }] },
  resolvers: {},
});

// An observation is stored once and never changed, so no attribute takes part in an upsert.
const observationAttribute = (name: string, label: string): AttributeDefinition => ({
  name,
  label,
  type: 'string',
  format: 'short',
  mandatoryType: 'no',
  editDefault: false,
  multiple: false,
  update: false,
  upsert: false,
  isFilterable: true,
  featureFlag: SSTIX_FEATURE_FLAG,
});
const observationDateAttribute = (name: string, label: string): AttributeDefinition => ({
  name,
  label,
  type: 'date',
  mandatoryType: 'no',
  editDefault: false,
  multiple: false,
  update: false,
  upsert: false,
  isFilterable: true,
  featureFlag: SSTIX_FEATURE_FLAG,
});
const sstixE03Attributes: AttributeDefinition[] = [
  sstixId,
  {
    name: SSTIX_E03_ATTRIBUTE,
    label: 'SSTIX observation',
    type: 'string',
    format: 'json',
    mandatoryType: 'no',
    editDefault: false,
    multiple: false,
    update: false,
    upsert: false,
    isFilterable: false,
    featureFlag: SSTIX_FEATURE_FLAG,
  },
  // Same names and labels as on a note: the same source key properties
  observationAttribute('x_sstix_source_namespace', 'SSTIX source namespace'),
  observationAttribute('x_sstix_record_locator', 'SSTIX record locator'),
  observationAttribute('x_sstix_source_revision', 'SSTIX source revision'),
  observationAttribute('x_sstix_locator_scheme', 'SSTIX locator scheme'),
  observationAttribute('x_sstix_projection_key', 'SSTIX projection key'),
  observationAttribute('x_sstix_interpretation_version', 'SSTIX interpretation version'),
  observationAttribute('x_sstix_payload_kind', 'SSTIX payload kind'),
  observationAttribute('x_sstix_code', 'SSTIX code'),
  {
    name: 'x_sstix_metric_value',
    label: 'SSTIX metric value',
    type: 'numeric',
    precision: 'float',
    mandatoryType: 'no',
    editDefault: false,
    multiple: false,
    update: false,
    upsert: false,
    isFilterable: true,
    featureFlag: SSTIX_FEATURE_FLAG,
  },
  observationDateAttribute('x_sstix_time_start', 'SSTIX time start'),
  observationDateAttribute('x_sstix_time_end', 'SSTIX time end'),
  observationAttribute(SSTIX_DISPLAY_ATTRIBUTE, 'SSTIX display value'),
];

schemaAttributesDefinition.registerAttributes(ENTITY_TYPE_SSTIX_OBSERVATION, sstixE03Attributes);

// What an exported observation is called in an event or a notification
registerStixRepresentativeConverter(ENTITY_TYPE_SSTIX_OBSERVATION, (stix: Record<string, any>) => {
  return observationDisplay(observationBodyOf(stix)) ?? stix.id ?? 'Unknown';
});

// The SSTIX relationship types and the pair added to "targets": see sstix-relationships.ts.
// Registered whatever the flag says, like the observation type.
registerSstixRelationships();

// The unresolved binding record (sstix-binding.ts), an internal object.
//
// The type is registered whatever the flag says, like the observation type. Its
// attributes carry the flag: with the flag off the index mapping has no field of it, and
// no record is written, because the write path stores one only with the flag on.
// Its ID is computed from its key (the incoming ID, the incoming type and the matched objects).
schemaTypesDefinition.add(ABSTRACT_INTERNAL_OBJECT, ENTITY_TYPE_SSTIX_UNRESOLVED_BINDING);

registerModelIdentifier({
  definition: { [ENTITY_TYPE_SSTIX_UNRESOLVED_BINDING]: [{ src: SSTIX_BINDING_KEY_ATTRIBUTE }] },
  resolvers: {},
});

const bindingTextAttribute = (name: string, label: string, format: 'short' | 'json' = 'short'): AttributeDefinition => ({
  name,
  label,
  type: 'string',
  format,
  mandatoryType: 'no',
  editDefault: false,
  multiple: false,
  upsert: false,
  isFilterable: false,
  featureFlag: SSTIX_FEATURE_FLAG,
});
const bindingDateAttribute = (name: string, label: string): AttributeDefinition => ({
  name,
  label,
  type: 'date',
  mandatoryType: 'no',
  editDefault: false,
  multiple: false,
  upsert: false,
  isFilterable: false,
  featureFlag: SSTIX_FEATURE_FLAG,
});
const sstixBindingAttributes: AttributeDefinition[] = [
  standardId,
  bindingTextAttribute(SSTIX_BINDING_KEY_ATTRIBUTE, 'SSTIX binding key'),
  bindingTextAttribute(SSTIX_BINDING_INCOMING_ID_ATTRIBUTE, 'SSTIX incoming ID'),
  bindingTextAttribute(SSTIX_BINDING_INCOMING_TYPE_ATTRIBUTE, 'SSTIX incoming type'),
  bindingTextAttribute(SSTIX_BINDING_MATCHES_ATTRIBUTE, 'SSTIX matched objects', 'json'),
  bindingTextAttribute(SSTIX_BINDING_OUTCOME_ATTRIBUTE, 'SSTIX binding outcome'),
  bindingDateAttribute(SSTIX_BINDING_FIRST_SEEN_ATTRIBUTE, 'SSTIX binding first seen'),
  bindingDateAttribute(SSTIX_BINDING_LAST_SEEN_ATTRIBUTE, 'SSTIX binding last seen'),
  {
    name: SSTIX_BINDING_SEEN_COUNT_ATTRIBUTE,
    label: 'SSTIX binding seen count',
    type: 'numeric',
    precision: 'long',
    mandatoryType: 'no',
    editDefault: false,
    multiple: false,
    upsert: false,
    isFilterable: false,
    featureFlag: SSTIX_FEATURE_FLAG,
  },
];

schemaAttributesDefinition.registerAttributes(ENTITY_TYPE_SSTIX_UNRESOLVED_BINDING, sstixBindingAttributes);

registerStixRepresentativeConverter(ENTITY_TYPE_SSTIX_UNRESOLVED_BINDING, (record: Record<string, any>) => {
  return record[SSTIX_BINDING_INCOMING_ID_ATTRIBUTE] ?? record.id ?? 'Unknown';
});
