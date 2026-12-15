import { beforeEach, describe, expect, it, vi } from 'vitest';
import { logApp } from '../../../../src/config/conf';
import { logSstixRefusal, reportSstixWorkMessage, SSTIX_REFUSAL_PREFIX, sstixRefusal, sstixWorkMessages } from '../../../../src/modules/sstix/sstix-work';
import type { AuthContext, AuthUser } from '../../../../src/types/user';

// Stage 1b, step 4: what this module refuses or does not apply is one warning in the log of
// the platform, with a fixed prefix, the ID of the object and the reason. A synchronizer has
// no work, so this line is where its refusals are read.

const user = {} as AuthUser;
const NOTE_ID = 'note--00000000-0000-4000-8000-000000000001';
const warnings: { message: string; data: Record<string, unknown> }[] = [];

beforeEach(() => {
  warnings.length = 0;
  vi.restoreAllMocks();
  vi.spyOn(logApp, 'warn').mockImplementation(((message: string, data: Record<string, unknown>) => {
    warnings.push({ message, data });
  }) as never);
});

describe('SSTIX refusals in the log of the platform', () => {
  it('should write the fixed prefix, the ID of the object and the reason', () => {
    logSstixRefusal(NOTE_ID, 'SSTIX_VERSION_NOT_APPLIED: the stored version is kept', { work_id: undefined });
    expect(SSTIX_REFUSAL_PREFIX).toEqual('[SSTIX-REFUSAL]');
    expect(warnings).toEqual([{
      message: `[SSTIX-REFUSAL] ${NOTE_ID}: SSTIX_VERSION_NOT_APPLIED: the stored version is kept`,
      data: { object_id: NOTE_ID, work_id: undefined },
    }]);
  });

  it('should say so when the object has no ID', () => {
    logSstixRefusal(undefined, 'a reason');
    logSstixRefusal(null, 'a reason');
    logSstixRefusal('', 'a reason');
    expect(warnings.map((warning) => warning.message)).toEqual(Array(3).fill('[SSTIX-REFUSAL] (no ID): a reason'));
  });

  it('should write the line of a refusal that is thrown, and keep the code and the data of the error', () => {
    const refusal = sstixRefusal('SSTIX_EDIT_NOT_ALLOWED', NOTE_ID, 'SSTIX_EDIT_NOT_ALLOWED: nothing was changed.', { http_status: 400, id: NOTE_ID });
    expect(refusal.message).toEqual('SSTIX_EDIT_NOT_ALLOWED: nothing was changed.');
    expect(refusal.extensions).toEqual({ code: 'SSTIX_EDIT_NOT_ALLOWED', data: { http_status: 400, id: NOTE_ID } });
    expect(warnings).toEqual([{
      message: `[SSTIX-REFUSAL] ${NOTE_ID}: SSTIX_EDIT_NOT_ALLOWED: nothing was changed.`,
      data: { object_id: NOTE_ID, code: 'SSTIX_EDIT_NOT_ALLOWED' },
    }]);
  });

  it('should write the line without a work, as on the path of a synchronizer, and add nothing to a work', async () => {
    const append = vi.spyOn(sstixWorkMessages, 'append').mockResolvedValue(undefined);
    await reportSstixWorkMessage({} as AuthContext, user, 'SSTIX_VERSION_NOT_APPLIED: kept', NOTE_ID);
    expect(warnings.map((warning) => warning.message)).toEqual([`[SSTIX-REFUSAL] ${NOTE_ID}: SSTIX_VERSION_NOT_APPLIED: kept`]);
    expect(append).not.toHaveBeenCalled();
  });

  it('should write the line and the message of the work when there is a work', async () => {
    const append = vi.spyOn(sstixWorkMessages, 'append').mockResolvedValue(undefined);
    const context = { workId: 'work_1' } as unknown as AuthContext;
    await reportSstixWorkMessage(context, user, 'SSTIX_FIELD_CONFLICT: kept', NOTE_ID);
    expect(warnings).toEqual([{ message: `[SSTIX-REFUSAL] ${NOTE_ID}: SSTIX_FIELD_CONFLICT: kept`, data: { object_id: NOTE_ID, work_id: 'work_1' } }]);
    expect(append).toHaveBeenCalledWith(context, user, 'work_1', 'SSTIX_FIELD_CONFLICT: kept');
  });

  it('should not fail an import when the work cannot be written', async () => {
    vi.spyOn(sstixWorkMessages, 'append').mockRejectedValue(new Error('down'));
    await expect(reportSstixWorkMessage({ workId: 'work_1' } as unknown as AuthContext, user, 'SSTIX_FIELD_CONFLICT: kept', NOTE_ID)).resolves.toBeUndefined();
    expect(warnings.map((warning) => warning.message)).toEqual([
      `[SSTIX-REFUSAL] ${NOTE_ID}: SSTIX_FIELD_CONFLICT: kept`,
      '[SSTIX] Cannot add a message to the work',
    ]);
  });
});
