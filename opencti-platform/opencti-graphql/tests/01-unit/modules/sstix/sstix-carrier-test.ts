import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ENTITY_TYPE_IDENTITY_SYSTEM, ENTITY_TYPE_INFRASTRUCTURE, ENTITY_TYPE_MALWARE } from '../../../../src/schema/stixDomainObject';
import { ENTITY_TYPE_IDENTITY_ORGANIZATION } from '../../../../src/modules/organization/organization-types';
import { ENTITY_TYPE_IDENTITY_SECURITY_PLATFORM } from '../../../../src/modules/securityPlatform/securityPlatform-types';
import {
  prepareSstixCreateInput,
  prepareSstixUpsertPatch,
  resolveSstixMatches,
  SSTIX_E02_ENTITY_TYPES,
  SSTIX_FIELD_CONFLICT,
  SSTIX_RESOURCE_BINDING_CONFLICT,
  sstixWorkMessages,
} from '../../../../src/modules/sstix/sstix-carrier';
import { canonicalJson } from '../../../../src/modules/sstix/sstix-canonical';
import { sstixStixExtensions } from '../../../../src/modules/sstix/sstix-export';
import { STIX_EXT_SSTIX_E02 } from '../../../../src/modules/sstix/sstix-constants';
import { e02PayloadOf, loadSstixE02Cases } from './sstix-test-utils';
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

const { cases } = loadSstixE02Cases();
const ID_A = cases.r1.main_id as string;
const ID_B = cases.r2.main_id as string;
const ID_E = cases['r1-adds-identifier'].reference_ids.find((id) => id !== ID_A) as string;
const ID_H = cases['plain-gains-sstix'].main_id as string;

// The creation input as the import path builds it from a STIX object
const inputOf = (name: string): Record<string, any> => {
  const { object } = cases[name];
  return {
    stix_id: object.id,
    name: object.name,
    created: object.created,
    modified: object.modified,
    x_sstix_e02: e02PayloadOf(object),
  };
};
const prepared = (name: string, type = ENTITY_TYPE_INFRASTRUCTURE) => prepareSstixCreateInput(type, inputOf(name));
// An object as stored after its creation from that input
const storedFrom = (name: string): Record<string, any> => ({ ...prepared(name), internal_id: `internal-${name}`, entity_type: ENTITY_TYPE_INFRASTRUCTURE });

const context: any = { workId: 'work_test' };
const contextWithoutWork: any = {};
const user: any = { id: 'user' };
const MATCH = { isConfidenceMatch: true };
const NO_MATCH = { isConfidenceMatch: false };

// The record of an unresolved binding and the lookup of references need the database: replaced here
const BINDING_RECORD_ID = 'sstixunresolvedbinding--00000000-0000-4000-8000-000000000001';
beforeEach(() => {
  vi.spyOn(sstixBindingStore, 'record').mockResolvedValue(BINDING_RECORD_ID);
  vi.spyOn(sstixVersionLookup, 'resolve').mockResolvedValue({});
});

afterEach(() => {
  flag.enabled = true;
  vi.restoreAllMocks();
});

describe('SSTIX carrier types', () => {
  it('should cover Infrastructure and four Identity types', () => {
    expect(SSTIX_E02_ENTITY_TYPES).toEqual({
      Infrastructure: 'infrastructure',
      Individual: 'identity',
      Organization: 'identity',
      Sector: 'identity',
      System: 'identity',
    });
    expect(SSTIX_E02_ENTITY_TYPES[ENTITY_TYPE_IDENTITY_SECURITY_PLATFORM]).toBeUndefined();
  });
});

