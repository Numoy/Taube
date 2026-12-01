import { useState, useSyncExternalStore } from 'react';
import { BackgroundJobsStore } from './backgroundJobs';

export function useBackgroundJobs() {
  const [store] = useState(() => new BackgroundJobsStore());
  useSyncExternalStore(store.subscribe, store.getSnapshot);
  return store;
}
