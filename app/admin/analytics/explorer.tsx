'use client';

// User Activity Explorer and its access log, on /admin/analytics (ANALYTICS_LOG_PIPELINE.md Step 9 part 2).
// Opening a user, or listing the most active users, makes admin-api write a row to admin_audit_log first;
// names and emails are read from Supabase at request time and never stored in BigQuery.

import { useEffect, useState } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { IconClipboardList, IconCopy, IconSearch, IconShieldCheck, IconUserSearch, IconX } from '@tabler/icons-react';
import { adminGet, AdminApiError } from '@/lib/admin/client';
import { C } from '../dashboard/charts';
import {
  Card,
  CardError,
  d,
  dateTime,
  dayMonth,
  errorText,
  fullDate,
  nf,
  SectionTitle,
  shortDateTime,
  Skeleton,
  type Env,
  type Range,
} from './shared';

type Profile = { id: string; full_name: string | null; email: string | null; avatar_url: string | null; created_at: string };
type ActiveUser = { user_id: string; uses: number; active_days: number; features: number; last_used_at: string; profile: Profile | null; deleted_at?: string | null };
type UserFeature = { feature: string; display_name: string; category: string | null; uses: number; active_days: number; last_used_at: string };
type UserActivity = {
  user_id: string;
  total_uses: number;
  features: UserFeature[];
  daily: { date: string; uses: number }[];
  profile: Profile | null;
  deleted_at?: string | null;
};
type SearchHit = { id: string; full_name: string | null; email: string | null };
type AuditEntry = {
  id: number;
  at: string;
  admin_email: string | null;
  action: string;
  target_user_id: string | null;
  env: string | null;
  details: { days?: number; limit?: number };
  target: { full_name: string | null; email: string | null } | null;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const shortId = (id: string) => `${id.slice(0, 8)}…`;
const isAuth = (e: unknown) => e instanceof AdminApiError && (e.status === 401 || e.status === 403);

function Initials({ name, email, size = 32 }: { name?: string | null; email?: string | null; size?: number }) {
  const src = (name || email || '?').trim();
  const parts = src.split(/[\s@._-]+/).filter(Boolean);
  const text = ((parts[0]?.[0] || '?') + (name ? parts[1]?.[0] || '' : '')).toUpperCase();
  return (
    <span
      style={{ width: size, height: size, fontSize: Math.round(size * 0.32) }}
      className="flex shrink-0 items-center justify-center rounded-full bg-[#3a3a42] font-semibold text-[#e4e4e7]"
      aria-hidden
    >
      {text}
    </span>
  );
}

function DeletedBadge() {
  return (
    <span className="shrink-0 rounded-full bg-[#EF4444]/15 px-2 py-0.5 text-[10px] font-medium text-[#fca5a5]">
      Deleted
    </span>
  );
}

function UserName({
  profile,
  id,
  deletedAt,
}: {
  profile: { full_name: string | null; email: string | null } | null;
  id: string;
  deletedAt?: string | null;
}) {
  if (!profile) {
    return (
      <span className="min-w-0">
        <span className="flex items-center gap-1.5">
          <span className="truncate font-mono text-[12px] text-[#d4d4d8]" title={id}>
            {shortId(id)}
          </span>
          {deletedAt && <DeletedBadge />}
        </span>
        <span className="block truncate text-[11px] text-[#7b7b84]">{deletedAt ? 'Account deleted' : 'No production account'}</span>
      </span>
    );
  }
  return (
    <span className="min-w-0">
      <span className="flex items-center gap-1.5">
        <span className={`truncate ${profile.full_name ? 'text-[#f4f4f5]' : 'italic text-[#7b7b84]'}`}>{profile.full_name || 'No name yet'}</span>
        {deletedAt && <DeletedBadge />}
      </span>
      <span className="block truncate text-[11px] text-[#8b8b94]">{profile.email || shortId(id)}</span>
    </span>
  );
}

// ------------------------------------------------------------------------------------------- picker

function Picker({
  env,
  range,
  reloadKey,
  selected,
  onSelect,
  onAuthError,
  onAudited,
}: {
  env: Env;
  range: Range;
  reloadKey: number;
  selected: string | null;
  onSelect: (id: string) => void;
  onAuthError: () => void;
  onAudited: () => void;
}) {
  const [text, setText] = useState('');
  const [hits, setHits] = useState<{ q: string; users: SearchHit[]; error: string } | null>(null);
  const [showActive, setShowActive] = useState(false);
  const [active, setActive] = useState<{ key: string; users: ActiveUser[]; error: string } | null>(null);

  const q = text.trim();
  const isId = UUID.test(q);
  const searching = q.length >= 2 && !isId;

  // Search production accounts by name or email (the same search as the dashboard's user table).
  useEffect(() => {
    if (!searching) return;
    let cancelled = false;
    const t = setTimeout(() => {
      adminGet<{ users: SearchHit[] }>(`/admin/users?limit=8&search=${encodeURIComponent(q)}`).then(
        (r) => !cancelled && setHits({ q, users: r.users, error: '' }),
        (e) => {
          if (cancelled) return;
          if (isAuth(e)) onAuthError();
          else setHits({ q, users: [], error: errorText(e) });
        },
      );
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [q, searching, onAuthError]);

  // Most active users: loaded only when asked for, because every load is written to the audit log.
  const activeKey = `${env}|${range}|${reloadKey}`;
  useEffect(() => {
    if (!showActive) return;
    let cancelled = false;
    adminGet<{ users: ActiveUser[] }>(`/admin/analytics/users?env=${env}&days=${range}&limit=25`).then(
      (r) => {
        if (cancelled) return;
        setActive({ key: activeKey, users: r.users, error: '' });
        onAudited();
      },
      (e) => {
        if (cancelled) return;
        if (isAuth(e)) onAuthError();
        else setActive({ key: activeKey, users: [], error: errorText(e) });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [showActive, env, range, activeKey, onAuthError, onAudited]);

  const pick = (id: string) => {
    onSelect(id);
    setText('');
  };
  const row = (id: string) =>
    `flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left text-[13px] transition ${
      selected === id ? 'bg-[#3a3a42]' : 'hover:bg-white/[0.04]'
    }`;

  return (
    <Card className="flex flex-col">
      <h3 className="flex items-center gap-2 text-lg font-semibold">
        <IconUserSearch size={18} stroke={1.7} className="text-[#a1a1aa]" />
        Find a user
      </h3>
      <label className="relative mt-4 block">
        <span className="sr-only">Name, email or user id</span>
        <IconSearch size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#8b8b94]" />
        <input
          type="search"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && isId && pick(q.toLowerCase())}
          placeholder="Name, email or user id…"
          className="h-10 w-full rounded-xl bg-[#1C1C20] pl-9 pr-3 text-sm outline-none ring-1 ring-white/[0.06] placeholder:text-[#8b8b94] focus:ring-[#9085e9]/60"
        />
      </label>
      <p className="mt-2 text-[11px] text-[#7b7b84]">Names and emails come from production accounts. Staging users: paste their user id.</p>

      <div className="mt-3 max-h-[420px] flex-1 overflow-y-auto">
        {isId && (
          <button onClick={() => pick(q.toLowerCase())} className={row(q.toLowerCase())}>
            <Initials size={30} />
            <span className="min-w-0">
              <span className="block text-[#f4f4f5]">Open this user id</span>
              <span className="block truncate font-mono text-[11px] text-[#8b8b94]">{q.toLowerCase()}</span>
            </span>
          </button>
        )}

        {searching &&
          (!hits || hits.q !== q ? (
            <div className="space-y-2 pt-1">
              {Array.from({ length: 3 }, (_, i) => (
                <Skeleton key={i} className="h-10 w-full" />
              ))}
            </div>
          ) : hits.error ? (
            <CardError text={hits.error} />
          ) : hits.users.length === 0 ? (
            <p className="py-8 text-center text-sm text-[#8b8b94]">No accounts match “{q}”.</p>
          ) : (
            hits.users.map((u) => (
              <button key={u.id} onClick={() => pick(u.id)} className={row(u.id)}>
                <Initials name={u.full_name} email={u.email} size={30} />
                <UserName profile={u} id={u.id} />
              </button>
            ))
          ))}

        {!q &&
          (!showActive ? (
            <div className="py-6 text-center">
              <button
                onClick={() => setShowActive(true)}
                className="rounded-full border border-white/10 px-4 py-2 text-xs font-medium text-[#e4e4e7] transition hover:border-white/25"
              >
                Show most active users
              </button>
              <p className="mt-2 text-[11px] text-[#7b7b84]">Top 25 signed-in users for the period. Logged in the access log.</p>
            </div>
          ) : !active || active.key !== activeKey ? (
            <div className="space-y-2 pt-1">
              {Array.from({ length: 5 }, (_, i) => (
                <Skeleton key={i} className="h-10 w-full" />
              ))}
            </div>
          ) : active.error ? (
            <CardError text={active.error} />
          ) : active.users.length === 0 ? (
            <p className="py-8 text-center text-sm text-[#8b8b94]">No signed-in activity in this period.</p>
          ) : (
            <>
              <p className="px-2.5 pb-1 text-[11px] uppercase tracking-wider text-[#5c5c63]">Most active · {range} days</p>
              {active.users.map((u) => (
                <button key={u.user_id} onClick={() => pick(u.user_id)} className={row(u.user_id)}>
                  <Initials name={u.profile?.full_name} email={u.profile?.email} size={30} />
                  <span className="min-w-0 flex-1">
                    <UserName profile={u.profile} id={u.user_id} deletedAt={u.deleted_at} />
                  </span>
                  <span className="shrink-0 text-right">
                    <span className="block tabular-nums text-[#e4e4e7]">{nf.format(u.uses)}</span>
                    <span className="block text-[11px] tabular-nums text-[#7b7b84]">
                      {u.active_days} {u.active_days === 1 ? 'day' : 'days'}
                    </span>
                  </span>
                </button>
              ))}
            </>
          ))}
      </div>
    </Card>
  );
}

// ------------------------------------------------------------------------------------------- detail

function UsesTip({ active, payload }: { active?: boolean; payload?: { payload: { date: string; uses: number } }[] }) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;
  return (
    <div className="rounded-lg border border-white/10 bg-[#141417] px-3 py-2 text-xs shadow-xl">
      <p className="text-[#8b8b94]">{fullDate.format(d(p.date))}</p>
      <p className="mt-0.5 font-semibold text-white">
        {nf.format(p.uses)} {p.uses === 1 ? 'use' : 'uses'}
      </p>
    </div>
  );
}

function UsesBars({ data, range }: { data: { date: string; uses: number }[]; range: Range }) {
  const axis = { tickLine: false, axisLine: false, tick: { fill: C.axis, fontSize: 11 } } as const;
  return (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={data} margin={{ top: 8, right: 4, bottom: 0, left: -18 }} barCategoryGap={range === 7 ? '38%' : '18%'}>
        <CartesianGrid vertical={false} stroke={C.grid} strokeDasharray="4 4" />
        <XAxis dataKey="date" {...axis} interval={range === 7 ? 0 : range === 30 ? 6 : 14} tickFormatter={(v: string) => dayMonth.format(d(v))} />
        <YAxis {...axis} allowDecimals={false} width={44} />
        <Tooltip cursor={{ fill: 'rgba(255,255,255,0.04)' }} content={<UsesTip />} />
        <Bar dataKey="uses" fill={C.violet} radius={[4, 4, 4, 4]} maxBarSize={14} />
      </BarChart>
    </ResponsiveContainer>
  );
}

function Detail({
  userId,
  env,
  range,
  reloadKey,
  onClose,
  onAuthError,
  onAudited,
}: {
  userId: string;
  env: Env;
  range: Range;
  reloadKey: number;
  onClose: () => void;
  onAuthError: () => void;
  onAudited: () => void;
}) {
  const key = `${userId}|${env}|${range}|${reloadKey}`;
  const [state, setState] = useState<{ key: string; data: UserActivity | null; error: string } | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    adminGet<UserActivity>(`/admin/analytics/users/${userId}?env=${env}&days=${range}`).then(
      (data) => {
        if (cancelled) return;
        setState({ key, data, error: '' });
        onAudited();
      },
      (e) => {
        if (cancelled) return;
        if (isAuth(e)) onAuthError();
        else setState({ key, data: null, error: errorText(e) });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [userId, env, range, key, onAuthError, onAudited]);

  const ready = state?.key === key ? state : null;
  const a = ready?.data;
  const p = a?.profile ?? null;
  const activeDays = a ? a.daily.filter((x) => x.uses > 0).length : 0;
  const lastUsed = a?.features.reduce<string | null>((m, f) => (!m || f.last_used_at > m ? f.last_used_at : m), null) ?? null;

  const copy = () => {
    navigator.clipboard?.writeText(userId).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <Card className="flex flex-col xl:col-span-2">
      <div className="flex items-start gap-3">
        <Initials name={p?.full_name} email={p?.email} size={44} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h3 className="truncate text-lg font-semibold">{p ? p.full_name || p.email || 'No name yet' : 'User'}</h3>
            {a?.deleted_at && <DeletedBadge />}
          </div>
          <p className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-[#8b8b94]">
            {p?.email && p.full_name && <span className="truncate">{p.email}</span>}
            <button onClick={copy} className="inline-flex items-center gap-1 font-mono text-[11px] hover:text-white" title="Copy user id">
              {userId}
              <IconCopy size={12} />
            </button>
            {copied && <span className="text-[#86efac]">Copied</span>}
          </p>
          {a?.deleted_at ? (
            <p className="mt-1 text-[11px] text-[#fca5a5]">Account deleted {dateTime.format(new Date(a.deleted_at))} · purge pending</p>
          ) : (
            ready && !p && !ready.error && <p className="mt-1 text-[11px] text-[#7b7b84]">No production account with this id (usual for staging users).</p>
          )}
          {p && <p className="mt-1 text-[11px] text-[#7b7b84]">Joined {dateTime.format(new Date(p.created_at))}</p>}
        </div>
        <button onClick={onClose} aria-label="Close user" className="text-[#8b8b94] hover:text-white">
          <IconX size={18} />
        </button>
      </div>

      {ready?.error ? (
        <CardError text={ready.error} />
      ) : (
        <>
          <dl className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              { label: 'Feature uses', value: a ? nf.format(a.total_uses) : null },
              { label: 'Features used', value: a ? nf.format(a.features.length) : null },
              { label: 'Active days', value: a ? `${activeDays} / ${range} (${Math.round((activeDays / range) * 100)}%)` : null },
              { label: 'Last active', value: a ? (lastUsed ? shortDateTime.format(new Date(lastUsed)) : '–') : null },
            ].map((s) => (
              <div key={s.label} className="rounded-2xl bg-[#1C1C20] px-4 py-3">
                <dt className="text-[11px] text-[#8b8b94]">{s.label}</dt>
                <dd className="mt-1 truncate text-[15px] font-semibold tabular-nums">{s.value ?? <Skeleton className="h-5 w-14" />}</dd>
              </div>
            ))}
          </dl>

          <div className="mt-5 h-[160px]">{a ? <UsesBars data={a.daily} range={range} /> : <Skeleton className="h-full w-full" />}</div>

          <div className="mt-5 overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead>
                <tr className="text-xs text-[#7b7b84]">
                  <th className="pb-2 pr-3 font-normal">Feature</th>
                  <th className="hidden px-3 pb-2 font-normal sm:table-cell">Category</th>
                  <th className="px-3 pb-2 text-right font-normal">Uses</th>
                  <th className="px-3 pb-2 text-right font-normal">Share</th>
                  <th className="px-3 pb-2 text-right font-normal">Days</th>
                  <th className="hidden pb-2 pl-3 text-right font-normal md:table-cell">Last used</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {!a &&
                  Array.from({ length: 3 }, (_, i) => (
                    <tr key={i}>
                      <td colSpan={6} className="py-2">
                        <Skeleton className="h-6 w-full" />
                      </td>
                    </tr>
                  ))}
                {a && a.features.length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-sm text-[#8b8b94]">
                      No feature use in the last {range} days ({env === 'prod' ? 'production' : 'staging'} data).
                    </td>
                  </tr>
                )}
                {a?.features.map((f) => {
                  const pct = a.total_uses > 0 ? Math.round((f.uses / a.total_uses) * 100) : 0;
                  return (
                    <tr key={f.feature}>
                      <td className="py-2 pr-3 text-[#f4f4f5]" title={f.feature}>
                        {f.display_name}
                      </td>
                      <td className="hidden px-3 py-2 text-[#a1a1aa] sm:table-cell">{f.category || '–'}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{nf.format(f.uses)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">
                        <div className="inline-flex items-center justify-end gap-2">
                          <div className="hidden h-1.5 w-12 overflow-hidden rounded-full bg-white/[0.06] sm:block">
                            <div className="h-full rounded-full" style={{ width: `${pct}%`, background: C.violet }} />
                          </div>
                          <span className="w-8 text-right text-[#a1a1aa]">{pct}%</span>
                        </div>
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums text-[#a1a1aa]">{f.active_days}</td>
                      <td className="hidden whitespace-nowrap py-2 pl-3 text-right text-[#a1a1aa] md:table-cell">{dateTime.format(new Date(f.last_used_at))}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}

      <p className="mt-auto flex items-center gap-1.5 pt-5 text-[11px] text-[#7b7b84]">
        <IconShieldCheck size={14} />
        Opening a user is recorded in the access log below.
      </p>
    </Card>
  );
}

// ------------------------------------------------------------------------------------------- access log

function AccessLog({ reloadKey, onAuthError }: { reloadKey: number; onAuthError: () => void }) {
  const [state, setState] = useState<{ key: number; entries: AuditEntry[]; next: number | null; error: string } | null>(null);
  const [more, setMore] = useState<{ before: number; busy: boolean } | null>(null);

  useEffect(() => {
    let cancelled = false;
    adminGet<{ entries: AuditEntry[]; next_before: number | null }>('/admin/analytics/audit?limit=25').then(
      (r) => !cancelled && setState({ key: reloadKey, entries: r.entries, next: r.next_before, error: '' }),
      (e) => {
        if (cancelled) return;
        if (isAuth(e)) onAuthError();
        else setState({ key: reloadKey, entries: [], next: null, error: errorText(e) });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [reloadKey, onAuthError]);

  const loadMore = () => {
    if (!state?.next) return;
    const before = state.next;
    setMore({ before, busy: true });
    adminGet<{ entries: AuditEntry[]; next_before: number | null }>(`/admin/analytics/audit?limit=25&before=${before}`).then(
      (r) => {
        setState((s) => (s ? { ...s, entries: [...s.entries, ...r.entries], next: r.next_before } : s));
        setMore(null);
      },
      (e) => {
        setMore(null);
        if (isAuth(e)) onAuthError();
        else setState((s) => (s ? { ...s, error: errorText(e) } : s));
      },
    );
  };

  const label = (e: AuditEntry) => (e.action === 'analytics_user_view' ? 'Viewed user' : e.action === 'analytics_user_list' ? 'Listed active users' : e.action);

  return (
    <Card className="!px-0 !pb-2">
      <div className="px-5 sm:px-6">
        <h3 className="flex items-center gap-2 text-lg font-semibold">
          <IconClipboardList size={18} stroke={1.7} className="text-[#a1a1aa]" />
          Access log
        </h3>
        <p className="mt-0.5 text-xs text-[#8b8b94]">Every user lookup by an admin, newest first. Entries can&apos;t be edited or deleted.</p>
      </div>

      {state?.error && !state.entries.length ? (
        <CardError text={state.error} />
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-[13px]">
            <thead>
              <tr className="text-xs text-[#7b7b84]">
                <th className="px-5 pb-3 font-normal sm:px-6">When</th>
                <th className="px-3 pb-3 font-normal">Admin</th>
                <th className="px-3 pb-3 font-normal">Action</th>
                <th className="px-3 pb-3 font-normal">User</th>
                <th className="hidden px-5 pb-3 font-normal sm:table-cell sm:px-6">Data</th>
              </tr>
            </thead>
            <tbody>
              {!state &&
                Array.from({ length: 4 }, (_, i) => (
                  <tr key={i}>
                    <td colSpan={5} className="px-5 py-2 sm:px-6">
                      <Skeleton className="h-7 w-full" />
                    </td>
                  </tr>
                ))}
              {state && state.entries.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-6 py-10 text-center text-sm text-[#8b8b94]">
                    No lookups yet.
                  </td>
                </tr>
              )}
              {state?.entries.map((e) => (
                <tr key={e.id} className="hover:bg-white/[0.025]">
                  <td className="whitespace-nowrap px-5 py-2.5 tabular-nums text-[#d4d4d8] sm:px-6">{dateTime.format(new Date(e.at))}</td>
                  <td className="max-w-[180px] truncate px-3 py-2.5 text-[#a1a1aa]" title={e.admin_email || ''}>
                    {e.admin_email || '–'}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2.5 text-[#e4e4e7]">{label(e)}</td>
                  <td className="max-w-[220px] px-3 py-2.5">
                    {e.target_user_id ? (
                      <span className="block truncate" title={e.target_user_id}>
                        {e.target ? e.target.full_name || e.target.email : <span className="font-mono text-[12px] text-[#a1a1aa]">{shortId(e.target_user_id)}</span>}
                      </span>
                    ) : (
                      <span className="text-[#7b7b84]">–</span>
                    )}
                  </td>
                  <td className="hidden whitespace-nowrap px-5 py-2.5 text-[#a1a1aa] sm:table-cell sm:px-6">
                    {e.env === 'prod' ? 'Production' : e.env === 'staging' ? 'Staging' : '–'}
                    {e.details?.days ? ` · ${e.details.days} days` : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {state?.next && (
        <div className="px-5 pb-3 pt-2 sm:px-6">
          <button onClick={loadMore} disabled={!!more?.busy} className="text-xs font-medium text-[#a9a2ff] hover:text-[#c9c4ff] disabled:opacity-50">
            {more?.busy ? 'Loading…' : 'Load older entries'}
          </button>
        </div>
      )}
    </Card>
  );
}

// ------------------------------------------------------------------------------------------- section

export default function UserExplorer({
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
  const [selected, setSelected] = useState<string | null>(null);
  // Bumped after every audited call, so the access log shows the new row.
  const [audited, setAudited] = useState(0);
  const [onAudited] = useState(() => () => setAudited((n) => n + 1));

  return (
    <section aria-labelledby="user-explorer" className="space-y-5">
      <SectionTitle id="user-explorer" title="User Activity Explorer" sub="One user's feature usage. Names come from accounts at view time and are never stored in analytics." />

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
        <Picker
          env={env}
          range={range}
          reloadKey={reloadKey}
          selected={selected}
          onSelect={setSelected}
          onAuthError={onAuthError}
          onAudited={onAudited}
        />
        {selected ? (
          <Detail
            key={selected}
            userId={selected}
            env={env}
            range={range}
            reloadKey={reloadKey}
            onClose={() => setSelected(null)}
            onAuthError={onAuthError}
            onAudited={onAudited}
          />
        ) : (
          <Card className="flex min-h-[300px] flex-col items-center justify-center text-center xl:col-span-2">
            <IconUserSearch size={28} stroke={1.5} className="text-[#5c5c63]" />
            <p className="mt-3 text-sm text-[#a1a1aa]">Search for a user, paste a user id, or open one of the most active users.</p>
          </Card>
        )}
      </div>

      <AccessLog reloadKey={reloadKey + audited} onAuthError={onAuthError} />
    </section>
  );
}
