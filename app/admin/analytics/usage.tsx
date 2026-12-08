'use client';

// "App usage" section of /admin/analytics (Advanced analytics): reads /admin/analytics/* on admin-api (BigQuery rollups,
// rebuilt every 3 hours, IST days). See ANALYTICS_LOG_PIPELINE.md Sections 6.1 and 6.3.

import { useEffect, useMemo, useState } from 'react';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { IconActivity, IconArrowDownRight, IconArrowUpRight, IconChartBar, IconClock, IconFlame, IconSnowflake, IconTrendingUp, IconUsers } from '@tabler/icons-react';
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

type Slot<T> = { data: T | null; error: string };
const empty = { data: null, error: '' };

// The API lists weekdays Sun..Sat; the grid starts on Monday.
const ROW_ORDER = [1, 2, 3, 4, 5, 6, 0];
const COLD_MAX = 5;
const TOP = 5; // leaderboard rows before "Show all"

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

const CAT_COLORS = [C.violet, C.orange, '#86efac', '#60a5fa', '#f472b6', C.older];

type CatSlice = { name: string; uses: number; pct: number; color: string };

function CatTip({ active, payload }: { active?: boolean; payload?: { payload: CatSlice }[] }) {
  if (!active || !payload?.length) return null;
  const c = payload[0].payload;
  return (
    <div className="rounded-lg border border-white/10 bg-[#141417] px-3 py-2 text-xs shadow-xl">
      <p className="font-medium text-white">{c.name}</p>
      <p className="mt-0.5 tabular-nums text-[#a1a1aa]">
        {nf.format(c.uses)} uses ({c.pct}%)
      </p>
    </div>
  );
}

