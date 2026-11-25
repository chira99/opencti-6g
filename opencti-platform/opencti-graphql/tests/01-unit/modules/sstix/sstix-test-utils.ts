import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { STIX_EXT_SSTIX_E01, STIX_EXT_SSTIX_E02, STIX_TYPE_SSTIX_OBSERVATION } from '../../../../src/modules/sstix/sstix-constants';

// The five example bundles of the SSTIX 0.1.1 package, copied byte for byte
export const SSTIX_FIXTURE_NAMES = [
  'assertion-catalogue',
  'authorization',
  'fact-acceptance',
  'generic-service',
  'rrc-storm',
] as const;
export type SstixFixtureName = (typeof SSTIX_FIXTURE_NAMES)[number];

export const SSTIX_FIXTURES_DIR = fileURLToPath(new URL('../../../data/sstix/', import.meta.url));
export const SSTIX_SCHEMAS_DIR = fileURLToPath(new URL('../../../../src/modules/sstix/schemas/', import.meta.url));

export type StixLikeObject = Record<string, any> & { type: string; id: string };

export const sha256OfFile = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex');

export const readJsonFile = (path: string): any => JSON.parse(readFileSync(path, 'utf-8'));

export const loadSstixFixture = (name: SstixFixtureName): StixLikeObject[] => {
  return readJsonFile(`${SSTIX_FIXTURES_DIR}${name}.bundle.json`).objects;
};

export interface SstixFixturePayloads {
  e01: { id: string; payload: any }[]; // extension objects carried by notes
  e02: { id: string; payload: any }[]; // extension objects carried by infrastructures and identities
  e03: { id: string; payload: any }[]; // whole observation objects
}

export const extractSstixPayloads = (objects: StixLikeObject[]): SstixFixturePayloads => {
  const result: SstixFixturePayloads = { e01: [], e02: [], e03: [] };
  objects.forEach((object) => {
    if (object.type === STIX_TYPE_SSTIX_OBSERVATION) {
      result.e03.push({ id: object.id, payload: object });
    } else if (object.extensions?.[STIX_EXT_SSTIX_E01]) {
      result.e01.push({ id: object.id, payload: object.extensions[STIX_EXT_SSTIX_E01] });
    } else if (object.extensions?.[STIX_EXT_SSTIX_E02]) {
      result.e02.push({ id: object.id, payload: object.extensions[STIX_EXT_SSTIX_E02] });
    }
  });
  return result;
};

// Test-only E02 cases (several identifiers, identifiers that cannot identify a resource,
// E02 on an Identity). They are not part of the SSTIX package. The file is built by
// opencti-integration/tools/build_step2_cases.py; its reference IDs come from the
// package validator, not from the code under test.
export interface SstixE02Case {
  purpose: string;
  object: StixLikeObject;
  reference_ids: string[];
  main_id: string | null;
}

export interface SstixE02Cases {
  package_revision: string;
  producer: StixLikeObject;
  cases: Record<string, SstixE02Case>;
  packaged_carriers: { bundle: SstixFixtureName; id: string; type: string; reference_ids: string[] }[];
  identity_bundle: { file: string; identity_id: string; validator_exit_code: number; validator_report: any };
}

export const loadSstixE02Cases = (): SstixE02Cases => readJsonFile(`${SSTIX_FIXTURES_DIR}test-only/e02-cases.json`);

export const e02PayloadOf = (object: StixLikeObject): any => structuredClone(object.extensions[STIX_EXT_SSTIX_E02]);
