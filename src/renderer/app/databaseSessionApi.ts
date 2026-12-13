import type { TaubeApi } from '../../shared/types';

type DatabaseOperation =
  | 'connect'
  | 'disconnect'
  | 'schema'
  | 'setSearchPath'
  | 'execute'
  | 'openTable'
  | 'gridPage'
  | 'refreshGridResult'
  | 'describeGridResult'
  | 'restoreGridResult'
  | 'manageGridResults'
  | 'submitGrid'
  | 'transactionStatus'
  | 'finishTransaction'
  | 'cancel'
  | 'transformPostgisGeometries'
  | 'restoreDatabase'
  | 'exportResult'
  | 'cancelResultExport';

export type DatabaseSessionApi = Pick<TaubeApi, DatabaseOperation>;
export type ProjectApi = Omit<TaubeApi, DatabaseOperation>;
