import { describe, expect, it } from 'vitest';
import { canonicalJson } from '../../../../src/modules/sstix/sstix-canonical';
import { STIX_EXT_SSTIX_E03 } from '../../../../src/modules/sstix/sstix-constants';
import { assertSstixPayload, checkSstixPayload } from '../../../../src/modules/sstix/sstix-validation';
import { extractSstixPayloads, loadSstixFixture, SSTIX_FIXTURE_NAMES, type SstixFixtureName } from './sstix-test-utils';

// Payload counts per fixture, from the SSTIX 0.1.1 package (design section 11.1)
const EXPECTED_COUNTS: Record<SstixFixtureName, { e01: number; e02: number; e03: number }> = {
  'assertion-catalogue': { e01: 142, e02: 14, e03: 31 },
  authorization: { e01: 8, e02: 1, e03: 2 },
  'fact-acceptance': { e01: 63, e02: 5, e03: 11 },
  'generic-service': { e01: 6, e02: 1, e03: 3 },
  'rrc-storm': { e01: 41, e02: 6, e03: 13 },
};

const rrcStorm = extractSstixPayloads(loadSstixFixture('rrc-storm'));
const clone = <T>(value: T): T => structuredClone(value);
const firstE01 = (kind: 'record' | 'assertion') => clone(rrcStorm.e01.find(({ payload }) => payload[kind])?.payload);
const firstE02 = () => clone(rrcStorm.e02[0].payload);
const firstE03 = (kind: 'metric' | 'occurrence' | 'state') => clone(rrcStorm.e03.find(({ payload }) => payload[kind])?.payload);

describe('SSTIX payload validation: every fixture payload is accepted', () => {
  it.each(SSTIX_FIXTURE_NAMES.map((name) => [name]))('should accept every E01, E02 and E03 payload of %s', (name) => {
    const payloads = extractSstixPayloads(loadSstixFixture(name));
    expect({ e01: payloads.e01.length, e02: payloads.e02.length, e03: payloads.e03.length }).toEqual(EXPECTED_COUNTS[name]);
    const rejected = [
      ...payloads.e01.map(({ id, payload }) => ({ id, issues: checkSstixPayload('E01', payload) })),
      ...payloads.e02.map(({ id, payload }) => ({ id, issues: checkSstixPayload('E02', payload) })),
      ...payloads.e03.map(({ id, payload }) => ({ id, issues: checkSstixPayload('E03', payload) })),
    ].filter(({ issues }) => issues.length > 0);
    expect(rejected).toEqual([]);
  });

  it('should cover 260 E01, 27 E02 and 60 E03 payloads in total', () => {
    const total = SSTIX_FIXTURE_NAMES.reduce((sum, name) => {
      const payloads = extractSstixPayloads(loadSstixFixture(name));
      return { e01: sum.e01 + payloads.e01.length, e02: sum.e02 + payloads.e02.length, e03: sum.e03 + payloads.e03.length };
    }, { e01: 0, e02: 0, e03: 0 });
    expect(total).toEqual({ e01: 260, e02: 27, e03: 60 });
  });

  it('should leave the validated payload unchanged', () => {
    const payload = firstE03('metric');
    const before = canonicalJson(payload);
    expect(checkSstixPayload('E03', payload)).toEqual([]);
    expect(canonicalJson(payload)).toEqual(before);
  });
});

