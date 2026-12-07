declare const __TAUBE_BUILD__: {
  version: string;
  revision: string;
  dirty: boolean;
  sourceHash: string;
};
export const buildInfo =
  typeof __TAUBE_BUILD__ === 'undefined'
    ? { version: 'development', revision: 'unknown', dirty: true, sourceHash: '' }
    : __TAUBE_BUILD__;
