import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { S3Profile } from "../models";
import {
  createS3Profile,
  deleteS3Profile,
  listS3Profiles,
  setS3ProfileFavorite,
  updateS3Profile,
} from "../services/s3Service";
import { s3RequestFromDraft, type S3ProfileDraft } from "./profileTypes";
import { reconcileS3Profiles } from "./profileSnapshot";

export function useS3Profiles() {
  const [profiles, setProfiles] = useState<S3Profile[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const reloadRevision = useRef(0);

  function invalidateReloads() {
    reloadRevision.current++;
    setIsLoading(false);
  }

  const reloadProfiles = useCallback(async () => {
    const revision = ++reloadRevision.current;
    setIsLoading(true);
    setErrorMessage(null);
    try {
      const loaded = await listS3Profiles();
      if (revision !== reloadRevision.current) return;
      setProfiles(current => reconcileS3Profiles(current, loaded));
      setSelectedProfileId((id) =>
        id && loaded.some((profile) => profile.id === id) ? id : (loaded[0]?.id ?? null),
      );
    } catch (error) {
      if (revision === reloadRevision.current) setErrorMessage(error instanceof Error ? error.message : "加载 S3 配置失败。");
    } finally {
      if (revision === reloadRevision.current) setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void reloadProfiles();
    const refresh = () => { void reloadProfiles(); };
    window.addEventListener("focus", refresh);
    return () => { window.removeEventListener("focus", refresh); reloadRevision.current++; };
  }, [reloadProfiles]);

  const filteredProfiles = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle
      ? profiles.filter((profile) =>
          [profile.name, profile.host, String(profile.port), profile.description ?? "", ...profile.tags]
            .join(" ")
            .toLowerCase()
            .includes(needle),
        )
      : profiles;
  }, [profiles, query]);

  const selectedProfile = useMemo(
    () => profiles.find((profile) => profile.id === selectedProfileId) ?? null,
    [profiles, selectedProfileId],
  );

  async function createProfile(draft: S3ProfileDraft) {
    const profile = await createS3Profile(s3RequestFromDraft(draft));
    invalidateReloads();
    setProfiles((current) => [profile, ...current]);
    setSelectedProfileId(profile.id);
  }

  async function updateProfile(id: string, draft: S3ProfileDraft) {
    const profile = await updateS3Profile({ id, ...s3RequestFromDraft(draft) });
    invalidateReloads();
    setProfiles((current) => current.map((item) => (item.id === id ? profile : item)));
  }

  async function deleteProfile(id: string) {
    await deleteS3Profile(id);
    invalidateReloads();
    setProfiles((current) => {
      const next = current.filter((profile) => profile.id !== id);
      setSelectedProfileId((selected) =>
        selected === id ? (next[0]?.id ?? null) : selected,
      );
      return next;
    });
  }

  async function toggleFavorite(id: string) {
    const current = profiles.find((profile) => profile.id === id);
    if (!current) return;
    const profile = await setS3ProfileFavorite(id, !current.favorite);
    invalidateReloads();
    setProfiles((items) => items.map((item) => (item.id === id ? profile : item)));
  }

  return {
    createProfile,
    deleteProfile,
    errorMessage,
    filteredProfiles,
    isLoading,
    profiles,
    query,
    reloadProfiles,
    selectedProfile,
    selectedProfileId,
    setQuery,
    setSelectedProfileId,
    toggleFavorite,
    updateProfile,
  };
}
