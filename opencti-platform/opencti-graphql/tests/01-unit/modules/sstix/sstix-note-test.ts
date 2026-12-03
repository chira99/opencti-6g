import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ENTITY_TYPE_CONTAINER_NOTE, ENTITY_TYPE_CONTAINER_REPORT, ENTITY_TYPE_INFRASTRUCTURE } from '../../../../src/schema/stixDomainObject';
import { generateStandardId } from '../../../../src/schema/identifier';
import {
  prepareSstixCreateInput,
  prepareSstixUpsertPatch,
  resolveSstixMatches,
  SSTIX_E01_KIND_CONFLICT,
  SSTIX_FIELD_CONFLICT,
  SSTIX_NOTE_ID_CONFLICT,
  SSTIX_PLAIN_UPDATE_NOT_APPLIED,
  SSTIX_RECORD_KEY_CONFLICT,
  SSTIX_RESOURCE_BINDING_CONFLICT,
  SSTIX_VERSION_NOT_APPLIED,
  sstixWorkMessages,
} from '../../../../src/modules/sstix/sstix-carrier';
import { canonicalJson } from '../../../../src/modules/sstix/sstix-canonical';
import { STIX_EXT_SSTIX_E01 } from '../../../../src/modules/sstix/sstix-constants';
import { sstixStixExtensions } from '../../../../src/modules/sstix/sstix-export';
import { e01PayloadOf, e02PayloadOf, loadSstixE01Cases, loadSstixE02Cases, loadSstixFixture, noteInputOf, SSTIX_FIXTURE_NAMES } from './sstix-test-utils';
import { sstixBindingStore } from '../../../../src/modules/sstix/sstix-binding';
import { sstixVersionLookup } from '../../../../src/modules/sstix/sstix-same-version';

// The flag is read from the configuration when the platform starts. The tests switch it here.
const flag = vi.hoisted(() => ({ enabled: true }));
vi.mock('../../../../src/config/conf', async (importOriginal) => {
  const original = await importOriginal<any>();
  return {
    ...original,
    isFeatureEnabled: (feature: string) => (feature === original.SSTIX_FEATURE_FLAG ? flag.enabled : original.isFeatureEnabled(feature)),
  };
});

const reference = loadSstixE01Cases();
const { cases } = reference;
const NOTE = ENTITY_TYPE_CONTAINER_NOTE;
const ID_RECORD_A = cases['record-a'].computed_id as string;
const ID_V1 = cases['assessment-a-v1'].computed_id as string;
const ID_V2 = cases['assessment-a-v2'].computed_id as string;
const ID_V0 = cases['assessment-a-v0'].computed_id as string;

const inputOf = (name: string): Record<string, any> => noteInputOf(cases[name].object);
const prepared = (name: string) => prepareSstixCreateInput(NOTE, inputOf(name));
// A note as stored after its creation from that input, with its producer resolved
const storedFrom = (name: string, more: Record<string, any> = {}): Record<string, any> => {
  const input = prepared(name);
  return {
    ...input,
    standard_id: input.standard_id ?? `note--00000000-0000-5000-8000-${name.length.toString().padStart(12, '0')}`,
    internal_id: `internal-${name}`,
    entity_type: NOTE,
    'created-by': 'internal-producer',
    ...more,
  };
};
// What the platform hands to the upsert: the prepared input with its references resolved
const patchOf = (name: string, more: Record<string, any> = {}): Record<string, any> => ({
  ...prepared(name),
  createdBy: { internal_id: 'internal-producer' },
  objects: [{ internal_id: 'internal-object-1' }, { internal_id: 'internal-object-2' }],
  objectLabel: [{ internal_id: 'internal-label' }],
  objectMarking: [{ internal_id: 'internal-marking' }],
  externalReferences: [{ internal_id: 'internal-external-reference' }],
  ...more,
});

const context: any = { workId: 'work_test' };
const user: any = { id: 'user' };
const MATCH = { isConfidenceMatch: true };
const NO_MATCH = { isConfidenceMatch: false };

