import type { BirdSQLApi } from '../../shared/types';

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
  | 'restoreDatabase'
  | 'exportResult'
  | 'cancelResultExport';

export type DatabaseSessionApi = Pick<BirdSQLApi, DatabaseOperation>;
export type ProjectApi = Omit<BirdSQLApi, DatabaseOperation>;
