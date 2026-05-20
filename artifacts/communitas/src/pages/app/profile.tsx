import { useEffect, useState, useRef, useCallback } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/hooks/use-auth";
import { useUpdateProfile, getGetMeQueryKey } from "@workspace/api-client-react";
import type { UpdateProfileInput } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { useToast } from "@/hooks/use-toast";
import { Loader2, MapPin, Video, X, Plus, Instagram, Twitter, Linkedin } from "lucide-react";
import { AvatarUploader } from "@/components/upload/AvatarUploader";
import { VideoUploader } from "@/components/upload/VideoUploader";
import type { UploadResult } from "@/components/upload";
import { RoleBadges } from "@/components/unified/RoleBadges";
import { LocationAutocomplete, type LocationSelection } from "@/components/LocationAutocomplete";

const PRESET_INTERESTS = [
  "Fitness", "Business", "Faith", "Family", "Real Estate",
  "Leadership", "Health", "Outdoors", "Investing", "Martial Arts",
  "Travel", "Entrepreneurship",
];

const profileSchema = z.object({
  bio: z.string().max(500).optional(),
  location: z.string().max(100).optional(),
  website: z.string().url("Must be a valid URL").optional().or(z.literal("")),
  avatarUrl: z.string().optional().or(z.literal("")),
  introVideoUrl: z.string().optional().or(z.literal("")),
  lookingFor: z.string().max(500).optional(),
  haveToOffer: z.string().max(500).optional(),
  instagramUrl: z.string().url("Must be a valid URL").optional().or(z.literal("")),
  twitterUrl: z.string().url("Must be a valid URL").optional().or(z.literal("")),
  linkedinUrl: z.string().url("Must be a valid URL").optional().or(z.literal("")),
});

