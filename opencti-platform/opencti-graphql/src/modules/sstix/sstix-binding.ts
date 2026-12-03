import { createHash } from 'node:crypto';
import { logApp } from '../../config/conf';
import type { AuthContext, AuthUser } from '../../types/user';
import { now } from '../../utils/format';
import { ENTITY_TYPE_SSTIX_UNRESOLVED_BINDING, hasValue, SSTIX_ID_ATTRIBUTE } from './sstix-names';

// The unresolved binding record.
//
// An incoming object can match two or more stored objects: by the ID it arrives with, by
// an ID computed for it, or by a key the platform uses for its type (a name, an alias).
// When SSTIX content is involved the platform does not merge them (sstix-carrier.ts,
// resolveSstixMatches). What it met is written down here, so that somebody can decide:
// the incoming object, every stored object it matched and how, and what was done.
//
// One record per pair: its ID is computed from the incoming ID, the incoming type and the
// sorted internal IDs of the matched objects. The same incoming object matching the same
// stored objects again only moves "last seen" and the count.
//
// The record is an internal object. It is never on a stream and is left out of an exchange
// bundle (sstix-export.ts); the platform's own "stix" query gives its ID and type, as for
// any internal object, and none of its content. Its attributes exist only with the SSTIX
// flag on. It holds IDs as text: it can outlive an object it names, and nothing removes it
// when the matched objects are merged or deleted.

// Storage attributes of the record (registered in sstix.ts)
export const SSTIX_BINDING_KEY_ATTRIBUTE = 'sstix_binding_key';
export const SSTIX_BINDING_INCOMING_ID_ATTRIBUTE = 'sstix_incoming_id';
export const SSTIX_BINDING_INCOMING_TYPE_ATTRIBUTE = 'sstix_incoming_type';
export const SSTIX_BINDING_MATCHES_ATTRIBUTE = 'sstix_matches';
export const SSTIX_BINDING_OUTCOME_ATTRIBUTE = 'sstix_outcome';
export const SSTIX_BINDING_FIRST_SEEN_ATTRIBUTE = 'sstix_first_seen';
export const SSTIX_BINDING_LAST_SEEN_ATTRIBUTE = 'sstix_last_seen';
export const SSTIX_BINDING_SEEN_COUNT_ATTRIBUTE = 'sstix_seen_count';

// What was done with the incoming object: this value, or the name of the error it was refused with
export const SSTIX_BINDING_PLAIN_COPY = 'applied-as-plain-copy';

// How a stored object was found for the incoming one
export type SstixBindingMatchedBy = 'incoming-id' | 'computed-id' | 'platform-key';

export interface SstixBindingMatch {
  internal_id: string;
  standard_id: string;
  matched_by: SstixBindingMatchedBy;
  carries_sstix: boolean;
}

export interface SstixBinding {
  incoming_id: string | undefined;
  incoming_type: string;
  matches: SstixBindingMatch[];
  outcome: string;
}

const knownIds = (stored: Record<string, any>): string[] => [stored.standard_id, ...(stored.x_opencti_stix_ids ?? [])];

// True when the stored object knows the ID: as its own, or as one it was known by before
export const knowsSstixId = (stored: Record<string, any>, id: unknown): boolean => {
  return hasValue(id) && knownIds(stored).includes(String(id));
};

