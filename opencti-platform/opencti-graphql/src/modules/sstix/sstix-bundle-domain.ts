import { FunctionalError } from '../../config/errors';
import { stixLoadByIds } from '../../database/middleware';
import type { AuthContext, AuthUser } from '../../types/user';
import { sstixExchangeBundle } from './sstix-export';
import { SSTIX_LOAD_ARTIFACT_PAYLOAD } from './sstix-loader';

// The exchange bundle of a set of objects: the one entry point of stage 1a. It is not
// wired to streams, TAXII, the export connectors or the user interface.

export const SSTIX_EXCHANGE_BUNDLE_MAX_IDS = 5000;

// The objects are loaded as any STIX export loads them, with the rights of the requesting
// user, so an object the user may not see is left out. They come in the order asked for.
// This load also asks for the bytes of Artifacts (sstix-loader.ts).
export const sstixExchangeBundleByIds = async (context: AuthContext, user: AuthUser, ids: string[]): Promise<string> => {
  const wanted = [...new Set(ids)];
  if (wanted.length > SSTIX_EXCHANGE_BUNDLE_MAX_IDS) {
    throw FunctionalError(`An SSTIX exchange bundle takes at most ${SSTIX_EXCHANGE_BUNDLE_MAX_IDS} IDs`, { received: wanted.length });
  }
  const opts = { [SSTIX_LOAD_ARTIFACT_PAYLOAD]: true } as Parameters<typeof stixLoadByIds>[3];
  const loaded = await stixLoadByIds(context, user, wanted, opts) as { id: string; extensions?: Record<string, unknown> }[];
  // Two of the IDs asked for can name the same object
  const seen = new Set<string>();
  const objects = loaded.filter((object) => {
    if (seen.has(object.id)) {
      return false;
    }
    seen.add(object.id);
    return true;
  });
  return JSON.stringify(sstixExchangeBundle(objects));
};
