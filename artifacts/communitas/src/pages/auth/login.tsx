import { useState, useEffect, useCallback } from "react";
import { Link, useLocation } from "wouter";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { useLogin, useChallenge2FA } from "@workspace/api-client-react";
import { useAuth } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp";
import { useToast } from "@/hooks/use-toast";
import { ArrowRight, Loader2, Fingerprint, ScanFace } from "lucide-react";
import { AuthHeader } from "@/components/auth/AuthHeader";
import { useKeyboardSafeFocus } from "@/hooks/use-keyboard-safe-focus";
import { isNativePlatform } from "@/lib/capacitor";
import {
  checkBiometricAvailability,
  getBiometricCredentials,
  storeBiometricCredentials,
  deleteBiometricCredentials,
  isBiometricEnabled,
  hasBiometricOptedOut,
  consumeBiometricAutoSuppressed,
  setBiometricOptedOut,
  onBiometricStateChange,
  getCachedBiometricAvailability,
  recordBiometricLoginOutcome,
  BiometricError,
} from "@/lib/biometric";

const loginSchema = z.object({
  email: z.string().email("Please enter a valid email address"),
  password: z.string().min(1, "Password is required"),
});

const mfaSchema = z.object({
  code: z.string().length(6, "Code must be 6 digits"),
});

