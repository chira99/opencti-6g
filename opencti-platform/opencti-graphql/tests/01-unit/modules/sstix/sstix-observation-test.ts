import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ENTITY_TYPE_INFRASTRUCTURE } from '../../../../src/schema/stixDomainObject';
import {
  hasSstixContent,
  prepareSstixCreateInput,
  prepareSstixUpsertPatch,
  resolveSstixMatches,
  SSTIX_OBSERVATION_CONFLICT,
  SSTIX_OBSERVATION_ID_MISMATCH,
} from '../../../../src/modules/sstix/sstix-carrier';
import { canonicalJson } from '../../../../src/modules/sstix/sstix-canonical';
import { STIX_EXT_SSTIX_E03 } from '../../../../src/modules/sstix/sstix-constants';
import { deriveE03Attributes, observationBodyOf } from '../../../../src/modules/sstix/sstix-e03';
import { sstixObservationToStix } from '../../../../src/modules/sstix/sstix-export';
import { ENTITY_TYPE_SSTIX_OBSERVATION, SSTIX_E03_DERIVED_ATTRIBUTES } from '../../../../src/modules/sstix/sstix-names';
import { observableValue } from '../../../../src/utils/format';
import type { AuthContext, AuthUser } from '../../../../src/types/user';
import { loadPackagedObservations, loadSstixE03Cases } from './sstix-test-utils';
import { sstixBindingStore } from '../../../../src/modules/sstix/sstix-binding';
import { sstixVersionLookup } from '../../../../src/modules/sstix/sstix-same-version';

// The flag is read from the configuration when the platform starts. The tests switch it here.
const flag = vi.hoisted(() => ({ enabled: true }));
vi.mock('../../../../src/config/conf', async (importOriginal) => {
  const original = await importOriginal<any>();
  return {
    ...original,
    isFeatureEnabled: (feature: string) => (feature === original.SSTIX_FEATURE_FLAG ? flag.enabled : original.isFeatureEnabled(feature)),
  };
});

const TYPE = ENTITY_TYPE_SSTIX_OBSERVATION;
const context = {} as AuthContext;
const user = {} as AuthUser;
const packaged = loadPackagedObservations();
const { cases } = loadSstixE03Cases();
const objectOf = (name: string): Record<string, any> => structuredClone(cases[name].object);
// The creation input as the module's mutation builds it
const inputOf = (object: Record<string, any>, extra: Record<string, any> = {}) => ({ x_sstix_e03: object, ...extra });

// The record of an unresolved binding and the lookup of references need the database: replaced here
const BINDING_RECORD_ID = 'sstixunresolvedbinding--00000000-0000-4000-8000-000000000001';
beforeEach(() => {
  vi.spyOn(sstixBindingStore, 'record').mockResolvedValue(BINDING_RECORD_ID);
  vi.spyOn(sstixVersionLookup, 'resolve').mockResolvedValue({});
});
// The error a promise is rejected with, undefined when it is fulfilled
const rejectionOf = (promise: Promise<unknown>): Promise<any> => promise.then(() => undefined, (e) => e);
// What the platform holds after a creation: the prepared input, as a stored element
const storedOf = (object: Record<string, any>): Record<string, any> => {
  const prepared = prepareSstixCreateInput(TYPE, inputOf(object));
  return { ...prepared, entity_type: TYPE, internal_id: `internal-${prepared.standard_id}` };
};
const errorOf = (action: () => unknown): any => {
  try {
    action();
  } catch (e) {
    return e;
  }
  return undefined;
};

afterEach(() => {
  flag.enabled = true;
});

