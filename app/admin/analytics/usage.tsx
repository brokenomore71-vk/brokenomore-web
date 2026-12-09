'use client';

// "App usage" section of /admin/analytics (Advanced analytics): reads /admin/analytics/* on admin-api (BigQuery rollups,
// rebuilt every 3 hours, IST days). See ANALYTICS_LOG_PIPELINE.md Sections 6.1 and 6.3.

import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, LayoutGroup, motion } from 'motion/react';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { IconActivity, IconArrowDownRight, IconArrowUpRight, IconArrowsMaximize, IconClock, IconFlame, IconLayoutGrid, IconUsers, IconX } from '@tabler/icons-react';
import { adminGet, AdminApiError } from '@/lib/admin/client';
import { C } from '../dashboard/charts';
import { Card, CardError, d, dayMonth, duration, fullDate, nf, SectionTitle, Skeleton, Toggle, type Env, type Range } from './shared';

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
type FunnelStep = { step: number; label: string; users: number; events: number };
type FeatureFunnel = {
  feature: string;
  display_name: string;
  entered_users: number;
  completed_users: number;
  completion_pct: number | null;
  dropoff_pct: number | null;
  biggest_dropoff: { from: string; to: string; lost: number; pct: number } | null;
  steps: FunnelStep[];
  outcomes: { outcome: string; count: number }[];
  errors: number;
};

type Slot<T> = { data: T | null; error: string };
const empty = { data: null, error: '' };

// The API lists weekdays Sun..Sat; the grid starts on Monday.
const ROW_ORDER = [1, 2, 3, 4, 5, 6, 0];

// Non-product / system flows excluded from "App features" cards.
const NON_CORE_FEATURES = new Set([
  'login',
  'signup',
  'onboarding_questionnaire',
  'app_lock',
  'kyc_pan',
  'profile_settings',
  'help_support',
  'notifications',
  'feature_tour',
  'home_widget',
]);
const NON_CORE_CATEGORIES = new Set(['auth', 'security', 'onboarding', 'accounts', 'account', 'support', 'system']);

function isCoreFeature(f: { feature: string; category: string | null }) {
  if (NON_CORE_FEATURES.has(f.feature)) return false;
  if (f.category && NON_CORE_CATEGORIES.has(f.category.toLowerCase())) return false;
  return true;
}

const hourLabel = (h: number) => `${String(h).padStart(2, '0')}:00`;

function Stat({
  icon: Icon,
  label,
  value,
  sub,
  pct,
}: {
  icon: typeof IconUsers;
  label: string;
  value: string | null;
  sub: string;
  pct?: number | null;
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
      {pct != null && (
        <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
          <div className="h-full rounded-full" style={{ width: `${Math.min(100, Math.max(0, pct))}%`, background: C.violet }} />
        </div>
      )}
      <p className="mt-2 text-xs text-[#7b7b84]">{sub}</p>
    </Card>
  );
}

// ------------------------------------------------------------------------------------- daily active users

function DauTip({ active, payload }: { active?: boolean; payload?: { payload: DailyRow }[] }) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;
  const signedPct = p.dau > 0 ? Math.round((p.logged_in_users / p.dau) * 100) : 0;
  return (
    <div className="rounded-lg border border-white/10 bg-[#141417] px-3 py-2 text-xs shadow-xl">
      <p className="text-[#8b8b94]">{fullDate.format(d(p.date))}</p>
      <p className="mt-0.5 font-semibold text-white">
        {nf.format(p.dau)} active {p.dau === 1 ? 'user' : 'users'} · {nf.format(p.sessions)} {p.sessions === 1 ? 'session' : 'sessions'}
      </p>
      <p className="mt-0.5 text-[#a1a1aa]">
        {nf.format(p.logged_in_users)} signed in ({signedPct}%) · {nf.format(p.anonymous_installs)} guest
      </p>
    </div>
  );
}

function DauChart({ data, range, mode }: { data: DailyRow[]; range: Range; mode: 'users' | 'sessions' }) {
  const axis = { tickLine: false, axisLine: false, tick: { fill: C.axis, fontSize: 11 } } as const;
  return (
    <ResponsiveContainer width="100%" height="100%">
      <AreaChart data={data} margin={{ top: 8, right: 6, bottom: 0, left: -18 }}>
        <defs>
          <linearGradient id="dauFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={C.violet} stopOpacity={0.35} />
            <stop offset="100%" stopColor={C.violet} stopOpacity={0} />
          </linearGradient>
          <linearGradient id="guestFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={C.orange} stopOpacity={0.32} />
            <stop offset="100%" stopColor={C.orange} stopOpacity={0} />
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
        {mode === 'users' ? (
          <>
            <Area
              type="monotone"
              dataKey="logged_in_users"
              stackId="1"
              stroke={C.violet}
              strokeWidth={2}
              fill="url(#dauFill)"
              activeDot={{ r: 4, fill: C.violet, stroke: '#26262B', strokeWidth: 2 }}
            />
            <Area
              type="monotone"
              dataKey="anonymous_installs"
              stackId="1"
              stroke={C.orange}
              strokeWidth={2}
              fill="url(#guestFill)"
              activeDot={{ r: 4, fill: C.orange, stroke: '#26262B', strokeWidth: 2 }}
            />
          </>
        ) : (
          <Area
            type="monotone"
            dataKey="sessions"
            stroke={C.violet}
            strokeWidth={2}
            fill="url(#dauFill)"
            activeDot={{ r: 5, fill: C.orange, stroke: '#26262B', strokeWidth: 2 }}
          />
        )}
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

      <TimeOfDayStrip data={data} />
    </div>
  );
}

