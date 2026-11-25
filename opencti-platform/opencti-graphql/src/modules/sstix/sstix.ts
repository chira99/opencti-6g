import { SSTIX_FEATURE_FLAG } from '../../config/conf';
import type { AttributeDefinition } from '../../schema/attribute-definition';
import { schemaAttributesDefinition } from '../../schema/schema-attributes';
import { SSTIX_E02_ATTRIBUTE, SSTIX_E02_ENTITY_TYPES, SSTIX_ID_ATTRIBUTE, SSTIX_PRODUCER_MODIFIED_ATTRIBUTE } from './sstix-carrier';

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