export default function ProfilePage() {
  const { user } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const updateProfileMutation = useUpdateProfile();
  const [showOnMap, setShowOnMap] = useState(true);
  const locationCoordsRef = useRef<{ latitude: number; longitude: number } | null>(null);
  const [interests, setInterests] = useState<string[]>([]);
  const [customInterest, setCustomInterest] = useState("");

  const invalidateAuth = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: getGetMeQueryKey() });
  }, [queryClient]);
  
  const form = useForm<z.infer<typeof profileSchema>>({
    resolver: zodResolver(profileSchema),
    defaultValues: {
      bio: user?.profile?.bio || "",
      location: user?.profile?.location || "",
      website: user?.profile?.website || "",
      avatarUrl: user?.profile?.avatarUrl || "",
      introVideoUrl: user?.profile?.introVideoUrl || "",
      lookingFor: user?.profile?.lookingFor || "",
      haveToOffer: user?.profile?.haveToOffer || "",
      instagramUrl: user?.profile?.instagramUrl || "",
      twitterUrl: user?.profile?.twitterUrl || "",
      linkedinUrl: user?.profile?.linkedinUrl || "",
    },
  });

  useEffect(() => {
    if (user?.profile) {
      form.reset({
        bio: user.profile.bio || "",
        location: user.profile.location || "",
        website: user.profile.website || "",
        avatarUrl: user.profile.avatarUrl || "",
        introVideoUrl: user.profile.introVideoUrl || "",
        lookingFor: user.profile.lookingFor || "",
        haveToOffer: user.profile.haveToOffer || "",
        instagramUrl: user.profile.instagramUrl || "",
        twitterUrl: user.profile.twitterUrl || "",
        linkedinUrl: user.profile.linkedinUrl || "",
      });
      setShowOnMap(user.profile.showOnMap !== false);
      setInterests(Array.isArray(user.profile.interests) ? user.profile.interests : []);
    }
  }, [user, form]);

  const addInterest = (interest: string) => {
    const trimmed = interest.trim();
    if (trimmed && !interests.includes(trimmed)) {
      setInterests(prev => [...prev, trimmed]);
    }
  };

  const removeInterest = (interest: string) => {
    setInterests(prev => prev.filter(i => i !== interest));
  };

  const addCustomInterest = () => {
    if (customInterest.trim()) {
      addInterest(customInterest);
      setCustomInterest("");
    }
  };

  const onSubmit = (values: z.infer<typeof profileSchema>) => {
    const coords = locationCoordsRef.current;
    const payload: UpdateProfileInput = {
      ...values,
      showOnMap,
      interests,
      ...(coords ? { latitude: coords.latitude, longitude: coords.longitude } : {}),
    };
    updateProfileMutation.mutate(
      { data: payload },
      {
        onSuccess: () => {
          invalidateAuth();
          toast({ title: "Profile updated", description: "Your profile has been saved successfully." });
        },
        onError: (err: unknown) => {
          const message = err instanceof Error ? err.message : "Failed to update profile.";
          toast({
            variant: "destructive",
            title: "Update failed",
            description: message,
          });
        }
      }
    );
  };

  if (!user) return null;

  const initials = user.firstName 
    ? `${user.firstName[0]}${user.lastName?.[0] || ""}`.toUpperCase()
    : user.email[0].toUpperCase();

  return (
    <div className="max-w-2xl mx-auto">
      <header className="mb-8">
        <h1 className="text-3xl font-serif font-bold text-foreground">Your Profile</h1>
        <p className="text-muted-foreground mt-1">Manage your public presence in the community.</p>
      </header>

      <div className="space-y-6">
        {/* Identity Header */}
        <div className="bg-card rounded-xl border border-border p-6 md:p-8">
          <div className="flex flex-col sm:flex-row gap-8 items-start">
            <AvatarUploader
              currentAvatarUrl={form.watch("avatarUrl") || user.profile?.avatarUrl}
              fallbackInitials={initials}
              onUploadComplete={(result: UploadResult) => {
                form.setValue("avatarUrl", result.objectPath, { shouldDirty: false });
                updateProfileMutation.mutate(
                  { data: { ...form.getValues(), avatarUrl: result.objectPath, interests } },
                  {
                    onSuccess: () => {
                      invalidateAuth();
                      toast({ title: "Avatar updated", description: "Your avatar has been saved." });
                    },
                    onError: (err: unknown) => {
                      const message = err instanceof Error ? err.message : "Failed to save avatar.";
                      toast({
                        variant: "destructive",
                        title: "Avatar save failed",
                        description: message,
                      });
                    },
                  }
                );
              }}
            />
            <div className="flex-1 space-y-1">
              <h2 className="text-2xl font-serif font-semibold">{user.firstName} {user.lastName}</h2>
              <p className="text-muted-foreground">@{user.username}</p>
              <p className="text-sm text-muted-foreground/80 mt-2">{user.email}</p>
              <div className="mt-4">
                <RoleBadges roles={user.roles} size="md" />
              </div>
            </div>
          </div>
        </div>

        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6">
            {/* About Section */}
            <div className="bg-card rounded-xl border border-border p-6 md:p-8">
              <h3 className="text-lg font-serif font-semibold text-foreground mb-5">About</h3>
              <div className="space-y-6">
                <FormField
                  control={form.control}
                  name="bio"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Bio</FormLabel>
                      <FormControl>
                        <Textarea 
                          placeholder="Tell the community a little about yourself..." 
                          className="resize-none h-24 bg-background"
                          {...field} 
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <div>
                  <Label className="text-sm font-medium mb-2 block">
                    <div className="flex items-center gap-2">
                      <Video className="w-4 h-4" />
                      Intro Video
                    </div>
                  </Label>
                  <p className="text-xs text-muted-foreground mb-3">Upload a short video introducing yourself (2 minutes max).</p>
                  {form.watch("introVideoUrl") ? (
                    <div className="space-y-2">
                      <div className="relative rounded-lg overflow-hidden bg-black">
                        <video
                          src={form.watch("introVideoUrl")}
                          controls
                          playsInline
                          preload="metadata"
                          className="w-full max-h-[300px] object-contain"
                        />
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => form.setValue("introVideoUrl", "", { shouldDirty: true })}
                      >
                        <X className="w-3 h-3 mr-1" />
                        Remove Video
                      </Button>
                    </div>
                  ) : (
                    <VideoUploader
                      onUploadComplete={(result: UploadResult) => {
                        form.setValue("introVideoUrl", result.objectPath, { shouldDirty: true });
                      }}
                      compact
                    />
                  )}
                </div>
              </div>
            </div>

            {/* Interests & Goals Section */}
            <div className="bg-card rounded-xl border border-border p-6 md:p-8">
              <h3 className="text-lg font-serif font-semibold text-foreground mb-5">Interests & Goals</h3>
              <div className="space-y-6">
                <div>
                  <Label className="text-sm font-medium mb-3 block">Interests</Label>
                  <div className="flex flex-wrap gap-2 mb-3">
                    {PRESET_INTERESTS.map((interest) => {
                      const selected = interests.includes(interest);
                      return (
                        <Badge
                          key={interest}
                          variant={selected ? "default" : "outline"}
                          className={`cursor-pointer transition-colors ${selected ? "" : "hover:bg-primary/10"}`}
                          onClick={() => selected ? removeInterest(interest) : addInterest(interest)}
                        >
                          {interest}
                        </Badge>
                      );
                    })}
                  </div>
                  <div className="flex gap-2">
                    <Input
                      placeholder="Add custom interest..."
                      value={customInterest}
                      onChange={(e) => setCustomInterest(e.target.value)}
                      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addCustomInterest(); } }}
                      className="bg-background flex-1"
                    />
                    <Button type="button" variant="outline" size="icon" onClick={addCustomInterest} disabled={!customInterest.trim()}>
                      <Plus className="w-4 h-4" />
                    </Button>
                  </div>
                  {interests.filter(i => !PRESET_INTERESTS.includes(i)).length > 0 && (
                    <div className="flex flex-wrap gap-2 mt-2">
                      {interests.filter(i => !PRESET_INTERESTS.includes(i)).map((interest) => (
                        <Badge key={interest} variant="default" className="cursor-pointer" onClick={() => removeInterest(interest)}>
                          {interest}
                          <X className="w-3 h-3 ml-1" />
                        </Badge>
                      ))}
                    </div>
                  )}
                </div>

                <FormField
                  control={form.control}
                  name="lookingFor"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>What I'm looking for</FormLabel>
                      <FormControl>
                        <Textarea
                          placeholder="What are you hoping to find in this community?"
                          className="resize-none h-20 bg-background"
                          maxLength={500}
                          {...field}
                        />
                      </FormControl>
                      <div className="text-xs text-muted-foreground text-right">{(field.value || "").length}/500</div>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="haveToOffer"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>What I have to offer</FormLabel>
                      <FormControl>
                        <Textarea
                          placeholder="What skills, experience, or resources can you share?"
                          className="resize-none h-20 bg-background"
                          maxLength={500}
                          {...field}
                        />
                      </FormControl>
                      <div className="text-xs text-muted-foreground text-right">{(field.value || "").length}/500</div>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>
            </div>

            {/* Social Links Section */}
            <div className="bg-card rounded-xl border border-border p-6 md:p-8">
              <h3 className="text-lg font-serif font-semibold text-foreground mb-5">Social Links</h3>
              <div className="space-y-4">
                <FormField
                  control={form.control}
                  name="instagramUrl"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="flex items-center gap-2">
                        <Instagram className="w-4 h-4" />
                        Instagram
                      </FormLabel>
                      <FormControl>
                        <Input placeholder="https://instagram.com/..." type="url" {...field} className="bg-background" />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="twitterUrl"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="flex items-center gap-2">
                        <Twitter className="w-4 h-4" />
                        Twitter / X
                      </FormLabel>
                      <FormControl>
                        <Input placeholder="https://x.com/..." type="url" {...field} className="bg-background" />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="linkedinUrl"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="flex items-center gap-2">
                        <Linkedin className="w-4 h-4" />
                        LinkedIn
                      </FormLabel>
                      <FormControl>
                        <Input placeholder="https://linkedin.com/in/..." type="url" {...field} className="bg-background" />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>
            </div>

            {/* Location Section */}
            <div className="bg-card rounded-xl border border-border p-6 md:p-8">
              <h3 className="text-lg font-serif font-semibold text-foreground mb-5">Location</h3>
              <div className="space-y-6">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
                  <FormField
                    control={form.control}
                    name="location"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Location</FormLabel>
                        <FormControl>
                          <LocationAutocomplete
                            value={field.value || ""}
                            onChange={(val) => {
                              field.onChange(val);
                              locationCoordsRef.current = null;
                            }}
                            onSelect={(selection: LocationSelection) => {
                              field.onChange(selection.displayName);
                              locationCoordsRef.current = {
                                latitude: selection.latitude,
                                longitude: selection.longitude,
                              };
                            }}
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  
                  <FormField
                    control={form.control}
                    name="website"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Website</FormLabel>
                        <FormControl>
                          <Input placeholder="https://..." type="url" {...field} className="bg-background" />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>

                <div className="flex items-center justify-between p-4 rounded-lg bg-background border border-border">
                  <div className="flex items-center gap-3">
                    <MapPin className="w-5 h-5 text-primary" />
                    <div>
                      <Label htmlFor="show-on-map" className="text-sm font-medium">Show on member map</Label>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        Let other members find you by location (city-level only)
                      </p>
                    </div>
                  </div>
                  <Switch
                    id="show-on-map"
                    checked={showOnMap}
                    onCheckedChange={(v) => { setShowOnMap(v); form.trigger(); }}
                  />
                </div>
              </div>
            </div>

            <div className="flex justify-end">
              <Button 
                type="submit" 
                disabled={updateProfileMutation.isPending}
                className="min-w-[120px]"
              >
                {updateProfileMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : null}
                Save Changes
              </Button>
            </div>
          </form>
        </Form>
      </div>
    </div>
  );
}
