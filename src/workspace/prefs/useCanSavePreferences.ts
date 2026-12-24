import { useAuth } from '../../contexts/AuthContext';

/** useAuth, or null outside an AuthProvider (useAuth throws there; the hook is called either way). */
function useAuthIfProvided() {
  try {
    return useAuth();
  } catch {
    return null;
  }
}

/** Is a real user signed in? The anonymous account cannot save preferences (the server answers 403). */
export function useCanSavePreferences(): boolean {
  const auth = useAuthIfProvided();
  const user = auth?.authStatus?.authenticated ? auth.authStatus.user : null;
  return !!user && user.username !== 'anonymous';
}
