import { useState } from "react";
import { Link } from "wouter";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { useForgotPassword, useGetAuthEmailStatus, getGetAuthEmailStatusQueryKey } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { useToast } from "@/hooks/use-toast";
import { AlertTriangle, ArrowLeft, Loader2, Mail } from "lucide-react";
import { AuthHeader } from "@/components/auth/AuthHeader";
import { useKeyboardSafeFocus } from "@/hooks/use-keyboard-safe-focus";

const forgotSchema = z.object({
  email: z.string().email("Please enter a valid email address"),
});

export default function ForgotPasswordPage() {
  const { toast } = useToast();
  const handleInputFocus = useKeyboardSafeFocus();
  const [submitted, setSubmitted] = useState(false);
  const forgotMutation = useForgotPassword();
  const emailStatusQuery = useGetAuthEmailStatus({
    query: { queryKey: getGetAuthEmailStatusQueryKey(), staleTime: 60_000, refetchOnWindowFocus: false, retry: false },
  });
  const emailDeliveryDown =
    emailStatusQuery.data?.data && emailStatusQuery.data.data.healthy === false;

  const form = useForm<z.infer<typeof forgotSchema>>({
    resolver: zodResolver(forgotSchema),
    defaultValues: { email: "" },
  });

  const onSubmit = (values: z.infer<typeof forgotSchema>) => {
    forgotMutation.mutate(
      { data: values },
      {
        onSuccess: () => {
          setSubmitted(true);
        },
        onError: (error: any) => {
          const status = error?.response?.status || error?.status;
          if (status === 429) {
            toast({
              variant: "destructive",
              title: "Please slow down",
              description:
                error?.data?.error ||
                "Too many password reset attempts. Please wait a few minutes before trying again.",
            });
            return;
          }
          toast({
            variant: "destructive",
            title: "Something went wrong",
            description: error?.data?.error || error.message || "Please try again later.",
          });
        },
      }
    );
  };

  return (
    <div className="min-h-screen bg-background flex">
      <div className="flex-1 flex flex-col justify-center px-4 sm:px-6 lg:flex-none lg:w-[480px] xl:w-[560px]">
        <div className="mx-auto w-full max-w-sm lg:w-96" onFocusCapture={handleInputFocus}>
          {!submitted ? (
            <AuthHeader>
              <h2 className="text-3xl font-serif font-bold text-foreground mb-2">
                Forgot your password?
              </h2>
              <p className="text-muted-foreground text-sm">
                Enter your email address and we'll send you a link to reset your password.
              </p>
            </AuthHeader>
          ) : (
            <AuthHeader
              icon={
                <div className="w-12 h-12 rounded-full bg-primary/10 flex items-center justify-center">
                  <Mail className="w-6 h-6 text-primary" />
                </div>
              }
            >
              <h2 className="text-3xl font-serif font-bold text-foreground mb-2">
                Check your email
              </h2>
              <p className="text-muted-foreground text-sm">
                If an account exists for <strong>{form.getValues("email")}</strong>, we've sent a password reset link. Please check your inbox and spam folder.
              </p>
            </AuthHeader>
          )}

          {emailDeliveryDown && !submitted && (
            <div
              role="status"
              className="mb-6 flex items-start gap-3 rounded-md border border-amber-500/40 bg-amber-500/10 p-4 text-sm text-amber-200"
              data-testid="alert-email-delivery-down"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <p>
                Our email service is currently having trouble delivering reset
                links. You can still submit the form, but if you don't receive
                an email shortly, please contact support for help.
              </p>
            </div>
          )}

          {emailDeliveryDown && submitted && (
            <div
              role="status"
              className="mb-6 flex items-start gap-3 rounded-md border border-amber-500/40 bg-amber-500/10 p-4 text-sm text-amber-200"
              data-testid="alert-email-delivery-down-submitted"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <p>
                Heads up: our email service is currently degraded. If you don't
                receive a reset link within a few minutes, please contact
                support.
              </p>
            </div>
          )}

          {!submitted ? (
            <Form {...form}>
              <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6">
                <FormField
                  control={form.control}
                  name="email"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Email</FormLabel>
                      <FormControl>
                        <Input placeholder="you@example.com" autoComplete="username" {...field} className="bg-card" autoFocus />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <Button
                  type="submit"
                  className="w-full py-6 text-base font-medium shadow-sm hover-elevate"
                  disabled={forgotMutation.isPending}
                >
                  {forgotMutation.isPending ? <Loader2 className="w-5 h-5 animate-spin" /> : "Send reset link"}
                </Button>
              </form>
            </Form>
          ) : (
            <div className="space-y-4">
              <Button
                variant="outline"
                className="w-full py-6"
                onClick={() => {
                  setSubmitted(false);
                  form.reset();
                }}
              >
                Try a different email
              </Button>
            </div>
          )}

          <div className="mt-8">
            <Link href="/auth" className="inline-flex items-center gap-2 text-sm font-medium text-muted-foreground hover:text-foreground transition-colors">
              <ArrowLeft className="w-4 h-4" /> Back to sign in
            </Link>
          </div>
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
