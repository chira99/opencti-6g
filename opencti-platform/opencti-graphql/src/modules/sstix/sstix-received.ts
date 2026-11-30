import { STIX_EXT_SSTIX_E01 } from './sstix-constants';

// The identity recipes of an E01 note use its created_by_ref and its object_refs as the
// producer sent them. A bundle splitter removes the references it cannot order (unknown
// types, objects missing from the bundle, circular references) before the note is
// imported, so both splitters, this platform's and pycti's, first copy the two values
// into one transport property of the note. pycti reads it when it imports the note and
// sends the values as x_sstix_created_by_ref and x_sstix_object_refs.
//
// The property name has no "x_" prefix and no "_ref" or "_refs" suffix on purpose: such
// properties are read as custom fields or rewritten as references.
// The same rule is in pycti/utils/sstix.py (capture_sstix_received).
export const SSTIX_RECEIVED_KEY = 'sstix_received';

const STIX_TYPE_NOTE = 'note';

// Copies created_by_ref and object_refs of an E01 note into the transport property.
// The first captured value is kept, so a note that is split twice keeps the references
// of the first pass. Any other object is left untouched.
export const captureSstixReceived = (stixObject: Record<string, any>): void => {
  if (stixObject.type !== STIX_TYPE_NOTE || stixObject.extensions?.[STIX_EXT_SSTIX_E01] === undefined || stixObject.extensions?.[STIX_EXT_SSTIX_E01] === null) {
    return;
  }
  const existing = stixObject[SSTIX_RECEIVED_KEY];
  if (existing !== null && typeof existing === 'object' && !Array.isArray(existing)) {
    return;
  }
  const received: { created_by_ref?: string; object_refs?: string[] } = {};
  if (stixObject.created_by_ref !== undefined && stixObject.created_by_ref !== null) {
    received.created_by_ref = stixObject.created_by_ref;
  }
  if (Array.isArray(stixObject.object_refs)) {
    received.object_refs = [...stixObject.object_refs];
  }
  stixObject[SSTIX_RECEIVED_KEY] = received;
};
