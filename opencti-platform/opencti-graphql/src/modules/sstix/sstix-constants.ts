import registry from './schemas/extension-registry.json';

// Every value below is read from the SSTIX package's extension registry
// (schemas/extension-registry.json, a byte-for-byte copy; see schemas/SOURCE.json).
// Nothing here is typed in by hand, so a package revision cannot drift from the code.

export type SstixComponent = 'E01' | 'E02' | 'E03';

export const SSTIX_MODEL_VERSION: string = registry.version;

// Extension Definition IDs
export const STIX_EXT_SSTIX_E01: string = registry.components.E01.id; // property extension on note
export const STIX_EXT_SSTIX_E02: string = registry.components.E02.id; // property extension on infrastructure and identity
export const STIX_EXT_SSTIX_E03: string = registry.components.E03.id; // new SCO sstix-observation
export const SSTIX_EXTENSION_IDS: Record<SstixComponent, string> = {
  E01: STIX_EXT_SSTIX_E01,
  E02: STIX_EXT_SSTIX_E02,
  E03: STIX_EXT_SSTIX_E03,
};

// STIX types that carry each component
export const SSTIX_CARRIER_STIX_TYPES: Record<SstixComponent, string[]> = {
  E01: registry.components.E01.carriers,
  E02: registry.components.E02.carriers,
  E03: registry.components.E03.carriers,
};
export const STIX_TYPE_SSTIX_OBSERVATION: string = registry.components.E03.carriers[0];

// JSON Schema identifiers ($id) of each component
export const SSTIX_SCHEMA_IDS: Record<SstixComponent, string> = {
  E01: registry.components.E01.schema_id,
  E02: registry.components.E02.schema_id,
  E03: registry.components.E03.schema_id,
};

// Identity (rules V03 and V06 of the model)
// Namespace of the computed IDs of E01 and E02 carriers
export const SSTIX_CARRIER_NAMESPACE: string = registry.identity.carrier_namespace;
// Namespace of the computed ID of an observation: the standard STIX SCO namespace
export const SSTIX_SCO_NAMESPACE: string = registry.identity.sco_namespace;
// Properties that identify an observation, hashed as one object
export const SSTIX_OBSERVATION_IDENTITY_FIELDS: string[] = registry.identity.observation_identity_fields;
// Properties of one scoped identifier that identify a resource
export const SSTIX_RESOURCE_IDENTITY_FIELDS: string[] = registry.identity.carrier_identity.e02_resource.input_fields;
