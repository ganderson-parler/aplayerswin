import { Link, useLocation } from "wouter";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { useRegister } from "@workspace/api-client-react";
import { useAuth } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/hooks/use-toast";
import { Shield, ArrowRight, Loader2 } from "lucide-react";
import { useKeyboardSafeFocus } from "@/hooks/use-keyboard-safe-focus";
import { legalApi } from "@/lib/safety-api";

const registerSchema = z.object({
  firstName: z.string().min(2, "First name is required"),
  lastName: z.string().min(2, "Last name is required"),
  username: z.string().min(3, "Username must be at least 3 characters").regex(/^[a-zA-Z0-9_]+$/, "Only letters, numbers, and underscores"),
  email: z.string().email("Please enter a valid email address"),
  password: z.string().min(8, "Password must be at least 8 characters"),
  agreeToTerms: z.boolean().refine((v) => v === true, { message: "You must agree to continue." }),
});

type RegisterFormValues = z.infer<typeof registerSchema>;

export default function RegisterPage() {
  const [, setLocation] = useLocation();
  const { login: setAuthToken } = useAuth();
  const { toast } = useToast();
  const handleInputFocus = useKeyboardSafeFocus();

  const registerMutation = useRegister();

  const form = useForm<RegisterFormValues>({
    resolver: zodResolver(registerSchema),
    defaultValues: {
      firstName: "",
      lastName: "",
      username: "",
      email: "",
      password: "",
      agreeToTerms: false,
    },
  });

  const onSubmit = async (values: RegisterFormValues) => {
    const { agreeToTerms, ...rest } = values;
    // Resolve the current version of every legal document the user is
    // accepting so the server can record all three acceptance rows
    // transactionally with account creation. We use the
    // bundled-fallback variant so a transient API failure on the public
    // GET /api/legal/:kind endpoint does not block signup — the client
    // submits the bundled version and the server validates it (the
    // bundled version is also seeded server-side at boot, so the two
    // are guaranteed to line up on a fresh DB).
    const [coc, terms, privacy] = await Promise.all([
      legalApi.getWithFallback("coc"),
      legalApi.getWithFallback("terms"),
      legalApi.getWithFallback("privacy"),
    ]);
    const payload = {
      ...rest,
      acceptedTerms: agreeToTerms,
      acceptedCodeOfConductVersion: coc.version,
      acceptedTermsVersion: terms.version,
      acceptedPrivacyVersion: privacy.version,
    };
    registerMutation.mutate(
      { data: payload },
      {
        onSuccess: (res) => {
          if (res.data.token) {
            setAuthToken(res.data.token);
            // Acceptance was already recorded server-side in the same
            // transaction as user creation, so the gate will not prompt.
            toast({ title: "Welcome to the Brotherhood", description: "Your account has been created successfully." });
            setLocation(res.data.user.role === "admin" ? "/admin" : "/app/profile");
          }
        },
        onError: (err: unknown) => {
          const description = err instanceof Error ? err.message : "An error occurred. Please try again.";
          toast({
            variant: "destructive",
            title: "Registration failed",
            description,
          });
        },
      }
    );
  };

  return (
    <div className="min-h-screen bg-background flex">
      {/* Left side: Visual */}
      <div className="hidden lg:block relative w-0 flex-1 bg-muted overflow-hidden">
        <div className="absolute inset-0" style={{ background: "linear-gradient(to top right, var(--brand-gradient-end), hsl(var(--background)), var(--brand-gradient-start))" }} />
        <div className="absolute inset-0 flex items-center justify-center p-12">
          <div className="max-w-lg">
            <div className="w-16 h-16 bg-white shadow-xl rounded-2xl flex items-center justify-center text-primary mb-8 transform -rotate-6">
              <Shield className="w-8 h-8" />
            </div>
            <h1 className="text-4xl lg:text-5xl font-serif font-bold text-foreground leading-tight mb-6">
              Step into the arena.
            </h1>
            <p className="text-lg text-muted-foreground">
              By joining, you'll gain access to exclusive content, private events, and a network of driven individuals who refuse to be sheep.
            </p>
          </div>
        </div>
      </div>

      {/* Right side: Form */}
      <div className="flex-1 flex flex-col justify-center px-4 sm:px-6 lg:flex-none lg:w-[560px] xl:w-[640px]">
        <div className="mx-auto w-full max-w-md" onFocusCapture={handleInputFocus}>
          <div className="mb-10 lg:hidden flex justify-center">
            <div className="w-12 h-12 bg-primary rounded-xl flex items-center justify-center text-primary-foreground shadow-sm">
              <Shield className="w-7 h-7" />
            </div>
          </div>

          <div className="mb-8 text-center lg:text-left">
            <h2 className="text-3xl font-serif font-bold text-foreground mb-2">Apply for Membership</h2>
            <p className="text-muted-foreground text-sm">Tell us a bit about yourself to get started.</p>
          </div>

          <Form {...form}>
            <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-5">
              <div className="grid grid-cols-2 gap-4">
                <FormField
                  control={form.control}
                  name="firstName"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>First Name</FormLabel>
                      <FormControl>
                        <Input placeholder="Jane" {...field} className="bg-card" />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="lastName"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Last Name</FormLabel>
                      <FormControl>
                        <Input placeholder="Doe" {...field} className="bg-card" />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>

              <FormField
                control={form.control}
                name="username"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Username</FormLabel>
                    <FormControl>
                      <Input placeholder="janedoe" {...field} className="bg-card" />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="email"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Email</FormLabel>
                    <FormControl>
                      <Input placeholder="you@example.com" type="email" autoComplete="username" {...field} className="bg-card" />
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
                    <FormLabel>Password</FormLabel>
                    <FormControl>
                      <PasswordInput placeholder="Min. 8 characters" autoComplete="new-password" {...field} className="bg-card" />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="agreeToTerms"
                render={({ field }) => (
                  <FormItem className="flex flex-row items-start gap-3 space-y-0 rounded-md border p-3 bg-card">
                    <FormControl>
                      <Checkbox
                        checked={field.value === true}
                        onCheckedChange={(c) => field.onChange(c === true)}
                        data-testid="checkbox-agree-terms"
                      />
                    </FormControl>
                    <div className="space-y-1 leading-none">
                      <FormLabel className="text-sm font-normal cursor-pointer">
                        I am 18 or older and I agree to the{" "}
                        <Link href="/legal/terms" className="text-primary underline">Terms of Use</Link>,{" "}
                        <Link href="/legal/privacy" className="text-primary underline">Privacy Policy</Link>, and{" "}
                        <Link href="/legal/code-of-conduct" className="text-primary underline">Community Code of Conduct</Link>.
                        I understand the brotherhood has zero tolerance for objectionable content or abusive behavior.
                      </FormLabel>
                      <FormMessage />
                    </div>
                  </FormItem>
                )}
              />

              <Button 
                type="submit" 
                className="w-full py-6 mt-4 text-base font-medium shadow-sm hover-elevate" 
                disabled={registerMutation.isPending}
                data-testid="button-submit-application"
              >
                {registerMutation.isPending ? <Loader2 className="w-5 h-5 animate-spin" /> : "Submit Application"}
              </Button>
            </form>
          </Form>

          <div className="mt-8 pt-6 border-t border-border flex flex-col items-center gap-2">
            <p className="text-sm text-muted-foreground">Already a member?</p>
            <Link href="/auth" className="inline-flex items-center gap-2 text-sm font-medium text-primary hover:text-primary/80 transition-colors">
              Sign in <ArrowRight className="w-4 h-4" />
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
