import { beforeEach, describe, expect, it, vi } from 'vitest';
import '../../../../src/modules/index';
import { engineMappingGenerator } from '../../../../src/database/engine-mapping-generator';
import { checkStixCoreRelationshipMapping, isRelationBuiltin, stixCoreRelationshipsMapping } from '../../../../src/database/stix';
import { convertStoreToStix_2_1 } from '../../../../src/database/stix-2-1-converter';
import { inferIndexFromConceptType } from '../../../../src/database/utils';
import { addStixCoreRelationship } from '../../../../src/domain/stixCoreRelationship';
import { ABSTRACT_STIX_CORE_RELATIONSHIP, INPUT_CREATED_BY, INPUT_MARKINGS } from '../../../../src/schema/general';
import { generateStandardId } from '../../../../src/schema/identifier';
import { schemaAttributesDefinition } from '../../../../src/schema/schema-attributes';
import { schemaRelationsRefDefinition } from '../../../../src/schema/schema-relationsRef';
import { schemaTypesDefinition } from '../../../../src/schema/schema-types';
import { getParentTypes } from '../../../../src/schema/schemaUtils';
import { isStixCoreRelationship, RELATION_RELATED_TO, RELATION_TARGETS, RELATION_USES, STIX_CORE_RELATIONSHIPS } from '../../../../src/schema/stixCoreRelationship';
import {
  ENTITY_TYPE_ATTACK_PATTERN,
  ENTITY_TYPE_CONTAINER_NOTE,
  ENTITY_TYPE_INFRASTRUCTURE,
  ENTITY_TYPE_LOCATION_POSITION,
  ENTITY_TYPE_MALWARE,
} from '../../../../src/schema/stixDomainObject';
import { ENTITY_IPV4_ADDR } from '../../../../src/schema/stixCyberObservable';
import { prepareSstixCreateInput } from '../../../../src/modules/sstix/sstix-carrier';
import { ENTITY_TYPE_SSTIX_OBSERVATION, SSTIX_ALARM_EPISODE_END_NOT_ALLOWED } from '../../../../src/modules/sstix/sstix-names';
import {
  assertSstixRelationshipCreation,
  isAlarmOccurrence,
  RELATION_SSTIX_DEPENDS_ON,
  RELATION_SSTIX_DEPLOYED_ON,
  RELATION_SSTIX_REALIZES,
  RELATION_SSTIX_SAME_ALARM_EPISODE,
  SSTIX_EXTENDED_PAIRS,
  SSTIX_RELATIONSHIP_PAIRS,
  SSTIX_RELATIONSHIP_TYPES,
} from '../../../../src/modules/sstix/sstix-relationships';
import { ENTITY_TYPE_VULNERABILITY } from '../../../../src/modules/vulnerability/vulnerability-types';
import { STIX_EXT_OCTI } from '../../../../src/types/stix-2-1-extensions';
import type { AuthContext, AuthUser } from '../../../../src/types/user';
import { STIX_EXT_SSTIX_E01 } from '../../../../src/modules/sstix/sstix-constants';
import { assertSstixPayload } from '../../../../src/modules/sstix/sstix-validation';
import { Stix2Splitter } from '../../../../src/utils/stix2-splitter';
import { loadSstixFixture, loadSstixRelationshipCases, noteInputOf, SSTIX_FIXTURE_NAMES, type StixLikeObject } from './sstix-test-utils';

// The SSTIX relationship types and the pair added to "targets": what the platform knows
// of them once every module is loaded, and what the creation gate refuses with the flag off.

// The flag is read from the configuration when the platform starts. The tests switch it here.
const flag = vi.hoisted(() => ({ enabled: true }));
vi.mock('../../../../src/config/conf', async (importOriginal) => {
  const original = await importOriginal<any>();
  return {
    ...original,
    isFeatureEnabled: (feature: string) => (feature === original.SSTIX_FEATURE_FLAG ? flag.enabled : original.isFeatureEnabled(feature)),
  };
});

// The creation gate loads the two ends to learn their types. The tests supply them here.
const stored = vi.hoisted(() => ({ byId: {} as Record<string, any>, loads: 0 }));
vi.mock('../../../../src/database/middleware-loader', async (importOriginal) => {
  const original = await importOriginal<any>();
  return {
    ...original,
    internalLoadById: async (_context: unknown, _user: unknown, id: string) => {
      stored.loads += 1;
      return stored.byId[id];
    },
  };
});

