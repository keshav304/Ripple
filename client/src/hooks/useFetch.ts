import { useState, useEffect, useCallback, useRef } from 'react';

/** Generic data-fetching hook */
export function useFetch<T>(fetcher: () => Promise<T>, deps: any[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestIdRef = useRef(0);

  const refetch = useCallback(() => {
    const id = ++requestIdRef.current;
    setLoading(true);
    setError(null);
    fetcher()
      .then(result => { if (requestIdRef.current === id) setData(result); })
      .catch(err => {
        if (requestIdRef.current === id) {
          const message = err instanceof Error ? err.message : typeof err === 'string' ? err : JSON.stringify(err);
          setError(message);
        }
      })
      .finally(() => { if (requestIdRef.current === id) setLoading(false); });
  }, [fetcher, ...deps]);

  useEffect(() => {
    requestIdRef.current++;
    const id = requestIdRef.current;
    setLoading(true);
    setError(null);
    fetcher()
      .then(result => { if (requestIdRef.current === id) setData(result); })
      .catch(err => {
        if (requestIdRef.current === id) {
          const message = err instanceof Error ? err.message : typeof err === 'string' ? err : JSON.stringify(err);
          setError(message);
        }
      })
      .finally(() => { if (requestIdRef.current === id) setLoading(false); });
    return () => { requestIdRef.current++; };
  }, [refetch]);

  return { data, loading, error, refetch };
}
