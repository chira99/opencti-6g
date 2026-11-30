import { describe, expect, it } from 'vitest';
import { STIX_EXT_SSTIX_E03 } from '../../../../src/modules/sstix/sstix-constants';
import {
  computeObservationId,
  deriveE03Attributes,
  observationBodyOf,
  observationDisplay,
  observationIdentityInput,
  observationKindOf,
  observationObjectOf,
} from '../../../../src/modules/sstix/sstix-e03';
import { checkSstixPayload } from '../../../../src/modules/sstix/sstix-validation';
import { loadPackagedObservations, loadSstixE03Cases } from './sstix-test-utils';

const packaged = loadPackagedObservations();
const { packaged: reference, cases } = loadSstixE03Cases();
const first = (kind: string, test: (object: Record<string, any>) => boolean = () => true) => {
  return packaged.map((entry) => entry.object).find((object) => object[kind] !== undefined && test(object)) as Record<string, any>;
};

describe('SSTIX E03: identity of an observation', () => {
  it('should find the 60 packaged observations', () => {
    expect(packaged.length).toEqual(60);
    expect(new Set(packaged.map((entry) => entry.object.id)).size).toEqual(31);
  });

  it('should compute the ID that every packaged observation has', () => {
    packaged.forEach(({ object }) => {
      expect(computeObservationId(object), object.id).toEqual(object.id);
    });
  });

  it('should compute the IDs of the reference file, made by another implementation', () => {
    const referenceIds = Object.values(reference).flat();
    expect(referenceIds.length).toEqual(60);
    packaged.forEach(({ bundle, object }) => {
      const entry = reference[bundle].find((item) => item.id === object.id);
      expect(entry?.computed_id, object.id).toEqual(computeObservationId(object));
      expect(entry?.kind, object.id).toEqual(observationKindOf(object));
    });
  });

  it('should hash exactly source_key, projection_key and interpretation_version', () => {
    const object = structuredClone(cases.new.object);
    expect(Object.keys(observationIdentityInput(object)).sort()).toEqual(['interpretation_version', 'projection_key', 'source_key']);
    const id = computeObservationId(object);
    // Another value, another time, another key order: the same ID
    object.metric.value += 1;
    object.source_times[0].raw_start = '2020-01-01T00:00:00Z';
    expect(computeObservationId(Object.fromEntries(Object.entries(object).reverse()))).toEqual(id);
    // Another projection: another ID
    expect(computeObservationId({ ...object, projection_key: `${object.projection_key}:x` })).not.toEqual(id);
    expect(computeObservationId({ ...object, interpretation_version: 'other' })).not.toEqual(id);
    expect(computeObservationId({ ...object, source_key: { ...object.source_key, record_locator: '/other' } })).not.toEqual(id);
  });

  it('should give the test-only cases the IDs of the reference file', () => {
    Object.values(cases).filter((item) => item.computed_id !== null).forEach((item) => {
      expect(computeObservationId(item.object), item.purpose).toEqual(item.computed_id);
    });
    expect(cases['wrong-id'].object.id).not.toEqual(cases['wrong-id'].computed_id);
    expect(cases['same-id-other-content'].computed_id).toEqual(cases.new.computed_id);
  });
});

describe('SSTIX E03: the stored body', () => {
  it('should hold everything except type, id, spec_version, extensions and the markings', () => {
    packaged.forEach(({ object }) => {
      const body = observationBodyOf({ ...object, object_marking_refs: ['marking-definition--613f2e26-407d-48c7-9eca-b8e91df99dc9'] });
      const expectedKeys = Object.keys(object).filter((key) => !['type', 'id', 'spec_version', 'extensions', 'object_marking_refs'].includes(key));
      expect(Object.keys(body).sort(), object.id).toEqual(expectedKeys.sort());
      expectedKeys.forEach((key) => expect(body[key]).toEqual(object[key]));
    });
  });

  it('should not change the object it is taken from', () => {
    const object = structuredClone(cases.new.object);
    observationBodyOf(object);
    expect(object).toEqual(cases.new.object);
  });

  it('should give back an object that the JSON Schema accepts and that equals the received one', () => {
    packaged.forEach(({ object }) => {
      const rebuilt = observationObjectOf(object.id, observationBodyOf(object));
      expect(checkSstixPayload('E03', rebuilt), object.id).toEqual([]);
      expect(rebuilt).toEqual(object);
      expect(rebuilt.extensions).toEqual({ [STIX_EXT_SSTIX_E03]: { extension_type: 'new-sco' } });
    });
  });
});

