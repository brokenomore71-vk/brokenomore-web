'use client';

// The admin panel's left navigation, shared by /admin/dashboard, /admin/analytics and /admin/content/*.

import Image from 'next/image';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  IconCalendarEvent,
  IconChartHistogram,
  IconCreditCard,
  IconHelpCircle,
  IconLayoutDashboard,
  IconLogout,
  IconPresentation,
  IconX,
} from '@tabler/icons-react';
import { cn } from '@/lib/utils';

export const MAIN_NAV = [
  { href: '/admin/dashboard', label: 'Dashboard', icon: IconLayoutDashboard },
  { href: '/admin/analytics', label: 'Advanced analytics', icon: IconChartHistogram },
];

export const CONTENT_NAV = [
  { href: '/admin/content/credit-cards', label: 'Credit Cards', icon: IconCreditCard },
  { href: '/admin/content/festivals', label: 'Festivals', icon: IconCalendarEvent },
  { href: '/admin/content/feature-slides', label: 'Feature Slides', icon: IconPresentation },
  { href: '/admin/content/faqs', label: 'FAQs', icon: IconHelpCircle },
];

export default function AdminSidebar({
  open,
  onClose,
  onSignOut,
  email,
}: {
  open: boolean;
  onClose: () => void;
  onSignOut: () => void;
  /** Shown above "Log out" when given. */
  email?: string | null;
}) {
  const pathname = usePathname() ?? '';

  const link = (active: boolean) =>
    cn(
      'flex items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm transition',
      active ? 'bg-[#2C2C32] font-medium text-white' : 'text-[#a1a1aa] hover:bg-white/[0.04] hover:text-white',
    );

  return (
    <>
      {open && <div className="fixed inset-0 z-30 bg-black/60 lg:hidden" onClick={onClose} />}
      <div className="hidden w-60 shrink-0 lg:block" aria-hidden="true" />
      <aside
        className={cn(
          'fixed inset-y-0 left-0 z-40 flex w-60 flex-col overflow-y-auto border-r border-white/[0.06] bg-[#1C1C20] px-4 py-6 transition-transform lg:translate-x-0',
          open ? 'translate-x-0' : '-translate-x-full',
        )}
      >
        <div className="flex items-center gap-2.5 px-2">
          <Image src="/assets/images/main_logo.png" alt="" width={30} height={30} className="h-[30px] w-[30px] rounded-lg" />
          <span className="text-[15px] font-semibold tracking-[0.06em]">BROKENOMORE</span>
          <button className="ml-auto text-[#85868c] lg:hidden" onClick={onClose} aria-label="Close menu">
            <IconX size={20} />
          </button>
        </div>

        <nav className="mt-10 space-y-1.5">
          {MAIN_NAV.map(({ href, label, icon: Icon }) => (
            <Link key={href} href={href} onClick={onClose} className={link(pathname.startsWith(href))}>
              <Icon size={19} stroke={1.6} />
              {label}
            </Link>
          ))}
          <p className="px-3.5 pb-1 pt-5 text-[11px] font-medium uppercase tracking-wider text-[#5c5c63]">App content</p>
          {CONTENT_NAV.map(({ href, label, icon: Icon }) => (
            <Link key={href} href={href} onClick={onClose} className={link(pathname.startsWith(href))}>
              <Icon size={19} stroke={1.6} />
              {label}
            </Link>
          ))}
        </nav>

        <div className="mt-auto">
          {email && (
            <p className="truncate px-3.5 pb-2 text-xs text-[#5c5c63]" title={email}>
              {email}
            </p>
          )}
          <button
            onClick={onSignOut}
            className="flex w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm text-[#a1a1aa] transition hover:bg-white/[0.04] hover:text-white"
          >
            <IconLogout size={19} stroke={1.6} />
            Log out
          </button>
        </div>
      </aside>
    </>
  );
}
