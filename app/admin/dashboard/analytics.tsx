'use client';

// "App usage" section of /admin/dashboard: reads /admin/analytics/* on admin-api (BigQuery rollups,
// rebuilt every 3 hours, IST days). See ANALYTICS_LOG_PIPELINE.md Sections 6.1 and 6.3.

import { useEffect, useMemo, useState } from 'react';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { IconArrowDownRight, IconArrowUpRight, IconChartBar, IconClock, IconFlame, IconSnowflake, IconUsers } from '@tabler/icons-react';
import { adminGet, AdminApiError } from '@/lib/admin/client';
import { C } from './charts';

export type Env = 'staging' | 'prod';
type Range = 7 | 30 | 90;

type DailyRow = { date: string; dau: number; sessions: number; logged_in_users: number; anonymous_installs: number };
type Overview = {
  dau_today: number;
  wau: number;
  mau: number;
  stickiness: number | null;
  sessions: number;
  avg_session_seconds: number | null;
  median_session_seconds_approx: number | null;
  daily: DailyRow[];
};
type Heatmap = { weekdays: string[]; sessions: number[][]; active_users: number[][] };
type Feature = {
  feature: string;
  display_name: string;
  category: string | null;
  uses: number;
  prev_uses: number;
  unique_users: number;
  change_pct: number | null;
};
type Unused = { features: { feature: string; display_name: string | null; category: string | null; uses: number }[] };

type Slot<T> = { data: T | null; error: string };
const empty = { data: null, error: '' };

const nf = new Intl.NumberFormat('en-IN');
const d = (iso: string) => new Date(`${iso}T00:00:00Z`);
const dayMonth = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const fullDate = new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

// The API lists weekdays Sun..Sat; the grid starts on Monday.
const ROW_ORDER = [1, 2, 3, 4, 5, 6, 0];
const COLD_MAX = 5;
const TOP = 5; // leaderboard rows before "Show all"

function duration(s: number | null) {
  if (s == null) return '–';
  const sec = Math.round(s);
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m}m ${sec % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

const hourLabel = (h: number) => `${String(h).padStart(2, '0')}:00`;

function Card({ className = '', children }: { className?: string; children: React.ReactNode }) {
  return <section className={`min-w-0 rounded-[24px] bg-[#26262B] p-5 sm:p-6 ${className}`}>{children}</section>;
}

function Skeleton({ className }: { className: string }) {
  return <div className={`animate-pulse rounded-lg bg-white/[0.06] ${className}`} />;
}

function CardError({ text }: { text: string }) {
  return <p className="flex h-full min-h-[120px] items-center justify-center px-4 text-center text-sm text-[#fca5a5]">{text}</p>;
}

function Toggle<T extends string | number>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="flex rounded-full bg-[#26262B] p-1 text-xs" role="group" aria-label={label}>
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

function Stat({
  icon: Icon,
  label,
  value,
  sub,
}: {
  icon: typeof IconUsers;
  label: string;
  value: string | null;
  sub: string;
}) {
  return (
    <Card className="!p-5">
      <div className="flex items-center gap-2 text-[13px] text-[#a1a1aa]">
        <Icon size={16} stroke={1.7} />
        {label}
      </div>
      {value === null ? (
        <Skeleton className="mt-3 h-8 w-20" />
      ) : (
        <p className="mt-2 text-[30px] font-bold leading-none tracking-tight tabular-nums">{value}</p>
      )}
      <p className="mt-2 text-xs text-[#7b7b84]">{sub}</p>
    </Card>
  );
}

// ------------------------------------------------------------------------------------- daily active users

function DauTip({ active, payload }: { active?: boolean; payload?: { payload: DailyRow }[] }) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;
  return (
    <div className="rounded-lg border border-white/10 bg-[#141417] px-3 py-2 text-xs shadow-xl">
      <p className="text-[#8b8b94]">{fullDate.format(d(p.date))}</p>
      <p className="mt-0.5 font-semibold text-white">
        {nf.format(p.dau)} active {p.dau === 1 ? 'user' : 'users'}
      </p>
      <p className="mt-0.5 text-[#a1a1aa]">
        {nf.format(p.logged_in_users)} signed in · {nf.format(p.sessions)} {p.sessions === 1 ? 'session' : 'sessions'}
      </p>
    </div>
  );
}

