import { v5 as uuidv5 } from 'uuid';
import { canonicalJson } from './sstix-canonical';
import { SSTIX_OBSERVATION_IDENTITY_FIELDS, SSTIX_SCO_NAMESPACE, STIX_EXT_SSTIX_E03, STIX_TYPE_SSTIX_OBSERVATION } from './sstix-constants';

// E03: the sstix-observation object, a source-recorded metric, occurrence or state.
// Pure functions only: identity (rule V06 of the model), the stored body, derived
// attributes and the display value. No database access here.

export type SstixObservationKind = 'metric' | 'occurrence' | 'state';
export type SstixObservationObject = Record<string, any>;
export type SstixObservationBody = Record<string, any>;

const OBSERVATION_ID_PREFIX = `${STIX_TYPE_SSTIX_OBSERVATION}--`;
const STIX_SPEC_VERSION = '2.1';
const E03_EXTENSION_ENTRY = { extension_type: 'new-sco' };

// Properties of the STIX object that are not part of the stored body: the platform
// holds them itself (type, ID, markings) or they are constants of the type.
const NOT_IN_BODY = ['type', 'id', 'spec_version', 'extensions', 'object_marking_refs'];

const isPresent = (value: unknown): boolean => value !== undefined && value !== null && value !== '';

// The object that is hashed: exactly the identity properties, as one object
export const observationIdentityInput = (observation: SstixObservationObject): Record<string, unknown> => {
  const input: Record<string, unknown> = {};
  SSTIX_OBSERVATION_IDENTITY_FIELDS.forEach((field) => {
    if (field in observation) {
      input[field] = observation[field];
    }
  });
  return input;
};

// sstix-observation--UUIDv5(STIX SCO namespace, canonical JSON of the identity input)
export const computeObservationId = (observation: SstixObservationObject): string => {
  return `${OBSERVATION_ID_PREFIX}${uuidv5(canonicalJson(observationIdentityInput(observation)), SSTIX_SCO_NAMESPACE)}`;
};

// What is stored of an observation: everything its producer sent, except NOT_IN_BODY.
// References inside it stay as received; they are never resolved or rewritten.
export const observationBodyOf = (observation: SstixObservationObject): SstixObservationBody => {
  const body: SstixObservationBody = { ...observation };
  NOT_IN_BODY.forEach((key) => {
    delete body[key];
  });
  return body;
};

// The STIX object of a stored body, without markings: what the JSON Schema of E03 describes
export const observationObjectOf = (id: string, body: SstixObservationBody): SstixObservationObject => {
  return {
    type: STIX_TYPE_SSTIX_OBSERVATION,
    spec_version: STIX_SPEC_VERSION,
    id,
    extensions: { [STIX_EXT_SSTIX_E03]: { ...E03_EXTENSION_ENTRY } },
    ...observationBodyOf(body),
  };
};

// The entry that marks an exported object as an sstix-observation
export const observationExtensionEntry = (): Record<string, unknown> => ({ [STIX_EXT_SSTIX_E03]: { ...E03_EXTENSION_ENTRY } });

// An observation holds exactly one of "metric", "occurrence" and "state" (checked by the JSON Schema)
export const observationKindOf = (body: SstixObservationBody): SstixObservationKind | undefined => {
  if (body.metric !== undefined) {
    return 'metric';
  }
  if (body.occurrence !== undefined) {
    return 'occurrence';
  }
  return body.state !== undefined ? 'state' : undefined;
};

const observationCodeOf = (body: SstixObservationBody): unknown => {
  return body.metric?.metric_code ?? body.occurrence?.event_kind ?? body.state?.item_code;
};

// A code is a short word or a URN; of a URN the last part is what a reader recognises
const shortCode = (code: unknown): string => {
  const text = String(code);
  const lastPart = text.substring(text.lastIndexOf(':') + 1);
  return lastPart.length > 0 ? lastPart : text;
};

const scalarText = (value: unknown): string | undefined => {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return undefined;
};

// A line a reader can recognise the observation by, for example
// "rrc-request-count = 20000 count", "queue-limit = 3" or "alarm-event (raised)".
// It is a label, not an identifier: two observations can have the same one.
export const observationDisplay = (body: SstixObservationBody): string | undefined => {
  const code = observationCodeOf(body);
  if (!isPresent(code)) {
    return undefined;
  }
  const name = shortCode(code);
  const kind = observationKindOf(body);
  if (kind === 'occurrence') {
    const detail = body.occurrence.occurrence_detail ?? {};
    const qualifier = [body.occurrence.procedure_phase, detail.lifecycle, detail.decision, detail.outcome, detail.result, detail.execution_status]
      .map((candidate) => scalarText(candidate))
      .find((candidate) => candidate !== undefined && candidate.length > 0);
    return qualifier ? `${name} (${shortCode(qualifier)})` : name;
  }
  const valueHolder = kind === 'metric' ? body.metric : body.state?.current_value ?? {};
  const value = scalarText(valueHolder.value);
  if (value === undefined) {
    return name;
  }
  const unit = scalarText(valueHolder.unit) ?? scalarText(valueHolder.raw_unit);
  return unit ? `${name} = ${value} ${unit}` : `${name} = ${value}`;
};

const timeOf = (value: unknown): string | undefined => {
  if (typeof value !== 'string' || Number.isNaN(new Date(value).getTime())) {
    return undefined;
  }
  return new Date(value).toISOString();
};

// Scalar attributes derived from the body, for search, filters, sorting and display.
// Never used to rebuild it. A value that the body does not have is left out.
export const deriveE03Attributes = (body: SstixObservationBody): Record<string, string | number> => {
  const derived: Record<string, string | number> = {};
  const setText = (name: string, value: unknown) => {
    if (isPresent(value)) {
      derived[name] = String(value);
    }
  };
  const sourceKey = body.source_key ?? {};
  setText('x_sstix_source_namespace', sourceKey.source_namespace);
  setText('x_sstix_source_revision', sourceKey.source_revision);
  setText('x_sstix_locator_scheme', sourceKey.locator_scheme);
  setText('x_sstix_record_locator', sourceKey.record_locator);
  setText('x_sstix_projection_key', body.projection_key);
  setText('x_sstix_interpretation_version', body.interpretation_version);
  setText('x_sstix_payload_kind', observationKindOf(body));
  setText('x_sstix_code', observationCodeOf(body));
  if (typeof body.metric?.value === 'number' && Number.isFinite(body.metric.value)) {
    derived.x_sstix_metric_value = body.metric.value;
  }
  // The first source time is the one the observation is placed at
  const firstTime = Array.isArray(body.source_times) ? body.source_times[0] ?? {} : {};
  setText('x_sstix_time_start', timeOf(firstTime.utc_start));
  setText('x_sstix_time_end', timeOf(firstTime.utc_end));
  setText('x_sstix_display', observationDisplay(body));
  return derived;
};
