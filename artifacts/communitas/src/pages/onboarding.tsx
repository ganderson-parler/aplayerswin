import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import {
  useUpdateProfile,
  useCompleteOnboarding,
  getGetMeQueryKey,
  type UpdateProfileInput,
  type GetMe200,
} from "@workspace/api-client-react";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Loader2, ArrowRight, ArrowLeft, MapPin, Check } from "lucide-react";
import { AvatarUploader } from "@/components/upload/AvatarUploader";
import {
  LocationAutocomplete,
  type LocationSelection,
} from "@/components/LocationAutocomplete";
import { usePlatformSettings, resolveLogoSrc } from "@/hooks/use-platform-settings";

type StepIndex = 0 | 1 | 2;

const STEP_TITLES = [
  "Add your photo",
  "Where are you based?",
  "Tell us about you",
] as const;

const STEP_HINTS = [
  "A clear face photo helps the brotherhood recognise you.",
  "City-level only. You choose whether other members can see you on the map.",
  "A few sentences other members will see on your profile.",
] as const;

export default function OnboardingPage() {
  const { user } = useAuth();
  const [, setLocation] = useLocation();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { brand } = usePlatformSettings();
  const logoSrc = resolveLogoSrc(brand.logoUrl);
  const appName = brand.appName;

  const updateProfile = useUpdateProfile();
  const completeOnboarding = useCompleteOnboarding();

  const [step, setStep] = useState<StepIndex>(0);
  const [avatarUrl, setAvatarUrl] = useState<string>("");
  const [locationText, setLocationText] = useState<string>("");
  const [showOnMap, setShowOnMap] = useState<boolean>(true);
  const [showOnMapInitial, setShowOnMapInitial] = useState<boolean | null>(null);
  const [bio, setBio] = useState<string>("");
  const coordsRef = useRef<{ latitude: number; longitude: number } | null>(null);

  // Hydrate from any data the user already has so the wizard never blows
  // away progress made on a previous session. Depend on each profile
  // field individually so the wizard rehydrates if the profile object
  // is mutated in place by /auth/me refetches.
  useEffect(() => {
    if (!user?.profile) return;
    if (user.profile.avatarUrl) setAvatarUrl(user.profile.avatarUrl);
    if (user.profile.location) setLocationText(user.profile.location);
    if (user.profile.bio) setBio(user.profile.bio);
    if (typeof user.profile.showOnMap === "boolean") {
      setShowOnMap(user.profile.showOnMap);
      setShowOnMapInitial(user.profile.showOnMap);
    } else {
      setShowOnMapInitial(null);
    }
  }, [
    user?.id,
    user?.profile?.avatarUrl,
    user?.profile?.location,
    user?.profile?.bio,
    user?.profile?.showOnMap,
  ]);

  const destination = user?.role === "admin" ? "/admin" : "/app";

  // Completion guard: a user who has already finished (or skipped) the
  // wizard must never see it again, even by typing /onboarding directly,
  // hitting browser-back, or following a stale deep link. We bounce them
  // straight to their app destination as soon as we know `auth/me` says
  // onboarding is complete. The check waits for `user` to load so we
  // don't redirect anonymous visitors before the auth gate runs.
  useEffect(() => {
    if (!user) return;
    if (user.profile?.onboardingCompletedAt) {
      setLocation(destination);
    }
  }, [user?.id, user?.profile?.onboardingCompletedAt, destination, setLocation]);

  const initials = useMemo(() => {
    if (!user) return "?";
    if (user.firstName) {
      return `${user.firstName[0] ?? ""}${user.lastName?.[0] ?? ""}`.toUpperCase();
    }
    return user.email[0]!.toUpperCase();
  }, [user]);

  const invalidateMe = () => {
    queryClient.invalidateQueries({ queryKey: getGetMeQueryKey() });
  };

  // Used after the wizard finishes so the gate sees fresh data BEFORE we
  // navigate. Without awaiting the refetch the gate would still see
  // onboardingCompletedAt as null and bounce the user back here.
  const refetchMe = () =>
    queryClient.refetchQueries({ queryKey: getGetMeQueryKey() });

  const finish = async () => {
    let response;
    try {
      response = await completeOnboarding.mutateAsync();
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Could not finish setup. Please try again.";
      toast({ variant: "destructive", title: "Could not finish setup", description: message });
      return;
    }
    // Optimistically patch the /auth/me cache with the fresh timestamp
    // returned by the completion endpoint. This guarantees the gate sees
    // a non-null `onboardingCompletedAt` immediately on navigation even
    // if the subsequent network refetch fails — the user is never
    // trapped on the wizard once the server has marked them complete.
    const stamped = response?.data?.onboardingCompletedAt;
    if (stamped) {
      queryClient.setQueryData<GetMe200>(getGetMeQueryKey(), (prev) => {
        if (!prev?.data) return prev;
        // If the cached user has no profile yet (legacy/empty case),
        // synthesize a minimal one carrying just the timestamp so the
        // gate is satisfied. The next successful refetch will overwrite
        // it with the full server-side profile.
        const existingProfile = prev.data.profile ?? { showOnMap: true };
        return {
          ...prev,
          data: {
            ...prev.data,
            profile: { ...existingProfile, onboardingCompletedAt: stamped },
          },
        };
      });
    }
    // Best-effort refetch so any other cached fields are also fresh.
    // Failures are swallowed: the optimistic patch above already keeps
    // the gate happy.
    try {
      await refetchMe();
    } catch {
      // Intentionally swallowed — see comment above.
    }
    toast({ title: "You're all set", description: "Welcome to the brotherhood." });
    setLocation(destination);
  };

  // Persist whatever the user filled into the current step. Each step is
  // independent and saves only its own fields so a Skip on a later step
  // never clobbers data from an earlier step. Returns true even when
  // there is nothing to save so callers can advance without an extra
  // round-trip.
  const saveStep = async (which: StepIndex): Promise<boolean> => {
    const data: UpdateProfileInput = {};
    if (which === 0) {
      if (avatarUrl && avatarUrl !== (user?.profile?.avatarUrl ?? "")) {
        data.avatarUrl = avatarUrl;
      }
    } else if (which === 1) {
      // Location text + coords are saved together when present.
      if (locationText.trim()) {
        data.location = locationText.trim();
        const coords = coordsRef.current;
        if (coords) {
          data.latitude = coords.latitude;
          data.longitude = coords.longitude;
        }
      }
      // The map-visibility toggle is independent of the location text. If
      // the user only flipped the switch (no city typed) we still want
      // the choice persisted, otherwise a Skip-step would silently lose
      // their map preference.
      if (showOnMapInitial === null || showOnMap !== showOnMapInitial) {
        data.showOnMap = showOnMap;
      }
    } else if (which === 2) {
      if (bio.trim() && bio.trim() !== (user?.profile?.bio ?? "")) {
        data.bio = bio.trim().slice(0, 500);
      }
    }
    if (Object.keys(data).length === 0) return true; // Nothing to save.
    try {
      await updateProfile.mutateAsync({ data });
      invalidateMe();
      return true;
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Could not save. Please try again.";
      toast({ variant: "destructive", title: "Save failed", description: message });
      return false;
    }
  };

  const handleNext = async () => {
    const ok = await saveStep(step);
    if (!ok) return;
    if (step === 2) {
      await finish();
      return;
    }
    setStep(((step as number) + 1) as StepIndex);
  };

  // Skip-step still persists anything the user typed into the current step
  // (e.g. they entered a bio then changed their mind about Finish and hit
  // Skip — their bio is saved). Save failures are non-fatal here: a skip
  // is a "I don't care about saving this" action so we move on either way.
  const handleSkipStep = async () => {
    await saveStep(step);
    if (step === 2) {
      await finish();
      return;
    }
    setStep(((step as number) + 1) as StepIndex);
  };

  // Skip-all persists data from EVERY step the user touched, then
  // marks the wizard complete. Save failures are again non-fatal so the
  // user is never trapped in the wizard.
  const handleSkipAll = async () => {
    await saveStep(0);
    await saveStep(1);
    await saveStep(2);
    await finish();
  };

  const handleBack = () => {
    if (step === 0) return;
    setStep(((step as number) - 1) as StepIndex);
  };

  const finishing = completeOnboarding.isPending;
  const saving = updateProfile.isPending;
  const busy = finishing || saving;

  return (
    <div
      className="min-h-screen bg-background flex flex-col"
      style={{
        paddingTop: "env(safe-area-inset-top)",
        paddingBottom: "env(safe-area-inset-bottom)",
        paddingLeft: "env(safe-area-inset-left)",
        paddingRight: "env(safe-area-inset-right)",
      }}
    >
      {/* Top bar: brand + Skip all */}
      <header className="flex items-center justify-between px-5 py-4 sm:px-8">
        <img
          src={logoSrc}
          alt={appName}
          className="h-7 sm:h-8"
          style={{ filter: "invert(1) brightness(2)" }}
        />
        <button
          type="button"
          onClick={handleSkipAll}
          disabled={busy}
          className="text-sm text-muted-foreground hover:text-foreground transition-colors disabled:opacity-50"
          data-testid="button-skip-all"
        >
          Skip all
        </button>
      </header>

      {/* Card */}
      <main className="flex-1 flex items-start sm:items-center justify-center px-4 pb-8">
        <div className="w-full max-w-md">
          {/* Progress */}
          <div className="mb-6" aria-label={`Step ${step + 1} of 3`}>
            <div className="flex items-center gap-2 mb-3">
              {[0, 1, 2].map((i) => (
                <div
                  key={i}
                  className={`h-1.5 flex-1 rounded-full transition-colors ${
                    i <= step ? "bg-primary" : "bg-muted"
                  }`}
                />
              ))}
            </div>
            <p className="text-xs uppercase tracking-wider text-muted-foreground">
              Step {step + 1} of 3
            </p>
          </div>

          {/* Step content */}
          <div className="bg-card border border-border rounded-xl p-6 sm:p-8">
            <h1 className="text-2xl sm:text-3xl font-serif font-bold text-foreground mb-2">
              {STEP_TITLES[step]}
            </h1>
            <p className="text-sm text-muted-foreground mb-6">{STEP_HINTS[step]}</p>

            {step === 0 && (
              <div className="flex flex-col items-center gap-2 py-2">
                <AvatarUploader
                  currentAvatarUrl={avatarUrl}
                  fallbackInitials={initials}
                  onUploadComplete={(result) => {
                    setAvatarUrl(result.objectPath);
                  }}
                />
              </div>
            )}

            {step === 1 && (
              <div className="space-y-5">
                <div>
                  <Label htmlFor="onboarding-location" className="text-sm font-medium mb-2 block">
                    City
                  </Label>
                  <LocationAutocomplete
                    value={locationText}
                    onChange={(v) => {
                      setLocationText(v);
                      coordsRef.current = null;
                    }}
                    onSelect={(s: LocationSelection) => {
                      setLocationText(s.displayName);
                      coordsRef.current = {
                        latitude: s.latitude,
                        longitude: s.longitude,
                      };
                    }}
                  />
                </div>

                <div className="flex items-center justify-between p-4 rounded-lg bg-background border border-border">
                  <div className="flex items-start gap-3">
                    <MapPin className="w-5 h-5 text-primary mt-0.5 shrink-0" />
                    <div>
                      <Label htmlFor="onboarding-show-on-map" className="text-sm font-medium">
                        Show me on the member map
                      </Label>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        City-level only. You can change this any time in your profile.
                      </p>
                    </div>
                  </div>
                  <Switch
                    id="onboarding-show-on-map"
                    checked={showOnMap}
                    onCheckedChange={setShowOnMap}
                    data-testid="switch-show-on-map"
                  />
                </div>
              </div>
            )}

            {step === 2 && (
              <div className="space-y-2">
                <Label htmlFor="onboarding-bio" className="text-sm font-medium">
                  Short bio
                </Label>
                <Textarea
                  id="onboarding-bio"
                  placeholder="Who you are, what you do, what you're working on…"
                  value={bio}
                  onChange={(e) => setBio(e.target.value.slice(0, 500))}
                  className="resize-none h-32 bg-background"
                  maxLength={500}
                  data-testid="textarea-bio"
                />
                <div className="text-xs text-muted-foreground text-right">
                  {bio.length}/500
                </div>
              </div>
            )}

            {/* Actions */}
            <div className="mt-8 flex flex-col gap-3">
              <Button
                type="button"
                onClick={handleNext}
                disabled={busy}
                className="w-full h-12 text-base font-medium gap-2"
                data-testid="button-next"
              >
                {busy ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : step === 2 ? (
                  <>
                    <Check className="w-4 h-4" />
                    Finish
                  </>
                ) : (
                  <>
                    Next
                    <ArrowRight className="w-4 h-4" />
                  </>
                )}
              </Button>

              <div className="flex items-center justify-between">
                <button
                  type="button"
                  onClick={handleBack}
                  disabled={busy || step === 0}
                  className="text-sm text-muted-foreground hover:text-foreground transition-colors inline-flex items-center gap-1 disabled:opacity-30"
                  data-testid="button-back"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  Back
                </button>
                <button
                  type="button"
                  onClick={handleSkipStep}
                  disabled={busy}
                  className="text-sm text-muted-foreground hover:text-foreground transition-colors disabled:opacity-50"
                  data-testid="button-skip-step"
                >
                  Skip this step
                </button>
              </div>
            </div>
          </div>

          <p className="text-center text-xs text-muted-foreground mt-6">
            You can change any of this later from your profile.
          </p>
        </div>
      </main>
    </div>
  );
}
