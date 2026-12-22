import { lazy } from 'react';
import type { PostgresExtensionPlugin } from '../types';

export const pgCronExtension: PostgresExtensionPlugin = {
  id: 'pg_cron',
  pgExtensionNames: ['pg_cron'],
  label: 'pg_cron',
  description:
    'Inspect scheduled cron.job definitions and cron.job_run_details run history with decoded schedules.',
  capabilities: ['Cron schedule view', 'SQL completion'],
  matchesColumn: ({ column, schema }) =>
    !!schema?.extensions?.some((ext) => ext.name.toLowerCase() === 'pg_cron') &&
    column.name.toLowerCase() === 'schedule',
  resultViews: [
    {
      id: 'pg-cron-jobs',
      label: 'Cron Jobs',
      supports: (statement) => {
        const names = new Set(statement.columns.map((c) => c.name.toLowerCase()));
        return (
          (names.has('jobid') && names.has('schedule') && names.has('command')) ||
          (names.has('jobid') && names.has('status') && names.has('start_time'))
        );
      },
      Component: lazy(() => import('./PgCronView')),
    },
  ],
  completion: {
    priorityFunctions: [
      'cron.schedule',
      'cron.schedule_in_database',
      'cron.unschedule',
      'cron.alter_job',
    ],
  },
};
