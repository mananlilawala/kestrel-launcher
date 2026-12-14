import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { Session } from "@supabase/supabase-js";
import {
  friendCode,
  socialConfigured,
  supabase,
  type KestrelProfileRow,
} from "./social";

const SKIP_KEY = "kestrel.skip-auth";

type Status = "loading" | "signed-out" | "signed-in";

interface SocialContextValue {
  configured: boolean;
  status: Status;
  session: Session | null;
  profile: KestrelProfileRow | null;
  skipped: boolean;
  skip: () => void;
  clearSkip: () => void;
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (
    email: string,
    password: string,
    displayName: string
  ) => Promise<{ needsConfirm: boolean }>;
  signOut: () => Promise<void>;
  setSharing: (share: boolean) => Promise<void>;
  updateDisplayName: (name: string) => Promise<void>;
  uploadProfileImage: (file: File, target: "logo" | "banner") => Promise<void>;
  removeProfileImage: (target: "logo" | "banner") => Promise<void>;
  refreshProfile: () => Promise<void>;
}

const SocialContext = createContext<SocialContextValue | null>(null);

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function SocialProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>(socialConfigured ? "loading" : "signed-out");
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<KestrelProfileRow | null>(null);
  const [skipped, setSkipped] = useState(
    () => localStorage.getItem(SKIP_KEY) === "1"
  );

  const ensureProfile = useCallback(async (current: Session) => {
    if (!supabase) return null;
    const metaName =
      (current.user.user_metadata?.display_name as string | undefined)?.trim() ||
      current.user.email?.split("@")[0] ||
      "Player";

    const { data: existing } = await supabase
      .from("kestrel_profiles")
      .select("*")
      .eq("id", current.user.id)
      .maybeSingle<KestrelProfileRow>();

    if (existing) {
      // Recover accounts whose display_name was clobbered to "Player" by an earlier build.
      if (existing.display_name === "Player" && metaName !== "Player") {
        const restored = metaName.slice(0, 32);
        const { error: repairError } = await supabase
          .from("kestrel_profiles")
          .update({ display_name: restored, updated_at: new Date().toISOString() })
          .eq("id", existing.id);
        if (!repairError) {
          const next = { ...existing, display_name: restored };
          setProfile(next);
          return next;
        }
      }
      setProfile(existing);
      return existing;
    }

    // The signup trigger normally creates this row; this covers accounts that
    // existed before the social tables were added.
    const { error: insertError } = await supabase
      .from("kestrel_profiles")
      .upsert(
        {
          id: current.user.id,
          display_name: metaName.slice(0, 32) || "Player",
          friend_code: friendCode(),
          profile_logo: null,
          profile_banner: null,
          profile_banner_type: null,
        },
        { onConflict: "id", ignoreDuplicates: true }
      );
    if (insertError) {
      // Do not break the launcher if the insert is rejected; the gate can retry.
      console.warn("Kestrel profile setup failed:", insertError.message);
    }

    const { data: created } = await supabase
      .from("kestrel_profiles")
      .select("*")
      .eq("id", current.user.id)
      .maybeSingle<KestrelProfileRow>();
    setProfile(created ?? null);
    return created ?? null;
  }, []);

  useEffect(() => {
    if (!supabase) return;

    let active = true;
    void supabase.auth
      .getSession()
      .then(({ data }) => {
        if (!active) return;
        setSession(data.session);
        setStatus(data.session ? "signed-in" : "signed-out");
        if (data.session) void ensureProfile(data.session);
      })
      .catch(() => {
        if (active) setStatus("signed-out");
      });

    const { data: subscription } = supabase.auth.onAuthStateChange(
      (_event, next) => {
        if (!active) return;
        setSession(next);
        if (next) {
          setStatus("signed-in");
          void ensureProfile(next);
        } else {
          setProfile(null);
          setStatus("signed-out");
        }
      }
    );

    return () => {
      active = false;
      subscription.subscription.unsubscribe();
    };
  }, [ensureProfile]);

  const skip = useCallback(() => {
    localStorage.setItem(SKIP_KEY, "1");
    setSkipped(true);
  }, []);

  const clearSkip = useCallback(() => {
    localStorage.removeItem(SKIP_KEY);
    setSkipped(false);
  }, []);

  const signIn = useCallback(async (email: string, password: string) => {
    if (!supabase) throw new Error("Social features are not configured");
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) throw new Error(error.message);
  }, []);

  const signUp = useCallback(
    async (email: string, password: string, displayName: string) => {
      if (!supabase) throw new Error("Social features are not configured");
      const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: { data: { display_name: displayName.slice(0, 32) } },
      });
      if (error) throw new Error(error.message);
      return { needsConfirm: !data.session };
    },
    []
  );

  const signOut = useCallback(async () => {
    if (!supabase) return;
    await supabase.auth.signOut();
    // Stay usable without an account; Settings offers a way back in.
    localStorage.setItem(SKIP_KEY, "1");
    setSkipped(true);
  }, []);

  const setSharing = useCallback(async (share: boolean) => {
    if (!supabase || !profile) return;
    const { error } = await supabase
      .from("kestrel_profiles")
      .update({ share_activity: share, updated_at: new Date().toISOString() })
      .eq("id", profile.id);
    if (error) throw new Error(error.message);
    setProfile({ ...profile, share_activity: share });
  }, [profile]);

  const uploadProfileImage = useCallback(
    async (file: File, target: "logo" | "banner") => {
      if (!supabase || !profile) throw new Error("Sign in to share a picture with friends.");
      if (!file.type.startsWith("image/")) {
        throw new Error("Pick a PNG, JPEG, WebP or GIF.");
      }
      if (file.size > 8 * 1024 * 1024) {
        throw new Error("That picture is over 8 MB.");
      }

      const rawExt = (file.name.split(".").pop() ?? "").toLowerCase();
      const ext = /^[a-z0-9]{2,5}$/.test(rawExt) ? rawExt : "img";
      // A timestamped name keeps the CDN from serving the previous picture.
      const path = `${target}/${profile.id}/${Date.now()}.${ext}`;

      const { error: uploadError } = await supabase.storage
        .from("kestrel-avatars")
        .upload(path, file, { cacheControl: "31536000", contentType: file.type, upsert: true });
      if (uploadError) throw new Error(uploadError.message);

      const url = supabase.storage.from("kestrel-avatars").getPublicUrl(path).data.publicUrl;
      if (!url) throw new Error("That picture was not published.");

      const patch =
        target === "logo"
          ? { profile_logo: url }
          : {
              profile_banner: url,
              profile_banner_type: file.type === "image/gif" ? "gif" : "image",
            };

      const { error: profileError } = await supabase
        .from("kestrel_profiles")
        .update({ ...patch, updated_at: new Date().toISOString() })
        .eq("id", profile.id);
      if (profileError) throw new Error(profileError.message);

      setProfile((prev) => (prev ? { ...prev, ...patch } : null));
    },
    [profile]
  );

  const removeProfileImage = useCallback(
    async (target: "logo" | "banner") => {
      if (!supabase || !profile) return;
      const patch =
        target === "logo"
          ? { profile_logo: null }
          : { profile_banner: null, profile_banner_type: null };

      const { error } = await supabase
        .from("kestrel_profiles")
        .update({ ...patch, updated_at: new Date().toISOString() })
        .eq("id", profile.id);
      if (error) throw new Error(error.message);

      setProfile((prev) => (prev ? { ...prev, ...patch } : null));
    },
    [profile]
  );

  const updateDisplayName = useCallback(
    async (name: string) => {
      if (!supabase || !profile) return;
      const trimmed = name.trim().slice(0, 32);
      if (!trimmed) throw new Error("Pick a display name");
      const { error } = await supabase
        .from("kestrel_profiles")
        .update({ display_name: trimmed, updated_at: new Date().toISOString() })
        .eq("id", profile.id);
      if (error) throw new Error(error.message);
      setProfile({ ...profile, display_name: trimmed });
    },
    [profile]
  );

  const refreshProfile = useCallback(async () => {
    if (session) await ensureProfile(session);
  }, [ensureProfile, session]);

  const value = useMemo<SocialContextValue>(
    () => ({
      configured: socialConfigured,
      status,
      session,
      profile,
      skipped,
      skip,
      clearSkip,
      signIn,
      signUp,
      signOut,
      setSharing,
      updateDisplayName,
      uploadProfileImage,
      removeProfileImage,
      refreshProfile,
    }),
    [
      status,
      session,
      profile,
      skipped,
      skip,
      clearSkip,
      signIn,
      signUp,
      signOut,
      setSharing,
      updateDisplayName,
      uploadProfileImage,
      removeProfileImage,
      refreshProfile,
    ]
  );

  return <SocialContext.Provider value={value}>{children}</SocialContext.Provider>;
}

export function useSocial(): SocialContextValue {
  const context = useContext(SocialContext);
  if (!context) throw new Error("useSocial must be used inside SocialProvider");
  return context;
}

export { errorMessage };