describe('SSTIX payload validation: invalid payloads are rejected', () => {
  it('should have one example of each payload kind to start from', () => {
    expect(firstE01('record')).toBeDefined();
    expect(firstE01('assertion')).toBeDefined();
    expect(firstE03('metric')).toBeDefined();
    expect(firstE03('occurrence')).toBeDefined();
  });

  it('should reject a missing required property', () => {
    const e02 = firstE02();
    delete e02.asset_kind;
    expect(checkSstixPayload('E02', e02).map((i) => i.keyword)).toContain('required');

    const e01 = firstE01('record');
    delete e01.extension_type;
    expect(checkSstixPayload('E01', e01).map((i) => i.keyword)).toContain('required');

    const e03 = firstE03('metric');
    delete e03.evidence_ref;
    expect(checkSstixPayload('E03', e03).map((i) => i.keyword)).toContain('required');
  });

  it('should reject a property the schema does not declare', () => {
    const e02 = { ...firstE02(), x_vendor_note: 'not declared' };
    const e02Issues = checkSstixPayload('E02', e02);
    expect(e02Issues.map((i) => i.keyword)).toContain('additionalProperties');
    expect(e02Issues[0].message).toContain('x_vendor_note');

    const e01 = firstE01('record');
    e01.record.x_vendor_note = 'not declared';
    expect(checkSstixPayload('E01', e01)).not.toEqual([]);

    const e03 = { ...firstE03('metric'), x_vendor_note: 'not declared' };
    expect(checkSstixPayload('E03', e03)).not.toEqual([]);
  });

  it('should reject a value outside a fixed set', () => {
    const e02 = firstE02();
    e02.extension_type = 'new-sco';
    expect(checkSstixPayload('E02', e02)).not.toEqual([]);

    const e02Temporary = firstE02();
    e02Temporary.scoped_identifiers[0].temporary = 'sometimes';
    expect(checkSstixPayload('E02', e02Temporary)).not.toEqual([]);

    const e03 = firstE03('metric');
    e03.spec_version = '2.0';
    expect(checkSstixPayload('E03', e03)).not.toEqual([]);

    const e03Marker = firstE03('metric');
    e03Marker.extensions[STIX_EXT_SSTIX_E03].extension_type = 'property-extension';
    expect(checkSstixPayload('E03', e03Marker)).not.toEqual([]);
  });

  it('should reject a value of the wrong JSON type', () => {
    const e02 = firstE02();
    e02.scoped_identifiers = 'cell-411';
    expect(checkSstixPayload('E02', e02).map((i) => i.keyword)).toContain('type');

    const e03 = firstE03('metric');
    e03.source_key = 'urn:not-an-object';
    expect(checkSstixPayload('E03', e03)).not.toEqual([]);
  });

  it('should reject a timestamp that is not a UTC date-time', () => {
    const withUtcTime = clone(rrcStorm.e03.find(({ payload }) => payload.source_times?.[0]?.utc_start)?.payload);
    expect(withUtcTime).toBeDefined();
    expect(checkSstixPayload('E03', withUtcTime)).toEqual([]);
    withUtcTime.source_times[0].utc_start = '17 November 2026, noon';
    expect(checkSstixPayload('E03', withUtcTime)).not.toEqual([]);

    const noZone = clone(rrcStorm.e03.find(({ payload }) => payload.source_times?.[0]?.utc_start)?.payload);
    noZone.source_times[0].utc_start = '2026-11-17T12:00:00';
    expect(checkSstixPayload('E03', noZone)).not.toEqual([]);
  });

  it('should reject an E01 payload with both a record and an assertion, or with neither', () => {
    const both = { ...firstE01('record'), assertion: firstE01('assertion').assertion };
    expect(checkSstixPayload('E01', both)).not.toEqual([]);
    expect(checkSstixPayload('E01', { extension_type: 'property-extension' })).not.toEqual([]);
  });

  it('should reject an observation without a metric, an occurrence or a state', () => {
    const e03 = firstE03('metric');
    delete e03.metric;
    expect(checkSstixPayload('E03', e03)).not.toEqual([]);
  });

  it('should reject a payload that is not an object', () => {
    expect(checkSstixPayload('E01', null)).not.toEqual([]);
    expect(checkSstixPayload('E02', 'a string')).not.toEqual([]);
    expect(checkSstixPayload('E03', [])).not.toEqual([]);
  });

  it('should throw a functional error that names the extension, the path and the reason', () => {
    const e02 = firstE02();
    delete e02.asset_kind;
    expect(() => assertSstixPayload('E02', e02)).toThrow(/SSTIX E02 payload does not match its JSON Schema: \/ must have required property 'asset_kind'/);
    expect(() => assertSstixPayload('E02', firstE02())).not.toThrow();
  });
});