describe('SSTIX carrier creation input', () => {
  it('should return an input without SSTIX content unchanged', () => {
    const input = { stix_id: cases.plain.object.id, name: 'Synthetic gNB plain' };
    expect(prepareSstixCreateInput(ENTITY_TYPE_INFRASTRUCTURE, input)).toBe(input);
    expect(prepareSstixCreateInput(ENTITY_TYPE_MALWARE, input)).toBe(input);
    flag.enabled = false;
    expect(prepareSstixCreateInput(ENTITY_TYPE_INFRASTRUCTURE, input)).toBe(input);
  });

  it('should store the payload, the computed ID and the derived attributes', () => {
    const input = inputOf('r1');
    const result = prepareSstixCreateInput(ENTITY_TYPE_INFRASTRUCTURE, input);
    expect(result.x_sstix_id).toEqual(ID_A);
    expect(result.standard_id).toEqual(ID_A);
    expect(result.x_opencti_stix_ids).toEqual([]);
    // The incoming ID is left to the platform, which keeps it as an alias
    expect(result.stix_id).toEqual(cases.r1.object.id);
    expect(result.stix_id).not.toEqual(ID_A);
    expect(result.x_sstix_e02).toEqual(canonicalJson(e02PayloadOf(cases.r1.object)));
    expect(JSON.parse(result.x_sstix_e02)).toEqual(e02PayloadOf(cases.r1.object));
    expect(result.x_sstix_asset_kind).toEqual('ran-node');
    expect(result.x_sstix_identifier_values).toEqual(['gnb-1']);
    expect(result.x_sstix_identifier_kinds).toEqual(['resource-local']);
    expect(result.x_sstix_producer_modified).toEqual(cases.r1.object.modified);
    expect(result.name).toEqual(input.name);
    // The input is not modified
    expect(input).toEqual(inputOf('r1'));
  });

  it('should accept the payload as JSON text', () => {
    const input = { ...inputOf('r1'), x_sstix_e02: JSON.stringify(e02PayloadOf(cases.r1.object)) };
    expect(prepareSstixCreateInput(ENTITY_TYPE_INFRASTRUCTURE, input)).toEqual(prepared('r1'));
    expect(() => prepareSstixCreateInput(ENTITY_TYPE_INFRASTRUCTURE, { ...input, x_sstix_e02: '{not json' })).toThrow(/SSTIX E02 payload is not valid JSON/);
  });

  it('should make every other computed ID an alias', () => {
    const result = prepareSstixCreateInput(ENTITY_TYPE_INFRASTRUCTURE, { ...inputOf('r3-joins-r1-r2'), x_opencti_stix_ids: ['infrastructure--11111111-1111-4111-8111-111111111111'] });
    const mainId = cases['r3-joins-r1-r2'].main_id as string;
    const otherId = [ID_A, ID_B].find((id) => id !== mainId) as string;
    expect([ID_A, ID_B]).toContain(mainId);
    expect(result.x_sstix_id).toEqual(mainId);
    expect(result.standard_id).toEqual(mainId);
    expect(result.x_opencti_stix_ids).toEqual(['infrastructure--11111111-1111-4111-8111-111111111111', otherId]);
  });

  it('should keep an SSTIX ID given with the input when it is one of the computed IDs', () => {
    const otherId = [ID_A, ID_B].find((id) => id !== cases['r3-joins-r1-r2'].main_id) as string;
    const result = prepareSstixCreateInput(ENTITY_TYPE_INFRASTRUCTURE, { ...inputOf('r3-joins-r1-r2'), x_sstix_id: otherId });
    expect(result.x_sstix_id).toEqual(otherId);
    expect(result.standard_id).toEqual(otherId);
    expect(result.x_opencti_stix_ids).toEqual([cases['r3-joins-r1-r2'].main_id]);
    const foreign = prepareSstixCreateInput(ENTITY_TYPE_INFRASTRUCTURE, { ...inputOf('r3-joins-r1-r2'), x_sstix_id: 'infrastructure--22222222-2222-4222-8222-222222222222' });
    expect(foreign.x_sstix_id).toEqual(cases['r3-joins-r1-r2'].main_id);
  });

  it('should keep the incoming ID when no identifier can identify the resource', () => {
    const result = prepared('no-eligible-identifier');
    expect(result.x_sstix_id).toEqual(cases['no-eligible-identifier'].object.id);
    expect(result.standard_id).toEqual(cases['no-eligible-identifier'].object.id);
    expect(result.x_opencti_stix_ids).toEqual([]);
    const { stix_id: _stixId, ...withoutId } = inputOf('no-eligible-identifier');
    expect(prepareSstixCreateInput(ENTITY_TYPE_INFRASTRUCTURE, withoutId).x_sstix_id).toMatch(/^infrastructure--[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('should give an Identity carrier an identity ID', () => {
    const organization = prepared('identity-organization', ENTITY_TYPE_IDENTITY_ORGANIZATION);
    expect(organization.x_sstix_id).toEqual(cases['identity-organization'].main_id);
    expect(organization.x_sstix_id.startsWith('identity--')).toBe(true);
    expect(organization.x_sstix_asset_kind).toEqual('operator');
    const system = prepared('identity-system', ENTITY_TYPE_IDENTITY_SYSTEM);
    expect(system.standard_id).toEqual(cases['identity-system'].main_id);
  });

  it('should refuse SSTIX content on a type that cannot carry it', () => {
    expect(() => prepared('r1', ENTITY_TYPE_MALWARE)).toThrow(/SSTIX E02 payload is not supported on this type/);
    expect(() => prepared('identity-system', ENTITY_TYPE_IDENTITY_SECURITY_PLATFORM)).toThrow(/SSTIX E02 payload is not supported on this type/);
  });

  it('should refuse a payload that does not match its schema', () => {
    expect(() => prepared('invalid-payload')).toThrow(/SSTIX E02 payload does not match its JSON Schema: \/ must have required property 'asset_kind'/);
  });

  it('should refuse SSTIX content when the flag is off', () => {
    flag.enabled = false;
    expect(() => prepared('r1')).toThrow(/Feature is disabled/);
  });
});

describe('SSTIX resource matching two stored objects', () => {
  const r1 = { internal_id: 'internal-r1', standard_id: ID_A };
  const r2 = { internal_id: 'internal-r2', standard_id: ID_B };

  it('should accept no match and one match', async () => {
    await expect(resolveSstixMatches(context, user, prepared('r3-joins-r1-r2'), [])).resolves.toBeDefined();
    await expect(resolveSstixMatches(context, user, prepared('r3-joins-r1-r2'), [r1])).resolves.toBeDefined();
  });

  it('should leave an input without SSTIX content to the platform', async () => {
    await expect(resolveSstixMatches(context, user, { stix_id: cases.plain.object.id, name: 'Synthetic gNB plain' }, [r1, r2])).resolves.toBeDefined();
  });

  it('should reject the incoming object with a named error that lists both stored objects', async () => {
    const input = prepared('r3-joins-r1-r2');
    let thrown: any;
    try {
      await resolveSstixMatches(context, user, input, [r1, r2]);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeDefined();
    expect(thrown.extensions.code).toEqual(SSTIX_RESOURCE_BINDING_CONFLICT);
    expect(thrown.extensions.code).toEqual('SSTIX_RESOURCE_BINDING_CONFLICT');
    expect(thrown.extensions.data).toEqual({
      http_status: 400,
      genre: 'BUSINESS',
      incoming_id: cases['r3-joins-r1-r2'].object.id,
      matching_ids: [ID_A, ID_B],
      matching_internal_ids: ['internal-r1', 'internal-r2'],
      unresolved_binding: BINDING_RECORD_ID,
    });
    // The message alone must name the error and both objects: the work keeps the message
    expect(thrown.message).toContain('SSTIX_RESOURCE_BINDING_CONFLICT');
    expect(thrown.message).toContain(ID_A);
    expect(thrown.message).toContain(ID_B);
    expect(thrown.message).toContain('matches 2 stored objects');
    expect(thrown.message).toContain('Nothing was merged');
  });

  // The one place where an object without SSTIX content does not follow the platform's own
  // behaviour: none of the two stored objects knows the ID it arrives with
  it('should reject a plain resource that would merge a stored SSTIX resource with another object', async () => {
    const sstixStored = storedFrom('r1');
    const plainStored = { internal_id: 'internal-plain', standard_id: 'infrastructure--plain', entity_type: ENTITY_TYPE_INFRASTRUCTURE };
    const plainInput = { stix_id: cases.plain.object.id, name: 'Synthetic gNB plain' };
    let thrown: any;
    try {
      await resolveSstixMatches(context, user, plainInput, [sstixStored, plainStored]);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeDefined();
    expect(thrown.extensions.code).toEqual(SSTIX_RESOURCE_BINDING_CONFLICT);
    expect(thrown.extensions.data.incoming_id).toEqual(cases.plain.object.id);
    expect(thrown.extensions.data.matching_ids).toEqual([ID_A, 'infrastructure--plain']);
  });

  it('should leave that plain resource to the platform when the flag is off', async () => {
    const sstixStored = storedFrom('r1');
    const plainStored = { internal_id: 'internal-plain', standard_id: 'infrastructure--plain', entity_type: ENTITY_TYPE_INFRASTRUCTURE };
    flag.enabled = false;
    await expect(resolveSstixMatches(context, user, { stix_id: cases.plain.object.id, name: 'Synthetic gNB plain' }, [sstixStored, plainStored])).resolves.toBeDefined();
  });
});

describe('SSTIX carrier upsert into one stored object', () => {
  it('should return a patch without SSTIX content unchanged', async () => {
    const patch = { name: 'Synthetic gNB alpha', description: 'changed' };
    expect(await prepareSstixUpsertPatch(context, user, storedFrom('r1'), ENTITY_TYPE_INFRASTRUCTURE, patch, MATCH)).toBe(patch);
  });

  it('should change nothing when the same object arrives again', async () => {
    const append = vi.spyOn(sstixWorkMessages, 'append').mockResolvedValue();
    const stored = storedFrom('r1');
    const patch = await prepareSstixUpsertPatch(context, user, stored, ENTITY_TYPE_INFRASTRUCTURE, prepared('r1'), MATCH);
    expect(patch.x_sstix_e02).toEqual(stored.x_sstix_e02);
    expect(patch.x_sstix_asset_kind).toEqual(stored.x_sstix_asset_kind);
    expect(patch.x_sstix_identifier_values).toEqual(stored.x_sstix_identifier_values);
    expect(patch).not.toHaveProperty('standard_id');
    expect(patch).not.toHaveProperty('x_sstix_id');
    expect(patch).not.toHaveProperty('x_sstix_producer_modified');
    expect(patch).not.toHaveProperty('x_opencti_stix_ids');
    expect(append).not.toHaveBeenCalled();
  });

  it('should find the stored object again under a fresh incoming ID and keep its main ID', async () => {
    const incoming = prepared('r1-fresh-id');
    expect(incoming.standard_id).toEqual(ID_A);
    const patch = await prepareSstixUpsertPatch(context, user, storedFrom('r1'), ENTITY_TYPE_INFRASTRUCTURE, incoming, MATCH);
    expect(patch).not.toHaveProperty('x_sstix_id');
    expect(patch.stix_id).toEqual(cases['r1-fresh-id'].object.id);
  });

  it('should add a new identifier, keep the main ID, and report a different asset kind', async () => {
    const append = vi.spyOn(sstixWorkMessages, 'append').mockResolvedValue();
    const stored = storedFrom('r1');
    const incoming = prepared('r1-adds-identifier');
    // On its own the incoming object would get another main ID
    expect(incoming.standard_id).toEqual(cases['r1-adds-identifier'].main_id);
    const patch = await prepareSstixUpsertPatch(context, user, stored, ENTITY_TYPE_INFRASTRUCTURE, incoming, MATCH);
    expect(patch).not.toHaveProperty('standard_id');
    expect(patch).not.toHaveProperty('x_sstix_id');
    const merged = JSON.parse(patch.x_sstix_e02);
    expect(merged.asset_kind).toEqual('ran-node');
    expect(merged.scoped_identifiers.map((identifier: any) => identifier.identifier_value)).toEqual(['gnb-1', 'gnb-alpha-nfi-01']);
    expect(patch.x_sstix_asset_kind).toEqual('ran-node');
    expect(patch.x_sstix_identifier_values).toEqual(['gnb-1', 'gnb-alpha-nfi-01']);
    expect(patch.x_sstix_identifier_kinds).toEqual(['resource-local', 'network-function-instance']);
    expect(patch.x_opencti_stix_ids).toEqual([ID_E]);
    expect(patch.x_sstix_producer_modified).toEqual(cases['r1-adds-identifier'].object.modified);
    expect(append).toHaveBeenCalledTimes(1);
    const [, , workId, message] = append.mock.calls[0];
    expect(workId).toEqual('work_test');
    expect(message).toContain(SSTIX_FIELD_CONFLICT);
    expect(message).toContain(`resource ${ID_A} keeps its stored asset_kind "ran-node"`);
    expect(message).toContain(`incoming object ${cases['r1-adds-identifier'].object.id} has "network-function", which was not applied`);
  });

  it('should not fail the import when the conflict cannot be written to the work', async () => {
    vi.spyOn(sstixWorkMessages, 'append').mockRejectedValue(new Error('no database'));
    const patch = await prepareSstixUpsertPatch(context, user, storedFrom('r1'), ENTITY_TYPE_INFRASTRUCTURE, prepared('r1-adds-identifier'), MATCH);
    expect(JSON.parse(patch.x_sstix_e02).asset_kind).toEqual('ran-node');
  });

  it('should not write a work message when no work is importing the object', async () => {
    const append = vi.spyOn(sstixWorkMessages, 'append').mockResolvedValue();
    await prepareSstixUpsertPatch(contextWithoutWork, user, storedFrom('r1'), ENTITY_TYPE_INFRASTRUCTURE, prepared('r1-adds-identifier'), MATCH);
    expect(append).not.toHaveBeenCalled();
  });

  it('should keep a stored identifier entry when the incoming version is older', async () => {
    const stored = storedFrom('r1');
    const patch = await prepareSstixUpsertPatch(context, user, stored, ENTITY_TYPE_INFRASTRUCTURE, prepared('r1-older-change'), MATCH);
    expect(patch.x_sstix_e02).toEqual(stored.x_sstix_e02);
    expect(patch).not.toHaveProperty('x_sstix_producer_modified');
  });

  it('should replace a stored identifier entry when the incoming version is newer', async () => {
    const stored = storedFrom('r1');
    const patch = await prepareSstixUpsertPatch(context, user, stored, ENTITY_TYPE_INFRASTRUCTURE, prepared('r1-newer-change'), MATCH);
    expect(JSON.parse(patch.x_sstix_e02).scoped_identifiers[0].instance_specific).toEqual('no');
    expect(patch.x_sstix_producer_modified).toEqual(cases['r1-newer-change'].object.modified);
    expect(patch).not.toHaveProperty('x_sstix_id');
    expect(patch).not.toHaveProperty('x_opencti_stix_ids');
  });

  it('should not replace a stored entry from a source the platform would not let update the object', async () => {
    const stored = storedFrom('r1');
    const patch = await prepareSstixUpsertPatch(context, user, stored, ENTITY_TYPE_INFRASTRUCTURE, prepared('r1-newer-change'), NO_MATCH);
    expect(patch.x_sstix_e02).toEqual(stored.x_sstix_e02);
    // A new identifier is still added: it removes nothing
    const added = await prepareSstixUpsertPatch(context, user, stored, ENTITY_TYPE_INFRASTRUCTURE, prepared('r2'), NO_MATCH);
    expect(JSON.parse(added.x_sstix_e02).scoped_identifiers.length).toEqual(2);
    expect(added.x_opencti_stix_ids).toEqual([ID_B]);
  });

  it('should give a stored object without SSTIX content the computed ID and keep its previous ID as an alias', async () => {
    const plain = {
      internal_id: 'internal-plain',
      entity_type: ENTITY_TYPE_INFRASTRUCTURE,
      standard_id: 'infrastructure--33333333-3333-5333-8333-333333333333',
      name: 'Synthetic gNB plain',
      x_opencti_stix_ids: [cases.plain.object.id],
    };
    const patch = await prepareSstixUpsertPatch(context, user, plain, ENTITY_TYPE_INFRASTRUCTURE, prepared('plain-gains-sstix'), MATCH);
    expect(patch.x_sstix_id).toEqual(ID_H);
    expect(patch).not.toHaveProperty('standard_id');
    expect(patch.x_opencti_stix_ids).toEqual(['infrastructure--33333333-3333-5333-8333-333333333333']);
    expect(JSON.parse(patch.x_sstix_e02)).toEqual(e02PayloadOf(cases['plain-gains-sstix'].object));
    expect(patch.x_sstix_producer_modified).toEqual(cases['plain-gains-sstix'].object.modified);
  });
});

describe('SSTIX extension entries of an exported object', () => {
  it('should emit the stored payload under the E02 Extension Definition ID', () => {
    expect(sstixStixExtensions(storedFrom('r1'))).toEqual({ [STIX_EXT_SSTIX_E02]: e02PayloadOf(cases.r1.object) });
  });

  it('should emit nothing for an object without SSTIX content', () => {
    expect(sstixStixExtensions({ name: 'Synthetic gNB plain' })).toEqual({});
  });

  it('should emit nothing when the flag is off', () => {
    const stored = storedFrom('r1');
    flag.enabled = false;
    expect(sstixStixExtensions(stored)).toEqual({});
  });
});
