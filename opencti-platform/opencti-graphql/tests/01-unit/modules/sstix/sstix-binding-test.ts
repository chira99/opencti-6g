import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../../../../src/modules/index';
import createSchema from '../../../../src/graphql/schema';
import { engineMappingGenerator } from '../../../../src/database/engine-mapping-generator';
import { describeSstixBinding, recordSstixBinding, SSTIX_BINDING_PLAIN_COPY, sstixBindingKey, sstixBindingStore } from '../../../../src/modules/sstix/sstix-binding';
import {
  prepareSstixCreateInput,
  prepareSstixUpsertPatch,
  resolveSstixMatches,
  SSTIX_NOTE_ID_CONFLICT,
  SSTIX_PLAIN_UPDATE_NOT_APPLIED,
  SSTIX_RESOURCE_BINDING_CONFLICT,
  SSTIX_UNRESOLVED_BINDING,
  sstixWorkMessages,
} from '../../../../src/modules/sstix/sstix-carrier';
import { ENTITY_TYPE_SSTIX_UNRESOLVED_BINDING } from '../../../../src/modules/sstix/sstix-names';
import { sstixVersionLookup } from '../../../../src/modules/sstix/sstix-same-version';
import { ABSTRACT_INTERNAL_OBJECT } from '../../../../src/schema/general';
import { generateStandardId } from '../../../../src/schema/identifier';
import { schemaAttributesDefinition } from '../../../../src/schema/schema-attributes';
import { schemaTypesDefinition } from '../../../../src/schema/schema-types';
import { ENTITY_TYPE_CONTAINER_NOTE, ENTITY_TYPE_INFRASTRUCTURE } from '../../../../src/schema/stixDomainObject';
import type { AuthContext, AuthUser } from '../../../../src/types/user';
import { e02PayloadOf, loadSstixE01Cases, loadSstixE02Cases, noteInputOf } from './sstix-test-utils';

// Step 7: the unresolved binding record. An incoming object that matches several stored
// objects, with SSTIX content involved, is never merged: it is refused, or (an object
// without SSTIX content whose ID names one stored SSTIX object) applied to that object as
// a plain copy with additive properties only. Both leave a record.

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
const MATCH = { isConfidenceMatch: true };
const RECORD_ID = 'sstixunresolvedbinding--00000000-0000-4000-8000-000000000001';
const INFRASTRUCTURE = ENTITY_TYPE_INFRASTRUCTURE;
const NOTE = ENTITY_TYPE_CONTAINER_NOTE;
const { cases } = loadSstixE02Cases();
const noteCases = loadSstixE01Cases().cases;

let record: ReturnType<typeof vi.spyOn>;
let messages: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  record = vi.spyOn(sstixBindingStore, 'record').mockResolvedValue(RECORD_ID);
  messages = vi.spyOn(sstixWorkMessages, 'append').mockResolvedValue(undefined);
  vi.spyOn(sstixVersionLookup, 'resolve').mockResolvedValue({});
});
afterEach(() => {
  flag.enabled = true;
  vi.restoreAllMocks();
});

const resourceInput = (name: string) => {
  const { object } = cases[name];
  return { stix_id: object.id, name: object.name, created: object.created, modified: object.modified, x_sstix_e02: e02PayloadOf(object) };
};
// A stored SSTIX resource that also knows the ID a plain object arrives with
const PLAIN_ID = cases.plain.object.id;
const sstixStored = (): Record<string, any> => {
  const prepared = prepareSstixCreateInput(INFRASTRUCTURE, resourceInput('r1'));
  return { ...prepared, internal_id: 'internal-r1', entity_type: INFRASTRUCTURE, x_opencti_stix_ids: [...(prepared.x_opencti_stix_ids ?? []), PLAIN_ID] };
};
// A stored plain resource with the name the plain object arrives with
const PLAIN_NAME = 'Synthetic gNB plain';
const plainStored = (): Record<string, any> => ({
  internal_id: 'internal-plain',
  standard_id: generateStandardId(INFRASTRUCTURE, { name: PLAIN_NAME }),
  entity_type: INFRASTRUCTURE,
  name: PLAIN_NAME,
  aliases: ['gNB of the other object'],
  x_opencti_stix_ids: ['infrastructure--0a0a0a0a-0000-4000-8000-000000000001'],
});
const plainInput = (): Record<string, any> => ({
  stix_id: PLAIN_ID,
  name: PLAIN_NAME,
  description: 'what the incoming object says',
  confidence: 80,
  aliases: ['gNB of the other object', 'a new alias'],
  x_opencti_stix_ids: [PLAIN_ID, 'infrastructure--0a0a0a0a-0000-4000-8000-000000000002'],
  objectLabel: [{ internal_id: 'internal-label' }],
  objectMarking: [{ internal_id: 'internal-marking' }],
  externalReferences: [{ internal_id: 'internal-external-reference' }],
  createdBy: { internal_id: 'internal-other-producer' },
  update: true,
});

