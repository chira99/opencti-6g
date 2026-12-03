import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ENTITY_TYPE_CONTAINER_NOTE, ENTITY_TYPE_INFRASTRUCTURE } from '../../../../src/schema/stixDomainObject';
import { sstixBindingStore } from '../../../../src/modules/sstix/sstix-binding';
import { prepareSstixCreateInput, prepareSstixUpsertPatch, resolveSstixMatches, SSTIX_OBSERVATION_CONFLICT, sstixWorkMessages } from '../../../../src/modules/sstix/sstix-carrier';
import { canonicalJson } from '../../../../src/modules/sstix/sstix-canonical';
import { STIX_EXT_SSTIX_E01, STIX_EXT_SSTIX_E02, STIX_TYPE_SSTIX_OBSERVATION } from '../../../../src/modules/sstix/sstix-constants';
import { computeNoteId } from '../../../../src/modules/sstix/sstix-e01';
import { sstixReferencesOf } from '../../../../src/modules/sstix/sstix-loader';
import { ENTITY_TYPE_SSTIX_OBSERVATION } from '../../../../src/modules/sstix/sstix-names';
import { applySstixReferences } from '../../../../src/modules/sstix/sstix-references';
import { isSameAfterResolution, isSameSstixVersion, resolveSstixVersionReferences, sstixVersionLookup } from '../../../../src/modules/sstix/sstix-same-version';
import type { AuthContext, AuthUser } from '../../../../src/types/user';
import { e02PayloadOf, loadSstixFixture, noteInputOf, type StixLikeObject } from './sstix-test-utils';

// Step 7: an incoming object is the stored version when it equals the stored one after
// every reference on both sides is replaced by the object it names. What a platform
// exports of a stored object, with each reference written as its own ID of the target,
// must change nothing when it comes back.

// The flag is read from the configuration when the platform starts. The tests switch it here.
const flag = vi.hoisted(() => ({ enabled: true }));
vi.mock('../../../../src/config/conf', async (importOriginal) => {
  const original = await importOriginal<any>();
  return {
    ...original,
    isFeatureEnabled: (feature: string) => (feature === original.SSTIX_FEATURE_FLAG ? flag.enabled : original.isFeatureEnabled(feature)),
  };
});

const context = { workId: 'work_test' } as unknown as AuthContext;
const user = { id: 'user' } as unknown as AuthUser;
const NOTE = ENTITY_TYPE_CONTAINER_NOTE;
const MATCH = { isConfidenceMatch: true };
const rrc = loadSstixFixture('rrc-storm');

// The ID a platform gives the target of a reference: another ID than the producer's
const platformIdOf = (reference: string) => `${reference.split('--')[0]}--${createHash('sha256').update(reference).digest('hex').slice(0, 8)}-0000-5000-8000-000000000000`;
// The platform knows each target by the producer's ID and by its own
const lookupOf = (refs: Record<string, string>) => async (_context: AuthContext, _user: AuthUser, asked: string[]) => {
  const own = new Set(Object.values(refs));
  const answer: Record<string, string> = {};
  asked.forEach((reference) => {
    if (refs[reference] !== undefined) {
      answer[reference] = refs[reference];
    } else if (own.has(reference)) {
      answer[reference] = reference;
    }
  });
  return answer;
};
const refsOf = (stored: Record<string, any>): Record<string, string> => {
  return Object.fromEntries([...sstixReferencesOf(stored)].map((reference) => [reference, platformIdOf(reference)]));
};

let lookup: ReturnType<typeof vi.spyOn>;
let messages: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  lookup = vi.spyOn(sstixVersionLookup, 'resolve').mockResolvedValue({});
  messages = vi.spyOn(sstixWorkMessages, 'append').mockResolvedValue(undefined);
  vi.spyOn(sstixBindingStore, 'record').mockResolvedValue('sstixunresolvedbinding--test');
});
afterEach(() => {
  flag.enabled = true;
  vi.restoreAllMocks();
});

