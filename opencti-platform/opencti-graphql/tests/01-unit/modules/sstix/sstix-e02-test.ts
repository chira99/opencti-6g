import { describe, expect, it } from 'vitest';
import { generateStandardId, isFieldContributingToStandardId } from '../../../../src/schema/identifier';
import { ENTITY_TYPE_INFRASTRUCTURE } from '../../../../src/schema/stixDomainObject';
import { STIX_EXT_SSTIX_E02 } from '../../../../src/modules/sstix/sstix-constants';
import {
  computeResourceIds,
  deriveE02Attributes,
  identifierIdentityInput,
  identifierIdentityKey,
  isEligibleIdentifier,
  mergeE02Payloads,
} from '../../../../src/modules/sstix/sstix-e02';
import { checkSstixPayload } from '../../../../src/modules/sstix/sstix-validation';
import { e02PayloadOf, loadSstixE02Cases, loadSstixFixture, SSTIX_FIXTURE_NAMES } from './sstix-test-utils';

const reference = loadSstixE02Cases();
const { cases } = reference;
const payloadOf = (name: string) => e02PayloadOf(cases[name].object);

describe('SSTIX E02 resource IDs (rule V03)', () => {
  it('should use reference IDs computed from the expected package revision', () => {
    expect(reference.package_revision).toEqual('revision-3');
    expect(reference.packaged_carriers.length).toEqual(27);
  });

  it('should compute the validator IDs for every packaged carrier', () => {
    let checked = 0;
    SSTIX_FIXTURE_NAMES.forEach((name) => {
      loadSstixFixture(name).filter((object) => object.extensions?.[STIX_EXT_SSTIX_E02]).forEach((object) => {
        const expected = reference.packaged_carriers.find((carrier) => carrier.bundle === name && carrier.id === object.id);
        expect(expected, `${name} ${object.id}`).toBeDefined();
        expect([...computeResourceIds(object.type, e02PayloadOf(object))].sort(), `${name} ${object.id}`).toEqual(expected?.reference_ids);
        checked += 1;
      });
    });
    expect(checked).toEqual(27);
  });

  it('should compute the validator IDs for every test-only case', () => {
    Object.entries(cases).filter(([, testCase]) => testCase.object.extensions?.[STIX_EXT_SSTIX_E02]).forEach(([name, testCase]) => {
      const ids = computeResourceIds(testCase.object.type, e02PayloadOf(testCase.object));
      expect([...ids].sort(), name).toEqual(testCase.reference_ids);
      expect(ids[0] ?? null, name).toEqual(testCase.main_id);
    });
  });

  it('should give one ID per eligible identifier, and the same main ID in any order', () => {
    const payload = payloadOf('r3-joins-r1-r2');
    const reversed = { ...payload, scoped_identifiers: [...payload.scoped_identifiers].reverse() };
    const ids = computeResourceIds('infrastructure', payload);
    expect(ids.length).toEqual(2);
    expect(computeResourceIds('infrastructure', reversed)).toEqual(ids);
    expect(ids).toContain(cases.r1.main_id);
    expect(ids).toContain(cases.r2.main_id);
  });

  it('should put the STIX type of the carrier in the ID', () => {
    const payload = payloadOf('r1');
    const infrastructureId = computeResourceIds('infrastructure', payload)[0];
    const identityId = computeResourceIds('identity', payload)[0];
    expect(infrastructureId.startsWith('infrastructure--')).toBe(true);
    expect(identityId).toEqual(infrastructureId.replace('infrastructure--', 'identity--'));
  });

  it('should not let a temporary identifier or an unknown scope identify a resource', () => {
    const [temporary, unknownScope] = payloadOf('no-eligible-identifier').scoped_identifiers;
    expect(temporary.temporary).toEqual('yes');
    expect(unknownScope.scope_type).toEqual('unknown');
    expect(isEligibleIdentifier(temporary)).toBe(false);
    expect(isEligibleIdentifier(unknownScope)).toBe(false);
    expect(isEligibleIdentifier({ ...unknownScope, scope_type: undefined })).toBe(false);
    expect(isEligibleIdentifier({ ...temporary, temporary: 'unknown' })).toBe(false);
    expect(isEligibleIdentifier({ ...temporary, temporary: 'no' })).toBe(true);
    expect(computeResourceIds('infrastructure', payloadOf('no-eligible-identifier'))).toEqual([]);
    expect(computeResourceIds('infrastructure', payloadOf('mixed-eligibility')).length).toEqual(1);
  });

  it('should build the identity from the five identity properties only', () => {
    const [identifier] = payloadOf('r1').scoped_identifiers;
    expect(Object.keys(identifierIdentityInput(identifier)).sort()).toEqual(['identifier_kind', 'identifier_value', 'namespace', 'scope_contexts', 'scope_type']);
    const [withoutContexts] = payloadOf('r2').scoped_identifiers;
    expect(Object.keys(identifierIdentityInput(withoutContexts)).sort()).toEqual(['identifier_kind', 'identifier_value', 'namespace', 'scope_type']);
    // A property outside the identity does not change it
    expect(identifierIdentityKey({ ...identifier, instance_specific: 'no', evidence_ref: 'note--00000000-0000-4000-8000-000000000000' })).toEqual(identifierIdentityKey(identifier));
    // A property of the identity does
    expect(identifierIdentityKey({ ...identifier, identifier_value: 'gnb-2' })).not.toEqual(identifierIdentityKey(identifier));
    expect(identifierIdentityKey({ ...identifier, namespace: 'urn:sstix:test:other' })).not.toEqual(identifierIdentityKey(identifier));
  });

  it('should count two entries with the same identity once', () => {
    const payload = payloadOf('r1');
    const [identifier] = payload.scoped_identifiers;
    const doubled = { ...payload, scoped_identifiers: [identifier, { ...identifier, instance_specific: 'no' }] };
    expect(computeResourceIds('infrastructure', doubled)).toEqual([cases.r1.main_id]);
  });
});

