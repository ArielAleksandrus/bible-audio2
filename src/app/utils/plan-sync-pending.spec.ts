import { PlanSyncPending } from './plan-sync-pending';

describe('PlanSyncPending (local changes the cloud has not confirmed)', () => {
  const memory = () => {
    const data = new Map<string, string>();
    return {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
      data,
    };
  };

  it('survives the app being closed (a new instance reads the same storage)', () => {
    const storage = memory();
    new PlanSyncPending(storage).markSaved('u1', 'p', 100);
    const reopened = new PlanSyncPending(storage);
    expect(reopened.hasSave('u1', 'p')).toBe(true);
    expect(reopened.saves('u1')).toEqual(['p']);
  });

  it('a confirmation of an older save does not forget a newer one', () => {
    const p = new PlanSyncPending(memory());
    p.markSaved('u1', 'p', 200);
    p.ackSaved('u1', 'p', 100);
    expect(p.hasSave('u1', 'p')).toBe(true);
    p.ackSaved('u1', 'p', 200);
    expect(p.hasSave('u1', 'p')).toBe(false);
  });

  it('deleting replaces a pending save, and saving again cancels the delete', () => {
    const p = new PlanSyncPending(memory());
    p.markSaved('u1', 'p', 1);
    p.markDeleted('u1', 'p');
    expect(p.hasSave('u1', 'p')).toBe(false);
    expect(p.deletes('u1')).toEqual(['p']);
    p.markSaved('u1', 'p', 2);
    expect(p.deletes('u1')).toEqual([]);
  });

  it('keeps one list per account and removes the key when empty', () => {
    const storage = memory();
    const p = new PlanSyncPending(storage);
    p.markSaved('u1', 'p', 1);
    expect(p.hasSave('u2', 'p')).toBe(false);
    p.ackSaved('u1', 'p', 1);
    expect(storage.data.size).toBe(0);
  });

  it('broken storage content reads as empty', () => {
    const storage = memory();
    storage.setItem('planSyncPending:u1', '{not json');
    expect(new PlanSyncPending(storage).saves('u1')).toEqual([]);
  });
});
