import { registerGraphqlSchema } from '../../graphql/schema';
import { SSTIX_E02_ATTRIBUTE } from './sstix-carrier';
import sstixTypeDefs from './sstix.graphql';

// The payload is stored as canonical JSON text and returned as a JSON value
const carrierResolvers = {
  [SSTIX_E02_ATTRIBUTE]: (entity: Record<string, any>) => {
    const stored = entity[SSTIX_E02_ATTRIBUTE];
    return typeof stored === 'string' && stored.length > 0 ? JSON.parse(stored) : null;
  },
};

const sstixResolvers = {
  Infrastructure: carrierResolvers,
  Individual: carrierResolvers,
  Organization: carrierResolvers,
  Sector: carrierResolvers,
  System: carrierResolvers,
};

registerGraphqlSchema({
  schema: sstixTypeDefs,
  resolver: sstixResolvers,
});
