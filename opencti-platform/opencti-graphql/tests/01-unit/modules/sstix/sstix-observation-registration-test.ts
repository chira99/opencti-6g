import { describe, expect, it } from 'vitest';
import { type GraphQLObjectType, type GraphQLUnionType, printSchema } from 'graphql';
import '../../../../src/modules/index';
import { isFeatureEnabled, SSTIX_FEATURE_FLAG } from '../../../../src/config/conf';
import { convertStoreToStix_2_1 } from '../../../../src/database/stix-2-1-converter';
import { extractStixRepresentative } from '../../../../src/database/stix-representative';
import { inferIndexFromConceptType } from '../../../../src/database/utils';
import createSchema from '../../../../src/graphql/schema';
import {
  ABSTRACT_BASIC_OBJECT,
  ABSTRACT_STIX_CORE_OBJECT,
  ABSTRACT_STIX_CYBER_OBSERVABLE,
  ABSTRACT_STIX_OBJECT,
  INPUT_CREATED_BY,
  INPUT_EXTERNAL_REFS,
  INPUT_GRANTED_REFS,
  INPUT_LABELS,
  INPUT_MARKINGS,
} from '../../../../src/schema/general';
import {
  allFieldsContributingToStandardId,
  generateStandardId,
  getInputIds,
  getInstanceIds,
  isFieldContributingToStandardId,
  isStandardIdSameWay,
  isStandardIdUpgraded,
} from '../../../../src/schema/identifier';
import { schemaAttributesDefinition } from '../../../../src/schema/schema-attributes';
import { schemaRelationsRefDefinition } from '../../../../src/schema/schema-relationsRef';
import { schemaTypesDefinition } from '../../../../src/schema/schema-types';
import { getParentTypes } from '../../../../src/schema/schemaUtils';
import { ENTITY_IMSI, isStixCyberObservable, isStixCyberObservableHashedObservable } from '../../../../src/schema/stixCyberObservable';
import { prepareSstixCreateInput } from '../../../../src/modules/sstix/sstix-carrier';
import { STIX_EXT_SSTIX_E03 } from '../../../../src/modules/sstix/sstix-constants';
import { ENTITY_TYPE_SSTIX_OBSERVATION, SSTIX_E03_ATTRIBUTE, SSTIX_E03_DERIVED_ATTRIBUTES, SSTIX_ID_ATTRIBUTE } from '../../../../src/modules/sstix/sstix-names';
import { STIX_EXT_OCTI, STIX_EXT_OCTI_SCO } from '../../../../src/types/stix-2-1-extensions';
import { buildUpdatePatchForUpsert, generateAttributesInputsForUpsert, generateInputsForUpsert } from '../../../../src/utils/upsert-utils';
import { ADMIN_USER, testContext } from '../../../utils/testQuery';
import { loadPackagedObservations, loadSstixE03Cases } from './sstix-test-utils';

// What the platform knows of the sstix-observation type once every module is loaded:
// the type itself, its attributes, its references, its identity, its place in the
// GraphQL schema and its STIX form. The SSTIX flag is on in the test configuration.

const TYPE = ENTITY_TYPE_SSTIX_OBSERVATION;
const { cases } = loadSstixE03Cases();
const storedOf = (object: Record<string, any>, extra: Record<string, any> = {}): any => ({
  ...prepareSstixCreateInput(TYPE, { x_sstix_e03: structuredClone(object) }),
  entity_type: TYPE,
  parent_types: getParentTypes(TYPE),
  internal_id: '5a5f3e3c-ca0b-4e45-a62e-9a1ce924c63d',
  id: '5a5f3e3c-ca0b-4e45-a62e-9a1ce924c63d',
  created_at: '2026-11-30T10:00:00.000Z',
  updated_at: '2026-11-30T10:00:00.000Z',
  ...extra,
});

