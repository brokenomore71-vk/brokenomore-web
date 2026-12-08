'use client';

// Frame for the admin panel's Content pages (/admin/content/*): the same sign-in and look as /admin/dashboard.
// Sign-in happens at /admin; without an admin session these pages send you there.

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { IconLoader2, IconMenu2 } from '@tabler/icons-react';
import type { Session } from '@supabase/supabase-js';
import { adminSupabase, isAdminSession } from '@/lib/admin/client';
import { adminApi, API_BASE, ApiError, type SessionInfo } from '@/lib/admin/api';
import AdminSidebar from './AdminSidebar';
import { Button, ToastProvider } from './ui';

const AdminContext = createContext<SessionInfo | null>(null);
export const useAdminSession = () => useContext(AdminContext);

type State = { stage: 'loading' } | { stage: 'error'; message: string } | { stage: 'ready'; info: SessionInfo };

export default function AdminShell({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const [state, setState] = useState<State>({ stage: 'loading' });
  // Supabase may report the session again (e.g. on tab focus). Re-checking would remount the page and throw
  // away an open, unsaved form, so a repeat for the user already checked is ignored.
  const checkedUser = useRef<string | null>(null);

  const signOut = useCallback(async () => {
    await adminSupabase.auth.signOut();
    router.replace('/admin');
  }, [router]);

  // Admin session (same rule as /admin/dashboard), then the content backend's own check
  const verify = useCallback(
    async (session: Session | null) => {
      if (!isAdminSession(session)) return router.replace('/admin');
      if (checkedUser.current === session!.user.id) return;
      checkedUser.current = session!.user.id;
      setState({ stage: 'loading' });
      try {
        setState({ stage: 'ready', info: await adminApi.session() });
      } catch (e) {
        checkedUser.current = null;
        // The admin session itself is fine (it passed the check above); only the content server refused it.
        // Never sign out here: that would bounce the admin back to the sign-in page in a loop.
        const message =
          e instanceof ApiError && e.status === 401
            ? `The content server didn't accept this sign-in (${e.message}). It must check sign-ins against the same Supabase project as this website.`
            : e instanceof ApiError && e.status === 403
              ? `The content server says this account has no admin access (${e.message}).`
              : e instanceof Error
                ? e.message
                : 'Something went wrong';
        setState({ stage: 'error', message });
      }
    },
    [router],
  );
  const check = useCallback(() => adminSupabase.auth.getSession().then(({ data }) => verify(data.session)), [verify]);

  useEffect(() => {
    adminSupabase.auth.getSession().then(({ data }) => verify(data.session));
    const { data } = adminSupabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT' || (session && !isAdminSession(session))) router.replace('/admin');
    });
    return () => data.subscription.unsubscribe();
  }, [verify, router]);

  return (
    <ToastProvider>
      {state.stage === 'loading' && (
        <main className="flex min-h-screen items-center justify-center">
          <IconLoader2 className="h-6 w-6 animate-spin text-[#85868c]" aria-label="Loading" />
        </main>
      )}
      {state.stage === 'error' && (
        <main className="flex min-h-screen items-center justify-center px-4">
          <div className="w-full max-w-[400px] rounded-[24px] border border-white/[0.06] bg-[#26262B] p-6">
            <h1 className="text-lg font-semibold">Can&apos;t reach the content service</h1>
            <p className="mt-2 text-sm text-[#a1a1aa]">{state.message}</p>
            <p className="mt-2 break-all text-xs text-[#5c5c63]">Backend: {API_BASE || 'not configured'}</p>
            <div className="mt-5 flex gap-2">
              <Button variant="primary" className="flex-1" onClick={check}>
                Try again
              </Button>
              <Button onClick={() => router.push('/admin/dashboard')}>Dashboard</Button>
            </div>
          </div>
        </main>
      )}
      {state.stage === 'ready' && (
        <AdminContext.Provider value={state.info}>
          <Frame info={state.info} onSignOut={signOut}>
            {children}
          </Frame>
        </AdminContext.Provider>
      )}
    </ToastProvider>
  );
}

function Frame({ info, onSignOut, children }: { info: SessionInfo; onSignOut: () => void; children: React.ReactNode }) {
  const [navOpen, setNavOpen] = useState(false);

  return (
    <div className="flex min-h-screen bg-[#1C1C20]">
      <AdminSidebar open={navOpen} onClose={() => setNavOpen(false)} onSignOut={onSignOut} email={info.email} />

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-3 px-4 pt-5 sm:px-8 lg:hidden">
          <button className="text-[#a1a1aa]" onClick={() => setNavOpen(true)} aria-label="Open menu">
            <IconMenu2 size={22} />
          </button>
        </div>
        {!info.writable && (
          <div role="status" className="mx-4 mt-5 rounded-2xl border border-[#F59E0B]/30 bg-[#F59E0B]/10 px-4 py-3 text-sm text-[#fcd34d] sm:mx-8 lg:mx-10">
            Read-only: {info.read_only_reason}
          </div>
        )}
        <div className="max-w-6xl px-4 pb-10 pt-5 sm:px-8 lg:px-10">{children}</div>
      </div>
    </div>
  );
}