function TimeOfDayStrip({ data }: { data: Heatmap }) {
  const buckets = useMemo(() => {
    const sums = { morning: 0, afternoon: 0, evening: 0, night: 0 };
    let total = 0;
    for (const row of data.sessions) {
      row.forEach((v, hr) => {
        total += v;
        if (hr >= 6 && hr < 12) sums.morning += v;
        else if (hr >= 12 && hr < 17) sums.afternoon += v;
        else if (hr >= 17 && hr < 22) sums.evening += v;
        else sums.night += v;
      });
    }
    const defs = [
      { key: 'morning', label: 'Morning', time: '6 AM – 12 PM', sessions: sums.morning, color: '#60a5fa' },
      { key: 'afternoon', label: 'Afternoon', time: '12 – 5 PM', sessions: sums.afternoon, color: C.orange },
      { key: 'evening', label: 'Evening', time: '5 – 10 PM', sessions: sums.evening, color: C.violet },
      { key: 'night', label: 'Night', time: '10 PM – 6 AM', sessions: sums.night, color: C.older },
    ];
    return defs.map((b) => ({
      ...b,
      pct: total > 0 ? Math.round((b.sessions / total) * 100) : 0,
    }));
  }, [data.sessions]);

  return (
    <div className="mt-4 grid grid-cols-2 gap-3 border-t border-white/[0.06] pt-4 sm:grid-cols-4">
      {buckets.map((b) => (
        <div key={b.key} className="rounded-2xl bg-[#1C1C20] px-3.5 py-3">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-xs font-medium text-[#e4e4e7]">{b.label}</span>
            <span className="text-sm font-bold tabular-nums text-white">{b.pct}%</span>
          </div>
          <div
            role="progressbar"
            aria-valuenow={b.pct}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={`${b.label} (${b.time}): ${b.pct}% of sessions`}
            className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]"
          >
            <div
              className="h-full rounded-full transition-all"
              style={{ width: `${b.pct}%`, minWidth: b.sessions > 0 ? '4px' : undefined, background: b.color }}
            />
          </div>
          <p className="mt-1.5 text-[11px] tabular-nums text-[#7b7b84]">
            {b.time} · {nf.format(b.sessions)}
          </p>
        </div>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------------------------ feature leaderboard

function compactCount(n: number) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1).replace(/\.0$/, '')}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1).replace(/\.0$/, '')}k`;
  return nf.format(n);
}

function Change({ f }: { f: Feature }) {
  if (f.change_pct === null) {
    return f.uses > 0 ? (
      <span
        className="inline-flex items-center justify-center rounded-full bg-[#a9a2ff]/15 px-2 py-0.5 text-[10px] font-medium text-[#d4d0ff]"
        title="New in this period (0 uses in the previous period)"
      >
        new
      </span>
    ) : (
      <span className="text-[11px] tabular-nums text-[#8b8b94]" title="No usage in current or previous period">
        –
      </span>
    );
  }
  const up = f.change_pct >= 0;
  const Icon = up ? IconArrowUpRight : IconArrowDownRight;
  return (
    <span
      className={`inline-flex items-center justify-end gap-0.5 text-[11px] font-medium tabular-nums ${up ? 'text-[#86efac]' : 'text-[#fca5a5]'}`}
      title="Change vs the previous period of the same length"
    >
      <Icon size={12} aria-hidden />
      {up ? '+' : ''}
      {f.change_pct}%
    </span>
  );
}

type FeatureCardItem = {
  feature: string;
  display_name: string;
  uses: number;
  unique_users: number;
  change_pct: number | null;
  funnel: FeatureFunnel | null;
};

function FeatureCompletionHeader({
  item,
  entered,
  completed,
  compPct,
  dropPct,
  trailing,
}: {
  item: FeatureCardItem;
  entered: number;
  completed: number;
  compPct: number | null;
  dropPct: number | null;
  trailing: React.ReactNode;
}) {
  return (
    <>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h4 className="text-base font-semibold text-white">{item.display_name}</h4>
          <p className="mt-0.5 text-xs tabular-nums text-[#8b8b94]">
            {compactCount(entered)} {entered === 1 ? 'user' : 'users'} · {compactCount(item.uses)} {item.uses === 1 ? 'use' : 'uses'}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Change
            f={{
              feature: item.feature,
              display_name: item.display_name,
              category: null,
              uses: item.uses,
              prev_uses: 0,
              unique_users: item.unique_users,
              change_pct: item.change_pct,
            }}
          />
          {trailing}
        </div>
      </div>

      <div className="mt-4 flex items-center justify-between gap-3">
        {compPct !== null ? (
          <div className="min-w-0 space-y-1">
            <p className="text-2xl font-bold tracking-tight tabular-nums text-white" title={`${nf.format(completed)} of ${nf.format(entered)} users completed`}>
              {compactCount(completed)}
              <span className="text-lg font-medium text-[#8b8b94]"> / {compactCount(entered)}</span>
              <span className="ml-1.5 text-xs font-normal text-[#8b8b94]">completed</span>
            </p>
            <p className="text-xs font-medium tabular-nums text-[#E9875A]">{dropPct}% left mid-way</p>
          </div>
        ) : (
          <div className="min-w-0 space-y-1">
            <p className="text-2xl font-bold tracking-tight tabular-nums text-[#7b7b84]">–</p>
            <p className="text-xs text-[#7b7b84]">No funnel activity yet</p>
          </div>
        )}

        {/* Completion Donut Ring */}
        <div
          role="progressbar"
          aria-valuenow={compPct ?? 0}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label={`${item.display_name} completion rate: ${compPct ?? 0}%`}
          className="relative h-14 w-14 shrink-0"
        >
          <svg viewBox="0 0 36 36" className="h-14 w-14 -rotate-90" aria-hidden="true">
            <circle
              cx="18"
              cy="18"
              r="15"
              fill="none"
              stroke={compPct !== null && entered > 0 ? C.orange : 'rgba(255,255,255,0.08)'}
              strokeWidth="3.4"
            />
            {compPct !== null && entered > 0 && (
              <circle
                cx="18"
                cy="18"
                r="15"
                fill="none"
                stroke="#86efac"
                strokeWidth="3.4"
                strokeDasharray={`${(compPct / 100) * 94.25} 94.25`}
                strokeLinecap="round"
              />
            )}
          </svg>
          <span className="absolute inset-0 flex items-center justify-center text-xs font-bold tabular-nums text-white">
            {compPct !== null ? `${compPct}%` : '–'}
          </span>
        </div>
      </div>
    </>
  );
}

function FeatureFunnelCard({ item, selected, onOpen }: { item: FeatureCardItem; selected: boolean; onOpen: () => void }) {
  const f = item.funnel;
  const entered = f?.entered_users ?? item.unique_users;
  const completed = f?.completed_users ?? 0;
  const compPct = f?.completion_pct ?? null;
  const dropPct = f?.dropoff_pct ?? null;

  if (selected) {
    return <div className="min-h-[156px] rounded-[24px] border border-white/[0.04] bg-[#26262B]/40" aria-hidden="true" />;
  }

  return (
    <motion.section
      layoutId={`feature-card-${item.feature}`}
      transition={{ type: 'spring', stiffness: 320, damping: 32 }}
      className="flex min-w-0 flex-col rounded-[24px] border border-transparent bg-[#26262B] p-5 transition-colors hover:border-white/15"
    >
      <button
        type="button"
        onClick={onOpen}
        aria-label={`Inspect ${item.display_name} funnel`}
        className="w-full text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-[#a9a2ff]/60 focus-visible:rounded-xl"
      >
        <FeatureCompletionHeader
          item={item}
          entered={entered}
          completed={completed}
          compPct={compPct}
          dropPct={dropPct}
          trailing={
            <span className="flex h-7 w-7 items-center justify-center rounded-full bg-white/[0.05] text-[#a1a1aa]" title="Open detailed funnel">
              <IconArrowsMaximize size={14} />
            </span>
          }
        />
      </button>
    </motion.section>
  );
}

function FeatureFunnelModal({ item, onClose }: { item: FeatureCardItem; onClose: () => void }) {
  const f = item.funnel;
  const entered = f?.entered_users ?? item.unique_users;
  const completed = f?.completed_users ?? 0;
  const compPct = f?.completion_pct ?? null;
  const dropPct = f?.dropoff_pct ?? null;
  const steps = f?.steps ?? [];
  const stepBase = Math.max(1, entered, ...steps.map((s) => s.users));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.18 }}
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`${item.display_name} funnel details`}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-md"
    >
      <motion.div
        layoutId={`feature-card-${item.feature}`}
        transition={{ type: 'spring', stiffness: 320, damping: 32 }}
        onClick={(e) => e.stopPropagation()}
        className="max-h-[86vh] w-full max-w-xl overflow-y-auto rounded-[24px] border border-white/10 bg-[#26262B] p-6 shadow-2xl"
      >
        <FeatureCompletionHeader
          item={item}
          entered={entered}
          completed={completed}
          compPct={compPct}
          dropPct={dropPct}
          trailing={
            <button
              type="button"
              onClick={onClose}
              aria-label="Close modal"
              className="flex h-8 w-8 items-center justify-center rounded-full bg-white/[0.06] text-[#d4d4d8] transition hover:bg-white/[0.12] hover:text-white"
            >
              <IconX size={16} />
            </button>
          }
        />

        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16, delay: 0.06 }}
          className="mt-5 border-t border-white/[0.06] pt-4"
        >
          {steps.length === 0 ? (
            <p className="py-4 text-sm text-[#8b8b94]">No step-by-step events recorded in this period.</p>
          ) : (
            <>
              <div className="mb-3 flex items-center justify-between gap-2 text-xs text-[#8b8b94]">
                <span>Step-by-step funnel</span>
                <div className="flex items-center gap-3">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full" style={{ background: C.violet }} />
                    Retained
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full bg-[#86efac]" />
                    Completed
                  </span>
                </div>
              </div>

              <div className="mb-2.5 grid grid-cols-[minmax(0,1fr)_3.25rem_3rem_3.75rem] items-center gap-2 text-[10px] font-medium uppercase tracking-wider text-[#7b7b84]">
                <span>Funnel step</span>
                <span className="text-right">Users</span>
                <span className="text-right">Kept</span>
                <span className="text-right">Drop-off</span>
              </div>

              <ul className="space-y-3.5">
                {steps.map((s, idx) => {
                  const keptPct = entered > 0 ? Math.min(100, Math.round((s.users / stepBase) * 100)) : 0;
                  const prevUsers = idx > 0 ? steps[idx - 1].users : null;
                  const stepDrop = prevUsers && prevUsers > s.users ? Math.round(((prevUsers - s.users) / prevUsers) * 100) : null;
                  return (
                    <li key={s.step}>
                      <div className="grid grid-cols-[minmax(0,1fr)_3.25rem_3rem_3.75rem] items-baseline gap-2 text-sm">
                        <span className="text-[#f4f4f5]">
                          {idx + 1}. {s.label}
                        </span>
                        <span className="text-right font-medium tabular-nums text-[#e4e4e7]" title={`${nf.format(s.users)} users · ${nf.format(s.events)} events`}>
                          {compactCount(s.users)}
                        </span>
                        <span className="text-right text-xs tabular-nums text-[#a1a1aa]">{keptPct}%</span>
                        <span className="text-right text-xs font-medium tabular-nums">
                          {stepDrop !== null ? <span className="text-[#fca5a5]">-{stepDrop}%</span> : <span className="text-[#7b7b84]">–</span>}
                        </span>
                      </div>

                      <div
                        role="progressbar"
                        aria-valuenow={keptPct}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-label={`${s.label}: ${keptPct}% of entered users`}
                        className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-white/[0.06]"
                      >
                        <div
                          className="h-full rounded-full transition-all"
                          style={{
                            width: `${keptPct}%`,
                            minWidth: s.users > 0 ? '4px' : undefined,
                            background: idx === steps.length - 1 ? '#86efac' : C.violet,
                          }}
                        />
                      </div>
                    </li>
                  );
                })}
              </ul>

              {f?.biggest_dropoff && (
                <p className="mt-4 rounded-xl bg-[#1C1C20] px-3.5 py-2.5 text-xs text-[#d4d4d8]">
                  Biggest drop-off: <span className="font-medium text-[#fca5a5]">{f.biggest_dropoff.pct}% left</span> ({nf.format(f.biggest_dropoff.lost)}{' '}
                  {f.biggest_dropoff.lost === 1 ? 'user' : 'users'}) between {f.biggest_dropoff.from} → {f.biggest_dropoff.to}.
                </p>
              )}

              {((f?.outcomes.length ?? 0) > 0 || (f?.errors ?? 0) > 0) && (
                <div className="mt-3.5 flex flex-wrap gap-2">
                  {f?.outcomes.map((o) => (
                    <span key={o.outcome} className="rounded-full bg-white/[0.06] px-2.5 py-1 text-xs tabular-nums text-[#a1a1aa]">
                      {o.outcome}: {nf.format(o.count)}
                    </span>
                  ))}
                  {f && f.errors > 0 && (
                    <span className="rounded-full bg-[#EF4444]/15 px-2.5 py-1 text-xs font-medium tabular-nums text-[#fca5a5]">
                      {nf.format(f.errors)} {f.errors === 1 ? 'error' : 'errors'}
                    </span>
                  )}
                </div>
              )}
            </>
          )}
        </motion.div>
      </motion.div>
    </motion.div>
  );
}

// ------------------------------------------------------------------------------------ new insight cards

type HourPoint = { hour: number; label: string; sessions: number; pct: number };

function HourTip({ active, payload }: { active?: boolean; payload?: { payload: HourPoint }[] }) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;
  return (
    <div className="rounded-lg border border-white/10 bg-[#141417] px-3 py-2 text-xs shadow-xl">
      <p className="text-[#8b8b94]">
        {hourLabel(p.hour)}–{hourLabel((p.hour + 1) % 24)} IST
      </p>
      <p className="mt-0.5 font-semibold tabular-nums text-white">
        {nf.format(p.sessions)} {p.sessions === 1 ? 'session' : 'sessions'} ({p.pct}%)
      </p>
    </div>
  );
}

function HourlyRhythmCard({ data, range }: { data: Heatmap; range: Range }) {
  const { hours, peakHour, weekdayPct, weekendPct } = useMemo(() => {
    const totals = Array.from({ length: 24 }, () => 0);
    let totalSessions = 0;
    let wkday = 0;
    let wkend = 0;
    data.sessions.forEach((row, dayIdx) => {
      row.forEach((v, hr) => {
        totals[hr] += v;
        totalSessions += v;
        if (dayIdx === 0 || dayIdx === 6) wkend += v;
        else wkday += v;
      });
    });
    let best = 0;
    totals.forEach((v, i) => {
      if (v > totals[best]) best = i;
    });
    const points: HourPoint[] = totals.map((sessions, hour) => ({
      hour,
      label: String(hour).padStart(2, '0'),
      sessions,
      pct: totalSessions > 0 ? Math.round((sessions / totalSessions) * 100) : 0,
    }));
    return {
      hours: points,
      peakHour: best,
      weekdayPct: totalSessions > 0 ? Math.round((wkday / totalSessions) * 100) : 0,
      weekendPct: totalSessions > 0 ? Math.round((wkend / totalSessions) * 100) : 0,
    };
  }, [data]);

  const axis = { tickLine: false, axisLine: false, tick: { fill: C.axis, fontSize: 10 } } as const;
  const hasAny = hours.some((h) => h.sessions > 0);

  return (
    <>
      <p className="mt-0.5 text-xs text-[#8b8b94]">
        {hasAny ? (
          <>
            <span className="font-medium text-[#e4e4e7]">{weekdayPct}%</span> weekdays ·{' '}
            <span className="font-medium text-[#e4e4e7]">{weekendPct}%</span> weekends ({range}d)
          </>
        ) : (
          `Hourly distribution in ${range} days`
        )}
      </p>
      <div className="mt-4 h-[190px]">
        {!hasAny ? (
          <p className="flex h-full items-center justify-center text-sm text-[#8b8b94]">No sessions in this period.</p>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={hours} margin={{ top: 8, right: 4, bottom: 0, left: -24 }}>
              <CartesianGrid vertical={false} stroke={C.grid} strokeDasharray="4 4" />
              <XAxis dataKey="label" {...axis} interval={3} />
              <YAxis {...axis} allowDecimals={false} width={40} />
              <Tooltip cursor={{ fill: 'rgba(255,255,255,0.04)' }} content={<HourTip />} />
              <Bar dataKey="sessions" radius={[4, 4, 0, 0]}>
                {hours.map((h) => (
                  <Cell key={h.hour} fill={h.hour === peakHour ? C.orange : C.violet} fillOpacity={h.hour === peakHour ? 1 : 0.75} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        )}
      </div>
    </>
  );
}

type DepthPoint = { date: string; ratio: number; sessions: number; dau: number };

function DepthTip({ active, payload }: { active?: boolean; payload?: { payload: DepthPoint }[] }) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;
  return (
    <div className="rounded-lg border border-white/10 bg-[#141417] px-3 py-2 text-xs shadow-xl">
      <p className="text-[#8b8b94]">{fullDate.format(d(p.date))}</p>
      <p className="mt-0.5 font-semibold tabular-nums text-white">{p.ratio.toFixed(2)} sessions / user</p>
      <p className="mt-0.5 tabular-nums text-[#a1a1aa]">
        {nf.format(p.sessions)} sessions · {nf.format(p.dau)} users
      </p>
    </div>
  );
}

function SessionDepthCard({ daily, range }: { daily: DailyRow[]; range: Range }) {
  const { points, avgRatio } = useMemo(() => {
    const totalSess = daily.reduce((s, r) => s + r.sessions, 0);
    const totalDau = daily.reduce((s, r) => s + r.dau, 0);
    const pts: DepthPoint[] = daily.map((r) => ({
      date: r.date,
      ratio: r.dau > 0 ? Number((r.sessions / r.dau).toFixed(2)) : 0,
      sessions: r.sessions,
      dau: r.dau,
    }));
    return { points: pts, avgRatio: totalDau > 0 ? (totalSess / totalDau).toFixed(2) : null };
  }, [daily]);

  const axis = { tickLine: false, axisLine: false, tick: { fill: C.axis, fontSize: 10 } } as const;
  const hasAny = points.some((p) => p.ratio > 0);

  return (
    <>
      <p className="mt-0.5 text-xs text-[#8b8b94]">
        {avgRatio ? (
          <>
            Avg <span className="font-medium tabular-nums text-[#e4e4e7]">{avgRatio}×</span> sessions per active user ({range}d)
          </>
        ) : (
          `Repeat engagement in ${range} days`
        )}
      </p>
      <div className="mt-4 h-[190px]">
        {!hasAny ? (
          <p className="flex h-full items-center justify-center text-sm text-[#8b8b94]">No session depth data yet.</p>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={points} margin={{ top: 8, right: 6, bottom: 0, left: -24 }}>
              <defs>
                <linearGradient id="depthFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={C.orange} stopOpacity={0.35} />
                  <stop offset="100%" stopColor={C.orange} stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid vertical={false} stroke={C.grid} strokeDasharray="4 4" />
              <XAxis
                dataKey="date"
                {...axis}
                interval={range === 7 ? 0 : range === 30 ? 6 : 14}
                tickFormatter={(v: string) => dayMonth.format(d(v))}
              />
              <YAxis {...axis} width={40} />
              <Tooltip cursor={{ stroke: 'rgba(255,255,255,0.25)' }} content={<DepthTip />} />
              {avgRatio && <ReferenceLine y={Number(avgRatio)} stroke="rgba(255,255,255,0.2)" strokeDasharray="3 3" />}
              <Area
                type="monotone"
                dataKey="ratio"
                stroke={C.orange}
                strokeWidth={2}
                fill="url(#depthFill)"
                activeDot={{ r: 4, fill: C.violet, stroke: '#26262B', strokeWidth: 2 }}
              />
            </AreaChart>
          </ResponsiveContainer>
        )}
      </div>
    </>
  );
}

// ------------------------------------------------------------------------------------------------ section

export default function AppUsage({
  env,
  range,
  reloadKey,
  onAuthError,
}: {
  env: Env;
  range: Range;
  reloadKey: number;
  onAuthError: () => void;
}) {
  const [activeWin, setActiveWin] = useState<'today' | '7d' | '30d'>('today');
  const [dauMode, setDauMode] = useState<'users' | 'sessions'>('users');
  const [selectedFeatKey, setSelectedFeatKey] = useState<string | null>(null);

  const [overview, setOverview] = useState<Slot<Overview>>(empty);
  const [heatmap, setHeatmap] = useState<Slot<Heatmap>>(empty);
  const [features, setFeatures] = useState<Slot<Feature[]>>(empty);
  const [unused, setUnused] = useState<Slot<Unused['features']>>(empty);
  const [funnels, setFunnels] = useState<Slot<FeatureFunnel[]>>(empty);
  const [retry, setRetry] = useState(0);
  // The request on screen vs the one wanted: they differ while a reload is in flight.
  const wanted = `${env}|${range}|${reloadKey}|${retry}`;
  const [shown, setShown] = useState('');
  const loading = shown !== wanted;
  useEffect(() => {
    let cancelled = false;
    const q = `env=${env}&days=${range}`;
    Promise.allSettled([
      adminGet<Overview>(`/admin/analytics/overview?${q}`),
      adminGet<Heatmap>(`/admin/analytics/heatmap?${q}`),
      adminGet<{ features: Feature[] }>(`/admin/analytics/features?${q}`),
      adminGet<Unused>(`/admin/analytics/features/unused?${q}&max_uses=0`),
      adminGet<{ features: FeatureFunnel[] }>(`/admin/analytics/feature-funnels?${q}`),
    ]).then(([o, h, f, u, fn]) => {
      if (cancelled) return;
      const auth = [o, h, f, u, fn].some((r) => r.status === 'rejected' && r.reason instanceof AdminApiError && [401, 403].includes(r.reason.status));
      if (auth) return onAuthError();
      const err = (r: PromiseSettledResult<unknown>) =>
        r.status === 'rejected' ? (r.reason instanceof Error ? r.reason.message : 'Could not load') : '';
      setOverview({ data: o.status === 'fulfilled' ? o.value : null, error: err(o) });
      setHeatmap({ data: h.status === 'fulfilled' ? h.value : null, error: err(h) });
      setFeatures({ data: f.status === 'fulfilled' ? f.value.features : null, error: err(f) });
      setUnused({ data: u.status === 'fulfilled' ? u.value.features : null, error: err(u) });
      setFunnels({ data: fn.status === 'fulfilled' ? fn.value.features : null, error: '' });
      setShown(wanted);
    });
    return () => {
      cancelled = true;
    };
  }, [env, range, wanted, onAuthError]);

  // When every request fails for the same reason (e.g. prod dataset not created yet), say it once.
  const errors = [overview, heatmap, features, unused].map((s) => s.error);
  const sharedError = errors.every((e) => e && e === errors[0]) ? errors[0] : '';

  const o = overview.data;
  const dim = loading ? 'opacity-60 transition-opacity' : '';
  const peak = useMemo(() => {
    if (!o) return null;
    return o.daily.reduce((best, r) => (r.dau > best.dau ? r : best), o.daily[0]);
  }, [o]);

  const authSplit = useMemo(() => {
    if (!o?.daily.length) return null;
    const signed = o.daily.reduce((s, r) => s + r.logged_in_users, 0);
    const guest = o.daily.reduce((s, r) => s + r.anonymous_installs, 0);
    const total = signed + guest;
    if (!total) return null;
    return { signedPct: Math.round((signed / total) * 100), guestPct: Math.round((guest / total) * 100) };
  }, [o]);

  const peakWindow = useMemo(() => {
    const h = heatmap.data;
    if (!h) return null;
    let bestDay = 0;
    let bestHour = 0;
    let bestVal = 0;
    let total = 0;
    h.sessions.forEach((row, dIdx) =>
      row.forEach((val, hr) => {
        total += val;
        if (val > bestVal) {
          bestVal = val;
          bestDay = dIdx;
          bestHour = hr;
        }
      }),
    );
    if (!total || !bestVal) return null;
    return {
      day: h.weekdays[bestDay],
      hour: hourLabel(bestHour),
      nextHour: hourLabel((bestHour + 1) % 24),
      pct: Math.round((bestVal / total) * 100),
    };
  }, [heatmap.data]);

  const { featureCards, coreAdoption } = useMemo(() => {
    if (!features.data) return { featureCards: null, coreAdoption: null };
    const featMap = new Map<string, Feature>();
    for (const f of features.data) {
      if (isCoreFeature(f)) featMap.set(f.feature, f);
    }
    for (const u of unused.data ?? []) {
      if (isCoreFeature(u) && !featMap.has(u.feature)) {
        featMap.set(u.feature, {
          feature: u.feature,
          display_name: u.display_name || u.feature,
          category: u.category,
          uses: u.uses,
          prev_uses: 0,
          unique_users: 0,
          change_pct: null,
        });
      }
    }

    const funnelMap = new Map<string, FeatureFunnel>();
    for (const fn of funnels.data ?? []) funnelMap.set(fn.feature, fn);

    const items: FeatureCardItem[] = [];
    // Include all funnelled features first (so every core product feature has its own card)
    const seen = new Set<string>();
    for (const fn of funnels.data ?? []) {
      seen.add(fn.feature);
      const stat = featMap.get(fn.feature);
      items.push({
        feature: fn.feature,
        display_name: fn.display_name || stat?.display_name || fn.feature,
        uses: stat?.uses ?? fn.steps.reduce((m, s) => Math.max(m, s.events), 0),
        unique_users: stat?.unique_users ?? fn.entered_users,
        change_pct: stat?.change_pct ?? null,
        funnel: fn,
      });
    }
    for (const f of featMap.values()) {
      if (seen.has(f.feature)) continue;
      items.push({
        feature: f.feature,
        display_name: f.display_name,
        uses: f.uses,
        unique_users: f.unique_users,
        change_pct: f.change_pct,
        funnel: funnelMap.get(f.feature) ?? null,
      });
    }

    items.sort((a, b) => (b.funnel?.entered_users ?? b.unique_users) - (a.funnel?.entered_users ?? a.unique_users) || b.uses - a.uses || a.display_name.localeCompare(b.display_name));

    const activeCore = items.filter((i) => i.uses > 0 || (i.funnel?.entered_users ?? 0) > 0).length;
    return {
      featureCards: items,
      coreAdoption: items.length
        ? { used: activeCore, total: items.length, pct: Math.round((activeCore / items.length) * 100) }
        : null,
    };
  }, [features.data, unused.data, funnels.data]);

  const selectedItem = useMemo(
    () => (selectedFeatKey && featureCards ? featureCards.find((c) => c.feature === selectedFeatKey) ?? null : null),
    [selectedFeatKey, featureCards],
  );

  return (
    <section aria-labelledby="app-usage">
      <SectionTitle id="app-usage" title="App usage" sub="From app events · updated every 3 hours · India time" />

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
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-3">
            <Card className="!p-5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-[13px] text-[#a1a1aa]">
                  <IconUsers size={16} stroke={1.7} />
                  Active users
                </div>
                <Toggle
                  label="Active users window"
                  value={activeWin}
                  onChange={setActiveWin}
                  className="bg-[#1C1C20]"
                  options={[
                    { value: 'today', label: 'Today' },
                    { value: '7d', label: '7d' },
                    { value: '30d', label: '30d' },
                  ]}
                />
              </div>
              {!o ? (
                <Skeleton className="mt-3 h-8 w-20" />
              ) : (
                <p className="mt-2 text-[30px] font-bold leading-none tracking-tight tabular-nums">
                  {nf.format(activeWin === 'today' ? o.dau_today : activeWin === '7d' ? o.wau : o.mau)}
                </p>
              )}
              <p className="mt-2 text-xs text-[#7b7b84]">
                {!o
                  ? 'Users and installs'
                  : activeWin === 'today'
                    ? `Today · 7d: ${nf.format(o.wau)} · 30d: ${nf.format(o.mau)}`
                    : activeWin === '7d'
                      ? `Last 7 days · Today: ${nf.format(o.dau_today)} · 30d: ${nf.format(o.mau)}`
                      : `Last 30 days · Today: ${nf.format(o.dau_today)} · 7d: ${nf.format(o.wau)}`}
              </p>
            </Card>
            <Stat
              icon={IconFlame}
              label="Stickiness"
              value={o ? (o.stickiness === null ? '–' : `${o.stickiness}%`) : null}
              pct={o?.stickiness}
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
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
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
                        {authSplit && (
                          <>
                            {' '}
                            · <span className="text-[#e4e4e7]">{authSplit.signedPct}%</span> signed in ·{' '}
                            <span className="text-[#e4e4e7]">{authSplit.guestPct}%</span> guest
                          </>
                        )}
                      </>
                    ) : (
                      'Loading…'
                    )}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  {dauMode === 'users' && (
                    <div className="hidden items-center gap-3 text-[11px] text-[#a1a1aa] sm:flex">
                      <span className="inline-flex items-center gap-1.5">
                        <span className="h-2 w-2 rounded-full" style={{ background: C.violet }} />
                        Signed in
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span className="h-2 w-2 rounded-full" style={{ background: C.orange }} />
                        Guest
                      </span>
                    </div>
                  )}
                  <Toggle
                    label="Chart metric"
                    value={dauMode}
                    onChange={setDauMode}
                    className="bg-[#1C1C20]"
                    options={[
                      { value: 'users', label: 'Users' },
                      { value: 'sessions', label: 'Sessions' },
                    ]}
                  />
                </div>
              </div>
              <div className="mt-4 min-h-[200px] flex-1">
                {overview.error ? <CardError text={overview.error} /> : o ? <DauChart data={o.daily} range={range} mode={dauMode} /> : <Skeleton className="h-full w-full" />}
              </div>
            </Card>

            {/* Session depth */}
            <Card>
              <h3 className="flex items-center gap-2 text-lg font-semibold">
                <IconActivity size={18} stroke={1.7} className="text-[#a1a1aa]" />
                Sessions per user
              </h3>
              {overview.error ? (
                <CardError text={overview.error} />
              ) : o ? (
                <SessionDepthCard daily={o.daily} range={range} />
              ) : (
                <Skeleton className="mt-4 h-[210px] w-full" />
              )}
            </Card>

            {/* Peak usage heatmap */}
            <Card className="xl:col-span-2">
              <h3 className="text-lg font-semibold">When people use the app</h3>
              <p className="mt-0.5 text-xs text-[#8b8b94]">
                Sessions by weekday and hour, last {range} days
                {peakWindow && (
                  <>
                    {' '}
                    · peak <span className="font-medium text-[#e4e4e7]">{peakWindow.day} {peakWindow.hour}–{peakWindow.nextHour}</span> ({peakWindow.pct}% of sessions)
                  </>
                )}
              </p>
              <div className="mt-5">
                {heatmap.error ? <CardError text={heatmap.error} /> : heatmap.data ? <HeatmapGrid data={heatmap.data} /> : <Skeleton className="h-[230px] w-full" />}
              </div>
            </Card>

            {/* 24-hour rhythm */}
            <Card>
              <h3 className="flex items-center gap-2 text-lg font-semibold">
                <IconClock size={18} stroke={1.7} className="text-[#a1a1aa]" />
                24-hour rhythm
              </h3>
              {heatmap.error ? (
                <CardError text={heatmap.error} />
              ) : heatmap.data ? (
                <HourlyRhythmCard data={heatmap.data} range={range} />
              ) : (
                <Skeleton className="mt-4 h-[210px] w-full" />
              )}
            </Card>
          </div>

          <LayoutGroup>
            <div className="pt-4">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h3 className="flex items-center gap-2 text-lg font-semibold">
                    <IconLayoutGrid size={18} stroke={1.7} className="text-[#a1a1aa]" />
                    App features
                  </h3>
                  <p className="mt-0.5 text-xs text-[#8b8b94]">
                    Click any feature to inspect its step-by-step funnel (sign-in, onboarding &amp; settings excluded)
                    {coreAdoption && (
                      <>
                        {' '}
                        · <span className="font-medium text-[#e4e4e7]">{coreAdoption.used}/{coreAdoption.total}</span> active ({coreAdoption.pct}%)
                      </>
                    )}
                  </p>
                </div>
              </div>

              {features.error ? (
                <Card className="mt-4">
                  <CardError text={features.error} />
                </Card>
              ) : !featureCards ? (
                <div className="mt-4 grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
                  {Array.from({ length: 6 }, (_, i) => (
                    <Card key={i} className="!p-5">
                      <Skeleton className="h-24 w-full" />
                    </Card>
                  ))}
                </div>
              ) : featureCards.length === 0 ? (
                <Card className="mt-4">
                  <p className="py-10 text-center text-sm text-[#8b8b94]">No core feature activity in this period.</p>
                </Card>
              ) : (
                <div className="mt-4 grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
                  {featureCards.map((item) => (
                    <FeatureFunnelCard
                      key={item.feature}
                      item={item}
                      selected={selectedFeatKey === item.feature}
                      onOpen={() => setSelectedFeatKey(item.feature)}
                    />
                  ))}
                </div>
              )}
            </div>

            <AnimatePresence>
              {selectedItem && <FeatureFunnelModal key={selectedItem.feature} item={selectedItem} onClose={() => setSelectedFeatKey(null)} />}
            </AnimatePresence>
          </LayoutGroup>
        </div>
      )}
    </section>
  );
}
