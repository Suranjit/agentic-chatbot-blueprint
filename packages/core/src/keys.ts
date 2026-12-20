/**
 * Single-table key layout. Every key that holds user data starts with the tenant, so a request
 * from one tenant can never address another tenant's items.
 *
 *   T#<tenant>#S#<session>            META            session (gsi1: the owner's session list)
 *   T#<tenant>#S#<session>            TURN#<turn>     turn: status, lease, answer
 *   T#<tenant>#S#<session>#K#<key>    RECEIPT         idempotency receipt -> turn
 *   T#<tenant>#TURN#<turn>            SEQ#<n>         journal event n of a turn
 *   OUTBOX#<tenant>#<session>#<turn>  OUTBOX          dispatch not yet confirmed by a worker
 */
export const sessionPk = (tenant: string, session: string) => `T#${tenant}#S#${session}`;
export const META = 'META';
export const turnSk = (turn: string) => `TURN#${turn}`;
export const receiptPk = (tenant: string, session: string, key: string) =>
  `T#${tenant}#S#${session}#K#${key}`;
export const RECEIPT = 'RECEIPT';
export const journalPk = (tenant: string, turn: string) => `T#${tenant}#TURN#${turn}`;
export const seqSk = (seq: number) => `SEQ#${String(seq).padStart(8, '0')}`;
export const outboxPk = (tenant: string, session: string, turn: string) =>
  `OUTBOX#${tenant}#${session}#${turn}`;
export const OUTBOX = 'OUTBOX';
/** gsi1 partition that lists every pending outbox item, ordered by due time. */
export const OUTBOX_INDEX_PK = 'OUTBOX';
export const userSessionsGsiPk = (tenant: string, sub: string) => `T#${tenant}#U#${sub}`;
