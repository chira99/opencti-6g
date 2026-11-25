import { v4 as uuidv4 } from 'uuid';
import { isFeatureEnabled, logApp, SSTIX_FEATURE_FLAG } from '../../config/conf';
import { error, FunctionalError, UnsupportedError } from '../../config/errors';
import { ENTITY_TYPE_IDENTITY_INDIVIDUAL, ENTITY_TYPE_IDENTITY_SECTOR, ENTITY_TYPE_IDENTITY_SYSTEM, ENTITY_TYPE_INFRASTRUCTURE } from '../../schema/stixDomainObject';
import type { AuthContext, AuthUser } from '../../types/user';
import { now } from '../../utils/format';
import { ENTITY_TYPE_IDENTITY_ORGANIZATION } from '../organization/organization-types';
import { canonicalJson } from './sstix-canonical';
import { computeResourceIds, deriveE02Attributes, mergeE02Payloads, type SstixE02Conflict, type SstixE02Payload } from './sstix-e02';
import { assertSstixPayload } from './sstix-validation';

// Write path of SSTIX carriers: how an incoming E02 payload becomes stored attributes
// and identifiers. Three entry points are called from the platform's own code:
//   prepareSstixCreateInput - on every creation, before the platform looks for an existing object
//   assertSstixSingleMatch  - when existing objects were found, before the platform merges anything
//   prepareSstixUpsertPatch - when the incoming object is applied to one existing object
// An input without SSTIX content goes through all three unchanged.

export const SSTIX_ID_ATTRIBUTE = 'x_sstix_id';
export const SSTIX_E02_ATTRIBUTE = 'x_sstix_e02';
export const SSTIX_PRODUCER_MODIFIED_ATTRIBUTE = 'x_sstix_producer_modified';

export const SSTIX_RESOURCE_BINDING_CONFLICT = 'SSTIX_RESOURCE_BINDING_CONFLICT';
export const SSTIX_FIELD_CONFLICT = 'SSTIX_FIELD_CONFLICT';

const STIX_TYPE_INFRASTRUCTURE = 'infrastructure';
const STIX_TYPE_IDENTITY = 'identity';

// Entity types that can carry E02, with their STIX type
export const SSTIX_E02_ENTITY_TYPES: Record<string, string> = {
  [ENTITY_TYPE_INFRASTRUCTURE]: STIX_TYPE_INFRASTRUCTURE,
  [ENTITY_TYPE_IDENTITY_INDIVIDUAL]: STIX_TYPE_IDENTITY,
  [ENTITY_TYPE_IDENTITY_ORGANIZATION]: STIX_TYPE_IDENTITY,
  [ENTITY_TYPE_IDENTITY_SECTOR]: STIX_TYPE_IDENTITY,
  [ENTITY_TYPE_IDENTITY_SYSTEM]: STIX_TYPE_IDENTITY,
};

const MAX_WORK_MESSAGES = 100;

const hasValue = (value: unknown): boolean => value !== undefined && value !== null && value !== '';

export const hasSstixContent = (input: Record<string, any> | undefined | null): boolean => {
  return hasValue(input?.[SSTIX_E02_ATTRIBUTE]);
};

const readE02Payload = (raw: unknown): SstixE02Payload => {
  if (typeof raw !== 'string') {
    return raw as SstixE02Payload;
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw FunctionalError('SSTIX E02 payload is not valid JSON');
  }
};

const toTime = (value: unknown): number | undefined => {
  if (!hasValue(value)) {
    return undefined;
  }
  const time = new Date(value as string | Date).getTime();
  return Number.isNaN(time) ? undefined : time;
};

