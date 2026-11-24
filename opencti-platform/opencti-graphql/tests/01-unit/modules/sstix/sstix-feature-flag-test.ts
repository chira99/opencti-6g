import { describe, expect, it } from 'vitest';
import { computeEnabledFeatureFlags, DEFAULT_ENABLED_FEATURE_FLAGS, FEATURE_FLAG_ALL, isFeatureEnabledIn, SSTIX_FEATURE_FLAG } from '../../../../src/config/conf';

describe('SSTIX feature flag: on by default, off by configuration', () => {
  it('should be the only flag that is enabled by default', () => {
    expect(SSTIX_FEATURE_FLAG).toEqual('SSTIX');
    expect(DEFAULT_ENABLED_FEATURE_FLAGS).toEqual(['SSTIX']);
  });

  it('should be enabled when nothing is configured', () => {
    expect(computeEnabledFeatureFlags([], DEFAULT_ENABLED_FEATURE_FLAGS, [])).toEqual(['SSTIX']);
    expect(computeEnabledFeatureFlags(undefined, DEFAULT_ENABLED_FEATURE_FLAGS, undefined)).toEqual(['SSTIX']);
  });

  it('should keep the configured flags and add the default one once', () => {
    const configured = ['CUSTOM_FIELDS', 'RUNTIME_SORTING'];
    expect(computeEnabledFeatureFlags(configured, DEFAULT_ENABLED_FEATURE_FLAGS, [])).toEqual(['CUSTOM_FIELDS', 'RUNTIME_SORTING', 'SSTIX']);
    expect(computeEnabledFeatureFlags([...configured, 'SSTIX'], DEFAULT_ENABLED_FEATURE_FLAGS, [])).toEqual(['CUSTOM_FIELDS', 'RUNTIME_SORTING', 'SSTIX']);
  });

  it('should be switched off by the disabled list and leave the other flags alone', () => {
    const configured = ['CUSTOM_FIELDS', 'RUNTIME_SORTING'];
    const enabled = computeEnabledFeatureFlags(configured, DEFAULT_ENABLED_FEATURE_FLAGS, ['SSTIX']);
    expect(enabled).toEqual(['CUSTOM_FIELDS', 'RUNTIME_SORTING']);
    expect(isFeatureEnabledIn(enabled, ['SSTIX'], 'SSTIX')).toBe(false);
    expect(isFeatureEnabledIn(enabled, ['SSTIX'], 'CUSTOM_FIELDS')).toBe(true);
  });

  it('should let the disabled list remove a configured flag as well', () => {
    expect(computeEnabledFeatureFlags(['CUSTOM_FIELDS'], DEFAULT_ENABLED_FEATURE_FLAGS, ['CUSTOM_FIELDS'])).toEqual(['SSTIX']);
  });

  it('should keep a disabled flag off when all flags are enabled at once', () => {
    const enabled = computeEnabledFeatureFlags([FEATURE_FLAG_ALL], DEFAULT_ENABLED_FEATURE_FLAGS, ['SSTIX']);
    expect(isFeatureEnabledIn(enabled, ['SSTIX'], 'SSTIX')).toBe(false);
    expect(isFeatureEnabledIn(enabled, ['SSTIX'], 'ANY_OTHER_FLAG')).toBe(true);
  });

  it('should behave as before for a flag that is neither default nor disabled', () => {
    expect(isFeatureEnabledIn(['CUSTOM_FIELDS'], [], 'CUSTOM_FIELDS')).toBe(true);
    expect(isFeatureEnabledIn(['CUSTOM_FIELDS'], [], 'MERGE_USERS')).toBe(false);
    expect(isFeatureEnabledIn([FEATURE_FLAG_ALL], [], 'MERGE_USERS')).toBe(true);
    expect(isFeatureEnabledIn([], [], 'MERGE_USERS')).toBe(false);
  });
});
