import { registerGraphqlSchema } from '../../graphql/schema';
import { SSTIX_E01_ATTRIBUTE, SSTIX_E02_ATTRIBUTE } from './sstix-names';
import sstixTypeDefs from './sstix.graphql';

// A payload is stored as canonical JSON text and returned as a JSON value
const payloadResolver = (attribute: string) => (entity: Record<string, any>) => {
  const stored = entity[attribute];
  return typeof stored === 'string' && stored.length > 0 ? JSON.parse(stored) : null;
};

const carrierResolvers = {
  [SSTIX_E02_ATTRIBUTE]: payloadResolver(SSTIX_E02_ATTRIBUTE),
};

const noteResolvers = {
  [SSTIX_E01_ATTRIBUTE]: payloadResolver(SSTIX_E01_ATTRIBUTE),
};

const sstixResolvers = {
  Infrastructure: carrierResolvers,
  Individual: carrierResolvers,
  Organization: carrierResolvers,
  Sector: carrierResolvers,
  System: carrierResolvers,
  Note: noteResolvers,
};

registerGraphqlSchema({
  schema: sstixTypeDefs,
  resolver: sstixResolvers,
});
