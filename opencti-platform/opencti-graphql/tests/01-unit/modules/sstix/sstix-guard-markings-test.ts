import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../../../../src/modules/index';
import { logApp } from '../../../../src/config/conf';
import { assertSstixMarkingsResolved, warnSstixMarkingsNotStored } from '../../../../src/modules/sstix/sstix-guard';

// Stage 1b, step 3, the receiver side: by a setting, an input whose marking definition
// cannot be resolved is refused, and not stored without it. Without the setting the object
// is stored without the marking, and one warning says so.

const state = vi.hoisted(() => ({ enabled: true, values: {} as Record<string, unknown> }));
vi.mock('../../../../src/config/conf', async (importOriginal) => {
  const original = await importOriginal<any>();
  const get = original.default.get.bind(original.default);
  original.default.get = (key: string) => (Object.prototype.hasOwnProperty.call(state.values, key) ? state.values[key] : get(key));
  return {
    ...original,
    isFeatureEnabled: (feature: string) => (feature === original.SSTIX_FEATURE_FLAG ? state.enabled : original.isFeatureEnabled(feature)),
  };
});

const MARKING = 'marking-definition--00000000-0000-4000-8000-000000000001';
const input = { standard_id: 'note--00000000-0000-4000-8000-000000000002', stix_id: 'note--00000000-0000-4000-8000-000000000003' };

beforeEach(() => {
  state.enabled = true;
  state.values = {};
});

describe('SSTIX guard: a marking definition that cannot be resolved', () => {
  it('without the setting nothing is refused: the platform\'s own rule applies', () => {
    expect(() => assertSstixMarkingsResolved([MARKING], input)).not.toThrow();
    state.values['sstix:unresolved_marking'] = 'accept';
    expect(() => assertSstixMarkingsResolved([MARKING], input)).not.toThrow();
    state.values['sstix:unresolved_marking'] = 'something else';
    expect(() => assertSstixMarkingsResolved([MARKING], input)).not.toThrow();
  });
  it('with "refuse" the input is refused with the platform\'s missing-reference error, which names the marking definition', () => {
    state.values['sstix:unresolved_marking'] = 'refuse';
    let thrown: any;
    try {
      assertSstixMarkingsResolved([MARKING], input);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeDefined();
    expect(thrown.extensions.code).toBe('MISSING_REFERENCE_ERROR');
    expect(thrown.extensions.data.unresolvedIds).toEqual([MARKING]);
    expect(thrown.extensions.data.standard_id).toBe(input.standard_id);
    expect(thrown.extensions.data.stix_id).toBe(input.stix_id);
  });
  it('with "refuse" an input whose marking definitions all resolve is not refused', () => {
    state.values['sstix:unresolved_marking'] = 'refuse';
    expect(() => assertSstixMarkingsResolved([], input)).not.toThrow();
  });
  it('with the SSTIX flag off the setting does nothing', () => {
    state.enabled = false;
    state.values['sstix:unresolved_marking'] = 'refuse';
    expect(() => assertSstixMarkingsResolved([MARKING], input)).not.toThrow();
  });
});

describe('SSTIX guard: the warning for an object stored without a marking definition it named', () => {
  const OTHER = 'marking-definition--00000000-0000-4000-8000-000000000009';
  let count = 0;
  let warn: ReturnType<typeof vi.spyOn>;
  const fresh = () => {
    count += 1;
    const id = `infrastructure--00000000-0000-4000-8000-${String(count).padStart(12, '0')}`;
    return { incoming: { stix_id: id, name: 'an input' }, stored: { stix_id: id, standard_id: id, entity_type: 'Infrastructure', objectMarking: [] as any[] } };
  };
  const warnings = () => warn.mock.calls.filter(([message]: any[]) => String(message).includes('stored without a marking definition'));

  beforeEach(() => {
    warn = vi.spyOn(logApp, 'warn').mockImplementation(() => undefined as any);
  });
  afterEach(() => {
    warn.mockRestore();
  });

  it('one warning names the object and the marking definition, once', () => {
    const { incoming, stored } = fresh();
    assertSstixMarkingsResolved([MARKING], incoming);
    expect(warnings()).toHaveLength(0);
    warnSstixMarkingsNotStored(stored);
    warnSstixMarkingsNotStored(stored);
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0][1]).toEqual({ id: stored.standard_id, stix_id: incoming.stix_id, entity_type: 'Infrastructure', marking_definitions: [MARKING] });
  });
  it('a worker\'s refused attempts and the second look-up of the same write give one warning', () => {
    const { incoming, stored } = fresh();
    assertSstixMarkingsResolved([MARKING], incoming);
    assertSstixMarkingsResolved([MARKING], incoming);
    assertSstixMarkingsResolved([MARKING], incoming);
    // The second look-up of a new object carries its resolved form, which names no unresolved marking any more
    assertSstixMarkingsResolved([], { ...incoming, _index: 'opencti_stix_domain_objects', objectMarking: [] });
    warnSstixMarkingsNotStored(stored);
    expect(warnings()).toHaveLength(1);
  });
  it('no warning when a later attempt resolves the marking definition', () => {
    const { incoming, stored } = fresh();
    assertSstixMarkingsResolved([MARKING], incoming);
    assertSstixMarkingsResolved([], incoming);
    warnSstixMarkingsNotStored({ ...stored, objectMarking: [{ internal_id: 'internal', standard_id: MARKING }] });
    expect(warnings()).toHaveLength(0);
  });
  it('only the marking definitions the stored object lacks are named', () => {
    const { incoming, stored } = fresh();
    assertSstixMarkingsResolved([MARKING, OTHER], incoming);
    warnSstixMarkingsNotStored({ ...stored, objectMarking: [{ internal_id: 'internal', standard_id: 'marking-definition--x', x_opencti_stix_ids: [OTHER] }] });
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0][1].marking_definitions).toEqual([MARKING]);
  });
  it('the stored object is found by another of its IDs', () => {
    const { incoming, stored } = fresh();
    assertSstixMarkingsResolved([MARKING], incoming);
    warnSstixMarkingsNotStored({ standard_id: 'infrastructure--other', x_opencti_stix_ids: [incoming.stix_id], entity_type: stored.entity_type });
    expect(warnings()).toHaveLength(1);
  });
  it('no warning for an object whose input named no unresolved marking, or without a STIX ID', () => {
    const { incoming, stored } = fresh();
    assertSstixMarkingsResolved([], incoming);
    warnSstixMarkingsNotStored(stored);
    assertSstixMarkingsResolved([MARKING], { name: 'a write without a STIX ID' });
    warnSstixMarkingsNotStored({ standard_id: 'city--x', entity_type: 'City' });
    expect(warnings()).toHaveLength(0);
  });
  it('with "refuse" nothing is stored and nothing is remembered', () => {
    const { incoming, stored } = fresh();
    state.values['sstix:unresolved_marking'] = 'refuse';
    expect(() => assertSstixMarkingsResolved([MARKING], incoming)).toThrow();
    state.values = {};
    warnSstixMarkingsNotStored(stored);
    expect(warnings()).toHaveLength(0);
  });
  it('with the SSTIX flag off nothing is remembered and nothing is written', () => {
    const { incoming, stored } = fresh();
    state.enabled = false;
    assertSstixMarkingsResolved([MARKING], incoming);
    warnSstixMarkingsNotStored(stored);
    state.enabled = true;
    warnSstixMarkingsNotStored(stored);
    expect(warnings()).toHaveLength(0);
  });
});