describe('SSTIX unresolved binding: the record', () => {
  const one = { internal_id: 'internal-1', standard_id: 'infrastructure--one', entity_type: INFRASTRUCTURE, x_sstix_id: 'infrastructure--one', x_opencti_stix_ids: ['infrastructure--arrived'] };
  const two = { internal_id: 'internal-2', standard_id: 'infrastructure--two', entity_type: INFRASTRUCTURE };
  const three = { internal_id: 'internal-3', standard_id: 'infrastructure--three', entity_type: INFRASTRUCTURE };

  it('should say how each stored object was found and whether it carries SSTIX content', () => {
    const binding = describeSstixBinding({ stix_id: 'infrastructure--arrived' }, [one, two, three], ['infrastructure--arrived'], ['infrastructure--two']);
    expect(binding).toEqual({
      incoming_id: 'infrastructure--arrived',
      incoming_type: INFRASTRUCTURE,
      matches: [
        { internal_id: 'internal-1', standard_id: 'infrastructure--one', matched_by: 'incoming-id', carries_sstix: true },
        { internal_id: 'internal-2', standard_id: 'infrastructure--two', matched_by: 'computed-id', carries_sstix: false },
        { internal_id: 'internal-3', standard_id: 'infrastructure--three', matched_by: 'platform-key', carries_sstix: false },
      ],
    });
  });

  it('should have one key per incoming object and set of matched objects, whatever their order', () => {
    const binding = describeSstixBinding({ stix_id: 'infrastructure--arrived' }, [one, two], ['infrastructure--arrived'], []);
    const reversed = describeSstixBinding({ stix_id: 'infrastructure--arrived' }, [two, one], ['infrastructure--arrived'], []);
    expect(sstixBindingKey(binding)).toMatch(/^[0-9a-f]{64}$/);
    expect(sstixBindingKey(reversed)).toEqual(sstixBindingKey(binding));
    expect(sstixBindingKey(describeSstixBinding({ stix_id: 'infrastructure--another' }, [one, two], [], []))).not.toEqual(sstixBindingKey(binding));
    expect(sstixBindingKey(describeSstixBinding({ stix_id: 'infrastructure--arrived' }, [one, three], [], []))).not.toEqual(sstixBindingKey(binding));
    expect(sstixBindingKey(describeSstixBinding({}, [one, two], [], []))).not.toEqual(sstixBindingKey(binding));
  });

  it('should never fail the import when the record cannot be written', async () => {
    record.mockRejectedValue(new Error('no database'));
    const binding = { ...describeSstixBinding({ stix_id: 'infrastructure--arrived' }, [one, two], [], []), outcome: SSTIX_BINDING_PLAIN_COPY };
    await expect(recordSstixBinding(context, user, binding)).resolves.toBeUndefined();
  });

  it('should be an internal type of the platform with an ID computed from its key', () => {
    expect(schemaTypesDefinition.isTypeIncludedIn(ENTITY_TYPE_SSTIX_UNRESOLVED_BINDING, ABSTRACT_INTERNAL_OBJECT)).toBe(true);
    const id = generateStandardId(ENTITY_TYPE_SSTIX_UNRESOLVED_BINDING, { sstix_binding_key: 'a'.repeat(64) });
    expect(id).toEqual(generateStandardId(ENTITY_TYPE_SSTIX_UNRESOLVED_BINDING, { sstix_binding_key: 'a'.repeat(64) }));
    expect(id).not.toEqual(generateStandardId(ENTITY_TYPE_SSTIX_UNRESOLVED_BINDING, { sstix_binding_key: 'b'.repeat(64) }));
    const names = schemaAttributesDefinition.getAttributeNames(ENTITY_TYPE_SSTIX_UNRESOLVED_BINDING);
    ['sstix_binding_key', 'sstix_incoming_id', 'sstix_incoming_type', 'sstix_matches', 'sstix_outcome', 'sstix_first_seen', 'sstix_last_seen', 'sstix_seen_count']
      .forEach((name) => expect(names, name).toContain(name));
    expect(names.filter((name) => name.startsWith('x_sstix_'))).toEqual([]);
  });

  it('should put its fields in the index mapping', () => {
    const mapping = JSON.stringify(engineMappingGenerator({} as any));
    ['sstix_binding_key', 'sstix_matches', 'sstix_seen_count'].forEach((name) => expect(mapping, name).toContain(`"${name}"`));
  });

  it('should be read and deleted through the module, behind a capability and the flag', () => {
    const schema = createSchema();
    const query = schema.getQueryType()?.getFields().sstixUnresolvedBindings;
    const mutation = schema.getMutationType()?.getFields().sstixUnresolvedBindingDelete;
    expect(query).toBeDefined();
    expect(mutation).toBeDefined();
    [query, mutation].forEach((field) => {
      expect((field?.astNode?.directives ?? []).map((directive) => directive.name.value).sort()).toEqual(['auth', 'ff']);
    });
    const type = schema.getType('SstixUnresolvedBinding') as any;
    expect(Object.keys(type.getFields()).sort()).toEqual([
      'entity_type', 'first_seen', 'id', 'incoming_id', 'incoming_type', 'last_seen', 'matches', 'outcome', 'seen_count', 'standard_id',
    ]);
    // No way to create or edit a record through the API
    const mutations = Object.keys(schema.getMutationType()?.getFields() ?? {}).filter((name) => name.startsWith('sstixUnresolvedBinding'));
    expect(mutations).toEqual(['sstixUnresolvedBindingDelete']);
  });
});

