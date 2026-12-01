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

// Test-only E01 cases and the reference IDs of the packaged E01 notes. The file is built by
// opencti-integration/tools/build_step3_cases.py. The package validator does not recompute
// note IDs, so the reference IDs come from that script's own implementation of the recipes.
export interface SstixE01Case {
  purpose: string;
  object: StixLikeObject;
  kind: 'record' | 'assertion' | null;
  computed_id: string | null;
  main_id_when_new: string | null;
}

export interface SstixE01Cases {
  package_revision: string;
  packaged: Record<SstixFixtureName, { id: string; kind: 'record' | 'assertion'; computed_id: string }[]>;
  support: StixLikeObject[];
  cases: Record<string, SstixE01Case>;
}

export const loadSstixE01Cases = (): SstixE01Cases => readJsonFile(`${SSTIX_FIXTURES_DIR}test-only/e01-cases.json`);

export const e01PayloadOf = (object: StixLikeObject): any => structuredClone(object.extensions?.[STIX_EXT_SSTIX_E01]);

// The creation input of a note as the import path builds it from a STIX object:
// the references as received next to the payload, the text unchanged
export const noteInputOf = (object: StixLikeObject): Record<string, any> => {
  const input: Record<string, any> = {
    stix_id: object.id,
    content: object.content,
    created: object.created,
    modified: object.modified,
  };
  const payload = e01PayloadOf(object);
  if (payload !== undefined) {
    input.x_sstix_e01 = payload;
    input.x_sstix_created_by_ref = object.created_by_ref;
    input.x_sstix_object_refs = structuredClone(object.object_refs ?? []);
  }
  return input;
};

// Test-only E03 cases and the reference IDs of the packaged observations. The file is built
// by opencti-integration/tools/build_step4_cases.py. Every packaged observation already has
// its computed ID, which the package validator recomputes as well (rule V06).
export interface SstixE03Case {
  purpose: string;
  object: StixLikeObject;
  computed_id: string | null;
  expected: 'stored' | 'unchanged' | 'rejected';
  error: string | null;
}

export interface SstixE03Cases {
  package_revision: string;
  packaged: Record<SstixFixtureName, { id: string; kind: 'metric' | 'occurrence' | 'state'; computed_id: string }[]>;
  cases: Record<string, SstixE03Case>;
}

export const loadSstixE03Cases = (): SstixE03Cases => readJsonFile(`${SSTIX_FIXTURES_DIR}test-only/e03-cases.json`);

// Every packaged observation, with the bundle it comes from
export const loadPackagedObservations = (): { bundle: SstixFixtureName; object: StixLikeObject }[] => {
  return SSTIX_FIXTURE_NAMES.flatMap((bundle) => loadSstixFixture(bundle)
    .filter((object) => object.type === STIX_TYPE_SSTIX_OBSERVATION)
    .map((object) => ({ bundle, object })));
};

// Test-only relationship cases (not part of the SSTIX package), built by
// SSTIX data model/opencti-integration/tools/build_step5_cases.py. They refer to objects
// of the packaged rrc-storm bundle.
export interface SstixRelationshipCases {
  supporting_bundle: SstixFixtureName;
  extension_id_e01: string;
  sstix_relationship_types: string[];
  added_pair: { relationship_type: string; source_type: string; target_type: string; packaged_example: string };
  packaged: Record<SstixFixtureName, { id: string; relationship_type: string; source_type: string; target_type: string }[]>;
  cases: Record<string, { purpose: string; objects: StixLikeObject[]; relationship: string; note?: string; expected: string; error?: string }>;
}
export const loadSstixRelationshipCases = (): SstixRelationshipCases => readJsonFile(`${SSTIX_FIXTURES_DIR}test-only/relationship-cases.json`);