export default function LoginPage() {
  const [, setLocation] = useLocation();
  const { login: setAuthToken } = useAuth();
  const { toast } = useToast();
  const handleInputFocus = useKeyboardSafeFocus();

  const [needsMfa, setNeedsMfa] = useState(false);
  const [tempToken, setTempToken] = useState("");
  const [pendingCredentials, setPendingCredentials] = useState<{ email: string; password: string } | null>(null);
  const [biometryLabel, setBiometryLabel] = useState("Biometric");
  const [biometricLoginAttempted, setBiometricLoginAttempted] = useState(false);
  // Sync-initialise from localStorage so the manual biometric button
  // renders on first paint (no async useEffect race).
  const [biometricAvailable, setBiometricAvailable] = useState<boolean>(() =>
    getCachedBiometricAvailability(),
  );
  const [biometricEnabled, setBiometricEnabled] = useState<boolean>(() =>
    isBiometricEnabled(),
  );
  const [biometricBusy, setBiometricBusy] = useState(false);
  const [buildLabel, setBuildLabel] = useState<string>("");

  const loginMutation = useLogin();
  const challengeMutation = useChallenge2FA();

  const form = useForm<z.infer<typeof loginSchema>>({
    resolver: zodResolver(loginSchema),
    defaultValues: { email: "", password: "" },
  });

  const mfaForm = useForm<z.infer<typeof mfaSchema>>({
    resolver: zodResolver(mfaSchema),
    defaultValues: { code: "" },
  });

  const completeLogin = useCallback(async (
    token: string,
    role: string,
    credentials?: { email: string; password: string }
  ) => {
    const redirect = "/app";

    // Sign the user in immediately so they never get stuck staring at a
    // dialog if biometric enrollment fails.
    setAuthToken(token);

    // Inline enrollment: if eligible, run the OS Face ID scan as the
    // user-visible "do you want to enable this?" moment. No separate
    // in-app AlertDialog — that was redundant with the iOS prompt.
    if (
      isNativePlatform &&
      credentials &&
      !isBiometricEnabled() &&
      !hasBiometricOptedOut()
    ) {
      const { isAvailable, biometryType } = await checkBiometricAvailability();
      if (isAvailable) {
        const label = biometryType || "Biometric";
        try {
          await storeBiometricCredentials(credentials.email, credentials.password, {
            reason: `Enable ${label} login`,
            title: `Enable ${label}`,
            subtitle: "Sign in faster next time",
            description: `Confirm with ${label} to save your credentials securely on this device.`,
          });
          toast({
            title: `${label} enabled`,
            description: `Signed in. You can use ${label} on your next login.`,
          });
          setLocation(redirect);
          return;
        } catch (err) {
          if (err instanceof BiometricError && err.code === "VERIFY_FAILED") {
            // User cancelled the Face ID scan — treat as opt-out so we
            // don't pester them on every subsequent login. Pass the reason
            // so the diagnostic dump preserves *why* we opted out.
            setBiometricOptedOut("VERIFY_FAILED:enroll_cancelled");
          } else {
            const message =
              err instanceof BiometricError
                ? err.message
                : (err as any)?.message || "Could not enable biometric login.";
            toast({
              variant: "destructive",
              title: `${label} not enabled`,
              description: `${message} You can try again from Settings.`,
            });
          }
        }
      }
    }

    toast({ title: "Welcome back", description: "Successfully logged in." });
    setLocation(redirect);
  }, [setAuthToken, toast, setLocation]);

  const runBiometricLogin = useCallback(async (trigger: "auto" | "manual") => {
    if (!isNativePlatform || biometricBusy) return;
    if (!isBiometricEnabled()) {
      recordBiometricLoginOutcome(trigger, "failed", "NOT_ENROLLED");
      return;
    }
    const { isAvailable, biometryType } = await checkBiometricAvailability();
    if (!isAvailable) {
      recordBiometricLoginOutcome(trigger, "failed", "UNAVAILABLE");
      return;
    }
    if (biometryType) setBiometryLabel(biometryType);

    setBiometricBusy(true);
    try {
      const creds = await getBiometricCredentials();
      if (!creds) {
        recordBiometricLoginOutcome(trigger, "failed", "NO_CREDS_OR_VERIFY_CANCELLED");
        setBiometricBusy(false);
        return;
      }
      loginMutation.mutate(
        { data: { email: creds.email, password: creds.password } },
        {
          onSuccess: (res) => {
            if (res.data.requiresTwoFactor && res.data.tempToken) {
              setTempToken(res.data.tempToken);
              setNeedsMfa(true);
              recordBiometricLoginOutcome(trigger, "success", "REQUIRES_2FA");
            } else if (res.data.token) {
              setAuthToken(res.data.token);
              toast({
                title: "Welcome back",
                description: `Signed in with ${biometryType || biometryLabel}.`,
              });
              recordBiometricLoginOutcome(trigger, "success");
              setLocation("/app");
            }
          },
          onError: async (error: any) => {
            const status = error?.response?.status || error?.status;
            const message = error?.data?.error || error?.message || "Login failed";
            if (status === 401 || status === 403) {
              await deleteBiometricCredentials();
              toast({
                variant: "destructive",
                title: "Saved credentials no longer valid",
                description:
                  "Please sign in with your password to re-enable biometric login.",
              });
              recordBiometricLoginOutcome(trigger, "failed", `HTTP_${status}`, message);
            } else {
              recordBiometricLoginOutcome(trigger, "failed", `HTTP_${status ?? "?"}`, message);
            }
          },
          onSettled: () => setBiometricBusy(false),
        },
      );
    } catch (err: any) {
      recordBiometricLoginOutcome(trigger, "failed", "EXCEPTION", err?.message);
      setBiometricBusy(false);
    }
  }, [biometricBusy, biometryLabel, loginMutation, setAuthToken, toast, setLocation]);

  // Track current biometric availability + enrollment so the manual
  // "Sign in with X" button can show/hide reactively.
  useEffect(() => {
    if (!isNativePlatform) return;
    let cancelled = false;
    const refresh = async () => {
      const { isAvailable, biometryType } = await checkBiometricAvailability();
      if (cancelled) return;
      setBiometricAvailable(isAvailable);
      if (biometryType) setBiometryLabel(biometryType);
      setBiometricEnabled(isBiometricEnabled());
    };
    refresh();
    const unsubscribe = onBiometricStateChange(refresh);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  // Auto-attempt biometric login once on mount — but not immediately after
  // a voluntary logout (the user explicitly chose to sign out).
  useEffect(() => {
    if (!isNativePlatform || biometricLoginAttempted) return;
    setBiometricLoginAttempted(true);
    if (consumeBiometricAutoSuppressed()) return;
    void runBiometricLogin("auto");
  }, [biometricLoginAttempted, runBiometricLogin]);

  // Read the native build/version once on mount so the diagnostic build
  // tag at the bottom of the login form proves which bundle is loaded.
  useEffect(() => {
    if (!isNativePlatform) return;
    let cancelled = false;
    (async () => {
      try {
        const { App } = await import("@capacitor/app");
        const info = await App.getInfo();
        if (cancelled) return;
        setBuildLabel(`v${info.version} (${info.build})`);
      } catch {
        /* best-effort */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const onSubmit = (values: z.infer<typeof loginSchema>) => {
    loginMutation.mutate(
      { data: values },
      {
        onSuccess: (res) => {
          if (res.data.requiresTwoFactor && res.data.tempToken) {
            setPendingCredentials({ email: values.email, password: values.password });
            setTempToken(res.data.tempToken);
            setNeedsMfa(true);
          } else if (res.data.token) {
            completeLogin(res.data.token, res.data.user.role, {
              email: values.email,
              password: values.password,
            });
          }
        },
        onError: (error: any) => {
          const status = error?.response?.status || error?.status;
          if (status === 429) {
            toast({
              variant: "destructive",
              title: "Please slow down",
              description:
                error?.data?.error ||
                "Too many login attempts. Please wait a few minutes before trying again.",
            });
            return;
          }
          toast({
            variant: "destructive",
            title: "Login failed",
            description: error?.data?.error || error.message || "Invalid credentials. Please try again.",
          });
        },
      }
    );
  };

  const onMfaSubmit = (values: z.infer<typeof mfaSchema>) => {
    challengeMutation.mutate(
      { data: { tempToken, code: values.code } },
      {
        onSuccess: (res) => {
          if (res.data.token) {
            if (pendingCredentials) {
              completeLogin(res.data.token, res.data.user.role, pendingCredentials);
            } else {
              setAuthToken(res.data.token);
              toast({ title: "Verification successful", description: "Successfully logged in." });
              setLocation("/app");
            }
          }
        },
        onError: (error: any) => {
          const status = error?.response?.status || error?.status;
          if (status === 429) {
            toast({
              variant: "destructive",
              title: "Please slow down",
              description:
                error?.data?.error ||
                "Too many verification attempts. Please wait a few minutes before trying again.",
            });
            mfaForm.reset();
            return;
          }
          toast({
            variant: "destructive",
            title: "Verification failed",
            description: error?.data?.error || error.message || "Invalid code. Please try again.",
          });
          mfaForm.reset();
        }
      }
    );
  };

  return (
    <div className="min-h-[100dvh] bg-background flex">
      {/* Left side: Form */}
      <div
        className={`flex-1 flex flex-col px-6 sm:px-8 lg:flex-none lg:w-[480px] xl:w-[560px] lg:px-6 ${
          isNativePlatform ? "justify-start" : "justify-center lg:justify-center"
        }`}
        style={{
          paddingTop: isNativePlatform
            ? "max(3rem, calc(env(safe-area-inset-top) + 2rem))"
            : "max(2rem, env(safe-area-inset-top))",
          // Generous bottom padding on native so the iOS Passwords accessory
          // bar (~44pt) never crowds the last field when the keyboard is up.
          paddingBottom: isNativePlatform
            ? "max(6rem, calc(env(safe-area-inset-bottom) + 5rem))"
            : "max(2rem, env(safe-area-inset-bottom))",
        }}
      >
        <div
          className={`mx-auto w-full max-w-sm lg:w-96 flex flex-col ${
            isNativePlatform ? "" : "justify-center flex-1 lg:block"
          }`}
          onFocusCapture={handleInputFocus}
        >
          <AuthHeader>
            <h2 className="text-3xl font-serif font-bold text-foreground mb-2">
              {needsMfa ? "Two-Factor Verification" : "Welcome back"}
            </h2>
            <p className="text-muted-foreground text-sm">
              {needsMfa
                ? "Enter the 6-digit code from your authenticator app."
                : "Enter your details to access the Den."}
            </p>
          </AuthHeader>

          {!needsMfa ? (
            <Form {...form}>
              <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6">
                <FormField
                  control={form.control}
                  name="email"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Email</FormLabel>
                      <FormControl>
                        <Input placeholder="you@example.com" autoComplete="username" {...field} className="bg-card" />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="password"
                  render={({ field }) => (
                    <FormItem>
                      <div className="flex items-center justify-between">
                        <FormLabel>Password</FormLabel>
                        <Link href="/auth/forgot" className="text-sm font-medium text-primary hover:underline">
                          Forgot password?
                        </Link>
                      </div>
                      <FormControl>
                        <PasswordInput placeholder="••••••••" autoComplete="current-password" {...field} className="bg-card" />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <Button 
                  type="submit" 
                  className="w-full py-6 text-base font-medium shadow-sm hover-elevate" 
                  disabled={loginMutation.isPending || biometricBusy}
                >
                  {loginMutation.isPending ? <Loader2 className="w-5 h-5 animate-spin" /> : "Sign in"}
                </Button>
                {isNativePlatform && biometricEnabled && biometricAvailable && (
                  <Button
                    type="button"
                    variant="outline"
                    className="w-full py-6 text-base font-medium hover-elevate flex items-center justify-center gap-2"
                    disabled={loginMutation.isPending || biometricBusy}
                    onClick={() => void runBiometricLogin("manual")}
                    data-testid="button-biometric-login"
                  >
                    {biometricBusy ? (
                      <Loader2 className="w-5 h-5 animate-spin" />
                    ) : (
                      <>
                        {biometryLabel === "Face ID" || biometryLabel === "Face Authentication" ? (
                          <ScanFace className="w-5 h-5" />
                        ) : (
                          <Fingerprint className="w-5 h-5" />
                        )}
                        <span>Sign in with {biometryLabel}</span>
                      </>
                    )}
                  </Button>
                )}
              </form>
            </Form>
          ) : (
            <Form {...mfaForm}>
              <form onSubmit={mfaForm.handleSubmit(onMfaSubmit)} className="space-y-6">
                <FormField
                  control={mfaForm.control}
                  name="code"
                  render={({ field }) => (
                    <FormItem className="flex flex-col items-center">
                      <FormLabel className="sr-only">Authentication Code</FormLabel>
                      <FormControl>
                        <InputOTP maxLength={6} {...field} autoFocus>
                          <InputOTPGroup>
                            <InputOTPSlot index={0} />
                            <InputOTPSlot index={1} />
                            <InputOTPSlot index={2} />
                            <InputOTPSlot index={3} />
                            <InputOTPSlot index={4} />
                            <InputOTPSlot index={5} />
                          </InputOTPGroup>
                        </InputOTP>
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <div className="flex gap-3">
                  <Button 
                    type="button" 
                    variant="outline" 
                    className="w-full py-6"
                    onClick={() => setNeedsMfa(false)}
                    disabled={challengeMutation.isPending}
                  >
                    Back
                  </Button>
                  <Button 
                    type="submit" 
                    className="w-full py-6 shadow-sm hover-elevate" 
                    disabled={challengeMutation.isPending || mfaForm.watch("code").length !== 6}
                  >
                    {challengeMutation.isPending ? <Loader2 className="w-5 h-5 animate-spin" /> : "Verify"}
                  </Button>
                </div>
              </form>
            </Form>
          )}

          {!needsMfa && (
            <div className="mt-10 pt-6 border-t border-border flex flex-col items-center gap-2">
              <p className="text-sm text-muted-foreground">Don't have an account?</p>
              <Link href="/checkout" className="inline-flex items-center gap-2 text-sm font-medium text-primary hover:text-primary/80 transition-colors">
                Register for an account <ArrowRight className="w-4 h-4" />
              </Link>
            </div>
          )}
          {buildLabel && (
            <p
              className="mt-6 text-center text-[10px] text-muted-foreground/40 font-mono"
              data-testid="text-build-label"
            >
              {buildLabel}
            </p>
          )}
        </div>
      </div>

      {/* Right side: Visual */}
      <div className="hidden lg:block relative w-0 flex-1 overflow-hidden" style={{ backgroundColor: "#000000" }}>
        <div className="absolute inset-0 flex flex-col items-center justify-center p-12 gap-10">
          <img
            src="/assets/lns-crest.png"
            alt="Lions Not Sheep crest"
            className="w-48 h-48 object-contain opacity-90 drop-shadow-2xl"
          />
          <div className="max-w-lg text-center">
            <h1 className="text-4xl lg:text-5xl font-serif font-bold text-white leading-tight mb-6">
              Welcome to the Den.
            </h1>
            <p className="text-lg text-white/60">
              A private community built for those who lead from the front — focused on accountability, brotherhood, and relentless growth.
            </p>
          </div>
        </div>
      </div>

    </div>
  );
}
