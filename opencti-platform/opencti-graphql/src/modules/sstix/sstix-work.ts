import type { GraphQLError } from 'graphql';
import { logApp } from '../../config/conf';
import { error } from '../../config/errors';
import type { AuthContext, AuthUser } from '../../types/user';
import { now } from '../../utils/format';

// Messages of an importing work. The SSTIX write path uses them to say that an incoming
// object was accepted but a part of it was not applied.

const MAX_WORK_MESSAGES = 100;

// Writes one line into the messages of a work. Held in an object so that a test can
// replace it: the real one needs the database.
export const sstixWorkMessages = {
  append: async (context: AuthContext, user: AuthUser, workId: string, message: string): Promise<void> => {
    // Loaded on demand: these modules import the write path, which imports this file
    const { loadWorkById } = await import('../../domain/work');
    const { elUpdate } = await import('../../database/engine');
    const work = await loadWorkById(context, user, workId);
    if (work) {
      const source = `if (ctx._source.messages == null) { ctx._source.messages = []; }
        if (ctx._source.messages.length < ${MAX_WORK_MESSAGES}) { ctx._source.messages.add(["timestamp": params.now, "message": params.message]); }`;
      await elUpdate(context, work._index, workId, { script: { source, lang: 'painless', params: { now: now(), message } } });
    }
  },
};

// Everything the rules of this module refuse or do not apply is written to the log of the
// platform as one warning: this prefix, the ID of the object, the reason. An import by a
// connector also has its work (below). A synchronizer has no work: this line is where
// its refusals are read. The ID is the one of the incoming object for something that
// arrives, and the one of the stored object for an edit, a deletion or a merge made here.
export const SSTIX_REFUSAL_PREFIX = '[SSTIX-REFUSAL]';
export const logSstixRefusal = (objectId: string | undefined | null, reason: string, data: Record<string, unknown> = {}): void => {
  const named = typeof objectId === 'string' && objectId.length > 0 ? objectId : '(no ID)';
  logApp.warn(`${SSTIX_REFUSAL_PREFIX} ${named}: ${reason}`, { object_id: objectId ?? undefined, ...data });
};

// The error of a refusal; its line in the log is written on the way
export const sstixRefusal = (code: string, objectId: string | undefined | null, message: string, data: Record<string, unknown> = {}): GraphQLError => {
  logSstixRefusal(objectId, message, { code });
  return error(code, message, data);
};

// Adds a line to the messages of the work that is importing the object, and writes the
// same line to the log (logSstixRefusal). Reporting must never fail an import, so every
// problem here ends in a log line.
export const reportSstixWorkMessage = async (context: AuthContext, user: AuthUser, message: string, objectId?: string | null): Promise<void> => {
  logSstixRefusal(objectId, message, { work_id: context.workId });
  if (!context.workId) {
    return;
  }
  try {
    await sstixWorkMessages.append(context, user, context.workId, message);
  } catch (e) {
    logApp.warn('[SSTIX] Cannot add a message to the work', { work_id: context.workId, cause: e });
  }
};
