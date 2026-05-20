import { useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { useResetPassword } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { PasswordInput } from "@/components/ui/password-input";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { useToast } from "@/hooks/use-toast";
import { ArrowRight, CheckCircle, Loader2, XCircle } from "lucide-react";
import { AuthHeader } from "@/components/auth/AuthHeader";
import { useKeyboardSafeFocus } from "@/hooks/use-keyboard-safe-focus";
import { deleteBiometricCredentials } from "@/lib/biometric";

const resetSchema = z.object({
  newPassword: z.string().min(8, "Password must be at least 8 characters"),
  confirmPassword: z.string().min(1, "Please confirm your password"),
}).refine((data) => data.newPassword === data.confirmPassword, {
  message: "Passwords do not match",
  path: ["confirmPassword"],
});

export default function ResetPasswordPage() {
  const [, setLocation] = useLocation();
  const search = useSearch();
  const { toast } = useToast();
  const handleInputFocus = useKeyboardSafeFocus();
  const [status, setStatus] = useState<"form" | "success" | "error">("form");
  const [errorMessage, setErrorMessage] = useState("");

  const params = new URLSearchParams(search);
  const token = params.get("token");

  const resetMutation = useResetPassword();

  const form = useForm<z.infer<typeof resetSchema>>({
    resolver: zodResolver(resetSchema),
    defaultValues: { newPassword: "", confirmPassword: "" },
  });

  const onSubmit = (values: z.infer<typeof resetSchema>) => {
    if (!token) {
      setErrorMessage("No reset token provided. Please request a new password reset link.");
      setStatus("error");
      return;
    }

    resetMutation.mutate(
      { data: { token, newPassword: values.newPassword } },
      {
        onSuccess: async () => {
          await deleteBiometricCredentials();
          setStatus("success");
        },
        onError: (error: any) => {
          const msg = error.message || "Something went wrong. Please try again.";
          if (msg.toLowerCase().includes("expired") || msg.toLowerCase().includes("invalid")) {
            setErrorMessage(msg);
            setStatus("error");
          } else {
            toast({
              variant: "destructive",
              title: "Reset failed",
              description: msg,
            });
          }
        },
      }
    );
  };

  if (!token && status === "form") {
    return (
      <div className="min-h-screen bg-background flex">
        <div className="flex-1 flex flex-col justify-center px-4 sm:px-6 lg:flex-none lg:w-[480px] xl:w-[560px]">
          <div className="mx-auto w-full max-w-sm lg:w-96">
            <AuthHeader
              icon={
                <div className="w-12 h-12 rounded-full bg-destructive/10 flex items-center justify-center">
                  <XCircle className="w-6 h-6 text-destructive" />
                </div>
              }
            >
              <h2 className="text-3xl font-serif font-bold text-foreground mb-2">Invalid link</h2>
              <p className="text-muted-foreground text-sm">
                This password reset link is invalid. Please request a new one.
              </p>
            </AuthHeader>
            <div className="space-y-3">
              <Link href="/auth/forgot">
                <Button className="w-full py-6 text-base font-medium shadow-sm hover-elevate">
                  Request new reset link
                </Button>
              </Link>
              <Link href="/auth" className="block">
                <Button variant="outline" className="w-full py-6">
                  Back to sign in
                </Button>
              </Link>
            </div>
          </div>
        </div>
        <div className="hidden lg:block relative w-0 flex-1 bg-muted overflow-hidden">
          <div className="absolute inset-0" style={{ background: "linear-gradient(to bottom right, var(--brand-gradient-start), hsl(var(--background)), var(--brand-gradient-end))" }} />
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background flex">
      <div className="flex-1 flex flex-col justify-center px-4 sm:px-6 lg:flex-none lg:w-[480px] xl:w-[560px]">
        <div className="mx-auto w-full max-w-sm lg:w-96" onFocusCapture={handleInputFocus}>
          {status === "form" && (
            <AuthHeader>
              <h2 className="text-3xl font-serif font-bold text-foreground mb-2">
                Set a new password
              </h2>
              <p className="text-muted-foreground text-sm">
                Choose a strong password with at least 8 characters.
              </p>
            </AuthHeader>
          )}
          {status === "success" && (
            <AuthHeader
              icon={
                <div className="w-12 h-12 rounded-full bg-green-500/10 flex items-center justify-center">
                  <CheckCircle className="w-6 h-6 text-green-500" />
                </div>
              }
            >
              <h2 className="text-3xl font-serif font-bold text-foreground mb-2">
                Password reset!
              </h2>
              <p className="text-muted-foreground text-sm">
                Your password has been successfully reset. You can now sign in with your new password.
              </p>
            </AuthHeader>
          )}
          {status === "error" && (
            <AuthHeader
              icon={
                <div className="w-12 h-12 rounded-full bg-destructive/10 flex items-center justify-center">
                  <XCircle className="w-6 h-6 text-destructive" />
                </div>
              }
            >
              <h2 className="text-3xl font-serif font-bold text-foreground mb-2">
                Link expired
              </h2>
              <p className="text-muted-foreground text-sm">
                {errorMessage}
              </p>
            </AuthHeader>
          )}

          {status === "form" && (
            <Form {...form}>
              <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6">
                <FormField
                  control={form.control}
                  name="newPassword"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>New Password</FormLabel>
                      <FormControl>
                        <PasswordInput placeholder="••••••••" autoComplete="new-password" {...field} className="bg-card" autoFocus />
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
                      <FormLabel>Confirm Password</FormLabel>
                      <FormControl>
                        <PasswordInput placeholder="••••••••" autoComplete="new-password" {...field} className="bg-card" />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <Button
                  type="submit"
                  className="w-full py-6 text-base font-medium shadow-sm hover-elevate"
                  disabled={resetMutation.isPending}
                >
                  {resetMutation.isPending ? <Loader2 className="w-5 h-5 animate-spin" /> : "Reset password"}
                </Button>
              </form>
            </Form>
          )}

          {status === "success" && (
            <Button
              className="w-full py-6 text-base font-medium shadow-sm hover-elevate"
              onClick={() => setLocation("/auth")}
            >
              Sign in <ArrowRight className="w-4 h-4 ml-2" />
            </Button>
          )}

          {status === "error" && (
            <div className="space-y-3">
              <Link href="/auth/forgot">
                <Button className="w-full py-6 text-base font-medium shadow-sm hover-elevate">
                  Request new reset link
                </Button>
              </Link>
              <Link href="/auth" className="block">
                <Button variant="outline" className="w-full py-6">
                  Back to sign in
                </Button>
              </Link>
            </div>
          )}

          {status === "form" && (
            <div className="mt-8">
              <Link href="/auth" className="inline-flex items-center gap-2 text-sm font-medium text-muted-foreground hover:text-foreground transition-colors">
                <ArrowRight className="w-4 h-4 rotate-180" /> Back to sign in
              </Link>
            </div>
          )}
        </div>
      </div>

      <div className="hidden lg:block relative w-0 flex-1 bg-muted overflow-hidden">
        <div className="absolute inset-0" style={{ background: "linear-gradient(to bottom right, var(--brand-gradient-start), hsl(var(--background)), var(--brand-gradient-end))" }} />
        <div className="absolute inset-0 flex items-center justify-center p-12">
          <div className="max-w-lg">
            <h1 className="text-4xl lg:text-5xl font-serif font-bold text-foreground leading-tight mb-6">
              Lions lead. Sheep follow. Choose your side.
            </h1>
            <p className="text-lg text-muted-foreground">
              Join the Brotherhood — a private community for those who refuse to settle, built on accountability, growth, and real connections.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