describe('SSTIX same version: the comparison', () => {
  const A = 'infrastructure--0cac7f8f-f155-41bf-a963-049c8eeca4e6';
  const B = 'note--6b89b91d-750e-4994-9b91-f0e57a8afdf7';
  const refs = { [A]: platformIdOf(A), [platformIdOf(A)]: platformIdOf(A) };

  it('should take two values for the same when their references name the same stored objects', () => {
    const left = { evidence_ref: A, weight: 1, parts: [{ target_ref: A }] };
    const right = { evidence_ref: platformIdOf(A), weight: 1, parts: [{ target_ref: platformIdOf(A) }] };
    expect(isSameAfterResolution(left, right, refs)).toBe(true);
    expect(isSameAfterResolution(left, { ...right, weight: 2 }, refs)).toBe(false);
    expect(isSameAfterResolution([A, B], [platformIdOf(A), B], refs)).toBe(true);
    expect(isSameAfterResolution([A, B], [B, platformIdOf(A)], refs)).toBe(false);
  });

  it('should compare a reference that names no stored object as text', () => {
    expect(isSameAfterResolution({ target_ref: B }, { target_ref: B }, refs)).toBe(true);
    expect(isSameAfterResolution({ target_ref: B }, { target_ref: platformIdOf(B) }, refs)).toBe(false);
    expect(isSameAfterResolution(undefined, null, refs)).toBe(true);
  });

  it('should read nothing under a property that an ID is computed from as a reference', () => {
    const left = { record_key: { record_locator: A }, source_key: A };
    expect(isSameAfterResolution(left, { record_key: { record_locator: platformIdOf(A) }, source_key: A }, refs)).toBe(false);
    expect(isSameAfterResolution(left, { record_key: { record_locator: A }, source_key: platformIdOf(A) }, refs)).toBe(false);
  });

  it('should look every reference of all values up once, and not search without a reference', async () => {
    lookup.mockImplementation(lookupOf({ [A]: platformIdOf(A) }));
    const found = await resolveSstixVersionReferences(context, user, [{ target_ref: A, list: [B] }, [platformIdOf(A)], 'text', 3]);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect([...lookup.mock.calls[0][2]].sort()).toEqual([A, B, platformIdOf(A)].sort());
    expect(found).toEqual({ [A]: platformIdOf(A), [platformIdOf(A)]: platformIdOf(A) });
    lookup.mockClear();
    expect(await resolveSstixVersionReferences(context, user, [{ name: 'no reference' }, []])).toEqual({});
    expect(lookup).not.toHaveBeenCalled();
  });

  it('should not search for values that are equal as text', async () => {
    expect(await isSameSstixVersion(context, user, [[{ target_ref: A }, { target_ref: A }], [[B], [B]]])).toBe(true);
    expect(lookup).not.toHaveBeenCalled();
    lookup.mockImplementation(lookupOf({ [A]: platformIdOf(A) }));
    expect(await isSameSstixVersion(context, user, [[{ target_ref: A }, { target_ref: platformIdOf(A) }], [[A], [platformIdOf(A)]]])).toBe(true);
    expect(await isSameSstixVersion(context, user, [[{ target_ref: A }, { target_ref: platformIdOf(A) }], [[A], []]])).toBe(false);
    expect(lookup).toHaveBeenCalledTimes(2);
  });
});

