import { useState } from "react";
import { useLocation } from "wouter";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { useChangePassword } from "@workspace/api-client-react";
import { useAuth } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";
import { PasswordInput } from "@/components/ui/password-input";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { useToast } from "@/hooks/use-toast";
import { Loader2, KeyRound } from "lucide-react";
import { useKeyboardSafeFocus } from "@/hooks/use-keyboard-safe-focus";

const schema = z.object({
  currentPassword: z.string().min(1, "Enter the temporary password"),
  newPassword: z.string().min(8, "New password must be at least 8 characters"),
  confirmPassword: z.string().min(8, "Confirm your new password"),
}).refine((d) => d.newPassword === d.confirmPassword, {
  message: "Passwords do not match",
  path: ["confirmPassword"],
}).refine((d) => d.newPassword !== d.currentPassword, {
  message: "New password must be different from the temporary password",
  path: ["newPassword"],
});

export default function ForceChangePasswordPage() {
  const { user, logout } = useAuth();
  const { toast } = useToast();
  const [, setLocation] = useLocation();
  const [submitting, setSubmitting] = useState(false);
  const handleInputFocus = useKeyboardSafeFocus();
  const changePasswordMutation = useChangePassword();

  const form = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: { currentPassword: "", newPassword: "", confirmPassword: "" },
  });

  const onSubmit = async (values: z.infer<typeof schema>) => {
    setSubmitting(true);
    try {
      const result = await changePasswordMutation.mutateAsync({
        data: { currentPassword: values.currentPassword, newPassword: values.newPassword },
      });
      // Defensive: if the change-password endpoint ever starts returning
      // a refreshed JWT, swap it in. The current API schema only returns
      // `{ message }`, so this is a forward-compat hook, not live code.
      const freshToken = (result?.data as { token?: string } | undefined)?.token;
      if (freshToken) {
        localStorage.setItem("lns_auth_token", freshToken);
      }
      toast({ description: "Password updated. Welcome in." });
      window.location.href = user?.role === "admin" ? "/admin" : "/app";
    } catch (err: unknown) {
      const message =
        (err as { response?: { data?: { error?: string } } })?.response?.data?.error ||
        "Could not update password.";
      toast({ variant: "destructive", title: "Error", description: message });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-background flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-card border border-border rounded-2xl shadow-sm p-8 space-y-6" onFocusCapture={handleInputFocus}>
        <div className="flex flex-col items-center gap-3 text-center">
          <div className="w-12 h-12 rounded-full bg-primary/10 text-primary flex items-center justify-center">
            <KeyRound className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-2xl font-serif font-bold text-foreground">Set your password</h1>
            <p className="text-sm text-muted-foreground mt-1">
              Your account was created by an admin. Please choose a new password to continue.
            </p>
          </div>
        </div>

        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
            <FormField
              control={form.control}
              name="currentPassword"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Temporary password</FormLabel>
                  <FormControl>
                    <PasswordInput autoComplete="current-password" data-testid="input-temp-password" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="newPassword"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>New password</FormLabel>
                  <FormControl>
                    <PasswordInput autoComplete="new-password" data-testid="input-new-password" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="confirmPassword"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Confirm new password</FormLabel>
                  <FormControl>
                    <PasswordInput autoComplete="new-password" data-testid="input-confirm-password" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <Button type="submit" className="w-full" disabled={submitting} data-testid="button-submit-password">
              {submitting ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : null}
              Update password
            </Button>
          </form>
        </Form>

        <div className="text-center">
          <button
            type="button"
            onClick={() => { logout(); setLocation("/auth"); }}
            className="text-xs text-muted-foreground hover:text-foreground transition-colors"
            data-testid="button-signout"
          >
            Sign out
          </button>
        </div>
      </div>
    </div>
  );
}
