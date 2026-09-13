import React from 'react';

/**
 * Shared pieces for the preview UI.
 *
 * White and blue, kept deliberately plain — this exists to show what the
 * backend does and is expected to be replaced once a real design arrives.
 */

export function Card({ title, subtitle, right, children, className = '' }) {
  return (
    <section className={`rounded-xl border border-slate-200 bg-white shadow-sm ${className}`}>
      {(title || right) && (
        <header className="flex items-start justify-between gap-4 border-b border-slate-100 px-5 py-3.5">
          <div>
            {title && <h2 className="text-sm font-semibold text-slate-900">{title}</h2>}
            {subtitle && <p className="mt-0.5 text-xs text-slate-500">{subtitle}</p>}
          </div>
          {right}
        </header>
      )}
      <div className="p-5">{children}</div>
    </section>
  );
}

export function Button({ variant = 'primary', className = '', ...props }) {
  const styles = {
    primary: 'bg-blue-600 text-white hover:bg-blue-700 disabled:bg-blue-300',
    secondary: 'bg-white text-slate-700 border border-slate-300 hover:bg-slate-50 disabled:text-slate-400',
    ghost: 'text-blue-700 hover:bg-blue-50 disabled:text-slate-400',
    danger: 'bg-white text-red-700 border border-red-200 hover:bg-red-50',
  };

  return (
    <button
      {...props}
      className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition disabled:cursor-not-allowed ${styles[variant]} ${className}`}
    />
  );
}

export function Field({ label, hint, children }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-slate-600">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-slate-400">{hint}</span>}
    </label>
  );
}

const inputStyle =
  'w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 outline-none placeholder:text-slate-400 focus:border-blue-500 focus:ring-2 focus:ring-blue-100';

export const Input = props => <input {...props} className={`${inputStyle} ${props.className ?? ''}`} />;
export const Select = props => <select {...props} className={`${inputStyle} ${props.className ?? ''}`} />;
export const Textarea = props => <textarea {...props} className={`${inputStyle} ${props.className ?? ''}`} />;

/** Status colours carry meaning here, so they are not part of the blue theme. */
const TONES = {
  blue: 'bg-blue-50 text-blue-700 ring-blue-200',
  green: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  amber: 'bg-amber-50 text-amber-800 ring-amber-200',
  red: 'bg-red-50 text-red-700 ring-red-200',
  slate: 'bg-slate-100 text-slate-600 ring-slate-200',
};

export function Badge({ tone = 'slate', children, className = '' }) {
  return (
    <span className={`inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${TONES[tone]} ${className}`}>
      {children}
    </span>
  );
}

const STATUS_TONE = {
  QUALIFIED: 'green', VERIFIED: 'green', CLOSED_WON: 'green', ACCEPTED: 'green', COMPLETED: 'green', ok: 'green',
  REVIEW: 'amber', PARTIALLY_VERIFIED: 'amber', PARTIAL: 'amber', FOLLOW_UP_NEEDED: 'amber', warning: 'amber',
  RUNNING: 'blue', QUEUED: 'blue', NEGOTIATING: 'blue', READY: 'blue', GENERATING: 'blue', NEW: 'blue',
  LOW_PRIORITY: 'slate', NEEDS_REVIEW: 'slate', DRAFT: 'slate', IGNORED: 'slate',
  FAILED: 'red', CLOSED_LOST: 'red', exhausted: 'red',
};

export const StatusBadge = ({ value }) =>
  value ? <Badge tone={STATUS_TONE[value] ?? 'slate'}>{String(value).replace(/_/g, ' ').toLowerCase()}</Badge> : null;

/** BR-05 — a fabricated lead must be obvious wherever it appears. */
export const SimulatedBadge = () => (
  <Badge tone="amber" className="uppercase tracking-wide">simulated</Badge>
);

export function ScoreDot({ score }) {
  if (score === null || score === undefined) return <span className="text-slate-400">—</span>;

  const tone = score > 75 ? 'text-emerald-700 bg-emerald-50' : score >= 50 ? 'text-amber-800 bg-amber-50' : 'text-slate-600 bg-slate-100';
  return <span className={`inline-block min-w-9 rounded-md px-1.5 py-0.5 text-center text-sm font-semibold tabular-nums ${tone}`}>{score}</span>;
}

export function Stat({ label, value, sub, tone = 'slate' }) {
  const accent = tone === 'blue' ? 'text-blue-700' : tone === 'green' ? 'text-emerald-700' : tone === 'red' ? 'text-red-700' : 'text-slate-900';

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4">
      <div className="text-xs font-medium text-slate-500">{label}</div>
      <div className={`mt-1 text-2xl font-semibold tabular-nums ${accent}`}>{value}</div>
      {sub && <div className="mt-0.5 text-xs text-slate-400">{sub}</div>}
    </div>
  );
}

export const Empty = ({ children }) => (
  <p className="py-8 text-center text-sm text-slate-400">{children}</p>
);

export const Loading = ({ children = 'Loading…' }) => (
  <p className="py-8 text-center text-sm text-slate-400">{children}</p>
);

/** Shows the API's own message and stable code, which is what to report. */
export function ErrorNote({ error, onDismiss }) {
  if (!error) return null;

  return (
    <div className="flex items-start justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-800">
      <div>
        <span className="font-medium">{error.code ?? 'ERROR'}</span> — {error.message}
        {error.details && Array.isArray(error.details) && (
          <ul className="mt-1 list-inside list-disc text-xs">
            {error.details.map((issue, index) => (
              <li key={index}>{issue.path ? `${issue.path}: ` : ''}{issue.message}</li>
            ))}
          </ul>
        )}
      </div>
      {onDismiss && (
        <button onClick={onDismiss} className="text-red-500 hover:text-red-700" aria-label="Dismiss">×</button>
      )}
    </div>
  );
}

export const Table = ({ head, children }) => (
  <div className="overflow-x-auto">
    <table className="w-full text-sm">
      <thead>
        <tr className="border-b border-slate-200 text-start text-xs font-medium uppercase tracking-wide text-slate-500">
          {head.map(cell => <th key={cell} className="px-3 py-2 whitespace-nowrap">{cell}</th>)}
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-100">{children}</tbody>
    </table>
  </div>
);

export const percent = value =>
  value === null || value === undefined ? '—' : `${(value * 100).toFixed(1)}%`;

export const money = (value, currency = 'USD') =>
  value === null || value === undefined ? '—' : `${Number(value).toFixed(2)} ${currency}`;

export const duration = seconds => {
  if (seconds === null || seconds === undefined) return '—';
  if (seconds < 60) return `${Math.round(seconds)}s`;
  return `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`;
};

export const when = value => (value ? new Date(value).toLocaleString() : '—');
