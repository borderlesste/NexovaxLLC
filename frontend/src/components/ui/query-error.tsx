'use client';
import { ApiError, errorMessage } from '@/lib/api';
import { ErrorBox } from './misc';

type FailedQuery = { isError: boolean; data: unknown; error: unknown; refetch: () => unknown };

/** The request failed and there is nothing earlier to show: say so, never «no results». */
export const queryFailed = (q: Pick<FailedQuery, 'isError' | 'data'>) => q.isError && q.data === undefined;

/** Error of a failed request with a retry button (see `queryFailed`). A dropped connection has no message of ours, only the browser's in English. */
export function QueryError({ q, className = 'p-4' }: { q: FailedQuery; className?: string }) {
  return (
    <div className={className} role="alert">
      <ErrorBox message={q.error instanceof ApiError ? errorMessage(q.error) : 'Ocurrió un error inesperado.'} onRetry={() => void q.refetch()} />
    </div>
  );
}
