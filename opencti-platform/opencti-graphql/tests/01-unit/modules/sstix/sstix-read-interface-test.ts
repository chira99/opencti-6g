import { describe, expect, it } from 'vitest';
import '../../../../src/modules/index';
import { isFeatureEnabled, SSTIX_FEATURE_FLAG } from '../../../../src/config/conf';
import { schemaAttributesDefinition } from '../../../../src/schema/schema-attributes';
import { ENTITY_TYPE_CONTAINER_NOTE, ENTITY_TYPE_INFRASTRUCTURE } from '../../../../src/schema/stixDomainObject';
import {
  ENTITY_TYPE_SSTIX_OBSERVATION,
  SSTIX_CREATED_BY_REF_ATTRIBUTE,
  SSTIX_E01_ATTRIBUTE,
  SSTIX_E01_DERIVED_ATTRIBUTES,
  SSTIX_E02_ATTRIBUTE,
  SSTIX_E02_DERIVED_ATTRIBUTES,
  SSTIX_E03_ATTRIBUTE,
  SSTIX_E03_DERIVED_ATTRIBUTES,
  SSTIX_ID_ATTRIBUTE,
  SSTIX_OBJECT_REFS_ATTRIBUTE,
  SSTIX_PRODUCER_MODIFIED_ATTRIBUTE,
} from '../../../../src/modules/sstix/sstix-names';

// How SSTIX content is read through the platform's own list queries: which attributes are
// offered as filters. The SSTIX flag is on in the test configuration. Nothing here changes
// what is stored or exported.

describe('SSTIX read interface: filters', () => {
  const carriers: [string, string[]][] = [
    [ENTITY_TYPE_CONTAINER_NOTE, SSTIX_E01_DERIVED_ATTRIBUTES],
    [ENTITY_TYPE_INFRASTRUCTURE, SSTIX_E02_DERIVED_ATTRIBUTES],
    [ENTITY_TYPE_SSTIX_OBSERVATION, SSTIX_E03_DERIVED_ATTRIBUTES],
  ];

  it('should offer every attribute derived from a payload as a filter', () => {
    expect(isFeatureEnabled(SSTIX_FEATURE_FLAG)).toBe(true);
    carriers.forEach(([entityType, names]) => {
      names.forEach((name) => {
        const attribute = schemaAttributesDefinition.getAttribute(entityType, name);
        expect(attribute, `${entityType} ${name}`).toBeDefined();
        expect(attribute?.isFilterable, `${entityType} ${name}`).toBe(true);
      });
    });
    expect(SSTIX_E01_DERIVED_ATTRIBUTES.length + SSTIX_E02_DERIVED_ATTRIBUTES.length + SSTIX_E03_DERIVED_ATTRIBUTES.length).toEqual(20);
  });

  it('should not offer the payloads, the ID and the received values', () => {
    const notOffered: [string, string[]][] = [
      [ENTITY_TYPE_CONTAINER_NOTE, [SSTIX_ID_ATTRIBUTE, SSTIX_E01_ATTRIBUTE, SSTIX_CREATED_BY_REF_ATTRIBUTE, SSTIX_OBJECT_REFS_ATTRIBUTE, SSTIX_PRODUCER_MODIFIED_ATTRIBUTE]],
      [ENTITY_TYPE_INFRASTRUCTURE, [SSTIX_ID_ATTRIBUTE, SSTIX_E02_ATTRIBUTE, SSTIX_PRODUCER_MODIFIED_ATTRIBUTE]],
      [ENTITY_TYPE_SSTIX_OBSERVATION, [SSTIX_ID_ATTRIBUTE, SSTIX_E03_ATTRIBUTE]],
    ];
    notOffered.forEach(([entityType, names]) => {
      names.forEach((name) => {
        const attribute = schemaAttributesDefinition.getAttribute(entityType, name);
        expect(attribute, `${entityType} ${name}`).toBeDefined();
        expect(attribute?.isFilterable, `${entityType} ${name}`).toBe(false);
      });
    });
  });

  it('should keep one definition for a name that two types share', () => {
    ['x_sstix_source_namespace', 'x_sstix_record_locator'].forEach((name) => {
      const onNote = schemaAttributesDefinition.getAttribute(ENTITY_TYPE_CONTAINER_NOTE, name);
      const onObservation = schemaAttributesDefinition.getAttribute(ENTITY_TYPE_SSTIX_OBSERVATION, name);
      expect(onNote?.isFilterable, name).toEqual(onObservation?.isFilterable);
      expect(onNote?.type, name).toEqual(onObservation?.type);
      expect(onNote?.label, name).toEqual(onObservation?.label);
    });
  });
});