// The record of an unresolved binding and the lookup of references need the database: replaced here
const BINDING_RECORD_ID = 'sstixunresolvedbinding--00000000-0000-4000-8000-000000000001';
beforeEach(() => {
  vi.spyOn(sstixBindingStore, 'record').mockResolvedValue(BINDING_RECORD_ID);
  vi.spyOn(sstixVersionLookup, 'resolve').mockResolvedValue({});
});
// The error a promise is rejected with, undefined when it is fulfilled
const rejectionOf = (promise: Promise<unknown>): Promise<any> => promise.then(() => undefined, (e) => e);
const SSTIX_KEYS = (patch: Record<string, any>) => Object.keys(patch).filter((key) => key.startsWith('x_sstix_')).sort();
const spyOnMessages = () => vi.spyOn(sstixWorkMessages, 'append').mockResolvedValue(undefined);
const upsert = (stored: Record<string, any>, patch: Record<string, any>, confidence = MATCH, ctx = context) => {
  return prepareSstixUpsertPatch(ctx, user, stored, NOTE, patch, confidence);
};

afterEach(() => {
  flag.enabled = true;
  vi.restoreAllMocks();
});

describe('SSTIX note creation input', () => {
  it('should return a note without SSTIX content unchanged, whatever the flag', () => {
    const input = inputOf('plain-a');
    expect(input.x_sstix_e01).toBeUndefined();
    expect(prepareSstixCreateInput(NOTE, input)).toBe(input);
    flag.enabled = false;
    expect(prepareSstixCreateInput(NOTE, input)).toBe(input);
  });

  it('should keep the platform identity of a note without SSTIX content', () => {
    const input: Record<string, any> = { ...inputOf('plain-a'), attribute_abstract: undefined };
    const result = prepareSstixCreateInput(NOTE, input);
    expect(result.standard_id).toBeUndefined();
    expect(result.x_sstix_id).toBeUndefined();
    // content, created and abstract, as before
    expect(generateStandardId(NOTE, result)).toEqual(generateStandardId(NOTE, { content: input.content, created: input.created }));
  });

  it('should store a source record with its payload, its computed ID and what is derived from it', () => {
    const { object } = cases['record-a'];
    const result = prepared('record-a');
    expect(result.x_sstix_id).toEqual(ID_RECORD_A);
    expect(result.standard_id).toEqual(ID_RECORD_A);
    expect(generateStandardId(NOTE, result)).toEqual(ID_RECORD_A);
    expect(result.x_opencti_stix_ids).toEqual([]);
    expect(result.stix_id).toEqual(object.id);
    expect(result.x_sstix_e01).toEqual(canonicalJson(e01PayloadOf(object)));
    expect(result.x_sstix_e01_kind).toEqual('record');
    expect(result.x_sstix_evidence_kind).toEqual('direct-record');
    expect(result.x_sstix_record_locator).toEqual('/records/opencti-step-3/a');
    expect(result.x_sstix_assertion_kind).toBeUndefined();
    expect(result.x_sstix_created_by_ref).toEqual(object.created_by_ref);
    expect(result.x_sstix_object_refs).toEqual(object.object_refs);
    expect(result.x_sstix_producer_modified).toEqual(object.modified);
    expect(result.content).toEqual(object.content);
  });

  it('should store an assessment with its computed ID and its kind', () => {
    const result = prepared('assessment-a-v1');
    expect(result.x_sstix_id).toEqual(ID_V1);
    expect(result.x_sstix_e01_kind).toEqual('assertion');
    expect(result.x_sstix_assertion_kind).toEqual('relationship-evidence');
    expect(result.x_sstix_evidence_kind).toBeUndefined();
  });

  it('should compute the ID from the references as received, not from the resolved ones', () => {
    const input: Record<string, any> = { ...inputOf('assessment-a-v1'), objects: ['internal-1'], createdBy: 'internal-producer' };
    expect(prepareSstixCreateInput(NOTE, input).x_sstix_id).toEqual(ID_V1);
    const pruned = { ...input, x_sstix_object_refs: input.x_sstix_object_refs.slice(0, 1) };
    expect(prepareSstixCreateInput(NOTE, pruned).x_sstix_id).not.toEqual(ID_V1);
  });

  it('should keep a name-based incoming ID as the main ID and the computed ID as an alias', () => {
    const testCase = cases['record-fixed-id'];
    const result = prepared('record-fixed-id');
    expect(result.x_sstix_id).toEqual(testCase.object.id);
    expect(result.standard_id).toEqual(testCase.object.id);
    expect(result.x_opencti_stix_ids).toEqual([testCase.computed_id]);
    expect(testCase.main_id_when_new).toEqual(testCase.object.id);
  });

  it('should leave the received creator out when the note has none', () => {
    const result = prepared('record-no-creator');
    expect(result.x_sstix_id).toEqual(cases['record-no-creator'].computed_id);
    expect('x_sstix_created_by_ref' in result).toBe(false);
  });

  it('should keep the text of the note as received', () => {
    const result = prepared('assessment-code-tag');
    expect(result.content).toContain('<code>rrc.setup</code>');
    expect(result.x_sstix_id).toEqual(cases['assessment-code-tag'].computed_id);
  });

  it('should give every packaged E01 note its reference ID as main ID', () => {
    let checked = 0;
    SSTIX_FIXTURE_NAMES.forEach((name) => {
      loadSstixFixture(name).filter((object) => object.extensions?.[STIX_EXT_SSTIX_E01]).forEach((object) => {
        const expected = reference.packaged[name].find((note) => note.id === object.id);
        const result = prepareSstixCreateInput(NOTE, noteInputOf(object));
        expect(result.x_sstix_id, `${name} ${object.id}`).toEqual(expected?.computed_id);
        expect(JSON.parse(result.x_sstix_e01), `${name} ${object.id}`).toEqual(object.extensions[STIX_EXT_SSTIX_E01]);
        checked += 1;
      });
    });
    expect(checked).toEqual(260);
  });

  it('should reject a payload that does not match the JSON Schema', () => {
    expect(() => prepared('invalid-e01')).toThrowError(/SSTIX E01 payload does not match its JSON Schema/);
  });

  it('should reject E01 on another type, E01 together with E02, and E02 on a note', () => {
    const e02 = e02PayloadOf(loadSstixE02Cases().cases.r1.object);
    expect(() => prepareSstixCreateInput(ENTITY_TYPE_CONTAINER_REPORT, inputOf('record-a'))).toThrowError(/supported on a note only/);
    expect(() => prepareSstixCreateInput(ENTITY_TYPE_INFRASTRUCTURE, inputOf('record-a'))).toThrowError(/supported on a note only/);
    expect(() => prepareSstixCreateInput(NOTE, { ...inputOf('record-a'), x_sstix_e02: e02 })).toThrowError(/never together with E02/);
    expect(() => prepareSstixCreateInput(NOTE, { ...inputOf('plain-a'), x_sstix_e02: e02 })).toThrowError(/not supported on this type/);
  });

  it('should reject an assessment without the received object_refs', () => {
    const input = inputOf('assessment-a-v1');
    delete input.x_sstix_object_refs;
    expect(() => prepareSstixCreateInput(NOTE, input)).toThrowError(/needs x_sstix_object_refs/);
  });

  it('should reject received references that come without a payload', () => {
    const input = { ...inputOf('plain-a'), x_sstix_object_refs: ['identity--b0a7ecff-e4d6-4675-9b2a-28217d82db92'] };
    expect(() => prepareSstixCreateInput(NOTE, input)).toThrowError(/accepted only together with x_sstix_e01/);
    expect(() => prepareSstixCreateInput(NOTE, { ...inputOf('plain-a'), x_sstix_created_by_ref: 'identity--x' })).toThrowError(/accepted only together/);
  });

  it('should refuse a note with SSTIX content when the flag is off', () => {
    flag.enabled = false;
    expect(() => prepared('record-a')).toThrowError(/Feature is disabled/);
  });
});