// The incoming object and the stored objects it matched, without the outcome.
// incomingIds: the IDs the object arrived with. computedIds: the IDs the platform computed
// for it (its standard ID and, for an SSTIX resource, one ID per eligible identifier).
export const describeSstixBinding = (
  input: Record<string, any>,
  matches: Array<Record<string, any>>,
  incomingIds: unknown[],
  computedIds: unknown[],
): Omit<SstixBinding, 'outcome'> => {
  const texts = (ids: unknown[]): string[] => ids.filter((id) => hasValue(id)).map((id) => String(id));
  const incoming = texts(incomingIds);
  const computed = texts(computedIds);
  return {
    incoming_id: hasValue(input.stix_id) ? String(input.stix_id) : undefined,
    incoming_type: matches[0]?.entity_type,
    matches: matches.map((match) => {
      let matchedBy: SstixBindingMatchedBy = 'platform-key';
      if (incoming.some((id) => knownIds(match).includes(id))) {
        matchedBy = 'incoming-id';
      } else if (computed.some((id) => knownIds(match).includes(id))) {
        matchedBy = 'computed-id';
      }
      return {
        internal_id: match.internal_id,
        standard_id: match.standard_id,
        matched_by: matchedBy,
        carries_sstix: hasValue(match[SSTIX_ID_ATTRIBUTE]),
      };
    }),
  };
};

export const sstixBindingKey = (binding: Omit<SstixBinding, 'outcome'>): string => {
  const matched = binding.matches.map((match) => match.internal_id).sort();
  return createHash('sha256').update(JSON.stringify([binding.incoming_id ?? null, binding.incoming_type, matched])).digest('hex');
};

// Writes the record. Held in an object so that a test can replace it: the real one needs the database.
export const sstixBindingStore = {
  record: async (context: AuthContext, user: AuthUser, binding: SstixBinding): Promise<string> => {
    // Loaded on demand: these modules import the write path, which imports this file
    const { createEntity, patchAttribute } = await import('../../database/middleware');
    const { internalLoadById } = await import('../../database/middleware-loader');
    const { generateStandardId } = await import('../../schema/identifier');
    const key = sstixBindingKey(binding);
    const standardId: string = generateStandardId(ENTITY_TYPE_SSTIX_UNRESOLVED_BINDING, { [SSTIX_BINDING_KEY_ATTRIBUTE]: key });
    const seenAt = now();
    const stored = await internalLoadById(context, user, standardId, { type: ENTITY_TYPE_SSTIX_UNRESOLVED_BINDING }) as Record<string, any> | undefined;
    if (stored) {
      await patchAttribute(context, user, stored.internal_id, ENTITY_TYPE_SSTIX_UNRESOLVED_BINDING, {
        [SSTIX_BINDING_OUTCOME_ATTRIBUTE]: binding.outcome,
        [SSTIX_BINDING_LAST_SEEN_ATTRIBUTE]: seenAt,
        [SSTIX_BINDING_SEEN_COUNT_ATTRIBUTE]: (stored[SSTIX_BINDING_SEEN_COUNT_ATTRIBUTE] ?? 1) + 1,
      });
    } else {
      await createEntity(context, user, {
        [SSTIX_BINDING_KEY_ATTRIBUTE]: key,
        [SSTIX_BINDING_INCOMING_ID_ATTRIBUTE]: binding.incoming_id,
        [SSTIX_BINDING_INCOMING_TYPE_ATTRIBUTE]: binding.incoming_type,
        [SSTIX_BINDING_MATCHES_ATTRIBUTE]: JSON.stringify(binding.matches),
        [SSTIX_BINDING_OUTCOME_ATTRIBUTE]: binding.outcome,
        [SSTIX_BINDING_FIRST_SEEN_ATTRIBUTE]: seenAt,
        [SSTIX_BINDING_LAST_SEEN_ATTRIBUTE]: seenAt,
        [SSTIX_BINDING_SEEN_COUNT_ATTRIBUTE]: 1,
      }, ENTITY_TYPE_SSTIX_UNRESOLVED_BINDING);
    }
    return standardId;
  },
};

// Stores the record and returns its ID. A record that cannot be written never fails or
// changes what happens to the incoming object: the problem ends in a log line.
export const recordSstixBinding = async (context: AuthContext, user: AuthUser, binding: SstixBinding): Promise<string | undefined> => {
  try {
    return await sstixBindingStore.record(context, user, binding);
  } catch (err) {
    logApp.warn('[SSTIX] The unresolved binding could not be recorded', { incoming_id: binding.incoming_id, outcome: binding.outcome, cause: err });
    return undefined;
  }
};