describe('SSTIX same version: an exported E01 note comes back', () => {
  const object = rrc.find((candidate) => candidate.extensions?.[STIX_EXT_SSTIX_E01]?.assertion !== undefined && (candidate.object_refs ?? []).length >= 3) as StixLikeObject;
  const stored = { ...prepareSstixCreateInput(NOTE, noteInputOf(object)), internal_id: 'internal-note', entity_type: NOTE, 'created-by': 'internal-producer' } as Record<string, any>;
  const refs = refsOf(stored);
  // What the platform exports of the stored note: every reference as its own ID of the target
  const exported = (more: Record<string, any> = {}): StixLikeObject => ({
    ...object,
    object_refs: (object.object_refs as string[]).map((reference) => refs[reference]),
    extensions: { [STIX_EXT_SSTIX_E01]: applySstixReferences(object.extensions[STIX_EXT_SSTIX_E01], refs) },
    ...more,
  });
  const patchOf = (incoming: StixLikeObject, more: Record<string, any> = {}): Record<string, any> => ({
    ...prepareSstixCreateInput(NOTE, noteInputOf(incoming)),
    createdBy: { internal_id: 'internal-producer' },
    objects: [{ internal_id: 'internal-object-1' }, { internal_id: 'internal-added-on-the-other-platform' }],
    objectLabel: [{ internal_id: 'internal-label' }],
    ...more,
  });
  const versionKeys = ['content', 'x_sstix_e01', 'x_sstix_e01_kind', 'x_sstix_assertion_kind', 'x_sstix_object_refs', 'x_sstix_producer_modified'];

  it('should have references in the payload and in object_refs, all written another way in the export', () => {
    expect(Object.keys(refs).length).toBeGreaterThan(3);
    const incoming = patchOf(exported());
    expect(incoming.x_sstix_e01).not.toEqual(stored.x_sstix_e01);
    expect(incoming.x_sstix_object_refs).not.toEqual(stored.x_sstix_object_refs);
  });

  it('should apply nothing of it: no payload, no content, no list of the producer, no producer time', async () => {
    lookup.mockImplementation(lookupOf(refs));
    const result = await prepareSstixUpsertPatch(context, user, stored, NOTE, patchOf(exported()), MATCH);
    versionKeys.forEach((key) => expect(key in result, key).toBe(false));
    expect('x_sstix_id' in result).toBe(false);
    expect('standard_id' in result).toBe(false);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(messages).not.toHaveBeenCalled();
  });

  it('should keep the links in the patch, so that a link added on another platform is added here', async () => {
    lookup.mockImplementation(lookupOf(refs));
    const patch = patchOf(exported());
    const result = await prepareSstixUpsertPatch(context, user, stored, NOTE, patch, MATCH);
    expect(result.objects).toEqual(patch.objects);
    expect(result.objectLabel).toEqual(patch.objectLabel);
  });

  it('should not keep the hash of the rewritten copy as an alias', async () => {
    lookup.mockImplementation(lookupOf(refs));
    const incoming = exported();
    const hash = computeNoteId(incoming.extensions[STIX_EXT_SSTIX_E01], { created_by_ref: incoming.created_by_ref, content: incoming.content, object_refs: incoming.object_refs });
    const patch = patchOf(incoming);
    expect(hash).not.toEqual(stored.standard_id);
    const result = await prepareSstixUpsertPatch(context, user, stored, NOTE, patch, MATCH);
    expect(result.x_opencti_stix_ids ?? []).not.toContain(hash);
  });

  it('should not keep the hash of a copy in which only created_by_ref is written another way', async () => {
    // An export names the producer by the platform's ID; the hash of a note covers created_by_ref
    const incoming: StixLikeObject = { ...object, created_by_ref: 'identity--00000000-0000-4000-8000-000000000001' };
    const hash = computeNoteId(incoming.extensions[STIX_EXT_SSTIX_E01], { created_by_ref: incoming.created_by_ref, content: incoming.content, object_refs: incoming.object_refs });
    expect(hash).not.toEqual(stored.standard_id);
    const result = await prepareSstixUpsertPatch(context, user, stored, NOTE, patchOf(incoming), MATCH);
    expect(result.x_opencti_stix_ids ?? []).not.toContain(hash);
    versionKeys.forEach((key) => expect(key in result, key).toBe(false));
    expect(lookup).not.toHaveBeenCalled();
    expect(messages).not.toHaveBeenCalled();
  });

  it('should keep the hash when created_by_ref names another producer', async () => {
    const incoming: StixLikeObject = { ...object, created_by_ref: 'identity--00000000-0000-4000-8000-000000000002' };
    const hash = computeNoteId(incoming.extensions[STIX_EXT_SSTIX_E01], { created_by_ref: incoming.created_by_ref, content: incoming.content, object_refs: incoming.object_refs });
    const patch = patchOf(incoming, { createdBy: { internal_id: 'internal-another-producer' } });
    const result = await prepareSstixUpsertPatch(context, user, stored, NOTE, patch, MATCH);
    expect(result.x_opencti_stix_ids).toContain(hash);
    expect('createdBy' in result).toBe(false);
  });

  it('should apply nothing when the same content arrives with a later modified of the producer', async () => {
    const later = { ...object, modified: '2027-01-01T00:00:00.000Z' };
    const result = await prepareSstixUpsertPatch(context, user, stored, NOTE, patchOf(later), MATCH);
    versionKeys.forEach((key) => expect(key in result, key).toBe(false));
    expect(lookup).not.toHaveBeenCalled();
    lookup.mockImplementation(lookupOf(refs));
    const exportedLater = await prepareSstixUpsertPatch(context, user, stored, NOTE, patchOf(exported({ modified: '2027-01-01T00:00:00.000Z' })), MATCH);
    expect('x_sstix_producer_modified' in exportedLater).toBe(false);
  });

  it('should take other content for a version even when its references resolve', async () => {
    lookup.mockImplementation(lookupOf(refs));
    const shorter = exported({ object_refs: (object.object_refs as string[]).slice(1).map((reference) => refs[reference]) });
    const result = await prepareSstixUpsertPatch(context, user, stored, NOTE, patchOf(shorter), MATCH);
    expect(result.x_sstix_object_refs).toEqual(shorter.object_refs);
    expect(result.x_sstix_e01).toEqual(canonicalJson(shorter.extensions[STIX_EXT_SSTIX_E01]));
    const otherText = await prepareSstixUpsertPatch(context, user, stored, NOTE, patchOf(exported({ content: `${object.content} changed` })), MATCH);
    expect(otherText.content).toEqual(`${object.content} changed`);
  });

  it('should take the export for another version when the platform does not hold the targets', async () => {
    // The lookup finds nothing: every reference is compared as text
    const result = await prepareSstixUpsertPatch(context, user, stored, NOTE, patchOf(exported()), MATCH);
    expect(result.x_sstix_e01).toEqual(canonicalJson(exported().extensions[STIX_EXT_SSTIX_E01]));
  });
});