describe('SSTIX note: an incoming note against the stored notes it matches', () => {
  it('should accept the same source record under another ID', async () => {
    await expect(resolveSstixMatches(context, user, prepared('record-a-fresh-id'), [storedFrom('record-a')])).resolves.toBeDefined();
  });

  it('should accept a new version of an assessment and a plain note that gains E01', async () => {
    await expect(resolveSstixMatches(context, user, prepared('assessment-a-v2'), [storedFrom('assessment-a-v1')])).resolves.toBeDefined();
    const plainStored = { ...inputOf('plain-a'), internal_id: 'internal-plain-a', standard_id: 'note--plain', entity_type: NOTE };
    await expect(resolveSstixMatches(context, user, prepared('plain-a-gains-e01'), [plainStored])).resolves.toBeDefined();
  });

  it('should reject a known ID that arrives with another record key, naming both IDs', async () => {
    const stored = storedFrom('record-a');
    const error = await rejectionOf(resolveSstixMatches(context, user, prepared('record-a-other-key'), [stored]));
    expect(error.extensions.code).toEqual(SSTIX_RECORD_KEY_CONFLICT);
    expect(error.message).toContain(SSTIX_RECORD_KEY_CONFLICT);
    expect(error.message).toContain(cases['record-a-other-key'].object.id);
    expect(error.message).toContain(ID_RECORD_A);
    expect(error.extensions.data.incoming_id).toEqual(cases['record-a-other-key'].object.id);
    expect(error.extensions.data.matching_ids).toEqual([ID_RECORD_A]);
    expect(error.extensions.data.http_status).toEqual(400);
  });

  it('should reject an assessment under the ID of a source record, and the reverse', async () => {
    const error = await rejectionOf(resolveSstixMatches(context, user, prepared('kind-conflict'), [storedFrom('record-a')]));
    expect(error.extensions.code).toEqual(SSTIX_E01_KIND_CONFLICT);
    expect(error.extensions.data.incoming_kind).toEqual('assertion');
    expect(error.message).toContain('is of kind assessment, and its ID is known for the source record');
    expect(error.extensions.data.stored_kind).toEqual('record');
    const reverse = await rejectionOf(resolveSstixMatches(context, user, prepared('record-a'), [storedFrom('assessment-a-v1')]));
    expect(reverse.extensions.code).toEqual(SSTIX_E01_KIND_CONFLICT);
  });

  it('should reject a note that matches two stored notes, naming both IDs', async () => {
    const matches = [storedFrom('record-a'), storedFrom('assessment-a-v1')];
    const error = await rejectionOf(resolveSstixMatches(context, user, prepared('two-matches'), matches));
    expect(error.extensions.code).toEqual(SSTIX_NOTE_ID_CONFLICT);
    expect(error.message).toContain(ID_RECORD_A);
    expect(error.message).toContain(ID_V1);
    expect(error.extensions.data.incoming_id).toEqual(cases['two-matches'].object.id);
    expect(error.extensions.data.matching_ids).toEqual([ID_RECORD_A, ID_V1]);
    expect(error.extensions.data.matching_internal_ids).toEqual(['internal-record-a', 'internal-assessment-a-v1']);
  });

  it('should reject a plain note that would merge a stored SSTIX note with another note', async () => {
    const plainStored = { internal_id: 'internal-plain', standard_id: 'note--plain', entity_type: NOTE };
    const error = await rejectionOf(resolveSstixMatches(context, user, inputOf('plain-for-record-a'), [plainStored, storedFrom('record-a')]));
    expect(error.extensions.code).toEqual(SSTIX_NOTE_ID_CONFLICT);
    expect(error.extensions.data.matching_ids).toEqual(['note--plain', ID_RECORD_A]);
  });

  it('should leave that plain note to the platform when the flag is off', async () => {
    const plainStored = { internal_id: 'internal-plain', standard_id: 'note--plain', entity_type: NOTE };
    const sstixStored = storedFrom('record-a');
    const plainInput = inputOf('plain-for-record-a');
    flag.enabled = false;
    await expect(resolveSstixMatches(context, user, plainInput, [plainStored, sstixStored])).resolves.toBeDefined();
  });

  it('should leave several matches alone when nothing involved has SSTIX content', async () => {
    const first = { internal_id: 'internal-1', standard_id: 'note--one', entity_type: NOTE };
    const second = { internal_id: 'internal-2', standard_id: 'note--two', entity_type: NOTE };
    await expect(resolveSstixMatches(context, user, inputOf('plain-a'), [first, second])).resolves.toBeDefined();
    await expect(resolveSstixMatches(context, user, inputOf('plain-a'), [storedFrom('record-a')])).resolves.toBeDefined();
  });

  it('should name the resource error for a type that is not a note', async () => {
    const first = { internal_id: 'internal-1', standard_id: 'infrastructure--one', entity_type: ENTITY_TYPE_INFRASTRUCTURE, x_sstix_id: 'infrastructure--one' };
    const second = { internal_id: 'internal-2', standard_id: 'infrastructure--two', entity_type: ENTITY_TYPE_INFRASTRUCTURE };
    const error = await rejectionOf(resolveSstixMatches(context, user, { stix_id: 'infrastructure--incoming', name: 'plain' }, [first, second]));
    expect(error.extensions.code).toEqual(SSTIX_RESOURCE_BINDING_CONFLICT);
  });
});