function DauChart({ data, range }: { data: DailyRow[]; range: Range }) {
  const axis = { tickLine: false, axisLine: false, tick: { fill: C.axis, fontSize: 11 } } as const;
  return (
    <ResponsiveContainer width="100%" height="100%">
      <AreaChart data={data} margin={{ top: 8, right: 6, bottom: 0, left: -18 }}>
        <defs>
          <linearGradient id="dauFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={C.violet} stopOpacity={0.35} />
            <stop offset="100%" stopColor={C.violet} stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid vertical={false} stroke={C.grid} strokeDasharray="4 4" />
        <XAxis
          dataKey="date"
          {...axis}
          interval={range === 7 ? 0 : range === 30 ? 6 : 14}
          tickFormatter={(v: string) => dayMonth.format(d(v))}
        />
        <YAxis {...axis} allowDecimals={false} width={44} />
        <Tooltip cursor={{ stroke: 'rgba(255,255,255,0.25)' }} content={<DauTip />} />
        <Area
          type="monotone"
          dataKey="dau"
          stroke={C.violet}
          strokeWidth={2}
          fill="url(#dauFill)"
          activeDot={{ r: 5, fill: C.orange, stroke: '#26262B', strokeWidth: 2 }}
        />
      </AreaChart>
    </ResponsiveContainer>
  );
}

// ------------------------------------------------------------------------------------------------ heatmap

