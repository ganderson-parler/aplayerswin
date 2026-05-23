import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { useGetMe, useLogout, setAuthTokenGetter, getGetMeQueryKey, type UserWithProfile } from "@workspace/api-client-react";
import { useLocation } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { unregisterPushToken } from "@/hooks/use-push-notifications";
import { suppressNextBiometricAutoAttempt } from "@/lib/biometric";

interface AuthContextType {
  user: UserWithProfile | null;
  isLoading: boolean;
  login: (token: string) => void;
  logout: () => void;
}

const AuthContext = createContext<AuthContextType | null>(null);

const TOKEN_KEY = "lns_auth_token";
const OLD_TOKEN_KEY = "communitas_auth_token";

if (!localStorage.getItem(TOKEN_KEY) && localStorage.getItem(OLD_TOKEN_KEY)) {
  localStorage.setItem(TOKEN_KEY, localStorage.getItem(OLD_TOKEN_KEY)!);
  localStorage.removeItem(OLD_TOKEN_KEY);
}

setAuthTokenGetter(() => localStorage.getItem(TOKEN_KEY));

export function AuthProvider({ children }: { children: ReactNode }) {
  const [, setLocation] = useLocation();
  const queryClient = useQueryClient();
  const [token, setToken] = useState<string | null>(localStorage.getItem(TOKEN_KEY));

  const { data: getMeData, isLoading, refetch } = useGetMe({
    query: {
      queryKey: getGetMeQueryKey(),
      enabled: !!token,
      retry: false,
    },
  });

  const user = getMeData?.data ?? null;
  const logoutMutation = useLogout();

  const login = (newToken: string) => {
    localStorage.setItem(TOKEN_KEY, newToken);
    setToken(newToken);
    refetch();
  };

  const handleLogout = async () => {
    await unregisterPushToken();
    suppressNextBiometricAutoAttempt();
    // NOTE: do NOT call deleteBiometricCredentials() here. Logout is the
    // moment the user MOST wants Face ID available on the next sign-in;
    // wiping the keychain entry on every logout was the root cause of the
    // missing biometric button after logout (TestFlight #99). Biometric
    // credentials are deleted only when:
    //   (a) the user explicitly disables biometric in Settings, or
    //   (b) the stored creds fail with 401/403 — handled inside
    //       runBiometricLogin's onError in pages/auth/login.tsx.
    localStorage.removeItem(TOKEN_KEY);
    setToken(null);
    queryClient.clear();
    logoutMutation.mutate(undefined, {
      onSettled: () => {
        setLocation("/auth");
      },
    });
  };

  useEffect(() => {
    if (token && !isLoading && !user) {
      handleLogout();
    }
  }, [token, isLoading, user]);

  return (
    <AuthContext.Provider value={{ user, isLoading: !!token && isLoading, login, logout: handleLogout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