function CategoryBreakdown({ features }: { features: Feature[] }) {
  const used = features.filter((f) => f.uses > 0);
  const totalUses = used.reduce((sum, f) => sum + f.uses, 0);
  if (!totalUses) return <p className="py-10 text-center text-sm text-[#8b8b94]">No feature use in this period.</p>;

  const byCat = new Map<string, number>();
  for (const f of used) {
    const key = f.category || 'Other';
    byCat.set(key, (byCat.get(key) ?? 0) + f.uses);
  }
  const sorted = [...byCat.entries()].sort((a, b) => b[1] - a[1]);
  const top = sorted.slice(0, 5);
  const restUses = sorted.slice(5).reduce((s, [, v]) => s + v, 0);
  if (restUses > 0) top.push(['Other', restUses]);

  const slices: CatSlice[] = top.map(([name, uses], idx) => ({
    name,
    uses,
    pct: Math.round((uses / totalUses) * 100),
    color: CAT_COLORS[idx % CAT_COLORS.length],
  }));

  return (
    <div className="mt-4 space-y-4">
      <div className="h-[170px]">
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie data={slices} dataKey="uses" nameKey="name" innerRadius={48} outerRadius={72} paddingAngle={2} stroke="none">
              {slices.map((s) => (
                <Cell key={s.name} fill={s.color} />
              ))}
            </Pie>
            <Tooltip content={<CatTip />} />
          </PieChart>
        </ResponsiveContainer>
      </div>
      <ul className="space-y-2 text-[13px]">
        {slices.map((s) => (
          <li key={s.name} className="flex items-center gap-2.5">
            <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: s.color }} />
            <span className="min-w-0 flex-1 truncate text-[#f4f4f5]">{s.name}</span>
            <span className="tabular-nums text-[#a1a1aa]">{nf.format(s.uses)}</span>
            <span className="w-10 text-right font-medium tabular-nums text-[#e4e4e7]">{s.pct}%</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Leaderboard({ features }: { features: Feature[] }) {
  const [all, setAll] = useState(false);
  const used = features.filter((f) => f.uses > 0);
  const top = all ? used : used.slice(0, TOP);
  const max = Math.max(1, ...used.map((f) => f.uses));
  const totalUses = Math.max(
    1,
    used.reduce((sum, f) => sum + f.uses, 0),
  );

  if (!used.length) return <p className="py-10 text-center text-sm text-[#8b8b94]">No feature use in this period.</p>;

  return (
    <>
      <ol className="mt-4 space-y-3.5">
        {top.map((f, i) => {
          const sharePct = Math.round((f.uses / totalUses) * 100);
          return (
            <li key={f.feature}>
              <div className="flex items-baseline gap-2 text-[13px]">
                <span className="w-4 shrink-0 text-right text-[11px] tabular-nums text-[#7b7b84]">{i + 1}</span>
                <span className="min-w-0 flex-1 truncate text-[#f4f4f5]" title={f.feature}>
                  {f.display_name}
                </span>
                <span className="tabular-nums text-[#e4e4e7]">{nf.format(f.uses)}</span>
                <span className="w-9 text-right text-[11px] tabular-nums text-[#8b8b94]" title="Share of all feature uses">
                  {sharePct}%
                </span>
                <span className="w-12 text-right">
                  <Change f={f} />
                </span>
              </div>
              <div className="ml-6 mt-1.5 flex items-center gap-2">
                <div className="h-1.5 flex-1 rounded-full bg-white/[0.04]">
                  <div className="h-full rounded-full" style={{ width: `${(f.uses / max) * 100}%`, background: C.violet }} />
                </div>
                <span className="w-14 text-right text-[11px] tabular-nums text-[#7b7b84]" title="Distinct signed-in users">
                  {nf.format(f.unique_users)} {f.unique_users === 1 ? 'user' : 'users'}
                </span>
              </div>
            </li>
          );
        })}
      </ol>
      {used.length > TOP && (
        <button onClick={() => setAll((v) => !v)} className="mt-4 text-xs font-medium text-[#a9a2ff] hover:text-[#c9c4ff]">
          {all ? `Show top ${TOP}` : `Show all ${used.length}`}
        </button>
      )}
    </>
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

function FeatureMomentumCard({ features, range }: { features: Feature[]; range: Range }) {
  const movers = useMemo(() => {
    const withChange = features.filter((f) => f.change_pct !== null && (f.uses > 0 || f.prev_uses > 0));
    const rising = withChange
      .filter((f) => (f.change_pct ?? 0) > 0)
      .sort((a, b) => (b.change_pct ?? 0) - (a.change_pct ?? 0))
      .slice(0, 3);
    const cooling = withChange
      .filter((f) => (f.change_pct ?? 0) < 0)
      .sort((a, b) => (a.change_pct ?? 0) - (b.change_pct ?? 0))
      .slice(0, 3);
    const list = [...rising, ...cooling];
    const maxAbs = Math.max(1, ...list.map((f) => Math.abs(f.change_pct ?? 0)));
    return { list, maxAbs };
  }, [features]);

  return (
    <>
      <p className="mt-0.5 text-xs text-[#8b8b94]">Biggest % shifts vs the previous {range} days</p>
      <div className="mt-4">
        {movers.list.length === 0 ? (
          <p className="flex h-[190px] items-center justify-center text-sm text-[#8b8b94]">Need two periods of data for trends.</p>
        ) : (
          <ul className="space-y-3">
            {movers.list.map((f) => {
              const pct = f.change_pct ?? 0;
              const up = pct >= 0;
              const w = Math.min(100, Math.round((Math.abs(pct) / movers.maxAbs) * 100));
              return (
                <li key={f.feature}>
                  <div className="flex items-center justify-between gap-2 text-[13px]">
                    <span className="min-w-0 flex-1 truncate text-[#f4f4f5]" title={f.feature}>
                      {f.display_name}
                    </span>
                    <span className={`shrink-0 text-xs font-medium tabular-nums ${up ? 'text-[#86efac]' : 'text-[#fca5a5]'}`}>
                      {up ? '+' : ''}
                      {pct}%
                    </span>
                  </div>
                  <div className="mt-1.5 grid grid-cols-2 gap-1">
                    <div className="flex justify-end overflow-hidden rounded-l-full bg-white/[0.04]">
                      {!up && <div className="h-1.5 rounded-l-full bg-[#fca5a5]/80" style={{ width: `${w}%` }} />}
                    </div>
                    <div className="flex justify-start overflow-hidden rounded-r-full bg-white/[0.04]">
                      {up && <div className="h-1.5 rounded-r-full bg-[#86efac]/80" style={{ width: `${w}%` }} />}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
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
  const [cold, setCold] = useState(false);
  const [dauMode, setDauMode] = useState<'users' | 'sessions'>('users');
  const [featView, setFeatView] = useState<'features' | 'categories'>('features');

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

  const adoption = useMemo(() => {
    if (cold || !features.data || !unused.data) return null;
    const usedCount = features.data.filter((f) => f.uses > 0).length;
    const total = usedCount + unused.data.length;
    if (!total) return null;
    return { used: usedCount, total, pct: Math.round((usedCount / total) * 100) };
  }, [cold, features.data, unused.data]);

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
          <div className="grid grid-cols-2 gap-5 lg:grid-cols-3 xl:grid-cols-5">
            <Stat icon={IconUsers} label="Active today" value={o ? nf.format(o.dau_today) : null} sub="Users and guest installs" />
            <Stat icon={IconUsers} label="Weekly active" value={o ? nf.format(o.wau) : null} sub="Last 7 days" />
            <Stat icon={IconUsers} label="Monthly active" value={o ? nf.format(o.mau) : null} sub="Last 30 days" />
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
              {adoption && (
                <div className="mt-4">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-[#8b8b94]">
                      Feature adoption ({adoption.used} of {adoption.total} used)
                    </span>
                    <span className="font-medium tabular-nums text-[#e4e4e7]">{adoption.pct}%</span>
                  </div>
                  <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
                    <div className="h-full rounded-full" style={{ width: `${adoption.pct}%`, background: C.violet }} />
                  </div>
                </div>
              )}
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

            {/* Feature leaderboard */}
            <Card>
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="flex items-center gap-2 text-lg font-semibold">
                    <IconChartBar size={18} stroke={1.7} className="text-[#a1a1aa]" />
                    Top features
                  </h3>
                  <p className="mt-0.5 text-xs text-[#8b8b94]">
                    {featView === 'features' ? `Uses & share in ${range} days · vs prior ${range}d` : `Share by category in ${range} days`}
                  </p>
                </div>
                <Toggle
                  label="Feature view"
                  value={featView}
                  onChange={setFeatView}
                  className="bg-[#1C1C20]"
                  options={[
                    { value: 'features', label: 'Features' },
                    { value: 'categories', label: 'Categories' },
                  ]}
                />
              </div>
              {features.error ? (
                <CardError text={features.error} />
              ) : features.data ? (
                featView === 'features' ? <Leaderboard features={features.data} /> : <CategoryBreakdown features={features.data} />
              ) : (
                <div className="mt-4 space-y-3">
                  {Array.from({ length: 6 }, (_, i) => (
                    <Skeleton key={i} className="h-8 w-full" />
                  ))}
                </div>
              )}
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

            {/* Feature momentum */}
            <Card>
              <h3 className="flex items-center gap-2 text-lg font-semibold">
                <IconTrendingUp size={18} stroke={1.7} className="text-[#a1a1aa]" />
                Feature momentum
              </h3>
              {features.error ? (
                <CardError text={features.error} />
              ) : features.data ? (
                <FeatureMomentumCard features={features.data} range={range} />
              ) : (
                <Skeleton className="mt-4 h-[210px] w-full" />
              )}
            </Card>
          </div>
        </div>
      )}
    </section>
  );
}