// Creation. Validates the payload, stores it in canonical form, derives the search
// attributes and computes the identifiers:
// - one ID per eligible scoped identifier; the first in canonical order is the main ID
// - the main ID is stored in x_sstix_id and given to the platform as standard_id
// - the other IDs are added to x_opencti_stix_ids, which the platform searches when it
//   looks for an existing object, together with the ID the object arrived with
// - without an eligible identifier the object keeps the ID it arrived with
export const prepareSstixCreateInput = (type: string, input: Record<string, any>): Record<string, any> => {
  if (!hasSstixContent(input)) {
    return input;
  }
  if (!isFeatureEnabled(SSTIX_FEATURE_FLAG)) {
    throw UnsupportedError('Feature is disabled', { flag: SSTIX_FEATURE_FLAG });
  }
  const stixType = SSTIX_E02_ENTITY_TYPES[type];
  if (!stixType) {
    throw FunctionalError('SSTIX E02 payload is not supported on this type', { type });
  }
  const payload = readE02Payload(input[SSTIX_E02_ATTRIBUTE]);
  assertSstixPayload('E02', payload);
  const ids = computeResourceIds(stixType, payload);
  // An ID supplied by the platform itself (a restored or synchronised object) is kept when it is one of the computed IDs
  const supplied = input[SSTIX_ID_ATTRIBUTE];
  let mainId: string;
  if (ids.length > 0) {
    mainId = ids.includes(supplied) ? supplied : ids[0];
  } else if (hasValue(supplied)) {
    mainId = supplied;
  } else {
    mainId = hasValue(input.stix_id) ? String(input.stix_id).toLowerCase() : `${stixType}--${uuidv4()}`;
  }
  const alternativeIds = ids.filter((id) => id !== mainId);
  const prepared: Record<string, any> = {
    ...input,
    ...deriveE02Attributes(payload),
    [SSTIX_E02_ATTRIBUTE]: canonicalJson(payload),
    [SSTIX_ID_ATTRIBUTE]: mainId,
    standard_id: mainId,
    x_opencti_stix_ids: [...new Set([...(input.x_opencti_stix_ids ?? []), ...alternativeIds])],
  };
  if (hasValue(input.modified)) {
    prepared[SSTIX_PRODUCER_MODIFIED_ATTRIBUTE] = input.modified;
  } else {
    delete prepared[SSTIX_PRODUCER_MODIFIED_ATTRIBUTE];
  }
  return prepared;
};

// An incoming resource that matches two or more stored objects would join them. SSTIX
// never merges resources on one description: the incoming object is rejected and the
// stored objects are left as they are.
export const assertSstixSingleMatch = (input: Record<string, any>, matches: Array<{ internal_id: string; standard_id: string }>): void => {
  if (!hasSstixContent(input) || matches.length < 2) {
    return;
  }
  const matchingIds = matches.map((match) => match.standard_id);
  const incomingId = input.stix_id ?? input[SSTIX_ID_ATTRIBUTE];
  const message = `${SSTIX_RESOURCE_BINDING_CONFLICT}: incoming resource ${incomingId} matches ${matches.length} stored objects (${matchingIds.join(', ')}). `
    + 'Nothing was merged and no stored object was changed.';
  throw error(SSTIX_RESOURCE_BINDING_CONFLICT, message, {
    http_status: 400,
    genre: 'BUSINESS',
    incoming_id: incomingId,
    matching_ids: matchingIds,
    matching_internal_ids: matches.map((match) => match.internal_id),
  });
};

// Writes one line into the messages of a work. Held in an object so that a test can
// replace it: the real one needs the database.
export const sstixWorkMessages = {
  append: async (context: AuthContext, user: AuthUser, workId: string, message: string): Promise<void> => {
    // Loaded on demand: these modules import the write path, which imports this file
    const { loadWorkById } = await import('../../domain/work');
    const { elUpdate } = await import('../../database/engine');
    const work = await loadWorkById(context, user, workId);
    if (work) {
      const source = `if (ctx._source.messages == null) { ctx._source.messages = []; }
        if (ctx._source.messages.length < ${MAX_WORK_MESSAGES}) { ctx._source.messages.add(["timestamp": params.now, "message": params.message]); }`;
      await elUpdate(context, work._index, workId, { script: { source, lang: 'painless', params: { now: now(), message } } });
    }
  },
};

