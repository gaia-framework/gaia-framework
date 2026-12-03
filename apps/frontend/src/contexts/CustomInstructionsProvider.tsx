import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useAuth } from '../hooks/useAuth';
import { useServices } from '../hooks/useServices';
import { CustomInstructionsContext } from './CustomInstructionsContext';

export function CustomInstructionsProvider({ children }: Readonly<{ children: ReactNode }>) {
  const { authResolved, isLoggedIn } = useAuth();
  const { userService } = useServices();
  const [instructions, setInstructions] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sessionActiveRef = useRef(false);
  const sessionGenerationRef = useRef(0);

  useEffect(() => {
    sessionGenerationRef.current += 1;
    sessionActiveRef.current = authResolved && isLoggedIn;
    if (!authResolved || !isLoggedIn) {
      setInstructions(null);
      setUpdatedAt(null);
      setLoading(false);
      setSaving(false);
      setError(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);
    void userService.getCustomInstructions()
      .then((preference) => {
        if (cancelled) return;
        setInstructions(preference.instructions);
        setUpdatedAt(preference.updatedAt);
      })
      .catch(() => {
        if (!cancelled) setError('Custom instructions could not be loaded.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [authResolved, isLoggedIn, userService]);

  const save = useCallback(async (nextInstructions: string | null) => {
    if (!sessionActiveRef.current) return;
    const sessionGeneration = sessionGenerationRef.current;
    const isCurrentSession = () => (
      sessionActiveRef.current && sessionGenerationRef.current === sessionGeneration
    );
    setSaving(true);
    setError(null);
    try {
      const preference = await userService.replaceCustomInstructions(nextInstructions);
      if (!isCurrentSession()) return;
      setInstructions(preference.instructions);
      setUpdatedAt(preference.updatedAt);
    } catch {
      if (!isCurrentSession()) return;
      setError('Custom instructions could not be saved.');
      throw new Error('Custom instructions could not be saved.');
    } finally {
      if (isCurrentSession()) setSaving(false);
    }
  }, [userService]);

  const clearError = useCallback(() => setError(null), []);
  const value = useMemo(() => ({
    instructions,
    updatedAt,
    loading,
    saving,
    error,
    save,
    clearError,
  }), [clearError, error, instructions, loading, save, saving, updatedAt]);

  return (
    <CustomInstructionsContext.Provider value={value}>
      {children}
    </CustomInstructionsContext.Provider>
  );
}
