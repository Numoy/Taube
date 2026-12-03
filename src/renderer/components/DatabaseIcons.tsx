import { forwardRef } from 'react';
import type { ReactNode, SVGProps } from 'react';

export type DatabaseIconProps = SVGProps<SVGSVGElement> & {
  size?: number | string;
  absoluteStrokeWidth?: boolean;
};

function createIcon(name: string, shapes: ReactNode) {
  const Icon = forwardRef<SVGSVGElement, DatabaseIconProps>(function Icon(
    { size = 16, strokeWidth = 1.2, absoluteStrokeWidth, children, ...props },
    ref,
  ) {
    const width =
      absoluteStrokeWidth && typeof size === 'number'
        ? (Number(strokeWidth) * 16) / size
        : strokeWidth;
    return (
      <svg
        ref={ref}
        xmlns="http://www.w3.org/2000/svg"
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth={width}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
        {...props}
      >
        {shapes}
        {children}
      </svg>
    );
  });
  Icon.displayName = name;
  return Icon;
}

export const DatabaseIcon = createIcon(
  'DatabaseIcon',
  <>
    <ellipse cx="8" cy="3.3" rx="5.2" ry="1.9" />
    <path d="M2.8 3.3v9.3c0 1.1 2.3 2 5.2 2s5.2-.9 5.2-2V3.3M2.8 6.5c0 1.1 2.3 2 5.2 2s5.2-.9 5.2-2M2.8 9.5c0 1.1 2.3 2 5.2 2s5.2-.9 5.2-2" />
  </>,
);

export const TableIcon = createIcon(
  'TableIcon',
  <>
    <rect x="1.8" y="2.3" width="12.4" height="11.4" rx="1.1" />
    <path d="M2 5.6h12M5.8 2.5v11M9.9 5.8v7.5M2 9.7h12" />
    <path d="M2.3 2.8h11.4v2.3H2.3z" fill="currentColor" fillOpacity=".12" stroke="none" />
  </>,
);

export const SchemaIcon = createIcon(
  'SchemaIcon',
  <>
    <rect
      x="1.7"
      y="1.9"
      width="4.6"
      height="4.3"
      rx=".7"
      stroke="var(--birdsql-source-icon, #40b6e0)"
    />
    <path d="M4 6.4v4.5h3.4M4 8.1h3.4" />
    <rect x="8" y="6.3" width="6.1" height="3.7" rx=".7" />
    <rect x="8" y="11.6" width="6.1" height="2.4" rx=".6" />
  </>,
);

export const ColumnIcon = createIcon(
  'ColumnIcon',
  <>
    <rect x="2.2" y="2.2" width="11.6" height="11.6" rx="1" />
    <path d="M6.1 2.4v11.2" />
  </>,
);

export const PrimaryKeyIcon = createIcon(
  'PrimaryKeyIcon',
  <>
    <circle cx="5.4" cy="5.2" r="3" stroke="var(--birdsql-key-icon, #d4b05c)" />
    <path d="m7.6 7.3 5.1 5.1h1v-2M10.1 9.8l1.5-1.5" stroke="var(--birdsql-key-icon, #d4b05c)" />
  </>,
);

export const FolderIcon = createIcon(
  'FolderIcon',
  <path d="M1.8 5V3.3c0-.6.4-1 1-1h3.4L8 4.1h5.1c.6 0 1 .5 1 1v7.1c0 .6-.4 1-1 1H2.8c-.6 0-1-.4-1-1Z" />,
);

export const ServicesIcon = createIcon(
  'ServicesIcon',
  <>
    <path d="m5.1 1.7 6 .1 3 6.2-3.2 6.2H5L1.9 8Z" />
    <path d="m6.5 5.3 4.1 2.6-4.1 2.8Z" />
  </>,
);

export const OutputIcon = createIcon(
  'OutputIcon',
  <>
    <rect x="1.6" y="2.8" width="12.8" height="10.3" rx="1" />
    <path d="m4 5.4 2.5 2.3L4 10M8.3 10h3.2" />
  </>,
);

export const QueryConsoleIcon = createIcon(
  'QueryConsoleIcon',
  <>
    <path d="M3 1.6h6.5l3.5 3.5v8.3c0 .6-.4 1-1 1H3c-.6 0-1-.4-1-1V2.6c0-.6.4-1 1-1ZM9.5 1.9v3.3h3.2" />
    <path d="m4.3 7.4 2.2 1.9-2.2 1.9M8 11.2h2.4" stroke="var(--birdsql-source-icon, #40b6e0)" />
  </>,
);

export const NewConsoleIcon = createIcon(
  'NewConsoleIcon',
  <>
    <path d="M9.3 2H3c-.6 0-1 .4-1 1v10c0 .6.4 1 1 1h9c.6 0 1-.4 1-1v-5M11.8 1v5M9.3 3.5h5M4.2 6.3l2 1.8-2 1.8M8 10h2.7" />
  </>,
);

export const RunIcon = createIcon(
  'RunIcon',
  <path
    d="m4 2.3 9 5.7-9 5.7Z"
    stroke="var(--birdsql-run-icon, #59a869)"
    fill="var(--birdsql-run-icon, #59a869)"
    fillOpacity=".08"
  />,
);

export const StopIcon = createIcon(
  'StopIcon',
  <rect x="3" y="3" width="10" height="10" rx="1" fill="currentColor" stroke="none" />,
);

export const RefreshIcon = createIcon(
  'RefreshIcon',
  <>
    <path d="M13.7 6.3A5.9 5.9 0 0 0 3.2 4.6L1.8 6.4M2.3 9.7a5.9 5.9 0 0 0 10.5 1.7l1.4-1.8M1.8 2.8v3.6h3.7M14.2 13.2V9.6h-3.7" />
  </>,
);

export const HistoryIcon = createIcon(
  'HistoryIcon',
  <>
    <circle cx="8" cy="8" r="5.8" />
    <path d="M8 4.4v3.9l2.7 1.6" />
  </>,
);

export const TransactionIcon = createIcon(
  'TransactionIcon',
  <>
    <circle cx="8" cy="8" r="5.6" />
    <path d="M6.3 11.2V4.8h2.5a1.8 1.8 0 0 1 0 3.6H6.6" />
  </>,
);

export const SettingsIcon = createIcon(
  'SettingsIcon',
  <>
    <path
      d="m6.5 2.8.4-1.2h2.2l.4 1.2 1.4.8 1.3-.2 1.1 1.8-.9 1 .1 1.6.9 1-1.1 1.9-1.3-.2-1.4.8-.4 1.2H6.9l-.4-1.2-1.4-.8-1.3.2-1.1-1.9.9-1V6.2l-.9-1 1.1-1.8 1.3.2Z"
      transform="translate(0 1)"
    />
    <circle cx="8" cy="8" r="2" />
  </>,
);

export const ChartIcon = createIcon(
  'ChartIcon',
  <>
    <path d="M2 2v12h12M4.3 10l2.5-3.5 3 1.2 3.6-4" />
    <circle cx="6.8" cy="6.5" r=".6" fill="currentColor" stroke="none" />
  </>,
);

export const ViewIcon = createIcon(
  'ViewIcon',
  <>
    <path d="M1.4 8c1.7-2.5 3.9-3.8 6.6-3.8s4.9 1.3 6.6 3.8c-1.7 2.5-3.9 3.8-6.6 3.8S3.1 10.5 1.4 8Z" />
    <circle cx="8" cy="8" r="1.8" />
  </>,
);
