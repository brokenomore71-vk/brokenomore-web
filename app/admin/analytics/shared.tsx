'use client';

// Pieces shared by the sections of /admin/analytics (Advanced analytics).

export type Env = 'staging' | 'prod';
export type Range = 7 | 30 | 90;

export const nf = new Intl.NumberFormat('en-IN');

// Dates from the API are IST calendar days (YYYY-MM-DD); format them as UTC so they don't shift.
export const d = (iso: string) => new Date(`${iso}T00:00:00Z`);
export const dayMonth = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
export const fullDate = new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

// Timestamps are shown in India time.
export const dateTime = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'Asia/Kolkata',
});

// Same, without the year: for tight spots.
export const shortDateTime = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'Asia/Kolkata',
});

export function duration(s: number | null) {
  if (s == null) return '–';
  const sec = Math.round(s);
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m}m ${sec % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

export const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Could not load');

export function Card({ className = '', children }: { className?: string; children: React.ReactNode }) {
  return <section className={`min-w-0 rounded-[24px] bg-[#26262B] p-5 sm:p-6 ${className}`}>{children}</section>;
}

export function Skeleton({ className }: { className: string }) {
  return <div className={`animate-pulse rounded-lg bg-white/[0.06] ${className}`} />;
}

export function CardError({ text }: { text: string }) {
  return <p className="flex h-full min-h-[120px] items-center justify-center px-4 text-center text-sm text-[#fca5a5]">{text}</p>;
}

export function SectionTitle({ id, title, sub }: { id: string; title: string; sub: string }) {
  return (
    <div>
      <h2 id={id} className="text-xl font-semibold tracking-tight">
        {title}
      </h2>
      <p className="mt-0.5 text-xs text-[#8b8b94]">{sub}</p>
    </div>
  );
}

export function Toggle<T extends string | number>({
  label,
  value,
  options,
  onChange,
  className = 'bg-[#26262B]',
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  className?: string;
}) {
  return (
    <div className={`flex rounded-full p-1 text-xs ${className}`} role="group" aria-label={label}>
      {options.map((o) => (
        <button
          key={String(o.value)}
          onClick={() => onChange(o.value)}
          aria-pressed={value === o.value}
          className={`rounded-full px-3 py-1 transition ${value === o.value ? 'bg-[#3a3a42] font-medium text-white' : 'text-[#8b8b94] hover:text-white'}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