describe('SSTIX observation: the type in the platform schema', () => {
  it('should be an observable, stored with the observables', () => {
    expect(isFeatureEnabled(SSTIX_FEATURE_FLAG)).toBe(true);
    expect(isStixCyberObservable(TYPE)).toBe(true);
    expect(isStixCyberObservableHashedObservable(TYPE)).toBe(false);
    expect(schemaTypesDefinition.get(ABSTRACT_STIX_CYBER_OBSERVABLE)).toContain(TYPE);
    expect(inferIndexFromConceptType(TYPE)).toEqual(inferIndexFromConceptType(ENTITY_IMSI));
  });

  it('should have the parent types of any observable', () => {
    expect(getParentTypes(TYPE)).toEqual(getParentTypes(ENTITY_IMSI));
    expect(getParentTypes(TYPE)).toEqual([ABSTRACT_BASIC_OBJECT, ABSTRACT_STIX_OBJECT, ABSTRACT_STIX_CORE_OBJECT, ABSTRACT_STIX_CYBER_OBSERVABLE]);
  });

  it('should have the attributes of any observable and its own, none of them editable', () => {
    const names = schemaAttributesDefinition.getAttributeNames(TYPE);
    const own = [SSTIX_ID_ATTRIBUTE, SSTIX_E03_ATTRIBUTE, ...SSTIX_E03_DERIVED_ATTRIBUTES];
    const inherited = schemaAttributesDefinition.getAttributeNames(ENTITY_IMSI).filter((name) => name !== 'value');
    expect([...names].sort()).toEqual([...inherited, ...own].sort());
    ['internal_id', 'standard_id', 'entity_type', 'x_opencti_stix_ids', 'x_opencti_score', 'x_opencti_description', 'creator_id'].forEach((name) => {
      expect(names, name).toContain(name);
    });
    own.forEach((name) => {
      const attribute = schemaAttributesDefinition.getAttribute(TYPE, name);
      expect(attribute?.update, name).toBe(false);
      expect(attribute?.upsert, name).toBe(false);
      expect(attribute?.featureFlag, name).toEqual(SSTIX_FEATURE_FLAG);
    });
    expect(schemaAttributesDefinition.getAttribute(TYPE, 'x_sstix_metric_value')).toMatchObject({ type: 'numeric', precision: 'float' });
    expect(schemaAttributesDefinition.getAttribute(TYPE, 'x_sstix_time_start')?.type).toEqual('date');
    expect(schemaAttributesDefinition.getAttribute(TYPE, SSTIX_E03_ATTRIBUTE)).toMatchObject({ type: 'string', format: 'json' });
  });

  it('should have the references of any observable', () => {
    const names = schemaRelationsRefDefinition.getInputNames(TYPE);
    expect([...names].sort()).toEqual([...schemaRelationsRefDefinition.getInputNames(ABSTRACT_STIX_CYBER_OBSERVABLE)].sort());
    [INPUT_CREATED_BY, INPUT_MARKINGS, INPUT_LABELS, INPUT_EXTERNAL_REFS, INPUT_GRANTED_REFS].forEach((name) => {
      expect(names, name).toContain(name);
    });
    expect(schemaRelationsRefDefinition.getRelationsRef(TYPE).length).toEqual(names.length);
  });
});

describe('SSTIX observation: identity in the platform', () => {
  const stored = storedOf(cases.new.object);

  it('should have the computed ID as its standard ID, wherever the platform asks for it', () => {
    expect(generateStandardId(TYPE, stored)).toEqual(cases.new.computed_id);
    expect(generateStandardId(TYPE, { [SSTIX_ID_ATTRIBUTE]: cases.new.computed_id })).toEqual(cases.new.computed_id);
    // The IDs a creation locks and looks for: the computed ID alone for an incoming observation
    // (the platform adds the entity type when it resolves the references of the input)
    const incoming = { ...prepareSstixCreateInput(TYPE, { x_sstix_e03: structuredClone(cases.new.object) }), entity_type: TYPE };
    expect(getInputIds(TYPE, incoming, false)).toEqual([cases.new.computed_id]);
    expect(getInstanceIds(stored)).toEqual([stored.internal_id, cases.new.computed_id]);
    expect(getInstanceIds(stored, true)).toEqual([cases.new.computed_id]);
  });

  it('should be identified by its SSTIX ID only', () => {
    expect(allFieldsContributingToStandardId(stored)).toEqual([SSTIX_ID_ATTRIBUTE]);
    expect(isFieldContributingToStandardId(stored, [SSTIX_ID_ATTRIBUTE])).toBe(true);
    expect(isFieldContributingToStandardId(stored, ['x_opencti_score', 'x_opencti_description', SSTIX_E03_ATTRIBUTE])).toBe(false);
    expect(isStandardIdSameWay(stored, { ...stored, x_opencti_score: 50 })).toBe(true);
    expect(isStandardIdUpgraded(stored, { ...stored, x_opencti_score: 50 })).toBe(false);
  });
});

