'use client';

// /admin/analytics ("Advanced analytics"): app usage from BigQuery rollups and the User Activity Explorer
// with its access log. Data comes from admin-api's /admin/analytics/* (ANALYTICS_LOG_PIPELINE.md Step 9).

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { IconLoader2, IconMenu2, IconRefresh } from '@tabler/icons-react';
import AdminSidebar from '@/components/admin/AdminSidebar';
import { adminSupabase, isAdminSession } from '@/lib/admin/client';
import AppUsage from './usage';
import UserExplorer from './explorer';
import { Toggle, type Env, type Range } from './shared';

export default function AdvancedAnalytics() {
  const router = useRouter();
  const [adminEmail, setAdminEmail] = useState<string | null>(null);
  const [navOpen, setNavOpen] = useState(false);
  const [env, setEnv] = useState<Env>('staging');
  const [range, setRange] = useState<Range>(30);
  const [reloadKey, setReloadKey] = useState(0);

  const signOut = useCallback(async () => {
    await adminSupabase.auth.signOut();
    router.replace('/admin');
  }, [router]);

  // Guard: only an admin session may see this page (same rule as /admin/dashboard).
  useEffect(() => {
    adminSupabase.auth.getSession().then(({ data }) => {
      if (!isAdminSession(data.session)) router.replace('/admin');
      else setAdminEmail(data.session!.user.email ?? '');
    });
    const { data: sub } = adminSupabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT' || (session && !isAdminSession(session))) router.replace('/admin');
    });
    return () => sub.subscription.unsubscribe();
  }, [router]);

  if (adminEmail === null) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#1C1C20]">
        <IconLoader2 className="h-6 w-6 animate-spin text-[#85868c]" />
      </main>
    );
  }

  return (
    <div className="flex min-h-screen bg-[#1C1C20]">
      <AdminSidebar open={navOpen} onClose={() => setNavOpen(false)} onSignOut={signOut} email={adminEmail} />

      <div className="min-w-0 flex-1 px-4 pb-10 pt-5 sm:px-8 lg:px-10">
        <header className="flex flex-wrap items-center gap-3 sm:gap-4">
          <button className="text-[#a1a1aa] lg:hidden" onClick={() => setNavOpen(true)} aria-label="Open menu">
            <IconMenu2 size={22} />
          </button>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-[28px]">Advanced analytics</h1>

          <div className="ml-auto flex flex-wrap items-center gap-2">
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
            <button
              onClick={() => setReloadKey((k) => k + 1)}
              aria-label="Refresh"
              title="Refresh"
              className="flex h-9 w-9 items-center justify-center rounded-full border border-white/10 text-[#d4d4d8] transition hover:border-white/25"
            >
              <IconRefresh size={16} />
            </button>
          </div>
        </header>

        <div className="mt-6 space-y-12">
          <AppUsage env={env} range={range} reloadKey={reloadKey} onAuthError={signOut} />
          <UserExplorer env={env} range={range} reloadKey={reloadKey} onAuthError={signOut} />
        </div>
      </div>
    </div>
  );
}
