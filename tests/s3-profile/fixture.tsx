import { useState } from "react";
import { createRoot } from "react-dom/client";
import { mockIPC } from "@tauri-apps/api/mocks";
import { S3ProfileEditor } from "../../src/s3/S3ProfileEditor";
import { createEmptyS3ProfileDraft } from "../../src/s3/profileTypes";
import { CommandError } from "../../src/services/tauri";
import { useTheme } from "../../src/theme/useTheme";
import { useAppPalette } from "../../src/theme/useAppPalette";
import "../../src/theme/global.css";

const query = new URLSearchParams(location.search);
localStorage.setItem("dssh.theme", query.get("theme") ?? "light");
if (query.has("color")) localStorage.setItem("dssh.app.paletteColor", query.get("color")!);
mockIPC((command, args) => {
  if (command === "test_s3_connection") {
    document.documentElement.dataset.s3TestRequest = JSON.stringify(args);
    if (query.has("testFailure")) throw { code: "s3_auth_error", message: "synthetic private fixture-secret" };
    return;
  }
  throw new Error(`Unexpected fixture IPC ${command}`);
});
const profile = { ...createEmptyS3ProfileDraft(), id: "s3-fixture", name: "合成对象存储", host: "old.example.test", port: 443,
  accessKeyId: "fixture-access", tags: ["备份"], hasSecretAccessKey: true, hasSessionToken: true, createdAt: "", updatedAt: "" };
function Fixture() {
  useTheme(); useAppPalette();
  const [open, setOpen] = useState(true);
  return <>{open ? <S3ProfileEditor mode={query.has("edit") ? "edit" : "create"} profile={query.has("edit") ? profile : null}
    onClose={() => setOpen(false)} onSubmit={async () => { throw new CommandError("synthetic private fixture-secret", "storage_error"); }} /> : <button onClick={() => setOpen(true)}>打开表单</button>}</>;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