describe('SSTIX observation: the type in the GraphQL schema', () => {
  const schema = createSchema();

  it('should be an object type with the fields of any observable and its own', () => {
    const type = schema.getType('SstixObservation') as GraphQLObjectType;
    const stock = schema.getType('IMSI') as GraphQLObjectType;
    expect(type?.constructor.name).toEqual('GraphQLObjectType');
    expect(type.getInterfaces().map((i) => i.name).sort()).toEqual(stock.getInterfaces().map((i) => i.name).sort());
    const fields = Object.keys(type.getFields());
    const own = [SSTIX_ID_ATTRIBUTE, SSTIX_E03_ATTRIBUTE, ...SSTIX_E03_DERIVED_ATTRIBUTES];
    expect([...fields].sort()).toEqual([...Object.keys(stock.getFields()).filter((name) => name !== 'value'), ...own].sort());
    // The fields of the interface are resolved by the interface's resolvers
    ['observable_value', 'toStix', 'objectMarking', 'representative', 'creators'].forEach((name) => {
      expect(typeof type.getFields()[name].resolve, name).toEqual('function');
    });
    expect(typeof type.getFields()[SSTIX_E03_ATTRIBUTE].resolve).toEqual('function');
  });

  it('should be a member of the three unions that hold every stored STIX object', () => {
    ['StixObjectOrStixRelationshipOrCreator', 'StixObjectOrStixRelationship', 'StixCoreObjectOrStixCoreRelationship'].forEach((name) => {
      const union = schema.getType(name) as GraphQLUnionType;
      const members = union.getTypes().map((t) => t.name);
      expect(members, name).toContain('SstixObservation');
      expect(members, name).toContain('IMSI');
    });
  });

  it('should be resolved from the stored entity type', () => {
    const observable = schema.getType('StixCyberObservable') as any;
    expect(observable.resolveType({ entity_type: TYPE })).toEqual('SstixObservation');
    expect(schema.getPossibleTypes(observable).map((t: GraphQLObjectType) => t.name)).toContain('SstixObservation');
  });

  it('should have the mutation of the module and leave the stock one as it is', () => {
    const mutation = schema.getMutationType()?.getFields() ?? {};
    expect(mutation.sstixObservationAdd.type.toString()).toEqual('SstixObservation');
    expect(mutation.sstixObservationAdd.args.map((arg) => `${arg.name}: ${arg.type}`)).toEqual(['input: SstixObservationAddInput!']);
    expect(typeof mutation.sstixObservationAdd.resolve).toEqual('function');
    expect(mutation.stixCyberObservableAdd.args.map((arg) => arg.name)).not.toContain('SstixObservation');
  });

  it('should print', () => {
    const printed = printSchema(schema);
    expect(printed).toContain('type SstixObservation implements BasicObject & StixObject & StixCoreObject & StixCyberObservable {');
    expect(printed).toContain('input SstixObservationAddInput {');
    expect(printed).toContain('sstixObservationAdd(input: SstixObservationAddInput!): SstixObservation');
  });
});

