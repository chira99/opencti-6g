import definitionsBundle from './schemas/extension-definitions.bundle.json';
import { SSTIX_EXTENSION_IDS } from './sstix-constants';

// The SSTIX Extension Definitions are constants shipped with the platform, not stored
// entities. They come from the package's schemas/extension-definitions.bundle.json
// (a byte-for-byte copy; see schemas/SOURCE.json) and are added to a bundle that
// carries SSTIX content when it is assembled for exchange.

export type SstixDefinitionObject = (typeof definitionsBundle.objects)[number];

const STIX_TYPE_EXTENSION_DEFINITION = 'extension-definition';
const STIX_TYPE_IDENTITY = 'identity';

// The three Extension Definition objects (E01, E02, E03)
export const SSTIX_EXTENSION_DEFINITIONS: SstixDefinitionObject[] = definitionsBundle.objects
  .filter((o) => o.type === STIX_TYPE_EXTENSION_DEFINITION);

// The Identity that the three definitions name as their creator
export const SSTIX_PRODUCER_IDENTITY: SstixDefinitionObject | undefined = definitionsBundle.objects
  .find((o) => o.type === STIX_TYPE_IDENTITY);

// Objects to append to an exchange bundle: the producer Identity first, then the definitions
export const SSTIX_DEFINITION_OBJECTS: SstixDefinitionObject[] = [
  ...(SSTIX_PRODUCER_IDENTITY ? [SSTIX_PRODUCER_IDENTITY] : []),
  ...SSTIX_EXTENSION_DEFINITIONS,
];

const SSTIX_EXTENSION_ID_SET = new Set<string>(Object.values(SSTIX_EXTENSION_IDS));
export const isSstixExtensionDefinitionId = (id: unknown): boolean => {
  return typeof id === 'string' && SSTIX_EXTENSION_ID_SET.has(id);
};