describe('SSTIX note upsert: a note without SSTIX content', () => {
  it('should hand a plain note for a plain note back untouched', async () => {
    const append = spyOnMessages();
    const stored = { ...inputOf('plain-a'), internal_id: 'internal-plain-a', standard_id: 'note--plain', entity_type: NOTE };
    const patch = { ...inputOf('plain-a'), content: 'changed', objects: [{ internal_id: 'internal-object-1' }] };
    expect(await upsert(stored, patch)).toBe(patch);
    expect(append).not.toHaveBeenCalled();
  });

  it('should not change content, object_refs, producer or payload of a stored SSTIX note, and say so in the work', async () => {
    const append = spyOnMessages();
    const stored = storedFrom('record-a');
    const patch: Record<string, any> = {
      ...inputOf('plain-for-record-a'),
      createdBy: { internal_id: 'internal-other-producer' },
      objects: [{ internal_id: 'internal-object-9' }],
      objectLabel: [{ internal_id: 'internal-label' }],
      objectMarking: [{ internal_id: 'internal-marking' }],
      externalReferences: [{ internal_id: 'internal-external-reference' }],
    };
    expect(patch.content).not.toEqual(stored.content);
    const result = await upsert(stored, patch);
    // The version of the note is not touched
    expect('content' in result).toBe(false);
    expect('objects' in result).toBe(false);
    expect('createdBy' in result).toBe(false);
    expect(SSTIX_KEYS(result)).toEqual([]);
    expect('standard_id' in result).toBe(false);
    // Additive native properties are left to the rules of the platform
    expect(result.objectLabel).toEqual(patch.objectLabel);
    expect(result.objectMarking).toEqual(patch.objectMarking);
    expect(result.externalReferences).toEqual(patch.externalReferences);
    // The incoming patch itself is not modified
    expect(patch.content).toContain('A plain note sent under the ID');
    expect(append).toHaveBeenCalledTimes(1);
    const [, , workId, message] = append.mock.calls[0];
    expect(workId).toEqual('work_test');
    expect(message).toContain(SSTIX_PLAIN_UPDATE_NOT_APPLIED);
    expect(message).toContain(`note ${ID_RECORD_A}`);
    expect(message).toContain('source record');
    expect(message).toContain(cases['plain-for-record-a'].object.id);
  });

  it('should apply the same rule with every confidence and without a work', async () => {
    const append = spyOnMessages();
    const patch = { ...inputOf('plain-for-record-a'), objects: [{ internal_id: 'internal-object-9' }] };
    const lower = await upsert(storedFrom('assessment-a-v1'), patch, NO_MATCH);
    expect('content' in lower).toBe(false);
    expect('objects' in lower).toBe(false);
    expect(append.mock.calls[0][3]).toContain('assessment');
    append.mockClear();
    const withoutWork = await upsert(storedFrom('record-a'), patch, MATCH, {} as any);
    expect('content' in withoutWork).toBe(false);
    expect(append).not.toHaveBeenCalled();
  });

  it('should still protect a stored SSTIX note when the flag is off', async () => {
    spyOnMessages();
    const stored = storedFrom('record-a');
    flag.enabled = false;
    const result = await upsert(stored, { ...inputOf('plain-for-record-a') });
    expect('content' in result).toBe(false);
  });
});

