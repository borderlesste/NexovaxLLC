'use client';
import { useRouter } from 'next/navigation';
import { ErrorBox } from './misc';

/** Part of a page built on the server could not be loaded: says so, with a button that asks the server again. */
export function ServerErrorBox({ message }: { message: string }) {
  const router = useRouter();
  return (
    <div role="alert" data-server-error>
      <ErrorBox message={message} onRetry={() => router.refresh()} />
    </div>
  );
}