describe('SSTIX observation: creation', () => {
  it('should store every packaged observation under the ID it arrives with', () => {
    packaged.forEach(({ object }) => {
      const prepared = prepareSstixCreateInput(TYPE, inputOf(structuredClone(object)));
      expect(prepared.standard_id, object.id).toEqual(object.id);
      expect(prepared.x_sstix_id).toEqual(object.id);
      expect(prepared.stix_id).toEqual(object.id);
      expect(prepared.x_sstix_e03).toEqual(canonicalJson(observationBodyOf(object)));
      expect(prepared).toMatchObject(deriveE03Attributes(observationBodyOf(object)));
    });
  });

  it('should store the body in canonical form, whatever the key order it arrives in', () => {
    const straight = prepareSstixCreateInput(TYPE, inputOf(objectOf('new')));
    const reversed = prepareSstixCreateInput(TYPE, inputOf(objectOf('same-again')));
    expect(Object.keys(objectOf('same-again'))).not.toEqual(Object.keys(objectOf('new')));
    expect(reversed.x_sstix_e03).toEqual(straight.x_sstix_e03);
    expect(reversed.standard_id).toEqual(straight.standard_id);
    const body = JSON.parse(straight.x_sstix_e03);
    ['type', 'id', 'spec_version', 'extensions', 'object_marking_refs'].forEach((key) => expect(key in body).toBe(false));
    expect(body.evidence_ref).toEqual(cases.new.object.evidence_ref);
  });

  it('should accept the observation as JSON text', () => {
    const prepared = prepareSstixCreateInput(TYPE, inputOf(JSON.stringify(objectOf('new')) as any));
    expect(prepared.standard_id).toEqual(cases.new.computed_id);
  });

  it('should keep the rest of the input and leave the markings out of the body', () => {
    const object = { ...objectOf('new'), object_marking_refs: ['marking-definition--613f2e26-407d-48c7-9eca-b8e91df99dc9'] };
    const prepared = prepareSstixCreateInput(TYPE, inputOf(object, { objectMarking: ['marking-internal-id'], update: false }));
    expect(prepared.objectMarking).toEqual(['marking-internal-id']);
    expect('object_marking_refs' in JSON.parse(prepared.x_sstix_e03)).toBe(false);
    expect(prepared.x_sstix_e03).toEqual(prepareSstixCreateInput(TYPE, inputOf(objectOf('new'))).x_sstix_e03);
  });

  it('should reject an observation that arrives under another ID than the computed one', () => {
    const error = errorOf(() => prepareSstixCreateInput(TYPE, inputOf(objectOf('wrong-id'))));
    expect(error?.extensions?.code).toEqual(SSTIX_OBSERVATION_ID_MISMATCH);
    expect(error.message).toContain(cases['wrong-id'].object.id);
    expect(error.message).toContain(cases['wrong-id'].computed_id);
    expect(error.extensions.data.computed_id).toEqual(cases['wrong-id'].computed_id);
  });

  it('should reject an observation whose input names another STIX ID', () => {
    const error = errorOf(() => prepareSstixCreateInput(TYPE, inputOf(objectOf('new'), { stix_id: cases['for-flag-off'].computed_id })));
    expect(error?.extensions?.code).toEqual(SSTIX_OBSERVATION_ID_MISMATCH);
    expect(prepareSstixCreateInput(TYPE, inputOf(objectOf('new'), { stix_id: cases.new.computed_id })).standard_id).toEqual(cases.new.computed_id);
  });

  it('should reject what the JSON Schema of E03 does not accept', () => {
    ['invalid-unknown-property', 'invalid-no-evidence', 'invalid-two-payloads'].forEach((name) => {
      const error = errorOf(() => prepareSstixCreateInput(TYPE, inputOf(objectOf(name))));
      expect(error?.extensions?.code, name).toEqual('FUNCTIONAL_ERROR');
      expect(error.message, name).toContain('SSTIX E03 payload does not match its JSON Schema');
    });
    const noType = objectOf('new');
    delete noType.type;
    expect(errorOf(() => prepareSstixCreateInput(TYPE, inputOf(noType)))?.extensions?.code).toEqual('FUNCTIONAL_ERROR');
    expect(errorOf(() => prepareSstixCreateInput(TYPE, inputOf('{not json' as any)))?.message).toContain('not valid JSON');
    expect(errorOf(() => prepareSstixCreateInput(TYPE, inputOf([] as any)))?.message).toContain('must be a JSON object');
  });

  it('should reject an observation without its content, and the content on another type', () => {
    expect(errorOf(() => prepareSstixCreateInput(TYPE, { objectMarking: [] }))?.message).toContain('needs x_sstix_e03');
    expect(errorOf(() => prepareSstixCreateInput(ENTITY_TYPE_INFRASTRUCTURE, { name: 'x', ...inputOf(objectOf('new')) }))?.message)
      .toContain('accepted on an sstix-observation only');
    expect(errorOf(() => prepareSstixCreateInput(TYPE, inputOf(objectOf('new'), { x_sstix_e02: { asset_kind: 'x' } })))?.message)
      .toContain('neither E01 nor E02');
  });

  it('should accept a stored body with its stored ID, as the platform supplies them', () => {
    const stored = storedOf(objectOf('new'));
    const again = prepareSstixCreateInput(TYPE, { x_sstix_e03: stored.x_sstix_e03, x_sstix_id: stored.x_sstix_id });
    expect(again.standard_id).toEqual(stored.standard_id);
    expect(again.x_sstix_e03).toEqual(stored.x_sstix_e03);
    // A body without the stored ID is not a whole object: the JSON Schema refuses it
    expect(errorOf(() => prepareSstixCreateInput(TYPE, { x_sstix_e03: stored.x_sstix_e03 }))?.extensions?.code).toEqual('FUNCTIONAL_ERROR');
    // A stored ID that is not the computed one is refused
    const error = errorOf(() => prepareSstixCreateInput(TYPE, { x_sstix_e03: stored.x_sstix_e03, x_sstix_id: cases['for-flag-off'].computed_id }));
    expect(error?.extensions?.code).toEqual(SSTIX_OBSERVATION_ID_MISMATCH);
  });

  it('should not let the input set a derived attribute', () => {
    const prepared = prepareSstixCreateInput(TYPE, inputOf(objectOf('new'), { x_sstix_code: 'forged', x_sstix_metric_value: 1, x_sstix_time_end: '2001-01-01T00:00:00.000Z' }));
    expect(prepared.x_sstix_code).toEqual(cases.new.object.metric.metric_code);
    expect(prepared.x_sstix_metric_value).toEqual(cases.new.object.metric.value);
    const expected = deriveE03Attributes(observationBodyOf(cases.new.object));
    SSTIX_E03_DERIVED_ATTRIBUTES.forEach((name) => expect(prepared[name], name).toEqual(expected[name]));
  });

  it('should refuse an observation when SSTIX is switched off', () => {
    flag.enabled = false;
    const error = errorOf(() => prepareSstixCreateInput(TYPE, inputOf(objectOf('new'))));
    expect(error?.message).toEqual('Feature is disabled');
    expect(errorOf(() => prepareSstixCreateInput(TYPE, {}))?.message).toEqual('Feature is disabled');
  });

  it('should count an observation as SSTIX content', () => {
    expect(hasSstixContent(inputOf(objectOf('new')))).toBe(true);
    expect(hasSstixContent({ name: 'plain' })).toBe(false);
  });
});