// Adds a line to the messages of the work that is importing the object. Reporting must
// never fail an import, so every problem here ends in a log line.
const reportSstixWorkMessage = async (context: AuthContext, user: AuthUser, message: string): Promise<void> => {
  logApp.warn(`[SSTIX] ${message}`, { work_id: context.workId });
  if (!context.workId) {
    return;
  }
  try {
    await sstixWorkMessages.append(context, user, context.workId, message);
  } catch (e) {
    logApp.warn('[SSTIX] Cannot add a message to the work', { work_id: context.workId, cause: e });
  }
};

const describeConflict = (resourceId: string, incomingId: unknown, conflict: SstixE02Conflict): string => {
  return `${SSTIX_FIELD_CONFLICT}: resource ${resourceId} keeps its stored ${conflict.field} ${JSON.stringify(conflict.stored)}; `
    + `incoming object ${incomingId} has ${JSON.stringify(conflict.incoming)}, which was not applied.`;
};

// Upsert into one existing object.
// - The stored main ID never changes. A stored object without SSTIX content takes the
//   computed ID and keeps its previous ID as an alias.
// - Scoped identifiers are merged as a union; a stored entry is replaced only by a
//   version that is not older, from a source the platform would let update the object.
// - Every other payload property keeps its stored value; a difference is reported.
// - Every computed ID of the merged payload, except the main one, becomes an alias.
export const prepareSstixUpsertPatch = async (
  context: AuthContext,
  user: AuthUser,
  resolvedElement: Record<string, any>,
  type: string,
  updatePatch: Record<string, any>,
  confidenceForUpsert: { isConfidenceMatch: boolean },
): Promise<Record<string, any>> => {
  if (!hasSstixContent(updatePatch)) {
    return updatePatch;
  }
  const stixType = SSTIX_E02_ENTITY_TYPES[type];
  const patch: Record<string, any> = { ...updatePatch };
  // The platform must not move the standard ID to the one computed for the incoming object alone
  delete patch.standard_id;
  const incoming = readE02Payload(patch[SSTIX_E02_ATTRIBUTE]);
  const incomingTime = toTime(patch[SSTIX_PRODUCER_MODIFIED_ATTRIBUTE]);
  const storedTime = toTime(resolvedElement[SSTIX_PRODUCER_MODIFIED_ATTRIBUTE]);
  let merged = incoming;
  if (hasSstixContent(resolvedElement)) {
    const stored = readE02Payload(resolvedElement[SSTIX_E02_ATTRIBUTE]);
    const incomingIsNotOlder = incomingTime === undefined || storedTime === undefined || incomingTime >= storedTime;
    const result = mergeE02Payloads(stored, incoming, incomingIsNotOlder && confidenceForUpsert.isConfidenceMatch);
    merged = result.payload;
    if (result.changed) {
      assertSstixPayload('E02', merged);
    }
    for (let index = 0; index < result.conflicts.length; index += 1) {
      await reportSstixWorkMessage(context, user, describeConflict(resolvedElement.standard_id, updatePatch.stix_id, result.conflicts[index]));
    }
  }
  // The producer's time only moves forward
  if (incomingTime === undefined || (storedTime !== undefined && incomingTime <= storedTime)) {
    delete patch[SSTIX_PRODUCER_MODIFIED_ATTRIBUTE];
  }
  const aliasIds = [...(patch.x_opencti_stix_ids ?? []), ...computeResourceIds(stixType, merged)];
  let mainId = resolvedElement[SSTIX_ID_ATTRIBUTE];
  if (hasValue(mainId)) {
    delete patch[SSTIX_ID_ATTRIBUTE];
  } else {
    // A plain object gains SSTIX content: x_sstix_id goes from empty to the computed value
    mainId = patch[SSTIX_ID_ATTRIBUTE];
    aliasIds.push(resolvedElement.standard_id);
  }
  patch[SSTIX_E02_ATTRIBUTE] = canonicalJson(merged);
  Object.assign(patch, deriveE02Attributes(merged));
  const stixIds = [...new Set(aliasIds)].filter((id) => id !== mainId);
  if (stixIds.length > 0) {
    patch.x_opencti_stix_ids = stixIds;
  } else {
    delete patch.x_opencti_stix_ids;
  }
  return patch;
};
