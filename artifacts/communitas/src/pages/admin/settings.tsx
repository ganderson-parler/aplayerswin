import { useEffect, useState, useCallback, useRef } from "react";
import { useGetSettings, useUpdateSettings } from "@workspace/api-client-react";
import { useToast } from "@/hooks/use-toast";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Loader2, Palette, Settings, ToggleRight, UserPlus, MessageSquare, Upload, X } from "lucide-react";
import { usePlatformSettings } from "@/hooks/use-platform-settings";
import { LogoCropDialog } from "@/components/upload/LogoCropDialog";
import { requestUploadUrl, uploadToPresignedUrl, verifyUpload, getObjectUrl } from "@/lib/storage-api";

const settingsSchema = z.object({
  appName: z.string().min(1, "App name is required"),
  primaryColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/, "Must be a valid hex color"),
  gradientStart: z.string().regex(/^#[0-9A-Fa-f]{6}$/, "Must be a valid hex color").optional().or(z.literal("")),
  gradientEnd: z.string().regex(/^#[0-9A-Fa-f]{6}$/, "Must be a valid hex color").optional().or(z.literal("")),
  logoUrl: z.string().optional().or(z.literal("")),
  fontFamily: z.string().optional(),
});

type FeatureToggles = {
  feed: boolean;
  messaging: boolean;
  lms: boolean;
  streaming: boolean;
  referral: boolean;
  agents: boolean;
  openRegistration: boolean;
  memberPolls: boolean;
};

const DEFAULT_TOGGLES: FeatureToggles = {
  feed: true,
  messaging: true,
  lms: true,
  streaming: true,
  referral: true,
  agents: true,
  openRegistration: true,
  memberPolls: true,
};

const FEATURE_LABELS: Record<keyof FeatureToggles, { label: string; description: string }> = {
  feed: { label: "Feed", description: "Community feed with posts, polls, and discussions" },
  messaging: { label: "Messaging", description: "Direct and group messaging between members" },
  lms: { label: "Courses", description: "Learning management system with courses and lessons" },
  streaming: { label: "Live Streaming", description: "Live video streaming for events and broadcasts" },
  referral: { label: "Referrals", description: "Member referral program with tracking" },
  agents: { label: "AI Agents", description: "AI-powered assistants and automations" },
  openRegistration: { label: "Open Registration", description: "Allow new members to sign up without an invite" },
  memberPolls: { label: "Member Polls", description: "Allow members to create polls in the feed" },
};

const SECTION_FEATURES: (keyof FeatureToggles)[] = ["feed", "messaging", "lms", "streaming", "referral", "agents"];
const REGISTRATION_FEATURES: (keyof FeatureToggles)[] = ["openRegistration"];
const CONTENT_FEATURES: (keyof FeatureToggles)[] = ["memberPolls"];

const ACCEPT_TYPES = "image/jpeg,image/png,image/gif,image/webp";
const MAX_SIZE_MB = 10;

function resolveLogoSrc(url: string): string {
  if (!url) return "";
  if (url.startsWith("http://") || url.startsWith("https://")) return url;
  return getObjectUrl(url);
}

export default function AdminSettingsPage() {
  const { toast } = useToast();
  const { refetch: refetchPlatformSettings } = usePlatformSettings();

  const { data: settingsData, isLoading } = useGetSettings({
    query: { queryKey: ["/api/admin/settings"] },
  });

  const updateSettingsMutation = useUpdateSettings();

  const form = useForm<z.infer<typeof settingsSchema>>({
    resolver: zodResolver(settingsSchema),
    defaultValues: {
      appName: "",
      primaryColor: "#f97316",
      gradientStart: "",
      gradientEnd: "",
      logoUrl: "",
      fontFamily: "Inter",
    },
  });

  const [toggles, setToggles] = useState<FeatureToggles>(DEFAULT_TOGGLES);
  const [savedToggles, setSavedToggles] = useState<FeatureToggles>(DEFAULT_TOGGLES);
  const [defaultPostVisibility, setDefaultPostVisibility] = useState("members");
  const [savedDefaultPostVisibility, setSavedDefaultPostVisibility] = useState("members");
  const [togglesDirty, setTogglesDirty] = useState(false);

  const [logoUploading, setLogoUploading] = useState(false);
  const [cropImageSrc, setCropImageSrc] = useState<string | null>(null);
  const [showCropper, setShowCropper] = useState(false);
  const logoInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (settingsData?.data) {
      const d = settingsData.data;
      form.reset({
        appName: d.appName,
        primaryColor: d.primaryColor || "#f97316",
        gradientStart: (d as unknown as Record<string, unknown>).gradientStart as string || "",
        gradientEnd: (d as unknown as Record<string, unknown>).gradientEnd as string || "",
        logoUrl: d.logoUrl || "",
        fontFamily: d.fontFamily || "Inter",
      });

      const sections = (d.enabledSections || {}) as Record<string, unknown>;
      const merged: FeatureToggles = { ...DEFAULT_TOGGLES };
      for (const key of Object.keys(merged) as (keyof FeatureToggles)[]) {
        if (key in sections) {
          merged[key] = sections[key] as boolean;
        }
      }
      setToggles(merged);
      setSavedToggles(merged);

      const dpv = typeof sections.defaultPostVisibility === "string"
        ? sections.defaultPostVisibility
        : "members";
      setDefaultPostVisibility(dpv);
      setSavedDefaultPostVisibility(dpv);
    }
  }, [settingsData, form]);

  useEffect(() => {
    const toggleChanged = (Object.keys(toggles) as (keyof FeatureToggles)[]).some(
      (k) => toggles[k] !== savedToggles[k]
    );
    const visibilityChanged = defaultPostVisibility !== savedDefaultPostVisibility;
    setTogglesDirty(toggleChanged || visibilityChanged);
  }, [toggles, savedToggles, defaultPostVisibility, savedDefaultPostVisibility]);

  const handleToggle = (key: keyof FeatureToggles, value: boolean) => {
    setToggles((prev) => ({ ...prev, [key]: value }));
  };

  const onSubmitBrand = (values: z.infer<typeof settingsSchema>) => {
    updateSettingsMutation.mutate(
      { data: values },
      {
        onSuccess: () => {
          refetchPlatformSettings();
          toast({ description: "Brand settings updated successfully." });
        },
        onError: (err: Error) => {
          toast({ variant: "destructive", title: "Update Failed", description: err.message });
        },
      }
    );
  };

  const saveToggles = () => {
    const payload = { ...toggles, defaultPostVisibility } as Record<string, unknown>;
    updateSettingsMutation.mutate(
      { data: { enabledSections: payload } },
      {
        onSuccess: () => {
          setSavedToggles({ ...toggles });
          setSavedDefaultPostVisibility(defaultPostVisibility);
          setTogglesDirty(false);
          refetchPlatformSettings();
          toast({ description: "Feature settings updated successfully." });
        },
        onError: (err: Error) => {
          toast({ variant: "destructive", title: "Update Failed", description: err.message });
        },
      }
    );
  };

  const handleLogoFileSelect = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const maxBytes = MAX_SIZE_MB * 1024 * 1024;
    if (file.size > maxBytes) {
      toast({ variant: "destructive", description: `Image exceeds ${MAX_SIZE_MB}MB limit` });
      if (logoInputRef.current) logoInputRef.current.value = "";
      return;
    }

    if (!ACCEPT_TYPES.split(",").includes(file.type)) {
      toast({ variant: "destructive", description: "Only JPEG, PNG, GIF, and WebP images are allowed" });
      if (logoInputRef.current) logoInputRef.current.value = "";
      return;
    }

    setCropImageSrc(URL.createObjectURL(file));
    setShowCropper(true);
    if (logoInputRef.current) logoInputRef.current.value = "";
  }, [toast]);

  const handleLogoCropComplete = useCallback(async (blob: Blob) => {
    if (cropImageSrc) URL.revokeObjectURL(cropImageSrc);
    setCropImageSrc(null);
    setShowCropper(false);
    setLogoUploading(true);

    try {
      const file = new File([blob], "logo.png", { type: "image/png" });
      const uploadData = await requestUploadUrl(file);
      await uploadToPresignedUrl(file, uploadData.uploadURL);
      await verifyUpload(uploadData.objectPath);

      form.setValue("logoUrl", uploadData.objectPath, { shouldDirty: true });
      toast({ description: "Logo uploaded successfully." });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Logo upload failed";
      toast({ variant: "destructive", description: msg });
    } finally {
      setLogoUploading(false);
    }
  }, [cropImageSrc, form, toast]);

  const handleLogoCropCancel = useCallback(() => {
    if (cropImageSrc) URL.revokeObjectURL(cropImageSrc);
    setCropImageSrc(null);
    setShowCropper(false);
  }, [cropImageSrc]);

  const handleRemoveLogo = useCallback(() => {
    form.setValue("logoUrl", "", { shouldDirty: true });
  }, [form]);

  if (isLoading) {
    return (
      <div className="flex justify-center p-24">
        <Loader2 className="w-8 h-8 animate-spin text-primary/50" />
      </div>
    );
  }

  const currentLogoUrl = form.watch("logoUrl");

  const renderToggleSection = (
    title: string,
    description: string,
    icon: React.ReactNode,
    keys: (keyof FeatureToggles)[]
  ) => (
    <div className="bg-card border border-border rounded-xl overflow-hidden shadow-sm">
      <div className="p-6 border-b border-border bg-muted/50 flex items-center gap-3">
        {icon}
        <div>
          <h2 className="text-lg font-medium text-foreground">{title}</h2>
          <p className="text-sm text-muted-foreground">{description}</p>
        </div>
      </div>
      <div className="p-6 space-y-4">
        {keys.map((key) => {
          const meta = FEATURE_LABELS[key];
          return (
            <div
              key={key}
              className="flex items-center justify-between py-3 px-4 rounded-lg bg-muted/30 border border-border/50"
            >
              <div className="space-y-0.5">
                <div className="text-sm font-medium text-foreground">{meta.label}</div>
                <div className="text-xs text-muted-foreground">{meta.description}</div>
              </div>
              <Switch
                checked={toggles[key]}
                onCheckedChange={(v) => handleToggle(key, v)}
              />
            </div>
          );
        })}
      </div>
    </div>
  );

  return (
    <div className="max-w-3xl space-y-8 animate-in fade-in duration-500">
      <header className="mb-8">
        <h1 className="text-3xl font-serif font-bold text-foreground mb-2">Platform Settings</h1>
        <p className="text-muted-foreground">Customize your community's branding, features, and behavior.</p>
      </header>

      <Form {...form}>
        <form onSubmit={form.handleSubmit(onSubmitBrand)} className="space-y-8">
          <div className="bg-card border border-border rounded-xl overflow-hidden shadow-sm">
            <div className="p-6 border-b border-border bg-muted/50 flex items-center gap-3">
              <Palette className="w-5 h-5 text-primary" />
              <h2 className="text-lg font-medium text-foreground">Brand Identity</h2>
            </div>
            <div className="p-6 space-y-6">
              <FormField
                control={form.control}
                name="appName"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Community Name</FormLabel>
                    <FormControl>
                      <Input {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
                <FormField
                  control={form.control}
                  name="primaryColor"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Primary Accent Color</FormLabel>
                      <div className="flex gap-3">
                        <FormControl>
                          <Input type="color" {...field} className="w-12 h-10 p-1 cursor-pointer rounded" />
                        </FormControl>
                        <Input type="text" {...field} className="flex-1 font-mono uppercase" />
                      </div>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="fontFamily"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Base Typography</FormLabel>
                      <FormControl>
                        <Input {...field} placeholder="e.g. Inter, sans-serif" />
                      </FormControl>
                      <p className="text-xs text-muted-foreground mt-1">CSS font-family string.</p>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
                <FormField
                  control={form.control}
                  name="gradientStart"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Gradient Start Color</FormLabel>
                      <div className="flex gap-3">
                        <FormControl>
                          <Input
                            type="color"
                            value={field.value || "#000000"}
                            onChange={field.onChange}
                            className="w-12 h-10 p-1 cursor-pointer rounded"
                          />
                        </FormControl>
                        <Input
                          type="text"
                          {...field}
                          placeholder="#000000"
                          className="flex-1 font-mono uppercase"
                        />
                      </div>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="gradientEnd"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Gradient End Color</FormLabel>
                      <div className="flex gap-3">
                        <FormControl>
                          <Input
                            type="color"
                            value={field.value || "#000000"}
                            onChange={field.onChange}
                            className="w-12 h-10 p-1 cursor-pointer rounded"
                          />
                        </FormControl>
                        <Input
                          type="text"
                          {...field}
                          placeholder="#000000"
                          className="flex-1 font-mono uppercase"
                        />
                      </div>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>

              {(form.watch("gradientStart") && form.watch("gradientEnd")) && (
                <div>
                  <p className="text-xs text-muted-foreground mb-2">Gradient Preview</p>
                  <div
                    className="h-12 rounded-lg border border-border"
                    style={{
                      background: `linear-gradient(135deg, ${form.watch("gradientStart")}, ${form.watch("gradientEnd")})`,
                    }}
                  />
                </div>
              )}

              <div>
                <label className="text-sm font-medium leading-none mb-3 block">Logo</label>
                <input
                  ref={logoInputRef}
                  type="file"
                  accept={ACCEPT_TYPES}
                  onChange={handleLogoFileSelect}
                  className="hidden"
                />

                {currentLogoUrl ? (
                  <div className="p-4 border border-border rounded-lg bg-muted/50">
                    <div className="flex items-center justify-center h-20 mb-3">
                      <img
                        src={resolveLogoSrc(currentLogoUrl)}
                        alt="Current logo"
                        className="max-h-full max-w-full object-contain"
                        style={{ filter: "invert(1) brightness(2)" }}
                      />
                    </div>
                    <div className="flex gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="flex-1"
                        onClick={() => logoInputRef.current?.click()}
                        disabled={logoUploading}
                      >
                        {logoUploading ? (
                          <Loader2 className="w-4 h-4 animate-spin mr-2" />
                        ) : (
                          <Upload className="w-4 h-4 mr-2" />
                        )}
                        Replace
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={handleRemoveLogo}
                        disabled={logoUploading}
                      >
                        <X className="w-4 h-4" />
                      </Button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => logoInputRef.current?.click()}
                    disabled={logoUploading}
                    className="w-full p-6 border-2 border-dashed border-border rounded-lg bg-muted/30 hover:bg-muted/50 transition-colors flex flex-col items-center gap-2 text-muted-foreground"
                  >
                    {logoUploading ? (
                      <Loader2 className="w-6 h-6 animate-spin" />
                    ) : (
                      <Upload className="w-6 h-6" />
                    )}
                    <span className="text-sm font-medium">
                      {logoUploading ? "Uploading…" : "Upload Logo"}
                    </span>
                    <span className="text-xs">Recommended: 800×120px, PNG with transparency</span>
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="flex justify-end gap-4">
            <Button
              type="button"
              variant="outline"
              onClick={() => form.reset()}
              disabled={!form.formState.isDirty || updateSettingsMutation.isPending}
            >
              Discard Changes
            </Button>
            <Button
              type="submit"
              disabled={!form.formState.isDirty || updateSettingsMutation.isPending}
              className="min-w-[140px]"
            >
              {updateSettingsMutation.isPending ? (
                <Loader2 className="w-4 h-4 animate-spin mr-2" />
              ) : (
                <Settings className="w-4 h-4 mr-2" />
              )}
              Save Branding
            </Button>
          </div>
        </form>
      </Form>

      {renderToggleSection(
        "Feature Toggles",
        "Enable or disable major platform sections. Disabled sections are hidden from navigation.",
        <ToggleRight className="w-5 h-5 text-primary" />,
        SECTION_FEATURES
      )}

      {renderToggleSection(
        "Registration",
        "Control how new members can join the community.",
        <UserPlus className="w-5 h-5 text-primary" />,
        REGISTRATION_FEATURES
      )}

      <div className="bg-card border border-border rounded-xl overflow-hidden shadow-sm">
        <div className="p-6 border-b border-border bg-muted/50 flex items-center gap-3">
          <MessageSquare className="w-5 h-5 text-primary" />
          <div>
            <h2 className="text-lg font-medium text-foreground">Content Defaults</h2>
            <p className="text-sm text-muted-foreground">Configure what members can do and default content behavior.</p>
          </div>
        </div>
        <div className="p-6 space-y-4">
          <div className="flex items-center justify-between py-3 px-4 rounded-lg bg-muted/30 border border-border/50">
            <div className="space-y-0.5">
              <div className="text-sm font-medium text-foreground">Member Polls</div>
              <div className="text-xs text-muted-foreground">Allow members to create polls in the feed</div>
            </div>
            <Switch
              checked={toggles.memberPolls}
              onCheckedChange={(v) => handleToggle("memberPolls", v)}
            />
          </div>

          <div className="flex items-center justify-between py-3 px-4 rounded-lg bg-muted/30 border border-border/50">
            <div className="space-y-0.5">
              <div className="text-sm font-medium text-foreground">Default Post Visibility</div>
              <div className="text-xs text-muted-foreground">Default visibility for new posts created by members</div>
            </div>
            <Select value={defaultPostVisibility} onValueChange={setDefaultPostVisibility}>
              <SelectTrigger className="w-[160px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="members">All Members</SelectItem>
                <SelectItem value="paid">Paid Members</SelectItem>
                <SelectItem value="private">Private</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
      </div>

      {togglesDirty && (
        <div className="flex justify-end gap-4 sticky bottom-4 bg-card/90 backdrop-blur-md p-4 rounded-xl border border-border shadow-lg">
          <Button
            type="button"
            variant="outline"
            onClick={() => { setToggles({ ...savedToggles }); setDefaultPostVisibility(savedDefaultPostVisibility); }}
          >
            Discard
          </Button>
          <Button
            onClick={saveToggles}
            disabled={updateSettingsMutation.isPending}
            className="min-w-[140px]"
          >
            {updateSettingsMutation.isPending ? (
              <Loader2 className="w-4 h-4 animate-spin mr-2" />
            ) : (
              <ToggleRight className="w-4 h-4 mr-2" />
            )}
            Save Feature Settings
          </Button>
        </div>
      )}

      {cropImageSrc && (
        <LogoCropDialog
          open={showCropper}
          imageSrc={cropImageSrc}
          onCropComplete={handleLogoCropComplete}
          onCancel={handleLogoCropCancel}
        />
      )}
    </div>
  );
}
