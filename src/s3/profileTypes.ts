import type { S3CannedAcl, S3Profile } from "../models";
import type { CreateS3ProfileRequest } from "../services/s3Service";

export type S3ProfileEditorMode = "create" | "edit";

export interface S3ProfileDraft {
  name: string;
  host: string;
  port: string;
  useTls: boolean;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken: string;
  forcePathStyle: boolean;
  defaultBucket: string;
  defaultAcl: "" | S3CannedAcl;
  favorite: boolean;
  description: string;
  tags: string;
}

export function s3RequestFromDraft(draft: S3ProfileDraft): CreateS3ProfileRequest {
  return {
    name: draft.name.trim(), host: draft.host.trim(), port: Number.parseInt(draft.port, 10), useTls: draft.useTls,
    accessKeyId: draft.accessKeyId.trim(), secretAccessKey: draft.secretAccessKey,
    sessionToken: draft.sessionToken.trim() || undefined, forcePathStyle: draft.forcePathStyle,
    defaultBucket: draft.defaultBucket.trim() || undefined, defaultAcl: draft.defaultAcl || undefined,
    favorite: draft.favorite, description: draft.description.trim() || undefined,
    tags: draft.tags.split(",").map(tag => tag.trim()).filter(Boolean),
  };
}

export function validateS3Draft(draft: S3ProfileDraft, requireSecret: boolean): string | null {
  if (!draft.name.trim() || !draft.host.trim() || !Number.isInteger(Number(draft.port)) || Number(draft.port) < 1 || Number(draft.port) > 65535 || !draft.accessKeyId.trim()) {
    return "名称、主机名、有效端口和 Access Key ID 为必填项。";
  }
  return requireSecret && !draft.secretAccessKey ? "新建配置时必须填写 Secret Access Key。" : null;
}

export function createEmptyS3ProfileDraft(): S3ProfileDraft {
  return {
    name: "",
    host: "s3.amazonaws.com",
    port: "443",
    useTls: true,
    accessKeyId: "",
    secretAccessKey: "",
    sessionToken: "",
    forcePathStyle: false,
    defaultBucket: "",
    defaultAcl: "",
    favorite: false,
    description: "",
    tags: "",
  };
}

export function s3ProfileToDraft(profile: S3Profile): S3ProfileDraft {
  return {
    name: profile.name,
    host: profile.host,
    port: String(profile.port),
    useTls: profile.useTls,
    accessKeyId: profile.accessKeyId,
    secretAccessKey: "",
    sessionToken: "",
    forcePathStyle: profile.forcePathStyle,
    defaultBucket: profile.defaultBucket ?? "",
    defaultAcl: profile.defaultAcl ?? "",
    favorite: profile.favorite,
    description: profile.description ?? "",
    tags: profile.tags.join(", "),
  };
}
