import { logApp } from '../../config/conf';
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

// Adds a line to the messages of the work that is importing the object. Reporting must
// never fail an import, so every problem here ends in a log line.
export const reportSstixWorkMessage = async (context: AuthContext, user: AuthUser, message: string): Promise<void> => {
  logApp.warn(`[SSTIX] ${message}`, { work_id: context.workId });
  if (!context.workId) {
    return;
  }
  try {
    await sstixWorkMessages.append(context, user, context.workId, message);
  } catch (e) {
    logApp.warn('[SSTIX] Cannot add a message to the work', { work_id: context.workId, cause: e });
  }
};