describe('SSTIX unresolved binding: a refused incoming object leaves a record', () => {
  const r1 = { internal_id: 'internal-r1', standard_id: cases.r1.main_id as string, entity_type: INFRASTRUCTURE };
  const r2 = { internal_id: 'internal-r2', standard_id: cases.r2.main_id as string, entity_type: INFRASTRUCTURE };

  it('should record an SSTIX resource that matches two stored resources, and name the record in the error', async () => {
    const input = prepareSstixCreateInput(INFRASTRUCTURE, resourceInput('r3-joins-r1-r2'));
    const error = await resolveSstixMatches(context, user, input, [r1, r2]).then(() => undefined, (e) => e);
    expect(error?.extensions?.code).toEqual(SSTIX_RESOURCE_BINDING_CONFLICT);
    expect(error.extensions.data.unresolved_binding).toEqual(RECORD_ID);
    expect(error.message).toContain(`Unresolved binding record: ${RECORD_ID}.`);
    expect(record).toHaveBeenCalledTimes(1);
    const binding = record.mock.calls[0][2];
    expect(binding.outcome).toEqual(SSTIX_RESOURCE_BINDING_CONFLICT);
    expect(binding.incoming_id).toEqual(cases['r3-joins-r1-r2'].object.id);
    // The case arrives under the ID of the first resource and has an identifier of the second
    expect(cases['r3-joins-r1-r2'].object.id).toEqual(r1.standard_id);
    expect(binding.matches.map((match: any) => [match.internal_id, match.matched_by])).toEqual([['internal-r1', 'incoming-id'], ['internal-r2', 'computed-id']]);
    expect(binding.matches.every((match: any) => match.carries_sstix === false)).toBe(true);
  });

  it('should record a plain resource when none of the two stored objects knows the ID it arrives with', async () => {
    const stored = { ...sstixStored(), x_opencti_stix_ids: [] };
    const error = await resolveSstixMatches(context, user, plainInput(), [stored, plainStored()]).then(() => undefined, (e) => e);
    expect(error?.extensions?.code).toEqual(SSTIX_RESOURCE_BINDING_CONFLICT);
    expect(record.mock.calls[0][2].outcome).toEqual(SSTIX_RESOURCE_BINDING_CONFLICT);
  });

  it('should record a plain resource whose ID names the plain object, not the SSTIX one', async () => {
    const sstix = { ...sstixStored(), x_opencti_stix_ids: [] };
    const plain = { ...plainStored(), x_opencti_stix_ids: [PLAIN_ID] };
    const error = await resolveSstixMatches(context, user, plainInput(), [sstix, plain]).then(() => undefined, (e) => e);
    expect(error?.extensions?.code).toEqual(SSTIX_RESOURCE_BINDING_CONFLICT);
  });

  it('should still refuse when the record cannot be written', async () => {
    record.mockRejectedValue(new Error('no database'));
    const input = prepareSstixCreateInput(INFRASTRUCTURE, resourceInput('r3-joins-r1-r2'));
    const error = await resolveSstixMatches(context, user, input, [r1, r2]).then(() => undefined, (e) => e);
    expect(error?.extensions?.code).toEqual(SSTIX_RESOURCE_BINDING_CONFLICT);
    expect(error.extensions.data.unresolved_binding).toBeUndefined();
    expect(error.message).toContain('Unresolved binding record: not stored.');
  });

  it('should write no record for one match, for objects without SSTIX content, and with the flag off', async () => {
    await resolveSstixMatches(context, user, plainInput(), [plainStored()]);
    await resolveSstixMatches(context, user, plainInput(), [plainStored(), { ...plainStored(), internal_id: 'internal-plain-2' }]);
    const matches = [sstixStored(), plainStored()];
    flag.enabled = false;
    await expect(resolveSstixMatches(context, user, plainInput(), matches)).resolves.toBe(matches);
    expect(record).not.toHaveBeenCalled();
  });
});

