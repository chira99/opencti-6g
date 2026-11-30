import { isFeatureEnabled, SSTIX_FEATURE_FLAG } from '../../config/conf';
import { STIX_EXT_SSTIX_E01, STIX_EXT_SSTIX_E02 } from './sstix-constants';

// SSTIX entries to add to the "extensions" of an exported STIX 2.1 object.
// The stored payload is emitted as it is. The internal x_sstix_* attributes never
// appear on the wire: SSTIX content travels only inside its extension entry.
// Kept apart from the write path so the STIX converter imports as little as possible.
export const sstixStixExtensions = (instance: Record<string, any>): Record<string, unknown> => {
  if (!isFeatureEnabled(SSTIX_FEATURE_FLAG)) {
    return {};
  }
  const extensions: Record<string, unknown> = {};
  if (typeof instance.x_sstix_e02 === 'string' && instance.x_sstix_e02.length > 0) {
    extensions[STIX_EXT_SSTIX_E02] = JSON.parse(instance.x_sstix_e02);
  }
  if (typeof instance.x_sstix_e01 === 'string' && instance.x_sstix_e01.length > 0) {
    extensions[STIX_EXT_SSTIX_E01] = JSON.parse(instance.x_sstix_e01);
  }
  return extensions;
};
