import { describe, expect, it } from 'vitest';
import { v5 as uuidv5 } from 'uuid';
import { canonicalJson, isSameJsonValue } from '../../../../src/modules/sstix/sstix-canonical';
import { SSTIX_OBSERVATION_IDENTITY_FIELDS, SSTIX_SCO_NAMESPACE, STIX_TYPE_SSTIX_OBSERVATION } from '../../../../src/modules/sstix/sstix-constants';
import { extractSstixPayloads, loadSstixFixture, SSTIX_FIXTURE_NAMES } from './sstix-test-utils';

describe('SSTIX canonical JSON (RFC 8785)', () => {
  it('should sort object keys at every level and keep array order', () => {
    expect(canonicalJson({ b: 1, a: { d: [3, 1, 2], c: null } })).toEqual('{"a":{"c":null,"d":[3,1,2]},"b":1}');
  });

  it('should write numbers in their shortest form', () => {
    expect(canonicalJson({ a: 1.0, b: 20000, c: 0.5, d: 1e21, e: -0 })).toEqual('{"a":1,"b":20000,"c":0.5,"d":1e+21,"e":0}');
  });

  it('should keep strings as they are, without escaping non-ASCII characters', () => {
    expect(canonicalJson({ name: 'gNB-é', path: '/records/0' })).toEqual('{"name":"gNB-é","path":"/records/0"}');
  });

  it('should give the same text for the same value in a different key order', () => {
    const left = { source_namespace: 'urn:x', record_locator: '/a', locator_scheme: 'json-pointer' };
    const right = { locator_scheme: 'json-pointer', record_locator: '/a', source_namespace: 'urn:x' };
    expect(canonicalJson(left)).toEqual(canonicalJson(right));
    expect(isSameJsonValue(left, right)).toBe(true);
    expect(isSameJsonValue(left, { ...right, record_locator: '/b' })).toBe(false);
  });

  it('should refuse a value that has no JSON representation', () => {
    expect(() => canonicalJson(undefined)).toThrow('SSTIX value has no JSON representation');
  });

  // The model computes an observation ID as a UUIDv5 over the canonical JSON of its
  // identity fields. Reproducing every fixture ID shows that this canonical form is
  // the one the model uses. The ID rule itself is implemented and tested with the
  // observation type, in a later step.
  it('should reproduce the ID of every observation in the five fixtures', () => {
    let checked = 0;
    SSTIX_FIXTURE_NAMES.forEach((name) => {
      extractSstixPayloads(loadSstixFixture(name)).e03.forEach(({ id, payload }) => {
        const identity = Object.fromEntries(SSTIX_OBSERVATION_IDENTITY_FIELDS.map((field) => [field, payload[field]]));
        const computed = `${STIX_TYPE_SSTIX_OBSERVATION}--${uuidv5(canonicalJson(identity), SSTIX_SCO_NAMESPACE)}`;
        expect(computed, `${name} ${id}`).toEqual(id);
        checked += 1;
      });
    });
    expect(checked).toEqual(60);
  });
});