describe('SSTIX note upsert: an E01 note for a stored SSTIX note', () => {
  it('should recognise the same source record under another ID and add that ID as an alias', async () => {
    const append = spyOnMessages();
    const stored = storedFrom('record-a');
    const patch = patchOf('record-a-fresh-id', { x_opencti_stix_ids: [cases['record-a-fresh-id'].object.id] });
    const result = await upsert(stored, patch);
    expect('x_sstix_id' in result).toBe(false);
    expect('standard_id' in result).toBe(false);
    expect('createdBy' in result).toBe(false);
    expect('x_sstix_created_by_ref' in result).toBe(false);
    expect(result.x_opencti_stix_ids).toEqual([cases['record-a-fresh-id'].object.id]);
    // The stored version again: nothing of it is applied
    ['content', 'x_sstix_e01', 'x_sstix_object_refs', 'x_sstix_producer_modified'].forEach((key) => expect(key in result, key).toBe(false));
    expect(append).not.toHaveBeenCalled();
  });

  it('should replace content, payload and received object_refs together for a version that is not older', async () => {
    const append = spyOnMessages();
    const stored = storedFrom('assessment-a-v1');
    const patch = patchOf('assessment-a-v2');
    const result = await upsert(stored, patch);
    expect(result.content).toEqual(cases['assessment-a-v2'].object.content);
    expect(result.x_sstix_e01).toEqual(canonicalJson(e01PayloadOf(cases['assessment-a-v2'].object)));
    expect(result.x_sstix_object_refs).toEqual(cases['assessment-a-v2'].object.object_refs);
    expect(result.objects).toEqual(patch.objects);
    expect(result.x_sstix_producer_modified).toEqual('2026-11-20T00:00:00.000Z');
    // The main ID does not move; the new version is known by its hash
    expect('x_sstix_id' in result).toBe(false);
    expect('standard_id' in result).toBe(false);
    expect(result.x_opencti_stix_ids).toContain(ID_V2);
    expect(result.x_opencti_stix_ids).not.toContain(ID_V1);
    expect(append).not.toHaveBeenCalled();
  });

  it('should not apply an older version, keep its hash as an alias and say so in the work', async () => {
    const append = spyOnMessages();
    const stored = storedFrom('assessment-a-v1');
    // The import hands the time over as a date object
    const result = await upsert(stored, patchOf('assessment-a-v0', { modified: new Date('2026-11-18T00:00:00.000Z') }));
    ['content', 'objects', 'x_sstix_e01', 'x_sstix_e01_kind', 'x_sstix_assertion_kind', 'x_sstix_object_refs', 'x_sstix_producer_modified'].forEach((key) => {
      expect(key in result, key).toBe(false);
    });
    expect(SSTIX_KEYS(result)).toEqual([]);
    expect(result.x_opencti_stix_ids).toContain(ID_V0);
    expect(result.objectLabel).toBeDefined();
    expect(append).toHaveBeenCalledTimes(1);
    const message = append.mock.calls[0][3];
    expect(message).toContain(SSTIX_VERSION_NOT_APPLIED);
    expect(message).toContain(`note ${ID_V1}`);
    expect(message).toContain('its modified time 2026-11-18T00:00:00.000Z is older than the stored 2026-11-19T00:00:00.000Z');
  });

  it('should not apply a newer version from a source with a lower confidence', async () => {
    const append = spyOnMessages();
    const result = await upsert(storedFrom('assessment-a-v1'), patchOf('assessment-a-v2'), NO_MATCH);
    expect('content' in result).toBe(false);
    expect('x_sstix_e01' in result).toBe(false);
    expect(result.x_opencti_stix_ids).toContain(ID_V2);
    expect(append.mock.calls[0][3]).toContain('confidence');
  });

  it('should never apply content without payload or payload without content', async () => {
    spyOnMessages();
    const stored = storedFrom('assessment-a-v1');
    const combinations: [string, { isConfidenceMatch: boolean }][] = [
      ['assessment-a-v2', MATCH], ['assessment-a-v2', NO_MATCH], ['assessment-a-v0', MATCH], ['assessment-a-v0', NO_MATCH],
    ];
    for (let index = 0; index < combinations.length; index += 1) {
      const [name, confidence] = combinations[index];
      const result = await upsert(stored, patchOf(name), confidence);
      expect('content' in result, name).toEqual('x_sstix_e01' in result);
      expect('content' in result, name).toEqual('x_sstix_object_refs' in result);
    }
  });

  it('should keep the stored producer and report a different one', async () => {
    const append = spyOnMessages();
    const stored = storedFrom('record-a');
    const patch = patchOf('record-a-fresh-id', { createdBy: { internal_id: 'internal-other-producer' }, x_sstix_created_by_ref: 'identity--other' });
    const result = await upsert(stored, patch);
    expect('createdBy' in result).toBe(false);
    expect('x_sstix_created_by_ref' in result).toBe(false);
    expect(append).toHaveBeenCalledTimes(1);
    expect(append.mock.calls[0][3]).toContain(SSTIX_FIELD_CONFLICT);
    expect(append.mock.calls[0][3]).toContain('created_by_ref');
  });

  it('should keep a name-based main ID when the same record arrives under a random ID', async () => {
    spyOnMessages();
    const stored = storedFrom('record-fixed-id');
    const fresh = cases['record-fixed-id-fresh'];
    const result = await upsert(stored, patchOf('record-fixed-id-fresh', { x_opencti_stix_ids: [fresh.object.id] }));
    expect('x_sstix_id' in result).toBe(false);
    expect(result.x_opencti_stix_ids).toEqual([fresh.object.id, fresh.computed_id]);
    expect(result.x_opencti_stix_ids).not.toContain(stored.standard_id);
  });

  it('should add a name-based incoming ID as an alias of the note it was matched to', async () => {
    spyOnMessages();
    // Stored under the computed ID; the same record then arrives with a name-based ID,
    // which the platform leaves out of the aliases because it reads it as a new standard ID
    const stored = storedFrom('record-fixed-id-fresh');
    const result = await upsert(stored, patchOf('record-fixed-id'));
    expect(result.x_opencti_stix_ids).toEqual([cases['record-fixed-id'].object.id]);
    expect('x_sstix_id' in result).toBe(false);
  });
});

