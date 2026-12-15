import { beforeEach, describe, expect, it, vi } from 'vitest';
import '../../../../src/modules/index';
import { assertSstixMarkingsResolved } from '../../../../src/modules/sstix/sstix-guard';

// Stage 1b, step 3, the receiver side (a trial): by a setting, an input whose marking
// definition cannot be resolved is refused, and not stored without it.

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