describe('SSTIX observation: an incoming observation meets a stored one', () => {
  it('should accept the same observation again', async () => {
    const stored = storedOf(objectOf('new'));
    const incoming = prepareSstixCreateInput(TYPE, inputOf(objectOf('same-again')));
    await expect(resolveSstixMatches(context, user, incoming, [stored])).resolves.toBeDefined();
  });

  it('should reject other content under the same ID and name what differs', async () => {
    const stored = storedOf(objectOf('new'));
    const incoming = prepareSstixCreateInput(TYPE, inputOf(objectOf('same-id-other-content')));
    expect(incoming.standard_id).toEqual(stored.standard_id);
    const error = await rejectionOf(resolveSstixMatches(context, user, incoming, [stored]));
    expect(error?.extensions?.code).toEqual(SSTIX_OBSERVATION_CONFLICT);
    expect(error.message).toContain('A stored observation is never changed');
    expect(error.extensions.data.differing_properties).toEqual(['metric']);
    expect(error.extensions.data.matching_ids).toEqual([stored.standard_id]);
    expect(error.extensions.data.http_status).toEqual(400);
  });

  it('should name every property that differs, added and removed ones included', async () => {
    const stored = storedOf(objectOf('new'));
    const changed = objectOf('new');
    delete changed.participants;
    changed.defanged = true;
    changed.source_times[0].raw_start = '2026-11-17T10:00:01Z';
    const error = await rejectionOf(resolveSstixMatches(context, user, prepareSstixCreateInput(TYPE, inputOf(changed)), [stored]));
    expect(error.extensions.data.differing_properties).toEqual(['defanged', 'participants', 'source_times']);
  });

  it('should reject an observation that matches two stored objects', async () => {
    const one = storedOf(objectOf('new'));
    const two = storedOf(objectOf('for-flag-off'));
    const error = await rejectionOf(resolveSstixMatches(context, user, prepareSstixCreateInput(TYPE, inputOf(objectOf('new'))), [one, two]));
    expect(error?.extensions?.code).toEqual(SSTIX_OBSERVATION_CONFLICT);
    expect(error.message).toContain('incoming observation');
    expect(error.message).toContain('matches 2 stored objects');
  });
});

