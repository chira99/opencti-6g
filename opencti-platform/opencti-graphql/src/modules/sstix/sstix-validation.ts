import Ajv2020 from 'ajv/dist/2020';
import type { AnySchema, ErrorObject, ValidateFunction } from 'ajv';
import addFormats from 'ajv-formats';
import { FunctionalError, UnsupportedError } from '../../config/errors';
import commonSchema from './schemas/common.schema.json';
import e01Schema from './schemas/e01.schema.json';
import e02Schema from './schemas/e02.schema.json';
import e03Schema from './schemas/e03.schema.json';
import { SSTIX_SCHEMA_IDS, type SstixComponent } from './sstix-constants';

// Structural validation of SSTIX payloads against the packaged JSON Schemas
// (draft 2020-12, shared definitions in common.schema.json, referenced by $id).
//
// What is validated:
//   E01 - the extension object carried by a note
//   E02 - the extension object carried by an infrastructure or an identity
//   E03 - the whole sstix-observation object, as the schema describes all of it
//
// Boundary. This is JSON Schema validation only. The semantic rules of the SSTIX
// validator (validator/validate.py, rules V01 to V27) need the whole bundle and are
// not enforced here, so a payload accepted by this module can still be rejected by
// the SSTIX validator. The attribute system's own schemaDef check is not used for
// these payloads: it is a draft-07 validator without a schema registry.

export interface SstixSchemaIssue {
  path: string; // JSON pointer inside the payload, '' for the payload itself
  keyword: string; // JSON Schema keyword that failed
  message: string;
}

const MAX_REPORTED_ISSUES = 20;
const ANNOTATION_KEYWORD_PREFIX = 'x-sstix-';

const SCHEMAS: Record<SstixComponent, AnySchema> = {
  E01: e01Schema as AnySchema,
  E02: e02Schema as AnySchema,
  E03: e03Schema as AnySchema,
};

// The packaged schemas carry annotation keywords (x-sstix-field-groups, ...). They
// have no validation meaning; they are declared so that Ajv can stay in strict mode.
const collectAnnotationKeywords = (node: unknown, found: Set<string>): Set<string> => {
  if (Array.isArray(node)) {
    node.forEach((item) => collectAnnotationKeywords(item, found));
  } else if (node !== null && typeof node === 'object') {
    Object.entries(node).forEach(([key, value]) => {
      if (key.startsWith(ANNOTATION_KEYWORD_PREFIX)) {
        found.add(key);
      } else {
        collectAnnotationKeywords(value, found);
      }
    });
  }
  return found;
};

const getCompiledSchema = (ajv: Ajv2020, component: SstixComponent): ValidateFunction => {
  const validate = ajv.getSchema(SSTIX_SCHEMA_IDS[component]);
  if (!validate) {
    throw UnsupportedError('SSTIX schema is not registered', { component, schema_id: SSTIX_SCHEMA_IDS[component] });
  }
  return validate;
};

let validators: Record<SstixComponent, ValidateFunction> | undefined;

// Compiled on first use: the schemas are large and most platform start-ups never need them
const getValidators = (): Record<SstixComponent, ValidateFunction> => {
  if (!validators) {
    // Unknown keywords and formats in a schema are an error (strictSchema). The stylistic
    // strict checks are off: the packaged schemas are valid draft 2020-12 and use, for
    // example, "not: { required: [...] }" on a property declared one level up.
    // allErrors stays off: validation stops at the first failing keyword, which bounds the work done on a hostile payload
    const ajv = new Ajv2020({
      strictSchema: true,
      strictNumbers: true,
      strictTypes: false,
      strictTuples: false,
      strictRequired: false,
      allErrors: false,
    });
    addFormats(ajv, ['date-time', 'uri']);
    const annotations = new Set<string>();
    [commonSchema, e01Schema, e02Schema, e03Schema].forEach((schema) => collectAnnotationKeywords(schema, annotations));
    ajv.addVocabulary([...annotations]);
    // The schemas reference each other by $id (E01 uses definitions of E03, all use the
    // common ones), so every schema is registered before any of them is compiled.
    ajv.addSchema([commonSchema as AnySchema, SCHEMAS.E01, SCHEMAS.E02, SCHEMAS.E03]);
    validators = {
      E01: getCompiledSchema(ajv, 'E01'),
      E02: getCompiledSchema(ajv, 'E02'),
      E03: getCompiledSchema(ajv, 'E03'),
    };
  }
  return validators;
};

const toIssue = (error: ErrorObject): SstixSchemaIssue => {
  const detail = error.keyword === 'additionalProperties' && error.params?.additionalProperty
    ? ` (${error.params.additionalProperty})`
    : '';
  return {
    path: error.instancePath,
    keyword: error.keyword,
    message: `${error.message ?? 'does not match the schema'}${detail}`,
  };
};

// Returns the reasons why a payload does not match its schema; an empty list means it matches
export const checkSstixPayload = (component: SstixComponent, payload: unknown): SstixSchemaIssue[] => {
  const validate = getValidators()[component];
  if (validate(payload)) {
    return [];
  }
  return (validate.errors ?? []).map((error) => toIssue(error));
};

// Throws when a payload does not match its schema. Nothing is stored in that case.
export const assertSstixPayload = (component: SstixComponent, payload: unknown): void => {
  const issues = checkSstixPayload(component, payload);
  if (issues.length > 0) {
    const [first] = issues;
    throw FunctionalError(`SSTIX ${component} payload does not match its JSON Schema: ${first.path || '/'} ${first.message}`, {
      component,
      schema_id: SSTIX_SCHEMA_IDS[component],
      issues_count: issues.length,
      issues: issues.slice(0, MAX_REPORTED_ISSUES),
    });
  }
};