describe('SSTIX note upsert: an E01 note for a stored plain note', () => {
  const plainStored = (): Record<string, any> => ({
    ...inputOf('plain-a'),
    internal_id: 'internal-plain-a',
    standard_id: 'note--11111111-1111-5111-8111-111111111111',
    entity_type: NOTE,
    'created-by': 'internal-producer',
  });

  it('should give the note the computed ID and keep its previous IDs as aliases', async () => {
    const append = spyOnMessages();
    const testCase = cases['plain-a-gains-e01'];
    const result = await upsert(plainStored(), patchOf('plain-a-gains-e01', { x_opencti_stix_ids: [testCase.object.id] }));
    expect(result.x_sstix_id).toEqual(testCase.computed_id);
    expect('standard_id' in result).toBe(false);
    expect(result.x_opencti_stix_ids).toEqual([testCase.object.id, 'note--11111111-1111-5111-8111-111111111111']);
    expect(result.content).toEqual(testCase.object.content);
    expect(result.x_sstix_e01).toEqual(canonicalJson(e01PayloadOf(testCase.object)));
    expect(result.x_sstix_created_by_ref).toEqual(testCase.object.created_by_ref);
    expect(append).not.toHaveBeenCalled();
  });

  it('should leave the note plain when the confidence is lower, and say so in the work', async () => {
    const append = spyOnMessages();
    const testCase = cases['plain-a-gains-e01'];
    const result = await upsert(plainStored(), patchOf('plain-a-gains-e01', { x_opencti_stix_ids: [testCase.object.id, testCase.computed_id] }), NO_MATCH);
    expect(SSTIX_KEYS(result)).toEqual([]);
    expect('content' in result).toBe(false);
    expect('objects' in result).toBe(false);
    expect(result.x_opencti_stix_ids).toEqual([testCase.object.id]);
    expect(append.mock.calls[0][3]).toContain(SSTIX_VERSION_NOT_APPLIED);
    expect(append.mock.calls[0][3]).toContain('stays a note without SSTIX content');
  });
});

describe('SSTIX note export', () => {
  it('should emit the stored payload under the E01 Extension Definition ID and no internal name', () => {
    const { object } = cases['assessment-a-v1'];
    const extensions = sstixStixExtensions(storedFrom('assessment-a-v1'));
    expect(Object.keys(extensions)).toEqual([STIX_EXT_SSTIX_E01]);
    expect(extensions[STIX_EXT_SSTIX_E01]).toEqual(object.extensions[STIX_EXT_SSTIX_E01]);
    expect(JSON.stringify(extensions)).not.toContain('x_sstix');
  });

  it('should emit nothing for a plain note, and nothing when the flag is off', () => {
    expect(sstixStixExtensions({ ...inputOf('plain-a') })).toEqual({});
    const stored = storedFrom('record-a');
    flag.enabled = false;
    expect(sstixStixExtensions(stored)).toEqual({});
  });
});
