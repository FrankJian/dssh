import { listen } from "@tauri-apps/api/event";
import { sshCredentialsChanged } from "../services/sshCredentialService";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SshProfile } from "../models";
import {
  createSshProfile,
  cloneSshProfile,
  deleteSshProfile,
  listSshProfiles,
  renameSshTag,
  setSshProfileFavorite,
  updateSshProfile,
} from "../services/sshProfileService";
import {
  createProfileRequestFromDraft,
  updateProfileRequestFromDraft,
} from "./profileStore";
import type { ProfileDraft } from "./profileTypes";
import { reconcileRecords } from "../models/recordSnapshot.ts";

function matchesProfile(profile: SshProfile, query: string) {
  const normalizedQuery = query.trim().toLowerCase();

  if (!normalizedQuery) {
    return true;
  }

  return [
    profile.name,
    profile.host,
    profile.username,
    profile.description ?? "",
    profile.tags.join(" "),
  ]
    .join(" ")
    .toLowerCase()
    .includes(normalizedQuery);
}

export function useProfiles() {
  const [profiles, setProfiles] = useState<SshProfile[]>([]);
  const [query, setQuery] = useState("");
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const reloadRevision = useRef(0);
  const hasLoadedSnapshot = useRef(false);
  const mounted = useRef(true);

  function invalidateReloads() {
    reloadRevision.current++;
    setIsLoading(false);
    // A mutation can finish before the initial list. Replace that stale read
    // with a fresh snapshot so unrelated saved profiles are not omitted.
    if (mounted.current && !hasLoadedSnapshot.current) void reloadProfiles();
  }

  const reloadProfiles = useCallback(async () => {
    const revision = ++reloadRevision.current;
    setIsLoading(true);
    setErrorMessage(null);

    try {
      const loadedProfiles = await listSshProfiles();
      if (revision !== reloadRevision.current) return;
      hasLoadedSnapshot.current = true;
      setProfiles(current => reconcileRecords(current, loadedProfiles));
      setSelectedProfileId((currentSelectedId) =>
        currentSelectedId && loadedProfiles.some((profile) => profile.id === currentSelectedId)
          ? currentSelectedId
          : (loadedProfiles[0]?.id ?? null),
      );
    } catch (error) {
      if (revision === reloadRevision.current) setErrorMessage(error instanceof Error ? error.message : "加载 SSH 连接失败，请重试。");
    } finally {
      if (revision === reloadRevision.current) setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void reloadProfiles();
    const refresh = () => { void reloadProfiles(); };
    window.addEventListener("focus", refresh);
    const unlisten = listen(sshCredentialsChanged, refresh).catch(() => undefined);
    return () => {
      mounted.current = false;
      reloadRevision.current++;
      window.removeEventListener("focus", refresh);
      void unlisten.then((dispose) => dispose?.()).catch(() => undefined);
    };
  }, [reloadProfiles]);

  const filteredProfiles = useMemo(
    () => profiles.filter((profile) => matchesProfile(profile, query)),
    [profiles, query],
  );

  const selectedProfile = useMemo(
    () => profiles.find((profile) => profile.id === selectedProfileId) ?? null,
    [profiles, selectedProfileId],
  );

  const allTags = useMemo(() => {
    const tags = new Set<string>();
    for (const profile of profiles) {
      for (const tag of profile.tags) {
        tags.add(tag);
      }
    }
    return Array.from(tags).sort((a, b) => a.localeCompare(b));
  }, [profiles]);

  async function createProfile(draft: ProfileDraft, sourceId?: string) {
    const request = createProfileRequestFromDraft(draft);
    const profile = await (sourceId ? cloneSshProfile(sourceId, request) : createSshProfile(request));
    invalidateReloads();
    setProfiles((currentProfiles) => [profile, ...currentProfiles]);
    setSelectedProfileId(profile.id);
  }

  async function updateProfile(profileId: string, draft: ProfileDraft) {
    const existingProfile = profiles.find((profile) => profile.id === profileId);
    if (!existingProfile) {
      return;
    }

    const updatedProfile = await updateSshProfile(
      updateProfileRequestFromDraft(profileId, draft),
    );
    invalidateReloads();
    setProfiles((currentProfiles) =>
      currentProfiles.map((profile) =>
        profile.id === profileId ? updatedProfile : profile,
      ),
    );
    setSelectedProfileId(profileId);
  }

  async function deleteProfile(profileId: string) {
    await deleteSshProfile(profileId);
    invalidateReloads();
    setProfiles((currentProfiles) => {
      const nextProfiles = currentProfiles.filter((profile) => profile.id !== profileId);
      setSelectedProfileId((currentSelectedId) =>
        currentSelectedId === profileId ? (nextProfiles[0]?.id ?? null) : currentSelectedId,
      );
      return nextProfiles;
    });
  }

  async function toggleFavorite(profileId: string) {
    const existingProfile = profiles.find((profile) => profile.id === profileId);
    if (!existingProfile) {
      return;
    }

    const updatedProfile = await setSshProfileFavorite(profileId, !existingProfile.favorite);
    invalidateReloads();
    setProfiles((currentProfiles) =>
      currentProfiles.map((profile) =>
        profile.id === profileId ? updatedProfile : profile,
      ),
    );
  }

  async function renameTag(oldTag: string, newTag: string) {
    const updatedProfiles = await renameSshTag(oldTag, newTag);
    invalidateReloads();
    setProfiles(current => reconcileRecords(current, updatedProfiles));
  }

  return {
    allTags,
    createProfile,
    deleteProfile,
    errorMessage,
    filteredProfiles,
    isLoading,
    profiles,
    query,
    reloadProfiles,
    renameTag,
    selectedProfile,
    selectedProfileId,
    setQuery,
    setSelectedProfileId,
    toggleFavorite,
    updateProfile,
  };
}
