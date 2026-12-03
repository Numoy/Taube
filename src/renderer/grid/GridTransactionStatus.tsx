import type { TransactionStatus } from '../../shared/types';

export function GridTransactionStatus({
  transaction,
  pending,
  elsewhere = 0,
}: {
  transaction: TransactionStatus;
  pending: number;
  elsewhere?: number;
}) {
  const local = pending + elsewhere > 0;
  let state = 'No pending changes';
  if (transaction.connectionLost) state = 'Connection lost';
  else if (transaction.state === 'failed') state = 'Transaction failed';
  else if (transaction.gridPending) state = 'Uncommitted transaction';
  else if (transaction.state === 'transaction') state = 'Transaction open';
  else if (local) state = 'Staged locally';

  return (
    <span
      className="grid-tx-status"
      data-failed={transaction.state === 'failed' || transaction.connectionLost}
      role="status"
      aria-label="Transaction status"
      aria-atomic="true"
    >
      {local && (
        <span className="grid-tx-count">
          {pending > 0 && (
            <span>
              {pending} pending row{pending === 1 ? '' : 's'}
            </span>
          )}
          {pending > 0 && elsewhere > 0 && ' · '}
          {elsewhere > 0 && (
            <span title="Locally staged rows in other results sharing this session">
              {elsewhere}{' '}
              {pending
                ? 'elsewhere'
                : elsewhere === 1
                  ? 'row in another result'
                  : 'rows in other results'}
            </span>
          )}
        </span>
      )}
      <span>{state}</span>
      {!local &&
        transaction.gridPending &&
        !transaction.connectionLost &&
        transaction.state !== 'failed' && <small>Changes submitted</small>}
    </span>
  );
}