describe('SSTIX observation: STIX 2.1 form of a stored observation', () => {
  it('should be the received object, with the entries of the platform in its extensions', () => {
    loadPackagedObservations().forEach(({ object }) => {
      const exported: Record<string, any> = convertStoreToStix_2_1(storedOf(object));
      const { extensions, ...rest } = exported;
      const { extensions: _received, ...received } = object;
      expect(rest, object.id).toEqual(received);
      expect(extensions[STIX_EXT_SSTIX_E03], object.id).toEqual({ extension_type: 'new-sco' });
      expect(Object.keys(extensions).sort(), object.id).toEqual([STIX_EXT_OCTI, STIX_EXT_OCTI_SCO, STIX_EXT_SSTIX_E03].sort());
      expect(extensions[STIX_EXT_OCTI].type).toEqual(TYPE);
      expect(Object.keys(exported).filter((key) => key.startsWith('x_sstix'))).toEqual([]);
    });
  });

  it('should carry the markings and the labels the platform holds', () => {
    const stored = storedOf(cases.new.object, {
      [INPUT_MARKINGS]: [{ internal_id: 'm', standard_id: 'marking-definition--613f2e26-407d-48c7-9eca-b8e91df99dc9', entity_type: 'Marking-Definition' }],
      [INPUT_LABELS]: [{ internal_id: 'l', standard_id: 'label--1', value: 'reviewed', entity_type: 'Label' }],
    });
    const exported: Record<string, any> = convertStoreToStix_2_1(stored);
    expect(exported.object_marking_refs).toEqual(['marking-definition--613f2e26-407d-48c7-9eca-b8e91df99dc9']);
    expect(exported.extensions[STIX_EXT_OCTI_SCO].labels).toEqual(['reviewed']);
    expect('labels' in exported).toBe(false);
  });

  it('should have a name for events and notifications', () => {
    const stored = storedOf(cases.new.object);
    expect(extractStixRepresentative(convertStoreToStix_2_1(stored))).toEqual(stored.x_sstix_display);
  });
});

describe('SSTIX observation: the upsert of the platform, with the hooks it already calls', () => {
  const CONFIDENCE = { confidenceLevelToApply: 100, isConfidenceMatch: true, isConfidenceUpper: false };
  const MARKING = { internal_id: 'marking-internal', id: 'marking-internal', standard_id: 'marking-definition--613f2e26-407d-48c7-9eca-b8e91df99dc9', entity_type: 'Marking-Definition', definition_type: 'TLP', definition: 'TLP:CLEAR', x_opencti_order: 1 };
  const incomingOf = (name: string, extra: Record<string, any> = {}): Record<string, any> => ({
    ...prepareSstixCreateInput(TYPE, { x_sstix_e03: structuredClone(cases[name].object) }),
    entity_type: TYPE,
    ...extra,
  });
  const inputsFor = async (stored: Record<string, any>, incoming: Record<string, any>) => {
    const patch = buildUpdatePatchForUpsert(ADMIN_USER, stored, TYPE, incoming, CONFIDENCE);
    return generateInputsForUpsert(testContext, ADMIN_USER, stored, TYPE, patch, CONFIDENCE, false);
  };

  // The platform names the importing user as a creator on every upsert, of any object
  const CREATOR = { key: 'creator_id', value: [ADMIN_USER.id], operation: 'add' };

  it('should write nothing of the content when the same observation arrives again', async () => {
    const stored = storedOf(cases.new.object, { [INPUT_MARKINGS]: [] });
    expect(await inputsFor(stored, incomingOf('same-again'))).toEqual([CREATOR]);
  });

  it('should add a marking and write nothing of the content', async () => {
    const stored = storedOf(cases.new.object, { [INPUT_MARKINGS]: [] });
    const inputs = await inputsFor(stored, incomingOf('same-again', { [INPUT_MARKINGS]: [MARKING] }));
    expect(inputs.map((input: any) => input.key)).toEqual(['creator_id', INPUT_MARKINGS]);
    expect(inputs[1].value).toEqual([MARKING]);
  });

  it('should not write an SSTIX attribute even from a patch that did not go through the hook', () => {
    // The attributes are not part of an upsert, so the platform's own loop skips them
    const stored = storedOf(cases.new.object);
    const forged: Record<string, any> = { ...incomingOf('same-id-other-content'), x_sstix_code: 'forged', x_sstix_metric_value: 1 };
    expect(forged.x_sstix_e03).not.toEqual(stored.x_sstix_e03);
    const inputs = generateAttributesInputsForUpsert(testContext, ADMIN_USER, stored, TYPE, forged, CONFIDENCE);
    expect(inputs.filter((input: any) => input.key.startsWith('x_sstix'))).toEqual([]);
  });
});
