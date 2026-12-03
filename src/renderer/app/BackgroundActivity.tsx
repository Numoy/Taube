import { useEffect, useState, useSyncExternalStore } from 'react';
import {
  CheckCircle2,
  CircleAlert,
  Download,
  FileDown,
  LoaderCircle,
  Square,
  Upload,
  X,
} from 'lucide-react';
import { BackgroundJobsStore, jobActive } from './backgroundJobs';
import './background-activity.css';

function elapsed(started: number, ended: number) {
  const seconds = Math.max(0, Math.floor((ended - started) / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}
function bytes(value: number) {
  return value < 1024
    ? `${value} B`
    : value < 1024 * 1024
      ? `${(value / 1024).toFixed(1)} KiB`
      : `${(value / (1024 * 1024)).toFixed(1)} MiB`;
}
export function BackgroundActivity({ store }: { store: BackgroundJobsStore }) {
  const jobs = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const [now, setNow] = useState(Date.now);
  const active = jobs.some(jobActive);
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  return (
    <div className="background-activity">
      <div className="activity-heading">
        <strong>Activity</strong>
        <button
          className="subtle-button"
          disabled={!jobs.some((job) => !jobActive(job))}
          onClick={() => store.clearCompleted()}
        >
          Clear completed
        </button>
      </div>
      <div className="activity-list" role="list" aria-label="Background activity">
        {jobs.map((job) => {
          const Icon =
            job.state === 'completed'
              ? CheckCircle2
              : job.state === 'failed'
                ? CircleAlert
                : job.state === 'canceled'
                  ? Square
                  : job.kind === 'restore'
                    ? Upload
                    : job.kind === 'model'
                      ? Download
                      : FileDown;
          return (
            <article
              className={`activity-job activity-${job.state}`}
              key={job.id}
              role="listitem"
              aria-label={`${job.label} · ${job.state}`}
            >
              <div className="activity-job-title">
                {jobActive(job) ? (
                  <LoaderCircle size={14} className="spin" aria-hidden="true" />
                ) : (
                  <Icon size={14} aria-hidden="true" />
                )}
                <strong>{job.label}</strong>
                {jobActive(job) ? (
                  job.cancelable && (
                    <button
                      className="icon-button"
                      disabled={job.state === 'canceling'}
                      aria-label={`Cancel ${job.label}`}
                      title="Cancel operation"
                      onClick={() => void store.cancel(job.id)}
                    >
                      <Square size={12} />
                    </button>
                  )
                ) : (
                  <button
                    className="icon-button"
                    aria-label={`Dismiss ${job.label}`}
                    title="Dismiss activity"
                    onClick={() => store.dismiss(job.id)}
                  >
                    <X size={12} />
                  </button>
                )}
              </div>
              <p
                className="activity-origin"
                title={[job.origin.projectName, job.origin.sourceName].filter(Boolean).join(' · ')}
              >
                {job.origin.projectName}
                {job.origin.sourceName ? ` · ${job.origin.sourceName}` : ''}
              </p>
              <div className="activity-progress">
                <span>
                  {job.state === 'canceling'
                    ? 'Canceling…'
                    : job.state === 'running'
                      ? (job.phase ?? 'Running')
                      : { completed: 'Completed', failed: 'Failed', canceled: 'Canceled' }[
                          job.state
                        ]}
                </span>
                <time>{elapsed(job.startedAt, job.finishedAt ?? now)}</time>
              </div>
              {jobActive(job) && (
                <progress
                  aria-label={`${job.label} progress`}
                  {...(job.total && job.bytes !== undefined
                    ? { max: job.total, value: Math.min(job.bytes, job.total) }
                    : {})}
                />
              )}
              {(job.rows !== undefined || job.bytes !== undefined) && (
                <p className="activity-metrics">
                  {[
                    job.rows !== undefined ? `${job.rows.toLocaleString()} rows` : null,
                    job.bytes !== undefined ? bytes(job.bytes) : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              )}
              {job.path && (
                <p className="activity-path" title={job.path}>
                  {job.path}
                </p>
              )}
              {job.detail && <p className="activity-detail">{job.detail}</p>}
              {job.error && (
                <details className="activity-error">
                  <summary>
                    {job.state === 'canceled' ? 'Cancellation details' : 'Error details'}
                  </summary>
                  <p>{job.error}</p>
                </details>
              )}
            </article>
          );
        })}
        {!jobs.length && (
          <p className="activity-empty">
            Exports, backups, restores and model downloads appear here. Activity is kept for this
            window’s session.
          </p>
        )}
      </div>
    </div>
  );
}
