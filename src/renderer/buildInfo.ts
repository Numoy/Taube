declare const __BIRDSQL_BUILD__: {
  version: string;
  revision: string;
  dirty: boolean;
  sourceHash: string;
};
export const buildInfo =
  typeof __BIRDSQL_BUILD__ === 'undefined'
    ? { version: 'development', revision: 'unknown', dirty: true, sourceHash: '' }
    : __BIRDSQL_BUILD__;
