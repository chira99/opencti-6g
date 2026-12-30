import { describe, expect, it } from 'vitest';
import type { GraphQLEnumType } from 'graphql';
import '../../../../src/modules/index';
import { isFeatureEnabled, SSTIX_FEATURE_FLAG } from '../../../../src/config/conf';
import { elGenerateFullTextSearchShould } from '../../../../src/database/engine';
import createSchema from '../../../../src/graphql/schema';
import { schemaAttributesDefinition } from '../../../../src/schema/schema-attributes';
import { ENTITY_TYPE_CONTAINER_NOTE, ENTITY_TYPE_INFRASTRUCTURE } from '../../../../src/schema/stixDomainObject';
import {
  ENTITY_TYPE_SSTIX_OBSERVATION,
  SSTIX_CREATED_BY_REF_ATTRIBUTE,
  SSTIX_DERIVED_ATTRIBUTES,
  SSTIX_E01_ATTRIBUTE,
  SSTIX_E01_DERIVED_ATTRIBUTES,
  SSTIX_E02_ATTRIBUTE,
  SSTIX_E02_DERIVED_ATTRIBUTES,
  SSTIX_E03_ATTRIBUTE,
  SSTIX_E03_DERIVED_ATTRIBUTES,
  SSTIX_ID_ATTRIBUTE,
  SSTIX_OBJECT_REFS_ATTRIBUTE,
  SSTIX_PRODUCER_MODIFIED_ATTRIBUTE,
  SSTIX_SEARCH_ATTRIBUTES,
  SSTIX_TIME_START_ATTRIBUTE,
} from '../../../../src/modules/sstix/sstix-names';
import { buildElasticSortingForAttributeCriteria } from '../../../../src/utils/sorting';
import { ADMIN_USER, testContext } from '../../../utils/testQuery';

// How SSTIX content is read through the platform's own list queries: which attributes are
// offered as filters, which are fields of the free-text search, and the ordering of the
// list of observables by the time of an observation. The SSTIX flag is on in the test
// configuration. Nothing here changes what is stored or exported.

const NOT_TEXT = ['x_sstix_metric_value', 'x_sstix_time_start', 'x_sstix_time_end'];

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

describe('SSTIX read interface: free-text search', () => {
  it('should search the derived attributes that hold text, each of them stored as short text', () => {
    expect(SSTIX_SEARCH_ATTRIBUTES).toEqual(SSTIX_DERIVED_ATTRIBUTES.filter((name) => !NOT_TEXT.includes(name)));
    expect(SSTIX_SEARCH_ATTRIBUTES.length).toEqual(15);
    expect(new Set(SSTIX_SEARCH_ATTRIBUTES).size).toEqual(SSTIX_SEARCH_ATTRIBUTES.length);
    SSTIX_SEARCH_ATTRIBUTES.forEach((name) => {
      const attribute = schemaAttributesDefinition.getAttributeByName(name);
      expect(attribute?.type, name).toEqual('string');
      expect((attribute as { format?: string }).format, name).toEqual('short');
    });
  });

  it('should name them in the search clause, without a weight', () => {
    const clause = JSON.stringify(elGenerateFullTextSearchShould('rrc-request-count'));
    SSTIX_SEARCH_ATTRIBUTES.forEach((name) => {
      expect(clause, name).toContain(`"${name}"`);
    });
    expect(clause).toContain('"name^5"');
  });

  it('should name them in the clause of a quoted search as well', () => {
    const clause = JSON.stringify(elGenerateFullTextSearchShould('"rrc-request-count"'));
    SSTIX_SEARCH_ATTRIBUTES.forEach((name) => {
      expect(clause, name).toContain(`"${name}"`);
    });
  });

  it('should not search a payload, a date, a number, the ID or a received reference', () => {
    const clause = JSON.stringify(elGenerateFullTextSearchShould('rrc-request-count'));
    [SSTIX_E01_ATTRIBUTE, SSTIX_E02_ATTRIBUTE, SSTIX_E03_ATTRIBUTE, ...NOT_TEXT, SSTIX_ID_ATTRIBUTE, SSTIX_OBJECT_REFS_ATTRIBUTE,
      SSTIX_CREATED_BY_REF_ATTRIBUTE, SSTIX_PRODUCER_MODIFIED_ATTRIBUTE].forEach((name) => {
      expect(clause, name).not.toContain(`"${name}"`);
    });
  });
});

describe('SSTIX read interface: ordering by the time of an observation', () => {
  const schema = createSchema();

  it('should be an ordering of the list of observables, next to the stock ones', () => {
    const ordering = schema.getType('StixCyberObservablesOrdering') as GraphQLEnumType;
    const values = ordering.getValues().map((value) => value.name);
    expect(values).toContain(SSTIX_TIME_START_ATTRIBUTE);
    ['entity_type', 'created_at', 'updated_at', 'observable_value', '_score'].forEach((name) => {
      expect(values, name).toContain(name);
    });
    expect(values.filter((name) => name.startsWith('x_sstix'))).toEqual([SSTIX_TIME_START_ATTRIBUTE]);
  });

  it('should not be an ordering of another list', () => {
    const ordering = schema.getType('StixCoreObjectsOrdering') as GraphQLEnumType;
    expect(ordering.getValues().map((value) => value.name).filter((name) => name.startsWith('x_sstix'))).toEqual([]);
  });

  it('should sort on the date itself, an object without the date first in ascending order', async () => {
    expect(schemaAttributesDefinition.getAttribute(ENTITY_TYPE_SSTIX_OBSERVATION, SSTIX_TIME_START_ATTRIBUTE)?.type).toEqual('date');
    const ascending = await buildElasticSortingForAttributeCriteria(testContext, ADMIN_USER, SSTIX_TIME_START_ATTRIBUTE, 'asc');
    expect(ascending).toEqual({ [SSTIX_TIME_START_ATTRIBUTE]: { order: 'asc', missing: 0 } });
    const descending = await buildElasticSortingForAttributeCriteria(testContext, ADMIN_USER, SSTIX_TIME_START_ATTRIBUTE, 'desc');
    expect(descending).toEqual({ [SSTIX_TIME_START_ATTRIBUTE]: { order: 'desc', missing: 0 } });
  });
});