describe('SSTIX observation: upsert into the stored observation', () => {
  it('should write nothing of the content again and leave the rest of the patch', async () => {
    const stored = storedOf(objectOf('new'));
    const incoming = prepareSstixCreateInput(TYPE, inputOf(objectOf('same-again'), { objectMarking: [{ internal_id: 'm1' }], objectLabel: [{ internal_id: 'l1' }] }));
    const patch = await prepareSstixUpsertPatch(context, user, stored, TYPE, incoming, { isConfidenceMatch: true });
    ['x_sstix_e03', 'x_sstix_id', 'standard_id', ...SSTIX_E03_DERIVED_ATTRIBUTES].forEach((key) => expect(key in patch, key).toBe(false));
    expect(patch.objectMarking).toEqual([{ internal_id: 'm1' }]);
    expect(patch.objectLabel).toEqual([{ internal_id: 'l1' }]);
    // The incoming input is not changed by building the patch
    expect(incoming.x_sstix_e03).toEqual(stored.x_sstix_e03);
  });
});

describe('SSTIX observation: export', () => {
  const baseOf = (stored: Record<string, any>, markings: string[] = []) => ({
    id: stored.standard_id,
    type: 'sstix-observation',
    spec_version: '2.1',
    object_marking_refs: markings,
    extensions: { 'extension-definition--ea279b3e-5c71-4632-ac08-831c66a786ba': { extension_type: 'property-extension', type: TYPE } },
  });

  it('should give back every packaged observation as it was received', () => {
    packaged.forEach(({ object }) => {
      const stored = storedOf(structuredClone(object));
      const exported: Record<string, any> = sstixObservationToStix(baseOf(stored), stored);
      const { [STIX_EXT_SSTIX_E03]: marker, ...platformExtensions } = exported.extensions;
      expect(marker, object.id).toEqual({ extension_type: 'new-sco' });
      expect(Object.keys(platformExtensions)).toEqual(['extension-definition--ea279b3e-5c71-4632-ac08-831c66a786ba']);
      const { extensions: _extensions, object_marking_refs: markings, ...rest } = exported;
      const { extensions: _received, ...received } = object;
      expect(markings).toEqual([]);
      expect(rest, object.id).toEqual(received);
    });
  });

  it('should put the marker of the type first and keep the markings of the platform', () => {
    const stored = storedOf(objectOf('new'));
    const exported: Record<string, any> = sstixObservationToStix(baseOf(stored, ['marking-definition--613f2e26-407d-48c7-9eca-b8e91df99dc9']), stored);
    expect(Object.keys(exported.extensions)[0]).toEqual(STIX_EXT_SSTIX_E03);
    expect(exported.object_marking_refs).toEqual(['marking-definition--613f2e26-407d-48c7-9eca-b8e91df99dc9']);
    expect(Object.keys(exported).filter((key) => key.startsWith('x_sstix'))).toEqual([]);
  });

  it('should export the object without its content when SSTIX is switched off', () => {
    const stored = storedOf(objectOf('new'));
    flag.enabled = false;
    const base = baseOf(stored);
    expect(sstixObservationToStix(base, stored)).toBe(base);
  });

  it('should export the object without content when nothing is stored', () => {
    const base = baseOf({ standard_id: cases.new.computed_id });
    expect(sstixObservationToStix(base, { entity_type: TYPE })).toBe(base);
  });
});

describe('SSTIX observation: display value', () => {
  it('should show the stored display value, then the ID', () => {
    const stored = storedOf(objectOf('new'));
    expect(observableValue(stored)).toEqual(stored.x_sstix_display);
    expect(stored.x_sstix_display).toContain(' = ');
    expect(observableValue({ entity_type: TYPE, x_sstix_id: 'sstix-observation--1' })).toEqual('sstix-observation--1');
    expect(observableValue({ entity_type: TYPE, standard_id: 'sstix-observation--2' })).toEqual('sstix-observation--2');
    expect(observableValue({ entity_type: TYPE })).toEqual('Unknown');
  });
});