function HeatmapGrid({ data }: { data: Heatmap }) {
  const [hover, setHover] = useState<{ day: number; hour: number } | null>(null);
  const max = Math.max(0, ...data.sessions.flat());

  // One hue, stepped by opacity: 0 is the empty track, then 5 even steps up to full violet.
  const fill = (v: number) => {
    if (!v || !max) return 'rgba(255,255,255,0.04)';
    const step = Math.ceil((v / max) * 5); // 1..5
    return `color-mix(in srgb, ${C.violet} ${20 + step * 16}%, transparent)`;
  };

  const tip = hover && {
    name: data.weekdays[hover.day],
    sessions: data.sessions[hover.day][hover.hour],
    users: data.active_users[hover.day][hover.hour],
  };

  return (
    <div>
      <div className="overflow-x-auto">
        <div className="grid min-w-[560px] gap-[3px]" style={{ gridTemplateColumns: '34px repeat(24, minmax(0, 1fr))' }} onMouseLeave={() => setHover(null)}>
          {ROW_ORDER.map((day) => (
            <div key={day} className="contents">
              <span className="self-center text-[11px] text-[#7b7b84]">{data.weekdays[day]}</span>
              {data.sessions[day].map((v, hour) => (
                <span
                  key={hour}
                  role="img"
                  aria-label={`${data.weekdays[day]} ${hourLabel(hour)}: ${v} sessions`}
                  onMouseEnter={() => setHover({ day, hour })}
                  className={`h-[22px] rounded-[4px] ${hover?.day === day && hover.hour === hour ? 'outline outline-2 outline-white/70' : ''}`}
                  style={{ background: fill(v) }}
                />
              ))}
            </div>
          ))}
          <span />
          {Array.from({ length: 24 }, (_, h) => (
            <span key={h} className="pt-1 text-center text-[10px] text-[#7b7b84]">
              {h % 3 === 0 ? h : ''}
            </span>
          ))}
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-xs">
        <p className="min-h-[18px] text-[#a1a1aa]" aria-live="polite">
          {tip ? (
            <>
              <span className="text-[#e4e4e7]">
                {tip.name} {hourLabel(hover!.hour)}–{hourLabel((hover!.hour + 1) % 24)}
              </span>{' '}
              · {nf.format(tip.sessions)} {tip.sessions === 1 ? 'session' : 'sessions'} · {nf.format(tip.users)}{' '}
              {tip.users === 1 ? 'user' : 'users'}
            </>
          ) : (
            'Hover a cell for details. Hours are IST.'
          )}
        </p>
        <div className="flex items-center gap-1.5 text-[#7b7b84]">
          Less
          {[0, 1, 2, 3, 4, 5].map((s) => (
            <span
              key={s}
              className="h-3 w-3 rounded-[3px]"
              style={{ background: s ? `color-mix(in srgb, ${C.violet} ${20 + s * 16}%, transparent)` : 'rgba(255,255,255,0.04)' }}
            />
          ))}
          More
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------ feature leaderboard

function Change({ f }: { f: Feature }) {
  if (f.change_pct === null) {
    return <span className="text-[11px] text-[#7b7b84]">{f.uses ? 'new' : '–'}</span>;
  }
  const up = f.change_pct >= 0;
  const Icon = up ? IconArrowUpRight : IconArrowDownRight;
  return (
    <span className="inline-flex items-center gap-0.5 text-[11px] tabular-nums text-[#a1a1aa]" title="vs the previous period of the same length">
      <Icon size={13} className={up ? 'text-[#86efac]' : 'text-[#fca5a5]'} />
      {up ? '+' : ''}
      {f.change_pct}%
    </span>
  );
}

function Leaderboard({ features }: { features: Feature[] }) {
  const [all, setAll] = useState(false);
  const used = features.filter((f) => f.uses > 0);
  const top = all ? used : used.slice(0, TOP);
  const max = Math.max(1, ...used.map((f) => f.uses));

  if (!used.length) return <p className="py-10 text-center text-sm text-[#8b8b94]">No feature use in this period.</p>;

  return (
    <>
      <ol className="mt-4 space-y-3.5">
        {top.map((f, i) => (
          <li key={f.feature}>
            <div className="flex items-baseline gap-2 text-[13px]">
              <span className="w-4 shrink-0 text-right text-[11px] tabular-nums text-[#7b7b84]">{i + 1}</span>
              <span className="min-w-0 flex-1 truncate text-[#f4f4f5]" title={f.feature}>
                {f.display_name}
              </span>
              <span className="tabular-nums text-[#e4e4e7]">{nf.format(f.uses)}</span>
              <span className="w-12 text-right">
                <Change f={f} />
              </span>
            </div>
            <div className="ml-6 mt-1.5 flex items-center gap-2">
              <div className="h-1.5 flex-1 rounded-full bg-white/[0.04]">
                <div className="h-full rounded-full" style={{ width: `${(f.uses / max) * 100}%`, background: C.violet }} />
              </div>
              <span className="w-12 text-right text-[11px] tabular-nums text-[#7b7b84]" title="Distinct signed-in users">
                {nf.format(f.unique_users)} {f.unique_users === 1 ? 'user' : 'users'}
              </span>
            </div>
          </li>
        ))}
      </ol>
      {used.length > TOP && (
        <button onClick={() => setAll((v) => !v)} className="mt-4 text-xs font-medium text-[#a9a2ff] hover:text-[#c9c4ff]">
          {all ? `Show top ${TOP}` : `Show all ${used.length}`}
        </button>
      )}
    </>
  );
}

// ------------------------------------------------------------------------------------------------ section

export default function AppUsage({ reloadKey, onAuthError }: { reloadKey: number; onAuthError: () => void }) {
  const [env, setEnv] = useState<Env>('staging');
  const [range, setRange] = useState<Range>(30);
  const [cold, setCold] = useState(false);

  const [overview, setOverview] = useState<Slot<Overview>>(empty);
  const [heatmap, setHeatmap] = useState<Slot<Heatmap>>(empty);
  const [features, setFeatures] = useState<Slot<Feature[]>>(empty);
  const [unused, setUnused] = useState<Slot<Unused['features']>>(empty);
  const [retry, setRetry] = useState(0);
  // The request on screen vs the one wanted: they differ while a reload is in flight.
  const wanted = `${env}|${range}|${cold}|${reloadKey}|${retry}`;
  const [shown, setShown] = useState('');
  const loading = shown !== wanted;
  useEffect(() => {
    let cancelled = false;
    const q = `env=${env}&days=${range}`;
    Promise.allSettled([
      adminGet<Overview>(`/admin/analytics/overview?${q}`),
      adminGet<Heatmap>(`/admin/analytics/heatmap?${q}`),
      adminGet<{ features: Feature[] }>(`/admin/analytics/features?${q}`),
      adminGet<Unused>(`/admin/analytics/features/unused?${q}&max_uses=${cold ? COLD_MAX : 0}`),
    ]).then(([o, h, f, u]) => {
      if (cancelled) return;
      const auth = [o, h, f, u].some((r) => r.status === 'rejected' && r.reason instanceof AdminApiError && [401, 403].includes(r.reason.status));
      if (auth) return onAuthError();
      const err = (r: PromiseSettledResult<unknown>) =>
        r.status === 'rejected' ? (r.reason instanceof Error ? r.reason.message : 'Could not load') : '';
      setOverview({ data: o.status === 'fulfilled' ? o.value : null, error: err(o) });
      setHeatmap({ data: h.status === 'fulfilled' ? h.value : null, error: err(h) });
      setFeatures({ data: f.status === 'fulfilled' ? f.value.features : null, error: err(f) });
      setUnused({ data: u.status === 'fulfilled' ? u.value.features : null, error: err(u) });
      setShown(wanted);
    });
    return () => {
      cancelled = true;
    };
  }, [env, range, cold, wanted, onAuthError]);

  // When every request fails for the same reason (e.g. prod dataset not created yet), say it once.
  const errors = [overview, heatmap, features, unused].map((s) => s.error);
  const sharedError = errors.every((e) => e && e === errors[0]) ? errors[0] : '';

  const o = overview.data;
  const dim = loading ? 'opacity-60 transition-opacity' : '';
  const peak = useMemo(() => {
    if (!o) return null;
    return o.daily.reduce((best, r) => (r.dau > best.dau ? r : best), o.daily[0]);
  }, [o]);

  return (
    <section aria-labelledby="app-usage" className="mt-10">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="app-usage" className="text-xl font-semibold tracking-tight">
            App usage
          </h2>
          <p className="mt-0.5 text-xs text-[#8b8b94]">From app events · updated every 3 hours · India time</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Toggle
            label="Data source"
            value={env}
            onChange={setEnv}
            options={[
              { value: 'staging', label: 'Staging' },
              { value: 'prod', label: 'Production' },
            ]}
          />
          <Toggle
            label="Period"
            value={range}
            onChange={setRange}
            options={[
              { value: 7, label: '7 days' },
              { value: 30, label: '30 days' },
              { value: 90, label: '90 days' },
            ]}
          />
        </div>
      </div>

      {sharedError ? (
        <div role="alert" className="mt-5 flex items-center justify-between gap-4 rounded-2xl border border-[#EF4444]/30 bg-[#EF4444]/10 px-4 py-3 text-sm text-[#fca5a5]">
          <span>
            {env === 'prod' ? 'Production analytics: ' : 'Staging analytics: '}
            {sharedError}
          </span>
          <button onClick={() => setRetry((n) => n + 1)} className="shrink-0 font-medium text-white underline-offset-2 hover:underline">
            Try again
          </button>
        </div>
      ) : (
        <div className={`mt-5 space-y-5 ${dim}`}>
          {/* Engagement cards */}
          <div className="grid grid-cols-2 gap-5 lg:grid-cols-3 xl:grid-cols-5">
            <Stat icon={IconUsers} label="Active today" value={o ? nf.format(o.dau_today) : null} sub="Users and guest installs" />
            <Stat icon={IconUsers} label="Weekly active" value={o ? nf.format(o.wau) : null} sub="Last 7 days" />
            <Stat icon={IconUsers} label="Monthly active" value={o ? nf.format(o.mau) : null} sub="Last 30 days" />
            <Stat
              icon={IconFlame}
              label="Stickiness"
              value={o ? (o.stickiness === null ? '–' : `${o.stickiness}%`) : null}
              sub="Avg daily ÷ monthly active"
            />
            <Stat
              icon={IconClock}
              label="Avg session"
              value={o ? duration(o.avg_session_seconds) : null}
              sub={o ? `Median ≈ ${duration(o.median_session_seconds_approx)} · ${range} days` : 'Session length'}
            />
          </div>

          <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
            {/* DAU over time */}
            <Card className="flex min-h-[300px] flex-col xl:col-span-2">
              <h3 className="text-lg font-semibold">Daily active users</h3>
              <p className="mt-0.5 text-xs text-[#8b8b94]">
                {o ? (
                  <>
                    <span className="font-medium tabular-nums text-[#e4e4e7]">{nf.format(o.sessions)}</span> sessions in {range} days
                    {peak && peak.dau > 0 && (
                      <>
                        {' '}
                        · peak <span className="font-medium tabular-nums text-[#e4e4e7]">{nf.format(peak.dau)}</span> on {dayMonth.format(d(peak.date))}
                      </>
                    )}
                  </>
                ) : (
                  'Loading…'
                )}
              </p>
              <div className="mt-4 min-h-[200px] flex-1">
                {overview.error ? <CardError text={overview.error} /> : o ? <DauChart data={o.daily} range={range} /> : <Skeleton className="h-full w-full" />}
              </div>
            </Card>

            {/* Unused / cold features */}
            <Card className="flex flex-col">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="flex items-center gap-2 text-lg font-semibold">
                    <IconSnowflake size={18} stroke={1.7} className="text-[#a1a1aa]" />
                    {cold ? 'Cold features' : 'Unused features'}
                  </h3>
                  <p className="mt-0.5 text-xs text-[#8b8b94]">
                    {cold ? `Used ${COLD_MAX} times or fewer` : 'Not used once'} in {range} days
                  </p>
                </div>
                <div className="flex rounded-full bg-[#1C1C20] p-1 text-xs" role="group" aria-label="Threshold">
                  {[false, true].map((c) => (
                    <button
                      key={String(c)}
                      onClick={() => setCold(c)}
                      aria-pressed={cold === c}
                      className={`rounded-full px-3 py-1 transition ${cold === c ? 'bg-[#3a3a42] font-medium text-white' : 'text-[#8b8b94] hover:text-white'}`}
                    >
                      {c ? `≤ ${COLD_MAX}` : 'Zero'}
                    </button>
                  ))}
                </div>
              </div>
              <div className="mt-4 max-h-[260px] flex-1 overflow-y-auto">
                {unused.error ? (
                  <CardError text={unused.error} />
                ) : !unused.data ? (
                  <div className="space-y-2">
                    {Array.from({ length: 5 }, (_, i) => (
                      <Skeleton key={i} className="h-7 w-full" />
                    ))}
                  </div>
                ) : unused.data.length === 0 ? (
                  <p className="py-10 text-center text-sm text-[#8b8b94]">Every feature was used. 🎉</p>
                ) : (
                  <ul className="divide-y divide-white/[0.05]">
                    {unused.data.map((f) => (
                      <li key={f.feature} className="flex items-center gap-3 py-2 text-[13px]">
                        <span className="min-w-0 flex-1 truncate text-[#e4e4e7]" title={f.feature}>
                          {f.display_name || f.feature}
                        </span>
                        {f.category && <span className="shrink-0 rounded-full bg-white/[0.06] px-2 py-0.5 text-[11px] text-[#a1a1aa]">{f.category}</span>}
                        <span className="w-8 shrink-0 text-right text-xs tabular-nums text-[#8b8b94]">{f.uses}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </Card>

            {/* Peak usage heatmap */}
            <Card className="xl:col-span-2">
              <h3 className="text-lg font-semibold">When people use the app</h3>
              <p className="mt-0.5 text-xs text-[#8b8b94]">Sessions by weekday and hour, last {range} days</p>
              <div className="mt-5">
                {heatmap.error ? <CardError text={heatmap.error} /> : heatmap.data ? <HeatmapGrid data={heatmap.data} /> : <Skeleton className="h-[230px] w-full" />}
              </div>
            </Card>

            {/* Feature leaderboard */}
            <Card>
              <h3 className="flex items-center gap-2 text-lg font-semibold">
                <IconChartBar size={18} stroke={1.7} className="text-[#a1a1aa]" />
                Top features
              </h3>
              <p className="mt-0.5 text-xs text-[#8b8b94]">Uses in {range} days · change vs the {range} days before</p>
              {features.error ? (
                <CardError text={features.error} />
              ) : features.data ? (
                <Leaderboard features={features.data} />
              ) : (
                <div className="mt-4 space-y-3">
                  {Array.from({ length: 6 }, (_, i) => (
                    <Skeleton key={i} className="h-8 w-full" />
                  ))}
                </div>
              )}
            </Card>
          </div>
        </div>
      )}
    </section>
  );
}
