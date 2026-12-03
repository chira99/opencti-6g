import type { AuthContext, AuthUser } from '../../types/user';
import { canonicalJson } from './sstix-canonical';
import { applySstixReferences, collectSstixReferences } from './sstix-references';

// "The same version after references are resolved".
//
// A platform exports a reference inside an SSTIX payload as its own ID of the target
// (sstix-export.ts). When such an export comes back, or reaches a platform that already
// holds the object, the payload differs from the stored one only in how its references
// are spelled. Compared as text it would count as other content: a Note or a resource
// would take it as a new version, and an observation would be refused.
//
// So two values are compared after every reference on both sides is replaced by the
// object it names on this platform. A reference that names no stored object, or more than
// one, stays as it is and is compared as text. Nothing under a property that an ID is
// computed from is read as a reference (sstix-references.ts).
//
// Limits. The answer depends on what is stored when the object arrives: a reference to an
// object that arrives later in the same bundle does not resolve yet. The lookup is made
// with the rights of the importing user. It costs one search per incoming SSTIX object
// that matches a stored one and is not equal to it as text.

// The lookup, held in an object so that a test can replace it: the real one needs the database
export const sstixVersionLookup = {
  resolve: async (context: AuthContext, user: AuthUser, references: string[]): Promise<Record<string, string>> => {
    // Loaded on demand: the loader imports the search engine, and this file is part of the write path
    const { resolveSstixReferences } = await import('./sstix-loader');
    return resolveSstixReferences(context, user, references);
  },
};

// One lookup for every reference found in the given values: reference -> the one stored object it names
export const resolveSstixVersionReferences = async (context: AuthContext, user: AuthUser, values: unknown[]): Promise<Record<string, string>> => {
  const found = new Set<string>();
  values.forEach((value) => collectSstixReferences(value, found));
  return found.size === 0 ? {} : sstixVersionLookup.resolve(context, user, [...found]);
};

const resolved = (value: unknown, refs: Record<string, string>): string => canonicalJson(applySstixReferences(value ?? null, refs));

// True when the two values are equal once each resolved reference is written the same way
export const isSameAfterResolution = (left: unknown, right: unknown, refs: Record<string, string>): boolean => {
  return resolved(left, refs) === resolved(right, refs);
};

// The whole comparison for pairs of values: equal as text, or equal after one lookup
export const isSameSstixVersion = async (context: AuthContext, user: AuthUser, pairs: [unknown, unknown][]): Promise<boolean> => {
  if (pairs.every(([left, right]) => canonicalJson(left ?? null) === canonicalJson(right ?? null))) {
    return true;
  }
  const refs = await resolveSstixVersionReferences(context, user, pairs.flat());
  return pairs.every(([left, right]) => isSameAfterResolution(left, right, refs));
};