describe('SSTIX unresolved binding: a plain object whose ID names one stored SSTIX object', () => {
  it('should go on with that object alone, and record what was met', async () => {
    const sstix = sstixStored();
    const plain = plainStored();
    const input = plainInput();
    await expect(resolveSstixMatches(context, user, input, [plain, sstix])).resolves.toEqual([sstix]);
    expect(record).toHaveBeenCalledTimes(1);
    const binding = record.mock.calls[0][2];
    expect(binding.outcome).toEqual(SSTIX_BINDING_PLAIN_COPY);
    expect(binding.outcome).toEqual('applied-as-plain-copy');
    expect(binding.incoming_id).toEqual(PLAIN_ID);
    expect(binding.incoming_type).toEqual(INFRASTRUCTURE);
    expect(binding.matches).toEqual([
      { internal_id: 'internal-plain', standard_id: plain.standard_id, matched_by: 'computed-id', carries_sstix: false },
      { internal_id: 'internal-r1', standard_id: sstix.standard_id, matched_by: 'incoming-id', carries_sstix: true },
    ]);
  });

  it('should say in the work what was done, naming both objects and the record', async () => {
    const sstix = sstixStored();
    const plain = plainStored();
    await resolveSstixMatches(context, user, plainInput(), [sstix, plain]);
    expect(messages).toHaveBeenCalledTimes(1);
    const message = messages.mock.calls[0][3] as string;
    expect(message).toContain(SSTIX_UNRESOLVED_BINDING);
    expect(message).toContain(PLAIN_ID);
    expect(message).toContain(sstix.standard_id);
    expect(message).toContain(plain.standard_id);
    expect(message).toContain('plain copy with additive properties only');
    expect(message).toContain('Nothing was merged');
    expect(message).toContain(RECORD_ID);
  });

  it('should apply additive properties only, and nothing that belongs to the other object', async () => {
    const sstix = sstixStored();
    const input = plainInput();
    await resolveSstixMatches(context, user, input, [sstix, plainStored()]);
    // The platform hands a copy of the input to the upsert
    const result = await prepareSstixUpsertPatch(context, user, sstix, INFRASTRUCTURE, { ...input }, MATCH);
    // A property with one value would replace the stored one
    ['name', 'description', 'confidence', 'createdBy', 'update'].forEach((key) => expect(key in result, key).toBe(false));
    // What adds to the stored object stays
    expect(result.objectLabel).toEqual(input.objectLabel);
    expect(result.objectMarking).toEqual(input.objectMarking);
    expect(result.externalReferences).toEqual(input.externalReferences);
    // The alias and the ID of the other stored object are left out
    expect(result.aliases).toEqual(['a new alias']);
    expect(result.x_opencti_stix_ids).toEqual([PLAIN_ID, 'infrastructure--0a0a0a0a-0000-4000-8000-000000000002']);
    expect(Object.keys(result).filter((key) => key.startsWith('x_sstix_'))).toEqual([]);
  });

  it('should leave out an ID of the input that the other stored object is known by', async () => {
    const sstix = sstixStored();
    const input = { ...plainInput(), x_opencti_stix_ids: [PLAIN_ID, 'infrastructure--0a0a0a0a-0000-4000-8000-000000000001'] };
    await resolveSstixMatches(context, user, input, [sstix, plainStored()]);
    const result = await prepareSstixUpsertPatch(context, user, sstix, INFRASTRUCTURE, { ...input }, MATCH);
    expect(result.x_opencti_stix_ids).toEqual([PLAIN_ID]);
  });

  it('should leave an input that was not narrowed as it is', async () => {
    const input = plainInput();
    const result = await prepareSstixUpsertPatch(context, user, sstixStored(), INFRASTRUCTURE, input, MATCH);
    expect(result).toBe(input);
  });

  it('should go on when the record cannot be written, and say so in the work', async () => {
    record.mockRejectedValue(new Error('no database'));
    const sstix = sstixStored();
    await expect(resolveSstixMatches(context, user, plainInput(), [sstix, plainStored()])).resolves.toEqual([sstix]);
    expect(messages.mock.calls[0][3]).toContain('Unresolved binding record: not stored');
  });

  it('should do the same for a note: the stored content, links and producer stay', async () => {
    const stored = { ...prepareSstixCreateInput(NOTE, noteInputOf(noteCases['record-a'].object)), internal_id: 'internal-record-a', entity_type: NOTE } as Record<string, any>;
    stored.x_opencti_stix_ids = [...(stored.x_opencti_stix_ids ?? []), noteCases['plain-for-record-a'].object.id];
    const other = { internal_id: 'internal-plain-note', standard_id: 'note--00000000-0000-5000-8000-000000000042', entity_type: NOTE };
    const input = {
      ...noteInputOf(noteCases['plain-for-record-a'].object),
      objects: [{ internal_id: 'internal-object' }],
      createdBy: { internal_id: 'internal-other-producer' },
      objectLabel: [{ internal_id: 'internal-label' }],
    };
    await expect(resolveSstixMatches(context, user, input, [other, stored])).resolves.toEqual([stored]);
    expect(record.mock.calls[0][2].outcome).toEqual(SSTIX_BINDING_PLAIN_COPY);
    const result = await prepareSstixUpsertPatch(context, user, stored, NOTE, { ...input }, MATCH);
    ['content', 'objects', 'createdBy'].forEach((key) => expect(key in result, key).toBe(false));
    expect(result.objectLabel).toEqual(input.objectLabel);
    const texts: string[] = messages.mock.calls.map((call: unknown[]) => call[3] as string);
    expect(texts.some((text: string) => text.startsWith(SSTIX_UNRESOLVED_BINDING))).toBe(true);
    expect(texts.some((text: string) => text.startsWith(SSTIX_PLAIN_UPDATE_NOT_APPLIED))).toBe(true);
  });

  it('should refuse a plain note whose ID two stored notes know', async () => {
    const stored = { ...prepareSstixCreateInput(NOTE, noteInputOf(noteCases['record-a'].object)), internal_id: 'internal-record-a', entity_type: NOTE } as Record<string, any>;
    const incomingId = noteCases['plain-for-record-a'].object.id;
    const first = { ...stored, x_opencti_stix_ids: [incomingId] };
    const second = { ...stored, internal_id: 'internal-record-b', standard_id: 'note--00000000-0000-5000-8000-000000000043', x_opencti_stix_ids: [incomingId] };
    const error = await resolveSstixMatches(context, user, noteInputOf(noteCases['plain-for-record-a'].object), [first, second]).then(() => undefined, (e) => e);
    expect(error?.extensions?.code).toEqual(SSTIX_NOTE_ID_CONFLICT);
    expect(record.mock.calls[0][2].outcome).toEqual(SSTIX_NOTE_ID_CONFLICT);
  });
});
