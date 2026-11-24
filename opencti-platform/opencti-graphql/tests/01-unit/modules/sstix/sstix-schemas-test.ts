import { describe, expect, it } from 'vitest';
import {
  SSTIX_CARRIER_NAMESPACE,
  SSTIX_CARRIER_STIX_TYPES,
  SSTIX_EXTENSION_IDS,
  SSTIX_MODEL_VERSION,
  SSTIX_OBSERVATION_IDENTITY_FIELDS,
  SSTIX_RESOURCE_IDENTITY_FIELDS,
  SSTIX_SCHEMA_IDS,
  SSTIX_SCO_NAMESPACE,
  STIX_TYPE_SSTIX_OBSERVATION,
} from '../../../../src/modules/sstix/sstix-constants';
import { isSstixExtensionDefinitionId, SSTIX_DEFINITION_OBJECTS, SSTIX_EXTENSION_DEFINITIONS, SSTIX_PRODUCER_IDENTITY } from '../../../../src/modules/sstix/sstix-definitions';
import { OASIS_NAMESPACE } from '../../../../src/schema/general';
import { readJsonFile, sha256OfFile, SSTIX_FIXTURE_NAMES, SSTIX_FIXTURES_DIR, SSTIX_SCHEMAS_DIR } from './sstix-test-utils';

// The package revision the copies were taken from. A package revision changes this
// value on purpose: re-run sync_package_copies.py, then update it here.
const EXPECTED_PACKAGE_REVISION = 'revision-3';

const SCHEMA_COPIES = [
  'common.schema.json',
  'e01.schema.json',
  'e02.schema.json',
  'e03.schema.json',
  'extension-registry.json',
  'extension-definitions.bundle.json',
];

describe('SSTIX package copies', () => {
  const schemaSource = readJsonFile(`${SSTIX_SCHEMAS_DIR}SOURCE.json`);
  const fixtureSource = readJsonFile(`${SSTIX_FIXTURES_DIR}SOURCE.json`);

  it('should come from the expected package revision', () => {
    expect(schemaSource.model_version).toEqual('0.1.1');
    expect(schemaSource.package_revision).toEqual(EXPECTED_PACKAGE_REVISION);
    expect(fixtureSource.package_revision).toEqual(EXPECTED_PACKAGE_REVISION);
    expect(fixtureSource.package_manifest_sha256).toEqual(schemaSource.package_manifest_sha256);
  });

  it('should record every schema copy, unchanged since it was copied', () => {
    expect(Object.keys(schemaSource.sha256).sort()).toEqual([...SCHEMA_COPIES].sort());
    SCHEMA_COPIES.forEach((file) => {
      expect(sha256OfFile(`${SSTIX_SCHEMAS_DIR}${file}`), file).toEqual(schemaSource.sha256[file]);
    });
  });

  it('should record every fixture copy, unchanged since it was copied', () => {
    const files = SSTIX_FIXTURE_NAMES.map((name) => `${name}.bundle.json`);
    expect(Object.keys(fixtureSource.sha256).sort()).toEqual([...files].sort());
    files.forEach((file) => {
      expect(sha256OfFile(`${SSTIX_FIXTURES_DIR}${file}`), file).toEqual(fixtureSource.sha256[file]);
    });
  });
});

describe('SSTIX constants read from the registry', () => {
  it('should expose the three Extension Definition IDs of SSTIX 0.1.1', () => {
    expect(SSTIX_MODEL_VERSION).toEqual('0.1.1');
    expect(SSTIX_EXTENSION_IDS).toEqual({
      E01: 'extension-definition--d699e5c9-f7ce-4811-9ef4-9f710bd2a58c',
      E02: 'extension-definition--a82eb647-b230-4c5d-ab3c-c89392c5991e',
      E03: 'extension-definition--fc5590d2-8f62-4913-885d-5fa6755ce499',
    });
  });

  it('should expose the carriers of each extension', () => {
    expect(SSTIX_CARRIER_STIX_TYPES).toEqual({
      E01: ['note'],
      E02: ['infrastructure', 'identity'],
      E03: ['sstix-observation'],
    });
    expect(STIX_TYPE_SSTIX_OBSERVATION).toEqual('sstix-observation');
  });

  it('should expose schema IDs that are the $id of the schema copies', () => {
    expect(readJsonFile(`${SSTIX_SCHEMAS_DIR}e01.schema.json`).$id).toEqual(SSTIX_SCHEMA_IDS.E01);
    expect(readJsonFile(`${SSTIX_SCHEMAS_DIR}e02.schema.json`).$id).toEqual(SSTIX_SCHEMA_IDS.E02);
    expect(readJsonFile(`${SSTIX_SCHEMAS_DIR}e03.schema.json`).$id).toEqual(SSTIX_SCHEMA_IDS.E03);
  });

  it('should expose the identity namespaces and inputs', () => {
    expect(SSTIX_CARRIER_NAMESPACE).toEqual('97bd0d34-7919-4cd5-bf27-1c821ac4eaff');
    // The observation namespace is the standard STIX SCO namespace that OpenCTI already uses
    expect(SSTIX_SCO_NAMESPACE).toEqual(OASIS_NAMESPACE);
    expect(SSTIX_OBSERVATION_IDENTITY_FIELDS).toEqual(['source_key', 'projection_key', 'interpretation_version']);
    expect(SSTIX_RESOURCE_IDENTITY_FIELDS).toEqual(['identifier_kind', 'identifier_value', 'namespace', 'scope_type', 'scope_contexts']);
  });
});

describe('SSTIX Extension Definition constants', () => {
  const registry = readJsonFile(`${SSTIX_SCHEMAS_DIR}extension-registry.json`);

  it('should hold one definition per extension, with the registry ID and type', () => {
    expect(SSTIX_EXTENSION_DEFINITIONS).toHaveLength(3);
    (['E01', 'E02', 'E03'] as const).forEach((component) => {
      const definition = SSTIX_EXTENSION_DEFINITIONS.find((d) => d.id === SSTIX_EXTENSION_IDS[component]);
      expect(definition, component).toBeDefined();
      expect(definition?.type).toEqual('extension-definition');
      expect(definition?.extension_types).toEqual([registry.components[component].extension_type]);
      expect(definition?.version).toEqual('0.1.1');
    });
  });

  it('should hold the producer Identity that the definitions name as creator', () => {
    expect(SSTIX_PRODUCER_IDENTITY?.id).toEqual(registry.producer_id);
    SSTIX_EXTENSION_DEFINITIONS.forEach((definition) => {
      expect(definition.created_by_ref).toEqual(registry.producer_id);
    });
    expect(SSTIX_DEFINITION_OBJECTS.map((o) => o.type)).toEqual(['identity', 'extension-definition', 'extension-definition', 'extension-definition']);
  });

  it('should recognise only the three SSTIX definition IDs', () => {
    Object.values(SSTIX_EXTENSION_IDS).forEach((id) => expect(isSstixExtensionDefinitionId(id)).toBe(true));
    // Definition IDs of SSTIX 0.1.0, of OpenCTI, and non-string values are not SSTIX 0.1.1
    expect(isSstixExtensionDefinitionId(registry.components.E01.previous_definition_id)).toBe(false);
    expect(isSstixExtensionDefinitionId('extension-definition--ea279b3e-5c71-4632-ac08-831c66a786ba')).toBe(false);
    expect(isSstixExtensionDefinitionId(undefined)).toBe(false);
    expect(isSstixExtensionDefinitionId(42)).toBe(false);
  });
});
