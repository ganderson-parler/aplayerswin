import { getApiBaseUrl, isNativePlatform } from "@/lib/capacitor";
import { useState, useEffect, type ElementType } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { useAuth } from "@/hooks/use-auth";
import { 
  useChangePassword, 
  useSetup2FA, 
  useVerify2FA, 
  useDisable2FA 
} from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { Loader2, Shield, Key, Smartphone, Bell, Fingerprint, Wrench, Sun, Moon, Monitor } from "lucide-react";
import { useTheme, type ThemeMode } from "@/contexts/ThemeContext";
import { AppDiagnosticsModal } from "@/components/diagnostics/AppDiagnosticsModal";
import { SafetyAccountSection } from "@/components/safety/SafetyAccountSection";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp";
import {
  checkBiometricAvailability,
  isBiometricEnabled,
  storeBiometricCredentials,
  deleteBiometricCredentials,
  setBiometricOptedOut,
  clearBiometricOptedOut,
  onBiometricStateChange,
  BiometricError,
} from "@/lib/biometric";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

const passwordSchema = z.object({
  currentPassword: z.string().min(1, "Current password is required"),
  newPassword: z.string().min(8, "New password must be at least 8 characters"),
  confirmPassword: z.string().min(8, "Confirm password is required")
}).refine(data => data.newPassword === data.confirmPassword, {
  message: "Passwords do not match",
  path: ["confirmPassword"],
});

const NOTIFICATION_LABELS: Record<string, { label: string; description: string }> = {
  like: { label: "Likes", description: "When someone likes your post" },
  comment: { label: "Comments", description: "When someone comments on your post" },
  reply: { label: "Replies", description: "When someone replies to your comment" },
  mention: { label: "Mentions", description: "When someone @mentions you" },
  message: { label: "Messages", description: "New direct or group messages" },
  course_enrolled: { label: "Enrollments", description: "Course enrollment confirmations" },
  quiz_result: { label: "Quiz Results", description: "When a quiz is graded" },
  certificate: { label: "Certificates", description: "When you earn a certificate" },
  referral: { label: "Referrals", description: "When someone joins via your invite" },
  live_stream: { label: "Live Streams", description: "When a stream goes live" },
  system: { label: "System", description: "Admin announcements and updates" },
};

const THEME_OPTIONS: { value: ThemeMode; label: string; icon: ElementType }[] = [
  { value: "light", label: "Light", icon: Sun },
  { value: "system", label: "System", icon: Monitor },
  { value: "dark", label: "Dark", icon: Moon },
];

