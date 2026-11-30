import { SSTIX_FEATURE_FLAG } from '../../config/conf';
import type { AttributeDefinition } from '../../schema/attribute-definition';
import { schemaAttributesDefinition } from '../../schema/schema-attributes';
import { ENTITY_TYPE_CONTAINER_NOTE } from '../../schema/stixDomainObject';
import { SSTIX_E02_ENTITY_TYPES } from './sstix-carrier';
import {
  SSTIX_CREATED_BY_REF_ATTRIBUTE,
  SSTIX_E01_ATTRIBUTE,
  SSTIX_E02_ATTRIBUTE,
  SSTIX_ID_ATTRIBUTE,
  SSTIX_OBJECT_REFS_ATTRIBUTE,
  SSTIX_PRODUCER_MODIFIED_ATTRIBUTE,
} from './sstix-names';

// Storage attributes of SSTIX carriers. They are added to entity types that other files
// define, so this file must be imported after those definitions and before any use of
// the schema. Every attribute carries the feature flag: without it the field would
// reach the index mapping even when SSTIX is switched off.
//
// The x_sstix_* names are internal storage names. They are never exported.
// None of them can be edited through an update; the write path alone sets them.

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
    isFilterable: false,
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
    isFilterable: false,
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
    isFilterable: false,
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
    isFilterable: false,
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
    isFilterable: false,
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
    isFilterable: false,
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
    isFilterable: false,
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
    isFilterable: false,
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