const context = {} as AuthContext;
const user = {} as AuthUser;
const INFRASTRUCTURE_TYPES = [RELATION_SSTIX_REALIZES, RELATION_SSTIX_DEPLOYED_ON, RELATION_SSTIX_DEPENDS_ON];
const endOf = (entityType: string, name: string, n: number) => {
  const uuid = `00000000-0000-4000-8000-00000000000${n}`;
  const stixType = entityType === ENTITY_TYPE_SSTIX_OBSERVATION ? 'sstix-observation' : entityType.toLowerCase();
  return { internal_id: uuid, id: uuid, standard_id: `${stixType}--${uuid}`, entity_type: entityType, parent_types: getParentTypes(entityType), name };
};
const relationOf = (type: string, from: any, to: any, extra: Record<string, any> = {}): any => ({
  internal_id: '5a5f3e3c-ca0b-4e45-a62e-9a1ce924c63d',
  id: '5a5f3e3c-ca0b-4e45-a62e-9a1ce924c63d',
  standard_id: generateStandardId(type, { relationship_type: type, from, to, ...extra }),
  entity_type: type,
  relationship_type: type,
  parent_types: getParentTypes(type),
  base_type: 'RELATION',
  fromId: from.internal_id,
  fromType: from.entity_type,
  toId: to.internal_id,
  toType: to.entity_type,
  from,
  to,
  created_at: '2026-11-30T10:00:00.000Z',
  updated_at: '2026-11-30T10:00:00.000Z',
  created: '2026-11-17T00:00:00.000Z',
  modified: '2026-11-17T00:00:00.000Z',
  ...extra,
});

beforeEach(() => {
  flag.enabled = true;
  stored.byId = {};
  stored.loads = 0;
});

