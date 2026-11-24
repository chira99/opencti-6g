import jsonCanonicalize from 'canonicalize';
import { UnsupportedError } from '../../config/errors';

// RFC 8785 (JCS) canonical JSON. SSTIX uses it for two things: the input of every
// computed ID, and the stored form of a payload, so that two payloads with the same
// JSON value are the same string whatever the key order they arrived in.
export const canonicalJson = (value: unknown): string => {
  const canonical = jsonCanonicalize(value);
  if (canonical === undefined) {
    throw UnsupportedError('SSTIX value has no JSON representation');
  }
  return canonical;
};

// True when two values are the same JSON value, whatever their key order
export const isSameJsonValue = (left: unknown, right: unknown): boolean => {
  return canonicalJson(left) === canonicalJson(right);
};
