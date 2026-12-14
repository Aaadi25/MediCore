'use client';
import { Sidebar } from '@/components/Sidebar';
import { ErrorState, Skeleton } from '@/components/ui';
import { useMe } from '@/lib/useMe';
import { Assistant } from '@/components/Assistant';

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const me = useMe();
  if (me.isLoading) return <div className="flex min-h-screen"><div className="hidden w-64 bg-navy-900 lg:block" /><div className="flex-1 space-y-4 p-8"><Skeleton className="h-10 w-64" /><div className="grid gap-4 md:grid-cols-3">{[1, 2, 3].map((i) => <Skeleton key={i} className="h-24" />)}</div><Skeleton className="h-64" /></div></div>;
  if (me.error || !me.data) return <div className="p-8"><ErrorState error={me.error} onRetry={() => me.refetch()} /></div>;
  return (
    <div className="min-h-screen">
      <Sidebar me={me.data} />
      <Assistant />
      <main id="main" className="px-4 pb-10 pt-16 lg:ml-64 lg:px-8 lg:pt-8">{children}</main>
    </div>
  );
}