describe('SSTIX E03: derived attributes', () => {
  it('should say which payload an observation holds', () => {
    const kinds = packaged.map(({ object }) => observationKindOf(object));
    expect(kinds.filter((kind) => kind === 'metric').length).toEqual(21);
    expect(kinds.filter((kind) => kind === 'occurrence').length).toEqual(32);
    expect(kinds.filter((kind) => kind === 'state').length).toEqual(7);
    expect(observationKindOf({})).toBeUndefined();
  });

  it('should derive the source key, the keys of the projection, the code and the times of a metric', () => {
    const object = first('metric', (o) => typeof o.metric.value === 'number' && o.source_times[0].utc_end !== undefined);
    const derived = deriveE03Attributes(observationBodyOf(object));
    expect(derived).toEqual({
      x_sstix_source_namespace: object.source_key.source_namespace,
      x_sstix_source_revision: object.source_key.source_revision,
      x_sstix_locator_scheme: object.source_key.locator_scheme,
      x_sstix_record_locator: object.source_key.record_locator,
      x_sstix_projection_key: object.projection_key,
      x_sstix_interpretation_version: object.interpretation_version,
      x_sstix_payload_kind: 'metric',
      x_sstix_code: object.metric.metric_code,
      x_sstix_metric_value: object.metric.value,
      x_sstix_time_start: new Date(object.source_times[0].utc_start).toISOString(),
      x_sstix_time_end: new Date(object.source_times[0].utc_end).toISOString(),
      x_sstix_display: observationDisplay(object),
    });
  });

  it('should keep a metric value only when it is a number', () => {
    const withFloat = first('metric', (o) => typeof o.metric.value === 'number' && !Number.isInteger(o.metric.value));
    expect(deriveE03Attributes(withFloat).x_sstix_metric_value).toEqual(withFloat.metric.value);
    const withoutValue = first('metric', (o) => o.metric.value === undefined);
    expect('x_sstix_metric_value' in deriveE03Attributes(withoutValue)).toBe(false);
    expect('x_sstix_metric_value' in deriveE03Attributes({ metric: { metric_code: 'c', value: '12' } })).toBe(false);
  });

  it('should take the code of an occurrence and of a state from their own property', () => {
    const occurrence = first('occurrence');
    expect(deriveE03Attributes(occurrence)).toMatchObject({ x_sstix_payload_kind: 'occurrence', x_sstix_code: occurrence.occurrence.event_kind });
    expect('x_sstix_metric_value' in deriveE03Attributes(occurrence)).toBe(false);
    const state = first('state');
    expect(deriveE03Attributes(state)).toMatchObject({ x_sstix_payload_kind: 'state', x_sstix_code: state.state.item_code });
  });

  it('should leave out a time that the first source time does not have or that is not a time', () => {
    const instant = first('occurrence', (o) => o.source_times[0].utc_start !== undefined && o.source_times[0].utc_end === undefined);
    const derived = deriveE03Attributes(instant);
    expect(derived.x_sstix_time_start).toEqual(new Date(instant.source_times[0].utc_start).toISOString());
    expect('x_sstix_time_end' in derived).toBe(false);
    const withoutUtc = packaged.map((entry) => entry.object).find((o) => o.source_times[0].utc_start === undefined) as Record<string, any>;
    expect('x_sstix_time_start' in deriveE03Attributes(withoutUtc)).toBe(false);
    expect('x_sstix_time_start' in deriveE03Attributes({ source_times: [{ utc_start: 'yesterday' }] })).toBe(false);
    expect(deriveE03Attributes({})).toEqual({});
  });

  it('should derive only text and numbers for every packaged observation', () => {
    packaged.forEach(({ object }) => {
      const derived = deriveE03Attributes(observationBodyOf(object));
      expect(derived.x_sstix_payload_kind, object.id).toBeDefined();
      expect(derived.x_sstix_code, object.id).toBeDefined();
      expect(typeof derived.x_sstix_display, object.id).toEqual('string');
      Object.entries(derived).forEach(([name, value]) => {
        expect(typeof value, `${object.id} ${name}`).toEqual(name === 'x_sstix_metric_value' ? 'number' : 'string');
      });
    });
  });
});

describe('SSTIX E03: display value', () => {
  it('should show a metric as code, value and unit', () => {
    expect(observationDisplay({ metric: { metric_code: 'rrc-request-count', value: 20000, unit: 'count' } })).toEqual('rrc-request-count = 20000 count');
    expect(observationDisplay({ metric: { metric_code: 'urn:x:metric_code:latency', value: 0.25, raw_unit: 'sec' } })).toEqual('latency = 0.25 sec');
    expect(observationDisplay({ metric: { metric_code: 'rrc-request-count', value: 3 } })).toEqual('rrc-request-count = 3');
    expect(observationDisplay({ metric: { metric_code: 'rrc-request-count', availability: 'not-reported' } })).toEqual('rrc-request-count');
  });

  it('should show a state as code and current value', () => {
    expect(observationDisplay({ state: { item_code: 'urn:x:item_code:queue-limit', current_value: { value_kind: 'scalar', value: 3 } } })).toEqual('queue-limit = 3');
    expect(observationDisplay({ state: { item_code: 'quota', current_value: { value_kind: 'scalar', value: 5, unit: 'count' } } })).toEqual('quota = 5 count');
    expect(observationDisplay({ state: { item_code: 'mode', current_value: { value_kind: 'structured', value: { a: 1 } } } })).toEqual('mode');
  });

  it('should show an occurrence as its kind, with a qualifier when it has a plain one', () => {
    expect(observationDisplay({ occurrence: { event_kind: 'alarm-event', occurrence_detail: { lifecycle: 'raised' } } })).toEqual('alarm-event (raised)');
    expect(observationDisplay({ occurrence: { event_kind: 'procedure-event', procedure_phase: 'urn:x:procedure_phase:request' } })).toEqual('procedure-event (request)');
    expect(observationDisplay({ occurrence: { event_kind: 'urn:x:event_kind:status-event' } })).toEqual('status-event');
    expect(observationDisplay({ occurrence: { event_kind: 'alarm-event', occurrence_detail: { lifecycle: { phase: 'raised' } } } })).toEqual('alarm-event');
  });

  it('should have no display value without a code', () => {
    expect(observationDisplay({})).toBeUndefined();
    expect(observationDisplay({ metric: {} })).toBeUndefined();
  });
});