describe('SSTIX relationship types: in the platform schema', () => {
  it('should be core relationship types, each named once in the list the index mapping reads', () => {
    SSTIX_RELATIONSHIP_TYPES.forEach((type) => {
      expect(isStixCoreRelationship(type), type).toBe(true);
      expect(schemaTypesDefinition.get(ABSTRACT_STIX_CORE_RELATIONSHIP), type).toContain(type);
      expect(STIX_CORE_RELATIONSHIPS.filter((name) => name === type), type).toEqual([type]);
    });
  });

  it('should have the parent types, the index, the attributes and the references of a stock relationship type', () => {
    SSTIX_RELATIONSHIP_TYPES.forEach((type) => {
      expect(getParentTypes(type), type).toEqual(getParentTypes(RELATION_USES));
      expect(inferIndexFromConceptType(type), type).toEqual(inferIndexFromConceptType(RELATION_USES));
      expect(schemaAttributesDefinition.getAttributeNames(type).sort(), type).toEqual(schemaAttributesDefinition.getAttributeNames(RELATION_USES).sort());
      expect(schemaAttributesDefinition.getAttributeNames(type), type).toEqual(expect.arrayContaining(['start_time', 'stop_time', 'description', 'confidence']));
      const refs = schemaRelationsRefDefinition.getRelationsRef(type).map((ref) => ref.name).sort();
      expect(refs, type).toEqual(schemaRelationsRefDefinition.getRelationsRef(RELATION_USES).map((ref) => ref.name).sort());
      expect(refs, type).toEqual(expect.arrayContaining([INPUT_CREATED_BY, INPUT_MARKINGS]));
    });
  });

  it('should have no SSTIX attribute of their own', () => {
    SSTIX_RELATIONSHIP_TYPES.forEach((type) => {
      expect(schemaAttributesDefinition.getAttributeNames(type).filter((name) => name.includes('sstix')), type).toEqual([]);
    });
  });

  it('should add one field for each type to the index mapping, and nothing else of a relationship', () => {
    const mapping = engineMappingGenerator({} as any);
    const fields = Object.keys(mapping).filter((name) => name.startsWith('rel_') && name.includes('sstix'));
    expect(fields.sort()).toEqual(SSTIX_RELATIONSHIP_TYPES.map((type) => `rel_${type}`).sort());
    fields.forEach((field) => expect(mapping[field], field).toEqual(mapping[`rel_${RELATION_USES}`]));
  });

  it('should get the ID the platform computes for any relationship', () => {
    const from = endOf(ENTITY_TYPE_INFRASTRUCTURE, 'a', 1);
    const to = endOf(ENTITY_TYPE_INFRASTRUCTURE, 'b', 2);
    const ids = INFRASTRUCTURE_TYPES.map((type) => generateStandardId(type, { relationship_type: type, from, to }));
    ids.forEach((id) => expect(id).toMatch(/^relationship--[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/));
    expect(new Set(ids).size).toEqual(3);
    const again = generateStandardId(RELATION_SSTIX_REALIZES, { relationship_type: RELATION_SSTIX_REALIZES, from, to });
    expect(again).toEqual(ids[0]);
    const reversed = generateStandardId(RELATION_SSTIX_REALIZES, { relationship_type: RELATION_SSTIX_REALIZES, from: to, to: from });
    expect(reversed).not.toEqual(ids[0]);
    const timed = generateStandardId(RELATION_SSTIX_REALIZES, { relationship_type: RELATION_SSTIX_REALIZES, from, to, start_time: '2026-11-17T10:00:00.000Z' });
    expect(timed).not.toEqual(ids[0]);
  });
});

describe('SSTIX relationship types: the pairs of end types', () => {
  it('should allow the three resource relationships between two infrastructures only', () => {
    INFRASTRUCTURE_TYPES.forEach((type) => {
      expect(checkStixCoreRelationshipMapping(ENTITY_TYPE_INFRASTRUCTURE, ENTITY_TYPE_INFRASTRUCTURE, type), type).toBe(true);
      expect(checkStixCoreRelationshipMapping(ENTITY_TYPE_INFRASTRUCTURE, ENTITY_TYPE_LOCATION_POSITION, type), type).toBe(false);
      expect(checkStixCoreRelationshipMapping(ENTITY_TYPE_MALWARE, ENTITY_TYPE_INFRASTRUCTURE, type), type).toBe(false);
      expect(checkStixCoreRelationshipMapping(ENTITY_TYPE_INFRASTRUCTURE, ENTITY_TYPE_SSTIX_OBSERVATION, type), type).toBe(false);
      expect(checkStixCoreRelationshipMapping(ENTITY_TYPE_INFRASTRUCTURE, ENTITY_TYPE_CONTAINER_NOTE, type), type).toBe(false);
    });
  });

  it('should allow sstix-same-alarm-episode between observations and notes, in the four combinations', () => {
    const type = RELATION_SSTIX_SAME_ALARM_EPISODE;
    expect(checkStixCoreRelationshipMapping(ENTITY_TYPE_SSTIX_OBSERVATION, ENTITY_TYPE_SSTIX_OBSERVATION, type)).toBe(true);
    expect(checkStixCoreRelationshipMapping(ENTITY_TYPE_SSTIX_OBSERVATION, ENTITY_TYPE_CONTAINER_NOTE, type)).toBe(true);
    expect(checkStixCoreRelationshipMapping(ENTITY_TYPE_CONTAINER_NOTE, ENTITY_TYPE_SSTIX_OBSERVATION, type)).toBe(true);
    expect(checkStixCoreRelationshipMapping(ENTITY_TYPE_CONTAINER_NOTE, ENTITY_TYPE_CONTAINER_NOTE, type)).toBe(true);
    expect(SSTIX_RELATIONSHIP_PAIRS.filter((pair) => pair.name === type)).toHaveLength(4);
  });

  it('should not allow sstix-same-alarm-episode with any other type at an end', () => {
    const type = RELATION_SSTIX_SAME_ALARM_EPISODE;
    expect(checkStixCoreRelationshipMapping(ENTITY_TYPE_INFRASTRUCTURE, ENTITY_TYPE_INFRASTRUCTURE, type)).toBe(false);
    expect(checkStixCoreRelationshipMapping(ENTITY_TYPE_SSTIX_OBSERVATION, ENTITY_TYPE_INFRASTRUCTURE, type)).toBe(false);
    expect(checkStixCoreRelationshipMapping(ENTITY_IPV4_ADDR, ENTITY_TYPE_SSTIX_OBSERVATION, type)).toBe(false);
    expect(checkStixCoreRelationshipMapping(ENTITY_TYPE_SSTIX_OBSERVATION, ENTITY_IPV4_ADDR, type)).toBe(false);
    expect(checkStixCoreRelationshipMapping(ENTITY_IPV4_ADDR, ENTITY_IPV4_ADDR, type)).toBe(false);
    expect(checkStixCoreRelationshipMapping(ENTITY_TYPE_CONTAINER_NOTE, ENTITY_TYPE_INFRASTRUCTURE, type)).toBe(false);
  });

  it('should allow "targets" from an attack pattern to an infrastructure, and leave the stock pairs as they are', () => {
    expect(SSTIX_EXTENDED_PAIRS).toEqual([{ from: ENTITY_TYPE_ATTACK_PATTERN, to: ENTITY_TYPE_INFRASTRUCTURE, name: RELATION_TARGETS, type: 'extended' }]);
    expect(checkStixCoreRelationshipMapping(ENTITY_TYPE_ATTACK_PATTERN, ENTITY_TYPE_INFRASTRUCTURE, RELATION_TARGETS)).toBe(true);
    expect(checkStixCoreRelationshipMapping(ENTITY_TYPE_ATTACK_PATTERN, ENTITY_TYPE_VULNERABILITY, RELATION_TARGETS)).toBe(true);
    // No other relationship type is opened between the two types, and not the other direction
    expect(stixCoreRelationshipsMapping[`${ENTITY_TYPE_ATTACK_PATTERN}_${ENTITY_TYPE_INFRASTRUCTURE}`]).toEqual([{ name: RELATION_TARGETS, type: 'extended' }]);
    expect(checkStixCoreRelationshipMapping(ENTITY_TYPE_ATTACK_PATTERN, ENTITY_TYPE_INFRASTRUCTURE, RELATION_USES)).toBe(false);
    expect(checkStixCoreRelationshipMapping(ENTITY_TYPE_INFRASTRUCTURE, ENTITY_TYPE_ATTACK_PATTERN, RELATION_TARGETS)).toBe(false);
  });

  it('should keep the stock relationship types of two infrastructures', () => {
    const names = (stixCoreRelationshipsMapping[`${ENTITY_TYPE_INFRASTRUCTURE}_${ENTITY_TYPE_INFRASTRUCTURE}`] ?? []).map((definition) => definition.name);
    expect(names).toEqual(expect.arrayContaining(['consists-of', 'communicates-with', 'uses', ...INFRASTRUCTURE_TYPES]));
    expect(names.filter((name) => name.startsWith('sstix-')).sort()).toEqual([...INFRASTRUCTURE_TYPES].sort());
  });

  it('should allow every SSTIX relationship of the packaged bundles, and the packaged "targets" to an infrastructure', () => {
    const entityTypes: Record<string, string> = {
      infrastructure: ENTITY_TYPE_INFRASTRUCTURE,
      'attack-pattern': ENTITY_TYPE_ATTACK_PATTERN,
      'sstix-observation': ENTITY_TYPE_SSTIX_OBSERVATION,
      note: ENTITY_TYPE_CONTAINER_NOTE,
    };
    const seen: Record<string, number> = {};
    SSTIX_FIXTURE_NAMES.forEach((name) => {
      loadSstixFixture(name).filter((object) => object.type === 'relationship').forEach((relationship) => {
        const type = relationship.relationship_type as string;
        if (!type.startsWith('sstix-') && type !== RELATION_TARGETS) {
          return;
        }
        const from = entityTypes[relationship.source_ref.split('--')[0]];
        const to = entityTypes[relationship.target_ref.split('--')[0]];
        expect(checkStixCoreRelationshipMapping(from, to, type), `${name} ${relationship.id}`).toBe(true);
        seen[type] = (seen[type] ?? 0) + 1;
      });
    });
    expect(Object.keys(seen).sort()).toEqual([...SSTIX_RELATIONSHIP_TYPES, RELATION_TARGETS].sort());
  });
});

describe('SSTIX relationship types: the STIX form', () => {
  it('should export an SSTIX relationship with its type, its ends and its times, marked as not built into STIX', () => {
    const from = endOf(ENTITY_TYPE_INFRASTRUCTURE, 'instance', 1);
    const to = endOf(ENTITY_TYPE_INFRASTRUCTURE, 'host', 2);
    const instance = relationOf(RELATION_SSTIX_DEPLOYED_ON, from, to, { start_time: '2026-11-17T10:00:00.000Z', stop_time: '2026-11-17T11:00:00.000Z' });
    expect(isRelationBuiltin(instance)).toBe(false);
    const stix: any = convertStoreToStix_2_1(instance);
    expect(stix.type).toEqual('relationship');
    expect(stix.id).toEqual(instance.standard_id);
    expect(stix.relationship_type).toEqual(RELATION_SSTIX_DEPLOYED_ON);
    expect(stix.source_ref).toEqual(from.standard_id);
    expect(stix.target_ref).toEqual(to.standard_id);
    expect(stix.start_time).toEqual('2026-11-17T10:00:00.000Z');
    expect(stix.stop_time).toEqual('2026-11-17T11:00:00.000Z');
    expect(stix.extensions[STIX_EXT_OCTI].extension_type).toEqual('new-sro');
    expect(JSON.stringify(stix)).not.toContain('x_sstix');
  });

  it('should export sstix-same-alarm-episode between two observations and with a note at an end', () => {
    const observation = endOf(ENTITY_TYPE_SSTIX_OBSERVATION, 'alarm-event (raised)', 1);
    const other = endOf(ENTITY_TYPE_SSTIX_OBSERVATION, 'alarm-event (cleared)', 2);
    const note = endOf(ENTITY_TYPE_CONTAINER_NOTE, 'reported alarm', 3);
    [[observation, other], [observation, note], [note, observation]].forEach(([from, to]) => {
      const stix: any = convertStoreToStix_2_1(relationOf(RELATION_SSTIX_SAME_ALARM_EPISODE, from, to));
      expect(stix.relationship_type).toEqual(RELATION_SSTIX_SAME_ALARM_EPISODE);
      expect(stix.source_ref).toEqual(from.standard_id);
      expect(stix.target_ref).toEqual(to.standard_id);
      expect(stix.extensions[STIX_EXT_OCTI].extension_type).toEqual('new-sro');
    });
  });

  it('should mark "targets" to an infrastructure as an extension of STIX, and "targets" to a vulnerability as built in', () => {
    const attackPattern = endOf(ENTITY_TYPE_ATTACK_PATTERN, 'signalling storm', 1);
    const added: any = convertStoreToStix_2_1(relationOf(RELATION_TARGETS, attackPattern, endOf(ENTITY_TYPE_INFRASTRUCTURE, 'du', 2)));
    expect(added.relationship_type).toEqual(RELATION_TARGETS);
    expect(added.extensions[STIX_EXT_OCTI].extension_type).toEqual('new-sro');
    const stock: any = convertStoreToStix_2_1(relationOf(RELATION_TARGETS, attackPattern, endOf(ENTITY_TYPE_VULNERABILITY, 'cve', 3)));
    expect(stock.extensions[STIX_EXT_OCTI].extension_type).toEqual('property-extension');
  });
});

describe('SSTIX relationship types: creation and the flag', () => {
  const infrastructure = endOf(ENTITY_TYPE_INFRASTRUCTURE, 'du', 1);
  const attackPattern = endOf(ENTITY_TYPE_ATTACK_PATTERN, 'signalling storm', 2);
  const vulnerability = endOf(ENTITY_TYPE_VULNERABILITY, 'cve', 3);
  const gate = (relationship_type: string, fromId: string, toId: string) => assertSstixRelationshipCreation(context, user, { relationship_type, fromId, toId });
  const supply = (...ends: any[]) => ends.forEach((end) => {
    stored.byId[end.internal_id] = end;
  });

  // The ends of sstix-same-alarm-episode are checked with the flag on: see the tests of rule V25 below
  it('should refuse nothing and load nothing with the flag on, the alarm episode aside', async () => {
    supply(infrastructure, attackPattern);
    for (const type of [...INFRASTRUCTURE_TYPES, RELATION_TARGETS, RELATION_RELATED_TO]) {
      await expect(gate(type, attackPattern.internal_id, infrastructure.internal_id)).resolves.toBeUndefined();
    }
    expect(stored.loads).toEqual(0);
  });

  it('should refuse every SSTIX relationship type with the flag off, before anything is loaded', async () => {
    flag.enabled = false;
    for (const type of SSTIX_RELATIONSHIP_TYPES) {
      const error: any = await assertSstixRelationshipCreation(context, user, { relationship_type: type, fromId: 'a', toId: 'b' }).catch((e) => e);
      expect(error?.message, type).toEqual('Feature is disabled');
      expect(error?.extensions?.code, type).toEqual('UNSUPPORTED_ERROR');
      expect(error?.extensions?.data?.relationship_type, type).toEqual(type);
    }
    expect(stored.loads).toEqual(0);
  });

  it('should refuse "targets" from an attack pattern to an infrastructure with the flag off, with the stock message', async () => {
    flag.enabled = false;
    supply(infrastructure, attackPattern);
    const input = { relationship_type: RELATION_TARGETS, fromId: attackPattern.internal_id, toId: infrastructure.internal_id };
    const error: any = await assertSstixRelationshipCreation(context, user, input).catch((e) => e);
    expect(error?.message).toEqual('The relationship type targets is not allowed between Attack-Pattern and Infrastructure');
    expect(error?.extensions?.code).toEqual('FUNCTIONAL_ERROR');
  });

  it('should let every other "targets" and every other relationship type pass with the flag off', async () => {
    flag.enabled = false;
    supply(infrastructure, attackPattern, vulnerability);
    await expect(gate(RELATION_TARGETS, attackPattern.internal_id, vulnerability.internal_id)).resolves.toBeUndefined();
    await expect(gate(RELATION_TARGETS, infrastructure.internal_id, attackPattern.internal_id)).resolves.toBeUndefined();
    // An end that is not stored is left to the platform's own error
    await expect(gate(RELATION_TARGETS, attackPattern.internal_id, 'missing')).resolves.toBeUndefined();
    const loadsForTargets = stored.loads;
    expect(loadsForTargets).toEqual(6);
    await expect(gate(RELATION_USES, attackPattern.internal_id, infrastructure.internal_id)).resolves.toBeUndefined();
    await expect(gate(RELATION_RELATED_TO, attackPattern.internal_id, infrastructure.internal_id)).resolves.toBeUndefined();
    expect(stored.loads).toEqual(loadsForTargets);
  });

  it('should be called by the function that creates a core relationship, before anything is written', async () => {
    flag.enabled = false;
    const input = { relationship_type: RELATION_SSTIX_REALIZES, fromId: 'a', toId: 'b' };
    const error: any = await addStixCoreRelationship(context, user, input).catch((e: unknown) => e);
    expect(error?.message).toEqual('Feature is disabled');
  });
});

// Rule V25 of the model, checked when the relationship is created (a recorded exception
// to "validation stays with the validator"): each end is an alarm occurrence
describe('SSTIX relationship types: the ends of an alarm episode', () => {
  const observationOf = (n: number, body: Record<string, any>) => ({ ...endOf(ENTITY_TYPE_SSTIX_OBSERVATION, 'observation', n), x_sstix_e03: JSON.stringify(body) });
  const noteOf = (n: number, payload?: Record<string, any>) => ({ ...endOf(ENTITY_TYPE_CONTAINER_NOTE, 'note', n), x_sstix_e01: payload ? JSON.stringify(payload) : undefined });
  const alarm = observationOf(1, { occurrence: { event_kind: 'alarm-event' } });
  const secondAlarm = observationOf(2, { occurrence: { event_kind: 'alarm-event' } });
  const otherEvent = observationOf(3, { occurrence: { event_kind: 'handover-event' } });
  const metric = observationOf(4, { metric: { name: 'rrc.setup.attempts', value: 12 } });
  const reportedAlarm = noteOf(5, { assertion: { assertion_kind: 'reported-occurrence', body: { event_kind: 'alarm-event' } } });
  const reportedOther = noteOf(6, { assertion: { assertion_kind: 'reported-occurrence', body: { event_kind: 'handover-event' } } });
  const otherAssessment = noteOf(7, { assertion: { assertion_kind: 'relationship-evidence', body: { event_kind: 'alarm-event' } } });
  const sourceRecord = noteOf(8, { record: { record_key: {}, evidence_kind: 'direct-record' } });
  const plainNote = noteOf(9);
  const infrastructure = endOf(ENTITY_TYPE_INFRASTRUCTURE, 'du', 1);
  const gate = (from: any, to: any) => {
    [from, to].forEach((end) => {
      stored.byId[end.internal_id] = end;
    });
    return assertSstixRelationshipCreation(context, user, { relationship_type: RELATION_SSTIX_SAME_ALARM_EPISODE, fromId: from.internal_id, toId: to.internal_id });
  };
  const refusal = (from: any, to: any): Promise<any> => gate(from, to).then(() => undefined, (e) => e);

  it('should tell an alarm occurrence as the validator of the model does', () => {
    [alarm, reportedAlarm].forEach((end) => expect(isAlarmOccurrence(end), end.standard_id).toBe(true));
    [otherEvent, metric, reportedOther, otherAssessment, sourceRecord, plainNote, infrastructure, undefined, null]
      .forEach((end) => expect(isAlarmOccurrence(end), end?.standard_id).toBe(false));
  });

  it('should accept two observations of an alarm, and a note that reports one at either end', async () => {
    await expect(gate(alarm, secondAlarm)).resolves.toBeUndefined();
    await expect(gate(reportedAlarm, alarm)).resolves.toBeUndefined();
    await expect(gate(alarm, reportedAlarm)).resolves.toBeUndefined();
    await expect(gate(reportedAlarm, { ...reportedAlarm, internal_id: '00000000-0000-4000-8000-000000000015', id: '00000000-0000-4000-8000-000000000015' })).resolves.toBeUndefined();
  });

  it('should refuse an end that is not an alarm occurrence, with a named error that names the end', async () => {
    const error = await refusal(alarm, otherEvent);
    expect(error?.extensions?.code).toEqual(SSTIX_ALARM_EPISODE_END_NOT_ALLOWED);
    expect(error.extensions.code).toEqual('SSTIX_ALARM_EPISODE_END_NOT_ALLOWED');
    expect(error.extensions.data.http_status).toEqual(400);
    expect(error.extensions.data.ends).toEqual([otherEvent.standard_id]);
    expect(error.message).toContain('SSTIX_ALARM_EPISODE_END_NOT_ALLOWED');
    expect(error.message).toContain(otherEvent.standard_id);
    expect(error.message).not.toContain(alarm.standard_id);
    expect(error.message).toContain('The relationship was not created');
  });

  it('should refuse a metric, a note that reports another event, another assessment, a source record and a plain note', async () => {
    for (const end of [metric, reportedOther, otherAssessment, sourceRecord, plainNote]) {
      expect((await refusal(end, alarm))?.extensions?.code, end.standard_id).toEqual(SSTIX_ALARM_EPISODE_END_NOT_ALLOWED);
      expect((await refusal(alarm, end))?.extensions?.code, end.standard_id).toEqual(SSTIX_ALARM_EPISODE_END_NOT_ALLOWED);
    }
  });

  it('should name both ends when neither is an alarm occurrence', async () => {
    const error = await refusal(metric, plainNote);
    expect(error.extensions.data.ends).toEqual([metric.standard_id, plainNote.standard_id]);
  });

  it('should leave an end that cannot be loaded to the platform', async () => {
    stored.byId[alarm.internal_id] = alarm;
    const gone = assertSstixRelationshipCreation(context, user, { relationship_type: RELATION_SSTIX_SAME_ALARM_EPISODE, fromId: alarm.internal_id, toId: 'not-stored' });
    await expect(gone).resolves.toBeUndefined();
  });

  it('should leave an end of a type the relationship type does not join to the platform', async () => {
    // The platform refuses the pair of types with its own error; that error is not replaced
    await expect(gate(infrastructure, alarm)).resolves.toBeUndefined();
    await expect(gate(alarm, infrastructure)).resolves.toBeUndefined();
    await expect(gate(infrastructure, plainNote)).resolves.toBeUndefined();
  });

  it('should not check the ends with the flag off: the type itself is refused', async () => {
    flag.enabled = false;
    const error = await refusal(metric, plainNote);
    expect(error?.message).toEqual('Feature is disabled');
    expect(stored.loads).toEqual(0);
  });

  it('should accept every packaged relationship of this type and the test-only one with a note at an end', () => {
    const storedOf = (object: StixLikeObject): Record<string, any> => {
      if (object.type === 'sstix-observation') {
        return { ...prepareSstixCreateInput(ENTITY_TYPE_SSTIX_OBSERVATION, { x_sstix_e03: structuredClone(object) }), entity_type: ENTITY_TYPE_SSTIX_OBSERVATION };
      }
      return { ...prepareSstixCreateInput(ENTITY_TYPE_CONTAINER_NOTE, noteInputOf(object)), entity_type: ENTITY_TYPE_CONTAINER_NOTE };
    };
    const relationshipCases = loadSstixRelationshipCases();
    const bundles = [
      ...SSTIX_FIXTURE_NAMES.map((name) => loadSstixFixture(name)),
      [...loadSstixFixture(relationshipCases.supporting_bundle), ...relationshipCases.cases['note-end'].objects],
    ];
    const checked = new Set<string>();
    bundles.forEach((objects) => {
      const byId = new Map(objects.map((object) => [object.id, object]));
      objects.filter((object) => object.type === 'relationship' && object.relationship_type === RELATION_SSTIX_SAME_ALARM_EPISODE).forEach((relationship) => {
        [relationship.source_ref, relationship.target_ref].forEach((id) => {
          expect(isAlarmOccurrence(storedOf(byId.get(id) as StixLikeObject)), `${relationship.id} ${id}`).toBe(true);
        });
        checked.add(relationship.id);
      });
    });
    // The packaged one, which rrc-storm and assertion-catalogue both carry, and the test-only case
    expect(checked.size).toEqual(2);
  });
});

describe('SSTIX relationship types: on the import path', () => {
  const relationshipCases = loadSstixRelationshipCases();
  // The platform splits a bundle that arrives through the API before it reaches the worker
  const split = (objects: StixLikeObject[]): StixLikeObject[] => {
    const bundle = { type: 'bundle', id: 'bundle--5f3e3cca-be90-4562-9a1c-e924c63dca87', objects: structuredClone(objects) };
    const { bundles } = new Stix2Splitter().splitBundleWithExpectations(JSON.stringify(bundle));
    return (bundles as string[]).map((raw) => JSON.parse(raw).objects[0]);
  };

  it('should name the four relationship types and the added pair the cases were built for', () => {
    expect([...relationshipCases.sstix_relationship_types].sort()).toEqual([...SSTIX_RELATIONSHIP_TYPES].sort());
    expect(relationshipCases.added_pair.relationship_type).toEqual(RELATION_TARGETS);
    expect(relationshipCases.extension_id_e01).toEqual(STIX_EXT_SSTIX_E01);
    const total = Object.values(relationshipCases.packaged).reduce((sum, list) => sum + list.length, 0);
    expect(total).toEqual(16);
  });

  it('should keep every relationship of the packaged bundles in the bundle splitter, with its ends', () => {
    SSTIX_FIXTURE_NAMES.forEach((name) => {
      const objects = loadSstixFixture(name);
      const out = new Map(split(objects).map((object) => [object.id, object]));
      const relationships = objects.filter((object) => object.type === 'relationship');
      expect(relationships.map((r) => r.id).sort(), name).toEqual(relationshipCases.packaged[name].map((r) => r.id).sort());
      relationships.forEach((relationship) => {
        const kept = out.get(relationship.id);
        expect(kept, `${name} ${relationship.id}`).toBeDefined();
        expect(kept?.source_ref, relationship.id).toEqual(relationship.source_ref);
        expect(kept?.target_ref, relationship.id).toEqual(relationship.target_ref);
        expect(kept?.relationship_type, relationship.id).toEqual(relationship.relationship_type);
      });
    });
  });

  it('should have a test-only note that reports an alarm occurrence and that the JSON Schema of E01 accepts', () => {
    const note = relationshipCases.cases['note-end'].objects.find((object) => object.type === 'note' && object.id === relationshipCases.cases['note-end'].note);
    const payload = note?.extensions[STIX_EXT_SSTIX_E01];
    expect(payload.assertion.assertion_kind).toEqual('reported-occurrence');
    expect(payload.assertion.body.event_kind).toEqual('alarm-event');
    expect(() => assertSstixPayload('E01', payload)).not.toThrow();
    relationshipCases.cases['note-end'].objects.concat(relationshipCases.cases.timed.objects)
      .filter((object) => object.type === 'note')
      .forEach((object) => expect(() => assertSstixPayload('E01', object.extensions[STIX_EXT_SSTIX_E01]), object.id).not.toThrow());
  });

  it('should send a relationship with a note at an end after that note, and the note that cites the relationship after it', () => {
    const { objects, relationship: relationshipId, note: noteId } = relationshipCases.cases['note-end'];
    const out = split([...loadSstixFixture(relationshipCases.supporting_bundle), ...objects]);
    const position = (id: string) => out.findIndex((object) => object.id === id);
    const relationship = out[position(relationshipId)];
    const evidence = objects.find((object) => object.type === 'note' && object.id !== noteId) as StixLikeObject;
    expect(relationship.source_ref).toEqual(noteId);
    expect(relationship.target_ref.startsWith('sstix-observation--')).toBe(true);
    expect(position(noteId as string)).toBeGreaterThanOrEqual(0);
    expect(position(noteId as string)).toBeLessThan(position(relationshipId));
    expect(position(relationship.target_ref)).toBeLessThan(position(relationshipId));
    expect(position(relationshipId)).toBeLessThan(position(evidence.id));
    expect(out[position(evidence.id)].object_refs).toEqual(evidence.object_refs);
  });

  it('should keep the start and the stop time of a relationship, and send its evidence note after it', () => {
    const { objects, relationship: relationshipId } = relationshipCases.cases.timed;
    const out = split([...loadSstixFixture(relationshipCases.supporting_bundle), ...objects]);
    const position = (id: string) => out.findIndex((object) => object.id === id);
    const received = objects.find((object) => object.id === relationshipId) as StixLikeObject;
    const sent = out[position(relationshipId)];
    expect(sent.start_time).toEqual(received.start_time);
    expect(sent.stop_time).toEqual(received.stop_time);
    expect(sent.source_ref).toEqual(received.source_ref);
    expect(sent.target_ref).toEqual(received.target_ref);
    const evidence = objects.find((object) => object.type === 'note') as StixLikeObject;
    expect(position(relationshipId)).toBeLessThan(position(evidence.id));
    expect(out[position(evidence.id)].object_refs).toContain(relationshipId);
  });
});