describe('SSTIX same version: an exported E02 resource comes back', () => {
  const carriers = rrc.filter((candidate) => candidate.type === 'infrastructure' && candidate.extensions?.[STIX_EXT_SSTIX_E02]);
  const inputOf = (object: StixLikeObject) => ({ stix_id: object.id, name: object.name, created: object.created, modified: object.modified, x_sstix_e02: e02PayloadOf(object) });
  const storedOf = (object: StixLikeObject) => ({
    ...prepareSstixCreateInput(ENTITY_TYPE_INFRASTRUCTURE, inputOf(object)),
    internal_id: 'internal-resource',
    entity_type: ENTITY_TYPE_INFRASTRUCTURE,
  }) as Record<string, any>;
  const object = carriers.find((candidate) => sstixReferencesOf(storedOf(candidate)).size > 0) as StixLikeObject;

  it('should have a packaged resource with a reference inside its payload', () => {
    expect(object).toBeDefined();
  });

  it('should change nothing: the stored payload, no producer time, no message', async () => {
    const stored = storedOf(object);
    const refs = refsOf(stored);
    lookup.mockImplementation(lookupOf(refs));
    const exported = { ...object, modified: '2027-01-01T00:00:00.000Z', extensions: { [STIX_EXT_SSTIX_E02]: applySstixReferences(object.extensions[STIX_EXT_SSTIX_E02], refs) } };
    const patch = prepareSstixCreateInput(ENTITY_TYPE_INFRASTRUCTURE, inputOf(exported));
    expect(patch.x_sstix_e02).not.toEqual(stored.x_sstix_e02);
    const result = await prepareSstixUpsertPatch(context, user, stored, ENTITY_TYPE_INFRASTRUCTURE, patch, MATCH);
    expect(result.x_sstix_e02).toEqual(stored.x_sstix_e02);
    expect('x_sstix_producer_modified' in result).toBe(false);
    expect('x_sstix_id' in result).toBe(false);
    expect(messages).not.toHaveBeenCalled();
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it('should add a new identifier and leave the rewritten ones as they are stored', async () => {
    const stored = storedOf(object);
    const refs = refsOf(stored);
    lookup.mockImplementation(lookupOf(refs));
    const payload: Record<string, any> = applySstixReferences(structuredClone(object.extensions[STIX_EXT_SSTIX_E02]), refs);
    const added = { ...structuredClone(payload.scoped_identifiers[0]), identifier_value: 'step7-added-identifier' };
    payload.scoped_identifiers.push(added);
    const patch = prepareSstixCreateInput(ENTITY_TYPE_INFRASTRUCTURE, inputOf({ ...object, extensions: { [STIX_EXT_SSTIX_E02]: payload } }));
    const result = await prepareSstixUpsertPatch(context, user, stored, ENTITY_TYPE_INFRASTRUCTURE, patch, MATCH);
    const storedPayload = JSON.parse(stored.x_sstix_e02);
    expect(JSON.parse(result.x_sstix_e02)).toEqual({ ...storedPayload, scoped_identifiers: [...storedPayload.scoped_identifiers, added] });
    expect(messages).not.toHaveBeenCalled();
  });

  it('should go on without a search when the incoming payload is the stored one as text', async () => {
    const stored = storedOf(object);
    const result = await prepareSstixUpsertPatch(context, user, stored, ENTITY_TYPE_INFRASTRUCTURE, prepareSstixCreateInput(ENTITY_TYPE_INFRASTRUCTURE, inputOf(object)), MATCH);
    expect(result.x_sstix_e02).toEqual(stored.x_sstix_e02);
    expect('x_sstix_producer_modified' in result).toBe(false);
    expect(lookup).not.toHaveBeenCalled();
  });
});

describe('SSTIX same version: an exported observation comes back', () => {
  const TYPE = ENTITY_TYPE_SSTIX_OBSERVATION;
  const storedOf = (object: StixLikeObject) => {
    const prepared = prepareSstixCreateInput(TYPE, { x_sstix_e03: structuredClone(object) });
    return { ...prepared, entity_type: TYPE, internal_id: `internal-${prepared.standard_id}` } as Record<string, any>;
  };
  const object = rrc.find((candidate) => candidate.type === STIX_TYPE_SSTIX_OBSERVATION && sstixReferencesOf(storedOf(candidate)).size > 0) as StixLikeObject;
  const stored = storedOf(object);
  const refs = refsOf(stored);
  const exported = (): StixLikeObject => applySstixReferences(structuredClone(object), refs);
  const incomingOf = (candidate: StixLikeObject) => prepareSstixCreateInput(TYPE, { x_sstix_e03: candidate });

  it('should keep its ID in the export and differ from the stored body as text', () => {
    expect(exported().id).toEqual(object.id);
    expect(incomingOf(exported()).x_sstix_e03).not.toEqual(stored.x_sstix_e03);
  });

  it('should be accepted as the stored observation', async () => {
    lookup.mockImplementation(lookupOf(refs));
    await expect(resolveSstixMatches(context, user, incomingOf(exported()), [stored])).resolves.toEqual([stored]);
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it('should still be refused with other content, naming only what differs after the references are resolved', async () => {
    lookup.mockImplementation(lookupOf(refs));
    const changed = exported();
    changed.defanged = true;
    const error = await resolveSstixMatches(context, user, incomingOf(changed), [stored]).then(() => undefined, (e) => e);
    expect(error?.extensions?.code).toEqual(SSTIX_OBSERVATION_CONFLICT);
    expect(error.extensions.data.differing_properties).toEqual(['defanged']);
  });

  it('should be refused when the platform does not hold the targets of its references', async () => {
    const error = await resolveSstixMatches(context, user, incomingOf(exported()), [stored]).then(() => undefined, (e) => e);
    expect(error?.extensions?.code).toEqual(SSTIX_OBSERVATION_CONFLICT);
    expect(error.extensions.data.differing_properties.length).toBeGreaterThan(0);
  });

  it('should not search for the same observation as text', async () => {
    await expect(resolveSstixMatches(context, user, incomingOf(structuredClone(object)), [stored])).resolves.toEqual([stored]);
    expect(lookup).not.toHaveBeenCalled();
  });
});