describe('SSTIX ID as the standard ID of an object', () => {
  const sstixId = cases.r1.main_id as string;

  it('should be the standard ID when the object has one', () => {
    expect(generateStandardId(ENTITY_TYPE_INFRASTRUCTURE, { name: 'Synthetic gNB alpha', x_sstix_id: sstixId })).toEqual(sstixId);
  });

  it('should leave the standard ID of an object without SSTIX ID as it was', () => {
    const plain = generateStandardId(ENTITY_TYPE_INFRASTRUCTURE, { name: 'Synthetic gNB alpha' });
    expect(plain).toMatch(/^infrastructure--[0-9a-f-]{36}$/);
    expect(plain).not.toEqual(sstixId);
    expect(generateStandardId(ENTITY_TYPE_INFRASTRUCTURE, { name: 'Synthetic gNB alpha', x_sstix_id: null })).toEqual(plain);
    expect(generateStandardId(ENTITY_TYPE_INFRASTRUCTURE, { name: 'Synthetic gNB alpha', x_sstix_id: '' })).toEqual(plain);
  });

  it('should recompute the standard ID when the SSTIX ID is written', () => {
    const instance = { entity_type: ENTITY_TYPE_INFRASTRUCTURE, name: 'Synthetic gNB alpha' };
    expect(isFieldContributingToStandardId(instance, ['x_sstix_id'])).toBe(true);
    expect(isFieldContributingToStandardId(instance, ['x_sstix_e02', 'description'])).toBe(false);
    expect(isFieldContributingToStandardId(instance, ['name'])).toBe(true);
  });
});

describe('SSTIX E02 derived attributes', () => {
  it('should list the asset kind and each identifier value and kind once', () => {
    expect(deriveE02Attributes(payloadOf('r1-adds-identifier'))).toEqual({
      x_sstix_asset_kind: 'network-function',
      x_sstix_identifier_values: ['gnb-1', 'gnb-alpha-nfi-01'],
      x_sstix_identifier_kinds: ['resource-local', 'network-function-instance'],
    });
    expect(deriveE02Attributes(payloadOf('r3-joins-r1-r2')).x_sstix_identifier_kinds).toEqual(['resource-local']);
  });
});

describe('SSTIX E02 merge of two descriptions of one resource', () => {
  it('should change nothing when the incoming description is the stored one', () => {
    const result = mergeE02Payloads(payloadOf('r1'), payloadOf('r1'), true);
    expect(result).toMatchObject({ changed: false, conflicts: [], added: 0, replaced: 0 });
    expect(result.payload).toEqual(payloadOf('r1'));
  });

  it('should add an identifier the stored description does not have, and remove none', () => {
    const stored = payloadOf('r1');
    const result = mergeE02Payloads(stored, payloadOf('r2'), false);
    expect(result.added).toEqual(1);
    expect(result.replaced).toEqual(0);
    expect(result.changed).toBe(true);
    expect(result.payload.scoped_identifiers).toEqual([...stored.scoped_identifiers, ...payloadOf('r2').scoped_identifiers]);
    expect(checkSstixPayload('E02', result.payload)).toEqual([]);
    // The inputs are not modified
    expect(stored).toEqual(payloadOf('r1'));
  });

  it('should keep the stored value of a property outside scoped_identifiers and return the difference', () => {
    const result = mergeE02Payloads(payloadOf('r1'), payloadOf('r1-adds-identifier'), true);
    expect(result.payload.asset_kind).toEqual('ran-node');
    expect(result.conflicts).toEqual([{ field: 'asset_kind', stored: 'ran-node', incoming: 'network-function' }]);
    expect(result.added).toEqual(1);
    expect(result.payload.scoped_identifiers.length).toEqual(2);
    expect(checkSstixPayload('E02', result.payload)).toEqual([]);
  });

  it('should replace a stored identifier entry only when the caller allows it', () => {
    const stored = payloadOf('r1');
    const incoming = payloadOf('r1-newer-change');
    expect(incoming.scoped_identifiers[0].instance_specific).toEqual('no');
    const kept = mergeE02Payloads(stored, incoming, false);
    expect(kept).toMatchObject({ changed: false, added: 0, replaced: 0 });
    expect(kept.payload.scoped_identifiers[0].instance_specific).toEqual('yes');
    const replaced = mergeE02Payloads(stored, incoming, true);
    expect(replaced).toMatchObject({ changed: true, added: 0, replaced: 1 });
    expect(replaced.payload.scoped_identifiers).toEqual(incoming.scoped_identifiers);
  });

  it('should take a property that the stored description does not have', () => {
    const stored = payloadOf('r1');
    delete stored.asset_kind;
    const result = mergeE02Payloads(stored, payloadOf('r1'), false);
    expect(result.payload.asset_kind).toEqual('ran-node');
    expect(result.conflicts).toEqual([]);
    expect(result.changed).toBe(true);
  });
});

describe('SSTIX test-only Identity bundle', () => {
  it('should have passed the package validator when it was built', () => {
    const report = Array.isArray(reference.identity_bundle.validator_report) ? reference.identity_bundle.validator_report[0] : reference.identity_bundle.validator_report;
    expect(reference.identity_bundle.validator_exit_code).toEqual(0);
    expect(report.structural_status).toEqual('valid');
    expect(report.errors).toEqual([]);
  });
});