export default function AppSettings() {
  const { user } = useAuth();
  const { toast } = useToast();
  const { theme, setTheme } = useTheme();
  
  const [show2FASetup, setShow2FASetup] = useState(false);
  const [qrCode, setQrCode] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [verifyCode, setVerifyCode] = useState("");
  const [prefs, setPrefs] = useState<Record<string, boolean> | null>(null);
  const [prefsSaving, setPrefsSaving] = useState(false);
  const [biometricAvailable, setBiometricAvailable] = useState(false);
  const [biometricEnabled, setBiometricEnabled] = useState(false);
  const [biometryLabel, setBiometryLabel] = useState("Biometric");
  const [biometricToggling, setBiometricToggling] = useState(false);
  const [showBiometricPasswordDialog, setShowBiometricPasswordDialog] = useState(false);
  const [biometricPassword, setBiometricPassword] = useState("");
  const [showDiagnostics, setShowDiagnostics] = useState(false);

  const changePasswordMutation = useChangePassword();
  const setup2FAMutation = useSetup2FA();
  const verify2FAMutation = useVerify2FA();
  const disable2FAMutation = useDisable2FA();

  const passwordForm = useForm<z.infer<typeof passwordSchema>>({
    resolver: zodResolver(passwordSchema),
    defaultValues: {
      currentPassword: "",
      newPassword: "",
      confirmPassword: ""
    }
  });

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

  const handleBiometricToggle = async (enabled: boolean) => {
    if (enabled) {
      setBiometricPassword("");
      setShowBiometricPasswordDialog(true);
    } else {
      setBiometricToggling(true);
      try {
        await deleteBiometricCredentials();
        setBiometricOptedOut();
        setBiometricEnabled(false);
        toast({ title: `${biometryLabel} disabled`, description: "Biometric login has been turned off." });
      } catch {
        toast({ variant: "destructive", title: "Error", description: "Failed to update biometric settings." });
      } finally {
        setBiometricToggling(false);
      }
    }
  };

  const handleBiometricPasswordSubmit = async () => {
    if (!biometricPassword || !user?.email) return;
    setBiometricToggling(true);
    setShowBiometricPasswordDialog(false);
    try {
      const verifyRes = await fetch(`${getApiBaseUrl()}api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: user.email, password: biometricPassword }),
      });
      if (!verifyRes.ok) {
        toast({ variant: "destructive", title: "Incorrect password", description: "Please enter your current password to enable biometric login." });
        return;
      }
      const verifyData = await verifyRes.json();
      if (verifyData.data?.requiresTwoFactor && !verifyData.data?.token) {
        toast({ variant: "destructive", title: "2FA Required", description: "Please disable two-factor authentication first, or enable biometric login after a full sign-in." });
        return;
      }
      try {
        await storeBiometricCredentials(user.email, biometricPassword);
        clearBiometricOptedOut();
        setBiometricEnabled(true);
        toast({ title: `${biometryLabel} enabled`, description: "You can now sign in with biometrics." });
      } catch (err) {
        const message =
          err instanceof BiometricError
            ? err.message
            : (err as any)?.message || "Could not enable biometric login.";
        toast({ variant: "destructive", title: `${biometryLabel} not enabled`, description: message });
      }
    } catch {
      toast({ variant: "destructive", title: "Error", description: "Failed to update biometric settings." });
    } finally {
      setBiometricToggling(false);
      setBiometricPassword("");
    }
  };

  useEffect(() => {
    const token = localStorage.getItem("lns_auth_token");
    if (!token) return;
    fetch(`${getApiBaseUrl()}api/notifications/preferences`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((r) => {
        if (!r.ok) throw new Error("Failed to load preferences");
        return r.json();
      })
      .then((json) => { if (json.data) setPrefs(json.data); })
      .catch(() => {
        setPrefs({
          like: true, comment: true, reply: true, mention: true, message: true,
          course_enrolled: true, quiz_result: true, certificate: true, referral: true, system: true,
        });
      });
  }, []);

  const handlePrefToggle = async (key: string, value: boolean) => {
    const previous = { ...prefs };
    setPrefs({ ...prefs, [key]: value });
    setPrefsSaving(true);
    try {
      const token = localStorage.getItem("lns_auth_token");
      const res = await fetch(`${getApiBaseUrl()}api/notifications/preferences`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ [key]: value }),
      });
      if (!res.ok) {
        setPrefs(previous);
        toast({ variant: "destructive", title: "Error", description: "Failed to update preference." });
      }
    } catch {
      setPrefs(previous);
      toast({ variant: "destructive", title: "Error", description: "Failed to update preference." });
    } finally {
      setPrefsSaving(false);
    }
  };

  const onPasswordSubmit = (values: z.infer<typeof passwordSchema>) => {
    changePasswordMutation.mutate(
      { data: { currentPassword: values.currentPassword, newPassword: values.newPassword } },
      {
        onSuccess: async () => {
          await deleteBiometricCredentials();
          setBiometricEnabled(false);
          toast({ title: "Password updated", description: "Your password has been changed successfully." });
          passwordForm.reset();
        },
        onError: (err: any) => {
          toast({
            variant: "destructive",
            title: "Update failed",
            description: err.message || "Failed to change password.",
          });
        }
      }
    );
  };

  const handleToggle2FA = () => {
    if (user?.twoFactorEnabled) {
      disable2FAMutation.mutate(undefined, {
        onSuccess: () => {
          toast({ title: "2FA Disabled", description: "Two-factor authentication has been disabled." });
          window.location.reload(); 
        },
        onError: (err: any) => {
          toast({ variant: "destructive", title: "Failed to disable", description: err.message });
        }
      });
    } else {
      setup2FAMutation.mutate(undefined, {
        onSuccess: (res) => {
          setQrCode(res.data.qrCode || null);
          setSecret(res.data.secret);
          setShow2FASetup(true);
        },
        onError: (err: any) => {
          toast({ variant: "destructive", title: "Setup failed", description: err.message });
        }
      });
    }
  };

  const handleVerify2FA = () => {
    if (verifyCode.length !== 6) return;
    
    verify2FAMutation.mutate(
      { data: { code: verifyCode } },
      {
        onSuccess: () => {
          toast({ title: "2FA Enabled", description: "Two-factor authentication is now active." });
          setShow2FASetup(false);
          setVerifyCode("");
          window.location.reload();
        },
        onError: (err: any) => {
          toast({ variant: "destructive", title: "Verification failed", description: err.message || "Invalid code." });
        }
      }
    );
  };

  return (
    <div className="max-w-2xl mx-auto">
      <header className="mb-8">
        <h1 className="text-3xl font-serif font-bold text-foreground">Settings</h1>
        <p className="text-muted-foreground mt-1">Manage your account security and preferences.</p>
      </header>

      <div className="space-y-6">
        <section className="bg-card rounded-xl border border-border p-6 md:p-8">
          <div className="flex items-center gap-3 mb-6 pb-4 border-b border-border">
            <div className="p-2 bg-primary/10 rounded-lg text-primary">
              <Sun className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-lg font-medium text-foreground">Appearance</h2>
              <p className="text-sm text-muted-foreground">Choose how the app looks.</p>
            </div>
          </div>
          <div className="flex gap-2">
            {THEME_OPTIONS.map(({ value, label, icon: Icon }) => (
              <button
                key={value}
                onClick={() => setTheme(value)}
                className={[
                  "flex-1 flex flex-col items-center gap-2 py-3 px-2 rounded-xl border-2 transition-colors text-sm font-medium",
                  theme === value
                    ? "border-primary bg-primary/10 text-primary"
                    : "border-border bg-background text-muted-foreground hover:text-foreground hover:border-foreground/30",
                ].join(" ")}
              >
                <Icon className="w-5 h-5" />
                {label}
              </button>
            ))}
          </div>
        </section>

        <section className="bg-card rounded-xl border border-border p-6 md:p-8">
          <div className="flex items-center gap-3 mb-6 pb-4 border-b border-border">
            <div className="p-2 bg-primary/10 rounded-lg text-primary">
              <Key className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-lg font-medium text-foreground">Change Password</h2>
              <p className="text-sm text-muted-foreground">Update your account password securely.</p>
            </div>
          </div>

          <Form {...passwordForm}>
            <form onSubmit={passwordForm.handleSubmit(onPasswordSubmit)} className="space-y-4 max-w-sm">
              <FormField
                control={passwordForm.control}
                name="currentPassword"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Current Password</FormLabel>
                    <FormControl>
                      <Input type="password" autoComplete="current-password" {...field} className="bg-background" />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={passwordForm.control}
                name="newPassword"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>New Password</FormLabel>
                    <FormControl>
                      <Input type="password" autoComplete="new-password" {...field} className="bg-background" />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={passwordForm.control}
                name="confirmPassword"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Confirm New Password</FormLabel>
                    <FormControl>
                      <Input type="password" autoComplete="new-password" {...field} className="bg-background" />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <div className="pt-2">
                <Button 
                  type="submit" 
                  disabled={changePasswordMutation.isPending || !passwordForm.formState.isDirty}
                >
                  {changePasswordMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : null}
                  Update Password
                </Button>
              </div>
            </form>
          </Form>
        </section>

        <section className="bg-card rounded-xl border border-border p-6 md:p-8">
          <div className="flex items-center justify-between mb-6 pb-4 border-b border-border">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-primary/10 rounded-lg text-primary">
                <Shield className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-lg font-medium text-foreground">Two-Factor Authentication</h2>
                <p className="text-sm text-muted-foreground">Add an extra layer of security to your account.</p>
              </div>
            </div>
            <Switch 
              checked={user?.twoFactorEnabled} 
              onCheckedChange={handleToggle2FA}
              disabled={setup2FAMutation.isPending || disable2FAMutation.isPending}
            />
          </div>

          {show2FASetup && (
            <div className="bg-muted rounded-lg p-6 animate-in fade-in slide-in-from-top-2">
              <h3 className="font-medium mb-4 flex items-center gap-2">
                <Smartphone className="w-4 h-4" /> Setup Authenticator App
              </h3>
              
              <div className="flex flex-col sm:flex-row gap-8 items-start">
                <div className="bg-white p-4 rounded-xl shadow-sm border border-border">
                  {qrCode ? (
                    <img src={qrCode} alt="2FA QR Code" className="w-40 h-40" />
                  ) : (
                    <div className="w-40 h-40 bg-gray-100 flex items-center justify-center text-xs text-center p-4">
                      No QR Code generated. Use secret: <br/>{secret}
                    </div>
                  )}
                </div>
                
                <div className="flex-1 space-y-4">
                  <div className="space-y-2 text-sm">
                    <p>1. Scan this QR code with your authenticator app (e.g. Google Authenticator, Authy).</p>
                    <p>2. If you can't scan the QR code, manually enter this setup key:</p>
                    <code className="bg-background px-2 py-1 rounded border border-border block text-center font-mono">
                      {secret}
                    </code>
                  </div>

                  <div className="pt-4 border-t border-border">
                    <label className="text-sm font-medium mb-2 block">3. Enter the 6-digit verification code:</label>
                    <div className="flex items-center gap-4">
                      <InputOTP maxLength={6} value={verifyCode} onChange={setVerifyCode}>
                        <InputOTPGroup>
                          <InputOTPSlot index={0} className="bg-background" />
                          <InputOTPSlot index={1} className="bg-background" />
                          <InputOTPSlot index={2} className="bg-background" />
                          <InputOTPSlot index={3} className="bg-background" />
                          <InputOTPSlot index={4} className="bg-background" />
                          <InputOTPSlot index={5} className="bg-background" />
                        </InputOTPGroup>
                      </InputOTP>
                      <Button 
                        onClick={handleVerify2FA} 
                        disabled={verifyCode.length !== 6 || verify2FAMutation.isPending}
                      >
                        {verify2FAMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : "Verify & Enable"}
                      </Button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {user?.twoFactorEnabled && !show2FASetup && (
            <div className="bg-green-500/10 text-green-600 border border-green-500/20 rounded-lg p-4 flex items-center gap-3">
              <Shield className="w-5 h-5" />
              <div>
                <p className="font-medium text-sm">2FA is actively protecting your account</p>
                <p className="text-xs opacity-80">You'll be asked for a code whenever you sign in.</p>
              </div>
            </div>
          )}
        </section>

        {isNativePlatform && biometricAvailable && (
          <section className="bg-card rounded-xl border border-border p-6 md:p-8">
            <div className="flex items-center justify-between mb-6 pb-4 border-b border-border">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-primary/10 rounded-lg text-primary">
                  <Fingerprint className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-lg font-medium text-foreground">{biometryLabel} Login</h2>
                  <p className="text-sm text-muted-foreground">Sign in quickly using {biometryLabel}.</p>
                </div>
              </div>
              <Switch
                checked={biometricEnabled}
                onCheckedChange={handleBiometricToggle}
                disabled={biometricToggling}
              />
            </div>

            {biometricEnabled && (
              <div className="bg-green-500/10 text-green-600 border border-green-500/20 rounded-lg p-4 flex items-center gap-3">
                <Fingerprint className="w-5 h-5" />
                <div>
                  <p className="font-medium text-sm">{biometryLabel} is enabled</p>
                  <p className="text-xs opacity-80">You can sign in using {biometryLabel} on your next login.</p>
                </div>
              </div>
            )}
          </section>
        )}

        <section className="bg-card rounded-xl border border-border p-6 md:p-8">
          <div className="flex items-center gap-3 mb-6 pb-4 border-b border-border">
            <div className="p-2 bg-primary/10 rounded-lg text-primary">
              <Bell className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-lg font-medium text-foreground">Notification Preferences</h2>
              <p className="text-sm text-muted-foreground">Choose which notifications you want to receive.</p>
            </div>
          </div>

          {prefs === null ? (
            <div className="flex justify-center py-8">
              <Loader2 className="w-6 h-6 animate-spin text-primary" />
            </div>
          ) : (
            <div className="space-y-1">
              {Object.entries(NOTIFICATION_LABELS).map(([key, { label, description }]) => (
                <div
                  key={key}
                  className="flex items-center justify-between py-3 px-2 rounded-lg hover:bg-muted/50 transition-colors"
                >
                  <div>
                    <p className="text-sm font-medium text-foreground">{label}</p>
                    <p className="text-xs text-muted-foreground">{description}</p>
                  </div>
                  <Switch
                    checked={prefs[key] !== false}
                    onCheckedChange={(checked) => handlePrefToggle(key, checked)}
                    disabled={prefsSaving}
                  />
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="bg-card rounded-xl border border-border p-6 md:p-8">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-primary/10 rounded-lg text-primary">
                <Wrench className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-lg font-medium text-foreground">App Diagnostics</h2>
                <p className="text-sm text-muted-foreground">
                  Show a snapshot of how the app sees its environment, then copy it for support.
                </p>
              </div>
            </div>
            <Button variant="outline" onClick={() => setShowDiagnostics(true)}>
              Open
            </Button>
          </div>
        </section>

        <SafetyAccountSection />
      </div>

      <AppDiagnosticsModal open={showDiagnostics} onOpenChange={setShowDiagnostics} />

      <AlertDialog open={showBiometricPasswordDialog} onOpenChange={(open) => {
        if (!open) {
          setShowBiometricPasswordDialog(false);
          setBiometricPassword("");
        }
      }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <div className="flex justify-center mb-2">
              <div className="p-3 bg-primary/10 rounded-full">
                <Fingerprint className="w-8 h-8 text-primary" />
              </div>
            </div>
            <AlertDialogTitle className="text-center">Enable {biometryLabel}</AlertDialogTitle>
            <AlertDialogDescription className="text-center">
              Enter your password to securely store your credentials for {biometryLabel} login.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="py-2">
            <PasswordInput
              autoComplete="current-password"
              placeholder="Enter your password"
              value={biometricPassword}
              onChange={(e) => setBiometricPassword(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && biometricPassword) {
                  handleBiometricPasswordSubmit();
                }
              }}
              className="bg-background"
              autoFocus
            />
          </div>
          <AlertDialogFooter className="flex-col sm:flex-row gap-2">
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleBiometricPasswordSubmit}
              disabled={!biometricPassword}
            >
              Enable {biometryLabel}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
