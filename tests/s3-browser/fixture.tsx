import { useState } from "react";
import { createRoot } from "react-dom/client";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { S3ObjectBrowser } from "../../src/s3/S3ObjectBrowser";
import { useS3Profiles } from "../../src/s3/useS3Profiles";
import { useTheme } from "../../src/theme/useTheme";
import { useAppPalette } from "../../src/theme/useAppPalette";
import "../../src/theme/global.css";

const query = new URLSearchParams(location.search);
localStorage.setItem("dssh.theme", query.get("theme") ?? "light");
if (query.has("color")) localStorage.setItem("dssh.app.paletteColor", query.get("color")!);
mockWindows("main");
const pending: Array<() => void> = [];
window.addEventListener("fixture:release-s3", () => { pending.splice(0).forEach(resolve => resolve()); });
const profiles = ["a", "b"].map(id => ({ id, name: `S3 ${id}`, host: `${id}.example.test`, port: 443, useTls: true,
  accessKeyId: "fixture-access", forcePathStyle: true, favorite: false, tags: [], hasSecretAccessKey: true, hasSessionToken: false }));
let profileReads = 0;
let bucketReads = 0;
let objectReads = 0;
let serverProfiles = profiles;
mockIPC((command, args) => {
  if (command === "list_s3_profiles") {
    profileReads++;
    document.documentElement.dataset.s3ProfileReads = String(profileReads);
    const snapshot = serverProfiles.map(profile => ({ ...profile, tags: [...profile.tags] }));
    if (query.has("profileReloadRace") && profileReads === 2) {
      document.documentElement.dataset.s3Pending = "true";
      return new Promise(resolve => pending.push(() => { resolve(snapshot); document.documentElement.dataset.s3Released = "true"; }));
    }
    return query.has("profileReloadRace") && profileReads >= 3 ? snapshot.map(profile => ({ ...profile, name: `${profile.name} refreshed` })) : snapshot;
  }
  if (command === "delete_s3_profile") { serverProfiles = serverProfiles.filter(profile => profile.id !== args?.id); return; }
  if (query.has("pendingTransfer")) {
    if (command === "plugin:dialog|open") return ["/fixture/upload.txt"];
    if (command === "plugin:dialog|save") return "/fixture/download.txt";
    if (command === "s3_upload" || command === "s3_download") {
      document.documentElement.dataset.s3Pending = "true";
      return new Promise(resolve => pending.push(() => { resolve(undefined); document.documentElement.dataset.s3Released = "true"; }));
    }
  }
  if (command === "s3_list_buckets") {
    document.documentElement.dataset.s3BucketReads = String(++bucketReads);
    const buckets = [{ name: "bucket", creationDate: 0 }];
    if (query.has("delayBuckets") && args?.profileId === "a") {
      document.documentElement.dataset.s3Pending = "true";
      return new Promise(resolve => pending.push(() => { resolve(buckets); document.documentElement.dataset.s3Released = "true"; }));
    }
    return buckets;
  }
  if (command === "list_s3_bookmarks") return [];
  if (command === "s3_list_objects") {
    document.documentElement.dataset.s3ObjectReads = String(++objectReads);
    const prefix = args?.prefix as string;
    const listing = { bucket: "bucket", prefix, folders: prefix ? [] : ["slow/", "fast/", "paged/"],
      objects: [{ key: `${prefix}${args?.profileId}-file.txt`, size: 1024 }], nextContinuationToken: prefix === "paged/" && !args?.continuationToken ? "next" : undefined };
    if (prefix === "slow/" || args?.continuationToken) {
      document.documentElement.dataset.s3Pending = "true";
      return new Promise((resolve, reject) => pending.push(() => {
        if (query.has("lateFailure")) reject({ code: "s3_error", message: "synthetic private fixture-secret" });
        else resolve(listing);
        document.documentElement.dataset.s3Released = "true";
      }));
    }
    return listing;
  }
  if (command === "plugin:dialog|open" || command === "plugin:dialog|save") throw new Error("synthetic private fixture-secret");
  throw new Error(`Unexpected fixture command ${command}`);
}, { shouldMockEvents: true });
function Fixture() {
  useTheme(); useAppPalette();
  const [index, setIndex] = useState(0);
  return <div style={{ height: "100vh", display: "flex", flexDirection: "column" }}>
    <button onClick={() => setIndex(i => 1 - i)}>切换连接</button>
    <S3ObjectBrowser profile={profiles[index]} downloadConcurrency={3} uploadConcurrency={3} />
  </div>;
}
function ProfileRefreshFixture() {
  useTheme(); useAppPalette();
  const state = useS3Profiles();
  return <div style={{ height: "100vh", display: "flex", flexDirection: "column" }}>
    <button disabled={state.isLoading} onClick={() => void state.reloadProfiles()}>刷新配置</button>
    <button onClick={() => { if (state.selectedProfileId) void state.deleteProfile(state.selectedProfileId); }}>删除合成配置</button>
    <output aria-label="配置数量">{state.profiles.length}</output>
    <S3ObjectBrowser profile={state.selectedProfile} downloadConcurrency={3} uploadConcurrency={3} />
  </div>;
}
createRoot(document.getElementById("root")!).render(query.has("profileRefresh") ? <ProfileRefreshFixture /> : <Fixture />);
