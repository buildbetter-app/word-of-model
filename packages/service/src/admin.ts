import { Count, GroupSlug, Identity, IsoDate, ReporterId, ReviewId, WomError, parseOutput, toWomError } from '@wom/contract';
import type { InviteCode } from '@wom/contract';
import { mintInvite, sha256 } from './secrets.ts';
import type { Store } from './store/index.ts';
import { utcDay } from './time.ts';

function checkGroup(group: GroupSlug): void {
  if (group === 'none' || !GroupSlug.safeParse(group).success) throw new WomError('invalid_request');
}

function checked<T>(run: () => T): T {
  try { return run(); } catch (error) { throw toWomError(error); }
}

export const admin: {
  createInvite(store: Store, group: GroupSlug, uses: number): { code: InviteCode };
  listInvites(store: Store): { group: GroupSlug; uses_left: number; created_on: IsoDate }[];
  listReporters(store: Store): {
    reporter_id: ReporterId;
    identity: Identity;
    group: GroupSlug | null;
    revoked: boolean;
    reviews: number;
    created_on: IsoDate;
  }[];
  revokeReporter(store: Store, id: ReporterId): void;
  setGroup(store: Store, id: ReporterId, group: GroupSlug | null): void;
  setReviewHidden(store: Store, id: ReviewId, hidden: boolean): void;
  backup(store: Store, path: string): Promise<void>;
} = {
  createInvite(store, group, uses) {
    checkGroup(group);
    if (!Number.isInteger(uses) || uses < 1 || uses > 1000) throw new WomError('invalid_request');
    return checked(() => {
      const code = mintInvite();
      store.addInvite(sha256(code), group, uses, utcDay(Date.now()));
      return { code };
    });
  },
  listInvites(store) {
    return checked(() => store.listInvites().map((row) => ({
      group: parseOutput(GroupSlug, row.group_slug), uses_left: parseOutput(Count, row.uses_left),
      created_on: parseOutput(IsoDate, row.created_on),
    })));
  },
  listReporters(store) {
    return checked(() => store.listReporters().map((row) => ({
      reporter_id: parseOutput(ReporterId, row.id), identity: parseOutput(Identity, row.identity),
      group: row.group_slug === null ? null : parseOutput(GroupSlug, row.group_slug), revoked: row.revoked === 1,
      reviews: parseOutput(Count, row.reviews), created_on: parseOutput(IsoDate, row.created_on),
    })));
  },
  revokeReporter(store, id) {
    if (!ReporterId.safeParse(id).success) throw new WomError('invalid_request');
    if (!checked(() => store.revokeReporter(id))) throw new WomError('not_found');
  },
  setGroup(store, id, group) {
    if (!ReporterId.safeParse(id).success) throw new WomError('invalid_request');
    if (group !== null) checkGroup(group);
    if (!checked(() => store.setGroup(id, group))) throw new WomError('not_found');
  },
  setReviewHidden(store, id, hidden) {
    if (!ReviewId.safeParse(id).success) throw new WomError('invalid_request');
    if (!checked(() => store.setReviewHidden(id, hidden))) throw new WomError('unknown_review');
  },
  async backup(store, path) {
    try { await store.backup(path); } catch { throw new WomError('internal'); }
  },
};
